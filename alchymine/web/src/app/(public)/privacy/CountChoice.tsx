"use client";

import { useEffect, useState } from "react";
import { countsEnabled, privacySignal, setCountsEnabled } from "@/lib/publicMetrics";

export default function CountChoice() {
  const [enabled, setEnabled] = useState<boolean>();
  const [locked, setLocked] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const update = () => {
      setEnabled(countsEnabled());
      setLocked(privacySignal());
    };
    update();
    window.addEventListener("storage", update);
    return () => window.removeEventListener("storage", update);
  }, []);

  function change() {
    setFailed(!setCountsEnabled(!enabled));
    setEnabled(countsEnabled());
    setLocked(privacySignal());
  }

  return (
    <div className="privacy-choice">
      <p role="status">
        {enabled === undefined ? "Checking this browser’s preference…" : locked
          ? "Counts are off because your browser sends a privacy signal."
          : failed
            ? "Counts are off. This browser blocked saving a preference."
            : enabled ? "Public counts are on in this browser." : "Public counts are off in this browser."}
      </p>
      {enabled !== undefined && !locked && (
        <button className="public-link" type="button" onClick={change}>Turn counts {enabled ? "off" : "on"}</button>
      )}
      <noscript>Public counts are off when JavaScript is off.</noscript>
    </div>
  );
}
