"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import ApiStateView from "@/components/shared/ApiStateView";
import Button from "@/components/shared/Button";
import SkillDetailDrawer, {
  EVIDENCE_LABELS,
  modalityLabel,
} from "./SkillDetailDrawer";
import { listHealingSkills, type HealingSkill } from "@/lib/api";
import { useApi } from "@/lib/useApi";

/** Anchor other pages link to: `/healing#skills`. */
export const SKILLS_ANCHOR = "skills";

/** Upper limits in minutes; 0 means any length. */
const TIME_BUDGETS = [
  { value: 0, label: "Any length" },
  { value: 10, label: "10 min or less" },
  { value: 20, label: "20 min or less" },
  { value: 30, label: "30 min or less" },
];

/** Shown before "Show all" when nothing is filtered, to keep the page short. */
const PREVIEW_COUNT = 6;

const FIELD =
  "touch-target w-full rounded-lg bg-white/[0.03] border border-white/10 px-3 py-2 text-sm font-body text-text placeholder:text-text/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60";
const FIELD_LABEL = "block mb-1 text-xs font-body text-text/60";

function evidenceShort(rating: string): string {
  return (EVIDENCE_LABELS[rating]?.label ?? rating).split(" (")[0];
}

function SkillCard({
  skill,
  onOpen,
}: {
  skill: HealingSkill;
  onOpen: (name: string) => void;
}) {
  return (
    <li className="relative card-surface p-4 transition-colors duration-200 hover:border-primary/25">
      <h3 className="font-display text-lg font-medium text-text leading-snug">
        {/* The button carries only the title as its name; its ::after
            stretches over the card so the whole card is the target. */}
        <button
          type="button"
          aria-haspopup="dialog"
          onClick={() => onOpen(skill.name)}
          className="text-left after:absolute after:inset-0 after:rounded-2xl focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-primary/60"
        >
          {skill.title}
        </button>
      </h3>
      <p className="mt-1 flex flex-wrap gap-x-2 text-xs font-body text-text/60">
        <span>{modalityLabel(skill.modality)}</span>
        <span aria-hidden="true">·</span>
        <span className="text-primary">{skill.duration_minutes} min</span>
        <span aria-hidden="true">·</span>
        <span>Evidence: {evidenceShort(skill.evidence_rating)}</span>
      </p>
      <p className="mt-2 text-sm font-body text-text/60 leading-relaxed line-clamp-2">
        {skill.description}
      </p>
    </li>
  );
}

/**
 * Searchable browser over the live healing skills, opening each one in
 * the detail drawer. Everything it lists, including the modality
 * choices, comes from GET /healing/skills.
 */
