"use client";

import { useState } from "react";
import Link from "next/link";
import type { PurposeExperiment, PurposePath } from "@/lib/purpose";
import { anchorDayLabel, parseDayKey } from "@/lib/localDay";
import { pathCopy, purposeText, reminderCalendar, reviewCalendar } from "@/lib/purposeExport";
import { countPublicEvent } from "@/lib/publicMetrics";
import ShareLink from "@/components/public/ShareLink";
import WaitlistForm from "@/components/public/WaitlistForm";
import { EXPERIMENT_LIMIT, CHECKIN_LIMIT } from "@/lib/purposeStorage";
import { Evidence, History } from "./Reflection";
import { confirmExit, PageTitle, primary, subtle, underline } from "./PurposeUi";

import { download } from "@/lib/download";
export function BackupCopy({ raw }: { raw: string }) {
  return (
    <div>
      <button type="button" className={underline} onClick={() => {
        download("browser-copy.txt", "text/plain;charset=utf-8", raw);
      }}>Download original file</button>
      <p className="path-hint">This file may contain private notes. Only download your own work.</p>
    </div>
  );
}

export function TextCopy({ path, label = "Download plan and notes", guest = false }: { path: PurposePath; label?: string; guest?: boolean }) {
  return (
    <button className={underline} type="button"
      onClick={() => {
        download("my-purpose-path.txt", "text/plain;charset=utf-8", purposeText(path));
        if (guest) countPublicEvent("plan_download");
      }}>
      {label}
    </button>
  );
}

/** Save the path as a file the planner can open again on any device. */
export function PortableCopy({ path }: { path: PurposePath }) {
  return (
    <button type="button" className={underline}
      onClick={() => download("my-purpose-path.json", "application/json", pathCopy(path))}>
      Save a copy to open later
    </button>
  );
}

/** Pick a file saved by PortableCopy. It is read here and never uploaded. */
export function OpenCopy({ onOpen }: { onOpen: (file: File) => Promise<boolean> }) {
  const [failed, setFailed] = useState(false);
  return (
    <div>
      <label className={underline + " path-file"}>
        Open a copy I saved
        <input type="file" className="sr-only" accept=".json,.txt" onChange={async (event) => {
          const input = event.currentTarget;
          const file = input.files?.[0];
          if (!file) return;
          setFailed(false);
          if (await onOpen(file).catch(() => false)) return;
          // Let someone choose the same file again after a failure.
          input.value = "";
          setFailed(true);
        }} />
      </label>
      {failed && <p className="path-hint" role="alert">
        We couldn’t open that file. Look for “my-purpose-path.json”. The plain text download is for reading and can’t be reopened here.
      </p>}
    </div>
  );
}

function Reminders({ current, day }: { current: PurposeExperiment; day: string }) {
  const [failed, setFailed] = useState<{ day: string; daily: boolean } | null>(null);
  const [time, setTime] = useState("");

  function add(name: string, build: () => string) {
    try {
      download(name, "text/calendar;charset=utf-8", build());
      setFailed(null);
    } catch {
      setFailed({ day: current.review_day, daily: name !== "review.ics" });
    }
  }

  return (
    <section className="path-takeaway" aria-labelledby="remind-title">
      <h2 id="remind-title">Remind me</h2>
      <button type="button" className={underline} onClick={() => add("review.ics", () => reviewCalendar(current.review_day))}>
        Add review to calendar
      </button>
      {day < current.review_day && (
        <form className="path-remind" onSubmit={(event) => {
          event.preventDefault();
          add("daily-reminder.ics", () => reminderCalendar(current.review_day, time));
        }}>
          <div className="path-field">
            <label htmlFor="remind-at">A daily nudge until then</label>
            <input id="remind-at" type="time" required value={time} onChange={(e) => setTime(e.target.value)} />
          </div>
          <button type="submit" className={subtle}>Add daily reminder</button>
        </form>
      )}
      {failed?.day === current.review_day ? (
        <p className="path-hint" role="alert">
          {failed.daily
            ? "We couldn’t fit a nudge at that time before your review. Try a later time or set a daily alarm on your phone."
            : "We couldn’t create the calendar file. Try again or add a reminder for " + anchorDayLabel(parseDayKey(current.review_day)) + " in your calendar."}
        </p>
      ) : (
        <p className="path-hint">Open the .ics file in your calendar. It holds the date or time and a general prompt. Your plan stays out of it.</p>
      )}
    </section>
  );
}

