import { act, fireEvent, render, screen } from "@testing-library/react";
import FreeSummary from "../FreeSummary";
import { saveAssessmentAnswers, type AssessmentSummary } from "@/lib/api";

jest.mock("@/lib/api", () => ({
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

const { ApiError } = jest.requireMock("@/lib/api");
const saveMock = saveAssessmentAnswers as jest.Mock;

const SUMMARY: AssessmentSummary = {
  big_five: {
    openness: 72.4,
    conscientiousness: 50,
    extraversion: 40,
    agreeableness: 61,
    neuroticism: 75,
  },
  attachment_style: "anxious-secure",
  risk_tolerance: "aggressive",
  creative_strengths: ["Original Thinking (Originality)", "Idea Generation (Fluency)"],
  perspective: { stage: "self-authoring", name: "Self-Authoring", description: "Own compass." },
  next_step: "practice",
};
const ANSWERS = { bf_e1: 4, att_trust: 2 };

function renderSummary(userId: string | undefined = "user-1") {
  render(<FreeSummary summary={SUMMARY} responses={ANSWERS} memberId="user-1" canSave={!!userId} />);
}

beforeEach(() => saveMock.mockReset());

describe("FreeSummary", () => {
  it("shows every section as readable text", () => {
    renderSummary();
    expect(screen.getByText("Openness").closest("div")).toHaveTextContent("72 out of 100");
    expect(screen.getByText(/anxious \/ secure/i)).toBeInTheDocument();
    expect(screen.queryByText(/one answer to explore/i)).not.toBeInTheDocument();
    expect(screen.getByText("Bold")).toBeInTheDocument();
    expect(screen.getByText(/original thinking/i)).toBeInTheDocument();
    expect(screen.getByText(/own compass/i)).toBeInTheDocument();
  });

  it("shows the person's actual choices without assigning a type or saving anything", () => {
    render(
      <FreeSummary
        summary={SUMMARY}
        responses={{ enn_2: 2, enn_1: 5, enn_3: 0 }}
        memberId="user-1"
        canSave
      />,
    );
    expect(screen.getByText(/I hold myself to high standards/)).toBeInTheDocument();
    expect(screen.getByText(/You chose “Strongly Agree”/)).toBeInTheDocument();
    const another = screen.getByRole("button", { name: /Explore another answer \(1 of 2\)/ });
    fireEvent.click(another);
    expect(screen.getByText(/I naturally focus on other/)).toBeInTheDocument();
    expect(screen.getByText(/You chose “Disagree”/)).toBeInTheDocument();
    fireEvent.click(another);
    expect(screen.getByText(/You chose “Strongly Agree”/)).toBeInTheDocument();
    expect(saveMock).not.toHaveBeenCalled();
  });

  it("leads with the suggested step and still links the other", () => {
    renderSummary();
    const links = screen.getAllByRole("link");
    expect(links[0]).toHaveAttribute("href", "/practice");
    expect(links[1]).toHaveAttribute("href", "/purpose");
  });

  it("saves only when asked, for the account the page was opened for", async () => {
    saveMock.mockResolvedValueOnce({ user_id: "user-1", saved: 2 });
    renderSummary();
    expect(saveMock).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /save my answers/i }));
    });

    expect(saveMock).toHaveBeenCalledWith("user-1", ANSWERS);
    expect(screen.getByRole("status")).toHaveTextContent(/other saved details are unchanged/i);
    expect(screen.getByRole("button", { name: /answers saved/i })).toBeDisabled();
  });

  it.each([
    [409, /different sign-in/i, false],
    [404, /details from the first step aren't saved/i, true],
    [500, /still on this page/i, false],
  ])("explains a %s save failure in fixed words", async (status, text, detailsLink) => {
    saveMock.mockRejectedValueOnce(new ApiError(status, "raw server detail"));
    renderSummary();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /save my answers/i }));
    });

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent(text);
    expect(alert).not.toHaveTextContent(/raw server detail/);
    expect(screen.queryByRole("link", { name: /go to your details/i }) !== null).toBe(detailsLink);
    // The answers stay put: the button is there to try again.
    expect(screen.getByRole("button", { name: /save my answers/i })).toBeEnabled();
  });
});
