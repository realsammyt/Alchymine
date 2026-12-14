"use client";

import { useEffect, useRef, useCallback, useState } from "react";
import { createPortal } from "react-dom";
import { useApi } from "@/lib/useApi";
import { getHealingSkill, HealingSkill } from "@/lib/api";
import Button from "@/components/shared/Button";

// ── Evidence rating display ─────────────────────────────────────────

export const EVIDENCE_LABELS: Record<string, { label: string; color: string }> = {
  A: { label: "Strong (RCT / Meta-Analytic)", color: "#22c55e" },
  B: { label: "Moderate (Controlled Studies)", color: "#eab308" },
  C: { label: "Limited (indirect or preliminary)", color: "#f97316" },
  D: { label: "Traditional / Anecdotal", color: "#a78bfa" },
};

function EvidenceTag({ rating }: { rating: string }) {
  const info = EVIDENCE_LABELS[rating] ?? {
    label: rating,
    color: "#94a3b8",
  };
  return (
    <span
      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-body font-medium"
      style={{
        background: `${info.color}18`,
        color: info.color,
        border: `1px solid ${info.color}30`,
      }}
    >
      <span
        className="w-1.5 h-1.5 rounded-full"
        style={{ background: info.color }}
        aria-hidden="true"
      />
      {info.label}
    </span>
  );
}

/**
 * A modality slug as a reader would write it: `pni_mapping` becomes
 * "PNI mapping". Derived rather than looked up, so a modality an
 * external skills directory brings in still reads cleanly.
 */