function Takeaway({ path, guest, reviewed, onOpen }: { path: PurposePath; guest: boolean; reviewed: boolean; onOpen: (file: File) => Promise<boolean> }) {
  return (
    <section className="path-takeaway" aria-labelledby="takeaway-title">
      <h2 id="takeaway-title">Take it with you</h2>
      <button type="button" className={underline} onClick={() => window.print()}>Print this page</button>
      <p className="path-hint">Prints your direction and {reviewed ? "what you learned" : "plan, with room to write"}. Check-ins and past experiments are left out.</p>
      <PortableCopy path={path} />
      <p className="path-hint">On another device, open the planner and choose “Open a copy I saved”. Later changes won’t sync between copies.</p>
      <TextCopy path={path} guest={guest} />
      <p className="path-hint">Both files include all your experiments and personal notes. Keep them somewhere private.</p>
      {guest && <>
        <OpenCopy onOpen={onOpen} />
        <p className="path-hint">Reads the “my-purpose-path.json” file on this device. Nothing is uploaded.</p>
      </>}
      <ShareLink path="/purpose" className={underline} />
      <p className="path-hint">This shares a link to a blank exercise. Your answers stay private.</p>
    </section>
  );
}

function Support({ experiment }: { experiment: PurposeExperiment }) {
  const blocked = experiment.checkins.at(-1)?.outcome === "blocked";
  return (
    <section className="path-support">
      <h2>{blocked ? "If starting felt hard" : "Tools for this experiment"}</h2>
      <p className="path-hint">
        {blocked ? "Try the smaller version, or choose a skill that fits the time you have." : "You can use these separately. Practice totals only count the practices you log there."}
      </p>
      <div className="path-actions">
        <Link href="/healing#skills" className={underline}>Find a short skill</Link>
        <Link href="/practice" className={underline}>Today’s practice</Link>
        <Link href="/journey" className={underline}>See my journey</Link>
      </div>
    </section>
  );
}

interface Props {
  day: string;
  path: PurposePath;
  member: boolean;
  device: boolean;
  onCheckIn: (day: string) => void;
  onReview: () => void;
  onEdit: () => void;
  onNext: (fresh: boolean) => void;
  onLookAcross?: () => void;
  onOpen: (file: File) => Promise<boolean>;
  onKeep?: () => void;
  onRemove: () => void;
  saving: boolean;
}