export default function SkillLibrary() {
  const searchId = useId();
  const modalityId = useId();
  const budgetId = useId();
  const listId = useId();
  const searchRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [modality, setModality] = useState("");
  const [budget, setBudget] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);

  const skills = useApi<HealingSkill[]>(
    (signal) => listHealingSkills(undefined, signal),
    [],
  );

  // The page renders behind an auth check, so the browser's own jump to
  // #skills has nothing to land on yet. Do it once this section exists.
  useEffect(() => {
    if (window.location.hash === `#${SKILLS_ANCHOR}`) {
      document.getElementById(SKILLS_ANCHOR)?.scrollIntoView();
    }
  }, []);

  const all = useMemo(() => skills.data ?? [], [skills.data]);
  const modalities = useMemo(
    () =>
      Array.from(new Set(all.map((s) => s.modality))).sort((a, b) =>
        modalityLabel(a).localeCompare(modalityLabel(b)),
      ),
    [all],
  );

  const needle = query.trim().toLowerCase();
  const filtering = needle !== "" || modality !== "" || budget !== 0;
  const matches = useMemo(
    () =>
      all
        .filter((s) => !modality || s.modality === modality)
        .filter((s) => !budget || s.duration_minutes <= budget)
        .filter(
          (s) =>
            !needle ||
            [s.title, s.description, modalityLabel(s.modality)].some((text) =>
              text.toLowerCase().includes(needle),
            ),
        )
        .sort(
          (a, b) =>
            a.duration_minutes - b.duration_minutes ||
            a.title.localeCompare(b.title),
        ),
    [all, modality, budget, needle],
  );
  const visible =
    filtering || expanded ? matches : matches.slice(0, PREVIEW_COUNT);

  function clearFilters() {
    setQuery("");
    setModality("");
    setBudget(0);
    // The button that was clicked is about to disappear with the empty state.
    searchRef.current?.focus();
  }

  return (
    <section
      id={SKILLS_ANCHOR}
      aria-labelledby="skills-heading"
      className="mb-12 scroll-mt-20 lg:scroll-mt-8"
    >
      <h2 id="skills-heading" className="section-heading-sm mb-2">
        Healing practices
      </h2>
      <hr className="rule-gold mb-4" aria-hidden="true" />
      <p className="font-body text-sm text-text/60 mb-6 max-w-2xl">
        Search or filter by type and by the time you have. Open a practice to
        see its steps, what to check first, and who wrote it.
      </p>

      <ApiStateView
        loading={skills.loading}
        error={skills.error}
        loadingText="Loading practices..."
        onRetry={skills.refetch}
      >
        {all.length === 0 ? (
          <p className="card-surface p-6 text-center text-sm font-body text-text/60">
            No practices are available right now.
          </p>
        ) : (
          <div className="flex flex-col gap-4">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)]">
              <div className="col-span-2 sm:col-span-1">
                <label htmlFor={searchId} className={FIELD_LABEL}>
                  Search
                </label>
                <input
                  ref={searchRef}
                  id={searchId}
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Name or keyword"
                  autoComplete="off"
                  className={FIELD}
                />
              </div>
              <div className="min-w-0">
                <label htmlFor={modalityId} className={FIELD_LABEL}>
                  Type
                </label>
                <select
                  id={modalityId}
                  value={modality}
                  onChange={(e) => setModality(e.target.value)}
                  className={FIELD}
                >
                  <option value="">All types</option>
                  {modalities.map((m) => (
                    <option key={m} value={m}>
                      {modalityLabel(m)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="min-w-0">
                <label htmlFor={budgetId} className={FIELD_LABEL}>
                  Time
                </label>
                <select
                  id={budgetId}
                  value={budget}
                  onChange={(e) => setBudget(Number(e.target.value))}
                  className={FIELD}
                >
                  {TIME_BUDGETS.map((b) => (
                    <option key={b.value} value={b.value}>
                      {b.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* One persistent live region, so filter results are announced. */}
            <p
              role="status"
              aria-live="polite"
              className="text-xs font-body text-text/60"
            >
              {matches.length === 0
                ? "No practices match these filters."
                : `Showing ${visible.length} of ${all.length} ${all.length === 1 ? "practice" : "practices"}`}
            </p>

            {matches.length === 0 ? (
              <div>
                <Button
                  variant="ghost"
                  size="sm"
                  className="touch-target"
                  onClick={clearFilters}
                >
                  Clear filters
                </Button>
              </div>
            ) : (
              <ul
                id={listId}
                className="grid gap-3 sm:grid-cols-2 list-none p-0"
              >
                {visible.map((skill) => (
                  <SkillCard
                    key={skill.name}
                    skill={skill}
                    onOpen={setSelected}
                  />
                ))}
              </ul>
            )}

            {!filtering && matches.length > PREVIEW_COUNT && (
              <div>
                <Button
                  variant="ghost"
                  size="sm"
                  className="touch-target"
                  aria-expanded={expanded}
                  aria-controls={listId}
                  onClick={() => setExpanded((v) => !v)}
                >
                  {expanded ? "Show fewer" : `Show all ${matches.length}`}
                </Button>
              </div>
            )}
          </div>
        )}
      </ApiStateView>

      <SkillDetailDrawer
        skillName={selected}
        onClose={() => setSelected(null)}
      />
    </section>
  );
}
