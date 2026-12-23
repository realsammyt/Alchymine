"use client";

import { useState } from "react";
import { anchorDayLabel, parseDayKey } from "@/lib/localDay";
import type { PurposeExperiment } from "@/lib/purpose";
import type { PurposePatterns } from "@/lib/purposePatterns";
import { decisions } from "./Reflection";
import { Field, PageTitle, primary, subtle } from "./PurposeUi";

const roles = { value: "What mattered", strength: "What you did", audience: "Who it was for" };
const times = (n: number, word: string) => n + " " + word + (n === 1 ? "" : "s");

interface Props {
  patterns: PurposePatterns;
  /** Absent while an experiment is open or the path is full. */
  onPlan?: (experiment: PurposeExperiment) => void;
  onBack: () => void;
}

/** Read several experiments side by side, then put the thread into words. */
export default function Patterns({ patterns, onPlan, onBack }: Props) {
  const { reviewed, repeated, energy, days, lessons, base } = patterns;
  const [direction, setDirection] = useState(base.direction);
  return (
    <div className="path-center path-stack">
      <PageTitle>What keeps coming back?</PageTitle>
      <p className="path-lede">
        Here are your {reviewed} reviewed experiments side by side. These are counts from your saved plans, including any choices an example filled in. A handful of weeks can’t define you, so trust your reading over the totals.
      </p>
      <section>
        <h2>What you returned to</h2>
        {repeated.length ? (
          <dl className="path-pairs">
            {repeated.map(({ kind, name, count }) => (
              <div key={kind + name}>
                <dt>{roles[kind]}</dt>
                <dd><strong>{name}</strong> in {count} of {reviewed}</dd>
              </div>
            ))}
          </dl>
        ) : <p>You chose something different each time. If one of them still interests you, try it a second time before looking further.</p>}
      </section>
      <section>
        <h2>What left you with more energy</h2>
        {energy.length ? (
          <ul className="path-list">
            {energy.map(({ action, days: count }, i) => (
              <li key={i}><span className="path-writing">{action}</span> <small>{times(count, "day")}</small></li>
            ))}
          </ul>
        ) : <p>None of your check-ins point to one yet. Something can still matter to you on a tiring day.</p>}
        {days.tried + days.blocked > 0 && (
          <p className="path-hint">
            You tried something on {times(days.tried, "day")}
            {days.smaller > 0 && ", and on " + days.smaller + " of them the smaller version was enough"}.
            {days.blocked > 0 && " Something got in the way on " + times(days.blocked, "day") + "."}
          </p>
        )}
      </section>
      <section>
        <h2>What you wrote</h2>
        <ol className="path-list">
          {lessons.map(({ day, decision, learning }, i) => (
            <li key={i}>
              <span className="path-writing">{learning}</span>{" "}
              <small>{anchorDayLabel(parseDayKey(day))} · {decisions[decision]}</small>
            </li>
          ))}
        </ol>
      </section>
      {onPlan ? (
        <form className="path-stack path-thread" onSubmit={(event) => {
          event.preventDefault();
          onPlan({ ...base, direction: direction.trim() });
        }}>
          <h2>Put it in one sentence</h2>
          <Field label="The direction I want to follow now" rows={3} value={direction} onChange={setDirection}
            hint={(base.review!.decision === "keep" ? "This is the last one you kept." : "This is your most recent one.") + " Change it until it sounds like you today."} />
          <div className="path-actions">
            <button type="submit" className={primary}>Plan a step in this direction</button>
            <button type="button" className={subtle} onClick={onBack}>Back to my path</button>
          </div>
        </form>
      ) : (
        <div className="path-actions">
          <button type="button" className={subtle} onClick={onBack}>Back to my path</button>
        </div>
      )}
    </div>
  );
}
