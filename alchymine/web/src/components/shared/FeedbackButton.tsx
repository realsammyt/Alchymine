"use client";

import { useState } from "react";
import FeedbackForm from "./FeedbackForm";

export default function FeedbackButton() {
  const [open, setOpen] = useState(false);

  return (
    <>
      <button
        onClick={() => setOpen(true)}
        className="fixed bottom-[calc(5rem+env(safe-area-inset-bottom))] right-3 lg:bottom-6 lg:right-6 z-40 flex min-h-[44px] min-w-[44px] justify-center items-center gap-2 p-3 lg:px-4 bg-surface border border-white/20 rounded-full shadow-lg text-sm font-body text-text/80 hover:text-text hover:border-white/30 transition-all hover:shadow-xl"
        aria-label="Open feedback form"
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
          <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
        </svg>
        <span className="hidden lg:inline">Feedback</span>
      </button>

      <FeedbackForm
        isOpen={open}
        onClose={() => setOpen(false)}
      />
    </>
  );
}
