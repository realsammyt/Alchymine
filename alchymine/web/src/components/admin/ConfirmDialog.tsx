"use client";

import {
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
} from "react";
import { createPortal } from "react-dom";

const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

export type ConfirmDialogTone = "primary" | "warning" | "danger";

export interface ConfirmDialogProps {
  title: string;
  confirmLabel: string;
  confirmTone: ConfirmDialogTone;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  returnFocusRef?: RefObject<HTMLElement | null>;
  fallbackFocusRef?: RefObject<HTMLElement | null>;
  children: ReactNode;
}

const SURFACE_FOCUS_RING =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 focus-visible:ring-offset-2 focus-visible:ring-offset-surface";

const TONE_CLASSES: Record<ConfirmDialogTone, string> = {
  primary: "bg-primary text-bg font-medium hover:bg-primary-light",
  warning:
    "bg-amber-500/20 text-amber-200 border border-amber-400/50 hover:bg-amber-500/30",
  danger:
    "bg-red-500/20 text-red-200 border border-red-400/50 hover:bg-red-500/30",
};

const FOCUSABLE_SELECTOR =
  'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

const IGNORED_BACKGROUND_TAGS = new Set([
  "SCRIPT",
  "STYLE",
  "LINK",
  "META",
  "NOSCRIPT",
  "TEMPLATE",
]);

function canReceiveFocus(el: HTMLElement | null): el is HTMLElement {
  if (!el || !el.isConnected) return false;
  if (el.hidden || el.closest("[hidden], [inert], [aria-hidden='true']")) {
    return false;
  }
  if ("disabled" in el && Boolean((el as HTMLButtonElement).disabled)) {
    return false;
  }
  if (el.getAttribute("aria-disabled") === "true") {
    return false;
  }
  return true;
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
  ).filter(canReceiveFocus);
}

function restoreDialogFocus(
  returnFocusRef: RefObject<HTMLElement | null> | undefined,
  savedTriggerRef: RefObject<HTMLElement | null>,
  fallbackFocusRef: RefObject<HTMLElement | null> | undefined,
): void {
  const target = returnFocusRef
    ? returnFocusRef.current
    : savedTriggerRef.current;
  if (canReceiveFocus(target)) {
    target.focus();
    return;
  }
  const fallback = fallbackFocusRef?.current ?? null;
  if (canReceiveFocus(fallback)) {
    fallback.focus();
  }
}

function isolateBackgroundSiblings(backdrop: HTMLElement): () => void {
  const prevOverflow = document.body.style.overflow;
  document.body.style.overflow = "hidden";

  const modified: Array<{
    element: HTMLElement;
    hadInertAttr: boolean;
    prevInertProp: boolean | undefined;
    prevAriaHidden: string | null;
  }> = [];

  for (const child of Array.from(document.body.children)) {
    if (
      !(child instanceof HTMLElement) ||
      child === backdrop ||
      child.contains(backdrop) ||
      IGNORED_BACKGROUND_TAGS.has(child.tagName)
    ) {
      continue;
    }

    const inertEl = child as HTMLElement & { inert?: boolean };
    modified.push({
      element: child,
      hadInertAttr: child.hasAttribute("inert"),
      prevInertProp: inertEl.inert,
      prevAriaHidden: child.getAttribute("aria-hidden"),
    });

    child.setAttribute("inert", "");
    if ("inert" in inertEl) {
      inertEl.inert = true;
    }
    child.setAttribute("aria-hidden", "true");
  }

  return () => {
    document.body.style.overflow = prevOverflow;
    for (const entry of modified) {
      const inertEl = entry.element as HTMLElement & { inert?: boolean };
      if (!entry.hadInertAttr) {
        entry.element.removeAttribute("inert");
      }
      if ("inert" in inertEl && entry.prevInertProp !== undefined) {
        inertEl.inert = entry.prevInertProp;
      }
      if (entry.prevAriaHidden === null) {
        entry.element.removeAttribute("aria-hidden");
      } else {
        entry.element.setAttribute("aria-hidden", entry.prevAriaHidden);
      }
    }
  };
}

