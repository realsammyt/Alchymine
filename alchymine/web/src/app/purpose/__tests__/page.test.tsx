import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import PurposePage from "../page";
import { ApiError, deletePurpose, getPurpose, savePurpose } from "@/lib/api";
import { anchorDayLabel, localDayKey, parseDayKey } from "@/lib/localDay";
import { download } from "@/lib/download";
import { noticingExperiment } from "@/lib/purposeIdeas";
import { bringIdea, ideaText, takeIdea } from "@/lib/assessmentIdeas";
import { GUEST_PATH_KEY } from "@/lib/purposeStorage";

let mockMember: string | null;
jest.mock("@/lib/download", () => ({ download: jest.fn() }));
jest.mock("@/lib/AuthContext", () => ({
  useAuth: () => ({ user: mockMember ? { id: mockMember } : null, isLoading: false }),
}));
jest.mock("@/lib/api", () => ({
  ...jest.requireActual("@/lib/api"),
  getPurpose: jest.fn(),
  savePurpose: jest.fn(),
  deletePurpose: jest.fn(),
}));

const day = localDayKey();
const experiment = { ...noticingExperiment(day), moment: "a private moment" };
const path = { experiments: [experiment] };
const raw = JSON.stringify(path);
const empty = { user_id: "a", path: null, revision: null };
const saved = { user_id: "a", path, revision: "r1" };
const button = (name: string) => screen.getByRole("button", { name });
const click = (name: string) => fireEvent.click(button(name));
const radio = (name: string | RegExp) => fireEvent.click(screen.getByRole("radio", { name }));
const fill = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const chooseStarter = () => click("Try a five-minute exercise to find clues");

beforeEach(() => {
  jest.resetAllMocks();
  window.scrollTo = jest.fn();
  window.history.replaceState(null, "", "/purpose");
  mockMember = null;
  localStorage.clear();
});

it("offers a manual review date when secure calendar creation fails and lets the guest retry", async () => {
  render(<PurposePage />);
  chooseStarter();
  click("Start my experiment");
  await screen.findByText("Add review to calendar");
  const random = jest.spyOn(crypto, "getRandomValues").mockImplementationOnce(() => {
    throw new Error("private browser error");
  });
  try {
    click("Add review to calendar");
    expect(download).not.toHaveBeenCalled();
    const notice = screen.getByRole("alert");
    expect(notice).toHaveTextContent(anchorDayLabel(parseDayKey(experiment.review_day)));
    expect(notice).not.toHaveTextContent("private browser error");
    click("Download plan and notes");
    expect(download).toHaveBeenCalledWith(
      "my-purpose-path.txt", expect.any(String), expect.any(String),
    );
  } finally {
    random.mockRestore();
  }
  click("Add review to calendar");
  expect(download).toHaveBeenCalledWith(
    "review.ics", expect.any(String), expect.stringContaining("BEGIN:VCALENDAR"),
  );
  expect(screen.queryByRole("alert")).toBeNull();
});

it("lets guests go from an uncertain start to a full reflection and another try without persisting anything", async () => {
  render(<PurposePage />);
  fill(/What happened in that moment/, "an ordinary morning");
  chooseStarter();
  expect(screen.getByLabelText(/Keep this path/)).not.toBeChecked();
  click("Start my experiment");
  expect(await screen.findByText("an ordinary morning")).toBeVisible();
  expect(screen.getByText(/Leaving this page will clear it/)).toBeVisible();
  expect(screen.getAllByText("Download plan and notes")).toHaveLength(1);
  const close = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(close);
  expect(close.defaultPrevented).toBe(true);
  click("Check in");
  radio("I tried it");
  radio("More energy");
  radio("Not sure");
  expect(screen.getByRole("radio", { name: "Not sure" })).toBeChecked();
  fill(/What did you notice/, "once was enough");
  click("Save check-in");
  expect(await screen.findByText("once was enough", { selector: "li p" })).toBeVisible();
  expect(screen.queryByText("More energy")).toBeNull();
  click("Edit today’s check-in");
  radio("Something got in the way");
  fill(/What got in the way/, "I had no time");
  click("Update check-in");
  expect(await screen.findByText("I had no time", { selector: "li p" })).toBeVisible();
  expect(screen.queryByText("once was enough")).toBeNull();
  click("Review experiment");
  fill("What did you learn?", "Mornings work best.");
  radio("Change something");
  click("Finish review");
  await screen.findByText("Adapt this plan");
  click("Adapt this plan");
  expect(screen.getByText("Mornings work best.")).toBeVisible();
  click("Start with the smaller step");
  expect(screen.getByLabelText("One action")).toHaveValue(experiment.fallback);
  click("Start my experiment");
  expect(await screen.findByText("Past experiments")).toBeVisible();
  expect(screen.getByText(/Experiment 2/)).toBeVisible();
  expect(localStorage.getItem(GUEST_PATH_KEY)).toBeNull();
  expect(getPurpose).not.toHaveBeenCalled();
  expect(savePurpose).not.toHaveBeenCalled();
});

