"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useAuth } from "@/lib/AuthContext";
import { draftFromIdea, ideaText, takeIdea, type Idea } from "@/lib/assessmentIdeas";
import { EXPERIMENT_LIMIT, readPathFile } from "@/lib/purposeStorage";
import { purposePatterns } from "@/lib/purposePatterns";
import { localDayKey } from "@/lib/localDay";
import { capturePublicArrival, countPublicEvent } from "@/lib/publicMetrics";
import type { PurposeExperiment, PurposePath } from "@/lib/purpose";
import { usePurposePath } from "@/components/purpose/usePurposePath";
import ExperimentBuilder from "@/components/purpose/ExperimentBuilder";
import { PageTitle, PathHeader, Problem, primary, subtle, underline } from "@/components/purpose/PurposeUi";
import PlanView, { BackupCopy, OpenCopy, PortableCopy, TextCopy } from "@/components/purpose/PlanView";
import Patterns from "@/components/purpose/Patterns";
import { CheckIn, Review } from "@/components/purpose/Reflection";
import "./purpose.css";

type View = "plan" | "across" | "fresh" | "next" | "idea" | "edit" | "entry" | "review" | "remove" | "remove-device" | "import" | "replace";

function Workspace({ userId }: { userId: string | null }) {
  const { status, path, raw, openDevice, startSeparate, sessionOnly, removeBrowserCopy, commit, saving, problem, conflict, clearProblem, attempted } = usePurposePath(userId);
  const [view, setView] = useState<View>("plan");
  const [entryDay, setEntryDay] = useState("");
  const [day, setDay] = useState(localDayKey);
  const [notice, setNotice] = useState("");
  const [idea, setIdea] = useState<Idea>();
  const [importing, setImporting] = useState<PurposePath | null>(null);
  const [fromFile, setFromFile] = useState(false);
  const [seed, setSeed] = useState<PurposeExperiment>();
  const current = path?.experiments.at(-1);
  const member = !!userId;
  const opened = useRef(false);
  const unsaved = (!member && !!path && raw === null) || !!attempted || conflict;
  const device = !member && raw !== null;

  useEffect(() => {
    const choice = takeIdea(userId);
    if (choice) setIdea(choice);
  }, [userId]);

  useEffect(() => {
    if (!unsaved && !saving) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsaved, saving]);

  useEffect(() => {
    if (status !== "ready" || opened.current) return;
    opened.current = true;
    const action = window.location.hash;
    // Opening an existing plan declines the guide's sample. Clear the hint
    // now so it cannot reappear after the person deletes their plan.
    const declinedSample = current && action.startsWith("#try-");
    if (!declinedSample && action !== "#check-in" && action !== "#review") return;
    window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
    if (!current || current.review || day < (current.checkins.at(-1)?.day ?? current.start_day)) return;
    if (action === "#check-in") {
      setEntryDay(day);
      setView("entry");
    } else if (action === "#review") {
      setView("review");
    }
  }, [status, current, day]);

  useEffect(() => {
    // A plan left open overnight should offer the new day's check-in.
    const update = () => setDay(localDayKey());
    const now = new Date();
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    const timer = window.setTimeout(update, midnight.getTime() - now.getTime() + 100);
    document.addEventListener("visibilitychange", update);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", update);
    };
  }, [day]);

  function show(next: View, message = "") {
    clearProblem();
    setNotice(message);
    setView(next);
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  async function save(experiment: PurposeExperiment, remember = false) {
    const append = !current || view === "fresh" || view === "next" || view === "idea";
    const past = path?.experiments ?? [];
    const experiments = [...(append ? past : past.slice(0, -1)), experiment];
    if (await commit({ experiments }, remember)) {
      if (append) setIdea(undefined);
      if (!member && !current) countPublicEvent("plan_created");
      show("plan", view === "entry" ? "Check-in recorded." : view === "review" ? "Review recorded." : "Your plan is ready.");
    }
  }

  async function openFile(file: File) {
    const copy = await readPathFile(file);
    if (!copy) return false;
    if (member || path) {
      setImporting(copy);
      setFromFile(true);
      show(member ? "import" : "replace");
      return true;
    }
    if (!await commit(copy)) return false;
    show("plan", "Your copy is open on this page. The file hasn’t changed.");
    return true;
  }

  const feedback = (
    <Problem message={problem} conflict={conflict}>
      {attempted && <TextCopy path={attempted} label="Download attempted save with notes" />}
    </Problem>
  );
  const shared = { saving, feedback, conflict, onSubmit: save, onCancel: () => show("plan") };
  const deviceNotice = member && raw !== null && (
    <div className="path-notice">
      There’s a separate guest path in this browser. Only open it if it’s yours.{" "}
      <button type="button" className={underline} disabled={saving || conflict} onClick={() => {
        setImporting(openDevice());
        setFromFile(false);
        show("import");
      }}>Preview my browser copy</button>
      {path && <button type="button" className={underline} disabled={saving || conflict} onClick={() => show("remove-device")}>Clear browser copy</button>}
    </div>
  );
  function renderView() {
  if (status === "loading") return <p className="path-center" role="status">Opening your purpose path…</p>;
  if (status === "failed") return (
    <div className="path-center path-stack">
      <PageTitle>We couldn’t open your path</PageTitle>
      <p role="alert">Check your connection and account. Nothing has been changed.</p>
      <button className={primary} onClick={() => window.location.reload()}>Try again</button>
    </div>
  );
  if (view === "remove-device" && raw !== null) return (
    <div className="path-center path-stack">
      <PageTitle>Clear just the browser copy?</PageTitle>
      <p>This permanently removes the guest path and notes on this device. Any account copy stays as it is. Only remove your own work.</p>
      {feedback}
      <div className="path-actions">
        <button className={primary} disabled={saving} onClick={() => show("plan")}>Cancel</button>
        <button className={subtle} disabled={saving} onClick={async () => {
          if (await removeBrowserCopy()) {
            setImporting(null);
            show("plan", "Browser copy cleared. No account data changed.");
          }
        }}>Permanently clear browser copy</button>
      </div>
    </div>
  );
  if (view === "remove") return (
    <div className="path-center path-stack">
      <PageTitle>Clear your purpose path?</PageTitle>
      <p>This will permanently remove your plan, check-ins and past experiments {member ? "from your account" : raw !== null ? "from this browser" : "from this page"}. Your other work stays as it is.</p>
      {path && <TextCopy path={path} />}
      {feedback}
      <div className="path-actions">
        <button type="button" className={primary} disabled={saving} onClick={() => show("plan")}>Cancel</button>
        <button type="button" className={subtle} disabled={saving || conflict} onClick={async () => {
          if (await commit(null)) {
            setIdea(undefined);
            show("plan", "Your path has been cleared.");
          }
        }}>Permanently clear path</button>
      </div>
    </div>
  );
  if (status === "device" || status === "unreadable") return (
    <div className="path-center path-stack">
      <PageTitle>{status === "device" ? "Welcome back" : "This copy couldn’t be opened"}</PageTitle>
      <p>{status === "device"
        ? "There’s a purpose path saved in this browser. Only open it if it’s yours."
        : "The saved copy is incomplete or in an unfamiliar format. It hasn’t been changed."}</p>
      <div className="path-actions">
        {status === "device" && <button className={primary} onClick={openDevice}>Open my path</button>}
        <button className={subtle} onClick={startSeparate}>Start a separate plan</button>
        <button className={underline} onClick={() => show("remove-device")}>Clear browser copy</button>
      </div>
      <p className="path-hint">A separate plan lasts until you leave this page. It won’t open or replace the saved copy.</p>
      {status === "unreadable" && raw !== null && <BackupCopy raw={raw} />}
    </div>
  );
  if (view === "import") return (
    <div className="path-center path-stack">
      <PageTitle>{path ? "Your separate browser copy" : "Copy this path to your account?"}</PageTitle>
      {importing ? (
        <>
          <blockquote className="path-direction">{importing.experiments.at(-1)?.direction}</blockquote>
          <p>{path
            ? "Your account already has a path. You can download this browser copy without replacing your account’s work."
            : "Only copy your own work. This will save the plan and all its notes to your account. " + (fromFile
              ? "The file stays where it is." : "You can clear the separate browser copy afterwards.")}</p>
          <TextCopy path={importing} />
          {feedback}
        </>
      ) : <>
        <p role="alert">We couldn’t open the browser copy. It hasn’t been changed.</p>
        {raw !== null && <BackupCopy raw={raw} />}
      </>}
      <div className="path-actions">
        {importing && !path && <button type="button" className={primary} disabled={saving || conflict} onClick={async () => {
          if (await commit(importing, false, !fromFile)) {
            setIdea(undefined);
            show("plan", fromFile ? "Copied to your account. The file hasn’t changed." : "Copied to your account. The browser copy is separate.");
          }
        }}>Copy to my account</button>}
        {raw !== null && !fromFile && <button type="button" className={underline} disabled={saving} onClick={() => show("remove-device")}>Clear browser copy</button>}
        <button type="button" className={subtle} disabled={saving} onClick={() => show("plan")}>Cancel</button>
      </div>
    </div>
  );

  if (path && importing && view === "replace") return (
    <div className="path-center path-stack">
      <PageTitle>Replace the path that’s open?</PageTitle>
      <p>The file’s latest direction is:</p>
      <blockquote className="path-direction">{importing.experiments.at(-1)?.direction}</blockquote>
      <p>Opening it will permanently replace the path {device ? "saved in this browser" : "on this page"}, including its check-ins and past experiments. The two can’t be combined. Save a copy of the current one first if you might want it.</p>
      <PortableCopy path={path} />
      {feedback}
      <div className="path-actions">
        <button type="button" className={primary} disabled={saving} onClick={() => show("plan")}>Cancel</button>
        <button type="button" className={subtle} disabled={saving || conflict} onClick={async () => {
          if (await commit(importing)) show("plan", "Your copy is open. The file hasn’t changed.");
        }}>Replace my path</button>
      </div>
    </div>
  );

  if (current && (view === "entry" || view === "review")) return (
    <div className="path-center">
      {view === "entry" ? <CheckIn {...shared} day={entryDay} experiment={current} />
        : <Review {...shared} day={day} experiment={current} />}
    </div>
  );

  const patterns = path && purposePatterns(path);
  if (patterns && view === "across") return (
    <Patterns patterns={patterns} onBack={() => show("plan")}
      onPlan={current?.review && path.experiments.length < EXPERIMENT_LIMIT ? (experiment) => {
        setSeed(experiment);
        show("next");
      } : undefined} />
  );

  const draft = idea && (!path || view === "idea") ? draftFromIdea(day, idea) : undefined;
  return (
    <>
      {idea && path && view === "plan" && (
        <aside className="path-notice path-stack" aria-label="Idea from your assessment">
          <p>Your saved plan is unchanged. The idea you brought here is available for this visit.</p>
          <p>{ideaText(idea)}</p>
          {!current?.review && <p>Review your current experiment first if you’d like to start another.</p>}
          <div className="path-actions">
            {current?.review && path.experiments.length < EXPERIMENT_LIMIT && (
              <button type="button" className={subtle} disabled={saving || conflict} onClick={() => show("idea")}>Try this idea next</button>
            )}
            <button type="button" className={underline} onClick={() => setIdea(undefined)}>Dismiss idea</button>
          </div>
        </aside>
      )}
      {draft && <div className="path-notice">
        <p>Here’s your idea as an editable draft. Nothing changes until you save.</p>
        {!path && <button type="button" disabled={saving || conflict} className={underline} onClick={() => setIdea(undefined)}>Start with a blank plan</button>}
      </div>}
      {path && view === "plan" ? (
        <>
          {feedback}
          <PlanView
            path={path} day={day} member={member} device={device} saving={saving || conflict}
            onCheckIn={(date) => { setEntryDay(date); show("entry"); }}
            onReview={() => show("review")}
            onEdit={() => show("edit")}
            onNext={(fresh) => { setSeed(undefined); show(fresh ? "fresh" : "next"); }}
            onOpen={openFile}
            onLookAcross={patterns ? () => show("across") : undefined}
            onRemove={() => show("remove")}
            onKeep={sessionOnly ? undefined : async () => {
              if (await commit(path, true)) show("plan", "Saved in this browser.");
            }}
          />
          {deviceNotice}
        </>
      ) : (
        <>
          <ExperimentBuilder
            key={draft ? "idea" : "plan"}
            {...shared} day={day} member={member} device={device}
            sessionOnly={sessionOnly}
            deviceNotice={!path ? deviceNotice : null}
            openCopy={!path && <OpenCopy onOpen={openFile} />}
            onCancel={path ? shared.onCancel : undefined}
            initial={draft ?? (view === "fresh" ? undefined : view === "next" ? seed ?? current : current)}
            editing={view === "edit"}
          />
        </>
      )}
    </>
  );
  }
  return (
    <>
      <PathHeader member={member} unsaved={unsaved} />
      <main id="main-content" className="path-main">
        <div role="status" aria-atomic="true" className={notice ? "path-notice" : "sr-only"}>{notice}</div>
        {renderView()}
      </main>
    </>
  );
}

export default function PurposePage() {
  const { user, isLoading } = useAuth();
  useEffect(capturePublicArrival, []);
  return (
    <div className="path-shell">
      {isLoading ? (
        <>
          <PathHeader member={!!user} />
          <main id="main-content" className="path-main">
            <div className="path-center path-stack">
              <h1 className="path-title">Make a personal purpose plan</h1>
              <p>Choose what matters to you and try one small action this week. Keep a private copy and decide when to look back. You can start for free without an account.</p>
              <p role="status">Opening your purpose path…</p>
              <noscript>This interactive exercise needs JavaScript. You can also use the <Link className={underline} href="/guides/finding-your-purpose">written guide</Link>.</noscript>
            </div>
          </main>
        </>
      ) : <Workspace key={user?.id ?? "guest"} userId={user?.id ?? null} />}
    </div>
  );
}
