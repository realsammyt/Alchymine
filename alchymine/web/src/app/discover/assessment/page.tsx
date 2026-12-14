"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { ALL_QUESTIONS, LIKERT_LABELS, TOTAL_QUESTIONS } from "@/lib/questions";
import {
  ApiError,
  createReport,
  getAssessmentSummary,
  IntakePayload,
  type IntakeProfileData,
  type AssessmentSummary,
} from "@/lib/api";
import { useAuth } from "@/lib/AuthContext";
import Button from "@/components/shared/Button";
import FreeSummary from "@/components/discover/FreeSummary";
import { resolveIntake, rememberReport } from "@/lib/memberIntake";
import ProtectedRoute from "@/components/shared/ProtectedRoute";
import ProgressBar from "@/components/shared/ProgressBar";
import { MotionReveal } from "@/components/shared/MotionReveal";
import UpsellNotice from "@/components/shared/UpsellNotice";
import { PlanGateError } from "@/lib/planGate";

interface SubmitError {
  message: string;
  // The request may have reached the server, so a report could exist.
  unconfirmed: boolean;
}

// Fixed copy only: raw errors can carry server or browser internals.
function submitError(err: unknown): SubmitError {
  if (err instanceof ApiError && err.status === 409) {
    return {
      message: "Your sign-in changed. No report was started. Reload to continue.",
      unconfirmed: false,
    };
  }
  if (err instanceof ApiError && err.status === 429) {
    return {
      message:
        "You've started several reports in a short time. Please wait a while, then try again. Your answers are still here.",
      unconfirmed: false,
    };
  }
  // A 4xx, a 500, or the 503 the server sends when it could not queue the
  // job: nothing was started, so trying again cannot duplicate a report.
  if (err instanceof ApiError && err.status >= 400 && err.status !== 502 && err.status !== 504) {
    return {
      message:
        "We couldn't start your report just now. Your answers are still here, so you can try again in a moment.",
      unconfirmed: false,
    };
  }
  return {
    message:
      "We couldn't confirm that your report started. Check your recent reports before trying again, so you don't start a second one. Your answers are still here.",
    unconfirmed: true,
  };
}

const firstSection = ALL_QUESTIONS.filter((q) => q.category === "big_five").length;
const savedAnswers = (profile: IntakeProfileData | null) => {
  const stored = profile?.assessment_responses;
  const available: Record<string, number> = {};
  if (!stored) return available;
  for (const { id } of ALL_QUESTIONS) {
    const value = stored[id];
    if (typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 5) {
      available[id] = value;
    }
  }
  return available;
};

export default function AssessmentPage() {
  const { user } = useAuth();
  return (
    <ProtectedRoute>{user?.id && <Assessment key={user.id} owner={user.id} />}</ProtectedRoute>
  );
}

