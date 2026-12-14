"use client";

import { useState } from "react";
import Link from "next/link";
import { reassessProfile } from "@/lib/api";
import { CREATIVE_DNA_SUPPLEMENT_QUESTIONS as questions } from "@/lib/questions";
import SupplementModal from "@/components/shared/SupplementModal";

/** Map each statement to the engine's 0..1 axes. Agreement with planning
 * or collaboration is the low end. Exploring alternatives is the high end. */
export function creativeAnswers(answers: Record<string, number | string>) {
  return Object.fromEntries(questions.map(({ id, type }) => {
    const value = answers[id];
    if (type !== "likert") return [id, value];
    const agreement = (Number(value) - 1) / 4;
    return [id, id.startsWith("dna_convergent_") ? agreement : 1 - agreement];
  }));
}

export default function CreativeReassessment({ userId }: { userId: string }) {
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState<{ narrative: string | null; requested: boolean } | null>(null);

  async function submit(answers: Record<string, number | string>, requested: boolean) {
    const result = await reassessProfile(userId, "creative", creativeAnswers(answers), requested);
    if (result.status === "error") throw new Error("Assessment unavailable");
    setSaved({ narrative: result.narrative, requested });
    setOpen(false);
  }

  return (
    <>
      <button type="button" onClick={() => setOpen(true)}
        className="mt-3 w-full py-3 px-3 rounded-lg border border-secondary-light/60 text-secondary-light text-sm font-body hover:bg-secondary/[0.06]">
        Deepen Your Creative DNA
      </button>
      {open && <SupplementModal title="Creative preferences" questions={questions} onClose={() => setOpen(false)}
        description="Answer eight questions about how you work. You’ll update your creative profile. This report stays a snapshot of when it was made."
        onSubmit={submit} />}
      {saved && (
        <section className="mt-4 space-y-3 text-base text-text/90">
          <p role="status">Creative profile updated.{saved.requested && !saved.narrative && " A new reflection wasn’t available."}</p>
          {saved.narrative && <p className="whitespace-pre-wrap break-words">{saved.narrative}</p>}
          <Link href="/creative" className="text-primary underline">View my creative profile</Link>
        </section>
      )}
    </>
  );
}
