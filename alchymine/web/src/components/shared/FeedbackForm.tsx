"use client";

import { useEffect, useId, useRef, useState } from "react";

const CATEGORIES = [
  { value: "general", label: "General" },
  { value: "bug", label: "Bug Report" },
  { value: "feature", label: "Feature Request" },
  { value: "praise", label: "Praise" },
  { value: "other", label: "Other" },
];

const field = "block w-full min-h-11 bg-black/30 border border-white/50 rounded-lg px-3 py-2 text-base text-text focus-visible:ring-2 focus-visible:ring-primary";

interface FeedbackFormProps {
  isOpen: boolean;
  onClose: () => void;
}

export default function FeedbackForm({ isOpen, onClose }: FeedbackFormProps) {
  // Closing discards the draft and isolates late replies from the next form.
  return isOpen ? <FeedbackDialog onClose={onClose} /> : null;
}

function FeedbackDialog({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const dismiss = useRef<HTMLButtonElement>(null);
  const title = useId();
  const hint = useId();
  const [status, setStatus] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [short, setShort] = useState(false);
  const pending = status === "sending";

  useEffect(() => {
    const element = dialog.current!;
    const opener = document.activeElement;
    element.showModal();
    return () => {
      element.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);

  useEffect(() => {
    if (status === "sent") dismiss.current?.focus();
  }, [status]);

  async function send(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const values = new FormData(event.currentTarget);
    const message = String(values.get("message") ?? "").trim();
    if (message.length < 10) {
      setShort(true);
      event.currentTarget.querySelector("textarea")?.focus();
      return;
    }
    setStatus("sending");
    try {
      const { submitFeedback } = await import("@/lib/api");
      await submitFeedback({
        category: String(values.get("category")),
        message,
        email: String(values.get("email") ?? "").trim() || undefined,
      });
      setStatus("sent");
    } catch {
      setStatus("error");
    }
  }

  return (
    <dialog
      ref={dialog}
      aria-labelledby={title}
      onCancel={event => { event.preventDefault(); onClose(); }}
      className="m-auto w-[calc(100%-2rem)] max-w-md max-h-[90dvh] overflow-y-auto bg-surface text-text border border-white/30 rounded-2xl p-5 shadow-2xl backdrop:bg-black/70"
    >
      <div className="flex items-center justify-between gap-3 mb-3">
        <h2 id={title} className="font-display text-2xl">
          {status === "sent" ? "Thank you" : "Share feedback"}
        </h2>
        <button ref={dismiss} type="button" onClick={onClose} className="min-h-11 text-primary underline">
          Close
        </button>
      </div>
      {status === "sent" ? (
        <p role="status">Your feedback is in the team’s inbox.</p>
      ) : (
        <form onSubmit={send} className="space-y-4">
          <p className="text-sm text-text/85">An administrator will read your message. Please leave out private notes, account details and health information.</p>
          <label className="block space-y-1">
            <span>Category</span>
            <select name="category" defaultValue="general" className={field} disabled={pending}>
              {CATEGORIES.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
            </select>
          </label>
          <label className="block space-y-1">
            <span>Message</span>
            <textarea name="message" rows={4} required minLength={10} maxLength={2000}
              className={field} readOnly={pending} aria-describedby={hint} aria-invalid={short}
              onChange={() => setShort(false)} />
          </label>
          <p id={hint} className="text-sm text-text/85" role={short ? "alert" : undefined}>
            {short ? "Please add more detail. Use at least 10 characters without extra spaces." : "10 to 2,000 characters."}
          </p>
          <label className="block space-y-1">
            <span>Email for a reply (optional)</span>
            <input name="email" type="email" maxLength={254} autoComplete="email" className={field} readOnly={pending} />
          </label>
          {status === "error" && <p role="alert" className="text-red-300">We couldn’t confirm receipt. Check your details and try again.</p>}
          <button type="submit" disabled={pending} className="w-full min-h-11 bg-primary text-bg rounded-lg font-medium">
            {pending ? "Sending…" : "Send feedback"}
          </button>
        </form>
      )}
    </dialog>
  );
}