it("preserves custom text and accepts a preset after clearing a required input", async () => {
  render(<PurposePage />);
  radio(/Belonging/);
  click("Find a direction");
  radio("Listening");
  radio("a friend");
  fill("Your direction", "   ");
  expect(screen.getByLabelText("Your direction")).toBeInvalid();
  click("Use the suggested direction");
  expect(screen.getByLabelText("Your direction")).toBeValid();
  fill("Your direction", "My own direction.");
  click("Plan an experiment");
  fill("One action", "An action I chose.");
  radio("30 min");
  expect(screen.getByLabelText("One action")).toHaveValue("An action I chose.");
  fill("When will you start?", "  ");
  click("When I finish lunch");
  expect(screen.getByLabelText("When will you start?")).toBeValid();
  fireEvent.click(screen.getByLabelText(/Keep this path/));
  click("Start my experiment");
  await screen.findByText("Check in");
  expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/login?from=purpose");
  expect(screen.getByRole("link", { name: "Use an invitation" })).toHaveAttribute("href", "/signup?from=purpose");
  expect(JSON.parse(localStorage.getItem(GUEST_PATH_KEY)!).experiments[0]).toMatchObject({
    minutes: 30, direction: "My own direction.", action: "An action I chose.", cue: "When I finish lunch",
  });
});

it("shows no guest text until explicit open, rechecks other tabs and requires confirmation to clear", async () => {
  localStorage.setItem(GUEST_PATH_KEY, raw);
  render(<PurposePage />);
  expect(screen.queryByText(experiment.moment)).toBeNull();
  localStorage.setItem(GUEST_PATH_KEY, raw.replace(experiment.moment, "newer guest copy"));
  click("Open my path");
  expect(screen.getByText("newer guest copy")).toBeVisible();
  click("Clear my path");
  click("Cancel");
  expect(localStorage.getItem(GUEST_PATH_KEY)).not.toBeNull();
  click("Clear my path");
  click("Permanently clear path");
  expect(await screen.findByText("Your path has been cleared.")).toBeVisible();
  expect(localStorage.getItem(GUEST_PATH_KEY)).toBeNull();
});

it("will not reopen a deleted path or silently overwrite an unreadable one", () => {
  localStorage.setItem(GUEST_PATH_KEY, raw);
  const { unmount } = render(<PurposePage />);
  localStorage.removeItem(GUEST_PATH_KEY);
  click("Open my path");
  expect(screen.queryByText(experiment.moment)).toBeNull();
  expect(screen.getByText("Choose one value")).toBeVisible();
  unmount();
  localStorage.setItem(GUEST_PATH_KEY, "not JSON");
  render(<PurposePage />);
  click("Open my path");
  expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();
  expect(screen.getByText("This copy couldn’t be opened")).toBeVisible();
  expect(localStorage.getItem(GUEST_PATH_KEY)).toBe("not JSON");
});

it("preserves an attempted draft when the open copy is stale", async () => {
  localStorage.setItem(GUEST_PATH_KEY, raw);
  render(<PurposePage />);
  click("Open my path");
  click("Edit plan");
  fill("One action", "My unsaved change.");
  const next = raw.replace(experiment.moment, "more recent");
  localStorage.setItem(GUEST_PATH_KEY, next);
  click("Save changes");
  expect(await screen.findByRole("alert")).toHaveTextContent(/newer copy/);
  expect(button("Download attempted save with notes")).toBeEnabled();
  expect(button("Save changes")).toBeDisabled();
  expect(button("Back")).toBeDisabled();
  expect(localStorage.getItem(GUEST_PATH_KEY)).toBe(next);
  expect(screen.getByLabelText("One action")).toHaveValue("My unsaved change.");
});

