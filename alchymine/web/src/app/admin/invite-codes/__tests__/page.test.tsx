import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import AdminInviteCodesPage from "../page";
import {
  ApiError,
  adminBulkCreateInviteCodes,
  adminCreateInviteCode,
  adminDeleteInviteCode,
  adminGetInviteCodes,
  adminUpdateInviteCode,
  type InviteCode,
  type PaginatedInviteCodes,
} from "@/lib/api";

let mockSearchParams = new URLSearchParams();
const mockReplace = jest.fn();

jest.mock("next/navigation", () => ({
  useSearchParams: () => mockSearchParams,
  usePathname: () => "/admin/invite-codes",
  useRouter: () => ({ replace: mockReplace }),
}));

jest.mock("@/lib/api", () => ({
  ...jest.requireActual("@/lib/api"),
  adminGetInviteCodes: jest.fn(),
  adminCreateInviteCode: jest.fn(),
  adminBulkCreateInviteCodes: jest.fn(),
  adminUpdateInviteCode: jest.fn(),
  adminDeleteInviteCode: jest.fn(),
}));

const mockGetCodes = adminGetInviteCodes as jest.MockedFunction<
  typeof adminGetInviteCodes
>;
const mockCreateCode = adminCreateInviteCode as jest.MockedFunction<
  typeof adminCreateInviteCode
>;
const mockBulkCreate = adminBulkCreateInviteCodes as jest.MockedFunction<
  typeof adminBulkCreateInviteCodes
>;
const mockUpdateCode = adminUpdateInviteCode as jest.MockedFunction<
  typeof adminUpdateInviteCode
>;
const mockDeleteCode = adminDeleteInviteCode as jest.MockedFunction<
  typeof adminDeleteInviteCode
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

function makeCode(overrides: Partial<InviteCode> = {}): InviteCode {
  return {
    id: 1,
    code: "SECRET-INVITE-TOKEN-001",
    created_by: "admin-1",
    max_uses: 1,
    uses_count: 0,
    expires_at: null,
    is_active: true,
    note: "Waitlist invitation",
    created_at: "2026-12-10T00:00:00Z",
    updated_at: "2026-12-10T00:00:00Z",
    ...overrides,
  };
}

function makePage(
  codes: InviteCode[],
  overrides: Partial<PaginatedInviteCodes> = {},
): PaginatedInviteCodes {
  return {
    codes,
    total: codes.length,
    page: 1,
    per_page: 20,
    ...overrides,
  };
}

beforeEach(() => {
  mockSearchParams = new URLSearchParams();
  mockReplace.mockReset();
  mockGetCodes.mockReset();
  mockCreateCode.mockReset();
  mockBulkCreate.mockReset();
  mockUpdateCode.mockReset();
  mockDeleteCode.mockReset();
});

it("always displays Code ID #<id>, hides raw codes until explicit reveal, and handles clipboard fallback safely", async () => {
  const secretA = "SECRET-ALPHA-111";
  const secretB = "SECRET-BETA-222";

  mockGetCodes.mockResolvedValue(
    makePage([
      makeCode({ id: 42, code: secretA, note: "First invite" }),
      makeCode({ id: 43, code: secretB, note: "Second invite" }),
    ]),
  );

  const writeText = jest
    .fn()
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error("Clipboard permission denied"));
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });

  const { container } = render(<AdminInviteCodesPage />);

  expect(await screen.findByText("Code ID #42")).toBeVisible();
  expect(screen.getByText("Code ID #43")).toBeVisible();

  // Raw codes must NEVER appear in text or HTML before explicit reveal.
  expect(container.textContent).not.toContain(secretA);
  expect(container.textContent).not.toContain(secretB);
  expect(container.innerHTML).not.toContain(secretA);
  expect(container.innerHTML).not.toContain(secretB);

  // Copy works while hidden without exposing the code in the DOM.
  fireEvent.click(
    screen.getByRole("button", { name: "Copy invite code for Code ID #42" }),
  );
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(secretA));
  expect(container.textContent).not.toContain(secretA);

  // Clipboard failure produces a visible fallback alert without unhandled rejections or raw code leak.
  fireEvent.click(
    screen.getByRole("button", { name: "Copy invite code for Code ID #43" }),
  );
  const copyAlert = await screen.findByRole("alert");
  expect(copyAlert).toHaveTextContent(
    /Couldn't copy automatically\. Reveal Code ID #43 to copy it manually\./i,
  );
  expect(copyAlert.textContent).not.toContain(secretB);

  // Explicit reveal exposes ONLY the chosen row and hides cleanly again.
  const reveal43 = screen.getByRole("button", {
    name: "Reveal invite code for Code ID #43",
  });
  expect(reveal43).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(reveal43);
  expect(screen.getByText(secretB)).toBeVisible();
  expect(screen.queryByText(secretA)).not.toBeInTheDocument();

  const hide43 = screen.getByRole("button", {
    name: "Hide invite code for Code ID #43",
  });
  expect(hide43).toHaveAttribute("aria-expanded", "true");
  fireEvent.click(hide43);
  expect(screen.queryByText(secretB)).not.toBeInTheDocument();
});

