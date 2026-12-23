import { localDayKey, parseDayKey } from "./localDay";
import type { PurposeExperiment, PurposePath } from "./purpose";

export const GUEST_PATH_KEY = "alchymine.guest-purpose.v1";
export const EXPERIMENT_LIMIT = 52;
export const CHECKIN_LIMIT = 90;

function isDay(day: unknown): day is string {
  return typeof day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day)
    && localDayKey(parseDayKey(day)) === day;
}

function text(value: unknown, limit: number, optional = false) {
  return typeof value === "string" && value.length <= limit && (optional || !!value.trim());
}

// Reject unknown fields at every level. A later account import must never
// send unrecognised content from a device, even if the API would reject it.
function hasOnly(object: unknown, fields: string[]): boolean {
  return !!object && typeof object === "object" && !Array.isArray(object)
    && Object.keys(object).every((key) => fields.includes(key));
}

// A device copy is untrusted. Check the complete shape before using it
// for a new experiment, displaying dates or offering an account import.
function isExperiment(item: PurposeExperiment): boolean {
  if (!hasOnly(item, ["strength", "value", "audience", "action", "moment", "direction", "signal",
      "cue", "fallback", "minutes", "start_day", "review_day", "checkins", "review"])
    || !isDay(item.start_day) || !isDay(item.review_day)
    || item.review_day < item.start_day || ![5, 15, 30].includes(item.minutes)
    || ![item.strength, item.value, item.audience].every((v) => text(v, 80))
    || ![item.action, item.cue, item.fallback, item.direction, item.signal].every((v) => text(v, 360))
    || !text(item.moment, 600, true) || !Array.isArray(item.checkins)
    || item.checkins.length > CHECKIN_LIMIT) return false;

  let lastDay = "";
  for (const c of item.checkins) {
    if (!hasOnly(c, ["day", "outcome", "energy", "note"]) || !isDay(c.day) || c.day < item.start_day || c.day <= lastDay
      || !["tried", "smaller", "blocked"].includes(c.outcome)
      || !["more", "same", "less", null].includes(c.energy)
      || !text(c.note, 600, true)) return false;
    lastDay = c.day;
  }
  const review = item.review;
  return review === null || (hasOnly(review, ["day", "decision", "learning"]) && isDay(review.day)
    && review.day >= item.start_day && review.day >= lastDay
    && ["keep", "adjust", "release"].includes(review.decision)
    && text(review.learning, 600));
}

export function validPath(path: PurposePath): boolean {
  const items = path?.experiments;
  return hasOnly(path, ["experiments"]) && Array.isArray(items)
    && items.length > 0 && items.length <= EXPERIMENT_LIMIT
    && items.every((item, i) => isExperiment(item) && (!!item.review || i === items.length - 1));
}

export function readDevicePath(raw: string): PurposePath | null {
  try {
    const path: PurposePath = JSON.parse(raw);
    return validPath(path) ? path : null;
  } catch {
    // Never replace an unreadable saved path with a blank one.
    return null;
  }
}

// Larger than a full path of 52 experiments in any script.
const FILE_LIMIT = 16_000_000;

/** A chosen file is as untrusted as a device copy and gets the same checks. */
export async function readPathFile(file: File): Promise<PurposePath | null> {
  return file.size > FILE_LIMIT ? null : readDevicePath(await file.text());
}

export function deviceCopy(): string | null {
  try {
    return localStorage.getItem(GUEST_PATH_KEY);
  } catch {
    return null;
  }
}

export class DeviceConflict extends Error {}

/** Compare with the copy that was opened. Serialize multi-tab saves where supported. */
export async function saveDevicePath(previous: string | null, path: PurposePath | null) {
  if (path && !validPath(path)) throw new TypeError("Invalid purpose path");
  const write = () => {
    if (localStorage.getItem(GUEST_PATH_KEY) !== previous) throw new DeviceConflict();
    const raw = path && JSON.stringify(path);
    if (raw) localStorage.setItem(GUEST_PATH_KEY, raw);
    else localStorage.removeItem(GUEST_PATH_KEY);
    return raw;
  };
  return navigator.locks ? navigator.locks.request(GUEST_PATH_KEY, write) : write();
}
