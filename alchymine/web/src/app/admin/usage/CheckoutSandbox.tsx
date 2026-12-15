"use client";

import { useEffect, useRef, useState } from "react";
import { getCheckoutSandbox, openCheckoutSandbox, type CheckoutSandboxStatus } from "@/lib/api";

export default function CheckoutSandbox() {
  const [status, setStatus] = useState<CheckoutSandboxStatus | null>(null);
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [problem, setProblem] = useState("");
  const [notice, setNotice] = useState("");
  const attempt = useRef<{ id: string; created: number } | null>(null);
  const sending = useRef<AbortController | null>(null);

  useEffect(() => {
    const restore = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      // Back from a hosted session can restore a frozen, busy page.
      sending.current?.abort();
      sending.current = null;
      attempt.current = null;
      setBusy(false);
      setChecking(true);
      setStatus(null);
      setProblem("");
      setVersion(value => value + 1);
    };
    window.addEventListener("pageshow", restore);
    return () => window.removeEventListener("pageshow", restore);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const result = new URLSearchParams(location.search).get("rehearsal");
    if (result === "return") setNotice("You returned from test checkout. Only the server can verify a test receipt.");
    if (result === "cancel") setNotice("You left test checkout. Check the last verified receipt below.");
    void getCheckoutSandbox(controller.signal).then(data => {
      if (!controller.signal.aborted) {
        setStatus(data.enabled ? data : null);
        setProblem("");
      }
    }).catch(() => {
      if (!controller.signal.aborted && (result || version > 0)) {
        setStatus(null);
        setProblem("The test receipt check failed. Try again before starting a new test.");
      }
    }).finally(() => {
      if (!controller.signal.aborted) setChecking(false);
    });
    return () => {
      controller.abort();
      sending.current?.abort();
    };
  }, [version]);

  async function start() {
    if (sending.current || checking || !status?.enabled) return;
    setBusy(true);
    setProblem("");
    const controller = new AbortController();
    sending.current = controller;
    try {
      // Keep the same key on a lost response. Never send a guest plan or email.
      const now = Date.now();
      if (!attempt.current || now - attempt.current.created >= 24 * 60 * 60 * 1000) {
        attempt.current = { id: crypto.randomUUID(), created: now };
      }
      const url = await openCheckoutSandbox(attempt.current.id, controller.signal);
      if (!controller.signal.aborted) window.location.assign(url);
    } catch {
      if (!controller.signal.aborted) {
        setProblem("Couldn’t open test checkout. Retry to reuse this attempt.");
        setBusy(false);
        sending.current = null;
      }
    }
  }

  if (!status && !problem) return null;
  return (
    <section aria-labelledby="rehearsal" className="space-y-3 p-5 rounded-xl border border-primary/50">
      <h2 id="rehearsal" className="font-display text-2xl text-primary">Blueprint checkout rehearsal</h2>
      <p className="text-text/80">Admin test mode only. Use Stripe test data. The US$33 simulation cannot collect money or change an account’s access.</p>
      <div role="status" className="text-text">
        {notice && <p>{notice}</p>}
        {status && <p>{status.last_verified_at
          ? "Last verified test receipt for this admin account, UTC " + status.last_verified_at.slice(0, 19).replace("T", " ")
          : "No verified test receipt for this admin account yet."}</p>}
      </div>
      {problem && <p role="alert" className="text-red-300">{problem}</p>}
      <div className="flex gap-4 flex-wrap">
        {status?.enabled && <button type="button" disabled={busy || checking} onClick={start}
          className="min-h-11 rounded-lg px-4 py-2 bg-primary text-bg font-medium">
          {busy ? "Opening…" : "Open Stripe test checkout"}
        </button>}
        <button type="button" disabled={busy || checking} onClick={() => { setChecking(true); setVersion(v => v + 1); }} className="min-h-11 text-primary underline">
          {checking ? "Checking…" : "Check test receipts"}
        </button>
      </div>
    </section>
  );
}