it("honors ?code_id= on arrival, supports combining active_only, and clears filter to show all", async () => {
  mockSearchParams = new URLSearchParams("code_id=99");
  mockGetCodes
    .mockResolvedValueOnce(
      makePage([
        makeCode({
          id: 99,
          code: "SECRET-99-REVOKED",
          is_active: false,
          note: "Waitlist invitation",
        }),
      ]),
    )
    .mockResolvedValueOnce(makePage([], { total: 0 }))
    .mockResolvedValueOnce(
      makePage([
        makeCode({ id: 100, code: "SECRET-100", is_active: true }),
        makeCode({ id: 99, code: "SECRET-99-REVOKED", is_active: false }),
      ]),
    );

  render(<AdminInviteCodesPage />);
  expect(await screen.findByText("Code ID #99")).toBeVisible();

  // First and only initial request must include codeId: 99.
  expect(mockGetCodes).toHaveBeenCalledTimes(1);
  expect(mockGetCodes).toHaveBeenCalledWith({
    page: 1,
    perPage: 20,
    activeOnly: false,
    codeId: 99,
    signal: expect.any(AbortSignal),
  });
  expect(screen.getByRole("status")).toHaveTextContent(
    /Filtered to Code ID #99/i,
  );

  // Combining Active only + code_id=99 passes both flags and shows helpful empty state.
  fireEvent.click(screen.getByRole("button", { name: "Active only" }));
  await waitFor(() =>
    expect(mockGetCodes).toHaveBeenLastCalledWith({
      page: 1,
      perPage: 20,
      activeOnly: true,
      codeId: 99,
      signal: expect.any(AbortSignal),
    }),
  );
  expect(
    await screen.findByText(/Code ID #99 is not currently active/i),
  ).toBeVisible();

  // Clear filter resets code_id and activeOnly, updates URL, and shows all codes.
  fireEvent.click(screen.getByRole("button", { name: "Clear filter" }));
  expect(mockReplace).toHaveBeenCalledWith("/admin/invite-codes");
  expect(await screen.findByText("Code ID #100")).toBeVisible();
  expect(mockGetCodes).toHaveBeenLastCalledWith({
    page: 1,
    perPage: 20,
    activeOnly: false,
    codeId: undefined,
    signal: expect.any(AbortSignal),
  });
});

it("refuses invalid ?code_id= without echoing raw secrets and lets the admin recover to all codes", async () => {
  const leakedRawCode = "RAW-SECRET-IN-URL-999";
  mockSearchParams = new URLSearchParams(`code_id=${leakedRawCode}`);
  mockGetCodes.mockResolvedValueOnce(
    makePage([makeCode({ id: 12, code: "SAFE-CODE-12" })]),
  );

  render(<AdminInviteCodesPage />);

  // Never calls API with invalid param and never echoes the raw secret.
  expect(mockGetCodes).not.toHaveBeenCalled();
  const alert = screen.getByRole("alert");
  expect(alert).toHaveTextContent(/Invalid code ID filter/i);
  expect(alert.textContent).not.toContain(leakedRawCode);

  // Clicking Show all codes clears the URL param and loads all codes.
  fireEvent.click(
    within(alert).getByRole("button", { name: "Show all codes" }),
  );
  expect(mockReplace).toHaveBeenCalledWith("/admin/invite-codes");
  expect(await screen.findByText("Code ID #12")).toBeVisible();
});

it("validates manual Code ID lookup input without echoing invalid input or putting secrets in URL", async () => {
  mockGetCodes
    .mockResolvedValueOnce(
      makePage([makeCode({ id: 1, code: "FIRST-SECRET" })]),
    )
    .mockResolvedValueOnce(
      makePage([makeCode({ id: 77, code: "SEVENTY-SEVEN-SECRET" })]),
    );

  render(<AdminInviteCodesPage />);
  await screen.findByText("Code ID #1");

  const input = screen.getByLabelText(/Filter by Code ID/i);
  const findBtn = screen.getByRole("button", { name: "Find ID" });

  // Raw code pasted into the Code ID field is rejected client-side without echoing or touching URL.
  fireEvent.change(input, { target: { value: "PASTED-RAW-SECRET-CODE" } });
  fireEvent.click(findBtn);
  const validationAlert = screen.getByRole("alert");
  expect(validationAlert).toHaveTextContent(
    "Enter a positive numeric code ID.",
  );
  expect(validationAlert.textContent).not.toContain("PASTED-RAW-SECRET-CODE");
  expect(mockReplace).not.toHaveBeenCalled();

  // Valid positive numeric ID updates URL safely and fetches exact match.
  fireEvent.change(input, { target: { value: "77" } });
  fireEvent.click(findBtn);
  expect(mockReplace).toHaveBeenCalledWith("/admin/invite-codes?code_id=77");
  expect(await screen.findByText("Code ID #77")).toBeVisible();
  expect(mockGetCodes).toHaveBeenLastCalledWith({
    page: 1,
    perPage: 20,
    activeOnly: false,
    codeId: 77,
    signal: expect.any(AbortSignal),
  });
});

it("requires explicit accessible confirmation mentioning affected ID and effect before revoking", async () => {
  const secret = "REVOKE-SECRET-88";
  const target = makeCode({
    id: 88,
    code: secret,
    is_active: true,
    uses_count: 0,
    max_uses: 1,
  });

  mockGetCodes
    .mockResolvedValueOnce(makePage([target]))
    .mockResolvedValueOnce(makePage([{ ...target, is_active: false }]));
  mockUpdateCode.mockResolvedValueOnce({ ...target, is_active: false });

  render(<AdminInviteCodesPage />);
  await screen.findByText("Code ID #88");

  const revokeBtn = screen.getByRole("button", { name: "Revoke Code ID #88" });
  fireEvent.click(revokeBtn);

  // Must not call API before confirmation.
  expect(mockUpdateCode).not.toHaveBeenCalled();

  const dialog = screen.getByRole("alertdialog");
  expect(dialog).toHaveAttribute("aria-modal", "true");
  expect(dialog).toHaveTextContent("Revoke Code ID #88?");
  expect(dialog).toHaveTextContent(/marks it inactive immediately/i);
  expect(dialog).toHaveTextContent(
    /Existing accounts that already redeemed it are not deleted/i,
  );
  // Raw invite code must never appear inside confirmation dialog.
  expect(dialog.textContent).not.toContain(secret);

  // Focus starts on Cancel, wraps on Shift+Tab / Tab, and Escape dismisses safely.
  const cancelBtn = within(dialog).getByRole("button", { name: "Cancel" });
  const confirmBtn = within(dialog).getByRole("button", {
    name: "Revoke Code ID #88",
  });
  expect(cancelBtn).toHaveFocus();
  fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
  expect(confirmBtn).toHaveFocus();
  fireEvent.keyDown(document, { key: "Tab" });
  expect(cancelBtn).toHaveFocus();
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(mockUpdateCode).not.toHaveBeenCalled();
  expect(revokeBtn).toHaveFocus();

  // Reopen and confirm revocation.
  fireEvent.click(revokeBtn);
  const reopened = screen.getByRole("alertdialog");
  fireEvent.click(
    within(reopened).getByRole("button", { name: "Revoke Code ID #88" }),
  );

  await waitFor(() =>
    expect(mockUpdateCode).toHaveBeenCalledWith(88, { is_active: false }),
  );
  expect(await screen.findByRole("status")).toHaveTextContent(
    /Revoked Code ID #88/i,
  );
  expect(await screen.findByText("Revoked")).toBeVisible();
  expect(screen.getByRole("heading", { name: "Invite Codes" })).toHaveFocus();
});

it("requires explicit confirmation before deleting unused codes and refreshes on concurrent-use 400 error", async () => {
  const secret = "DELETE-SECRET-55";
  const unused = makeCode({
    id: 55,
    code: secret,
    is_active: true,
    uses_count: 0,
    max_uses: 1,
  });
  const used = makeCode({
    id: 56,
    code: "USED-SECRET-56",
    is_active: true,
    uses_count: 1,
    max_uses: 1,
  });

  mockGetCodes
    .mockResolvedValueOnce(makePage([unused, used]))
    // Reload after concurrent-use 400 error shows updated uses_count=1
    .mockResolvedValueOnce(makePage([{ ...unused, uses_count: 1 }, used]));
  mockDeleteCode.mockRejectedValueOnce(
    new ApiError(400, "Cannot delete an invite code that has been used."),
  );

  render(<AdminInviteCodesPage />);
  await screen.findByText("Code ID #55");

  // Delete button only appears on unused codes.
  expect(
    screen.getByRole("button", { name: "Delete Code ID #55" }),
  ).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "Delete Code ID #56" }),
  ).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Delete Code ID #55" }));
  expect(mockDeleteCode).not.toHaveBeenCalled();

  const dialog = screen.getByRole("alertdialog");
  expect(dialog).toHaveTextContent("Delete Code ID #55?");
  expect(dialog).toHaveTextContent(/permanently delete/i);
  expect(dialog).toHaveTextContent(/cannot be undone/i);
  expect(dialog.textContent).not.toContain(secret);

  fireEvent.click(
    within(dialog).getByRole("button", { name: "Delete Code ID #55" }),
  );

  await waitFor(() => expect(mockDeleteCode).toHaveBeenCalledWith(55));
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent(
    "Couldn't delete Code ID #55: Cannot delete an invite code that has been used.",
  );
  // Reload occurred so the Delete button is now gone for #55.
  await waitFor(() =>
    expect(
      screen.queryByRole("button", { name: "Delete Code ID #55" }),
    ).toBeNull(),
  );
});

