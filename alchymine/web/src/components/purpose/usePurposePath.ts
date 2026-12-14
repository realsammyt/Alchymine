"use client";

import { useEffect, useRef, useState } from "react";
import { ApiError, deletePurpose, getPurpose, savePurpose } from "@/lib/api";
import type { PurposePath } from "@/lib/purpose";
import { DeviceConflict, deviceCopy, readDevicePath, saveDevicePath, validPath } from "@/lib/purposeStorage";

type Status = "loading" | "ready" | "device" | "unreadable" | "failed";

/** Mounted with a per-user React key so an account change clears all drafts. */
export function usePurposePath(userId: string | null) {
  const [path, setPath] = useState<PurposePath | null>(null);
  const [revision, setRevision] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>("loading");
  const [raw, setRaw] = useState<string | null>(null);
  const [sessionOnly, setSessionOnly] = useState(false);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState("");
  const [conflict, setConflict] = useState(false);
  const [attempted, setAttempted] = useState<PurposePath | null>(null);
  const writing = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    const copy = deviceCopy();
    setRaw(copy);
    if (!userId) {
      setStatus(copy !== null ? "device" : "ready");
      return;
    }
    getPurpose(controller.signal).then((snapshot) => {
      if (controller.signal.aborted) return;
      if (snapshot.user_id !== userId) {
        setStatus("failed");
        return;
      }
      setRevision(snapshot.revision);
      setPath(snapshot.path);
      setStatus("ready");
    }).catch(() => {
      if (!controller.signal.aborted) setStatus("failed");
    });
    return () => controller.abort();
  }, [userId]);

  function openDevice() {
    // A second tab might have updated or removed the copy since mount.
    const live = deviceCopy();
    setRaw(live);
    const copy = live === null ? null : readDevicePath(live);
    if (!userId) {
      setPath(copy);
      setStatus(copy || live === null ? "ready" : "unreadable");
    }
    return copy;
  }

  function startSeparate() {
    if (userId || path || writing.current) return;
    setRaw(null);
    setSessionOnly(true);
    setStatus("ready");
    setProblem("");
  }

  // Explicitly clear just the previewed device copy. Never send a request
  // to the account endpoint, even if the account already has its own plan.
  async function removeBrowserCopy() {
    if (raw === null || writing.current) return false;
    writing.current = true;
    setSaving(true);
    setProblem("");
    try {
      await saveDevicePath(raw, null);
      setRaw(null);
      setStatus("ready");
      return true;
    } catch (error) {
      setProblem(error instanceof DeviceConflict
        ? "The browser copy changed. Nothing was removed. Reload before trying again."
        : "This browser couldn’t remove the copy. Check your site storage settings.");
      return false;
    } finally {
      writing.current = false;
      setSaving(false);
    }
  }

  async function commit(next: PurposePath | null, keepOnDevice = false, importing = false): Promise<boolean> {
    if (writing.current || conflict) return false;
    if (next && !validPath(next)) {
      setProblem("Check your choices and dates before saving. A required answer may be missing.");
      return false;
    }
    writing.current = true;
    setSaving(true);
    setProblem("");
    setAttempted(null);
    try {
      if (userId) {
        if (importing && (raw === null || deviceCopy() !== raw)) {
          setProblem("The browser copy changed. Cancel and preview it again before copying.");
          return false;
        }
        const result = next
          ? await savePurpose(userId, revision, next)
          : await deletePurpose(userId, revision!);
        if (result.user_id !== userId) throw new DeviceConflict();
        setRevision(result.revision);
        setPath(result.path);
      } else {
        if (!sessionOnly && (raw !== null || keepOnDevice)) setRaw(await saveDevicePath(raw, next));
        setPath(next);
      }
      setStatus("ready");
      return true;
    } catch (error) {
      setAttempted(next);
      if (error instanceof DeviceConflict || (error instanceof ApiError && error.status === 409)) {
        setConflict(true);
        setProblem("There’s a newer copy or your account changed. We haven’t overwritten anything. Keep a copy of your edits before reloading.");
      } else if (error instanceof ApiError && error.status === 422) {
        setProblem("Check your answers and dates. The plan wasn’t saved. You can still download a copy.");
      } else {
        setProblem(userId
          ? "We couldn’t confirm the save. Your work is still here. Check your connection and try again."
          : "This browser couldn’t save the change. You can keep a text copy or try again.");
      }
      return false;
    } finally {
      writing.current = false;
      setSaving(false);
    }
  }

  return {
    status, path, raw, openDevice, startSeparate, sessionOnly, removeBrowserCopy,
    commit, saving, conflict, problem, attempted,
    clearProblem: () => { if (!conflict) { setProblem(""); setAttempted(null); } },
  };
}
