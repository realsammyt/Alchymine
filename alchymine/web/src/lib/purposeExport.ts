/**
 * Take-home copies of a purpose path, built entirely in the browser.
 *
 * `purposeText` is the person's whole journal as plain text, to save or
 * print. `pathCopy` is the same path as a file the planner can reopen.
 * The calendar files carry nothing personal: an event says what to do,
 * never what the experiment was, so a synced or shared calendar leaks no
 * reflection.
 */
import type {
  PurposeCheckin,
  PurposeExperiment,
  PurposePath,
} from "@/lib/purpose";
import { anchorDayLabel, dayKeyMinus, localDayKey, parseDayKey } from "@/lib/localDay";

const DAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/** The UTC parts of a real `YYYY-MM-DD` day, or `null` (rejects 2026-02-30). */
function dayParts(day: string): [number, number, number] | null {
  const match = DAY_PATTERN.exec(day);
  if (!match) return null;
  const [year, month, date] = match.slice(1).map(Number);
  const check = new Date(Date.UTC(year, month - 1, date));
  return check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === date
    ? [year, month, date]
    : null;
}

function readableDay(day: string): string {
  return dayParts(day) ? anchorDayLabel(parseDayKey(day)) : day || "not set";
}

/** A labelled answer; later lines of a multi-line answer stay indented under it. */
function field(label: string, value: string, indent = ""): string {
  const text = value.replace(/\r\n?/g, "\n").trim() || "(not noted)";
  return `${indent}${label}: ${text.split("\n").join(`\n${indent}    `)}`;
}

const OUTCOME: Record<PurposeCheckin["outcome"], string> = {
  tried: "Tried it",
  smaller: "Did the smaller version",
  blocked: "Something got in the way",
};

const ENERGY: Record<NonNullable<PurposeCheckin["energy"]>, string> = {
  more: "more energy",
  same: "about the same energy",
  less: "less energy",
};

const DECISION = {
  keep: "Keep it",
  adjust: "Adjust it",
  release: "Set it aside",
} as const;

function experimentText(
  exp: PurposeExperiment,
  index: number,
  total: number,
): string {
  const lines = [
    `Experiment ${index + 1} of ${total}`,
    "-".repeat(30),
    `Started ${readableDay(exp.start_day)}. Look back on ${readableDay(exp.review_day)}.`,
    "",
    field("What matters to me", exp.value),
    field("A strength I bring", exp.strength),
    field("Who it helps", exp.audience),
    field("A moment it showed up", exp.moment),
    field("Direction I'm testing", exp.direction),
    "",
    field("Small action", exp.action),
    field("Time", `${exp.minutes} minutes`),
    field("When I'll do it (cue)", exp.cue),
    field("Smaller fallback", exp.fallback),
    field("A sign it's helping", exp.signal),
    "",
    `Check-ins (${exp.checkins.length})`,
  ];
  if (exp.checkins.length === 0) lines.push("  None yet.");
  for (const c of exp.checkins) {
    const energy = c.energy ? `, ${ENERGY[c.energy]}` : "";
    lines.push(`  ${readableDay(c.day)}: ${OUTCOME[c.outcome]}${energy}.`);
    if (c.note.trim()) lines.push(field("Note", c.note, "    "));
  }
  lines.push("", "Look-back");
  if (exp.review) {
    lines.push(
      `  ${readableDay(exp.review.day)}: ${DECISION[exp.review.decision]}.`,
      field("What I learned", exp.review.learning, "    "),
    );
  } else {
    lines.push("  Not yet.");
  }
  return lines.join("\n");
}

/** The whole path as a plain UTF-8 text journal, oldest experiment first. */
export function purposeText(path: PurposePath): string {
  const { experiments } = path;
  const header = [
    "My purpose path",
    "=".repeat(30),
    experiments.length === 1
      ? "1 experiment"
      : `${experiments.length} experiments`,
  ].join("\n");
  const body = experiments.length
    ? experiments.map((exp, i) => experimentText(exp, i, experiments.length))
    : ["No experiments yet."];
  return `${[header, ...body].join("\n\n")}\n`;
}

/** A copy the planner can open again. It holds exactly what a save would. */
export function pathCopy(path: PurposePath): string {
  return JSON.stringify(path, null, 2);
}

/** RFC 5545 TEXT escaping (section 3.3.11). */
function icsText(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r\n?|\n/g, "\\n");
}

