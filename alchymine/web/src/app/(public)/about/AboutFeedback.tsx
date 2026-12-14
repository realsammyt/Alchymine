"use client";

import { useState } from "react";
import FeedbackForm from "@/components/shared/FeedbackForm";

export default function AboutFeedback() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="public-link" onClick={() => setOpen(true)}>Share feedback</button>
      <FeedbackForm isOpen={open} onClose={() => setOpen(false)} />
    </>
  );
}
