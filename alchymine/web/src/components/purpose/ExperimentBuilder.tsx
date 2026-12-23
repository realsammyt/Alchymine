"use client";

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { countPublicEvent } from "@/lib/publicMetrics";
import { dayKeyMinus, dayLabel, localDayKey, parseDayKey } from "@/lib/localDay";
import type { PurposeExperiment } from "@/lib/purpose";
import { guides } from "@/lib/guides";
import { audiences, continuations, continuePlan, cues, guideExperiment, ideasFor, newExperiment, noticingExperiment, reviseClues, strengths, values, type Continuation } from "@/lib/purposeIdeas";
import { Choices, Field, PageTitle, primary, subtle, underline } from "./PurposeUi";

const steps = ["What matters", "Direction", "Experiment"];
const options = (items: string[]) => items.map((item) => ({ label: item, value: item }));

interface Props {
  day: string;
  member: boolean;
  device: boolean;
  sessionOnly?: boolean;
  initial?: PurposeExperiment;
  editing: boolean;
  saving: boolean;
  feedback: ReactNode;
  deviceNotice?: ReactNode;
  openCopy?: ReactNode;
  conflict: boolean;
  onCancel?: () => void;
  onSubmit: (experiment: PurposeExperiment, remember: boolean) => void;
}

export function DeviceOption({ checked, onChange }: {
  checked: boolean; onChange: (remember: boolean) => void;
}) {
  return (
    <label className="path-remember">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>Keep this path in this browser
        <small>Anyone using this browser can read the saved copy. Leave this off on a shared device.</small>
      </span>
    </label>
  );
}

function startingDraft(day: string, initial?: PurposeExperiment, editing?: boolean) {
  if (!initial) return newExperiment(day);
  if (editing) return initial;
  return { ...initial, ...pickDates(day), checkins: [], review: null };
}

function pickDates(day: string) {
  return { start_day: day, review_day: localDayKey(dayKeyMinus(day, -7)) };
}

function normalized(experiment: PurposeExperiment) {
  const result = { ...experiment };
  for (const key of ["value", "strength", "audience", "direction", "moment", "action", "cue", "fallback", "signal"] as const) {
    result[key] = result[key].trim();
  }
  return result;
}