/** Fold to 75 octets per line (section 3.1), never splitting a UTF-8 character. */
function fold(line: string): string {
  const parts: string[] = [];
  let current = "";
  let octets = 0;
  for (const ch of line) {
    const cp = ch.codePointAt(0)!;
    const size = cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
    // Continuation lines spend one octet on their leading space.
    if (octets + size > (parts.length ? 74 : 75)) {
      parts.push(current);
      current = "";
      octets = 0;
    }
    current += ch;
    octets += size;
  }
  parts.push(current);
  return parts.join("\r\n ");
}

const compactDay = ([y, m, d]: [number, number, number]) =>
  `${y}${String(m).padStart(2, "0")}${String(d).padStart(2, "0")}`;

/** The UTC-stamped envelope both calendar files share. */
function calendar(event: string[], now: Date): string {
  const stamp = now
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
  // Opaque event ID (RFC 7986 §5.3). getRandomValues also works on local
  // HTTP installations where randomUUID may be unavailable.
  const uid = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Alchymine//Purpose Path//EN",
    "CALSCALE:GREGORIAN",
    "BEGIN:VEVENT",
    `UID:${uid}`,
    `DTSTAMP:${stamp}`,
    "TRANSP:TRANSPARENT",
    // Last, because an alarm has to follow every property of its event.
    ...event,
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  return `${lines.map(fold).join("\r\n")}\r\n`;
}

/**
 * An `.ics` file holding one all-day event on `reviewDay` (`YYYY-MM-DD`,
 * the person's local day), with no alarm and nothing personal in it.
 *
 * Throws `RangeError` for anything that is not a real calendar day.
 */
export function reviewCalendar(
  reviewDay: string,
  now: Date = new Date(),
): string {
  const parts = dayParts(reviewDay);
  if (!parts || Number.isNaN(now.getTime())) {
    throw new RangeError(
      `Not a valid review day: ${JSON.stringify(reviewDay)}`,
    );
  }
  const [year, month, date] = parts;
  const next = new Date(Date.UTC(year, month - 1, date + 1));
  const end = compactDay([
    next.getUTCFullYear(),
    next.getUTCMonth() + 1,
    next.getUTCDate(),
  ]);
  return calendar(
    [
      `DTSTART;VALUE=DATE:${compactDay(parts)}`,
      `DTEND;VALUE=DATE:${end}`,
      `SUMMARY:${icsText("Look back on your purpose experiment")}`,
      `DESCRIPTION:${icsText(
        "A few quiet minutes: what did you try, what did you notice, and " +
          "would you like to keep, adjust or set aside this experiment?",
      )}`,
    ],
    now,
  );
}

/**
 * A daily reminder at `time` (`HH:MM`) from `today` until the day before
 * `reviewDay`. It starts tomorrow if that time has already passed. The time floats, so it follows the person's own clock when
 * they travel. The text never mentions what the experiment is.
 *
 * Throws `RangeError` for an invalid time or when none fit before the review.
 */
export function reminderCalendar(
  today: string,
  reviewDay: string,
  time: string,
  now: Date = new Date(),
): string {
  const until = dayParts(reviewDay);
  const clock = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  const utc = ([y, m, d]: [number, number, number]) => Date.UTC(y, m - 1, d);
  const passed = clock && today === localDayKey(now)
    && Number(clock[1]) * 60 + Number(clock[2]) < now.getHours() * 60 + now.getMinutes();
  const from = dayParts(passed ? localDayKey(dayKeyMinus(today, -1)) : today);
  const days = from && until ? (utc(until) - utc(from)) / 86_400_000 : 0;
  if (!from || !clock || days < 1 || Number.isNaN(now.getTime())) {
    throw new RangeError("Not a valid reminder");
  }
  return calendar(
    [
      `DTSTART:${compactDay(from)}T${clock[1]}${clock[2]}00`,
      "DURATION:PT15M",
      // An experiment holds at most 90 check-ins.
      `RRULE:FREQ=DAILY;COUNT=${Math.min(days, 90)}`,
      `SUMMARY:${icsText("A few minutes for your experiment")}`,
      `DESCRIPTION:${icsText(
        "Try your action, or the smaller version. If today isn't the day, " +
          "skip it. You can delete the whole series whenever you like.",
      )}`,
      "BEGIN:VALARM",
      "ACTION:DISPLAY",
      "TRIGGER:PT0M",
      `DESCRIPTION:${icsText("A few minutes for your experiment")}`,
      "END:VALARM",
    ],
    now,
  );
}