it("deletes unused code after confirmation and clamps out-of-range page", async () => {
  const page1Codes = Array.from({ length: 20 }, (_, i) =>
    makeCode({ id: i + 1, code: `SECRET-${i + 1}` }),
  );
  const page2Code = makeCode({ id: 21, code: "SECRET-21", uses_count: 0 });

  mockGetCodes
    .mockResolvedValueOnce(
      makePage(page1Codes, { total: 21, page: 1, per_page: 20 }),
    )
    .mockResolvedValueOnce(
      makePage([page2Code], { total: 21, page: 2, per_page: 20 }),
    )
    .mockResolvedValueOnce(makePage([], { total: 20, page: 2, per_page: 20 }))
    .mockResolvedValueOnce(
      makePage(page1Codes, { total: 20, page: 1, per_page: 20 }),
    );
  mockDeleteCode.mockResolvedValueOnce(undefined);

  render(<AdminInviteCodesPage />);
  await screen.findByText("Code ID #1");

  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  await screen.findByText("Code ID #21");

  fireEvent.click(screen.getByRole("button", { name: "Delete Code ID #21" }));
  const dialog = screen.getByRole("alertdialog");
  fireEvent.click(
    within(dialog).getByRole("button", { name: "Delete Code ID #21" }),
  );

  await waitFor(() => expect(mockDeleteCode).toHaveBeenCalledWith(21));
  expect(await screen.findByText("Code ID #1")).toBeVisible();
  expect(screen.getByRole("status")).toHaveTextContent(
    /Deleted unused Code ID #21/i,
  );
});