export default function ExperimentBuilder({
  day, member, device, sessionOnly, initial, editing, saving, feedback, deviceNotice, openCopy, conflict, onCancel, onSubmit,
}: Props) {
  const [step, setStep] = useState(initial ? 2 : 0);
  const [draft, setDraft] = useState(() => startingDraft(day, initial, editing));
  const [remember, setRemember] = useState(false);
  const [how, setHow] = useState<Continuation>("again");
  const counted = useRef(false);
  useEffect(() => {
    if (initial || device || onCancel) return;
    const sample = guideExperiment(day, window.location.hash);
    if (!sample) return;
    window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
    setDraft(sample);
    setStep(2);
    if (!member && !counted.current) {
      counted.current = true;
      countPublicEvent("purpose_start");
    }
  }, [day, device, initial, member, onCancel]);
  const update = (patch: Partial<PurposeExperiment>) => setDraft({ ...draft, ...patch });
  const suggestions = ideasFor(draft);
  const heading = ["What matters to you right now?", "Where could you make a difference?", "What could you try this week?"][step];
  const go = (next: number) => {
    if (!counted.current && step === 0 && next > 0 && !member && !initial && !onCancel) {
      counted.current = true;
      countPublicEvent("purpose_start");
    }
    setStep(next);
    window.scrollTo({ top: 0, behavior: "instant" });
  };

  function submit(event: FormEvent) {
    event.preventDefault();
    if (step === 0) {
      setDraft(reviseClues(draft, { value: draft.value.trim() }));
      go(1);
    } else if (step === 1) {
      setDraft(reviseClues(draft, { strength: draft.strength.trim(), audience: draft.audience.trim() }));
      go(2);
    } else {
      onSubmit(normalized(draft), remember);
    }
  }

  const sampleChoice = values.find((v) => v.name === draft.value);
  return (
    <div className="path-spread">
      <div className="path-leaf">
        <ol aria-label="Purpose path steps" className="path-progress">
          {steps.map((label, i) => (
            <li key={label} aria-current={step === i ? "step" : undefined} data-reached={i <= step}>
              <span aria-hidden="true">{i < step ? "✓" : i + 1}</span>{label}
            </li>
          ))}
        </ol>
        <form key={step} onSubmit={submit}>
          <PageTitle>{heading}</PageTitle>
          {step === 0 && !draft.value && !draft.moment && !draft.direction && deviceNotice}
          {step === 0 && (
            <>
              <p className="path-lede">
                Think of a moment you wanted to last, or something you wished you could change. Pick one thing you want more of.
              </p>
              <Choices
                label="Choose one value" large value={draft.value}
                options={values.map(({name, hint}) => ({ value: name, label: name, hint }))}
                onChange={(value) => setDraft(reviseClues(draft, { value }))}
                custom="Add my own value"
              />
              {!initial && !draft.value && !draft.direction && (
                <div className="path-help">
                  <p>Nothing standing out yet?</p>
                  <button type="button" className={underline} onClick={() => {
                    setDraft(noticingExperiment(day, draft.moment));
                    go(2);
                  }}>
                    Try a five-minute exercise to find clues
                  </button>
                  <details>
                    <summary className={underline}>Start from an example</summary>
                    <ul>
                      {guides.filter(({ starter }) => starter !== "notice").map(({ starter, question }) => (
                        <li key={starter}>
                          <button type="button" className={underline} onClick={() => {
                            setDraft({ ...guideExperiment(day, "#try-" + starter)!, moment: draft.moment });
                            go(2);
                          }}>{question}</button>
                        </li>
                      ))}
                    </ul>
                  </details>
                </div>
              )}
              <Field label="What happened in that moment?" optional limit={600}
                placeholder="I stayed after class to help someone with their first sketch."
                value={draft.moment} onChange={(moment) => update({ moment })} />
            </>
          )}
          {step === 1 && (
            <>
              <p className="path-lede">Think about the part you’d like to play. A strength can be something you’re still learning.</p>
              <Choices label="What do you like doing?" value={draft.strength} options={options(strengths)}
                onChange={(strength) => setDraft(reviseClues(draft, { strength }))} custom="Add my own strength" />
              <Choices label="Who would you like to help?" value={draft.audience} options={options(audiences)}
                onChange={(audience) => setDraft(reviseClues(draft, { audience }))} custom="Name someone else" />
              {!!draft.strength.trim() && !!draft.audience.trim() && (
                <div>
                  <Field label="Your direction" hint="Here’s one way to put it. Change anything that doesn’t sound like you."
                    value={draft.direction} onChange={(direction) => update({ direction })} rows={3} />
                  {draft.direction !== suggestions.direction && (
                    <button type="button" className={underline} onClick={() => update({ direction: suggestions.direction })}>
                      Use the suggested direction
                    </button>
                  )}
                </div>
              )}
            </>
          )}
          {step === 2 && (
            <>
              <p className="path-lede">Choose something small enough to do once. Every suggestion is yours to change.</p>
              {initial?.review && !editing && (
                <div className="path-help">
                  <p>From your review</p>
                  <p className="path-writing">{initial.review.learning}</p>
                  {initial.review.decision === "adjust" && initial.fallback !== draft.action && (
                    <button type="button" className={underline} onClick={() => setDraft({
                      ...draft, minutes: 5, action: initial.fallback, fallback: "Spend one minute setting up what I need to begin.",
                    })}>Start with the smaller step</button>
                  )}
                </div>
              )}
              {initial?.review?.decision === "keep" && !editing && (
                <Choices label="How do you want to carry on?" large value={how}
                  options={continuations.filter(({ value }) => value !== "longer" || initial.minutes < 30)}
                  onChange={(value) => {
                    setHow(value as Continuation);
                    setDraft({ ...draft, ...continuePlan(initial, value as Continuation) });
                  }} />
              )}
              <blockquote className="path-direction">{draft.direction}</blockquote>
              <Choices label="How much time can you give it?" value={String(draft.minutes)}
                options={[5, 15, 30].map((m) => ({ label: m + " min", value: String(m) }))}
                onChange={(value) => setDraft(reviseClues(draft, { minutes: Number(value) as PurposeExperiment["minutes"] }))} />
              <div>
                <Field label="One action" value={draft.action} onChange={(action) => update({ action })} rows={3} />
                {suggestions.action !== draft.action && (
                  <button type="button" className={underline} onClick={() => update({ action: suggestions.action })}>
                    Use the {draft.minutes}-minute idea
                  </button>
                )}
              </div>
              <div>
                <Field label="When will you start?" rows={1} value={draft.cue}
                  placeholder="After I finish lunch on Tuesday"
                  onChange={(cue) => update({ cue })} />
                <div className="path-presets">
                  {cues.map((cue) => (
                    <button key={cue} className={underline} type="button" onClick={() => update({ cue })}>{cue}</button>
                  ))}
                </div>
              </div>
              <Field label="If time is tight" value={draft.fallback} onChange={(fallback) => update({ fallback })} />
              <Field label="What will you look for?" value={draft.signal} onChange={(signal) => update({ signal })} />
              <div className="path-field">
                <label htmlFor="review-date">When will you look back?</label>
                <input id="review-date" type="date" required min={draft.start_day} max="9999-12-30" value={draft.review_day}
                  onChange={(e) => update({ review_day: e.target.value })} />
              </div>
              {member ? (
                <p className="path-hint">Your plan and future check-ins will be saved to your account, encrypted at rest. They stay out of AI prompts.</p>
              ) : sessionOnly ? (
                <p className="path-hint">This plan stays on this page. The existing browser copy won’t change.</p>
              ) : device ? (
                <p className="path-hint">Changes will be kept in this browser.</p>
              ) : (
                <DeviceOption checked={remember} onChange={setRemember} />
              )}
            </>
          )}
          {feedback}
          <div className="path-actions">
            {step > 0 && <button type="button" disabled={saving || conflict} className={subtle} onClick={() => go(step - 1)}>Back</button>}
            <button type="submit" className={primary} disabled={saving || conflict}>
              {saving ? "Saving…" : step === 0 ? "Find a direction" : step === 1 ? "Plan an experiment" : editing ? "Save changes" : member ? "Save to my account" : "Start my experiment"}
            </button>
            {onCancel && <button type="button" disabled={saving} className={underline} onClick={onCancel}>Cancel</button>}
          </div>
          {!member && !device && (
            <p className="path-hint">{remember ? "Your copy stays on this device." : "Nothing is saved when you leave unless you choose to keep a copy."}</p>
          )}
          {step === 0 && openCopy}
        </form>
      </div>
      <aside className="path-margin">
        <div className="path-landscape" aria-hidden="true" />
        <div className="path-note" aria-live="polite">
          {step === 0 ? (
            <>
              <h2>{sampleChoice?.name ?? "A place to start"}</h2>
              <p>{sampleChoice?.signal ?? "If you’re unsure, think of the last time you went out of your way for something. What made it worth the effort?"}</p>
            </>
          ) : (
            <>
              <h2>{draft.value}</h2>
              {draft.moment && <p>{draft.moment}</p>}
              {step === 1 && <p>Does this direction fit the moment you had in mind? It’s fine if it only fits for now.</p>}
              {step === 2 && draft.review_day && <p>On {dayLabel(parseDayKey(draft.review_day))}, come back to decide what you want to keep or change.</p>}
            </>
          )}
        </div>
      </aside>
    </div>
  );
}