export default function PlanView({
  day, member, device, path, onCheckIn, onReview, onEdit, onNext, onLookAcross, onOpen, onKeep, onRemove, saving,
}: Props) {
  const current = path.experiments[path.experiments.length - 1];
  const { review, checkins } = current;
  const today = checkins.find((entry) => entry.day === day);
  const due = day >= current.review_day || checkins.length >= CHECKIN_LIMIT;
  const dateSafe = day >= (checkins.at(-1)?.day ?? current.start_day);
  const decision = review?.decision;
  return (
    <div className="path-spread">
      <div className="path-leaf path-stack">
        <p className="path-caption">Experiment {path.experiments.length} · {current.value}</p>
        <PageTitle>{review ? {
          keep: "A direction to keep exploring",
          adjust: "Something to try differently",
          release: "A lesson to take with you",
        }[review.decision] : "Your purpose path"}</PageTitle>
        <blockquote className="path-direction">{current.direction}</blockquote>
        {review ? (
          <section className="path-stack">
            <h2>What you learned</h2>
            <p className="path-writing">{review.learning}</p>
            {path.experiments.length < EXPERIMENT_LIMIT ? (
              <>
                <p className="path-hint">{decision === "release"
                  ? "You’ve set this experiment aside. Come back when there’s something else you want to explore."
                  : decision === "adjust"
                    ? "Keep the parts that helped and change one thing for your next try. You can edit the whole plan."
                    : "Keep the plan for another week or change it as you go. Your check-ins will start fresh."}</p>
                <div className="path-actions">
                  {decision !== "release" && <button type="button" disabled={saving} className={primary} onClick={() => onNext(false)}>
                    {decision === "keep" ? "Plan another week" : "Adapt this plan"}
                  </button>}
                  <button type="button" disabled={saving} className={decision === "release" ? primary : subtle} onClick={() => onNext(true)}>Explore a new direction</button>
                </div>
              </>
            ) : <p>You’ve kept 52 experiments. Download your history before clearing the path to make room for more.</p>}
          </section>
        ) : (
          <section className="path-plan">
            <h2>{current.minutes} minutes · {current.cue}</h2>
            <p className="path-action">{current.action}</p>
            <dl>
              <dt>If time is tight</dt><dd>{current.fallback}</dd>
              <dt>Look for this</dt><dd>{current.signal}</dd>
              <dt>{due ? "Ready to look back" : "Look back on"}</dt>
              <dd>{anchorDayLabel(parseDayKey(current.review_day))}</dd>
            </dl>
            {dateSafe ? (
              <fieldset disabled={saving} className="path-actions">
                {(!due || today) && <button className={due ? subtle : primary} type="button" onClick={() => onCheckIn(day)}>
                  {today ? "Edit today’s check-in" : "Check in"}
                </button>}
                <button className={due ? primary : subtle} type="button" onClick={onReview}>Review experiment</button>
                {due && !today && checkins.length < CHECKIN_LIMIT && <button className={subtle} type="button" onClick={() => onCheckIn(day)}>Check in</button>}
                <button className={underline} type="button" onClick={onEdit}>Edit plan</button>
              </fieldset>
            ) : <p role="status">This path has a later date than today. Check your device’s date before adding an entry.</p>}
          </section>
        )}
        {!review && (
          <div className="path-paper" aria-hidden="true">
            <p>What I noticed</p><hr /><hr /><hr />
            <p>What I’ll do next. Keep going, change something or set it aside.</p><hr />
          </div>
        )}
        {onLookAcross && (
          <section className="path-reminder">
            <h2>Look for a thread</h2>
            <p>You’ve finished a few experiments. See what you returned to, what gave you energy and what you wrote along the way.</p>
            <div className="path-actions">
              <button type="button" className={subtle} disabled={saving} onClick={onLookAcross}>Look across my experiments</button>
            </div>
          </section>
        )}
        {!member && !device && (
          <section className="path-reminder">
            <h2>Keep this path?</h2>
            <p>Leaving this page will clear it. {onKeep
              ? "A browser copy is readable by anyone using this browser, even after you sign out."
              : "Download a private copy if you’d like to keep it. The saved path already in this browser will stay untouched."}</p>
            <div className="path-actions">
              {onKeep && <button className={subtle} type="button" disabled={saving} onClick={onKeep}>Keep in this browser</button>}
              <a className={underline} href="#takeaway-title">Download options</a>
            </div>
          </section>
        )}
        {!member && device && (
          <section className="path-reminder">
            <h2>Want this on another device?</h2>
            <p>Save a copy and open it in the planner there. With a beta invitation you can keep your path in an account instead. You’ll preview this browser copy before anything is saved.</p>
            <div className="path-actions">
              <PortableCopy path={path} />
              <Link className={underline} href="/login?from=purpose" prefetch={false}>Sign in</Link>
              <Link className={underline} href="/signup?from=purpose" prefetch={false}>Use an invitation</Link>
            </div>
          </section>
        )}
        {current.moment && (
          <section className="path-private">
            <h2>The moment you started from</h2>
            <p className="path-writing">{current.moment}</p>
          </section>
        )}
        {(!!checkins.length || review) && (
          <section className="path-private">
            <h2>{review ? "What you tried" : "Your check-ins"}</h2>
            {review && <p className="path-writing">{current.action}</p>}
            <Evidence experiment={current} onEdit={review || saving ? undefined : onCheckIn} />
          </section>
        )}
        <History experiments={path.experiments.slice(0, -1)} />
        {member && <Support experiment={current} />}
        <div className="path-privacy">
          <p>{member ? "Saved to your account and encrypted at rest." : device ? "Saved only in this browser. Anyone using it can read this path." : "Only on this page."}</p>
          <button type="button" disabled={saving} className={underline} onClick={onRemove}>Clear my path</button>
        </div>
      </div>
      <aside className="path-margin">
        <div className="path-landscape" aria-hidden="true" />
        {!review && <Reminders current={current} day={day} />}
        <Takeaway path={path} guest={!member} reviewed={!!review} onOpen={onOpen} />
        {!member && (
          <section className="path-takeaway" aria-labelledby="guest-access">
            <h2 id="guest-access">Want one path on every device?</h2>
            <p className="path-hint">Request a beta invitation to keep your path in an account. You can keep using this exercise for free. Joining won’t save or send your plan.</p>
            <p className="path-hint">
              Curious about future plans? You can{" "}
              <Link className={underline} href="/pricing" target="_blank" rel="noopener noreferrer">
                compare access options<span className="sr-only"> (opens a new tab)</span>
              </Link>{" "}
              and choose one before you join.
            </p>
            <WaitlistForm buttonLabel="Join waitlist" />
            {!device && <>
              <p className="path-hint">Already invited? Download your plan before leaving. An unsaved plan won’t follow you when you sign in.</p>
              <div className="path-actions">
                <Link className={underline} href="/login?from=purpose" prefetch={false} onClick={confirmExit}>Sign in</Link>
                <Link className={underline} href="/signup?from=purpose" prefetch={false} onClick={confirmExit}>Use an invitation</Link>
              </div>
            </>}
          </section>
        )}
      </aside>
    </div>
  );
}
