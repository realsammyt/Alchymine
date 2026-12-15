"use client";

import { useEffect, useState } from "react";

/** New links carry their single-use value in the fragment, so it isn't
 * part of the HTTP request. Older query links keep working. Neither value
 * belongs in history, browser storage or a link to another page. */
export function useEmailCredential(name: "invite" | "token") {
  const [value, setValue] = useState<string>();
  useEffect(() => {
    function read() {
      const url = new URL(window.location.href);
      const fragment = new URLSearchParams(url.hash.slice(1));
      const incoming = fragment.get(name) || url.searchParams.get(name);
      setValue(previous => incoming || previous || "");
      if (!fragment.has(name) && !url.searchParams.has(name)) return;
      url.searchParams.delete(name);
      url.hash = "";
      window.history.replaceState(window.history.state, "", url.pathname + url.search);
    }
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, [name]);
  return [value, setValue] as const;
}