export function modalityLabel(modality: string): string {
  const text = modality
    .split(/[_-]+/)
    .filter(Boolean)
    // PNI is the one acronym among the bundled modalities.
    .map((word) => (word === "pni" ? "PNI" : word))
    .join(" ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// ── Attribution ──────────────────────────────────────────────────────

/**
 * Who wrote a skill and under what license.
 *
 * Same obligation, same shape, and deliberately the same look as the
 * practice library's `PackAttribution`: skills can be loaded from a
 * directory outside this repo under licenses Alchymine does not own, and
 * most of those licenses require the attribution to travel with the
 * content. Showing it next to the practice is how that is met.
 *
 * It renders for bundled skills as well as external ones. The reader has
 * no use for a badge separating the two, the license terms apply either
 * way, and a surface that only credits strangers is a surface that stops
 * being read.
 *
 * `source_url` is a plain anchor. The engine schema already rejects any
 * scheme but http(s), so there is nothing to sanitise a second time.
 */
function SkillAttribution({ skill }: { skill: HealingSkill }) {
  return (
    <p
      className="text-xs font-body text-text/60 leading-relaxed break-words"
      data-testid="skill-attribution"
    >
      <span>{skill.attribution}</span>
      <span aria-hidden="true"> · </span>
      <span>{skill.license}</span>
      {skill.source_url && (
        <>
          <span aria-hidden="true"> · </span>
          <a
            href={skill.source_url}
            target="_blank"
            rel="noopener noreferrer"
            className="touch-target inline-flex items-center underline underline-offset-2 transition-colors duration-200 hover:text-text/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 rounded"
          >
            Source
            {/* Says where the link goes before it is followed. A new tab
                that arrives unannounced leaves a screen-reader user in a
                document they did not ask for, with no back button. */}
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        </>
      )}
    </p>
  );
}


// ── Props ────────────────────────────────────────────────────────────

interface SkillDetailDrawerProps {
  /** Skill name slug to fetch detail for. `null` closes the drawer. */
  skillName: string | null;
  /** Called when the drawer should close. */
  onClose: () => void;
  /** Optional callback when user wants to start a practice. */
  onStartPractice?: (skill: HealingSkill) => void;
}

// ── Component ────────────────────────────────────────────────────────

const SECTION_LABEL = "font-body text-xs text-text/60 uppercase tracking-wider";

export default function SkillDetailDrawer({
  skillName,
  onClose,
  onStartPractice,
}: SkillDetailDrawerProps) {
  const open = skillName !== null;
  const drawerRef = useRef<HTMLDivElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  // Rendered into <body> so no transformed or faded ancestor (the page's
  // reveal animations) can become the containing block of a fixed panel.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  // The last skill asked for, kept through the close so the panel does
  // not blank out while it slides away.
  const lastNameRef = useRef(skillName);
  if (skillName !== null) lastNameRef.current = skillName;

  const {
    data,
    loading,
    error,
    refetch,
  } = useApi<HealingSkill>(
    skillName ? (signal) => getHealingSkill(skillName, signal) : null,
    [skillName],
  );
  // useApi keeps its last value across requests, so a skill is shown only
  // when it is the one asked for and the latest request for it succeeded.
  const skill =
    data && !loading && !error && data.name === lastNameRef.current
      ? data
      : null;

  // Close on Escape key
  const handleKeyDown = useCallback(
    (e: KeyboardEvent) => {
      if (e.key === "Escape" && open) {
        onClose();
        return;
      }

      // Focus trapping: Tab / Shift+Tab within drawer
      if (e.key === "Tab" && open && drawerRef.current) {
        const focusable = drawerRef.current.querySelectorAll<HTMLElement>(
          'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
        );
        if (focusable.length === 0) return;

        const first = focusable[0];
        const last = focusable[focusable.length - 1];

        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    },
    [open, onClose],
  );

  useEffect(() => {
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [handleKeyDown]);

  // While open: lock page scroll, move focus in, and on close put both
  // back the way they were found (another overlay may hold its own lock).
  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const frame = requestAnimationFrame(() => closeButtonRef.current?.focus());
    return () => {
      cancelAnimationFrame(frame);
      document.body.style.overflow = previousOverflow;
      opener?.focus();
    };
  }, [open]);

  if (!mounted) return null;

  return createPortal(
    <>
      {/* Backdrop */}
      {open && (
        <div
          className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[60] transition-opacity"
          onClick={onClose}
          data-testid="drawer-backdrop"
          aria-hidden="true"
        />
      )}

      {/* Drawer panel. Closed, it is `invisible` once the slide ends, which
          takes its links and buttons out of the tab order and the
          accessibility tree instead of leaving them focusable off screen. */}
      <div
        ref={drawerRef}
        role="dialog"
        aria-modal={open}
        aria-label={skill?.title ?? "Skill details"}
        className={`fixed inset-y-0 right-0 w-full max-w-md bg-bg border-l border-white/10 z-[60] transform transition-[transform,visibility] duration-300 ease-out overflow-y-auto overscroll-contain ${
          open ? "translate-x-0 visible" : "translate-x-full invisible"
        }`}
        data-testid="skill-detail-drawer"
      >
        {/* Header */}
        <div className="sticky top-0 bg-bg/95 backdrop-blur-md border-b border-white/5 pl-6 pr-3 py-2 flex items-center justify-between gap-3 z-10">
          <h2 className="font-display text-xl font-light text-text min-w-0 break-words py-2">
            {loading ? "Loading..." : skill?.title ?? "Skill details"}
          </h2>
          <button
            ref={closeButtonRef}
            type="button"
            onClick={onClose}
            className="touch-target flex-shrink-0 inline-flex items-center justify-center rounded-lg text-text/60 hover:text-text transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
            aria-label="Close skill detail drawer"
            data-testid="drawer-close"
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M18 6 6 18" />
              <path d="m6 6 12 12" />
            </svg>
          </button>
        </div>

        {/* Body */}
        <div className="p-6 space-y-6">
          {loading && (
            <div
              className="animate-pulse space-y-4"
              data-testid="drawer-loading"
              role="status"
            >
              <span className="sr-only">Loading practice</span>
              <div className="h-4 bg-white/10 rounded w-3/4" />
              <div className="h-4 bg-white/10 rounded w-1/2" />
              <div className="h-20 bg-white/10 rounded" />
            </div>
          )}

          {error && !loading && (
            <div className="space-y-3" data-testid="drawer-error" role="alert">
              <p className="font-body text-sm text-text/80">
                This practice could not be loaded.
              </p>
              <p className="font-body text-xs text-text/60 break-words">
                {error}
              </p>
              <Button variant="ghost" size="sm" onClick={refetch}>
                Try again
              </Button>
            </div>
          )}

          {skill && (
            <>
              {/* Meta badges */}
              <div className="flex flex-wrap gap-2">
                <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-body bg-white/5 text-text/70 border border-white/10">
                  {modalityLabel(skill.modality)}
                </span>
                <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-body bg-white/5 text-text/70 border border-white/10">
                  {skill.duration_minutes} min
                </span>
                <EvidenceTag rating={skill.evidence_rating} />
              </div>
              <p className="mt-2 text-sm text-text/70">
                The evidence label is an editorial estimate for this practice.
                You can skip any step or stop at any time.
              </p>

              {/* Description */}
              <div>
                <h3 className={`${SECTION_LABEL} mb-2`}>Description</h3>
                <p className="font-body text-sm text-text/70 leading-relaxed">
                  {skill.description}
                </p>
              </div>

              {/* Cautions come before the steps, so they are read before
                  anyone starts following along. */}
              {skill.contraindications.length > 0 && (
                <section
                  aria-labelledby="skill-cautions-heading"
                  data-testid="skill-cautions"
                  className="rounded-xl border border-red-400/20 bg-red-400/[0.04] p-4"
                >
                  <h3
                    id="skill-cautions-heading"
                    className={`${SECTION_LABEL} mb-2`}
                  >
                    Check before you start
                  </h3>
                  <p className="font-body text-xs text-text/60 mb-2">
                    Reasons to pause or seek advice before trying this practice
                  </p>
                  <ul className="space-y-1.5" aria-label="List of contraindications">
                    {skill.contraindications.map((ci, idx) => (
                      <li
                        key={idx}
                        className="flex items-start gap-2 font-body text-sm text-red-300/90"
                      >
                        <span
                          className="mt-2 w-1.5 h-1.5 rounded-full bg-red-400/70 flex-shrink-0"
                          aria-hidden="true"
                        />
                        {ci}
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {/* Steps */}
              <div>
                <h3 className={`${SECTION_LABEL} mb-3`}>Steps</h3>
                <ol className="space-y-3" aria-label="Practice steps">
                  {skill.steps.map((step, idx) => (
                    <li key={idx} className="flex gap-3">
                      <span
                        className="flex-shrink-0 w-6 h-6 rounded-full bg-primary/10 text-primary text-xs font-body flex items-center justify-center border border-primary/25 mt-0.5"
                        aria-hidden="true"
                      >
                        {idx + 1}
                      </span>
                      <span className="font-body text-sm text-text/70 leading-relaxed">
                        {step}
                      </span>
                    </li>
                  ))}
                </ol>
              </div>

              {/* Attribution */}
              <SkillAttribution skill={skill} />

              {/* Action button */}
              {onStartPractice && (
                <div className="pt-2">
                  <Button
                    variant="primary"
                    className="w-full"
                    onClick={() => onStartPractice(skill)}
                  >
                    Start Practice
                  </Button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </>,
    document.body,
  );
}