it("does not import until the member previews, confirms and still has the same copy", async () => {
  mockMember = "a";
  jest.mocked(getPurpose).mockResolvedValue(empty);
  jest.mocked(savePurpose).mockResolvedValue(saved);
  localStorage.setItem(GUEST_PATH_KEY, raw);
  render(<PurposePage />);
  await screen.findByText("Preview my browser copy");
  expect(screen.queryByText(experiment.direction)).toBeNull();
  click("Preview my browser copy");
  expect(screen.getByText(experiment.direction)).toBeVisible();
  expect(savePurpose).not.toHaveBeenCalled();
  localStorage.setItem(GUEST_PATH_KEY, raw + " ");
  click("Copy to my account");
  expect(await screen.findByRole("alert")).toHaveTextContent(/browser copy changed/i);
  expect(savePurpose).not.toHaveBeenCalled();
  click("Cancel");
  click("Preview my browser copy");
  click("Copy to my account");
  await screen.findByText(experiment.moment);
  expect(savePurpose).toHaveBeenCalledWith("a", null, path);
  expect(localStorage.getItem(GUEST_PATH_KEY)).toBe(raw + " ");
  expect(screen.getByText(/Copied to your account/)).toHaveAttribute("role", "status");
});

it("cannot overwrite an existing account path by importing a guest copy", async () => {
  mockMember = "a";
  jest.mocked(getPurpose).mockResolvedValue(saved);
  localStorage.setItem(GUEST_PATH_KEY, raw.replace(experiment.direction, "A second direction"));
  render(<PurposePage />);
  await screen.findByText("Preview my browser copy");
  click("Preview my browser copy");
  expect(screen.getByText("A second direction")).toBeVisible();
  expect(screen.queryByText("Copy to my account")).toBeNull();
  expect(savePurpose).not.toHaveBeenCalled();
});

it("uses the current revision to save a deep-linked check-in and to clear the path", async () => {
  mockMember = "a";
  jest.mocked(getPurpose).mockResolvedValue(saved);
  jest.mocked(savePurpose).mockImplementation(async (user_id, _revision, submitted) =>
    ({ user_id, path: submitted, revision: "r2" }));
  jest.mocked(deletePurpose).mockResolvedValue(empty);
  window.history.replaceState(null, "", "/purpose#check-in");
  render(<PurposePage />);
  await screen.findByText("How did it go?");
  expect(window.location.hash).toBe("");
  const status = screen.getByRole("status");
  radio("I did the smaller version");
  click("Save check-in");
  await screen.findByText("Edit today’s check-in");
  expect(status).toHaveTextContent("Check-in recorded.");
  expect(savePurpose).toHaveBeenCalledWith("a", "r1", {
    experiments: [{ ...experiment, checkins: [{ day, outcome: "smaller", energy: null, note: "" }] }],
  });
  click("Clear my path");
  click("Permanently clear path");
  await waitFor(() => expect(deletePurpose).toHaveBeenCalledWith("a", "r2"));
  expect(await screen.findByText("Choose one value")).toBeVisible();
  expect(localStorage.getItem(GUEST_PATH_KEY)).toBeNull();
});

it("blocks stale reviews, keeps typed reflections accessible, and never falls back to device storage", async () => {
  mockMember = "a";
  jest.mocked(getPurpose).mockResolvedValue(saved);
  jest.mocked(savePurpose).mockRejectedValue(new ApiError(409, "Stale"));
  window.history.replaceState(null, "", "/purpose#review");
  render(<PurposePage />);
  await screen.findByText("Is this worth another try?");
  radio("Set it aside");
  fill("What did you learn?", "A different direction.");
  click("Finish review");
  expect(await screen.findByRole("alert")).toHaveTextContent("newer copy");
  expect(screen.getByLabelText("What did you learn?")).toHaveValue("A different direction.");
  expect(button("Download attempted save with notes")).toBeEnabled();
  expect(button("Finish review")).toBeDisabled();
  expect(localStorage.getItem(GUEST_PATH_KEY)).toBeNull();
});

