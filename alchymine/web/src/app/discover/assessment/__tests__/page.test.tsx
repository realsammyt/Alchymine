import { act, fireEvent, render, screen } from "@testing-library/react";
import AssessmentPage from "../page";
import { createReport, getAssessmentSummary, getProfile } from "@/lib/api";
import { PlanGateError } from "@/lib/planGate";

const push = jest.fn();
const replace = jest.fn();

// Stable like the real router, so effects keyed on it don't re-run every render.
const router = { push, replace };
jest.mock("next/navigation", () => ({
  useRouter: () => router,
}));

jest.mock("@/lib/questions", () => ({
  ALL_QUESTIONS: [{ id: "q1", category: "big_five", text: "I enjoy new ideas." }],
  LIKERT_LABELS: ["Strongly disagree", "Disagree", "Neutral", "Agree", "Strongly agree"],
  TOTAL_QUESTIONS: 1,
}));

jest.mock("@/lib/api", () => ({
  createReport: jest.fn(),
  getProfile: jest.fn(),
  getAssessmentSummary: jest.fn(),
  saveAssessmentAnswers: jest.fn(),
  ApiError: class ApiError extends Error {
    constructor(
      public status: number,
      message: string,
    ) {
      super(message);
    }
  },
}));

jest.mock("@/lib/AuthContext", () => ({
  useAuth: () => ({ user: { id: "user-1" }, isLoading: false }),
}));

