"use client";

/**
 * The free result at the end of Discover (#343): what the deterministic
 * scorers found, one suggested next step, and an opt-in save. Shown to
 * every member, whatever their plan. DRAFT copy, awaiting Tyler's sign-off.
 */

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { bringIdea, firstIdea, ideaText, nextIdea } from "@/lib/assessmentIdeas";
import { download } from "@/lib/download";
import { ALL_QUESTIONS, LIKERT_LABELS } from "@/lib/questions";
import Button from "@/components/shared/Button";
import { ApiError, saveAssessmentAnswers, type AssessmentSummary } from "@/lib/api";

const TRAITS: [keyof AssessmentSummary["big_five"], string][] = [
  ["openness", "Openness"],
  ["conscientiousness", "Conscientiousness"],
  ["extraversion", "Extraversion"],
  ["agreeableness", "Agreeableness"],
  ["neuroticism", "Neuroticism (emotional sensitivity)"],
];

const RISK: Record<string, string> = {
  conservative: "Cautious",
  moderate: "Moderate",
  aggressive: "Bold",
};

const NEXT_STEPS = {
  purpose: {
    href: "/purpose",
    label: "Start a purpose experiment",
    why: "Try one idea this week and see what you learn. You can change every part of the plan.",
  },
  practice: {
    href: "/practice",
    label: "Open today's practice",
    why: "Your answers suggest you notice emotional shifts. If that fits, try a short practice and notice which parts you’d like to repeat.",
  },
} as const;

export function summaryText(
  summary: AssessmentSummary,
  choice = firstIdea(summary.big_five),
): string {
  const { attachment_style, creative_strengths, risk_tolerance, perspective } = summary;
  return (
    [
      "My Alchymine summary",
      "A snapshot of my answers. Scores use a 0 to 100 scale.",
      ...TRAITS.map(([key, label]) => label + "   " + Math.round(summary.big_five[key])),
      attachment_style && "Attachment style   " + attachment_style.replace("-", " / "),
      risk_tolerance && "Comfort with financial risk   " + (RISK[risk_tolerance] ?? risk_tolerance),
      creative_strengths.length > 0 && "Creative strengths   " + creative_strengths.join(", "),
      perspective && "Perspective   " + perspective.name + ". " + perspective.description,
      "\nOne idea to try",
      ideaText(choice),
      "\nWhat did I notice? What would I change next time?",
    ]
      .filter(Boolean)
      .join("\n") + "\n"
  );
}

type SaveState =
  | { kind: "idle" | "saving" | "saved" }
  | { kind: "error"; message: string; detailsLink?: boolean };

// Fixed copy only: server text is never shown as-is.
function saveError(err: unknown): SaveState {
  if (err instanceof ApiError && err.status === 409) {
    return {
      kind: "error",
      message:
        "This page was opened for a different sign-in, so nothing was saved. Reload to continue.",
    };
  }
  if (err instanceof ApiError && err.status === 404) {
    return {
      kind: "error",
      message:
        "Your details from the first step aren't saved yet, so there's nothing to attach these answers to. Your summary is still here.",
      detailsLink: true,
    };
  }
  return {
    kind: "error",
    message:
      "We couldn't save your answers just now. They're still on this page, so you can try again.",
  };
}

interface Props {
  summary: AssessmentSummary;
  responses: Record<string, number>;
  memberId: string;
  canSave: boolean;
}