function Assessment({ owner }: { owner: string }) {
  const router = useRouter();
  const [currentIndex, setCurrentIndex] = useState(0);
  const [responses, setResponses] = useState<Record<string, number>>({});
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<SubmitError | null>(null);
  // Blocks a second POST while one is in flight (double click, Enter repeat).
  const submittingRef = useRef(false);
  const [upsell, setUpsell] = useState<PlanGateError | null>(null);
  const [showCompletion, setShowCompletion] = useState(false);
  const [intake, setIntake] = useState<IntakeProfileData | null>(null);
  const [profileStatus, setProfileStatus] = useState<"loading" | "ready" | "error">("loading");
  const [retry, setRetry] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const advance = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [moving, setMoving] = useState(false);
  const [summary, setSummary] = useState<AssessmentSummary | null>(null);
  const [summaryLoading, setSummaryLoading] = useState(false);
  const [summaryError, setSummaryError] = useState(false);

  // A summary needs only this member's answers. Never block it on intake.
  useEffect(() => {
    let active = true;
    setProfileStatus("loading");
    resolveIntake(owner)
      .then((data) => {
        if (!active) return;
        setIntake(data);
        setProfileStatus("ready");
      })
      .catch((err) => {
        if (active) setProfileStatus(err?.status === 404 ? "ready" : "error");
      });
    return () => {
      active = false;
    };
  }, [owner, retry]);

  useEffect(
    () => () => {
      if (advance.current !== null) clearTimeout(advance.current);
    },
    [],
  );

  useEffect(() => {
    heading.current?.focus({ preventScroll: currentIndex === 0 && !showCompletion });
  }, [currentIndex, showCompletion]);

  const previousAnswers = savedAnswers(intake);
  const savedCount = Object.keys(previousAnswers).length;
  const question = ALL_QUESTIONS[currentIndex];
  const answered = Object.keys(responses).length;
  const progress = (answered / TOTAL_QUESTIONS) * 100;
  const isLastQuestion = currentIndex === TOTAL_QUESTIONS - 1;
  const allAnswered = answered === TOTAL_QUESTIONS;
  const coreAnswered = ALL_QUESTIONS.slice(0, firstSection).every((q) => responses[q.id]);
  const firstUnanswered = ALL_QUESTIONS.findIndex((q) => responses[q.id] === undefined);

  function resumeAnswers() {
    const missing = ALL_QUESTIONS.findIndex((q) => previousAnswers[q.id] === undefined);
    setResponses(previousAnswers);
    setCurrentIndex(missing < 0 ? TOTAL_QUESTIONS - 1 : missing);
    setShowCompletion(missing === -1 || missing >= firstSection);
  }

  const handleSubmit = useCallback(
    async (finalResponses: Record<string, number>) => {
      if (submittingRef.current) return;
      submittingRef.current = true;
      setSubmitting(true);
      setError(null);
      setUpsell(null);

      try {
        if (!intake) throw new Error("Profile unavailable");
        const payload: IntakePayload = {
          full_name: intake.full_name,
          birth_date: intake.birth_date,
          birth_time: intake.birth_time || null,
          birth_timezone: intake.birth_timezone || null,
          birth_city: intake.birth_city || null,
          intention: intake.intention ?? intake.intentions?.[0] ?? "",
          intentions: intake.intentions?.length ? intake.intentions : [intake.intention],
          assessment_responses: finalResponses,
          wealth_context: intake.wealth_context ?? null,
        };
        const result = await createReport(payload, ["full"], "balanced", owner);
        rememberReport(owner, result.id);
        router.push(`/discover/generating/${result.id}`);
      } catch (err) {
        if (err instanceof PlanGateError) {
          setUpsell(err);
        } else {
          setError(submitError(err));
        }
        submittingRef.current = false;
        setSubmitting(false);
      }
    },
    [intake, router, owner],
  );

  // Free for every plan: deterministic scoring, no report, nothing saved.
  async function showSummary() {
    if (summaryLoading) return;
    setSummaryLoading(true);
    setSummaryError(false);
    try {
      setSummary(await getAssessmentSummary(responses));
    } catch {
      setSummaryError(true);
    } finally {
      setSummaryLoading(false);
    }
  }

  function handleAnswer(value: number) {
    if (advance.current !== null) return;
    const next = { ...responses, [question.id]: value };
    setResponses(next);
    setSummary(null);
    setError(null);
    setUpsell(null);
    setSummaryError(false);

    // Pause after the complete personality section. The remaining sections
    // are optional for a free result, and remain available from the same page.
    if (isLastQuestion || (currentIndex + 1 === firstSection && answered < firstSection)) {
      setShowCompletion(true);
      return;
    }
    setMoving(true);
    advance.current = setTimeout(() => {
      advance.current = null;
      setCurrentIndex((index) => index + 1);
      setMoving(false);
    }, 200);
  }

  function goBack() {
    if (currentIndex > 0 && !advance.current) setCurrentIndex((index) => index - 1);
  }

  function getCategoryLabel(category: string): string {
    switch (category) {
      case "big_five":
        return "Personality";
      case "attachment":
        return "Attachment Style";
      case "risk_tolerance":
        return "Risk Tolerance";
      case "enneagram":
        return "Enneagram";
      case "creativity":
        return "Creativity";
      case "perspective":
        return "Perspective";
      default:
        return "";
    }
  }

  function getCategoryColor(category: string): {
    bg: string;
    text: string;
    border: string;
  } {
    switch (category) {
      case "big_five":
        return {
          bg: "bg-primary/[0.06]",
          text: "text-primary/70",
          border: "border-primary/[0.12]",
        };
      case "attachment":
        return {
          bg: "bg-accent/[0.06]",
          text: "text-accent/70",
          border: "border-accent/[0.12]",
        };
      case "risk_tolerance":
        return {
          bg: "bg-secondary/[0.06]",
          text: "text-secondary-light/70",
          border: "border-secondary/[0.12]",
        };
      case "enneagram":
        return {
          bg: "bg-purple-500/[0.06]",
          text: "text-purple-300/70",
          border: "border-purple-500/[0.12]",
        };
      case "creativity":
        return {
          bg: "bg-rose-500/[0.06]",
          text: "text-rose-300/70",
          border: "border-rose-500/[0.12]",
        };
      case "perspective":
        return {
          bg: "bg-teal-500/[0.06]",
          text: "text-teal-300/70",
          border: "border-teal-500/[0.12]",
        };
      default:
        return {
          bg: "bg-white/[0.04]",
          text: "text-text/50",
          border: "border-white/[0.08]",
        };
    }
  }

  const catColor = getCategoryColor(question.category);

  // ── Completion Screen ─────────────────────────────────────────────
  if (showCompletion) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center px-4 sm:px-6 py-5 sm:py-10">
        <div className="w-full max-w-lg text-center">
          <div className="mb-8">
            <h1
              ref={heading}
              tabIndex={-1}
              className="font-display text-3xl sm:text-4xl font-light mb-3 scroll-mt-36 focus:outline-none"
            >
              {allAnswered ? "Assessment complete" : "Your first summary is ready"}
            </h1>
            <p className="text-text/75 font-body leading-relaxed max-w-sm mx-auto">
              You’ve answered {answered} of {TOTAL_QUESTIONS} questions.
              {!allAnswered && " You can stop here or continue below."}
            </p>
          </div>

          {summary && (
            <FreeSummary
              summary={summary}
              responses={responses}
              memberId={owner}
              canSave={!!intake}
            />
          )}
          <div className="space-y-3 mt-5">
            {!summary && (
              <Button
                onClick={showSummary}
                loading={summaryLoading}
                disabled={submitting}
                size="lg"
                className="w-full"
              >
                {summaryError ? "Try the free summary again" : "See my free summary"}
              </Button>
            )}
            {!summary && (
              <p className="text-sm font-body text-text/75">
                Free on every plan. Viewing your summary doesn’t save your answers.
              </p>
            )}
            {!allAnswered && (
              <Button
                variant="ghost"
                className="w-full"
                disabled={summaryLoading}
                onClick={() => {
                  setCurrentIndex(firstUnanswered);
                  setShowCompletion(false);
                }}
              >
                Continue with {TOTAL_QUESTIONS - answered} optional questions
              </Button>
            )}
            {profileStatus === "error" && (
              <div role="alert" className="text-sm text-text/80">
                <p>We couldn’t load your saved profile. Your free summary still works.</p>
                <button
                  type="button"
                  className="min-h-11 text-primary-light underline"
                  onClick={() => setRetry((r) => r + 1)}
                >
                  Retry profile
                </button>
              </div>
            )}
            {allAnswered && intake && (
              <>
                <Button
                  variant="ghost"
                  onClick={() => handleSubmit(responses)}
                  loading={submitting}
                  disabled={summaryLoading}
                  className="w-full"
                >
                  {error ? "Try the full report again" : "Generate full report"}
                </Button>
                <p className="text-sm font-body text-text/75">
                  An optional report includes a saved copy of your answers and can use AI for the
                  written sections. Available on some plans.
                </p>
              </>
            )}
            <button
              onClick={() => {
                if (!allAnswered && !responses[question.id])
                  setCurrentIndex(Math.max(currentIndex - 1, 0));
                setShowCompletion(false);
              }}
              disabled={submitting || summaryLoading}
              className="min-h-11 text-sm font-body text-text/80 underline underline-offset-4"
            >
              Review answers
            </button>
          </div>
          {summaryError && (
            <div
              role="alert"
              className="mt-6 p-4 rounded-xl card-surface border-primary-dark/20 text-primary-dark text-sm font-body"
            >
              We couldn&apos;t build your summary just now. Your answers are still here, so you can
              try again.
            </div>
          )}

          {upsell && (
            <MotionReveal y={8}>
              <UpsellNotice error={upsell} className="mt-6" />
              {!summary && (
                <div className="mt-3 text-sm font-body text-text/70">
                  <p>Your free summary is still available.</p>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="mt-2"
                    onClick={showSummary}
                    loading={summaryLoading}
                  >
                    See my free summary instead
                  </Button>
                </div>
              )}
            </MotionReveal>
          )}

          {error && (
            <MotionReveal y={8}>
              <SubmitErrorNotice error={error} className="mt-6" />
            </MotionReveal>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col items-center justify-center px-4 sm:px-6 py-5 sm:py-10">
      <div className="w-full max-w-lg">
        {/* Progress */}
        <MotionReveal y={10}>
          <div className="mb-4">
            <ProgressBar
              value={progress}
              label={`Question ${currentIndex + 1} of ${TOTAL_QUESTIONS}`}
              showPercentage
            />
          </div>
        </MotionReveal>

        {currentIndex === 0 && (
          <div className="mb-4 text-sm font-body text-text/80 text-center">
            <p>Get a free summary after {firstSection} questions. Choose an answer to continue.</p>
            <p className="mt-2">Leaving clears unsaved answers.</p>
            {savedCount > 0 && answered === 0 && (
              <button
                type="button"
                className="min-h-11 text-primary-light underline underline-offset-4"
                onClick={resumeAnswers}
              >
                Use my {savedCount} saved {savedCount === 1 ? "answer" : "answers"}
              </button>
            )}
          </div>
        )}

        {/* Question Card */}
        <div key={question.id} className="card-surface-elevated p-4 sm:p-8 mb-4 animate-fade-in">
          {/* Category tag */}
          <div className="mb-3">
            <span
              className={`inline-flex items-center text-[0.65rem] font-body font-medium uppercase tracking-[0.15em] ${catColor.text} ${catColor.bg} ${catColor.border} border px-3 py-1.5 rounded-full`}
            >
              {getCategoryLabel(question.category)}
            </span>
          </div>

          {/* Question text */}
          <h1
            id="current-question"
            ref={heading}
            tabIndex={-1}
            className="font-display text-xl sm:text-2xl font-medium mb-6 leading-relaxed text-text scroll-mt-40 focus:outline-none"
          >
            <span className="sr-only">
              Question {currentIndex + 1} of {TOTAL_QUESTIONS}.{" "}
            </span>
            {question.text}
          </h1>

          {/* Likert scale */}
          <div className="space-y-2.5" role="group" aria-labelledby="current-question">
            {LIKERT_LABELS.map((label, idx) => {
              const value = idx + 1;
              const isSelected = responses[question.id] === value;
              return (
                <button
                  key={value}
                  onClick={() => handleAnswer(value)}
                  disabled={moving}
                  aria-pressed={isSelected}
                  className={`w-full flex items-center gap-4 px-4 sm:px-5 py-3 rounded-xl border text-left text-sm font-body transition-all duration-300 touch-target ${
                    isSelected
                      ? "border-primary/40 bg-primary/[0.08] text-text glow-gold"
                      : "border-white/15 bg-white/[0.02] text-text/80 hover:border-white/40 hover:bg-white/[0.04]"
                  } disabled:opacity-50 disabled:cursor-not-allowed`}
                >
                  <div
                    className={`w-7 h-7 rounded-full border-2 flex items-center justify-center flex-shrink-0 transition-all duration-300 ${
                      isSelected ? "border-primary bg-primary text-bg" : "border-white/[0.15]"
                    }`}
                  >
                    {isSelected && (
                      <svg
                        className="w-3 h-3"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="3"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <polyline points="20 6 9 17 4 12" />
                      </svg>
                    )}
                  </div>
                  <span className="font-medium">{label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Navigation */}
        <div className="flex flex-wrap gap-3 items-center justify-between">
          <button
            onClick={goBack}
            disabled={currentIndex === 0 || moving}
            className="flex items-center gap-1.5 text-sm font-body text-text/80 hover:text-text transition-colors duration-300 disabled:opacity-40 disabled:cursor-not-allowed touch-target"
          >
            <svg
              className="w-4 h-4"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="m15 18-6-6 6-6" />
            </svg>
            Previous
          </button>

          {coreAnswered && (
            <Button disabled={moving} onClick={() => setShowCompletion(true)} size="md">
              {allAnswered ? "Complete assessment" : "Summary so far"}
            </Button>
          )}
        </div>

        {/* Error message */}
        {upsell && (
          <MotionReveal y={8}>
            <UpsellNotice error={upsell} className="mt-4" />
          </MotionReveal>
        )}

        {error && (
          <MotionReveal y={8}>
            <SubmitErrorNotice error={error} className="mt-4" />
          </MotionReveal>
        )}
      </div>
    </div>
  );
}

function SubmitErrorNotice({ error, className }: { error: SubmitError; className: string }) {
  return (
    <div
      role="alert"
      className={`${className} p-4 rounded-xl card-surface border-primary-dark/20 text-primary-dark text-sm font-body`}
    >
      <p>{error.message}</p>
      {error.unconfirmed && (
        <Link
          href="/profile"
          className="mt-2 inline-flex min-h-[44px] items-center text-primary-light underline underline-offset-4"
        >
          Check my recent reports
        </Link>
      )}
    </div>
  );
}
