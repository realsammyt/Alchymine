"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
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
  adminBulkCreateInviteCodes,
  adminCreateInviteCode,
  adminDeleteInviteCode,
  adminGetInviteCodes,
  adminUpdateInviteCode,
} from "@/lib/api";
import type {
  InviteCode as InviteCodeType,
  PaginatedInviteCodes,
} from "@/lib/api";

const PAGE_SIZE = 20;
const MAX_INT32 = 2_147_483_647;

const FOCUS_RING =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 focus-visible:ring-offset-2 focus-visible:ring-offset-bg";

const SURFACE_FOCUS_RING =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 focus-visible:ring-offset-2 focus-visible:ring-offset-surface";

type CodeIdFilter =
  | { kind: "none" }
  | { kind: "valid"; id: number }
  | { kind: "invalid" };

type ConfirmState =
  | { kind: "revoke"; code: InviteCodeType }
  | { kind: "delete"; code: InviteCodeType };

function parseCodeIdParam(raw: string | null): CodeIdFilter {
  if (raw === null) return { kind: "none" };
  if (!/^[1-9][0-9]*$/.test(raw)) return { kind: "invalid" };
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > MAX_INT32) {
    return { kind: "invalid" };
  }
  return { kind: "valid", id: parsed };
}

function getSafeErrorMessage(
  err: unknown,
  fallback: string,
  secretToScrub?: string,
): string {
  if (err instanceof Error && err.message.trim()) {
    const trimmed = err.message.trim();
    if (secretToScrub && trimmed.includes(secretToScrub)) {
      return fallback;
    }
    return trimmed;
  }
  return fallback;
}

function isAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException || err instanceof Error) &&
    err.name === "AbortError"
  );
}

function formatDateTime(value: string): string {
  const normalized =
    value.includes(" ") && !value.includes("T")
      ? value.replace(" ", "T")
      : value;
  const parsed = new Date(normalized);
  if (Number.isNaN(parsed.getTime())) {
    return value;
  }
  return parsed.toLocaleString();
}

type CreateInvitePayload =
  | {
      mode: "single";
      code: string;
      maxUses: number;
      expiresAt: string;
      note: string;
    }
  | {
      mode: "bulk";
      count: number;
      maxUses: number;
      expiresAt: string;
      note: string;
    };

function getInviteCodesSubtitle({
  hasInvalidCodeIdFilter,
  loadError,
  data,
  codeIdFilter,
  activeOnly,
}: {
  hasInvalidCodeIdFilter: boolean;
  loadError: string | null;
  data: PaginatedInviteCodes | null;
  codeIdFilter: CodeIdFilter;
  activeOnly: boolean;
}): string {
  if (hasInvalidCodeIdFilter) {
    return "Invalid code ID filter";
  }
  if (loadError) {
    return "Unable to load invite codes";
  }
  if (!data) {
    return codeIdFilter.kind === "valid"
      ? `Loading Code ID #${codeIdFilter.id}...`
      : "Loading invite codes...";
  }
  if (codeIdFilter.kind === "valid") {
    if (data.total === 0) {
      return activeOnly
        ? `No active match for Code ID #${codeIdFilter.id}`
        : `No match for Code ID #${codeIdFilter.id}`;
    }
    return activeOnly
      ? `Showing active Code ID #${codeIdFilter.id}`
      : `Showing Code ID #${codeIdFilter.id}`;
  }
  const noun = data.total === 1 ? "code" : "codes";
  return activeOnly
    ? `${data.total.toLocaleString()} active ${noun}`
    : `${data.total.toLocaleString()} total ${noun}`;
}

