/**
 * Take-home copies of a purpose path, built entirely in the browser.
 *
 * `purposeText` is the person's whole journal as plain text, to save or
 * print. `reviewCalendar` is a calendar file for the look-back day that
 * carries nothing personal: the event says what to do, never what the
 * experiment was, so a synced or shared calendar leaks no reflection.
 */
import type {
  PurposeCheckin,
  PurposeExperiment,
  PurposePath,
} from "@/lib/purpose";
import { anchorDayLabel, parseDayKey } from "@/lib/localDay";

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
    `DTSTART;VALUE=DATE:${compactDay(parts)}`,
    `DTEND;VALUE=DATE:${end}`,
    `SUMMARY:${icsText("Look back on your purpose experiment")}`,
    `DESCRIPTION:${icsText(
      "A few quiet minutes: what did you try, what did you notice, and " +
        "would you like to keep, adjust or set aside this experiment?",
    )}`,
    "TRANSP:TRANSPARENT",
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  return `${lines.map(fold).join("\r\n")}\r\n`;
}