it("refuses to show a different account’s result and discards old state on account changes", async () => {
  mockMember = "a";
  jest.mocked(getPurpose).mockResolvedValue(saved);
  const { rerender } = render(<PurposePage />);
  await screen.findByText(experiment.moment);
  mockMember = "b";
  rerender(<PurposePage />);
  expect(screen.queryByText(experiment.moment)).toBeNull();
  expect(await screen.findByRole("alert")).toHaveTextContent(/check your connection and account/i);
  expect(screen.queryByText(experiment.moment)).toBeNull();
  expect(screen.queryByText("Start my experiment")).toBeNull();
});

it("keeps a second visitor's session separate from an existing browser copy", async () => {
  localStorage.setItem(GUEST_PATH_KEY, raw);
  render(<PurposePage />);
  click("Start a separate plan");
  expect(screen.queryByText(experiment.moment)).toBeNull();
  fill(/What happened in that moment/, "A second person's memory");
  chooseStarter();
  expect(screen.queryByLabelText(/Keep this path/)).toBeNull();
  click("Start my experiment");
  expect(await screen.findByText("A second person's memory")).toBeVisible();
  expect(screen.queryByText("Keep in this browser")).toBeNull();
  expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/login?from=purpose");
  click("Clear my path");
  click("Permanently clear path");
  await screen.findByText("Choose one value");
  expect(localStorage.getItem(GUEST_PATH_KEY)).toBe(raw);
  expect(savePurpose).not.toHaveBeenCalled();
  expect(deletePurpose).not.toHaveBeenCalled();
});

it("confirms removal of only the separate browser copy after a member import", async () => {
  mockMember = "a";
  jest.mocked(getPurpose).mockResolvedValue(empty);
  jest.mocked(savePurpose).mockResolvedValue(saved);
  localStorage.setItem(GUEST_PATH_KEY, raw);
  render(<PurposePage />);
  await screen.findByText("Preview my browser copy");
  click("Preview my browser copy");
  click("Copy to my account");
  await screen.findByText(experiment.moment);
  click("Clear browser copy");
  click("Cancel");
  expect(localStorage.getItem(GUEST_PATH_KEY)).toBe(raw);
  click("Clear browser copy");
  click("Permanently clear browser copy");
  expect(await screen.findByText(experiment.moment)).toBeVisible();
  expect(screen.queryByText("Preview my browser copy")).toBeNull();
  expect(localStorage.getItem(GUEST_PATH_KEY)).toBeNull();
  expect(savePurpose).toHaveBeenCalledTimes(1);
  expect(deletePurpose).not.toHaveBeenCalled();
});

it("brings over the selected idea once and leaves the choice of saving to the member", async () => {
  mockMember = "a";
  jest.mocked(getPurpose).mockResolvedValue(empty);
  bringIdea("a", "explain");
  render(<PurposePage />);
  expect(await screen.findByLabelText("One action")).toHaveValue(ideaText("explain"));
  expect(savePurpose).not.toHaveBeenCalled();
  expect(takeIdea("a")).toBeUndefined();
  expect(localStorage).toHaveLength(0);
  click("Start with a blank plan");
  expect(screen.getByText(/what matters to you right now/i)).toBeVisible();
});

it("keeps an active experiment intact when opening an idea", async () => {
  mockMember = "a";
  jest.mocked(getPurpose).mockResolvedValue(saved);
  bringIdea("a", "connect");
  render(<PurposePage />);
  expect(await screen.findByText(ideaText("connect"))).toBeVisible();
  expect(screen.getByText(experiment.action)).toBeVisible();
  expect(screen.queryByText("Try this idea next")).toBeNull();
  click("Dismiss idea");
  expect(screen.queryByText(ideaText("connect"))).toBeNull();
  expect(savePurpose).not.toHaveBeenCalled();
});

it("discards a draft if the planner opens with a different account", async () => {
  mockMember = "a";
  jest.mocked(getPurpose).mockResolvedValue(empty);
  bringIdea("b", "listen");
  render(<PurposePage />);
  expect(await screen.findByText(/what matters to you right now/i)).toBeVisible();
  expect(takeIdea("b")).toBeUndefined();
  expect(screen.queryByText(ideaText("listen"))).toBeNull();
});

