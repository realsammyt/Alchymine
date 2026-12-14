"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  type FormEvent,
  type RefObject,
  Suspense,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import ConfirmDialog from "@/components/admin/ConfirmDialog";
import {
  ApiError,
  adminGetWaitlist,
  adminLookupWaitlistByEmail,
  adminInviteWaitlistEntries,
  adminDeleteWaitlistEntry,
} from "@/lib/api";
import type {
  WaitlistEntry,
  PaginatedWaitlist,
  WaitlistInviteResponse,
} from "@/lib/api";

type StatusFilter = "all" | "pending" | "invited" | "registered";

type LookupState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "done"; entries: WaitlistEntry[] };

function parseStatusFilter(value: string | null): StatusFilter {
  if (value === "pending" || value === "invited" || value === "registered") {
    return value;
  }
  return "all";
}

function isPlausibleEmail(value: string): boolean {
  if (!value || value.length > 254 || /\s/.test(value)) return false;
  const at = value.indexOf("@");
  if (at <= 0 || at !== value.lastIndexOf("@")) return false;
  const domain = value.slice(at + 1);
  return (
    domain.length >= 3 &&
    domain.includes(".") &&
    !domain.startsWith(".") &&
    !domain.endsWith(".")
  );
}

const PAGE_SIZE = 20;
const INVITE_EXPIRES_DAYS = 7;

const FILTERS: { label: string; value: StatusFilter }[] = [
  { label: "All", value: "all" },
  { label: "Pending", value: "pending" },
  { label: "Invited", value: "invited" },
  { label: "Registered", value: "registered" },
];

const INTEREST_LABELS: Record<WaitlistEntry["interest"], string> = {
  beta: "Beta",
  blueprint: "Blueprint",
  pro: "Pro",
  founding: "Founding",
};

const FOCUS_RING =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 focus-visible:ring-offset-2 focus-visible:ring-offset-bg";

const SURFACE_FOCUS_RING =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 focus-visible:ring-offset-2 focus-visible:ring-offset-surface";

type ConfirmState =
  | { kind: "invite"; entries: WaitlistEntry[] }
  | { kind: "delete"; entry: WaitlistEntry };

interface InviteSummary {
  requestedCount: number;
  response: WaitlistInviteResponse;
}

interface ActionNotice {
  message: string;
  inviteCodeId?: number;
}

function inviteCodeHref(codeId: number | null | undefined): string | null {
  if (
    typeof codeId !== "number" ||
    !Number.isSafeInteger(codeId) ||
    codeId < 1 ||
    codeId > 2_147_483_647
  ) {
    return null;
  }
  return `/admin/invite-codes?code_id=${codeId}`;
}

function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) {
    return err.message;
  }
  return fallback;
}

function isAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException || err instanceof Error) &&
    err.name === "AbortError"
  );
}

function formatDate(value: string): string {
  const normalized = value.includes(" ") && !value.includes("T")
    ? value.replace(" ", "T")
    : value;
  const parsed = new Date(normalized);
  if (Number.isNaN(parsed.getTime())) {
    return value;
  }
  return parsed.toLocaleDateString();
}

function StatusBadge({ status }: { status: WaitlistEntry["status"] }) {
  const styles: Record<WaitlistEntry["status"], string> = {
    pending: "bg-amber-500/15 text-amber-300 border border-amber-400/30",
    invited: "bg-blue-500/15 text-blue-300 border border-blue-400/30",
    registered: "bg-green-500/15 text-green-300 border border-green-400/30",
  };
  const label = status.charAt(0).toUpperCase() + status.slice(1);
  return (
    <span
      className={`inline-block px-2.5 py-0.5 rounded-full text-xs font-medium ${styles[status] ?? "bg-white/10 text-text border border-white/20"}`}
    >
      {label}
    </span>
  );
}

function getWaitlistSubtitle(
  lookupState: LookupState,
  loadError: string | null,
  data: PaginatedWaitlist | null,
  statusFilter: StatusFilter,
): string {
  if (lookupState.status === "loading") {
    return "Looking up waitlist entry...";
  }
  if (lookupState.status === "error") {
    return "Unable to look up waitlist entry";
  }
  if (lookupState.status === "done") {
    const count = lookupState.entries.length;
    return count === 1 ? "1 exact match" : `${count} exact matches`;
  }
  if (loadError) {
    return "Unable to load waitlist entries";
  }
  if (!data) {
    return "Loading waitlist entries...";
  }
  const noun = data.total === 1 ? "entry" : "entries";
  if (statusFilter === "all") {
    return `${data.total.toLocaleString()} total ${noun}`;
  }
  return `${data.total.toLocaleString()} ${statusFilter} ${noun}`;
}

