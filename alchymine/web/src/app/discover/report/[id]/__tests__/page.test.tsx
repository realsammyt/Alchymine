import { act, fireEvent, render, screen } from "@testing-library/react";
import ReportPage from "../page";
import { downloadReportPdf, getReport } from "@/lib/api";
import { PlanGateError } from "@/lib/planGate";

jest.mock("next/navigation", () => ({
  useRouter: jest.fn().mockReturnValue({ push: jest.fn(), replace: jest.fn() }),
  useParams: jest.fn().mockReturnValue({ id: "test-report-123" }),
}));

jest.mock("@/lib/api", () => ({
  getReport: jest.fn().mockResolvedValue({
    id: "test-report-123",
    status: "complete",
    profile_summary: null,
  }),
  reassessProfile: jest.fn().mockResolvedValue({
    system: "creative",
    status: "complete",
    updated_data: {},
    narrative: null,
  }),
  downloadReportPdf: jest.fn(),
  ApiError: class ApiError extends Error {
    constructor(
      public status: number,
      message: string,
    ) {
      super(message);
    }
  },
}));

const { ApiError } = jest.requireMock("@/lib/api");
const downloadMock = downloadReportPdf as jest.Mock;
const getReportMock = getReport as jest.Mock;

jest.mock("@/components/shared/Card", () => {
  return function MockCard({ children }: { children: React.ReactNode }) {
    return <div>{children}</div>;
  };
});

jest.mock("@/components/shared/Button", () => {
  return function MockButton(props: Record<string, unknown>) {
    return <button {...props} />;
  };
});

jest.mock("react-markdown", () => {
  return function MockMarkdown({ children }: { children: string }) {
    return <>{children}</>;
  };
});

jest.mock("@/components/shared/MotionReveal", () => ({
  MotionReveal: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
  MotionStagger: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
  MotionStaggerItem: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
}));

jest.mock("@/lib/AuthContext", () => ({
  useAuth: jest.fn().mockReturnValue({
    user: { id: "test-user-123", email: "test@example.com" },
    isLoading: false,
    login: jest.fn(),
    logout: jest.fn(),
    register: jest.fn(),
  }),
}));

// The hero fetches art on its own; it is not what these tests cover.
jest.mock("@/components/report/ReportHero", () => {
  return function MockReportHero() {
    return null;
  };
});

jest.mock("@/components/shared/SupplementModal", () => {
  return function MockSupplementModal() {
    return null;
  };
});

describe("ReportPage", () => {
  it("renders loading state initially", () => {
    render(<ReportPage />);
    expect(screen.getByText(/Loading your report/i)).toBeInTheDocument();
  });

  it("renders report header after loading", async () => {
    render(<ReportPage />);
    const heading = await screen.findByRole("heading", { level: 1 });
    expect(heading).toBeInTheDocument();
  });

  it("shows 'Report Generated' when identity layer is missing", async () => {
    render(<ReportPage />);
    const text = await screen.findByText(/Report Generated/);
    expect(text).toBeInTheDocument();
  });
});

describe("ReportPage load states", () => {
  afterEach(() => {
    getReportMock.mockReset();
    getReportMock.mockResolvedValue({
      id: "test-report-123",
      status: "complete",
      profile_summary: null,
    });
  });

  it("shows fixed copy for a failed report, never the stored error", async () => {
    getReportMock.mockResolvedValue({
      id: "test-report-123",
      status: "failed",
      result: null,
      error: "Traceback: KeyError 'birth_date'",
    });

    render(<ReportPage />);

    expect(await screen.findByText(/could not be finished/i)).toBeInTheDocument();
    expect(screen.queryByText(/Traceback|KeyError/)).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /back to dashboard/i })).toHaveAttribute(
      "href",
      "/dashboard",
    );
  });

  it("retries loading the same report instead of starting over", async () => {
    getReportMock.mockRejectedValueOnce(new ApiError(500, "HTTP 500"));

    render(<ReportPage />);

    expect(await screen.findByRole("alert")).toHaveTextContent(/couldn't load your report/i);
    expect(screen.queryByText("HTTP 500")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /try again/i }));

    expect(await screen.findByText(/Report Generated/)).toBeInTheDocument();
    expect(getReportMock).toHaveBeenLastCalledWith("test-report-123", expect.any(AbortSignal));
  });
});

describe("ReportPage PDF download states", () => {
  beforeEach(() => {
    downloadMock.mockReset();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  async function clickExport() {
    render(<ReportPage />);
    const button = await screen.findByRole("button", { name: /export pdf/i });
    await act(async () => {
      fireEvent.click(button);
    });
  }

  it("renders an upsell rather than an alert when the plan cannot download", async () => {
    // The old handler called window.alert, which a screen reader cannot
    // place in the page and which gives the user nowhere to click.
    const alertSpy = jest.spyOn(window, "alert").mockImplementation(() => {});
    downloadMock.mockRejectedValue(
      new PlanGateError(
        "plan_upgrade_required",
        "Report downloads are part of a paid plan. Upgrade to get the PDF.",
      ),
    );

    await clickExport();

    expect(
      await screen.findByText(/Report downloads are part of a paid plan/),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /see plans/i })).toHaveAttribute(
      "href",
      "/pricing",
    );
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it("treats a 404 as a PDF still being prepared and retries that download", async () => {
    downloadMock.mockRejectedValue(new ApiError(404, "HTTP 404"));

    await clickExport();

    const status = await screen.findByText(/still being prepared/i);
    expect(status.closest("[role]")).toHaveAttribute("role", "status");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    const createUrl = jest.fn().mockReturnValue("blob:report");
    URL.createObjectURL = createUrl;
    URL.revokeObjectURL = jest.fn();
    jest.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    downloadMock.mockResolvedValueOnce(new Blob(["pdf"]));

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /try the download again/i }));
    });

    expect(downloadMock).toHaveBeenCalledTimes(2);
    expect(downloadMock).toHaveBeenLastCalledWith("test-report-123");
    expect(createUrl).toHaveBeenCalled();
    expect(screen.queryByText(/still being prepared/i)).not.toBeInTheDocument();
  });

  it("keeps a real failure as an alert, not an upsell", async () => {
    downloadMock.mockRejectedValue(new ApiError(500, "HTTP 500"));

    await clickExport();

    expect(await screen.findByRole("alert")).toHaveTextContent(/did not go through/i);
    expect(screen.queryByRole("link", { name: /see plans/i })).not.toBeInTheDocument();
  });

  it("says when the server could not be reached", async () => {
    downloadMock.mockRejectedValue(new TypeError("Failed to fetch"));

    await clickExport();

    expect(await screen.findByRole("alert")).toHaveTextContent(/could not reach the server/i);
    expect(screen.queryByText(/Failed to fetch/)).not.toBeInTheDocument();
  });
});