it("lets a member start from a guide without opening or changing a guest copy", async () => {
  mockMember = "a";
  jest.mocked(getPurpose).mockResolvedValue(empty);
  localStorage.setItem(GUEST_PATH_KEY, raw);
  window.history.replaceState(null, "", "/purpose#try-create");
  render(<PurposePage />);
  expect(await screen.findByLabelText("One action")).toHaveValue("Draw one object on the table for five minutes.");
  expect(screen.queryByText(experiment.moment)).toBeNull();
  expect(localStorage.getItem(GUEST_PATH_KEY)).toBe(raw);
});

it("does not remove a copy changed in a second tab after confirmation began", async () => {
  localStorage.setItem(GUEST_PATH_KEY, raw);
  render(<PurposePage />);
  click("Clear browser copy");
  localStorage.setItem(GUEST_PATH_KEY, raw + " ");
  click("Permanently clear browser copy");
  expect(await screen.findByRole("alert")).toHaveTextContent("browser copy changed");
  expect(localStorage.getItem(GUEST_PATH_KEY)).toBe(raw + " ");
});

it("revalidates an all-space strength when the choice step remounts", () => {
  render(<PurposePage />);
  radio(/Belonging/);
  click("Find a direction");
  click("+ Add my own strength");
  fill(/Add my own strength/, "    ");
  radio("a friend");
  click("Back");
  click("Find a direction");
  expect(screen.getByLabelText("Add my own strength")).toBeInvalid();
  click("Plan an experiment");
  expect(screen.getByLabelText("Add my own strength")).toBeVisible();
});

const kept = { ...experiment, checkins: [{ day, outcome: "tried", energy: "more", note: "" }],
  review: { day, decision: "keep", learning: "I want company." } };
const twoDone = { experiments: [kept, { ...kept, direction: "A later direction.", review: { ...kept.review, decision: "release", learning: "Not alone." } }] };
const choose = (file: unknown) =>
  fireEvent.change(screen.getByLabelText("Open a copy I saved"), { target: { files: [file] } });
// jsdom has no Blob.text().
const saveFile = (text: string) => ({ size: text.length, text: async () => text });

it("turns what several experiments share into the next direction", async () => {
  localStorage.setItem(GUEST_PATH_KEY, JSON.stringify(twoDone));
  render(<PurposePage />);
  click("Open my path");
  click("Look across my experiments");
  expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();
  expect(screen.getByText("Curiosity").parentElement).toHaveTextContent("Curiosity in 2 of 2");
  expect(screen.getByText("I want company.")).toBeVisible();
  expect(screen.getByText("Not alone.")).toBeVisible();
  const sentence = screen.getByLabelText("The direction I want to follow now");
  expect(sentence).toHaveValue(experiment.direction);
  fireEvent.change(sentence, { target: { value: "  Learn alongside people.  " } });
  click("Plan a step in this direction");
  expect(screen.getByText("Learn alongside people.")).toBeVisible();
  radio(/Bring someone in/);
  expect(screen.getByLabelText("One action")).toHaveValue(
    "Invite someone to join me, or show them what came of my last experiment. Ask what they’d like more of.",
  );
  radio(/The same again/);
  expect(screen.getByLabelText("One action")).toHaveValue(experiment.action);
  radio(/Give it more time/);
  expect(screen.getByRole("radio", { name: "15 min" })).toBeChecked();
  click("Start my experiment");
  await screen.findByText(/Experiment 3/);
  const { experiments } = JSON.parse(localStorage.getItem(GUEST_PATH_KEY)!);
  expect(experiments).toHaveLength(3);
  expect(experiments.slice(0, 2)).toEqual(twoDone.experiments);
  expect(experiments[2]).toMatchObject({
    direction: "Learn alongside people.", minutes: 15, start_day: day, checkins: [], review: null,
  });
});

it("lets someone look back mid-experiment without starting another", () => {
  localStorage.setItem(GUEST_PATH_KEY, JSON.stringify({ experiments: [...twoDone.experiments, experiment] }));
  render(<PurposePage />);
  click("Open my path");
  click("Look across my experiments");
  expect(screen.queryByText("Plan a step in this direction")).toBeNull();
  click("Back to my path");
  expect(button("Check in")).toBeVisible();
});

