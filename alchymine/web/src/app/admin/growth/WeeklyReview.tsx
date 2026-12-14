"use client";

import { useId, useRef, useState } from "react";
import type { GrowthSummary } from "@/lib/api";
import type { PublicEvent } from "@/lib/publicMetrics";

type Channel = "partner" | "newsletter" | "social" | "referral";
type Props = { data: GrowthSummary | null; channel: Channel };
type Week = { from: string; to: string };

const DAY_MS = 86_400_000;
export const CAMPAIGN_EVENTS = [
  ["guide_view", "Guide views"],
  ["purpose_start", "Planner starts"],
  ["plan_created", "New plans"],
  ["plan_download", "Text downloads"],
] as const satisfies ReadonlyArray<readonly [PublicEvent, string]>;
const LIMITS =
  "Raw browser reports cover the whole channel. Opt-outs, privacy signals and blockers hide some activity. Repeat actions count again. A zero means no reports arrived. These totals can’t identify people or measure the effect of one draft.";
const NEEDS = "Comparing two full weeks needs 14 complete UTC days, so use the 30 or 90 day view.";
const QUESTION = "What did you actually try, and what got in the way?";
const field = "w-full min-h-11 rounded-lg bg-bg text-text px-3 border border-white/40";

const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const signed = (n: number) => (n > 0 ? `+${n}` : String(n));

