import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { getCheckoutSandbox, openCheckoutSandbox } from "@/lib/api";
import CheckoutSandbox from "../CheckoutSandbox";

jest.mock("@/lib/api", () => ({ getCheckoutSandbox: jest.fn(), openCheckoutSandbox: jest.fn() }));
const get = jest.mocked(getCheckoutSandbox);
const post = jest.mocked(openCheckoutSandbox);
const initial = { enabled: true, last_verified_at: null };

beforeEach(() => {
  history.replaceState(null, "", "/admin/usage");
  get.mockReset().mockResolvedValue(initial);
  post.mockReset();
});

it("keeps the rehearsal hidden if the server doesn't enable it", async () => {
  get.mockResolvedValue({ enabled: false, last_verified_at: null });
  const { container } = render(<CheckoutSandbox />);
  await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
  expect(container).toBeEmptyDOMElement();
  expect(post).not.toHaveBeenCalled();
});

it("requires an administrator action and trusts only a server-verified receipt", async () => {
  history.replaceState(null, "", "/admin/usage?rehearsal=return");
  render(<CheckoutSandbox />);
  expect(await screen.findByRole("status")).toHaveTextContent("No verified test receipt");
  expect(post).not.toHaveBeenCalled();
  get.mockResolvedValue({ ...initial, last_verified_at: "2026-12-13T14:05:01+00:00" });
  fireEvent.click(screen.getByText("Check test receipts"));
  expect(await screen.findByText(/Last verified test receipt/)).toHaveTextContent("UTC 2026-12-13 14:05:01");
});

it("reuses one attempt after a lost response and doesn't expose provider errors", async () => {
  const uuid = "778e92f7-ed80-473e-9a64-40762fcbe0a0";
  Object.defineProperty(window.crypto, "randomUUID", { configurable: true, value: jest.fn(() => uuid) });
  post.mockRejectedValue(new Error("internal error"));
  render(<CheckoutSandbox />);
  const start = await screen.findByText("Open Stripe test checkout");
  fireEvent.click(start);
  expect(await screen.findByRole("alert")).toHaveTextContent("reuse");
  fireEvent.click(start);
  await screen.findByRole("alert");
  expect(post).toHaveBeenCalledTimes(2);
  expect(post.mock.calls.map(row => row[0])).toEqual([uuid, uuid]);
  expect(screen.queryByText(/internal error/)).toBeNull();
});

it("rechecks the server and releases a frozen checkout after browser Back", async () => {
  const next = jest.fn().mockReturnValueOnce("one").mockReturnValueOnce("two");
  Object.defineProperty(window.crypto, "randomUUID", { configurable: true, value: next });
  post.mockReturnValueOnce(new Promise(() => {})).mockRejectedValueOnce(new Error());
  render(<CheckoutSandbox />);
  fireEvent.click(await screen.findByText("Open Stripe test checkout"));
  expect(screen.getByText("Opening…")).toBeDisabled();
  const event = new Event("pageshow");
  Object.defineProperty(event, "persisted", { value: true });
  fireEvent(window, event);
  expect(post.mock.calls[0][1]?.aborted).toBe(true);
  fireEvent.click(await screen.findByText("Open Stripe test checkout"));
  await screen.findByRole("alert");
  expect(get).toHaveBeenCalledTimes(2);
  expect(post.mock.calls.map(row => row[0])).toEqual(["one", "two"]);
});

it("uses a fresh attempt when a lost response has been outstanding for a day", async () => {
  const uuid = jest.fn().mockReturnValueOnce("first").mockReturnValueOnce("fresh");
  Object.defineProperty(window.crypto, "randomUUID", { configurable: true, value: uuid });
  const now = jest.spyOn(Date, "now");
  const initialTime = Date.now();
  try {
    post.mockRejectedValue(new Error());
    render(<CheckoutSandbox />);
    fireEvent.click(await screen.findByText("Open Stripe test checkout"));
    await screen.findByRole("alert");
    now.mockReturnValue(initialTime + 25 * 60 * 60 * 1000);
    fireEvent.click(screen.getByText("Open Stripe test checkout"));
    await screen.findByRole("alert");
    expect(post.mock.calls.map(row => row[0])).toEqual(["first", "fresh"]);
  } finally {
    now.mockRestore();
  }
});
