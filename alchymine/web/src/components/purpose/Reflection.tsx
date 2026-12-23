"use client";

import { useState, type ReactNode } from "react";
import { anchorDayLabel, parseDayKey } from "@/lib/localDay";
import type { PurposeCheckin, PurposeExperiment, PurposeReview } from "@/lib/purpose";
import { CHECKIN_LIMIT } from "@/lib/purposeStorage";
import { Choices, Field, PageTitle, primary, subtle, underline } from "./PurposeUi";

const outcomes = {
  tried: "I tried it",
  smaller: "I did the smaller version",
  blocked: "Something got in the way",
};
const energyLabels = { more: "More energy", same: "About the same", less: "Less energy" };
export const decisions = { keep: "Keep going", adjust: "Change something", release: "Set it aside" };

function choices(labels: Record<string, string>) {
  return Object.entries(labels).map(([value, label]) => ({ value, label }));
}

export function History({ experiments }: { experiments: PurposeExperiment[] }) {
  if (!experiments.length) return null;
  return (
    <section aria-labelledby="past-experiments" className="path-history">
      <h2 id="past-experiments">Past experiments</h2>
      {[...experiments].reverse().map((item, i) => (
        <details key={experiments.length - i}>
          <summary>{anchorDayLabel(parseDayKey(item.start_day))} · {item.value}</summary>
          <div className="path-stack">
            <p className="path-direction">{item.direction}</p>
            <p>{item.action}</p>
            {item.moment && <p>{item.moment}</p>}
            <Evidence experiment={item} />
            {item.review && <p><strong>{decisions[item.review.decision]}</strong> · {item.review.learning}</p>}
          </div>
        </details>
      ))}
    </section>
  );
}

export function Evidence({ experiment, onEdit }: {
  experiment: PurposeExperiment;
  onEdit?: (day: string) => void;
}) {
  const entries = experiment.checkins;
  if (!entries.length) return <p className="path-hint">No check-ins yet. You can still reflect on what got in the way.</p>;
  const tried = entries.filter((c) => c.outcome !== "blocked");
  const rated = tried.filter((c) => c.energy);
  const ratings = Object.entries(energyLabels).flatMap(([key, label]) => {
    const count = rated.filter((c) => c.energy === key).length;
    return count ? [label + " on " + count + (count === 1 ? " day" : " days")] : [];
  });
  return (
    <div className="path-evidence">
      <p>
        {tried.length === 0
          ? "You haven’t tried it yet. What would make it easier to begin?"
          : "You tried it on " + tried.length + (tried.length === 1 ? " day." : " days.")}
      </p>
      {rated.length > 1 && <p className="path-hint">{ratings.join(" · ")}</p>}
      <ol aria-label="Check-ins">
        {[...entries].reverse().map((entry) => (
          <li key={entry.day}>
            <div className="flex items-baseline justify-between gap-2">
              <time dateTime={entry.day}>{anchorDayLabel(parseDayKey(entry.day))}</time>
              {onEdit && <button type="button" className={underline} aria-label={"Edit check-in for " + anchorDayLabel(parseDayKey(entry.day))} onClick={() => onEdit(entry.day)}>Edit</button>}
            </div>
            <strong>{outcomes[entry.outcome]}</strong>{entry.energy && " · " + energyLabels[entry.energy]}
            {entry.note && <p>{entry.note}</p>}
          </li>
        ))}
      </ol>
    </div>
  );
}

interface Props {
  day: string;
  experiment: PurposeExperiment;
  saving: boolean;
  feedback: ReactNode;
  conflict: boolean;
  onSubmit: (exp: PurposeExperiment) => void;
  onCancel: () => void;
}

export function CheckIn({ day, experiment, saving, feedback, conflict, onSubmit, onCancel }: Props) {
  const previous = experiment.checkins.find((entry) => entry.day === day);
  const [outcome, setOutcome] = useState<PurposeCheckin["outcome"] | "">(previous?.outcome ?? "");
  const [note, setNote] = useState(previous?.note ?? "");
  const [energy, setEnergy] = useState<PurposeCheckin["energy"] | "skip">(previous?.energy ?? null);
  const full = !previous && experiment.checkins.length >= CHECKIN_LIMIT;

  return (
    <form className="path-stack" onSubmit={(e) => {
      e.preventDefault();
      if (!outcome || full) return;
      const checkins = experiment.checkins.filter((entry) => entry.day !== day);
      checkins.push({ day, outcome, note: note.trim(), energy: outcome === "blocked" || energy === "skip" ? null : energy });
      checkins.sort((a, b) => a.day.localeCompare(b.day));
      onSubmit({ ...experiment, checkins });
    }}>
      <PageTitle>How did it go?</PageTitle>
      <p className="path-hint">{anchorDayLabel(parseDayKey(day))}{previous && " · Editing this day’s check-in"}</p>
      <blockquote className="path-direction">{experiment.action}</blockquote>
      <Choices label="What happened?" options={choices(outcomes)} value={outcome}
        onChange={(v) => setOutcome(v as PurposeCheckin["outcome"])} />
      {outcome === "blocked" ? (
        <p className="path-hint">A smaller step you could try next time <span aria-hidden="true"> · </span>{experiment.fallback}</p>
      ) : (
        <>
          <Choices label="How did you feel afterwards? (optional)" optional
            options={[...choices(energyLabels), { value: "skip", label: "Not sure" }]} value={energy ?? ""}
            onChange={(v) => setEnergy(v as typeof energy)} />
          <p className="path-hint">{experiment.signal}</p>
        </>
      )}
      <Field label={outcome === "blocked" ? "What got in the way?" : "What did you notice?"} optional
        limit={600} rows={4} value={note} onChange={setNote} />
      {full && <p role="alert">This experiment has 90 check-ins. Review it to start a fresh one.</p>}
      {feedback}
      <div className="path-actions">
        <button type="submit" className={primary} disabled={saving || full || conflict}>{saving ? "Saving…" : previous ? "Update check-in" : "Save check-in"}</button>
        <button className={subtle} type="button" disabled={saving} onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

export function Review({ day, experiment, saving, feedback, conflict, onSubmit, onCancel }: Props) {
  const [decision, setDecision] = useState<PurposeReview["decision"] | "">("");
  const [learning, setLearning] = useState("");
  return (
    <form className="path-stack" onSubmit={(e) => {
      e.preventDefault();
      if (decision && learning.trim()) onSubmit({ ...experiment, review: { day, decision, learning: learning.trim() } });
    }}>
      <PageTitle>Is this worth another try?</PageTitle>
      <blockquote className="path-direction">{experiment.direction}</blockquote>
      <p>{experiment.action}</p>
      <Evidence experiment={experiment} />
      <p className="path-hint">{experiment.signal}</p>
      <Field label="What did you learn?" rows={4} limit={600} value={learning} onChange={setLearning}
        placeholder="It was the conversation I wanted, more than the finished sketch." />
      <Choices label="What feels right now?" value={decision} options={choices(decisions)}
        onChange={(v) => setDecision(v as PurposeReview["decision"])} />
      <p className="path-hint">This closes the experiment and keeps your notes. You can decide when to start another one.</p>
      {feedback}
      <div className="path-actions">
        <button type="submit" disabled={saving || conflict} className={primary}>{saving ? "Saving…" : "Finish review"}</button>
        <button type="button" disabled={saving} className={subtle} onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}