function CreateInviteCodeForm({
  creating,
  isMutating,
  onSubmitCreate,
}: {
  creating: boolean;
  isMutating: boolean;
  onSubmitCreate: (payload: CreateInvitePayload) => Promise<string | null>;
}) {
  const [createMode, setCreateMode] = useState<"single" | "bulk">("single");
  const [newCode, setNewCode] = useState("");
  const [maxUses, setMaxUses] = useState("1");
  const [expiresAt, setExpiresAt] = useState("");
  const [note, setNote] = useState("");
  const [bulkCount, setBulkCount] = useState("5");
  const [createError, setCreateError] = useState<string | null>(null);

  const singleCodeInputId = useId();
  const bulkCountInputId = useId();
  const maxUsesInputId = useId();
  const expiresAtInputId = useId();
  const noteInputId = useId();
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isMutating) return;

    const parsedMaxUses = Number(maxUses);
    if (
      !Number.isInteger(parsedMaxUses) ||
      parsedMaxUses < 1 ||
      parsedMaxUses > 10000
    ) {
      setCreateError("Max uses must be a whole number between 1 and 10,000.");
      return;
    }

    const trimmedCode = newCode.trim();
    if (createMode === "single" && trimmedCode.length > 64) {
      setCreateError("Custom invite code must be at most 64 characters.");
      return;
    }

    const parsedBulkCount = Number(bulkCount);
    if (
      createMode === "bulk" &&
      (!Number.isInteger(parsedBulkCount) ||
        parsedBulkCount < 1 ||
        parsedBulkCount > 100)
    ) {
      setCreateError(
        "Number of codes must be a whole number between 1 and 100.",
      );
      return;
    }

    setCreateError(null);
    const trimmedNote = note.trim();
    const errorMessage = await onSubmitCreate(
      createMode === "single"
        ? {
            mode: "single",
            code: trimmedCode,
            maxUses: parsedMaxUses,
            expiresAt,
            note: trimmedNote,
          }
        : {
            mode: "bulk",
            count: parsedBulkCount,
            maxUses: parsedMaxUses,
            expiresAt,
            note: trimmedNote,
          },
    );
    if (mountedRef.current && errorMessage) {
      setCreateError(errorMessage);
    }
  };

  return (
    <form
      onSubmit={handleSubmit}
      noValidate
      aria-label="Create invite codes"
      className="bg-surface border border-white/10 rounded-xl p-4 sm:p-6 space-y-4"
    >
      <div
        role="group"
        aria-label="Creation mode"
        className="flex flex-wrap gap-2"
      >
        <button
          type="button"
          onClick={() => {
            setCreateMode("single");
            setCreateError(null);
          }}
          aria-pressed={createMode === "single"}
          disabled={isMutating}
          className={`min-h-11 px-4 text-sm font-body rounded-lg transition-colors disabled:opacity-50 ${SURFACE_FOCUS_RING} ${
            createMode === "single"
              ? "bg-primary/15 text-primary-light border border-primary/40"
              : "text-text/70 border border-white/10 hover:text-text hover:bg-white/5"
          }`}
        >
          Single
        </button>
        <button
          type="button"
          onClick={() => {
            setCreateMode("bulk");
            setCreateError(null);
          }}
          aria-pressed={createMode === "bulk"}
          disabled={isMutating}
          className={`min-h-11 px-4 text-sm font-body rounded-lg transition-colors disabled:opacity-50 ${SURFACE_FOCUS_RING} ${
            createMode === "bulk"
              ? "bg-primary/15 text-primary-light border border-primary/40"
              : "text-text/70 border border-white/10 hover:text-text hover:bg-white/5"
          }`}
        >
          Bulk
        </button>
      </div>

      {createError && (
        <div
          role="alert"
          className="bg-red-500/10 border border-red-400/30 rounded-lg px-3 py-2 text-xs font-body text-red-200 break-words"
        >
          {createError}
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        {createMode === "single" ? (
          <div className="min-w-0">
            <label
              htmlFor={singleCodeInputId}
              className="block text-xs font-body text-text/80 mb-1"
            >
              Code (leave empty to auto-generate)
            </label>
            <input
              id={singleCodeInputId}
              type="text"
              value={newCode}
              onChange={(e) => setNewCode(e.target.value)}
              maxLength={64}
              autoComplete="off"
              spellCheck={false}
              disabled={isMutating}
              placeholder="Auto-generated"
              className={`min-h-11 w-full bg-bg border border-white/15 rounded-lg px-3 py-2 text-sm font-body text-text placeholder:text-text/40 disabled:opacity-50 ${SURFACE_FOCUS_RING}`}
            />
          </div>
        ) : (
          <div className="min-w-0">
            <label
              htmlFor={bulkCountInputId}
              className="block text-xs font-body text-text/80 mb-1"
            >
              Number of codes (1-100)
            </label>
            <input
              id={bulkCountInputId}
              type="number"
              min={1}
              max={100}
              value={bulkCount}
              onChange={(e) => setBulkCount(e.target.value)}
              disabled={isMutating}
              className={`min-h-11 w-full bg-bg border border-white/15 rounded-lg px-3 py-2 text-sm font-body text-text disabled:opacity-50 ${SURFACE_FOCUS_RING}`}
            />
          </div>
        )}
        <div className="min-w-0">
          <label
            htmlFor={maxUsesInputId}
            className="block text-xs font-body text-text/80 mb-1"
          >
            Max uses per code
          </label>
          <input
            id={maxUsesInputId}
            type="number"
            min={1}
            max={10000}
            value={maxUses}
            onChange={(e) => setMaxUses(e.target.value)}
            disabled={isMutating}
            className={`min-h-11 w-full bg-bg border border-white/15 rounded-lg px-3 py-2 text-sm font-body text-text disabled:opacity-50 ${SURFACE_FOCUS_RING}`}
          />
        </div>
        <div className="min-w-0">
          <label
            htmlFor={expiresAtInputId}
            className="block text-xs font-body text-text/80 mb-1"
          >
            Expires at (optional)
          </label>
          <input
            id={expiresAtInputId}
            type="datetime-local"
            value={expiresAt}
            onChange={(e) => setExpiresAt(e.target.value)}
            disabled={isMutating}
            className={`min-h-11 w-full bg-bg border border-white/15 rounded-lg px-3 py-2 text-sm font-body text-text disabled:opacity-50 ${SURFACE_FOCUS_RING}`}
          />
        </div>
        <div className="min-w-0">
          <label
            htmlFor={noteInputId}
            className="block text-xs font-body text-text/80 mb-1"
          >
            Note (optional)
          </label>
          <input
            id={noteInputId}
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={255}
            disabled={isMutating}
            placeholder="e.g. Beta testers batch 1"
            className={`min-h-11 w-full bg-bg border border-white/15 rounded-lg px-3 py-2 text-sm font-body text-text placeholder:text-text/40 disabled:opacity-50 ${SURFACE_FOCUS_RING}`}
          />
        </div>
      </div>

      <button
        type="submit"
        disabled={isMutating}
        className={`min-h-11 w-full sm:w-auto px-4 text-sm font-body font-medium bg-primary text-bg rounded-lg hover:bg-primary-light transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${SURFACE_FOCUS_RING}`}
      >
        {creating
          ? "Creating..."
          : createMode === "single"
            ? "Create Code"
            : `Create ${bulkCount || "0"} ${bulkCount === "1" ? "Code" : "Codes"}`}
      </button>
    </form>
  );
}

function InviteCodesTable({
  codes,
  loading,
  hasData,
  codeIdFilter,
  activeOnly,
  hasActiveFilter,
  revealedIds,
  copiedId,
  copyErrorId,
  isMutating,
  revokingId,
  deletingId,
  onIncludeRevoked,
  onClearAllFilters,
  onToggleReveal,
  onCopyCode,
  onRequestRevoke,
  onRequestDelete,
}: {
  codes: InviteCodeType[];
  loading: boolean;
  hasData: boolean;
  codeIdFilter: CodeIdFilter;
  activeOnly: boolean;
  hasActiveFilter: boolean;
  revealedIds: Set<number>;
  copiedId: number | null;
  copyErrorId: number | null;
  isMutating: boolean;
  revokingId: number | null;
  deletingId: number | null;
  onIncludeRevoked: () => void;
  onClearAllFilters: () => void;
  onToggleReveal: (codeId: number) => void;
  onCopyCode: (code: InviteCodeType) => void;
  onRequestRevoke: (code: InviteCodeType, trigger: HTMLElement) => void;
  onRequestDelete: (code: InviteCodeType, trigger: HTMLElement) => void;
}) {
  return (
    <div
      role="region"
      aria-label="Invite codes"
      tabIndex={0}
      className={`bg-surface border border-white/10 rounded-xl overflow-x-auto ${FOCUS_RING}`}
    >
      <table className="w-full min-w-[46rem] font-body text-sm">
        <thead>
          <tr className="border-b border-white/10 text-text/70 text-xs uppercase tracking-wider">
            <th scope="col" className="text-left px-4 py-3 font-medium">
              Code ID
            </th>
            <th scope="col" className="text-left px-4 py-3 font-medium">
              Code
            </th>
            <th scope="col" className="text-left px-4 py-3 font-medium">
              Uses
            </th>
            <th scope="col" className="text-left px-4 py-3 font-medium">
              Expires
            </th>
            <th scope="col" className="text-left px-4 py-3 font-medium">
              Status
            </th>
            <th scope="col" className="text-left px-4 py-3 font-medium">
              Note
            </th>
            <th scope="col" className="text-right px-4 py-3 font-medium">
              Actions
            </th>
          </tr>
        </thead>
        <tbody>
          {loading && !hasData ? (
            <tr>
              <td colSpan={7} className="px-4 py-10 text-center text-text/70">
                <div
                  className="w-6 h-6 rounded-full border-2 border-primary/30 border-t-primary animate-spin mx-auto"
                  role="status"
                  aria-label="Loading invite codes"
                />
              </td>
            </tr>
          ) : codes.length === 0 ? (
            <tr>
              <td
                colSpan={7}
                className="px-4 py-10 text-center text-text/70 space-y-3"
              >
                <p>
                  {codeIdFilter.kind === "valid"
                    ? activeOnly
                      ? `Code ID #${codeIdFilter.id} is not currently active (or was deleted).`
                      : `No invite code found for Code ID #${codeIdFilter.id}. It may have been deleted.`
                    : activeOnly
                      ? "No active invite codes."
                      : "No invite codes yet."}
                </p>
                {hasActiveFilter && (
                  <div className="flex flex-wrap justify-center gap-2">
                    {codeIdFilter.kind === "valid" && activeOnly && (
                      <button
                        type="button"
                        onClick={onIncludeRevoked}
                        disabled={isMutating}
                        className={`min-h-11 px-4 text-xs font-body border border-primary/40 bg-primary/15 text-primary-light rounded-lg hover:bg-primary/25 transition-colors disabled:opacity-50 ${SURFACE_FOCUS_RING}`}
                      >
                        Include revoked
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={onClearAllFilters}
                      disabled={isMutating}
                      className={`min-h-11 px-4 text-xs font-body border border-white/20 text-text/80 rounded-lg hover:text-text hover:bg-white/10 transition-colors disabled:opacity-50 ${SURFACE_FOCUS_RING}`}
                    >
                      Show all codes
                    </button>
                  </div>
                )}
              </td>
            </tr>
          ) : (
            codes.map((code) => {
              const isRevealed = revealedIds.has(code.id);
              const isCopied = copiedId === code.id;
              const copyFailed = copyErrorId === code.id;
              return (
                <tr
                  key={code.id}
                  className="border-b border-white/10 last:border-b-0 hover:bg-white/[0.03] transition-colors"
                >
                  <td className="px-4 py-3 font-mono text-xs text-text whitespace-nowrap">
                    Code ID #{code.id}
                  </td>
                  <td className="px-4 py-3">
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        {isRevealed ? (
                          <code className="text-xs font-mono text-primary-light bg-primary/15 border border-primary/30 px-2 py-1 rounded break-all">
                            {code.code}
                          </code>
                        ) : (
                          <span className="text-xs font-body text-text/70">
                            Hidden
                          </span>
                        )}
                        <button
                          type="button"
                          aria-expanded={isRevealed}
                          aria-label={
                            isRevealed
                              ? `Hide invite code for Code ID #${code.id}`
                              : `Reveal invite code for Code ID #${code.id}`
                          }
                          onClick={() => onToggleReveal(code.id)}
                          className={`min-h-11 px-3 text-xs font-body border border-white/20 rounded-lg text-text hover:bg-white/10 transition-colors ${SURFACE_FOCUS_RING}`}
                        >
                          {isRevealed ? "Hide" : "Reveal"}
                        </button>
                        <button
                          type="button"
                          aria-label={`Copy invite code for Code ID #${code.id}`}
                          onClick={() => onCopyCode(code)}
                          className={`min-h-11 px-3 text-xs font-body border border-primary/40 rounded-lg text-primary-light hover:bg-primary/15 transition-colors ${SURFACE_FOCUS_RING}`}
                        >
                          {isCopied ? "Copied" : "Copy"}
                        </button>
                        <span className="sr-only" aria-live="polite">
                          {isCopied
                            ? `Copied invite code for Code ID #${code.id}`
                            : ""}
                        </span>
                      </div>
                      {copyFailed && (
                        <p
                          role="alert"
                          className="text-xs font-body text-red-200"
                        >
                          Couldn&apos;t copy automatically. Reveal Code ID #
                          {code.id} to copy it manually.
                        </p>
                      )}
                    </div>
                  </td>
                  <td className="px-4 py-3 text-text/80 whitespace-nowrap">
                    {code.uses_count} / {code.max_uses}
                  </td>
                  <td className="px-4 py-3 text-text/70 text-xs whitespace-nowrap">
                    {code.expires_at ? formatDateTime(code.expires_at) : "Never"}
                  </td>
                  <td className="px-4 py-3 whitespace-nowrap">
                    <span
                      className={`inline-block px-2.5 py-0.5 rounded-full text-xs font-medium border ${
                        code.is_active
                          ? "bg-green-500/15 text-green-300 border-green-400/30"
                          : "bg-red-500/15 text-red-300 border-red-400/30"
                      }`}
                    >
                      {code.is_active ? "Active" : "Revoked"}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-text/70 text-xs max-w-[14rem] break-words">
                    {code.note || "—"}
                  </td>
                  <td className="px-4 py-3 text-right whitespace-nowrap">
                    <div className="inline-flex flex-wrap justify-end gap-2">
                      {code.is_active && (
                        <button
                          type="button"
                          onClick={(event) =>
                            onRequestRevoke(code, event.currentTarget)
                          }
                          disabled={isMutating}
                          aria-label={`Revoke Code ID #${code.id}`}
                          className={`min-h-11 px-3 text-xs font-body border border-amber-400/40 text-amber-300 rounded-lg hover:bg-amber-500/15 transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${SURFACE_FOCUS_RING}`}
                        >
                          {revokingId === code.id ? "Revoking..." : "Revoke"}
                        </button>
                      )}
                      {code.uses_count === 0 && (
                        <button
                          type="button"
                          onClick={(event) =>
                            onRequestDelete(code, event.currentTarget)
                          }
                          disabled={isMutating}
                          aria-label={`Delete Code ID #${code.id}`}
                          className={`min-h-11 px-3 text-xs font-body border border-red-400/40 text-red-300 rounded-lg hover:bg-red-500/15 transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${SURFACE_FOCUS_RING}`}
                        >
                          {deletingId === code.id ? "Deleting..." : "Delete"}
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );
}

function InviteCodeConfirmDialogs({
  confirmState,
  revokingId,
  deletingId,
  returnFocusRef,
  fallbackFocusRef,
  onCancel,
  onConfirmRevoke,
  onConfirmDelete,
}: {
  confirmState: ConfirmState | null;
  revokingId: number | null;
  deletingId: number | null;
  returnFocusRef: RefObject<HTMLElement | null>;
  fallbackFocusRef: RefObject<HTMLElement | null>;
  onCancel: () => void;
  onConfirmRevoke: (code: InviteCodeType) => void;
  onConfirmDelete: (code: InviteCodeType) => void;
}) {
  if (!confirmState) return null;

  const { code } = confirmState;

  if (confirmState.kind === "revoke") {
    return (
      <ConfirmDialog
        title={`Revoke Code ID #${code.id}?`}
        confirmLabel={
          revokingId !== null ? "Revoking..." : `Revoke Code ID #${code.id}`
        }
        confirmTone="warning"
        busy={revokingId !== null}
        returnFocusRef={returnFocusRef}
        fallbackFocusRef={fallbackFocusRef}
        onCancel={onCancel}
        onConfirm={() => onConfirmRevoke(code)}
      >
        <p>
          You are about to revoke{" "}
          <strong className="font-mono font-medium text-text">
            Code ID #{code.id}
          </strong>{" "}
          ({code.uses_count} / {code.max_uses} uses
          {code.note ? `, note: ${code.note}` : ""}).
        </p>
        <p className="rounded-lg bg-amber-500/10 border border-amber-400/30 p-3 text-amber-200">
          Revoking Code ID #{code.id} marks it inactive immediately so it can no
          longer be used to register a new account. Existing accounts that
          already redeemed it are not deleted, and the audit trail is preserved.
        </p>
      </ConfirmDialog>
    );
  }

  return (
    <ConfirmDialog
      title={`Delete Code ID #${code.id}?`}
      confirmLabel={
        deletingId !== null ? "Deleting..." : `Delete Code ID #${code.id}`
      }
      confirmTone="danger"
      busy={deletingId !== null}
      returnFocusRef={returnFocusRef}
      fallbackFocusRef={fallbackFocusRef}
      onCancel={onCancel}
      onConfirm={() => onConfirmDelete(code)}
    >
      <p>
        You are about to permanently delete unused{" "}
        <strong className="font-mono font-medium text-text">
          Code ID #{code.id}
        </strong>{" "}
        ({code.is_active ? "Active" : "Revoked"}, {code.uses_count} /{" "}
        {code.max_uses} uses
        {code.note ? `, note: ${code.note}` : ""}).
      </p>
      <p className="rounded-lg bg-red-500/10 border border-red-400/30 p-3 text-red-200">
        Permanently deleting Code ID #{code.id} removes the record from the
        database and clears any remaining waitlist link to it. This cannot be
        undone. Only unused codes can be deleted; if it is redeemed before
        deletion completes, deletion will be refused.
      </p>
    </ConfirmDialog>
  );
}

function AdminInviteCodesPageContent() {
  const router = useRouter();
  const pathname = usePathname() || "/admin/invite-codes";
  const searchParams = useSearchParams();
  const rawUrlCodeId = searchParams?.get("code_id") ?? null;
  const parsedUrlCodeId = parseCodeIdParam(rawUrlCodeId);

  const [codeIdFilter, setCodeIdFilter] =
    useState<CodeIdFilter>(parsedUrlCodeId);
  const [codeIdInput, setCodeIdInput] = useState(
    parsedUrlCodeId.kind === "valid" ? String(parsedUrlCodeId.id) : "",
  );
  const [codeIdInputError, setCodeIdInputError] = useState<string | null>(null);
  const [activeOnly, setActiveOnly] = useState(false);

  const [data, setData] = useState<PaginatedInviteCodes | null>(null);
  const [loading, setLoading] = useState(parsedUrlCodeId.kind !== "invalid");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [reloadNonce, setReloadNonce] = useState(0);

  const [revealedIds, setRevealedIds] = useState<Set<number>>(new Set());
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const [copyErrorId, setCopyErrorId] = useState<number | null>(null);

  const [confirmState, setConfirmState] = useState<ConfirmState | null>(null);
  const [revokingId, setRevokingId] = useState<number | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  // Create form toggle and mutation state
  const [showCreate, setShowCreate] = useState(false);
  const [creating, setCreating] = useState(false);

  const filterInputId = useId();
  const filterHelpId = useId();

  const requestIdRef = useRef(0);
  const prevRawUrlCodeIdRef = useRef<string | null>(rawUrlCodeId);
  const mutatingRef = useRef(false);
  const mountedRef = useRef(true);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTriggerRef = useRef<HTMLElement | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);

  const isMutating = creating || revokingId !== null || deletingId !== null;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (rawUrlCodeId === prevRawUrlCodeIdRef.current) return;
    prevRawUrlCodeIdRef.current = rawUrlCodeId;
    const nextFilter = parseCodeIdParam(rawUrlCodeId);
    setCodeIdFilter(nextFilter);
    setCodeIdInput(nextFilter.kind === "valid" ? String(nextFilter.id) : "");
    setCodeIdInputError(null);
    setConfirmState(null);
    setRevealedIds(new Set());
    setCopiedId(null);
    setCopyErrorId(null);
    setActionError(null);
    setActionNotice(null);
    setPage(1);
  }, [rawUrlCodeId]);

  const activeCodeId =
    codeIdFilter.kind === "valid" ? codeIdFilter.id : undefined;
  const hasInvalidCodeIdFilter = codeIdFilter.kind === "invalid";

  useEffect(() => {
    const seq = ++requestIdRef.current;

    if (hasInvalidCodeIdFilter) {
      setLoading(false);
      setLoadError(null);
      setData(null);
      setRevealedIds(new Set());
      setCopiedId(null);
      setCopyErrorId(null);
      return;
    }

    const controller = new AbortController();
    let redirected = false;

    setLoading(true);
    setLoadError(null);
    setData(null);
    setRevealedIds(new Set());
    setCopiedId(null);
    setCopyErrorId(null);

    adminGetInviteCodes({
      page,
      perPage: PAGE_SIZE,
      activeOnly,
      codeId: activeCodeId,
      signal: controller.signal,
    })
      .then((result) => {
        if (
          requestIdRef.current !== seq ||
          controller.signal.aborted ||
          !mountedRef.current
        ) {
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
          isAbortError(err) ||
          !mountedRef.current
        ) {
          return;
        }
        setData(null);
        const message =
          err instanceof ApiError && err.status === 422
            ? "Invalid filter parameters. Clear the filter and try again."
            : getSafeErrorMessage(err, "Request failed.");
        setLoadError(message);
      })
      .finally(() => {
        if (
          requestIdRef.current === seq &&
          !controller.signal.aborted &&
          !redirected &&
          mountedRef.current
        ) {
          setLoading(false);
        }
      });

    return () => {
      controller.abort();
    };
  }, [page, activeOnly, activeCodeId, hasInvalidCodeIdFilter, reloadNonce]);

  const openConfirm = (state: ConfirmState, trigger?: HTMLElement | null) => {
    if (isMutating) return;
    lastTriggerRef.current =
      trigger ??
      (document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null);
    setConfirmState(state);
  };

  const clearAllFilters = () => {
    if (isMutating) return;
    setCodeIdInput("");
    setCodeIdInputError(null);
    setConfirmState(null);
    setActionError(null);
    setActionNotice(null);
    setRevealedIds(new Set());
    setCopiedId(null);
    setCopyErrorId(null);

    const hadUrlParam = rawUrlCodeId !== null;
    const wasFiltered =
      codeIdFilter.kind !== "none" || activeOnly || page !== 1;

    setCodeIdFilter({ kind: "none" });
    setActiveOnly(false);
    setPage(1);

    if (hadUrlParam) {
      prevRawUrlCodeIdRef.current = null;
      router.replace(pathname);
    }

    if (!wasFiltered && loadError) {
      setReloadNonce((n) => n + 1);
    }
  };

  const handleStatusFilterChange = (nextActiveOnly: boolean) => {
    if (isMutating) return;
    setConfirmState(null);
    setActionError(null);
    setActionNotice(null);

    if (nextActiveOnly === activeOnly && page === 1) {
      if (loadError) {
        setReloadNonce((n) => n + 1);
      }
      return;
    }
    setActiveOnly(nextActiveOnly);
    setPage(1);
  };

  const handleCodeIdSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isMutating) return;

    const trimmed = codeIdInput.trim();
    if (!trimmed) {
      setCodeIdInputError(
        "Enter a positive numeric code ID, or show all codes.",
      );
      return;
    }

    const parsed = parseCodeIdParam(trimmed);
    if (parsed.kind !== "valid") {
      setCodeIdInputError("Enter a positive numeric code ID.");
      return;
    }

    setCodeIdInputError(null);
    setConfirmState(null);
    setActionError(null);
    setActionNotice(null);

    const nextRaw = String(parsed.id);
    if (
      codeIdFilter.kind === "valid" &&
      codeIdFilter.id === parsed.id &&
      page === 1
    ) {
      if (loadError) {
        setReloadNonce((n) => n + 1);
      }
      return;
    }

    setCodeIdFilter(parsed);
    setCodeIdInput(nextRaw);
    setPage(1);
    prevRawUrlCodeIdRef.current = nextRaw;
    router.replace(`${pathname}?code_id=${parsed.id}`);
  };

  const handleCreateInvite = async (
    payload: CreateInvitePayload,
  ): Promise<string | null> => {
    if (mutatingRef.current) return null;

    mutatingRef.current = true;
    setCreating(true);
    setActionError(null);
    setActionNotice(null);

    try {
      if (payload.mode === "single") {
        const created = await adminCreateInviteCode({
          code: payload.code || undefined,
          max_uses: payload.maxUses,
          expires_at: payload.expiresAt || undefined,
          note: payload.note || undefined,
        });
        if (!mountedRef.current) return null;
        setShowCreate(false);
        setActionNotice(
          codeIdFilter.kind !== "none" &&
            (codeIdFilter.kind !== "valid" || codeIdFilter.id !== created.id)
            ? `Created Code ID #${created.id}. Clear the Code ID filter to view it in the list. Raw codes stay hidden until you reveal them.`
            : `Created Code ID #${created.id}. Raw code is hidden by default until you reveal or copy it.`,
        );
      } else {
        const createdList = await adminBulkCreateInviteCodes({
          count: payload.count,
          max_uses: payload.maxUses,
          expires_at: payload.expiresAt || undefined,
          note: payload.note || undefined,
        });
        if (!mountedRef.current) return null;
        const createdIds = createdList.map((item) => item.id);
        const idSummary =
          createdIds.length === 1
            ? `Code ID #${createdIds[0]}`
            : createdIds.length > 1
              ? `Code IDs #${Math.min(...createdIds)}–#${Math.max(...createdIds)}`
              : "";
        setShowCreate(false);
        setActionNotice(
          codeIdFilter.kind !== "none"
            ? `Created ${createdList.length} invite ${createdList.length === 1 ? "code" : "codes"}${idSummary ? ` (${idSummary})` : ""}. Clear the Code ID filter to view them. Raw codes stay hidden until you reveal them.`
            : `Created ${createdList.length} invite ${createdList.length === 1 ? "code" : "codes"}${idSummary ? ` (${idSummary})` : ""}. Raw codes are hidden by default until you reveal or copy them.`,
        );
      }

      if (page !== 1) {
        setPage(1);
      } else {
        setReloadNonce((n) => n + 1);
      }
      return null;
    } catch (err: unknown) {
      if (!mountedRef.current) return null;
      const fallback = "Couldn't create invite code. Please try again.";
      const secretToScrub =
        payload.mode === "single" ? payload.code || undefined : undefined;
      const detail = getSafeErrorMessage(err, fallback, secretToScrub);
      return detail === fallback
        ? fallback
        : `Couldn't create invite code: ${detail}`;
    } finally {
      mutatingRef.current = false;
      if (mountedRef.current) {
        setCreating(false);
      }
    }
  };

  const handleConfirmRevoke = async (code: InviteCodeType) => {
    if (mutatingRef.current) return;

    mutatingRef.current = true;
    setRevokingId(code.id);
    setActionError(null);
    setActionNotice(null);

    try {
      await adminUpdateInviteCode(code.id, { is_active: false });
      if (!mountedRef.current) return;
      lastTriggerRef.current = null;
      setConfirmState(null);
      setActionNotice(
        activeOnly
          ? `Revoked Code ID #${code.id}. It can no longer be used to register and is hidden while filtering by Active only.`
          : `Revoked Code ID #${code.id}. It can no longer be used to register.`,
      );
      setReloadNonce((n) => n + 1);
    } catch (err: unknown) {
      if (!mountedRef.current) return;
      if (err instanceof ApiError && err.status === 404) {
        lastTriggerRef.current = null;
        setReloadNonce((n) => n + 1);
      }
      setConfirmState(null);
      const detail = getSafeErrorMessage(err, "Please try again.", code.code);
      setActionError(`Couldn't revoke Code ID #${code.id}: ${detail}`);
    } finally {
      mutatingRef.current = false;
      if (mountedRef.current) {
        setRevokingId(null);
      }
    }
  };

  const handleConfirmDelete = async (code: InviteCodeType) => {
    if (mutatingRef.current) return;

    mutatingRef.current = true;
    setDeletingId(code.id);
    setActionError(null);
    setActionNotice(null);

    try {
      await adminDeleteInviteCode(code.id);
      if (!mountedRef.current) return;
      lastTriggerRef.current = null;
      setConfirmState(null);
      setActionNotice(
        `Deleted unused Code ID #${code.id}. Any remaining waitlist link to it was cleared.`,
      );
      setReloadNonce((n) => n + 1);
    } catch (err: unknown) {
      if (!mountedRef.current) return;
      if (
        err instanceof ApiError &&
        (err.status === 400 || err.status === 404)
      ) {
        lastTriggerRef.current = null;
        setReloadNonce((n) => n + 1);
      }
      setConfirmState(null);
      const detail = getSafeErrorMessage(err, "Please try again.", code.code);
      setActionError(`Couldn't delete Code ID #${code.id}: ${detail}`);
    } finally {
      mutatingRef.current = false;
      if (mountedRef.current) {
        setDeletingId(null);
      }
    }
  };

  const toggleReveal = (codeId: number) => {
    setRevealedIds((prev) => {
      const next = new Set(prev);
      if (next.has(codeId)) {
        next.delete(codeId);
      } else {
        next.add(codeId);
      }
      return next;
    });
  };

  const copyCode = async (code: InviteCodeType) => {
    if (copyTimerRef.current !== null) {
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    setCopyErrorId(null);
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error("Clipboard unavailable");
      }
      await navigator.clipboard.writeText(code.code);
      if (!mountedRef.current) return;
      setCopiedId(code.id);
      copyTimerRef.current = setTimeout(() => {
        if (mountedRef.current) {
          setCopiedId(null);
        }
      }, 2500);
    } catch {
      if (!mountedRef.current) return;
      setCopiedId(null);
      setCopyErrorId(code.id);
    }
  };

  const codes = data?.codes ?? [];
  const safePerPage = Math.max(1, data?.per_page || PAGE_SIZE);
  const totalPages = data ? Math.max(1, Math.ceil(data.total / safePerPage)) : 1;
  const hasActiveFilter =
    codeIdFilter.kind !== "none" || activeOnly;

  const summarySubtitle = getInviteCodesSubtitle({
    hasInvalidCodeIdFilter,
    loadError,
    data,
    codeIdFilter,
    activeOnly,
  });

  const handlePageChange = (nextPage: number) => {
    if (isMutating || loading) return;
    const bounded = Math.min(totalPages, Math.max(1, nextPage));
    if (bounded === page) return;
    setConfirmState(null);
    setActionError(null);
    setActionNotice(null);
    setPage(bounded);
  };

  return (
    <div
      className="space-y-6 max-w-5xl"
      aria-busy={loading || isMutating}
    >
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
        <div>
          <h1
            ref={headingRef}
            tabIndex={-1}
            className="font-display text-2xl text-text font-light focus:outline-none"
          >
            Invite Codes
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
          onClick={() => setShowCreate((prev) => !prev)}
          disabled={isMutating}
          className={`min-h-11 w-full sm:w-auto px-4 text-sm font-body bg-primary/15 text-primary-light border border-primary/40 rounded-lg hover:bg-primary/25 transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${FOCUS_RING}`}
        >
          {showCreate ? "Cancel" : "Create Code"}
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
      {actionNotice && (
        <div
          role="status"
          className="bg-surface border border-white/15 rounded-xl px-4 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-sm font-body text-text"
        >
          <p className="min-w-0 break-words">{actionNotice}</p>
          <button
            type="button"
            onClick={() => setActionNotice(null)}
            className={`min-h-11 sm:shrink-0 px-3 text-xs border border-white/20 rounded-lg text-text/80 hover:text-text hover:bg-white/10 transition-colors ${SURFACE_FOCUS_RING}`}
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Create Form */}
      {showCreate && (
        <CreateInviteCodeForm
          creating={creating}
          isMutating={isMutating}
          onSubmitCreate={handleCreateInvite}
        />
      )}

      {/* Status & Code ID filter controls */}
      <div className="space-y-3">
        <div
          role="group"
          aria-label="Filter invite codes by status"
          className="flex flex-wrap gap-2"
        >
          <button
            type="button"
            onClick={() => handleStatusFilterChange(false)}
            aria-pressed={!activeOnly}
            disabled={isMutating}
            className={`min-h-11 px-4 text-sm font-body rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${FOCUS_RING} ${
              !activeOnly
                ? "bg-primary/15 text-primary-light border border-primary/40"
                : "text-text/70 border border-white/10 hover:text-text hover:bg-white/5"
            }`}
          >
            All
          </button>
          <button
            type="button"
            onClick={() => handleStatusFilterChange(true)}
            aria-pressed={activeOnly}
            disabled={isMutating}
            className={`min-h-11 px-4 text-sm font-body rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${FOCUS_RING} ${
              activeOnly
                ? "bg-primary/15 text-primary-light border border-primary/40"
                : "text-text/70 border border-white/10 hover:text-text hover:bg-white/5"
            }`}
          >
            Active only
          </button>
        </div>

        <form
          onSubmit={handleCodeIdSubmit}
          noValidate
          aria-label="Filter invite codes by Code ID"
          className="bg-surface border border-white/10 rounded-xl p-4 space-y-2"
        >
          <div className="flex flex-col sm:flex-row sm:items-end gap-3">
            <div className="flex-1 min-w-0 space-y-1">
              <label
                htmlFor={filterInputId}
                className="block text-xs font-body font-medium text-text/80"
              >
                Filter by Code ID
              </label>
              <input
                id={filterInputId}
                type="text"
                inputMode="numeric"
                value={codeIdInput}
                onChange={(event) => {
                  setCodeIdInput(event.target.value);
                  if (codeIdInputError) setCodeIdInputError(null);
                }}
                disabled={isMutating}
                autoComplete="off"
                spellCheck={false}
                placeholder="e.g. 42"
                aria-describedby={filterHelpId}
                className={`min-h-11 w-full bg-bg border border-white/15 rounded-lg px-3 text-sm font-body text-text placeholder:text-text/40 disabled:opacity-50 ${SURFACE_FOCUS_RING}`}
              />
            </div>
            <div className="flex flex-wrap gap-2 sm:shrink-0">
              <button
                type="submit"
                disabled={isMutating}
                className={`min-h-11 flex-1 sm:flex-initial px-4 text-sm font-body border border-primary/40 bg-primary/15 text-primary-light rounded-lg hover:bg-primary/25 transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${SURFACE_FOCUS_RING}`}
              >
                Find ID
              </button>
              {(hasActiveFilter || codeIdInput.length > 0) && (
                <button
                  type="button"
                  onClick={clearAllFilters}
                  disabled={isMutating}
                  className={`min-h-11 flex-1 sm:flex-initial px-4 text-sm font-body border border-white/20 text-text/80 rounded-lg hover:text-text hover:bg-white/10 transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${SURFACE_FOCUS_RING}`}
                >
                  Show all codes
                </button>
              )}
            </div>
          </div>
          <p id={filterHelpId} className="text-xs font-body text-text/70">
            Exact positive numeric Code ID lookup. Raw invite codes stay hidden
            until revealed and are never placed in URLs.
          </p>
          {codeIdInputError && (
            <p role="alert" className="text-xs font-body text-red-200">
              {codeIdInputError}
            </p>
          )}
        </form>
      </div>

      {/* Active Code ID filter banner */}
      {codeIdFilter.kind === "valid" && (
        <div
          role="status"
          className="bg-surface border border-primary/30 rounded-xl px-4 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-sm font-body text-text"
        >
          <p className="min-w-0 break-words">
            Filtered to{" "}
            <strong className="font-mono font-medium text-primary-light">
              Code ID #{codeIdFilter.id}
            </strong>
            {activeOnly ? " (active only)" : ""}.
          </p>
          <button
            type="button"
            onClick={clearAllFilters}
            disabled={isMutating}
            className={`min-h-11 sm:shrink-0 px-3 text-xs border border-white/20 rounded-lg text-text/80 hover:text-text hover:bg-white/10 transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${SURFACE_FOCUS_RING}`}
          >
            Clear filter
          </button>
        </div>
      )}

      {/* Invalid URL code_id error OR Load error OR Codes Table */}
      {hasInvalidCodeIdFilter ? (
        <div
          role="alert"
          className="bg-red-500/10 border border-red-400/30 rounded-xl p-5 text-sm font-body text-red-200 space-y-3"
        >
          <p>
            Invalid code ID filter. Enter a positive numeric code ID or show all
            invite codes.
          </p>
          <button
            type="button"
            onClick={clearAllFilters}
            className={`min-h-11 px-4 text-sm font-body border border-red-400/40 rounded-lg text-red-100 hover:bg-red-500/20 transition-colors ${SURFACE_FOCUS_RING}`}
          >
            Show all codes
          </button>
        </div>
      ) : loadError ? (
        <div
          role="alert"
          className="bg-red-500/10 border border-red-400/30 rounded-xl p-5 text-sm font-body text-red-200 space-y-3"
        >
          <p className="break-words">
            Couldn&apos;t load invite codes: {loadError}
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setReloadNonce((n) => n + 1)}
              className={`min-h-11 px-4 text-sm font-body border border-red-400/40 rounded-lg text-red-100 hover:bg-red-500/20 transition-colors ${SURFACE_FOCUS_RING}`}
            >
              Try again
            </button>
            {hasActiveFilter && (
              <button
                type="button"
                onClick={clearAllFilters}
                className={`min-h-11 px-4 text-sm font-body border border-white/20 rounded-lg text-text/80 hover:text-text hover:bg-white/10 transition-colors ${SURFACE_FOCUS_RING}`}
              >
                Show all codes
              </button>
            )}
          </div>
        </div>
      ) : (
        <InviteCodesTable
          codes={codes}
          loading={loading}
          hasData={data !== null}
          codeIdFilter={codeIdFilter}
          activeOnly={activeOnly}
          hasActiveFilter={hasActiveFilter}
          revealedIds={revealedIds}
          copiedId={copiedId}
          copyErrorId={copyErrorId}
          isMutating={isMutating}
          revokingId={revokingId}
          deletingId={deletingId}
          onIncludeRevoked={() => handleStatusFilterChange(false)}
          onClearAllFilters={clearAllFilters}
          onToggleReveal={toggleReveal}
          onCopyCode={copyCode}
          onRequestRevoke={(code, trigger) =>
            openConfirm({ kind: "revoke", code }, trigger)
          }
          onRequestDelete={(code, trigger) =>
            openConfirm({ kind: "delete", code }, trigger)
          }
        />
      )}

      {/* Pagination */}
      {data && !loadError && !hasInvalidCodeIdFilter && totalPages > 1 && (
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <p className="font-body text-xs text-text/70">
            Page {page} of {totalPages}
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => handlePageChange(page - 1)}
              disabled={page <= 1 || loading || isMutating}
              className={`min-h-11 flex-1 sm:flex-initial px-4 font-body text-xs border border-white/20 rounded-lg text-text/80 hover:text-text hover:bg-white/10 transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${FOCUS_RING}`}
            >
              Previous
            </button>
            <button
              type="button"
              onClick={() => handlePageChange(page + 1)}
              disabled={page >= totalPages || loading || isMutating}
              className={`min-h-11 flex-1 sm:flex-initial px-4 font-body text-xs border border-white/20 rounded-lg text-text/80 hover:text-text hover:bg-white/10 transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${FOCUS_RING}`}
            >
              Next
            </button>
          </div>
        </div>
      )}

      {/* Explicit accessible confirmation dialogs */}
      <InviteCodeConfirmDialogs
        confirmState={confirmState}
        revokingId={revokingId}
        deletingId={deletingId}
        returnFocusRef={lastTriggerRef}
        fallbackFocusRef={headingRef}
        onCancel={() => {
          if (!isMutating) setConfirmState(null);
        }}
        onConfirmRevoke={handleConfirmRevoke}
        onConfirmDelete={handleConfirmDelete}
      />
    </div>
  );
}

export default function AdminInviteCodesPage() {
  return (
    <Suspense
      fallback={
        <div className="flex justify-center py-16">
          <div
            className="w-6 h-6 rounded-full border-2 border-primary/30 border-t-primary animate-spin"
            role="status"
            aria-label="Loading invite codes"
          />
        </div>
      }
    >
      <AdminInviteCodesPageContent />
    </Suspense>
  );
}
