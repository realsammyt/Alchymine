import { fireEvent, render, screen, within } from "@testing-library/react";
import type { GrowthSummary } from "@/lib/api";
import WeeklyReview from "../WeeklyReview";

type Row = GrowthSummary["events"][number];

function summary(days: number, start_day: string, events: Row[]): GrowthSummary {
  return {
    days,
    start_day,
    end_day: "2026-12-14",
    events,
    registrations: 3,
    saved_paths: 1,
    waitlist: {
      total: 0,
      pending: 0,
      invited: 0,
      registered: 0,
      by_interest: { beta: 0, blueprint: 0, founding: 0, pro: 0 },
    },
  };
}
const ev = (day: string, event: string, count: number, channel = "partner"): Row => ({
  day,
  event,
  count,
  channel,
});

// 30-day view: 2026-11-15 to today 2026-12-14. Week 1 is 11-30..12-06, week 2 is 12-07..12-13.
const month = summary(30, "2026-11-15", [
  ev("2026-11-29", "guide_view", 100), // before week 1
  ev("2026-11-30", "guide_view", 4), // first day of week 1
  ev("2026-12-06", "guide_view", 6), // last day of week 1
  ev("2026-12-07", "guide_view", 1), // first day of week 2
  ev("2026-12-13", "guide_view", 2), // last day of week 2
  ev("2026-12-14", "guide_view", 50), // today, partial
  ev("2026-12-02", "plan_created", 2),
  ev("2026-12-03", "plan_download", 1),
  ev("2026-12-10", "purpose_start", 5),
  ev("2026-12-10", "guide_view", 40, "social"),
  ev("2026-12-10", "landing_view", 40),
]);

const writeText = jest.fn();
const record = () => screen.getByLabelText("Decision record (plain text)") as HTMLTextAreaElement;
const cells = (name: string) =>
  within(screen.getByRole("row", { name: new RegExp("^" + name) }))
    .getAllByRole("cell")
    .map((c) => c.textContent);

beforeEach(() => {
  writeText.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
});
afterEach(() => {
  Reflect.deleteProperty(navigator, "clipboard");
});

it("starts collapsed and compares the last two complete UTC weeks for one channel", () => {
  const { container } = render(<WeeklyReview data={month} channel="partner" />);
  expect(container.querySelector("details")).not.toHaveAttribute("open");
  expect(screen.getByText("Review the last two weeks").tagName).toBe("SUMMARY");
  expect(
    screen.getByText(/Week 1 is 2026-11-30 to 2026-12-06\. Week 2 is 2026-12-07 to 2026-12-13\./),
  ).toHaveTextContent("Today, 2026-12-14, is partial and left out.");
  expect(cells("Guide views")).toEqual(["10", "3", "-7"]);
  expect(cells("Planner starts")).toEqual(["0", "5", "+5"]);
  expect(cells("New plans")).toEqual(["2", "0", "-2"]);
  expect(cells("Text downloads")).toEqual(["1", "0", "-1"]);
  expect(screen.queryByText(/landing/i)).toBeNull();
  expect(record().value).toContain(
    [
      "Week 1 (UTC): 2026-11-30 to 2026-12-06",
      "Week 2 (UTC): 2026-12-07 to 2026-12-13",
      "Left out: 2026-12-14, today, partial",
      "Browser reports, week 1 to week 2:",
      "Guide views: 10 to 3 (-7)",
      "Planner starts: 0 to 5 (+5)",
      "New plans: 2 to 0 (-2)",
      "Text downloads: 1 to 0 (-1)",
    ].join("\n"),
  );
  expect(record().value).not.toMatch(/%|rate of|visitor/i);
});

it("needs exactly 14 complete days before today", () => {
  const { rerender } = render(
    <WeeklyReview data={summary(15, "2026-11-30", [])} channel="partner" />,
  );
  expect(screen.getByText(/Week 1 is 2026-11-30 to 2026-12-06/)).toBeInTheDocument();
  rerender(<WeeklyReview data={summary(14, "2026-12-01", [])} channel="partner" />);
  expect(screen.queryByRole("table")).toBeNull();
  expect(screen.getByText(/30 or 90 day view/, { selector: "p" })).toBeInTheDocument();
});

it("explains why the 7-day view or missing data can't show two weeks", () => {
  const week = summary(7, "2026-12-08", [ev("2026-12-10", "guide_view", 9)]);
  const { rerender } = render(<WeeklyReview data={week} channel="partner" />);
  expect(screen.queryByRole("table")).toBeNull();
  expect(
    screen.getByText(/The 7-day view ends today, a partial day, so it can.t hold two full weeks\./, { selector: "p" }),
  ).toHaveTextContent("needs 14 complete UTC days, so use the 30 or 90 day view");
  expect(record().value).toMatch(/^Browser reports: unavailable\. The 7-day view/m);
  expect(record().value).not.toMatch(/Guide views: /);

  rerender(<WeeklyReview data={null} channel="partner" />);
  expect(screen.getByText(/Counts aren.t available right now\./, { selector: "p" })).toBeInTheDocument();
  expect(record().value).toContain("Browser reports: unavailable. Counts aren't available");
});