it("prevents stale filter races, aborts superseded loads, and surfaces load errors with retry", async () => {
  const slowActiveReq = deferred<PaginatedInviteCodes>();
  const fastAllReq = deferred<PaginatedInviteCodes>();

  mockGetCodes
    .mockResolvedValueOnce(makePage([makeCode({ id: 1, code: "INIT-CODE" })]))
    .mockReturnValueOnce(slowActiveReq.promise)
    .mockReturnValueOnce(fastAllReq.promise)
    .mockRejectedValueOnce(new Error("Backend unavailable"))
    .mockResolvedValueOnce(
      makePage([makeCode({ id: 5, code: "RECOVERED-CODE" })]),
    );

  render(<AdminInviteCodesPage />);
  expect(await screen.findByText("Code ID #1")).toBeVisible();

  // Switch to Active only -> discards previous data immediately.
  fireEvent.click(screen.getByRole("button", { name: "Active only" }));
  expect(screen.queryByText("Code ID #1")).not.toBeInTheDocument();
  const activeSignal = mockGetCodes.mock.calls[1][0]?.signal;
  expect(activeSignal?.aborted).toBe(false);

  // Switch back to All before Active only finishes -> aborts superseded request.
  fireEvent.click(screen.getByRole("button", { name: "All" }));
  expect(activeSignal?.aborted).toBe(true);

  await act(async () => {
    fastAllReq.resolve(makePage([makeCode({ id: 2, code: "FAST-ALL" })]));
  });
  expect(await screen.findByText("Code ID #2")).toBeVisible();

  // Late resolution from superseded request must be ignored.
  await act(async () => {
    slowActiveReq.resolve(
      makePage([makeCode({ id: 3, code: "STALE-ACTIVE" })]),
    );
  });
  expect(screen.getByText("Code ID #2")).toBeVisible();
  expect(screen.queryByText("Code ID #3")).not.toBeInTheDocument();

  // Load error is surfaced visibly and Try again recovers cleanly.
  fireEvent.click(screen.getByRole("button", { name: "Active only" }));
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent(
    "Couldn't load invite codes: Backend unavailable",
  );
  expect(screen.queryByText("Code ID #2")).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("Code ID #5")).toBeVisible();
});