function AnswerReflection({ responses }: Pick<Props, "responses">) {
  const [index, setIndex] = useState(0);
  const items = ALL_QUESTIONS.filter(
    ({ id }) => id.startsWith("enn_") && LIKERT_LABELS[responses[id] - 1],
  );
  if (!items.length) return null;
  const position = index % items.length;
  const question = items[position];
  return (
    <div className="mb-6 rounded-xl border border-white/15 p-4 text-sm">
      <h3 className="font-display text-lg">One answer to explore</h3>
      <div aria-live="polite" aria-atomic="true">
        <p className="mt-2">“{question.text}”</p>
        <p className="mt-2 text-accent">You chose “{LIKERT_LABELS[responses[question.id] - 1]}”.</p>
      </div>
      <p className="mt-2 text-text/80">
        Think of a time that answer fit. What was different on a day you might have answered another way?
      </p>
      {items.length > 1 && (
        <button
          type="button"
          className="min-h-11 py-2 text-primary-light underline underline-offset-4"
          onClick={() => setIndex((position + 1) % items.length)}
        >
          Explore another answer ({position + 1} of {items.length})
        </button>
      )}
    </div>
  );
}

export default function FreeSummary({ summary, responses, memberId, canSave }: Props) {
  const [idea, setIdea] = useState(() => firstIdea(summary.big_five));
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [save, setSave] = useState<SaveState>({ kind: "idle" });

  // The summary appears after a button press: take focus there so keyboard
  // and screen reader users land on the new content.
  useEffect(() => headingRef.current?.focus(), []);

  async function handleSave() {
    if (!canSave || save.kind === "saving") return;
    setSave({ kind: "saving" });
    try {
      await saveAssessmentAnswers(memberId, responses);
      setSave({ kind: "saved" });
    } catch (err) {
      setSave(saveError(err));
    }
  }

  const next = NEXT_STEPS[summary.next_step];
  const other = NEXT_STEPS[summary.next_step === "purpose" ? "practice" : "purpose"];
  const prepareIdea = () => bringIdea(memberId, idea);
  const { perspective } = summary;
  const hasMore = !!(
    perspective ||
    summary.attachment_style ||
    summary.risk_tolerance ||
    summary.creative_strengths.length
  );

  return (
    <section
      aria-labelledby="free-summary-heading"
      className="card-surface-elevated mt-8 p-6 sm:p-8 text-left"
    >
      <h2
        id="free-summary-heading"
        ref={headingRef}
        tabIndex={-1}
        className="font-display text-2xl font-medium mb-2 focus:outline-none"
      >
        Your free summary
      </h2>
      <p className="text-sm font-body text-text/70 mb-6">
        Fixed scoring rules turn your answers into a starting point for reflection. No AI is
        involved. Viewing this summary doesn’t save your answers.
      </p>

      <h3 className="font-display text-lg mb-3">Personality (Big Five)</h3>
      <p className="text-xs font-body text-text/60 mb-3">
        Scores range from 0 to 100. A higher score means you described that trait more strongly.
      </p>
      <dl className="space-y-3 mb-6">
        {TRAITS.map(([key, label]) => {
          const value = Math.round(summary.big_five[key]);
          return (
            <div className="relative pb-3 text-sm font-body" key={key}>
              <dt className="inline-block pr-9 text-text/80">{label}</dt>
              <dd className="text-primary font-medium">
                <span className="absolute top-0 right-0">
                  {value}
                  <span className="sr-only"> out of 100</span>
                </span>
                <div
                  aria-hidden="true"
                  className="absolute inset-x-0 bottom-0 h-2 rounded-full bg-white/[0.06] overflow-hidden"
                >
                  <div className="h-full rounded-full bg-primary" style={{ width: `${value}%` }} />
                </div>
              </dd>
            </div>
          );
        })}
      </dl>

      {hasMore && (
        <>
          <h3 className="font-display text-lg mb-3">More patterns</h3>
          <dl className="grid gap-3 sm:grid-cols-2 text-sm font-body mb-6">
            {summary.attachment_style && (
              <Fact label="Attachment style">
                <span className="capitalize">{summary.attachment_style.replace("-", " / ")}</span>
              </Fact>
            )}
            {summary.risk_tolerance && (
              <Fact label="Comfort with financial risk">
                {RISK[summary.risk_tolerance] ?? summary.risk_tolerance}
              </Fact>
            )}
            {summary.creative_strengths.length > 0 && (
              <Fact label="Creative strengths">{summary.creative_strengths.join(", ")}</Fact>
            )}
            {perspective && (
              <Fact label="Perspective" wide>
                <span className="font-medium">{perspective.name}.</span> {perspective.description}
              </Fact>
            )}
          </dl>
        </>
      )}

      <AnswerReflection responses={responses} />

      <h3 className="font-display text-lg mb-2">Suggested next step</h3>
      <p className="text-sm font-body text-text/80 mb-3">{next.why}</p>
      <p
        aria-live="polite"
        className="rounded-xl border border-primary/30 p-4 text-sm leading-relaxed text-text"
      >
        {ideaText(idea)}
      </p>
      <button
        type="button"
        onClick={() => setIdea(nextIdea)}
        className="min-h-11 py-2 mb-4 text-sm text-primary-light underline underline-offset-4"
      >
        Show another idea
      </button>

      <div className="border-t border-white/15 pt-5">
        <h3 className="font-display text-lg">Keep a copy</h3>
        <p className="text-sm text-text/75 mt-2">
          The file includes your personal results. Choose a private place to keep it.
          {save.kind !== "saved" && " Leaving this page clears any unsaved answers."}
        </p>
        <button
          type="button"
          className="min-h-11 py-2 text-sm text-primary-light underline underline-offset-4"
          onClick={() =>
            download("my-summary.txt", "text/plain;charset=utf-8", summaryText(summary, idea))
          }
        >
          Download my summary
        </button>
        {canSave && (
          <div className="mt-2">
            <p className="text-sm text-text/75 mb-2">
              Saving replaces your previous answers to these questions. You can reopen them from the
              assessment page.
            </p>
            <Button
              variant="ghost"
              size="sm"
              onClick={handleSave}
              loading={save.kind === "saving"}
              disabled={save.kind === "saved"}
            >
              {save.kind === "saved" ? "Answers saved" : "Save my answers to my profile"}
            </Button>
            {/* Mounted up front so screen readers announce the change. */}
            <p role="status" className="mt-2 text-sm font-body text-text/70">
              {save.kind === "saved" &&
                "Saved to your profile. Your other saved details are unchanged."}
            </p>
            {save.kind === "error" && (
              <div role="alert" className="mt-2 text-sm font-body text-primary-dark">
                <p>{save.message}</p>
                {save.detailsLink && (
                  <Link
                    href="/discover/intake"
                    className="inline-flex min-h-[44px] items-center text-primary-light underline underline-offset-4"
                  >
                    Go to your details
                  </Link>
                )}
              </div>
            )}
          </div>
        )}
      </div>
      <div className="border-t border-white/15 mt-4 pt-5 text-sm font-body">
        <p className="text-text/75 mb-2">
          Open the planner in this tab to take just the idea with you. Your scores stay here. If you
          already have a plan, it stays as it is.
        </p>
        <div className="flex flex-col sm:flex-row gap-2">
          {[next, other].map((step, index) => (
            <Link
              key={step.href}
              href={step.href}
              onNavigate={step === NEXT_STEPS.purpose ? prepareIdea : undefined}
              className={`inline-flex min-h-11 items-center underline underline-offset-4 ${index ? "text-text/80" : "text-primary-light"}`}
            >
              {index ? "Or " + step.label.toLowerCase() : step.label}
            </Link>
          ))}
        </div>
      </div>
    </section>
  );
}

function Fact({
  label,
  wide,
  children,
}: {
  label: string;
  wide?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div
      className={`rounded-xl border border-white/[0.08] px-4 py-3 ${wide ? "sm:col-span-2" : ""}`}
    >
      <dt className="text-xs uppercase tracking-wider text-text/60">{label}</dt>
      <dd className="mt-1 text-text">{children}</dd>
    </div>
  );
}