it.each(["not-a-day", "2026-02-30", "2026-09-31"])(
  "rejects malformed date %s instead of guessing a window",
  (start_day) => {
    render(<WeeklyReview data={{ ...month, start_day }} channel="partner" />);
    expect(screen.queryByRole("table")).toBeNull();
  },
);

it("shows zeros for a sparse channel and states the opt-out limits", () => {
  render(<WeeklyReview data={month} channel="newsletter" />);
  for (const name of ["Guide views", "Planner starts", "New plans", "Text downloads"]) {
    expect(cells(name)).toEqual(["0", "0", "0"]);
  }
  expect(screen.getByText(/Opt-outs, privacy signals and blockers hide some/, { selector: "p" })).toBeInTheDocument();
  expect(record().value).toMatch(/^Limits: Raw browser reports .*Opt-outs/m);
  expect(record().value).toMatch(/^Alchymine weekly review, Newsletter channel$/m);
});

it("keeps unknown and zero apart and only puts valid whole numbers in the record", () => {
  render(<WeeklyReview data={month} channel="partner" />);
  const replied = screen.getByLabelText("Replied to the follow-up");
  const tried = screen.getByLabelText("Tried the action");
  expect(record().value).toContain("Replied to the follow-up: unknown\nTried the action: unknown");
  expect(record().value).toContain("Responses are separate from browser counts. The return rate is unknown.");

  fireEvent.change(replied, { target: { value: "0" } });
  expect(record().value).toContain("Replied to the follow-up: 0\nTried the action: unknown");

  fireEvent.change(replied, { target: { value: " 4 " } });
  fireEvent.change(tried, { target: { value: "2" } });
  expect(record().value).toContain("Replied to the follow-up: 4\nTried the action: 2");
  expect(tried).not.toHaveAttribute("aria-invalid");

  for (const bad of ["2.5", "-4", "1e2", "Jane at Acme", "5551234567", "+3", "٣"]) {
    fireEvent.change(tried, { target: { value: bad } });
    expect(tried).toHaveAttribute("aria-invalid", "true");
    expect(tried).toHaveAccessibleDescription(/whole number from 0 to 999/);
    expect(record().value).toContain("Tried the action: not recorded, the entry needs fixing");
    expect(record().value).not.toContain(bad);
  }

  fireEvent.change(tried, { target: { value: "5" } });
  expect(tried).toHaveAccessibleDescription("Can't be more than the number who replied.");
  expect(record().value).toContain("Tried the action: not recorded");
  expect(replied).not.toHaveAttribute("aria-invalid");

  fireEvent.change(tried, { target: { value: "" } });
  expect(record().value).toContain("Tried the action: unknown");
});

it("drops pilot tallies when the channel changes", () => {
  const { rerender } = render(<WeeklyReview data={month} channel="partner" />);
  fireEvent.change(screen.getByLabelText("Replied to the follow-up"), { target: { value: "6" } });
  rerender(<WeeklyReview data={month} channel="social" />);
  expect(screen.getByLabelText("Replied to the follow-up")).toHaveValue("");
  expect(record().value).toContain("Replied to the follow-up: unknown");
  expect(cells("Guide views")).toEqual(["0", "40", "+40"]);
});

it("copies exactly the shown record, with nothing stored or sent", async () => {
  const setItem = jest.spyOn(Storage.prototype, "setItem");
  const fetchSpy = jest.fn();
  Object.defineProperty(globalThis, "fetch", { configurable: true, value: fetchSpy });
  render(<WeeklyReview data={month} channel="partner" />);
  expect(record()).toHaveAttribute("readonly");
  expect(record().value).toMatch(
    /\nQuestion for the next session: What did you actually try, and what got in the way\?\n/,
  );
  fireEvent.click(screen.getByRole("button", { name: "Copy record" }));
  await screen.findByText("Record copied. Paste it into your private log.");
  expect(writeText).toHaveBeenCalledTimes(1);
  expect(writeText).toHaveBeenCalledWith(record().value);

  // A changed record clears the stale confirmation.
  fireEvent.change(screen.getByLabelText("Tried the action"), { target: { value: "1" } });
  expect(screen.getByRole("status")).toHaveTextContent("");
  expect(setItem).not.toHaveBeenCalled();
  expect(fetchSpy).not.toHaveBeenCalled();
  setItem.mockRestore();
  Reflect.deleteProperty(globalThis, "fetch");
});

it.each([
  ["denied", () => writeText.mockRejectedValueOnce(new DOMException("denied", "NotAllowedError"))],
  ["missing", () => Reflect.deleteProperty(navigator, "clipboard")],
])("selects the record for manual copy when the clipboard is %s", async (_, setup) => {
  setup();
  render(<WeeklyReview data={month} channel="referral" />);
  fireEvent.click(screen.getByRole("button", { name: "Copy record" }));
  await screen.findByText(/Clipboard unavailable\. The record is selected/);
  const box = record();
  expect(box).toHaveFocus();
  expect([box.selectionStart, box.selectionEnd]).toEqual([0, box.value.length]);
});
