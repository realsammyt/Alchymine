import type { PurposeExperiment, PurposePath } from "@/lib/purpose";
import { purposeText, reminderCalendar, reviewCalendar } from "@/lib/purposeExport";

function experiment(
  overrides: Partial<PurposeExperiment> = {},
): PurposeExperiment {
  return {
    value: "Honesty",
    strength: "Patient listening",
    audience: "My younger brother",
    moment: "",
    direction: "Be someone people can think out loud with",
    action: "Ask one open question and wait",
    cue: "After dinner",
    fallback: "Send one kind text",
    signal: "He talks for longer",
    minutes: 15,
    start_day: "2026-12-01",
    review_day: "2026-12-08",
    checkins: [],
    review: null,
    ...overrides,
  };
}

describe("purposeText", () => {
  const path: PurposePath = {
    experiments: [
      experiment({
        checkins: [
          {
            day: "2026-12-02",
            outcome: "tried",
            energy: "more",
            note: "Line one\r\nLine two",
          },
          { day: "2026-12-03", outcome: "blocked", energy: null, note: "" },
        ],
        review: {
          day: "2026-12-08",
          decision: "adjust",
          learning: "Mornings work better",
        },
      }),
      experiment({
        direction: "Make things with my hands",
        minutes: 5,
        moment: "Fixing the shelf",
      }),
    ],
  };
  const text = purposeText(path);

  it("includes every answer, in order, oldest experiment first", () => {
    for (const piece of [
      "2 experiments",
      "Experiment 1 of 2",
      "What matters to me: Honesty",
      "A strength I bring: Patient listening",
      "Who it helps: My younger brother",
      "Direction I'm testing: Be someone people can think out loud with",
      "Small action: Ask one open question and wait",
      "Time: 15 minutes",
      "When I'll do it (cue): After dinner",
      "Smaller fallback: Send one kind text",
      "A sign it's helping: He talks for longer",
      "Started 1 December 2026. Look back on 8 December 2026.",
    ]) {
      expect(text).toContain(piece);
    }
    expect(text.indexOf("Experiment 1 of 2")).toBeLessThan(
      text.indexOf("Experiment 2 of 2"),
    );
    expect(text).toContain("Direction I'm testing: Make things with my hands");
    expect(text).toContain("Time: 5 minutes");
  });

  it("marks empty answers instead of dropping them", () => {
    expect(text).toContain("A moment it showed up: (not noted)");
    expect(text).toContain("A moment it showed up: Fixing the shelf");
  });

  it("writes check-ins and the look-back readably, keeping multi-line notes", () => {
    expect(text).toContain("Check-ins (2)");
    expect(text).toContain("2 December 2026: Tried it, more energy.");
    expect(text).toContain("Note: Line one\n        Line two");
    expect(text).toContain("3 December 2026: Something got in the way.");
    expect(text).toContain("8 December 2026: Adjust it.");
    expect(text).toContain("What I learned: Mornings work better");
    expect(text).toContain("Check-ins (0)\n  None yet.");
    expect(text).toContain("Look-back\n  Not yet.");
    expect(text).not.toContain("\r");
  });

  it("handles an empty path and an unreadable day without throwing", () => {
    expect(purposeText({ experiments: [] })).toContain("No experiments yet.");
    expect(
      purposeText({ experiments: [experiment({ start_day: "soon" })] }),
    ).toContain("Started soon.");
  });
});