// end_day is today and still partial, so both weeks end before it.
function lastTwoWeeks(data: GrowthSummary): [Week, Week] | null {
  const start = Date.parse(`${data.start_day}T00:00:00Z`);
  const end = Date.parse(`${data.end_day}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  if (iso(start) !== data.start_day || iso(end) !== data.end_day) return null;
  if (end - start < 14 * DAY_MS) return null;
  const week = (from: number) => ({ from: iso(from), to: iso(from + 6 * DAY_MS) });
  return [week(end - 14 * DAY_MS), week(end - 7 * DAY_MS)];
}

// Blank means unknown. Three digits at most keeps phone numbers and the like out of the record.
function tally(raw: string): number | null | "invalid" {
  const s = raw.trim();
  if (!s) return null;
  return /^\d{1,3}$/.test(s) ? Number(s) : "invalid";
}

function TallyField({
  label,
  value,
  error,
  onChange,
}: {
  label: string;
  value: string;
  error: string;
  onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <div className="space-y-1 min-w-0">
      <label htmlFor={id} className="block">
        {label}
      </label>
      <input
        id={id}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        spellCheck={false}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? id + "-error" : undefined}
        className={field}
      />
      {error && (
        <p id={id + "-error"} className="text-sm text-red-300">
          {error}
        </p>
      )}
    </div>
  );
}

function Review({ data, channel }: Props) {
  const [repliedRaw, setReplied] = useState("");
  const [triedRaw, setTried] = useState("");
  const [copied, setCopied] = useState<{ text: string; message: string } | null>(null);
  const recordId = useId();
  const recordRef = useRef<HTMLTextAreaElement>(null);

  const label = channel.charAt(0).toUpperCase() + channel.slice(1);
  const weeks = data ? lastTwoWeeks(data) : null;
  const view =
    data && weeks
      ? {
          weeks,
          today: data.end_day,
          rows: CAMPAIGN_EVENTS.map(([event, name]) => {
            const [a, b] = weeks.map((w) =>
              data.events.reduce(
                (n, r) =>
                  r.channel === channel && r.event === event && r.day >= w.from && r.day <= w.to
                    ? n + r.count
                    : n,
                0,
              ),
            );
            return { name, a, b };
          }),
        }
      : null;
  const why =
    (data
      ? `The ${data.days}-day view ends today, a partial day, so it can't hold two full weeks.`
      : "Counts aren't available right now.") +
    " " +
    NEEDS;

  const replied = tally(repliedRaw);
  const tried = tally(triedRaw);
  const tooMany = typeof replied === "number" && typeof tried === "number" && tried > replied;
  const invalid = "Use a whole number from 0 to 999, or leave it blank if you don't know.";
  const repliedError = replied === "invalid" ? invalid : "";
  const triedError =
    tried === "invalid" ? invalid : tooMany ? "Can't be more than the number who replied." : "";
  const show = (value: number | null | "invalid", error: string) =>
    error ? "not recorded, the entry needs fixing" : value === null ? "unknown" : String(value);

  const record = [
    `Alchymine weekly review, ${label} channel`,
    ...(view
      ? [
          `Week 1 (UTC): ${view.weeks[0].from} to ${view.weeks[0].to}`,
          `Week 2 (UTC): ${view.weeks[1].from} to ${view.weeks[1].to}`,
          `Left out: ${view.today}, today, partial`,
          "Browser reports, week 1 to week 2:",
          ...view.rows.map((r) => `${r.name}: ${r.a} to ${r.b} (${signed(r.b - r.a)})`),
        ]
      : [`Browser reports: unavailable. ${why}`]),
    `Limits: ${LIMITS}`,
    "Pilot follow-up from one group, voluntary and anonymous. Responses are separate from browser counts. The return rate is unknown.",
    `Replied to the follow-up: ${show(replied, repliedError)}`,
    `Tried the action: ${show(tried, triedError)}`,
    `Question for the next session: ${QUESTION}`,
    "Decision to keep, change or stop, and what would change it:",
  ].join("\n");

  async function copy() {
    const text = record;
    try {
      await navigator.clipboard.writeText(text);
      setCopied({ text, message: "Record copied. Paste it into your private log." });
    } catch {
      recordRef.current?.focus();
      recordRef.current?.select();
      setCopied({ text, message: "Clipboard unavailable. The record is selected, so copy it manually." });
    }
  }

  return (
    <div className="space-y-4 pb-2">
      {view ? (
        <>
          <p className="text-sm text-text/80">
            Week 1 is {view.weeks[0].from} to {view.weeks[0].to}. Week 2 is {view.weeks[1].from} to{" "}
            {view.weeks[1].to}. Today, {view.today}, is partial and left out. All dates are UTC.
          </p>
          <table className="w-full text-sm [overflow-wrap:anywhere]">
            <caption className="sr-only">{label} channel, raw browser reports by week</caption>
            <thead>
              <tr className="text-text/80">
                <th scope="col" className="py-1 font-normal text-left">
                  Event
                </th>
                <th scope="col" className="py-1 font-normal text-right">
                  Week 1
                </th>
                <th scope="col" className="py-1 font-normal text-right">
                  Week 2
                </th>
                <th scope="col" className="py-1 font-normal text-right">
                  Change
                </th>
              </tr>
            </thead>
            <tbody>
              {view.rows.map((r) => (
                <tr key={r.name} className="border-t border-white/10">
                  <th scope="row" className="py-1 pr-2 font-normal text-left">
                    {r.name}
                  </th>
                  <td className="py-1 pl-2 text-right tabular-nums">{r.a}</td>
                  <td className="py-1 pl-2 text-right tabular-nums">{r.b}</td>
                  <td className="py-1 pl-2 text-right tabular-nums">{signed(r.b - r.a)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      ) : (
        <p className="text-sm text-text/80">{why}</p>
      )}
      <p className="text-sm text-text/80">{LIMITS}</p>
      <fieldset className="space-y-3 min-w-0">
        <legend className="text-text">Pilot follow-up (optional)</legend>
        <p className="text-sm text-text/80">
          Count only voluntary responses from one group. Leave a box blank if you don’t know
          and enter 0 if no one did. These numbers stay on this page until you switch channels
          or leave. Copy the record to keep it.
        </p>
        <div className="grid sm:grid-cols-2 gap-3">
          <TallyField
            label="Replied to the follow-up"
            value={repliedRaw}
            error={repliedError}
            onChange={setReplied}
          />
          <TallyField
            label="Tried the action"
            value={triedRaw}
            error={triedError}
            onChange={setTried}
          />
        </div>
      </fieldset>
      <div className="space-y-1">
        <label htmlFor={recordId} className="block">Decision record (plain text)</label>
        <textarea
          id={recordId}
          ref={recordRef}
          readOnly
          rows={14}
          value={record}
          className={field + " py-2 text-sm"}
        />
      </div>
      <button
        type="button"
        onClick={copy}
        className="min-h-11 rounded-lg px-4 bg-primary text-bg font-medium"
      >
        Copy record
      </button>
      <p role="status" aria-label="Record copy status" className="text-sm text-text/80">
        {copied?.text === record ? copied.message : ""}
      </p>
    </div>
  );
}

export default function WeeklyReview({ data, channel }: Props) {
  return (
    <details className="border-t border-white/15 pt-2">
      <summary className="cursor-pointer py-3 text-text">Review the last two weeks</summary>
      {/* Keyed so pilot tallies never carry over to another channel. */}
      <Review key={channel} data={data} channel={channel} />
    </details>
  );
}
