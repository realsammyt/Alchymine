import { useRef, useState } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import ConfirmDialog, {
  type ConfirmDialogTone,
} from "../ConfirmDialog";

function DialogHarness({
  initialTone = "primary",
  initialBusy = false,
  clearReturnRefOnClose = false,
  includeLink = false,
  onConfirm = jest.fn(),
  onCancel,
}: {
  initialTone?: ConfirmDialogTone;
  initialBusy?: boolean;
  clearReturnRefOnClose?: boolean;
  includeLink?: boolean;
  onConfirm?: () => void;
  onCancel?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(initialBusy);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const headingRef = useRef<HTMLHeadingElement | null>(null);

  const handleClose = () => {
    if (clearReturnRefOnClose) {
      triggerRef.current = null;
    }
    setOpen(false);
    onCancel?.();
  };

  return (
    <div>
      <h1 ref={headingRef} tabIndex={-1}>
        Admin Section
      </h1>
      <button
        type="button"
        onClick={(event) => {
          triggerRef.current = event.currentTarget;
          setOpen(true);
        }}
      >
        Open dialog
      </button>
      <button type="button">Background action</button>
      <button type="button" onClick={() => setBusy((prev) => !prev)}>
        Toggle busy
      </button>

      {open && (
        <ConfirmDialog
          title="Confirm sensitive action?"
          confirmLabel={busy ? "Working..." : "Confirm action"}
          confirmTone={initialTone}
          busy={busy}
          returnFocusRef={triggerRef}
          fallbackFocusRef={headingRef}
          onCancel={handleClose}
          onConfirm={() => {
            onConfirm();
            setBusy(true);
          }}
        >
          <p>Review details before proceeding.</p>
          {includeLink && (
            <p>
              <a href="/admin/invite-codes?code_id=42">Inspect linked code</a>
            </p>
          )}
        </ConfirmDialog>
      )}
    </div>
  );
}

afterEach(() => {
  document.body.style.overflow = "";
});

it.each<[ConfirmDialogTone, string]>([
  ["primary", "bg-primary"],
  ["warning", "bg-amber-500/20"],
  ["danger", "bg-red-500/20"],
])("renders accessible alertdialog for %s tone variant", (tone, expectedClass) => {
  render(
    <ConfirmDialog
      title="Tone check"
      confirmLabel="Proceed"
      confirmTone={tone}
      busy={false}
      onCancel={jest.fn()}
      onConfirm={jest.fn()}
    >
      <p>Body copy</p>
    </ConfirmDialog>,
  );

  const dialog = screen.getByRole("alertdialog", { name: "Tone check" });
  expect(dialog).toHaveAttribute("aria-modal", "true");
  expect(dialog).toHaveAccessibleDescription("Body copy");
  expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus();

  const confirmBtn = within(dialog).getByRole("button", { name: "Proceed" });
  expect(confirmBtn.className).toContain(expectedClass);
});

it("traps keyboard focus, isolates background while open, and restores trigger focus on cancel", () => {
  const { container } = render(<DialogHarness includeLink />);
  const openBtn = screen.getByRole("button", { name: "Open dialog" });
  openBtn.focus();
  fireEvent.click(openBtn);

  const dialog = screen.getByRole("alertdialog");
  const backdrop = dialog.parentElement!;
  const link = within(dialog).getByRole("link", { name: "Inspect linked code" });
  const cancelBtn = within(dialog).getByRole("button", { name: "Cancel" });
  const confirmBtn = within(dialog).getByRole("button", {
    name: "Confirm action",
  });

  // Background app container is isolated and body scroll is locked.
  expect(container).toHaveAttribute("inert");
  expect(container).toHaveAttribute("aria-hidden", "true");
  expect(document.body.style.overflow).toBe("hidden");

  // Focus starts on Cancel; Tab/Shift+Tab cycle cleanly across focusable elements.
  expect(cancelBtn).toHaveFocus();
  confirmBtn.focus();
  fireEvent.keyDown(document, { key: "Tab" });
  expect(link).toHaveFocus();
  fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
  expect(confirmBtn).toHaveFocus();

  // Clicking inside the dialog does not dismiss; clicking backdrop does.
  fireEvent.click(dialog);
  expect(screen.getByRole("alertdialog")).toBeInTheDocument();
  fireEvent.click(backdrop);

  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(container).not.toHaveAttribute("inert");
  expect(container).not.toHaveAttribute("aria-hidden");
  expect(document.body.style.overflow).toBe("");
  expect(openBtn).toHaveFocus();
});

it("falls back to fallbackFocusRef when returnFocusRef is cleared or unavailable", () => {
  render(<DialogHarness clearReturnRefOnClose />);
  const openBtn = screen.getByRole("button", { name: "Open dialog" });
  fireEvent.click(openBtn);

  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(screen.getByRole("heading", { name: "Admin Section" })).toHaveFocus();
});

it("keeps focus and background interaction safe while busy and restores focus when busy clears", () => {
  const onCancel = jest.fn();
  const { container, rerender } = render(
    <div>
      <button type="button">Outside control</button>
      <ConfirmDialog
        title="Delete record?"
        confirmLabel="Delete"
        confirmTone="danger"
        busy={false}
        onCancel={onCancel}
        onConfirm={jest.fn()}
      >
        <p>Permanent action.</p>
        <p>
          <a href="/admin/invite-codes?code_id=7">Linked code</a>
        </p>
      </ConfirmDialog>
    </div>,
  );

  const dialog = screen.getByRole("alertdialog");
  const confirmBtn = within(dialog).getByRole("button", { name: "Delete" });
  confirmBtn.focus();
  expect(confirmBtn).toHaveFocus();

  // Transition into busy state (simulates confirm mutation in flight).
  rerender(
    <div>
      <button type="button">Outside control</button>
      <ConfirmDialog
        title="Delete record?"
        confirmLabel="Deleting..."
        confirmTone="danger"
        busy={true}
        onCancel={onCancel}
        onConfirm={jest.fn()}
      >
        <p>Permanent action.</p>
        <p>
          <a href="/admin/invite-codes?code_id=7">Linked code</a>
        </p>
      </ConfirmDialog>
    </div>,
  );

  expect(dialog).toHaveAttribute("aria-busy", "true");
  expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeDisabled();
  expect(
    within(dialog).getByRole("button", { name: "Deleting..." }),
  ).toBeDisabled();
  // Focus stays anchored on the dialog instead of dropping to body.
  expect(dialog).toHaveFocus();

  // Escape and backdrop click cannot dismiss while busy.
  fireEvent.keyDown(document, { key: "Escape" });
  fireEvent.click(dialog.parentElement!);
  expect(onCancel).not.toHaveBeenCalled();

  // Tab and Shift+Tab keep focus trapped on the busy dialog.
  fireEvent.keyDown(document, { key: "Tab" });
  expect(dialog).toHaveFocus();
  fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
  expect(dialog).toHaveFocus();

  // Focus attempts on background elements or inner links are redirected back to the dialog.
  const outsideBtn = container.querySelector("button")!;
  fireEvent.focusIn(outsideBtn);
  expect(dialog).toHaveFocus();

  const innerLink = within(dialog).getByRole("link", { name: "Linked code" });
  fireEvent.focusIn(innerLink);
  expect(dialog).toHaveFocus();

  // Clicking links inside the body is blocked while busy.
  const clickEvent = new MouseEvent("click", { bubbles: true, cancelable: true });
  innerLink.dispatchEvent(clickEvent);
  expect(clickEvent.defaultPrevented).toBe(true);

  // Transitioning out of busy while open restores focus to Cancel.
  rerender(
    <div>
      <button type="button">Outside control</button>
      <ConfirmDialog
        title="Delete record?"
        confirmLabel="Delete"
        confirmTone="danger"
        busy={false}
        onCancel={onCancel}
        onConfirm={jest.fn()}
      >
        <p>Permanent action.</p>
        <p>
          <a href="/admin/invite-codes?code_id=7">Linked code</a>
        </p>
      </ConfirmDialog>
    </div>,
  );

  expect(dialog).not.toHaveAttribute("aria-busy");
  expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus();
});

it("preserves prior body overflow and restores focus to active element without returnFocusRef", () => {
  document.body.style.overflow = "clip";
  const opener = document.createElement("button");
  opener.textContent = "Trigger";
  document.body.appendChild(opener);
  opener.focus();

  const { unmount } = render(
    <ConfirmDialog
      title="Standalone dialog"
      confirmLabel="OK"
      confirmTone="primary"
      busy={false}
      onCancel={jest.fn()}
      onConfirm={jest.fn()}
    >
      <p>Details</p>
    </ConfirmDialog>,
  );

  expect(document.body.style.overflow).toBe("hidden");
  expect(opener).toHaveAttribute("inert");
  expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();

  unmount();
  expect(document.body.style.overflow).toBe("clip");
  expect(opener).not.toHaveAttribute("inert");
  expect(opener).toHaveFocus();

  opener.remove();
});

it("uses narrow-viewport and short-viewport safe scrolling and wrapping classes", () => {
  render(
    <ConfirmDialog
      title="Send 20 invitations?"
      confirmLabel="Confirm & send 20 invites"
      confirmTone="primary"
      busy={false}
      onCancel={jest.fn()}
      onConfirm={jest.fn()}
    >
      <p>VeryLongUnbrokenTokenWithoutSpacesFor320pxReflowTesting</p>
    </ConfirmDialog>,
  );

  const dialog = screen.getByRole("alertdialog");
  const backdrop = dialog.parentElement!;
  const confirmBtn = within(dialog).getByRole("button", {
    name: "Confirm & send 20 invites",
  });

  // Outer backdrop scrolls cleanly on short/zoomed viewports; m-auto avoids top clipping.
  expect(backdrop.className).toContain("overflow-y-auto");
  expect(backdrop.className).toContain("overscroll-contain");
  expect(backdrop.className).toContain("p-2");
  expect(dialog.className).toContain("m-auto");
  expect(dialog.className).toContain("min-w-0");
  expect(dialog.className).toContain("[@media(min-height:32rem)]:max-h-[calc(100dvh-2rem)]");
  expect(confirmBtn.className).toContain("min-h-11");
  expect(confirmBtn.className).toContain("whitespace-normal");
});