describe("reviewCalendar", () => {
  const now = new Date(Date.UTC(2026, 11, 13, 9, 5, 7, 123));
  const ics = reviewCalendar("2026-12-08", now);
  const lines = ics.split("\r\n");
  const unfolded = ics.replace(/\r\n /g, "");

  it("is a CRLF-terminated VCALENDAR with one all-day VEVENT", () => {
    expect(ics.startsWith("BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:")).toBe(
      true,
    );
    expect(ics.endsWith("END:VEVENT\r\nEND:VCALENDAR\r\n")).toBe(true);
    expect(ics.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
    expect(unfolded).toContain("\r\nDTSTART;VALUE=DATE:20261208\r\n");
    expect(unfolded).toContain("\r\nDTEND;VALUE=DATE:20261209\r\n");
    expect(unfolded).toContain("\r\nDTSTAMP:20261213T090507Z\r\n");
    expect(unfolded.match(/BEGIN:VEVENT/g)).toHaveLength(1);
  });

  it("has no alarm, URL or personal data, and escapes its text", () => {
    expect(unfolded).not.toMatch(/VALARM|URL|http|ATTENDEE|ORGANIZER/);
    expect(unfolded).toContain(
      "SUMMARY:Look back on your purpose experiment\r\n",
    );
    expect(unfolded).toMatch(
      /DESCRIPTION:A few quiet minutes: what did you try\\, /,
    );
    expect(unfolded).not.toMatch(/[^\\],/);
  });

  it("folds every line to at most 75 octets", () => {
    for (const line of lines) {
      expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    }
    expect(lines.some((line) => line.startsWith(" "))).toBe(true);
  });

  it("rolls the end date over month and year ends, and leap days", () => {
    expect(reviewCalendar("2026-12-31", now)).toContain(
      "DTEND;VALUE=DATE:20270101",
    );
    expect(reviewCalendar("2028-02-28", now)).toContain(
      "DTEND;VALUE=DATE:20280229",
    );
    expect(reviewCalendar("2028-02-29", now)).toContain(
      "DTEND;VALUE=DATE:20280301",
    );
  });

  it("gives each file a unique UID", () => {
    const uid = (s: string) =>
      /\r\nUID:([^\r]+)/.exec(s.replace(/\r\n /g, ""))?.[1];
    expect(uid(ics)).toBeTruthy();
    expect(uid(reviewCalendar("2026-12-08", now))).not.toBe(uid(ics));
  });

  it("uses only 128 bits of Web Crypto randomness for the event UID", () => {
    const bytes = Uint8Array.from({ length: 16 }, (_, index) => index);
    const random = jest.spyOn(crypto, "getRandomValues").mockReturnValueOnce(bytes);
    try {
      const calendar = reviewCalendar("2026-12-08", now);
      expect(random).toHaveBeenCalledWith(new Uint8Array(16));
      expect(calendar).toContain("\r\nUID:000102030405060708090a0b0c0d0e0f\r\n");
    } finally {
      random.mockRestore();
    }
  });

  it.each([
    "",
    "2026-2-8",
    "2026-02-30",
    "2027-02-29",
    "2026-13-01",
    "20261208",
    "2026-12-08T00:00",
  ])("rejects %p", (day) => {
    expect(() => reviewCalendar(day, now)).toThrow(RangeError);
  });

  it("rejects an invalid clock", () => {
    expect(() => reviewCalendar("2026-12-08", new Date(NaN))).toThrow(
      RangeError,
    );
  });
});

describe("reminderCalendar", () => {
  const now = new Date(Date.UTC(2026, 11, 13, 9, 5, 7));
  const reminder = (from: string, to: string, time = "08:30") =>
    reminderCalendar(from, to, time, now).replace(/\r\n /g, "");

  it("repeats daily at a floating local time and stops the day before the review", () => {
    const ics = reminder("2026-12-28", "2027-01-04");
    expect(ics).toContain("\r\nDTSTART:20261228T083000\r\n");
    expect(ics).toContain("\r\nRRULE:FREQ=DAILY;COUNT=7\r\n");
    expect(ics).toContain("\r\nBEGIN:VALARM\r\n");
    expect(ics).toMatch(/END:VALARM\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n$/);
    expect(ics).not.toMatch(/URL|http|ATTENDEE|ORGANIZER/);
  });

  it("caps a distant review at the 90 check-ins an experiment can hold", () => {
    expect(reminder("2026-12-28", "9999-12-30")).toContain("COUNT=90\r\n");
  });

  it("starts tomorrow once today's time has passed", () => {
    const evening = new Date(2026, 11, 28, 20, 0);
    const at = (time: string, to = "2027-01-04") => reminderCalendar("2026-12-28", to, time, evening);
    expect(at("07:45")).toContain("DTSTART:20261229T074500\r\nDURATION:PT15M\r\nRRULE:FREQ=DAILY;COUNT=6\r\n");
    expect(at("20:00")).toContain("DTSTART:20261228T200000\r\n");
    expect(() => at("07:45", "2026-12-29")).toThrow(RangeError);
  });

  it.each([
    ["2026-12-28", "2026-12-28", "08:30"],
    ["2026-12-28", "2026-12-27", "08:30"],
    ["2026-12-28", "2027-01-04", ""],
    ["2026-12-28", "2027-01-04", "24:00"],
    ["2026-02-30", "2027-01-04", "08:30"],
  ])("rejects %p to %p at %p", (from, to, time) => {
    expect(() => reminder(from, to, time)).toThrow(RangeError);
  });
});
