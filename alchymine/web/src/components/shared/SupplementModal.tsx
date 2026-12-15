"use client";

import { useEffect, useRef, useState } from "react";
import Button from "@/components/shared/Button";
import UpsellNotice from "@/components/shared/UpsellNotice";
import { PlanGateError } from "@/lib/planGate";
import type { SupplementQuestion } from "@/lib/questions";

interface SupplementModalProps {
  title: string;
  description: string;
  questions: SupplementQuestion[];
  onSubmit: (responses: Record<string, number | string>, narrative: boolean) => Promise<void>;
  onClose: () => void;
}

const scale = ["Strongly disagree", "Disagree", "Neutral", "Agree", "Strongly agree"];

export default function SupplementModal({ title, description, questions, onSubmit, onClose }: SupplementModalProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [responses, setResponses] = useState<Record<string, number | string>>({});
  const [narrative, setNarrative] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<PlanGateError | string | null>(null);
  const answered = Object.keys(responses).length;

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  function choose(id: string, value: number | string) {
    setResponses(prev => ({ ...prev, [id]: value }));
  }

  async function save() {
    if (loading || answered !== questions.length) return;
    setError(null);
    setLoading(true);
    try {
      await onSubmit(responses, narrative);
    } catch (err) {
      setError(err instanceof PlanGateError ? err : "We couldn’t confirm your update. Your answers are still here. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <dialog
      aria-labelledby="supplement-heading"
      ref={dialog}
      onCancel={event => { event.preventDefault(); if (!loading) onClose(); }}
      className="mx-auto my-auto max-h-[90dvh] w-[92%] max-w-lg overflow-y-auto rounded-2xl bg-surface text-text border border-white/20 backdrop:bg-black/75"
    >
      <div className="sticky top-0 bg-surface px-5 py-3 z-10 flex flex-wrap gap-2 items-center justify-between border-b border-white/15">
        <h2 className="font-display text-2xl" id="supplement-heading">{title}</h2>
        <button className="p-2 underline text-primary" type="button" onClick={onClose} disabled={loading}>Close</button>
      </div>
      <div className="space-y-6 px-5 py-6">
        <p className="text-text/80">{description}</p>
        <p className="text-text/80">For each statement, choose from 1 (strongly disagree) to 5 (strongly agree).</p>
        {questions.map((q, index) => q.type === "likert" ? (
          <fieldset key={q.id} disabled={loading}>
            <legend className="mb-3">{index + 1}. {q.text}</legend>
            <div className="grid grid-cols-5 gap-1">
              {scale.map((option, i) => (
                <label key={option} className="min-w-0 cursor-pointer">
                  <input className="sr-only peer" type="radio" name={q.id} aria-label={String(i + 1) + ". " + option}
                    checked={responses[q.id] === i + 1} onChange={() => choose(q.id, i + 1)} />
                  <span aria-hidden="true" className="block text-center rounded-lg py-3 border border-white/40 peer-checked:bg-primary peer-checked:text-bg peer-focus-visible:outline peer-focus-visible:outline-primary peer-focus-visible:outline-offset-2">
                    {i + 1}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
        ) : (
          <label key={q.id} className="block">
            {index + 1}. {q.text}
            <select value={responses[q.id] ?? ""} disabled={loading}
              onChange={event => choose(q.id, event.target.value)}
              className="mt-3 block w-full p-3 rounded-lg border border-white/40 bg-surface text-base">
              <option value="" disabled>Choose an option</option>
              {q.options?.map(opt => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
            </select>
          </label>
        ))}
        <label className="flex gap-3 items-start">
          <input type="checkbox" className="mt-1.5 w-5 h-5 shrink-0 accent-primary" checked={narrative} disabled={loading}
            onChange={event => { setNarrative(event.target.checked); setError(null); }} />
          <span>Also request an AI reflection
            <span className="block text-sm mt-1 text-text/80">Optional. Sends creative results to the configured AI service and uses your plan’s allowance. Saving your answers alone is free.</span>
          </span>
        </label>
        {error instanceof PlanGateError && (
          <div className="space-y-3">
            <UpsellNotice error={error} />
            <p>Uncheck the AI reflection to save your answers for free.</p>
          </div>
        )}
        {typeof error === "string" && <p role="alert" className="text-red-300">{error}</p>}
        <div className="flex flex-wrap justify-between gap-3 items-center">
          <span className="text-sm text-text/80">{answered} of {questions.length} answered</span>
          <Button type="button" onClick={save} disabled={answered !== questions.length} loading={loading}>
            {loading ? "Saving…" : "Update profile"}
          </Button>
        </div>
      </div>
    </dialog>
  );
}
