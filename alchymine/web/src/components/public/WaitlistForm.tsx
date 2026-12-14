"use client";

import Link from "next/link";
import { useId, useState, type FormEvent } from "react";
import { joinWaitlist, type WaitlistInterest } from "@/lib/api";
import { countPublicEvent } from "@/lib/publicMetrics";
import "./waitlist.css";

interface Props {
  interest?: WaitlistInterest;
  buttonLabel?: string;
  label?: string;
  onJoined?: () => void;
  onPending?: (pending: boolean) => void;
}

export default function WaitlistForm({
  interest = "beta",
  buttonLabel = "Join",
  label = "Email address for waitlist",
  onJoined,
  onPending,
}: Props) {
  const input = useId();
  const [email, setEmail] = useState("");
  const [state, setState] = useState<"ready" | "loading" | "joined" | "error">("ready");

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!email.trim() || state === "loading") return;
    setState("loading");
    onPending?.(true);
    try {
      await joinWaitlist(email.trim(), interest);
      setEmail("");
      setState("joined");
      countPublicEvent("waitlist_submit");
      onJoined?.();
    } catch {
      setState("error");
    } finally {
      onPending?.(false);
    }
  }

  return (
    <div className="invitation">
      <div role="status" aria-live="polite">
        {state === "joined" && (
          <p>
            Request received. If you’re already on the list, your place and first choice stay the
            same.
          </p>
        )}
      </div>
      {state !== "joined" && (
        <>
          <form onSubmit={submit}>
            <label htmlFor={input} className="sr-only">
              {label}
            </label>
            <input
              type="email"
              autoComplete="email"
              required
              maxLength={254}
              id={input}
              value={email}
              aria-describedby={input + "-details"}
              disabled={state === "loading"}
              onChange={(e) => {
                setEmail(e.target.value);
                if (state === "error") setState("ready");
              }}
              placeholder="you@example.com"
            />
            <button type="submit" disabled={state === "loading"}>
              {state === "loading" ? "Joining…" : buttonLabel}
            </button>
          </form>
          {state === "error" && (
            <p role="alert">We couldn’t confirm your place. Please try again.</p>
          )}
          <p className="invite-details" id={input + "-details"}>
            Your email is for a beta invitation.{" "}
            {interest !== "beta" &&
              "New to the list? We’ll record your choice. If you’ve joined before, we keep your first choice. "}
            No newsletter or payment.{" "}
            <Link href="/privacy#invitations" target="_blank" rel="noopener noreferrer">
              How we use this information<span className="sr-only"> (opens a new tab)</span>
            </Link>
          </p>
        </>
      )}
    </div>
  );
}
