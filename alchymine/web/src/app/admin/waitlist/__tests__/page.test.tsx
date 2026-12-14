import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import AdminWaitlistPage from "../page";
import {
  ApiError,
  adminDeleteWaitlistEntry,
  adminGetWaitlist,
  adminInviteWaitlistEntries,
  adminLookupWaitlistByEmail,
  type PaginatedWaitlist,
  type WaitlistEntry,
  type WaitlistInviteResponse,
  type WaitlistLookupResponse,
} from "@/lib/api";

let mockSearchParams = new URLSearchParams();

jest.mock("next/navigation", () => ({
  useSearchParams: () => mockSearchParams,
}));

jest.mock("@/lib/api", () => ({
  ...jest.requireActual("@/lib/api"),
  adminGetWaitlist: jest.fn(),
  adminLookupWaitlistByEmail: jest.fn(),
  adminInviteWaitlistEntries: jest.fn(),
  adminDeleteWaitlistEntry: jest.fn(),
}));

const mockGetWaitlist = adminGetWaitlist as jest.MockedFunction<
  typeof adminGetWaitlist
>;
const mockLookupWaitlist = adminLookupWaitlistByEmail as jest.MockedFunction<
  typeof adminLookupWaitlistByEmail
>;
const mockInviteEntries = adminInviteWaitlistEntries as jest.MockedFunction<
  typeof adminInviteWaitlistEntries
>;
const mockDeleteEntry = adminDeleteWaitlistEntry as jest.MockedFunction<
  typeof adminDeleteWaitlistEntry
>;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeEntry(overrides: Partial<WaitlistEntry> = {}): WaitlistEntry {
  return {
    id: 1,
    email: "a@example.com",
    interest: "founding",
    status: "pending",
    invite_code_id: null,
    notes: null,
    created_at: "2026-12-10T00:00:00Z",
    ...overrides,
  };
}

function makePage(
  entries: WaitlistEntry[],
  overrides: Partial<PaginatedWaitlist> = {},
): PaginatedWaitlist {
  return {
    entries,
    total: entries.length,
    page: 1,
    per_page: 20,
    ...overrides,
  };
}

beforeEach(() => {
  mockSearchParams = new URLSearchParams();
  mockGetWaitlist.mockReset();
  mockLookupWaitlist.mockReset();
  mockInviteEntries.mockReset();
  mockDeleteEntry.mockReset();
});