jest.mock("@/components/shared/MotionReveal", () => ({
  MotionReveal: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

const { ApiError } = jest.requireMock("@/lib/api");
const createReportMock = createReport as jest.Mock;
const summaryMock = getAssessmentSummary as jest.Mock;
const getProfileMock = getProfile as jest.Mock;

const SUMMARY = {
  big_five: {
    openness: 72,
    conscientiousness: 50,
    extraversion: 40,
    agreeableness: 61,
    neuroticism: 30,
  },
  attachment_style: "secure",
  risk_tolerance: "moderate",
  creative_strengths: ["Original Thinking (Originality)"],
  perspective: { stage: "self-authoring", name: "Self-Authoring", description: "Own compass." },
  next_step: "purpose",
};

async function reachCompletion() {
  render(<AssessmentPage />);
  fireEvent.click(screen.getByRole("button", { name: /^agree$/i }));
  return screen.findByRole("button", { name: /generate full report/i });
}

beforeEach(() => {
  push.mockReset();
  replace.mockReset();
  createReportMock.mockReset();
  summaryMock.mockReset();
  getProfileMock
    .mockReset()
    .mockResolvedValue({
      id: "user-1",
      intake: {
        full_name: "Test Person",
        birth_date: "1990-01-01",
        intentions: ["career"],
        intention: "career",
      },
    });
  sessionStorage.setItem(
    "alchymine_intake",
    JSON.stringify({
      fullName: "Test Person",
      birthDate: "1990-01-01",
      intentions: ["career"],
      ownerId: "user-1",
    }),
  );
});

afterEach(() => {
  sessionStorage.clear();
  jest.restoreAllMocks();
});

describe("AssessmentPage report submission", () => {
  it("offers an intentional retry after a 503 and keeps the answers", async () => {
    createReportMock.mockRejectedValueOnce(
      new ApiError(503, "Report generation could not be started. Please try again in a moment."),
    );

    fireEvent.click(await reachCompletion());

    expect(await screen.findByRole("alert")).toHaveTextContent(/answers are still here/i);
    // Nothing retries on its own: one POST until the person asks again.
    expect(createReportMock).toHaveBeenCalledTimes(1);

    createReportMock.mockResolvedValueOnce({ id: "rep-2", status: "pending" });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /try the full report again/i }));
    });

    expect(createReportMock).toHaveBeenCalledTimes(2);
    expect(createReportMock.mock.calls[1][3]).toBe("user-1");
    expect(createReportMock.mock.calls[1][0].assessment_responses).toEqual({ q1: 4 });
    expect(push).toHaveBeenCalledWith("/discover/generating/rep-2");
  });

  it("sends one POST however often the button is pressed while it is in flight", async () => {
    createReportMock.mockReturnValue(new Promise(() => {}));

    const button = await reachCompletion();
    fireEvent.click(button);
    fireEvent.click(button);
    fireEvent.click(button);

    expect(createReportMock).toHaveBeenCalledTimes(1);
  });

  it("asks the person to check their reports when the outcome is unknown", async () => {
    createReportMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));

    fireEvent.click(await reachCompletion());

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/couldn't confirm/i);
    expect(alert).not.toHaveTextContent(/Failed to fetch/);
    expect(screen.getByRole("link", { name: /check my recent reports/i })).toHaveAttribute(
      "href",
      "/profile",
    );
  });

  it("does not show raw rate-limit text", async () => {
    createReportMock.mockRejectedValueOnce(
      new ApiError(429, "Rate limit reached: 3 report_generation per 60 minutes"),
    );

    fireEvent.click(await reachCompletion());

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/wait a while/i);
    expect(alert).not.toHaveTextContent(/report_generation/);
  });

  it("keeps a plan refusal as an upsell, not an error", async () => {
    createReportMock.mockRejectedValueOnce(
      new PlanGateError("plan_upgrade_required", "Your current plan doesn't include full reports."),
    );

    fireEvent.click(await reachCompletion());

    expect(await screen.findByText(/doesn't include full reports/i)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("AssessmentPage free summary (#343)", () => {
  it("explains the free summary before the first question", async () => {
    render(<AssessmentPage />);
    expect(await screen.findByText(/get a free summary after/i)).toBeInTheDocument();
  });

  it("shows a free summary without creating a report", async () => {
    summaryMock.mockResolvedValueOnce(SUMMARY);
    await reachCompletion();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /see my free summary/i }));
    });

    expect(summaryMock).toHaveBeenCalledWith({ q1: 4 });
    expect(createReportMock).not.toHaveBeenCalled();
    const heading = await screen.findByRole("heading", { name: /your free summary/i });
    expect(heading).toHaveFocus();
    expect(screen.getByRole("link", { name: /start a purpose experiment/i })).toHaveAttribute(
      "href",
      "/purpose",
    );
    expect(screen.getByRole("link", { name: /open today's practice/i })).toHaveAttribute(
      "href",
      "/practice",
    );
  });

  it("gives a member without intake a summary without requiring birth details", async () => {
    getProfileMock.mockResolvedValueOnce({ id: "user-1", intake: null });
    summaryMock.mockResolvedValueOnce(SUMMARY);
    render(<AssessmentPage />);
    fireEvent.click(screen.getByRole("button", { name: "Agree" }));
    fireEvent.click(screen.getByRole("button", { name: /see my free summary/i }));
    await screen.findByRole("button", { name: /download my summary/i });
    expect(screen.queryByRole("button", { name: /save my answers/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /generate full report/i })).toBeNull();
    expect(replace).not.toHaveBeenCalled();
    expect(createReportMock).not.toHaveBeenCalled();
  });

  it("only reuses valid, relevant saved answers on request", async () => {
    getProfileMock.mockResolvedValueOnce({
      id: "user-1",
      intake: { assessment_responses: { q1: 2, dna_collab_1: 3, other: 4 } },
    });
    summaryMock.mockResolvedValueOnce(SUMMARY);
    render(<AssessmentPage />);
    const resume = await screen.findByRole("button", { name: /use my 1 saved answer$/i });
    expect(summaryMock).not.toHaveBeenCalled();
    fireEvent.click(resume);
    fireEvent.click(screen.getByRole("button", { name: /see my free summary/i }));
    await screen.findByRole("button", { name: /download my summary/i });
    expect(summaryMock).toHaveBeenCalledWith({ q1: 2 });
  });

  it("offers the free summary when the full report is gated", async () => {
    createReportMock.mockRejectedValueOnce(
      new PlanGateError("plan_upgrade_required", "Your current plan doesn't include full reports."),
    );
    summaryMock.mockResolvedValueOnce(SUMMARY);

    fireEvent.click(await reachCompletion());
    await screen.findByText(/doesn't include full reports/i);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /see my free summary instead/i }));
    });

    expect(await screen.findByRole("heading", { name: /your free summary/i })).toBeInTheDocument();
  });

  it("keeps the answers and retries the summary on request after a failure", async () => {
    summaryMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await reachCompletion();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /see my free summary/i }));
    });
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/answers are still here/i);
    expect(alert).not.toHaveTextContent(/Failed to fetch/);

    summaryMock.mockResolvedValueOnce(SUMMARY);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /try the free summary again/i }));
    });
    expect(summaryMock).toHaveBeenCalledTimes(2);
    expect(summaryMock.mock.calls[1][0]).toEqual({ q1: 4 });
    expect(await screen.findByRole("heading", { name: /your free summary/i })).toBeInTheDocument();
  });

  it("ignores another account's details left in this tab", async () => {
    sessionStorage.setItem(
      "alchymine_intake",
      JSON.stringify({ fullName: "Previous Person", birthDate: "1980-05-05", ownerId: "user-0" }),
    );
    getProfileMock.mockResolvedValue({
      id: "user-1",
      intake: {
        full_name: "Current Person",
        birth_date: "1991-02-02",
        intention: "career",
        intentions: ["career"],
      },
    });
    createReportMock.mockResolvedValueOnce({ id: "rep-3", status: "pending" });

    const button = await reachCompletion();
    await act(async () => {
      fireEvent.click(button);
    });

    expect(getProfileMock).toHaveBeenCalledWith("user-1");
    expect(createReportMock.mock.calls[0][0].full_name).toBe("Current Person");
    expect(createReportMock.mock.calls[0][3]).toBe("user-1");
    expect(sessionStorage.getItem("alchymine_intake")).not.toContain("Current Person");
  });

  it("works when the browser blocks storage", async () => {
    jest.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    jest.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    getProfileMock.mockResolvedValue({
      id: "user-1",
      intake: {
        full_name: "Test Person",
        birth_date: "1990-01-01",
        intention: "career",
        intentions: ["career"],
      },
    });
    createReportMock.mockResolvedValueOnce({ id: "rep-4", status: "pending" });

    const button = await reachCompletion();
    await act(async () => {
      fireEvent.click(button);
    });

    expect(replace).not.toHaveBeenCalled();
    expect(push).toHaveBeenCalledWith("/discover/generating/rep-4");
  });
});