it("starts from a worked example and keeps the moment already written", () => {
  render(<PurposePage />);
  fill(/What happened in that moment/, "The last day at work");
  click("Who am I now that things have changed?");
  expect(screen.getByDisplayValue(/ordinary day used to give me/)).toBe(screen.getByLabelText("One action"));
  expect(screen.getByText("The last day at work")).toBeVisible();
});

it("carries a guest path to another device in a file, without saving or sending it", async () => {
  localStorage.setItem(GUEST_PATH_KEY, raw);
  const { unmount } = render(<PurposePage />);
  click("Open my path");
  fireEvent.click(screen.getAllByRole("button", { name: "Save a copy to open later" })[0]);
  const [name, , text] = jest.mocked(download).mock.lastCall!;
  expect(name).toBe("my-purpose-path.json");
  unmount();
  localStorage.clear();
  render(<PurposePage />);
  choose(saveFile("My purpose path"));
  expect(await screen.findByRole("alert")).toHaveTextContent(/couldn’t open that file/);
  choose(saveFile(text));
  expect(await screen.findByText(experiment.moment)).toBeVisible();
  expect(button("Keep in this browser")).toBeVisible();
  expect(localStorage.getItem(GUEST_PATH_KEY)).toBeNull();
  expect(savePurpose).not.toHaveBeenCalled();
});

it("replaces an older path on this device only after someone confirms", async () => {
  localStorage.setItem(GUEST_PATH_KEY, raw);
  render(<PurposePage />);
  click("Open my path");
  choose(saveFile(JSON.stringify(twoDone)));
  await screen.findByText("Replace the path that’s open?");
  expect(screen.getByText("A later direction.")).toBeVisible();
  expect(localStorage.getItem(GUEST_PATH_KEY)).toBe(raw);
  click("Cancel");
  expect(screen.getByText(experiment.moment)).toBeVisible();
  choose(saveFile(JSON.stringify(twoDone)));
  await screen.findByText("Replace the path that’s open?");
  click("Save a copy to open later");
  expect(JSON.parse(jest.mocked(download).mock.lastCall![2] as string)).toEqual(path);
  click("Replace my path");
  await screen.findByText("Not alone.");
  expect(JSON.parse(localStorage.getItem(GUEST_PATH_KEY)!)).toEqual(twoDone);
  expect(savePurpose).not.toHaveBeenCalled();
});

it("never replaces a path that changed in another tab", async () => {
  localStorage.setItem(GUEST_PATH_KEY, raw);
  render(<PurposePage />);
  click("Open my path");
  choose(saveFile(JSON.stringify(twoDone)));
  await screen.findByText("Replace the path that’s open?");
  const newer = raw.replace(experiment.moment, "newer guest copy");
  localStorage.setItem(GUEST_PATH_KEY, newer);
  click("Replace my path");
  expect(await screen.findByRole("alert")).toHaveTextContent(/newer copy/);
  expect(localStorage.getItem(GUEST_PATH_KEY)).toBe(newer);
});

it("previews a member's file before copying it and leaves a separate browser copy alone", async () => {
  mockMember = "a";
  jest.mocked(getPurpose).mockResolvedValue(empty);
  jest.mocked(savePurpose).mockResolvedValue(saved);
  localStorage.setItem(GUEST_PATH_KEY, "someone else's copy");
  render(<PurposePage />);
  await screen.findByText("Choose one value");
  choose(saveFile(raw));
  await screen.findByText("Copy this path to your account?");
  expect(savePurpose).not.toHaveBeenCalled();
  expect(screen.queryByText("Clear browser copy")).toBeNull();
  click("Copy to my account");
  await screen.findByText(experiment.moment);
  expect(savePurpose).toHaveBeenCalledWith("a", null, path);
  expect(localStorage.getItem(GUEST_PATH_KEY)).toBe("someone else's copy");
});

it("adds a daily reminder that never names the plan", async () => {
  render(<PurposePage />);
  chooseStarter();
  click("Start my experiment");
  fireEvent.change(await screen.findByLabelText("A daily nudge until then"), { target: { value: "23:59" } });
  click("Add daily reminder");
  const [name, , text] = jest.mocked(download).mock.lastCall!;
  expect(name).toBe("daily-reminder.ics");
  expect(text).toContain("T235900");
  expect(text).toContain("COUNT=7");
  expect(text).not.toContain(experiment.action);
});
