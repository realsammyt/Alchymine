"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useAuth } from "@/lib/AuthContext";
import { capturePublicArrival } from "@/lib/publicMetrics";
import { Mark } from "@/components/purpose/PurposeUi";

export default function PublicHeader({ landing = false }: { landing?: boolean }) {
  const { user } = useAuth();
  // Preserve only the broad channel while session hydration is in flight.
  // Opening this header does not send a view count.
  useEffect(capturePublicArrival, []);
  const [open, setOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const hide = () => setOpen(false);

  return (
    <header>
      <Link className="welcome-brand" href="/"><Mark />Alchymine</Link>
      <nav
        aria-label={landing ? "Landing page navigation" : "Public pages"}
        onBlur={event => {
          if (!event.currentTarget.contains(event.relatedTarget)) hide();
        }}
        onKeyDown={event => {
          if (open && event.key === "Escape") {
            hide();
            toggle.current?.focus();
          }
        }}
      >
        {user
          ? <Link href="/dashboard" prefetch={false}>Dashboard</Link>
          : <Link href="/login" prefetch={false}>Sign in</Link>}
        <button
          ref={toggle}
          type="button"
          className="welcome-menu welcome-invite-link"
          aria-controls="public-links"
          aria-expanded={open}
          onClick={() => setOpen(value => !value)}
        >Menu</button>
        <div id="public-links" className="welcome-links" data-open={open} onClick={hide}>
          {landing && <a href="#how-it-works">How it works</a>}
          <Link href="/guides">Guides</Link>
          <Link href="/about">About</Link>
          <Link href="/pricing">Pricing</Link>
          {landing
            ? <a className="welcome-invite-link" href="#access">Beta access</a>
            : <Link className="welcome-invite-link" href="/purpose">{user ? "My path" : "Try free"}</Link>}
        </div>
      </nav>
    </header>
  );
}