it("preserves single and bulk creation and surfaces creation errors without leaking custom code values", async () => {
  const customSecret = "CUSTOM-SECRET-999";
  mockGetCodes
    .mockResolvedValueOnce(makePage([]))
    .mockResolvedValueOnce(
      makePage([makeCode({ id: 101, code: customSecret, max_uses: 3 })]),
    )
    .mockResolvedValueOnce(
      makePage([
        makeCode({ id: 103, code: "BULK-2" }),
        makeCode({ id: 102, code: "BULK-1" }),
        makeCode({ id: 101, code: customSecret, max_uses: 3 }),
      ]),
    );

  mockCreateCode
    .mockRejectedValueOnce(new Error(`Duplicate ${customSecret}`))
    .mockResolvedValueOnce(
      makeCode({ id: 101, code: customSecret, max_uses: 3 }),
    );
  mockBulkCreate.mockResolvedValueOnce([
    makeCode({ id: 102, code: "BULK-1" }),
    makeCode({ id: 103, code: "BULK-2" }),
  ]);

  const { container } = render(<AdminInviteCodesPage />);
  await screen.findByText("No invite codes yet.");

  fireEvent.click(screen.getByRole("button", { name: "Create Code" }));
  const form = screen.getByRole("form", { name: "Create invite codes" });

  fireEvent.change(
    within(form).getByLabelText(/Code \(leave empty to auto-generate\)/i),
    { target: { value: customSecret } },
  );
  fireEvent.change(within(form).getByLabelText(/Max uses per code/i), {
    target: { value: "3" },
  });
  fireEvent.click(within(form).getByRole("button", { name: "Create Code" }));

  // Error mentioning custom secret is scrubbed to generic fallback.
  const errAlert = await screen.findByRole("alert");
  expect(errAlert).toHaveTextContent(/Couldn't create invite code/i);
  expect(errAlert.textContent).not.toContain(customSecret);

  // Retry succeeds; status notice shows Code ID #101 and never raw code.
  fireEvent.click(within(form).getByRole("button", { name: "Create Code" }));
  await waitFor(() =>
    expect(mockCreateCode).toHaveBeenLastCalledWith({
      code: customSecret,
      max_uses: 3,
      expires_at: undefined,
      note: undefined,
    }),
  );
  expect(await screen.findByText("Code ID #101")).toBeVisible();
  expect(screen.getByRole("status")).toHaveTextContent(/Created Code ID #101/i);
  expect(container.textContent).not.toContain(customSecret);

  // Bulk creation mode still works.
  fireEvent.click(screen.getByRole("button", { name: "Create Code" }));
  const bulkForm = screen.getByRole("form", { name: "Create invite codes" });
  fireEvent.click(within(bulkForm).getByRole("button", { name: "Bulk" }));
  fireEvent.change(within(bulkForm).getByLabelText(/Number of codes/i), {
    target: { value: "2" },
  });
  fireEvent.change(within(bulkForm).getByLabelText(/Note \(optional\)/i), {
    target: { value: "Beta batch" },
  });
  fireEvent.click(
    within(bulkForm).getByRole("button", { name: "Create 2 Codes" }),
  );

  await waitFor(() =>
    expect(mockBulkCreate).toHaveBeenCalledWith({
      count: 2,
      max_uses: 1,
      expires_at: undefined,
      note: "Beta batch",
    }),
  );
  expect(await screen.findByText("Code ID #102")).toBeVisible();
  expect(screen.getByText("Code ID #103")).toBeVisible();
  expect(screen.getByRole("status")).toHaveTextContent(
    /Created 2 invite codes \(Code IDs #102–#103\)/i,
  );
});

it("keeps focus and background interaction safe while revoking is busy and restores focus safely on error", async () => {
  const secret = "BUSY-REVOKE-SECRET-91";
  const pendingRevoke = deferred<InviteCode>();
  const target = makeCode({
    id: 91,
    code: secret,
    is_active: true,
    note: "VeryLongUnbrokenNoteTokenWithoutSpacesForNarrowViewportWrappingCheck1234567890",
  });

  mockGetCodes.mockResolvedValue(makePage([target]));
  mockUpdateCode.mockReturnValueOnce(pendingRevoke.promise);

  const { container } = render(<AdminInviteCodesPage />);
  await screen.findByText("Code ID #91");

  const revokeBtn = screen.getByRole("button", { name: "Revoke Code ID #91" });
  fireEvent.click(revokeBtn);

  const dialog = screen.getByRole("alertdialog");
  expect(dialog.textContent).not.toContain(secret);
  fireEvent.click(
    within(dialog).getByRole("button", { name: "Revoke Code ID #91" }),
  );

  // While revoking: dialog stays open & busy, background is inert, focus stays trapped on dialog.
  expect(dialog).toHaveAttribute("aria-busy", "true");
  expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeDisabled();
  expect(
    within(dialog).getByRole("button", { name: "Revoking..." }),
  ).toBeDisabled();
  expect(container).toHaveAttribute("inert");
  expect(container).toHaveAttribute("aria-hidden", "true");
  expect(dialog).toHaveFocus();

  fireEvent.keyDown(document, { key: "Escape" });
  fireEvent.click(dialog.parentElement!);
  expect(screen.getByRole("alertdialog")).toBeInTheDocument();

  fireEvent.keyDown(document, { key: "Tab" });
  expect(dialog).toHaveFocus();
  fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
  expect(dialog).toHaveFocus();

  // Failure closes dialog, scrubs secret from error, un-inerts background, and restores focus to Revoke button.
  await act(async () => {
    pendingRevoke.reject(new Error(`Failed for ${secret}`));
  });

  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(container).not.toHaveAttribute("inert");
  expect(container).not.toHaveAttribute("aria-hidden");
  const alert = screen.getByRole("alert");
  expect(alert).toHaveTextContent(
    "Couldn't revoke Code ID #91: Please try again.",
  );
  expect(alert.textContent).not.toContain(secret);
  expect(revokeBtn).toHaveFocus();
});
