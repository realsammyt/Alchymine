"use client";

import { useState, type FormEvent } from "react";
import { submitFeedback } from "@/lib/api";

const requests = {
  remove: "Privacy request: remove my email from the invitation waitlist.",
  access: "Privacy request: contact me about a copy or correction of my information.",
  delete: "Privacy request: contact me about deleting my account and associated data.",
  question: "Privacy request: contact me about a privacy question.",
};

export default function PrivacyRequest() {
  const [status, setStatus] = useState<"idle" | "sending" | "error" | "sent">("idle");
  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (status === "sending") return;
    const data = new FormData(event.currentTarget);
    const message = requests[data.get("topic") as keyof typeof requests];
    const email = String(data.get("email") ?? "").trim();
    if (!email || !message) return;
    setStatus("sending");
    try {
      // Use the private admin inbox without collecting a page URL or free text.
      await submitFeedback({ category: "other", message, email });
      setStatus("sent");
    } catch {
      setStatus("error");
    }
  }
  return (
    <div className="privacy-request">
      <p role="status">{status === "sent" && "Request received. An administrator will review it. No records were changed by this form."}</p>
      {status !== "sent" && (
        <form onSubmit={send}>
          <label>What do you need?
            <select name="topic" required defaultValue="">
              <option value="" disabled>Choose a request</option>
              <option value="remove">Remove my waitlist entry</option>
              <option value="access">View or correct my data</option>
              <option value="delete">Delete my account</option>
              <option value="question">Ask a privacy question</option>
            </select>
          </label>
          <label>Contact email
            <input name="email" type="email" autoComplete="email" required maxLength={254} />
          </label>
          <p className="public-small">Your choice and email go to the administrator’s feedback inbox. Email notifications include only the category and request number.</p>
          {status === "error" && <p role="alert">We couldn’t confirm receipt. Please try again.</p>}
          <button className="welcome-button" type="submit" disabled={status === "sending"}>
            {status === "sending" ? "Sending…" : "Send request"}
          </button>
        </form>
      )}
    </div>
  );
}