it("shows what each person asked for next to their request", async () => {
  mockGetWaitlist.mockResolvedValue(
    makePage([makeEntry({ id: 1, email: "a@example.com", interest: "founding" })]),
  );
  render(<AdminWaitlistPage />);

  const row = (await screen.findByText("a@example.com")).closest("tr")!;
  expect(
    screen.getByRole("columnheader", { name: "Interest" }),
  ).toBeInTheDocument();
  expect(within(row).getByText("Founding")).toBeVisible();
  expect(screen.getByRole("button", { name: "All" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(mockGetWaitlist).toHaveBeenCalledWith({
    page: 1,
    perPage: 20,
    status: undefined,
    signal: expect.any(AbortSignal),
  });
});

it("prevents stale filter races, aborts superseded loads, and discards stale data while switching", async () => {
  const pendingReq = deferred<PaginatedWaitlist>();
  const invitedReq = deferred<PaginatedWaitlist>();

  mockGetWaitlist
    .mockResolvedValueOnce(
      makePage([
        makeEntry({ id: 1, email: "initial@example.com", status: "pending" }),
      ]),
    )
    .mockReturnValueOnce(pendingReq.promise)
    .mockReturnValueOnce(invitedReq.promise);

  render(<AdminWaitlistPage />);
  expect(await screen.findByText("initial@example.com")).toBeVisible();

  // Switch to Pending — previous data must be discarded immediately while loading.
  fireEvent.click(screen.getByRole("button", { name: "Pending" }));
  expect(screen.queryByText("initial@example.com")).not.toBeInTheDocument();
  expect(
    screen.getByRole("status", { name: "Loading waitlist entries" }),
  ).toBeInTheDocument();
  const pendingSignal = mockGetWaitlist.mock.calls[1][0]?.signal;
  expect(pendingSignal?.aborted).toBe(false);

  // Rapidly switch to Invited before Pending finishes.
  fireEvent.click(screen.getByRole("button", { name: "Invited" }));
  expect(pendingSignal?.aborted).toBe(true);
  expect(mockGetWaitlist).toHaveBeenLastCalledWith({
    page: 1,
    perPage: 20,
    status: "invited",
    signal: expect.any(AbortSignal),
  });

  // Resolve Invited first.
  await act(async () => {
    invitedReq.resolve(
      makePage([
        makeEntry({
          id: 2,
          email: "invited@example.com",
          status: "invited",
          interest: "pro",
        }),
      ]),
    );
  });
  expect(await screen.findByText("invited@example.com")).toBeVisible();

  // Now resolve the stale Pending response late — it must be ignored.
  await act(async () => {
    pendingReq.resolve(
      makePage([
        makeEntry({ id: 3, email: "stale-pending@example.com", status: "pending" }),
      ]),
    );
  });
  expect(screen.getByText("invited@example.com")).toBeVisible();
  expect(screen.queryByText("stale-pending@example.com")).not.toBeInTheDocument();
});

it("ignores late rejections from superseded filter requests", async () => {
  const slowReq = deferred<PaginatedWaitlist>();
  const fastReq = deferred<PaginatedWaitlist>();

  mockGetWaitlist
    .mockResolvedValueOnce(
      makePage([makeEntry({ id: 1, email: "all@example.com" })]),
    )
    .mockReturnValueOnce(slowReq.promise)
    .mockReturnValueOnce(fastReq.promise);

  render(<AdminWaitlistPage />);
  await screen.findByText("all@example.com");

  fireEvent.click(screen.getByRole("button", { name: "Pending" }));
  fireEvent.click(screen.getByRole("button", { name: "Registered" }));

  await act(async () => {
    fastReq.resolve(
      makePage([
        makeEntry({ id: 2, email: "reg@example.com", status: "registered" }),
      ]),
    );
  });
  expect(await screen.findByText("reg@example.com")).toBeVisible();

  await act(async () => {
    slowReq.reject(new Error("Stale network failure"));
  });
  expect(screen.getByText("reg@example.com")).toBeVisible();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("surfaces load errors, discards stale entries on failed switch, and retries cleanly", async () => {
  mockGetWaitlist
    .mockResolvedValueOnce(
      makePage([makeEntry({ id: 1, email: "first@example.com" })]),
    )
    .mockRejectedValueOnce(new Error("Service unavailable"))
    .mockResolvedValueOnce(
      makePage([
        makeEntry({
          id: 2,
          email: "recovered@example.com",
          status: "registered",
          interest: "blueprint",
        }),
      ]),
    );

  render(<AdminWaitlistPage />);
  expect(await screen.findByText("first@example.com")).toBeVisible();

  fireEvent.click(screen.getByRole("button", { name: "Registered" }));
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent(
    "Couldn't load waitlist entries: Service unavailable",
  );
  // Stale entries from "All" must not stay visible when Registered fails.
  expect(screen.queryByText("first@example.com")).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("recovered@example.com")).toBeVisible();
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
});

it("requires accessible confirmation before sending invites and supports Cancel and Escape", async () => {
  mockGetWaitlist.mockResolvedValue(
    makePage([
      makeEntry({ id: 10, email: "one@example.com", status: "pending" }),
      makeEntry({ id: 11, email: "two@example.com", status: "invited" }),
    ]),
  );

  render(<AdminWaitlistPage />);
  await screen.findByText("one@example.com");

  // Only pending entries are selectable for invite.
  expect(screen.getByLabelText("Select one@example.com")).toBeInTheDocument();
  expect(screen.queryByLabelText("Select two@example.com")).toBeNull();

  fireEvent.click(screen.getByLabelText("Select one@example.com"));
  const sendButton = screen.getByRole("button", { name: "Send 1 Invite" });
  fireEvent.click(sendButton);

  // Clicking Send opens confirmation without sending immediately.
  expect(mockInviteEntries).not.toHaveBeenCalled();
  const dialog = screen.getByRole("alertdialog");
  expect(dialog).toHaveAttribute("aria-modal", "true");
  expect(within(dialog).getByText("one@example.com")).toBeVisible();
  expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus();

  // Cancel closes without calling API and restores focus.
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(mockInviteEntries).not.toHaveBeenCalled();
  expect(sendButton).toHaveFocus();

  // Reopen, verify Tab focus trap wraps between Cancel and Confirm, and dismiss via Escape.
  fireEvent.click(sendButton);
  const reopened = screen.getByRole("alertdialog");
  const cancelBtn = within(reopened).getByRole("button", { name: "Cancel" });
  const confirmBtn = within(reopened).getByRole("button", {
    name: "Confirm & send 1 invite",
  });
  expect(cancelBtn).toHaveFocus();
  fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
  expect(confirmBtn).toHaveFocus();
  fireEvent.keyDown(document, { key: "Tab" });
  expect(cancelBtn).toHaveFocus();

  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(mockInviteEntries).not.toHaveBeenCalled();

  // Reopen and dismiss by clicking the backdrop overlay.
  fireEvent.click(sendButton);
  const backdrop = screen.getByRole("alertdialog").parentElement!;
  fireEvent.click(backdrop);
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(mockInviteEntries).not.toHaveBeenCalled();
});

it("reports exact invite contract honestly, separates provider acceptance from failed sends, and hides codes by default", async () => {
  const secretAccepted = "CODE-ACCEPTED-XYZ999";
  const secretFailed = "CODE-FAILED-ABC123";
  const inviteResponse: WaitlistInviteResponse = {
    results: [
      {
        entry_id: 1,
        email: "ok@example.com",
        invite_code: secretAccepted,
        email_sent: true,
      },
      {
        entry_id: 2,
        email: "fail@example.com",
        invite_code: secretFailed,
        email_sent: false,
      },
    ],
    total_invited: 2,
    total_emails_sent: 1,
    total_skipped: 1,
  };

  mockGetWaitlist
    .mockResolvedValueOnce(
      makePage([
        makeEntry({ id: 1, email: "ok@example.com", status: "pending" }),
        makeEntry({ id: 2, email: "fail@example.com", status: "pending" }),
      ]),
    )
    .mockResolvedValueOnce(
      makePage([
        makeEntry({ id: 1, email: "ok@example.com", status: "invited" }),
        makeEntry({ id: 2, email: "fail@example.com", status: "invited" }),
      ]),
    );
  mockInviteEntries.mockResolvedValueOnce(inviteResponse);

  const writeText = jest.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });

  const { container } = render(<AdminWaitlistPage />);
  await screen.findByText("ok@example.com");

  fireEvent.click(
    screen.getByLabelText("Select all pending entries on this page"),
  );
  fireEvent.click(screen.getByRole("button", { name: "Send 2 Invites" }));

  const dialog = screen.getByRole("alertdialog");
  fireEvent.click(
    within(dialog).getByRole("button", { name: "Confirm & send 2 invites" }),
  );

  await waitFor(() =>
    expect(mockInviteEntries).toHaveBeenCalledWith({ entry_ids: [1, 2] }),
  );

  // Results region uses alert role because one email failed and one was skipped.
  const resultsRegion = await screen.findByRole("alert", {
    name: "Invite results",
  });
  expect(resultsRegion).toHaveTextContent("2 invite codes created");
  expect(resultsRegion).toHaveTextContent("1 accepted by email provider");
  expect(resultsRegion).toHaveTextContent("1 email not sent");
  expect(resultsRegion).toHaveTextContent("1 skipped (not pending)");
  expect(resultsRegion).toHaveTextContent(/does not confirm inbox delivery/i);
  expect(resultsRegion).toHaveTextContent("Accepted by provider");
  expect(resultsRegion).toHaveTextContent("Email not sent — code created");

  // Invite codes must NOT be exposed in text or HTML by default.
  expect(container.textContent).not.toContain(secretAccepted);
  expect(container.textContent).not.toContain(secretFailed);
  expect(container.innerHTML).not.toContain(secretAccepted);
  expect(container.innerHTML).not.toContain(secretFailed);

  // Copy works without exposing the code in the DOM.
  fireEvent.click(
    screen.getByRole("button", { name: "Copy invite code for fail@example.com" }),
  );
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(secretFailed));
  expect(container.textContent).not.toContain(secretFailed);

  // Explicit opt-in reveal shows only that entry's code and can hide it again.
  const revealBtn = screen.getByRole("button", {
    name: "Reveal invite code for fail@example.com",
  });
  expect(revealBtn).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(revealBtn);
  expect(screen.getByText(secretFailed)).toBeVisible();
  expect(screen.queryByText(secretAccepted)).not.toBeInTheDocument();

  const hideBtn = screen.getByRole("button", {
    name: "Hide invite code for fail@example.com",
  });
  expect(hideBtn).toHaveAttribute("aria-expanded", "true");
  fireEvent.click(hideBtn);
  expect(screen.queryByText(secretFailed)).not.toBeInTheDocument();

  // Dismiss clears results panel.
  fireEvent.click(within(resultsRegion).getByRole("button", { name: "Dismiss" }));
  expect(screen.queryByRole("alert", { name: "Invite results" })).toBeNull();
});

it("surfaces invite errors instead of swallowing them and keeps selection", async () => {
  mockGetWaitlist.mockResolvedValue(
    makePage([makeEntry({ id: 5, email: "retry@example.com", status: "pending" })]),
  );
  mockInviteEntries.mockRejectedValueOnce(new Error("Email service timeout"));

  render(<AdminWaitlistPage />);
  await screen.findByText("retry@example.com");

  const checkbox = screen.getByLabelText("Select retry@example.com");
  fireEvent.click(checkbox);
  fireEvent.click(screen.getByRole("button", { name: "Send 1 Invite" }));
  fireEvent.click(
    screen.getByRole("button", { name: "Confirm & send 1 invite" }),
  );

  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent(
    "Couldn't send invites: Email service timeout",
  );
  expect(checkbox).toBeChecked();
});

it("allows removing entries of any status with accessible confirmation and clear account/code disclosure", async () => {
  const entries = [
    makeEntry({ id: 1, email: "pending@example.com", status: "pending" }),
    makeEntry({
      id: 2,
      email: "invited@example.com",
      status: "invited",
      invite_code_id: 99,
    }),
    makeEntry({
      id: 3,
      email: "registered@example.com",
      status: "registered",
      interest: "pro",
    }),
  ];

  mockGetWaitlist
    .mockResolvedValueOnce(makePage(entries))
    .mockResolvedValueOnce(makePage([entries[0], entries[2]]));
  mockDeleteEntry.mockResolvedValueOnce(undefined);

  render(<AdminWaitlistPage />);
  await screen.findByText("invited@example.com");

  // All three statuses have a Remove control.
  expect(
    screen.getByRole("button", { name: "Remove pending@example.com from waitlist" }),
  ).toBeVisible();
  const removeInvitedBtn = screen.getByRole("button", {
    name: "Remove invited@example.com from waitlist",
  });
  expect(removeInvitedBtn).toBeVisible();
  expect(
    screen.getByRole("button", {
      name: "Remove registered@example.com from waitlist",
    }),
  ).toBeVisible();

  // Open delete confirmation for invited entry.
  fireEvent.click(removeInvitedBtn);
  expect(mockDeleteEntry).not.toHaveBeenCalled();

  const dialog = screen.getByRole("alertdialog");
  expect(dialog).toHaveTextContent("invited@example.com");
  expect(dialog).toHaveTextContent(
    /does not delete any user account and does not revoke any invitation code/i,
  );
  expect(dialog).toHaveTextContent(/Invite Codes/i);

  // Confirm delete.
  fireEvent.click(within(dialog).getByRole("button", { name: "Remove entry" }));

  await waitFor(() => expect(mockDeleteEntry).toHaveBeenCalledWith(2));
  expect(await screen.findByRole("status")).toHaveTextContent(
    /Removed invited@example.com from the waitlist/i,
  );
  expect(screen.queryByText("invited@example.com")).not.toBeInTheDocument();
  // Trigger button was removed from DOM, so focus moves safely to the page heading.
  expect(screen.getByRole("heading", { name: "Waitlist" })).toHaveFocus();
});

it("surfaces removal errors for registered entries without silently swallowing them", async () => {
  mockGetWaitlist.mockResolvedValue(
    makePage([
      makeEntry({
        id: 7,
        email: "reg@example.com",
        status: "registered",
        interest: "beta",
      }),
    ]),
  );
  mockDeleteEntry.mockRejectedValueOnce(new Error("Waitlist entry not found"));

  render(<AdminWaitlistPage />);
  await screen.findByText("reg@example.com");

  fireEvent.click(
    screen.getByRole("button", { name: "Remove reg@example.com from waitlist" }),
  );
  const dialog = screen.getByRole("alertdialog");
  expect(dialog).toHaveTextContent(/Users page/i);
  fireEvent.click(within(dialog).getByRole("button", { name: "Remove entry" }));

  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent(
    "Couldn't remove reg@example.com: Waitlist entry not found",
  );
});

it("caps page scope on pagination, clamps out-of-range page after removal, and caps selection to 20", async () => {
  const page1Entries = Array.from({ length: 20 }, (_, i) =>
    makeEntry({ id: i + 1, email: `u${i + 1}@example.com`, status: "pending" }),
  );
  const page2Entry = makeEntry({
    id: 21,
    email: "last-on-page2@example.com",
    status: "pending",
  });

  mockGetWaitlist
    // Initial load: page 1 of 2 (21 total)
    .mockResolvedValueOnce(makePage(page1Entries, { total: 21, page: 1, per_page: 20 }))
    // Navigate to page 2
    .mockResolvedValueOnce(makePage([page2Entry], { total: 21, page: 2, per_page: 20 }))
    // Reload page 2 after deleting the 21st entry -> server says total is now 20
    .mockResolvedValueOnce(makePage([], { total: 20, page: 2, per_page: 20 }))
    // Auto-clamped back to page 1
    .mockResolvedValueOnce(makePage(page1Entries, { total: 20, page: 1, per_page: 20 }));
  mockDeleteEntry.mockResolvedValueOnce(undefined);

  render(<AdminWaitlistPage />);
  await screen.findByText("u1@example.com");
  expect(screen.getByText("Page 1 of 2")).toBeVisible();

  // Select on page 1, then move to page 2 -> selection clears (page-scoped).
  fireEvent.click(screen.getByLabelText("Select u1@example.com"));
  expect(screen.getByRole("button", { name: "Send 1 Invite" })).toBeEnabled();

  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  expect(await screen.findByText("last-on-page2@example.com")).toBeVisible();
  expect(screen.getByText("Page 2 of 2")).toBeVisible();
  expect(screen.getByRole("button", { name: "Send Invites" })).toBeDisabled();

  // Remove the only entry on page 2 -> page automatically clamps back to page 1.
  fireEvent.click(
    screen.getByRole("button", {
      name: "Remove last-on-page2@example.com from waitlist",
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Remove entry" }));

  expect(await screen.findByText("u1@example.com")).toBeVisible();
  expect(mockGetWaitlist).toHaveBeenLastCalledWith({
    page: 1,
    perPage: 20,
    status: undefined,
    signal: expect.any(AbortSignal),
  });
});

it("reports clean provider-accepted invite with status role, handles clipboard errors, and caps anomalous >20 responses", async () => {
  const oversizeEntries = Array.from({ length: 25 }, (_, i) =>
    makeEntry({ id: i + 1, email: `cap${i + 1}@example.com`, status: "pending" }),
  );
  mockGetWaitlist
    .mockResolvedValueOnce(makePage(oversizeEntries, { total: 25, page: 1, per_page: 25 }))
    .mockResolvedValueOnce(makePage([], { total: 0, page: 1, per_page: 20 }));

  const code = "CLEAN-SECRET-777";
  mockInviteEntries.mockResolvedValueOnce({
    results: [
      {
        entry_id: 1,
        email: "cap1@example.com",
        invite_code: code,
        email_sent: true,
      },
    ],
    total_invited: 1,
    total_emails_sent: 1,
    total_skipped: 0,
  });

  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: jest.fn().mockRejectedValue(new Error("Denied")) },
  });

  const { container } = render(<AdminWaitlistPage />);
  await screen.findByText("cap1@example.com");

  fireEvent.click(
    screen.getByLabelText("Select all pending entries on this page"),
  );
  // Strictly capped at 20 even when backend returned 25 entries.
  expect(
    screen.getByRole("button", { name: "Send 20 Invites" }),
  ).toBeInTheDocument();
  expect(screen.queryByLabelText("Select cap21@example.com")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Send 20 Invites" }));
  fireEvent.click(
    screen.getByRole("button", { name: "Confirm & send 20 invites" }),
  );

  await waitFor(() =>
    expect(mockInviteEntries).toHaveBeenCalledWith({
      entry_ids: Array.from({ length: 20 }, (_, i) => i + 1),
    }),
  );

  // All-accepted response reports missing/remaining count honestly and hides code by default.
  expect(container.textContent).not.toContain(code);
  fireEvent.click(
    screen.getByRole("button", { name: "Copy invite code for cap1@example.com" }),
  );
  expect(
    await screen.findByText(/Couldn't copy automatically/i),
  ).toBeVisible();
});

it("reports skipped-only invite responses cleanly without inventing results", async () => {
  mockGetWaitlist
    .mockResolvedValueOnce(
      makePage([makeEntry({ id: 1, email: "race@example.com", status: "pending" })]),
    )
    .mockResolvedValueOnce(
      makePage([makeEntry({ id: 1, email: "race@example.com", status: "invited" })]),
    );
  mockInviteEntries.mockResolvedValueOnce({
    results: [],
    total_invited: 0,
    total_emails_sent: 0,
    total_skipped: 1,
  });

  render(<AdminWaitlistPage />);
  await screen.findByText("race@example.com");

  fireEvent.click(screen.getByLabelText("Select race@example.com"));
  fireEvent.click(screen.getByRole("button", { name: "Send 1 Invite" }));
  fireEvent.click(
    screen.getByRole("button", { name: "Confirm & send 1 invite" }),
  );

  const alert = await screen.findByRole("alert", { name: "Invite results" });
  expect(alert).toHaveTextContent("0 invite codes created");
  expect(alert).toHaveTextContent("1 skipped (not pending)");
  expect(alert).toHaveTextContent(
    "No new invite codes were created for this selection.",
  );
});

it("uses a polite status region when every requested invite is accepted by the provider and keeps codes hidden", async () => {
  const code = "POLITE-CODE-42";
  mockGetWaitlist
    .mockResolvedValueOnce(
      makePage([makeEntry({ id: 9, email: "clean@example.com", status: "pending" })]),
    )
    .mockResolvedValueOnce(
      makePage([makeEntry({ id: 9, email: "clean@example.com", status: "invited" })]),
    );
  mockInviteEntries.mockResolvedValueOnce({
    results: [
      {
        entry_id: 9,
        email: "clean@example.com",
        invite_code: code,
        email_sent: true,
      },
    ],
    total_invited: 1,
    total_emails_sent: 1,
    total_skipped: 0,
  });

  const { container } = render(<AdminWaitlistPage />);
  await screen.findByText("clean@example.com");

  fireEvent.click(screen.getByLabelText("Select clean@example.com"));
  fireEvent.click(screen.getByRole("button", { name: "Send 1 Invite" }));
  fireEvent.click(
    screen.getByRole("button", { name: "Confirm & send 1 invite" }),
  );

  const statusRegion = await screen.findByRole("status", {
    name: "Invite results",
  });
  expect(statusRegion).toHaveTextContent("1 invite code created");
  expect(statusRegion).toHaveTextContent("1 accepted by email provider");
  expect(statusRegion).toHaveTextContent(/does not confirm inbox delivery/i);
  expect(statusRegion).toHaveTextContent("Accepted by provider");
  expect(container.textContent).not.toContain(code);
});

it("honors /admin/waitlist?status=pending on arrival with oldest-first indicator and falls back on unknown status", async () => {
  mockSearchParams = new URLSearchParams("status=pending");
  mockGetWaitlist.mockResolvedValue(
    makePage([
      makeEntry({
        id: 1,
        email: "oldest@example.com",
        status: "pending",
        created_at: "2026-11-01T00:00:00Z",
      }),
      makeEntry({
        id: 2,
        email: "newer@example.com",
        status: "pending",
        created_at: "2026-12-01T00:00:00Z",
      }),
    ]),
  );

  const { unmount } = render(<AdminWaitlistPage />);
  expect(await screen.findByText("oldest@example.com")).toBeVisible();

  // First and only request on arrival must be filtered to pending (no wasted "all" request).
  expect(mockGetWaitlist).toHaveBeenCalledTimes(1);
  expect(mockGetWaitlist).toHaveBeenCalledWith({
    page: 1,
    perPage: 20,
    status: "pending",
    signal: expect.any(AbortSignal),
  });
  expect(screen.getByRole("button", { name: "Pending" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(screen.getByRole("button", { name: "All" })).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  expect(screen.getByText(/Ordered oldest first\./i)).toBeVisible();

  const rows = within(screen.getByRole("table")).getAllByRole("row");
  expect(rows[1]).toHaveTextContent("oldest@example.com");
  expect(rows[2]).toHaveTextContent("newer@example.com");
  unmount();

  // Unknown status parameter falls back safely to All.
  mockGetWaitlist.mockReset();
  mockSearchParams = new URLSearchParams("status=unexpected");
  mockGetWaitlist.mockResolvedValue(
    makePage([makeEntry({ id: 3, email: "fallback@example.com" })]),
  );
  render(<AdminWaitlistPage />);
  expect(await screen.findByText("fallback@example.com")).toBeVisible();
  expect(screen.getByRole("button", { name: "All" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(mockGetWaitlist).toHaveBeenCalledWith({
    page: 1,
    perPage: 20,
    status: undefined,
    signal: expect.any(AbortSignal),
  });
});

it("syncs active status filter when the URL search parameter changes", async () => {
  mockSearchParams = new URLSearchParams("status=pending");
  mockGetWaitlist
    .mockResolvedValueOnce(
      makePage([makeEntry({ id: 1, email: "p@example.com", status: "pending" })]),
    )
    .mockResolvedValueOnce(
      makePage([makeEntry({ id: 2, email: "all@example.com", status: "invited" })]),
    );

  const { rerender } = render(<AdminWaitlistPage />);
  expect(await screen.findByText("p@example.com")).toBeVisible();

  mockSearchParams = new URLSearchParams();
  rerender(<AdminWaitlistPage />);
  expect(await screen.findByText("all@example.com")).toBeVisible();
  expect(screen.getByRole("button", { name: "All" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(mockGetWaitlist).toHaveBeenLastCalledWith({
    page: 1,
    perPage: 20,
    status: undefined,
    signal: expect.any(AbortSignal),
  });
});

it("finds a specific email privately via POST, identifies linked invite_code_id without raw codes, and removes safely", async () => {
  const pushStateSpy = jest.spyOn(window.history, "pushState");
  const replaceStateSpy = jest.spyOn(window.history, "replaceState");

  const invitedMatch = makeEntry({
    id: 42,
    email: "remove.me@example.com",
    status: "invited",
    interest: "pro",
    invite_code_id: 99,
    notes: "Sensitive removal request note",
  });

  mockGetWaitlist
    .mockResolvedValueOnce(
      makePage([makeEntry({ id: 1, email: "other@example.com", status: "pending" })]),
    )
    .mockResolvedValueOnce(
      makePage([makeEntry({ id: 1, email: "other@example.com", status: "pending" })]),
    );
  mockLookupWaitlist.mockResolvedValueOnce({ entries: [invitedMatch] });
  mockDeleteEntry.mockResolvedValueOnce(undefined);

  render(<AdminWaitlistPage />);
  expect(await screen.findByText("other@example.com")).toBeVisible();

  const input = screen.getByLabelText(
    /Find exact email/i,
  ) as HTMLInputElement;
  expect(input).toHaveAttribute("autocomplete", "off");
  fireEvent.change(input, { target: { value: "  Remove.Me@Example.COM " } });
  fireEvent.click(screen.getByRole("button", { name: "Find entry" }));

  await waitFor(() =>
    expect(mockLookupWaitlist).toHaveBeenCalledWith(
      "Remove.Me@Example.COM",
      expect.any(AbortSignal),
    ),
  );

  // Never places the searched email in URLs or history.
  expect(window.location.search).toBe("");
  expect(pushStateSpy).not.toHaveBeenCalled();
  expect(replaceStateSpy).not.toHaveBeenCalled();

  // Safe lookup mode hides the paginated table, disables Send Invites, and shows Code ID #99.
  expect(await screen.findByText("remove.me@example.com")).toBeVisible();
  expect(screen.queryByText("other@example.com")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Send Invites" })).toBeDisabled();
  expect(screen.getByText("Code ID #99")).toBeVisible();

  // Remove opens accessible confirmation identifying code ID #99 with direct ID-only link.
  fireEvent.click(
    screen.getByRole("button", {
      name: "Remove remove.me@example.com from waitlist",
    }),
  );
  const dialog = screen.getByRole("alertdialog");
  expect(dialog).toHaveTextContent("Linked invite code ID:");
  expect(dialog).toHaveTextContent("#99");
  expect(dialog).toHaveTextContent(/without revoking code #99/i);
  const inviteCodesLink = within(dialog).getByRole("link", {
    name: /open Code ID #99 in Invite Codes/i,
  });
  expect(inviteCodesLink).toHaveAttribute(
    "href",
    "/admin/invite-codes?code_id=99",
  );
  expect(inviteCodesLink.getAttribute("href")).not.toContain("remove.me");
  expect(inviteCodesLink.getAttribute("href")).not.toContain("Sensitive");

  fireEvent.click(within(dialog).getByRole("button", { name: "Remove entry" }));
  await waitFor(() => expect(mockDeleteEntry).toHaveBeenCalledWith(42));

  // Post-removal notice retains code ID #99 with a direct ID-only link to Invite Codes.
  const statusNotice = await screen.findByRole("status");
  expect(statusNotice).toHaveTextContent(
    /Removed remove\.me@example\.com from the waitlist/i,
  );
  expect(statusNotice).toHaveTextContent(
    /linked invite code ID #99 was not revoked automatically/i,
  );
  const postRemovalLink = within(statusNotice).getByRole("link", {
    name: /Open Code ID #99 in Invite Codes/i,
  });
  expect(postRemovalLink).toHaveAttribute(
    "href",
    "/admin/invite-codes?code_id=99",
  );
  expect(postRemovalLink.getAttribute("href")).not.toContain("remove.me");
  expect(postRemovalLink.getAttribute("href")).not.toContain("Sensitive");
  expect(screen.getByText("No matching waitlist entry found.")).toBeVisible();

  // Back to list exits lookup mode cleanly.
  fireEvent.click(screen.getByRole("button", { name: "Back to list" }));
  expect(await screen.findByText("other@example.com")).toBeVisible();

  pushStateSpy.mockRestore();
  replaceStateSpy.mockRestore();
});

it("validates lookup input, handles 422 without echoing, and aborts superseded lookup requests", async () => {
  const slowLookup = deferred<WaitlistLookupResponse>();
  const fastLookup = deferred<WaitlistLookupResponse>();

  mockGetWaitlist.mockResolvedValue(
    makePage([makeEntry({ id: 1, email: "list@example.com" })]),
  );
  mockLookupWaitlist
    .mockRejectedValueOnce(new ApiError(422, "HTTP 422"))
    .mockReturnValueOnce(slowLookup.promise)
    .mockReturnValueOnce(fastLookup.promise);

  render(<AdminWaitlistPage />);
  await screen.findByText("list@example.com");

  const input = screen.getByLabelText(/Find exact email/i);
  const findBtn = screen.getByRole("button", { name: "Find entry" });

  // Empty submit stays client-side.
  fireEvent.click(findBtn);
  expect(mockLookupWaitlist).not.toHaveBeenCalled();
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Enter an email address for exact lookup.",
  );

  // Invalid format stays client-side and never echoes the typed value.
  fireEvent.change(input, { target: { value: "secret-not-an-email" } });
  fireEvent.click(findBtn);
  expect(mockLookupWaitlist).not.toHaveBeenCalled();
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Enter a valid email address for exact lookup.",
  );
  expect(screen.getByRole("alert")).not.toHaveTextContent("secret-not-an-email");

  // Backend 422 maps to non-echoing validation guidance.
  fireEvent.change(input, { target: { value: "a@b..c" } });
  fireEvent.click(findBtn);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Enter a valid email address for exact lookup.",
  );

  // Superseded lookup is aborted and late response is ignored.
  fireEvent.change(input, { target: { value: "first@example.com" } });
  fireEvent.click(findBtn);
  const firstSignal = mockLookupWaitlist.mock.calls[1][1];
  expect(firstSignal?.aborted).toBe(false);

  fireEvent.change(input, { target: { value: "second@example.com" } });
  fireEvent.click(findBtn);
  expect(firstSignal?.aborted).toBe(true);

  await act(async () => {
    fastLookup.resolve({
      entries: [makeEntry({ id: 8, email: "second@example.com", status: "pending" })],
    });
  });
  expect(await screen.findByText("second@example.com")).toBeVisible();

  await act(async () => {
    slowLookup.resolve({
      entries: [makeEntry({ id: 9, email: "stale-first@example.com", status: "pending" })],
    });
  });
  expect(screen.getByText("second@example.com")).toBeVisible();
  expect(screen.queryByText("stale-first@example.com")).not.toBeInTheDocument();
});

it("displays linked Code ID in the paginated table and removal confirmation without rendering raw codes", async () => {
  mockGetWaitlist.mockResolvedValue(
    makePage([
      makeEntry({
        id: 12,
        email: "linked@example.com",
        status: "invited",
        invite_code_id: 505,
      }),
      makeEntry({
        id: 13,
        email: "unlinked@example.com",
        status: "pending",
        invite_code_id: null,
      }),
    ]),
  );

  render(<AdminWaitlistPage />);
  const linkedRow = (await screen.findByText("linked@example.com")).closest("tr")!;
  const unlinkedRow = screen.getByText("unlinked@example.com").closest("tr")!;

  expect(within(linkedRow).getByText("Code ID #505")).toBeVisible();
  expect(within(unlinkedRow).queryByText(/Code ID/i)).toBeNull();
});

it("omits direct code_id link in post-removal notice when entry has no linked invite_code_id", async () => {
  const unlinked = makeEntry({
    id: 25,
    email: "no-code@example.com",
    status: "pending",
    invite_code_id: null,
    notes: "Private note",
  });

  mockGetWaitlist
    .mockResolvedValueOnce(makePage([unlinked]))
    .mockResolvedValueOnce(makePage([]));
  mockDeleteEntry.mockResolvedValueOnce(undefined);

  render(<AdminWaitlistPage />);
  await screen.findByText("no-code@example.com");

  fireEvent.click(
    screen.getByRole("button", {
      name: "Remove no-code@example.com from waitlist",
    }),
  );
  const dialog = screen.getByRole("alertdialog");
  expect(within(dialog).queryByRole("link")).toBeNull();

  fireEvent.click(within(dialog).getByRole("button", { name: "Remove entry" }));
  const statusNotice = await screen.findByRole("status");
  expect(statusNotice).toHaveTextContent(
    /Removed no-code@example\.com from the waitlist/i,
  );
  expect(within(statusNotice).queryByRole("link")).toBeNull();
});

it("keeps focus and background interaction safe while removal is in flight and restores focus on failure", async () => {
  const pendingDelete = deferred<void>();
  const entry = makeEntry({
    id: 31,
    email: "busy.delete@example.com",
    status: "invited",
    invite_code_id: 77,
  });

  mockGetWaitlist.mockResolvedValue(makePage([entry]));
  mockDeleteEntry.mockReturnValueOnce(pendingDelete.promise);

  const { container } = render(<AdminWaitlistPage />);
  await screen.findByText("busy.delete@example.com");

  const removeBtn = screen.getByRole("button", {
    name: "Remove busy.delete@example.com from waitlist",
  });
  fireEvent.click(removeBtn);

  const dialog = screen.getByRole("alertdialog");
  const confirmBtn = within(dialog).getByRole("button", {
    name: "Remove entry",
  });
  fireEvent.click(confirmBtn);

  // While deleting: dialog is busy, buttons disabled, background inert, focus stays on dialog.
  expect(dialog).toHaveAttribute("aria-busy", "true");
  expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeDisabled();
  expect(
    within(dialog).getByRole("button", { name: "Removing..." }),
  ).toBeDisabled();
  expect(container).toHaveAttribute("inert");
  expect(container).toHaveAttribute("aria-hidden", "true");
  expect(dialog).toHaveFocus();

  // Escape, backdrop click, Tab, and body link clicks cannot dismiss or escape while busy.
  fireEvent.keyDown(document, { key: "Escape" });
  fireEvent.click(dialog.parentElement!);
  expect(screen.getByRole("alertdialog")).toBeInTheDocument();

  fireEvent.keyDown(document, { key: "Tab" });
  expect(dialog).toHaveFocus();
  fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
  expect(dialog).toHaveFocus();

  const linkedCodeAnchor = within(dialog).getByRole("link", {
    name: /open Code ID #77 in Invite Codes/i,
  });
  const clickEvent = new MouseEvent("click", { bubbles: true, cancelable: true });
  linkedCodeAnchor.dispatchEvent(clickEvent);
  expect(clickEvent.defaultPrevented).toBe(true);

  // Rejecting the request closes the dialog, restores background interactivity, and focuses the trigger.
  await act(async () => {
    pendingDelete.reject(new Error("Temporary database error"));
  });

  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(container).not.toHaveAttribute("inert");
  expect(container).not.toHaveAttribute("aria-hidden");
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Couldn't remove busy.delete@example.com: Temporary database error",
  );
  expect(removeBtn).toHaveFocus();
});