export default function ConfirmDialog({
  title,
  confirmLabel,
  confirmTone,
  busy,
  onConfirm,
  onCancel,
  returnFocusRef,
  fallbackFocusRef,
  children,
}: ConfirmDialogProps) {
  const titleId = useId();
  const descId = useId();
  const backdropRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelButtonRef = useRef<HTMLButtonElement>(null);
  const savedTriggerRef = useRef<HTMLElement | null>(null);
  const prevBusyRef = useRef(busy);

  // Capture active trigger before marking background inert (browsers blur
  // focused elements inside newly inert subtrees), lock background scrolling,
  // and restore background interactivity synchronously on unmount before
  // focus restoration runs.
  useIsomorphicLayoutEffect(() => {
    const backdrop = backdropRef.current;
    if (!backdrop) return;

    if (
      !returnFocusRef &&
      !savedTriggerRef.current &&
      document.activeElement instanceof HTMLElement &&
      !dialogRef.current?.contains(document.activeElement)
    ) {
      savedTriggerRef.current = document.activeElement;
    }

    return isolateBackgroundSiblings(backdrop);
  }, [returnFocusRef]);

  // Trap Tab/Escape and keep focus inside the dialog, including while busy.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const dialog = dialogRef.current;
      if (!dialog) return;

      if (event.key === "Escape") {
        event.preventDefault();
        if (!busy) {
          onCancel();
        }
        return;
      }

      if (event.key !== "Tab") return;

      if (busy) {
        event.preventDefault();
        dialog.focus();
        return;
      }

      const focusable = getFocusableElements(dialog);
      if (focusable.length === 0) {
        event.preventDefault();
        dialog.focus();
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;

      if (event.shiftKey) {
        if (active === first || active === dialog || !dialog.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (
        active === last ||
        active === dialog ||
        !dialog.contains(active)
      ) {
        event.preventDefault();
        first.focus();
      }
    };

    const onFocusIn = (event: FocusEvent) => {
      const dialog = dialogRef.current;
      if (!dialog) return;
      const target = event.target;

      if (target instanceof Node && dialog.contains(target)) {
        if (busy && target !== dialog) {
          dialog.focus();
        }
        return;
      }

      if (busy) {
        dialog.focus();
        return;
      }

      const focusable = getFocusableElements(dialog);
      (focusable[0] ?? dialog).focus();
    };

    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("focusin", onFocusIn);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("focusin", onFocusIn);
    };
  }, [busy, onCancel]);

  // Move initial focus into the dialog and restore focus safely on unmount.
  useEffect(() => {
    const initialTarget = canReceiveFocus(cancelButtonRef.current)
      ? cancelButtonRef.current
      : dialogRef.current;
    initialTarget?.focus();

    return () => {
      restoreDialogFocus(returnFocusRef, savedTriggerRef, fallbackFocusRef);
    };
  }, [returnFocusRef, fallbackFocusRef]);

  // Keep focus anchored inside the dialog when transitioning into/out of busy.
  useEffect(() => {
    const prevBusy = prevBusyRef.current;
    prevBusyRef.current = busy;
    if (prevBusy === busy) return;

    const dialog = dialogRef.current;
    if (!dialog) return;

    if (busy) {
      dialog.focus();
    } else if (
      document.activeElement === dialog ||
      !dialog.contains(document.activeElement)
    ) {
      (cancelButtonRef.current ?? dialog).focus();
    }
  }, [busy]);

  const overlay = (
    <div
      ref={backdropRef}
      className="fixed inset-0 z-[60] flex overflow-y-auto overscroll-contain bg-black/70 p-2 sm:p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget && !busy) {
          onCancel();
        }
      }}
    >
      <div
        ref={dialogRef}
        role="alertdialog"
        aria-modal="true"
        aria-busy={busy || undefined}
        aria-labelledby={titleId}
        aria-describedby={descId}
        tabIndex={-1}
        className="relative z-10 m-auto flex w-full min-w-0 max-w-lg flex-col rounded-xl border border-white/15 bg-surface shadow-2xl outline-none focus-visible:ring-2 focus-visible:ring-primary/60 [@media(min-height:32rem)]:max-h-[calc(100dvh-2rem)] [@media(min-height:32rem)]:overflow-hidden"
      >
        <div className="shrink-0 px-4 pt-4 pb-3 sm:px-6 sm:pt-6">
          <h2
            id={titleId}
            className="font-display text-lg sm:text-xl text-text font-light break-words [overflow-wrap:anywhere]"
          >
            {title}
          </h2>
        </div>
        <div
          id={descId}
          onClickCapture={(event) => {
            if (
              busy &&
              event.target instanceof Element &&
              event.target.closest("a, button, input, select, textarea")
            ) {
              event.preventDefault();
              event.stopPropagation();
            }
          }}
          className="min-w-0 font-body text-sm text-text/80 space-y-3 leading-relaxed break-words [overflow-wrap:anywhere] px-4 pb-4 sm:px-6 [@media(min-height:32rem)]:min-h-0 [@media(min-height:32rem)]:flex-1 [@media(min-height:32rem)]:overflow-y-auto [@media(min-height:32rem)]:overscroll-contain"
        >
          {children}
        </div>
        <div className="shrink-0 flex flex-col-reverse sm:flex-row sm:justify-end gap-2 border-t border-white/10 px-4 py-3 sm:px-6 sm:py-4">
          <button
            ref={cancelButtonRef}
            type="button"
            onClick={onCancel}
            disabled={busy}
            className={`min-h-11 w-full sm:w-auto px-4 py-2 text-center text-sm font-body whitespace-normal break-words rounded-lg border border-white/20 text-text hover:bg-white/10 transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${SURFACE_FOCUS_RING}`}
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={busy}
            className={`min-h-11 w-full sm:w-auto px-4 py-2 text-center text-sm font-body whitespace-normal break-words rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${TONE_CLASSES[confirmTone]} ${SURFACE_FOCUS_RING}`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );

  if (typeof document === "undefined") {
    return overlay;
  }

  return createPortal(overlay, document.body);
}
