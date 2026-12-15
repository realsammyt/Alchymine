import { act, fireEvent, render, screen } from "@testing-library/react";
import GeneratingPage from "../page";
import { getReport } from "@/lib/api";

const push = jest.fn();

jest.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace: jest.fn() }),
  useParams: () => ({ id: "rep-1" }),
}));

jest.mock("@/lib/api", () => ({
  getReport: jest.fn(),
  createReport: jest.fn(),
  ApiError: class ApiError extends Error {
    constructor(
      public status: number,
      message: string,
    ) {
      super(message);
    }
  },
}));

jest.mock("@/components/shared/MotionReveal", () => ({
  MotionReveal: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

const { ApiError, createReport } = jest.requireMock("@/lib/api");
const getReportMock = getReport as jest.Mock;
const stillGenerating = () => new ApiError(202, "Report is generating");

async function advance(ms: number) {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  jest.useFakeTimers();
  push.mockReset();
  getReportMock.mockReset();
  (createReport as jest.Mock).mockReset();
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe("GeneratingPage polling", () => {
  it("rides out network drops and stray aborts, then opens the report", async () => {
    getReportMock
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockRejectedValueOnce(new ApiError(0, "Request timed out."))
      .mockRejectedValueOnce(new DOMException("Aborted", "AbortError"))
      .mockResolvedValueOnce({ id: "rep-1", status: "complete" });

    render(<GeneratingPage />);
    await advance(4000 * 3);

    expect(screen.getByRole("status")).toHaveTextContent(/trouble reaching/i);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    await advance(4000 + 800);
    expect(push).toHaveBeenCalledWith("/discover/report/rep-1");
  });

  it("on timeout offers to check the same report and the dashboard, never a resubmit", async () => {
    getReportMock.mockRejectedValue(stillGenerating());

    render(<GeneratingPage />);
    await advance(4000);
    jest.setSystemTime(Date.now() + 10 * 60 * 1000);
    await advance(4000);

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent(/no need to submit again/i);
    expect(screen.getByRole("link", { name: /back to dashboard/i })).toHaveAttribute(
      "href",
      "/dashboard",
    );
    expect(screen.queryByRole("link", { name: /new report/i })).not.toBeInTheDocument();

    const callsBefore = getReportMock.mock.calls.length;
    getReportMock.mockResolvedValue({ id: "rep-1", status: "complete" });
    fireEvent.click(screen.getByRole("button", { name: /check again/i }));
    await advance(0);

    expect(getReportMock.mock.calls.length).toBe(callsBefore + 1);
    expect(getReportMock).toHaveBeenLastCalledWith("rep-1", expect.any(AbortSignal));
    await advance(800);
    expect(push).toHaveBeenCalledWith("/discover/report/rep-1");
    expect(createReport).not.toHaveBeenCalled();
  });

  it("shows fixed copy for a failed report, never the stored error", async () => {
    getReportMock.mockResolvedValue({
      id: "rep-1",
      status: "failed",
      error: "Traceback: psycopg2 OperationalError at 10.0.0.5",
    });

    render(<GeneratingPage />);
    await advance(4000);

    expect(screen.getByRole("alert")).toHaveTextContent(/could not be finished/i);
    expect(screen.queryByText(/Traceback|psycopg2/)).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /start a new report/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /check again/i })).not.toBeInTheDocument();
  });

  it("stops on a report the account cannot see", async () => {
    getReportMock.mockRejectedValue(new ApiError(404, "Report not found"));

    render(<GeneratingPage />);
    await advance(4000);

    expect(screen.getByRole("alert")).toHaveTextContent(/couldn't find this report/i);
    expect(getReportMock).toHaveBeenCalledTimes(1);
  });

  it("aborts the in-flight poll on unmount and ignores its late result", async () => {
    let resolveLate!: (value: unknown) => void;
    getReportMock.mockImplementation(
      () => new Promise((resolve) => (resolveLate = resolve)),
    );

    const { unmount } = render(<GeneratingPage />);
    await advance(4000);
    const signal = getReportMock.mock.calls[0][1] as AbortSignal;
    unmount();

    expect(signal.aborted).toBe(true);
    resolveLate({ id: "rep-1", status: "complete" });
    await advance(5000);
    expect(push).not.toHaveBeenCalled();
    expect(getReportMock).toHaveBeenCalledTimes(1);
  });

  it("writes nothing to the console while polling", async () => {
    const spies = (["log", "warn", "error", "info", "debug"] as const).map((m) =>
      jest.spyOn(console, m).mockImplementation(() => {}),
    );
    getReportMock
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockRejectedValueOnce(new ApiError(429, "Too many requests"))
      .mockRejectedValueOnce(stillGenerating())
      .mockResolvedValueOnce({ id: "rep-1", status: "failed", error: "private" });

    render(<GeneratingPage />);
    await advance(4000 + 4000 + 8000 + 4000);

    expect(screen.getByRole("alert")).toBeInTheDocument();
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });
});