function InviteResultsPanel({
  inviteSummary,
  revealedCodeIds,
  copiedEntryId,
  copyErrorEntryId,
  onToggleReveal,
  onCopyCode,
  onDismiss,
}: {
  inviteSummary: InviteSummary;
  revealedCodeIds: Set<number>;
  copiedEntryId: number | null;
  copyErrorEntryId: number | null;
  onToggleReveal: (entryId: number) => void;
  onCopyCode: (entryId: number, code: string) => void;
  onDismiss: () => void;
}) {
  const { response, requestedCount } = inviteSummary;
  const failedResultsCount = response.results.filter(
    (r) => !r.email_sent,
  ).length;
  const notSentCount = Math.max(
    failedResultsCount,
    response.total_invited - response.total_emails_sent,
  );
  const missingCount = Math.max(
    0,
    requestedCount - response.total_invited - response.total_skipped,
  );
  const hasIssues =
    notSentCount > 0 ||
    response.total_skipped > 0 ||
    missingCount > 0 ||
    response.total_invited === 0;

  return (
    <section
      aria-label="Invite results"
      role={hasIssues ? "alert" : "status"}
      className={`bg-surface rounded-xl p-4 sm:p-5 space-y-4 border ${
        notSentCount > 0 ? "border-amber-400/40" : "border-white/15"
      }`}
    >
      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
        <div className="space-y-1">
          <h2 className="text-xs font-body font-medium text-text/70 uppercase tracking-wider">
            Invite Results
          </h2>
          <p className="text-sm font-body text-text">
            {response.total_invited}{" "}
            {response.total_invited === 1
              ? "invite code created"
              : "invite codes created"}
            {" · "}
            {response.total_emails_sent} accepted by email provider
            {notSentCount > 0 &&
              ` · ${notSentCount} ${notSentCount === 1 ? "email not sent" : "emails not sent"}`}
            {response.total_skipped > 0 &&
              ` · ${response.total_skipped} skipped (not pending)`}
            {missingCount > 0 &&
              ` · ${missingCount} no longer on the waitlist`}
          </p>
          {response.total_emails_sent > 0 && (
            <p className="text-xs font-body text-text/70">
              Provider acceptance means the email service accepted the send
              request; it does not confirm inbox delivery.
            </p>
          )}
          {notSentCount > 0 && (
            <p className="text-xs font-body text-amber-300">
              Entries whose email was not sent were still marked Invited with an
              active single-use code. Reveal or copy a code only when you are
              ready to share it manually.
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={onDismiss}
          className={`min-h-11 sm:shrink-0 px-3 text-xs font-body border border-white/20 rounded-lg text-text/80 hover:text-text hover:bg-white/10 transition-colors ${SURFACE_FOCUS_RING}`}
        >
          Dismiss
        </button>
      </div>

      {response.results.length > 0 ? (
        <ul className="divide-y divide-white/10" role="list">
          {response.results.map((result) => {
            const isRevealed = revealedCodeIds.has(result.entry_id);
            const isCopied = copiedEntryId === result.entry_id;
            const copyFailed = copyErrorEntryId === result.entry_id;
            return (
              <li
                key={result.entry_id}
                className="py-3 first:pt-1 last:pb-0 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-body text-text break-all">
                      {result.email}
                    </span>
                    {result.email_sent ? (
                      <span className="inline-block px-2.5 py-0.5 rounded-full text-xs font-medium bg-green-500/15 text-green-300 border border-green-400/30">
                        Accepted by provider
                      </span>
                    ) : (
                      <span className="inline-block px-2.5 py-0.5 rounded-full text-xs font-medium bg-amber-500/15 text-amber-300 border border-amber-400/30">
                        Email not sent — code created
                      </span>
                    )}
                  </div>
                  {isRevealed ? (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <span className="text-xs font-body text-text/70">
                        Invite code:
                      </span>
                      <code className="text-xs font-mono text-primary-light bg-primary/15 border border-primary/30 px-2 py-0.5 rounded break-all">
                        {result.invite_code}
                      </code>
                    </div>
                  ) : (
                    <p className="text-xs font-body text-text/70">
                      Invite code hidden by default.
                    </p>
                  )}
                  {copyFailed && (
                    <p className="text-xs font-body text-red-300">
                      Couldn&apos;t copy automatically. Reveal the code to copy
                      it manually.
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 sm:shrink-0">
                  <button
                    type="button"
                    aria-expanded={isRevealed}
                    aria-label={
                      isRevealed
                        ? `Hide invite code for ${result.email}`
                        : `Reveal invite code for ${result.email}`
                    }
                    onClick={() => onToggleReveal(result.entry_id)}
                    className={`min-h-11 px-3 text-xs font-body border border-white/20 rounded-lg text-text hover:bg-white/10 transition-colors ${SURFACE_FOCUS_RING}`}
                  >
                    {isRevealed ? "Hide code" : "Reveal code"}
                  </button>
                  <button
                    type="button"
                    aria-label={`Copy invite code for ${result.email}`}
                    onClick={() =>
                      onCopyCode(result.entry_id, result.invite_code)
                    }
                    className={`min-h-11 px-3 text-xs font-body border border-primary/40 rounded-lg text-primary-light hover:bg-primary/15 transition-colors ${SURFACE_FOCUS_RING}`}
                  >
                    {isCopied ? "Copied" : "Copy code"}
                  </button>
                  <span className="sr-only" aria-live="polite">
                    {isCopied ? `Copied invite code for ${result.email}` : ""}
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-sm font-body text-text/70">
          No new invite codes were created for this selection.
        </p>
      )}
    </section>
  );
}

function WaitlistEntryRow({
  entry,
  showSelection,
  selectable,
  selected,
  isMutating,
  deleting,
  onToggleSelect,
  onRequestDelete,
}: {
  entry: WaitlistEntry;
  showSelection: boolean;
  selectable?: boolean;
  selected?: boolean;
  isMutating: boolean;
  deleting: boolean;
  onToggleSelect?: (id: number) => void;
  onRequestDelete: (entry: WaitlistEntry, trigger: HTMLElement) => void;
}) {
  return (
    <tr className="border-b border-white/10 last:border-b-0 hover:bg-white/[0.03] transition-colors">
      {showSelection && (
        <td className="px-3 py-2">
          {selectable && onToggleSelect && (
            <label
              className={`inline-flex items-center justify-center min-h-11 min-w-11 ${
                isMutating ? "cursor-not-allowed" : "cursor-pointer"
              }`}
            >
              <input
                type="checkbox"
                checked={Boolean(selected)}
                onChange={() => onToggleSelect(entry.id)}
                disabled={isMutating}
                className={`h-4 w-4 accent-primary cursor-pointer disabled:cursor-not-allowed ${SURFACE_FOCUS_RING}`}
                aria-label={`Select ${entry.email}`}
              />
            </label>
          )}
        </td>
      )}
      <td className="px-4 py-3 text-text break-words max-w-[18rem]">
        {entry.email}
      </td>
      <td className="px-4 py-3 text-text/80">
        {INTEREST_LABELS[entry.interest] ?? entry.interest}
      </td>
      <td className="px-4 py-3">
        <div className="flex flex-col items-start gap-1">
          <StatusBadge status={entry.status} />
          {entry.invite_code_id !== null && (
            <span className="text-xs font-mono text-text/70">
              Code ID #{entry.invite_code_id}
            </span>
          )}
        </div>
      </td>
      <td className="px-4 py-3 text-text/70 whitespace-nowrap">
        {formatDate(entry.created_at)}
      </td>
      <td className="px-4 py-3 text-right">
        <button
          type="button"
          onClick={(event) => onRequestDelete(entry, event.currentTarget)}
          disabled={isMutating}
          aria-label={`Remove ${entry.email} from waitlist`}
          className={`min-h-11 px-3 text-xs font-body border border-red-400/40 text-red-300 rounded-lg hover:bg-red-500/15 transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${SURFACE_FOCUS_RING}`}
        >
          {deleting ? "Removing..." : "Remove"}
        </button>
      </td>
    </tr>
  );
}

function WaitlistLookupSection({
  lookupState,
  isMutating,
  deletingId,
  onClearLookup,
  onRequestDelete,
}: {
  lookupState: Exclude<LookupState, { status: "idle" }>;
  isMutating: boolean;
  deletingId: number | null;
  onClearLookup: () => void;
  onRequestDelete: (entry: WaitlistEntry, trigger: HTMLElement) => void;
}) {
  if (lookupState.status === "error") {
    return (
      <div
        role="alert"
        className="bg-red-500/10 border border-red-400/30 rounded-xl p-5 text-sm font-body text-red-200 space-y-3"
      >
        <p className="break-words">{lookupState.message}</p>
        <button
          type="button"
          onClick={onClearLookup}
          disabled={isMutating}
          className={`min-h-11 px-4 text-sm font-body border border-red-400/40 rounded-lg text-red-100 hover:bg-red-500/20 transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${SURFACE_FOCUS_RING}`}
        >
          Back to list
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-xs font-body text-text/70">
        <p>
          Showing exact lookup results. Bulk inviting is disabled during lookup;
          return to the list to invite pending entries.
        </p>
      </div>
      <div
        role="region"
        aria-label="Exact email lookup results"
        tabIndex={0}
        className={`bg-surface border border-white/10 rounded-xl overflow-x-auto ${FOCUS_RING}`}
      >
        <table className="w-full min-w-[36rem] font-body text-sm">
          <thead>
            <tr className="border-b border-white/10 text-text/70 text-xs uppercase tracking-wider">
              <th scope="col" className="text-left px-4 py-3 font-medium">
                Email
              </th>
              <th scope="col" className="text-left px-4 py-3 font-medium">
                Interest
              </th>
              <th scope="col" className="text-left px-4 py-3 font-medium">
                Status
              </th>
              <th scope="col" className="text-left px-4 py-3 font-medium">
                Joined
              </th>
              <th scope="col" className="text-right px-4 py-3 font-medium">
                Actions
              </th>
            </tr>
          </thead>
          <tbody>
            {lookupState.status === "loading" ? (
              <tr>
                <td colSpan={5} className="px-4 py-10 text-center text-text/70">
                  <div
                    className="w-6 h-6 rounded-full border-2 border-primary/30 border-t-primary animate-spin mx-auto"
                    role="status"
                    aria-label="Looking up waitlist entry"
                  />
                </td>
              </tr>
            ) : lookupState.entries.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-4 py-10 text-center text-text/70">
                  No matching waitlist entry found.
                </td>
              </tr>
            ) : (
              lookupState.entries.map((entry) => (
                <WaitlistEntryRow
                  key={entry.id}
                  entry={entry}
                  showSelection={false}
                  isMutating={isMutating}
                  deleting={deletingId === entry.id}
                  onRequestDelete={onRequestDelete}
                />
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function WaitlistTableSection({
  data,
  entries,
  loading,
  loadError,
  statusFilter,
  page,
  totalPages,
  rangeStart,
  rangeEnd,
  emptyMessage,
  selectablePendingEntries,
  selectablePendingIds,
  selectedPendingEntries,
  selectedIds,
  allPendingSelected,
  isMutating,
  deletingId,
  onClearSelection,
  onRetryLoad,
  onToggleSelectAll,
  onToggleSelect,
  onRequestDelete,
  onPageChange,
}: {
  data: PaginatedWaitlist | null;
  entries: WaitlistEntry[];
  loading: boolean;
  loadError: string | null;
  statusFilter: StatusFilter;
  page: number;
  totalPages: number;
  rangeStart: number;
  rangeEnd: number;
  emptyMessage: string;
  selectablePendingEntries: WaitlistEntry[];
  selectablePendingIds: Set<number>;
  selectedPendingEntries: WaitlistEntry[];
  selectedIds: Set<number>;
  allPendingSelected: boolean;
  isMutating: boolean;
  deletingId: number | null;
  onClearSelection: () => void;
  onRetryLoad: () => void;
  onToggleSelectAll: () => void;
  onToggleSelect: (id: number) => void;
  onRequestDelete: (entry: WaitlistEntry, trigger: HTMLElement) => void;
  onPageChange: (nextPage: number) => void;
}) {
  return (
    <>
      {data && !loadError && (
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-xs font-body text-text/70">
          <p>
            {data.total > 0
              ? `Showing ${rangeStart}–${rangeEnd} of ${data.total.toLocaleString()}. `
              : ""}
            {statusFilter === "pending" ? "Ordered oldest first. " : ""}
            Selection applies to pending entries on this page only (max{" "}
            {PAGE_SIZE} per batch).
          </p>
          {selectablePendingEntries.length > 0 && (
            <div className="flex flex-wrap items-center gap-3">
              <span aria-live="polite" className="text-text/80">
                {selectedPendingEntries.length} of{" "}
                {selectablePendingEntries.length} pending selected on this page
              </span>
              {selectedPendingEntries.length > 0 && (
                <button
                  type="button"
                  onClick={onClearSelection}
                  disabled={isMutating}
                  className={`min-h-11 px-3 text-xs font-body border border-white/20 rounded-lg text-text hover:bg-white/10 transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${FOCUS_RING}`}
                >
                  Clear selection
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {loadError ? (
        <div
          role="alert"
          className="bg-red-500/10 border border-red-400/30 rounded-xl p-5 text-sm font-body text-red-200 space-y-3"
        >
          <p className="break-words">
            Couldn&apos;t load waitlist entries: {loadError}
          </p>
          <button
            type="button"
            onClick={onRetryLoad}
            className={`min-h-11 px-4 text-sm font-body border border-red-400/40 rounded-lg text-red-100 hover:bg-red-500/20 transition-colors ${SURFACE_FOCUS_RING}`}
          >
            Try again
          </button>
        </div>
      ) : (
        <div
          role="region"
          aria-label="Waitlist entries"
          tabIndex={0}
          className={`bg-surface border border-white/10 rounded-xl overflow-x-auto ${FOCUS_RING}`}
        >
          <table className="w-full min-w-[40rem] font-body text-sm">
            <thead>
              <tr className="border-b border-white/10 text-text/70 text-xs uppercase tracking-wider">
                <th scope="col" className="text-left px-3 py-2 w-12">
                  <label
                    className={`inline-flex items-center justify-center min-h-11 min-w-11 ${
                      selectablePendingEntries.length === 0 ||
                      loading ||
                      isMutating
                        ? "cursor-not-allowed"
                        : "cursor-pointer"
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={allPendingSelected}
                      onChange={onToggleSelectAll}
                      disabled={
                        selectablePendingEntries.length === 0 ||
                        loading ||
                        isMutating
                      }
                      className={`h-4 w-4 accent-primary cursor-pointer disabled:cursor-not-allowed ${SURFACE_FOCUS_RING}`}
                      aria-label="Select all pending entries on this page"
                    />
                  </label>
                </th>
                <th scope="col" className="text-left px-4 py-3 font-medium">
                  Email
                </th>
                <th scope="col" className="text-left px-4 py-3 font-medium">
                  Interest
                </th>
                <th scope="col" className="text-left px-4 py-3 font-medium">
                  Status
                </th>
                <th scope="col" className="text-left px-4 py-3 font-medium">
                  Joined
                </th>
                <th scope="col" className="text-right px-4 py-3 font-medium">
                  Actions
                </th>
              </tr>
            </thead>
            <tbody>
              {loading && !data ? (
                <tr>
                  <td
                    colSpan={6}
                    className="px-4 py-10 text-center text-text/70"
                  >
                    <div
                      className="w-6 h-6 rounded-full border-2 border-primary/30 border-t-primary animate-spin mx-auto"
                      role="status"
                      aria-label="Loading waitlist entries"
                    />
                  </td>
                </tr>
              ) : entries.length === 0 ? (
                <tr>
                  <td
                    colSpan={6}
                    className="px-4 py-10 text-center text-text/70"
                  >
                    {emptyMessage}
                  </td>
                </tr>
              ) : (
                entries.map((entry) => (
                  <WaitlistEntryRow
                    key={entry.id}
                    entry={entry}
                    showSelection
                    selectable={selectablePendingIds.has(entry.id)}
                    selected={selectedIds.has(entry.id)}
                    isMutating={isMutating}
                    deleting={deletingId === entry.id}
                    onToggleSelect={onToggleSelect}
                    onRequestDelete={onRequestDelete}
                  />
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {data && !loadError && totalPages > 1 && (
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <p className="font-body text-xs text-text/70">
            Page {page} of {totalPages}
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => onPageChange(page - 1)}
              disabled={page <= 1 || loading || isMutating}
              className={`min-h-11 flex-1 sm:flex-initial px-4 font-body text-xs border border-white/20 rounded-lg text-text/80 hover:text-text hover:bg-white/10 transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${FOCUS_RING}`}
            >
              Previous
            </button>
            <button
              type="button"
              onClick={() => onPageChange(page + 1)}
              disabled={page >= totalPages || loading || isMutating}
              className={`min-h-11 flex-1 sm:flex-initial px-4 font-body text-xs border border-white/20 rounded-lg text-text/80 hover:text-text hover:bg-white/10 transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${FOCUS_RING}`}
            >
              Next
            </button>
          </div>
        </div>
      )}
    </>
  );
}

function WaitlistConfirmDialogs({
  confirmState,
  inviting,
  deletingId,
  returnFocusRef,
  fallbackFocusRef,
  onCancel,
  onConfirmInvite,
  onConfirmDelete,
}: {
  confirmState: ConfirmState | null;
  inviting: boolean;
  deletingId: number | null;
  returnFocusRef: RefObject<HTMLElement | null>;
  fallbackFocusRef: RefObject<HTMLElement | null>;
  onCancel: () => void;
  onConfirmInvite: (entries: WaitlistEntry[]) => void;
  onConfirmDelete: (entry: WaitlistEntry) => void;
}) {
  if (!confirmState) return null;

  if (confirmState.kind === "invite") {
    return (
      <ConfirmDialog
        title={`Send ${confirmState.entries.length} invitation${confirmState.entries.length === 1 ? "" : "s"}?`}
        confirmLabel={
          inviting
            ? "Sending..."
            : `Confirm & send ${confirmState.entries.length} invite${confirmState.entries.length === 1 ? "" : "s"}`
        }
        confirmTone="primary"
        busy={inviting}
        returnFocusRef={returnFocusRef}
        fallbackFocusRef={fallbackFocusRef}
        onCancel={onCancel}
        onConfirm={() => onConfirmInvite(confirmState.entries)}
      >
        <p>
          You are about to invite{" "}
          <strong className="text-text font-medium">
            {confirmState.entries.length}
          </strong>{" "}
          pending {confirmState.entries.length === 1 ? "entry" : "entries"} from
          this page:
        </p>
        <ul
          role="list"
          className="max-h-36 sm:max-h-48 overflow-y-auto rounded-lg bg-bg/70 border border-white/10 divide-y divide-white/10 px-3 py-1"
        >
          {confirmState.entries.map((entry) => (
            <li
              key={entry.id}
              className="py-2 flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 text-xs"
            >
              <span className="text-text break-all">{entry.email}</span>
              <span className="text-text/70 shrink-0">
                {INTEREST_LABELS[entry.interest] ?? entry.interest}
              </span>
            </li>
          ))}
        </ul>
        <p>
          Each pending entry will receive a single-use invite code valid for{" "}
          {INVITE_EXPIRES_DAYS} days, move to Invited status, and be submitted to
          the email provider. If an email cannot be sent, the invite code is
          still created and you will be notified so you can share it manually.
        </p>
      </ConfirmDialog>
    );
  }

  const { entry } = confirmState;
  const linkedCodeId = entry.invite_code_id;
  const linkedCodeHref = inviteCodeHref(linkedCodeId);

  return (
    <ConfirmDialog
      title="Remove waitlist entry?"
      confirmLabel={deletingId !== null ? "Removing..." : "Remove entry"}
      confirmTone="danger"
      busy={deletingId !== null}
      returnFocusRef={returnFocusRef}
      fallbackFocusRef={fallbackFocusRef}
      onCancel={onCancel}
      onConfirm={() => onConfirmDelete(entry)}
    >
      <p>
        Remove{" "}
        <strong className="text-text font-medium break-all">
          {entry.email}
        </strong>{" "}
        ({entry.status}, {INTEREST_LABELS[entry.interest] ?? entry.interest})
        from the waitlist?
      </p>
      <p className="rounded-lg bg-amber-500/10 border border-amber-400/30 p-3 text-amber-200">
        Removing this entry only deletes it from the waitlist. It does not
        delete any user account and does not revoke any invitation code that was
        already issued.
      </p>
      {linkedCodeId !== null && (
        <p className="text-xs text-text/80">
          Linked invite code ID:{" "}
          <code className="font-mono text-primary-light bg-primary/15 border border-primary/30 px-1.5 py-0.5 rounded">
            #{linkedCodeId}
          </code>
          . Removing this waitlist entry clears the waitlist link without
          revoking code #{linkedCodeId}. To review or revoke it separately,{" "}
          <Link
            href={linkedCodeHref ?? "/admin/invite-codes"}
            className={`underline text-primary-light hover:text-primary ${SURFACE_FOCUS_RING}`}
          >
            {linkedCodeHref
              ? `open Code ID #${linkedCodeId} in Invite Codes`
              : "open Invite Codes"}
          </Link>
          .
        </p>
      )}
      {entry.status === "invited" && linkedCodeId === null && (
        <p className="text-xs text-text/70">
          This entry was already invited. To revoke an unused invitation code,
          manage it on the{" "}
          <Link
            href="/admin/invite-codes"
            className={`underline text-primary-light hover:text-primary ${SURFACE_FOCUS_RING}`}
          >
            Invite Codes
          </Link>{" "}
          page.
        </p>
      )}
      {entry.status === "registered" && (
        <p className="text-xs text-text/70">
          This person has already registered. To disable their account, manage
          it on the Users page.
        </p>
      )}
    </ConfirmDialog>
  );
}

function AdminWaitlistPageContent() {
  const searchParams = useSearchParams();
  const urlStatus = parseStatusFilter(searchParams?.get("status") ?? null);

  const [data, setData] = useState<PaginatedWaitlist | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>(urlStatus);
  const [reloadNonce, setReloadNonce] = useState(0);

  const lookupInputId = useId();
  const lookupHelpId = useId();
  const [lookupEmail, setLookupEmail] = useState("");
  const [lookupState, setLookupState] = useState<LookupState>({
    status: "idle",
  });

  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [confirmState, setConfirmState] = useState<ConfirmState | null>(null);
  const [inviting, setInviting] = useState(false);
  const [deletingId, setDeletingId] = useState<number | null>(null);

  const [inviteSummary, setInviteSummary] = useState<InviteSummary | null>(
    null,
  );
  const [revealedCodeIds, setRevealedCodeIds] = useState<Set<number>>(
    new Set(),
  );
  const [copiedEntryId, setCopiedEntryId] = useState<number | null>(null);
  const [copyErrorEntryId, setCopyErrorEntryId] = useState<number | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<ActionNotice | null>(null);

  const requestIdRef = useRef(0);
  const lookupRequestIdRef = useRef(0);
  const lookupAbortRef = useRef<AbortController | null>(null);
  const prevUrlStatusRef = useRef<StatusFilter>(urlStatus);
  const mutatingRef = useRef(false);
  const mountedRef = useRef(true);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTriggerRef = useRef<HTMLElement | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      lookupAbortRef.current?.abort();
      lookupAbortRef.current = null;
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (urlStatus === prevUrlStatusRef.current) return;
    prevUrlStatusRef.current = urlStatus;
    lookupRequestIdRef.current += 1;
    lookupAbortRef.current?.abort();
    lookupAbortRef.current = null;
    setLookupState({ status: "idle" });
    setLookupEmail("");
    setSelectedIds(new Set());
    setConfirmState(null);
    setInviteSummary(null);
    setRevealedCodeIds(new Set());
    setCopiedEntryId(null);
    setCopyErrorEntryId(null);
    setActionError(null);
    setActionNotice(null);
    setStatusFilter(urlStatus);
    setPage(1);
  }, [urlStatus]);

  useEffect(() => {
    const controller = new AbortController();
    const seq = ++requestIdRef.current;
    let redirected = false;

    setLoading(true);
    setLoadError(null);
    setData(null);
    setSelectedIds(new Set());

    adminGetWaitlist({
      page,
      perPage: PAGE_SIZE,
      status: statusFilter === "all" ? undefined : statusFilter,
      signal: controller.signal,
    })
      .then((result) => {
        if (requestIdRef.current !== seq || controller.signal.aborted) {
          return;
        }
        const safePerPage = Math.max(1, result.per_page || PAGE_SIZE);
        const maxPage = Math.max(1, Math.ceil(result.total / safePerPage));
        if (page > maxPage) {
          redirected = true;
          setPage(maxPage);
          return;
        }
        setData(result);
      })
      .catch((err: unknown) => {
        if (
          requestIdRef.current !== seq ||
          controller.signal.aborted ||
          isAbortError(err)
        ) {
          return;
        }
        setData(null);
        setSelectedIds(new Set());
        setLoadError(getErrorMessage(err, "Request failed."));
      })
      .finally(() => {
        if (
          requestIdRef.current === seq &&
          !controller.signal.aborted &&
          !redirected
        ) {
          setLoading(false);
        }
      });

    return () => {
      controller.abort();
    };
  }, [page, statusFilter, reloadNonce]);

  const isMutating = inviting || deletingId !== null;
  const isLookupMode = lookupState.status !== "idle";
  const lookupLoading = lookupState.status === "loading";
  const entries = data?.entries ?? [];
  const pendingEntries = entries.filter((entry) => entry.status === "pending");
  const selectablePendingEntries = pendingEntries.slice(0, PAGE_SIZE);
  const selectablePendingIds = new Set(
    selectablePendingEntries.map((entry) => entry.id),
  );
  const selectedPendingEntries = selectablePendingEntries.filter((entry) =>
    selectedIds.has(entry.id),
  );
  const allPendingSelected =
    selectablePendingEntries.length > 0 &&
    selectedPendingEntries.length === selectablePendingEntries.length;

  const safePerPage = Math.max(1, data?.per_page || PAGE_SIZE);
  const totalPages = data ? Math.max(1, Math.ceil(data.total / safePerPage)) : 1;
  const rangeStart =
    data && data.entries.length > 0 ? (page - 1) * safePerPage + 1 : 0;
  const rangeEnd =
    data && data.entries.length > 0
      ? Math.min(data.total, rangeStart + data.entries.length - 1)
      : 0;

  const openConfirm = (state: ConfirmState, trigger?: HTMLElement | null) => {
    if (isMutating) return;
    lastTriggerRef.current =
      trigger ??
      (document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null);
    setConfirmState(state);
  };

  const clearLookup = (clearInput = true) => {
    lookupRequestIdRef.current += 1;
    lookupAbortRef.current?.abort();
    lookupAbortRef.current = null;
    setLookupState({ status: "idle" });
    if (clearInput) {
      setLookupEmail("");
    }
  };

  const handleLookupSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isMutating) return;

    const trimmed = lookupEmail.trim();
    setSelectedIds(new Set());
    setConfirmState(null);
    setActionError(null);
    setActionNotice(null);

    lookupRequestIdRef.current += 1;
    lookupAbortRef.current?.abort();
    lookupAbortRef.current = null;

    if (!trimmed) {
      setLookupState({
        status: "error",
        message: "Enter an email address for exact lookup.",
      });
      return;
    }

    if (!isPlausibleEmail(trimmed)) {
      setLookupState({
        status: "error",
        message: "Enter a valid email address for exact lookup.",
      });
      return;
    }

    const controller = new AbortController();
    lookupAbortRef.current = controller;
    const seq = lookupRequestIdRef.current;
    setLookupState({ status: "loading" });

    adminLookupWaitlistByEmail(trimmed, controller.signal)
      .then((result) => {
        if (
          lookupRequestIdRef.current !== seq ||
          controller.signal.aborted ||
          !mountedRef.current
        ) {
          return;
        }
        setLookupState({ status: "done", entries: result.entries });
      })
      .catch((err: unknown) => {
        if (
          lookupRequestIdRef.current !== seq ||
          controller.signal.aborted ||
          isAbortError(err) ||
          !mountedRef.current
        ) {
          return;
        }
        const message =
          err instanceof ApiError && err.status === 422
            ? "Enter a valid email address for exact lookup."
            : getErrorMessage(err, "Lookup failed. Please try again.");
        setLookupState({ status: "error", message });
      })
      .finally(() => {
        if (lookupAbortRef.current === controller) {
          lookupAbortRef.current = null;
        }
      });
  };

  const handleFilterChange = (filter: StatusFilter) => {
    if (isMutating) return;
    clearLookup();
    setSelectedIds(new Set());
    setConfirmState(null);
    setInviteSummary(null);
    setRevealedCodeIds(new Set());
    setCopiedEntryId(null);
    setCopyErrorEntryId(null);
    setActionError(null);
    setActionNotice(null);

    if (filter === statusFilter && page === 1) {
      if (loadError) {
        setReloadNonce((n) => n + 1);
      }
      return;
    }
    setStatusFilter(filter);
    setPage(1);
  };

  const handlePageChange = (nextPage: number) => {
    if (isMutating || loading) return;
    const bounded = Math.min(totalPages, Math.max(1, nextPage));
    if (bounded === page) return;
    setSelectedIds(new Set());
    setConfirmState(null);
    setActionError(null);
    setActionNotice(null);
    setPage(bounded);
  };

  const toggleSelect = (id: number) => {
    if (isMutating || loading) return;
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (isMutating || loading || selectablePendingEntries.length === 0) return;
    if (allPendingSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(selectablePendingEntries.map((entry) => entry.id)));
    }
  };

  const handleConfirmInvite = async (targets: WaitlistEntry[]) => {
    if (mutatingRef.current || targets.length === 0) return;
    const entryIds = targets.slice(0, PAGE_SIZE).map((entry) => entry.id);

    mutatingRef.current = true;
    setInviting(true);
    setActionError(null);
    setActionNotice(null);

    try {
      const response = await adminInviteWaitlistEntries({
        entry_ids: entryIds,
      });
      if (!mountedRef.current) return;
      lastTriggerRef.current = null;
      setConfirmState(null);
      setSelectedIds(new Set());
      setRevealedCodeIds(new Set());
      setCopiedEntryId(null);
      setCopyErrorEntryId(null);
      setInviteSummary({
        requestedCount: entryIds.length,
        response,
      });
      setReloadNonce((n) => n + 1);
    } catch (err: unknown) {
      if (!mountedRef.current) return;
      setConfirmState(null);
      setActionError(
        `Couldn't send invites: ${getErrorMessage(err, "Please try again.")}`,
      );
    } finally {
      mutatingRef.current = false;
      if (mountedRef.current) {
        setInviting(false);
      }
    }
  };

  const handleConfirmDelete = async (entry: WaitlistEntry) => {
    if (mutatingRef.current) return;

    mutatingRef.current = true;
    setDeletingId(entry.id);
    setActionError(null);
    setActionNotice(null);

    try {
      await adminDeleteWaitlistEntry(entry.id);
      if (!mountedRef.current) return;
      lastTriggerRef.current = null;
      setConfirmState(null);
      setSelectedIds((prev) => {
        if (!prev.has(entry.id)) return prev;
        const next = new Set(prev);
        next.delete(entry.id);
        return next;
      });
      setLookupState((prev) =>
        prev.status === "done"
          ? {
              status: "done",
              entries: prev.entries.filter((item) => item.id !== entry.id),
            }
          : prev,
      );
      setActionNotice(
        entry.invite_code_id !== null
          ? {
              message: `Removed ${entry.email} from the waitlist. No user accounts were deleted and linked invite code ID #${entry.invite_code_id} was not revoked automatically.`,
              inviteCodeId: entry.invite_code_id,
            }
          : {
              message: `Removed ${entry.email} from the waitlist. No user accounts were deleted and no invitation codes were revoked.`,
            },
      );
      setReloadNonce((n) => n + 1);
    } catch (err: unknown) {
      if (!mountedRef.current) return;
      setConfirmState(null);
      setActionError(
        `Couldn't remove ${entry.email}: ${getErrorMessage(err, "Please try again.")}`,
      );
    } finally {
      mutatingRef.current = false;
      if (mountedRef.current) {
        setDeletingId(null);
      }
    }
  };

  const toggleRevealCode = (entryId: number) => {
    setRevealedCodeIds((prev) => {
      const next = new Set(prev);
      if (next.has(entryId)) {
        next.delete(entryId);
      } else {
        next.add(entryId);
      }
      return next;
    });
  };

  const copyInviteCode = async (entryId: number, code: string) => {
    if (copyTimerRef.current !== null) {
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    setCopyErrorEntryId(null);
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error("Clipboard unavailable");
      }
      await navigator.clipboard.writeText(code);
      if (!mountedRef.current) return;
      setCopiedEntryId(entryId);
      copyTimerRef.current = setTimeout(() => {
        if (mountedRef.current) {
          setCopiedEntryId(null);
        }
      }, 2500);
    } catch {
      if (!mountedRef.current) return;
      setCopiedEntryId(null);
      setCopyErrorEntryId(entryId);
    }
  };

  const dismissInviteSummary = () => {
    setInviteSummary(null);
    setRevealedCodeIds(new Set());
    setCopiedEntryId(null);
    setCopyErrorEntryId(null);
  };

  const summarySubtitle = getWaitlistSubtitle(
    lookupState,
    loadError,
    data,
    statusFilter,
  );

  const emptyMessage =
    statusFilter === "all"
      ? "No waitlist entries yet."
      : `No ${statusFilter} waitlist entries.`;

  const handleRequestDelete = (entry: WaitlistEntry, trigger: HTMLElement) => {
    openConfirm({ kind: "delete", entry }, trigger);
  };

  return (
    <div
      className="space-y-6 max-w-5xl"
      aria-busy={loading || lookupLoading || isMutating}
    >
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
        <div>
          <h1
            ref={headingRef}
            tabIndex={-1}
            className="font-display text-2xl text-text font-light focus:outline-none"
          >
            Waitlist
          </h1>
          <p
            className="font-body text-sm text-text/70 mt-1"
            aria-live="polite"
          >
            {summarySubtitle}
          </p>
        </div>
        <button
          type="button"
          onClick={(event) =>
            openConfirm(
              { kind: "invite", entries: selectedPendingEntries },
              event.currentTarget,
            )
          }
          disabled={
            isLookupMode ||
            selectedPendingEntries.length === 0 ||
            loading ||
            isMutating
          }
          className={`min-h-11 w-full sm:w-auto px-4 text-sm font-body bg-primary/15 text-primary-light border border-primary/40 rounded-lg hover:bg-primary/25 transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${FOCUS_RING}`}
        >
          {inviting
            ? "Sending..."
            : !isLookupMode && selectedPendingEntries.length > 0
              ? `Send ${selectedPendingEntries.length} Invite${selectedPendingEntries.length !== 1 ? "s" : ""}`
              : "Send Invites"}
        </button>
      </div>

      {/* Action error */}
      {actionError && (
        <div
          role="alert"
          className="bg-red-500/10 border border-red-400/30 rounded-xl px-4 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-sm font-body text-red-200"
        >
          <p className="min-w-0 break-words">{actionError}</p>
          <button
            type="button"
            onClick={() => setActionError(null)}
            className={`min-h-11 sm:shrink-0 px-3 text-xs border border-red-400/40 rounded-lg text-red-200 hover:bg-red-500/20 transition-colors ${SURFACE_FOCUS_RING}`}
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Action notice */}
      {actionNotice && (() => {
        const codeHref = inviteCodeHref(actionNotice.inviteCodeId);
        return (
          <div
            role="status"
            className="bg-surface border border-white/15 rounded-xl px-4 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-sm font-body text-text"
          >
            <div className="min-w-0 space-y-1">
              <p className="break-words">{actionNotice.message}</p>
              {codeHref && actionNotice.inviteCodeId !== undefined && (
                <p>
                  <Link
                    href={codeHref}
                    className={`inline-flex items-center min-h-11 text-xs font-body underline text-primary-light hover:text-primary ${SURFACE_FOCUS_RING}`}
                  >
                    Open Code ID #{actionNotice.inviteCodeId} in Invite Codes
                  </Link>
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={() => setActionNotice(null)}
              className={`min-h-11 sm:shrink-0 px-3 text-xs border border-white/20 rounded-lg text-text/80 hover:text-text hover:bg-white/10 transition-colors ${SURFACE_FOCUS_RING}`}
            >
              Dismiss
            </button>
          </div>
        );
      })()}

      {/* Invite results */}
      {inviteSummary && (
        <InviteResultsPanel
          inviteSummary={inviteSummary}
          revealedCodeIds={revealedCodeIds}
          copiedEntryId={copiedEntryId}
          copyErrorEntryId={copyErrorEntryId}
          onToggleReveal={toggleRevealCode}
          onCopyCode={copyInviteCode}
          onDismiss={dismissInviteSummary}
        />
      )}

      {/* Status filter tabs */}
      <div
        role="group"
        aria-label="Filter waitlist by status"
        className="flex flex-wrap gap-2"
      >
        {FILTERS.map((filter) => (
          <button
            key={filter.value}
            type="button"
            onClick={() => handleFilterChange(filter.value)}
            aria-pressed={!isLookupMode && statusFilter === filter.value}
            disabled={isMutating}
            className={`min-h-11 px-4 text-sm font-body rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${FOCUS_RING} ${
              !isLookupMode && statusFilter === filter.value
                ? "bg-primary/15 text-primary-light border border-primary/40"
                : "text-text/70 border border-white/10 hover:text-text hover:bg-white/5"
            }`}
          >
            {filter.label}
          </button>
        ))}
      </div>

      {/* Private exact email lookup */}
      <form
        onSubmit={handleLookupSubmit}
        noValidate
        aria-label="Private exact email lookup"
        className="bg-surface border border-white/10 rounded-xl p-4 space-y-2"
      >
        <div className="flex flex-col sm:flex-row sm:items-end gap-3">
          <div className="flex-1 min-w-0 space-y-1">
            <label
              htmlFor={lookupInputId}
              className="block text-xs font-body font-medium text-text/80"
            >
              Find exact email (for verified removal requests)
            </label>
            <input
              id={lookupInputId}
              type="email"
              value={lookupEmail}
              onChange={(event) => setLookupEmail(event.target.value)}
              disabled={isMutating}
              autoComplete="off"
              spellCheck={false}
              placeholder="person@example.com"
              aria-describedby={lookupHelpId}
              className={`min-h-11 w-full bg-bg border border-white/15 rounded-lg px-3 text-sm font-body text-text placeholder:text-text/40 disabled:opacity-50 ${SURFACE_FOCUS_RING}`}
            />
          </div>
          <div className="flex flex-wrap gap-2 sm:shrink-0">
            <button
              type="submit"
              disabled={isMutating}
              className={`min-h-11 flex-1 sm:flex-initial px-4 text-sm font-body border border-primary/40 bg-primary/15 text-primary-light rounded-lg hover:bg-primary/25 transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${SURFACE_FOCUS_RING}`}
            >
              Find entry
            </button>
            {(isLookupMode || lookupEmail.length > 0) && (
              <button
                type="button"
                onClick={() => {
                  setActionError(null);
                  setActionNotice(null);
                  clearLookup();
                }}
                disabled={isMutating}
                className={`min-h-11 flex-1 sm:flex-initial px-4 text-sm font-body border border-white/20 text-text/80 rounded-lg hover:text-text hover:bg-white/10 transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${SURFACE_FOCUS_RING}`}
              >
                {isLookupMode ? "Back to list" : "Clear"}
              </button>
            )}
          </div>
        </div>
        <p id={lookupHelpId} className="text-xs font-body text-text/70">
          Exact, case-insensitive match sent privately via POST (never added to
          the URL or browser history).
        </p>
      </form>

      {/* Lookup mode OR Paginated list */}
      {lookupState.status !== "idle" ? (
        <WaitlistLookupSection
          lookupState={lookupState}
          isMutating={isMutating}
          deletingId={deletingId}
          onClearLookup={() => clearLookup()}
          onRequestDelete={handleRequestDelete}
        />
      ) : (
        <WaitlistTableSection
          data={data}
          entries={entries}
          loading={loading}
          loadError={loadError}
          statusFilter={statusFilter}
          page={page}
          totalPages={totalPages}
          rangeStart={rangeStart}
          rangeEnd={rangeEnd}
          emptyMessage={emptyMessage}
          selectablePendingEntries={selectablePendingEntries}
          selectablePendingIds={selectablePendingIds}
          selectedPendingEntries={selectedPendingEntries}
          selectedIds={selectedIds}
          allPendingSelected={allPendingSelected}
          isMutating={isMutating}
          deletingId={deletingId}
          onClearSelection={() => setSelectedIds(new Set())}
          onRetryLoad={() => setReloadNonce((n) => n + 1)}
          onToggleSelectAll={toggleSelectAll}
          onToggleSelect={toggleSelect}
          onRequestDelete={handleRequestDelete}
          onPageChange={handlePageChange}
        />
      )}

      {/* Accessible confirmation dialogs */}
      <WaitlistConfirmDialogs
        confirmState={confirmState}
        inviting={inviting}
        deletingId={deletingId}
        returnFocusRef={lastTriggerRef}
        fallbackFocusRef={headingRef}
        onCancel={() => {
          if (!isMutating) setConfirmState(null);
        }}
        onConfirmInvite={handleConfirmInvite}
        onConfirmDelete={handleConfirmDelete}
      />
    </div>
  );
}

export default function AdminWaitlistPage() {
  return (
    <Suspense
      fallback={
        <div className="flex justify-center py-16">
          <div
            className="w-6 h-6 rounded-full border-2 border-primary/30 border-t-primary animate-spin"
            role="status"
            aria-label="Loading waitlist entries"
          />
        </div>
      }
    >
      <AdminWaitlistPageContent />
    </Suspense>
  );
}
