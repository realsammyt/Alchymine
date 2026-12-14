import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import AdminGrowthPage from "../page";
import AdminLayout from "../../layout";
import { getGrowthSummary, type GrowthSummary } from "@/lib/api";

jest.mock("@/lib/api", () => ({
  ...jest.requireActual("@/lib/api"),
  getGrowthSummary: jest.fn(),
}));
jest.mock("next/navigation", () => ({ usePathname: () => "/admin/growth" }));
const mockLogout = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ logout: mockLogout }) }));
jest.mock("@/components/shared/AdminRoute", () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

const fetchSummary = getGrowthSummary as jest.MockedFunction<typeof getGrowthSummary>;

const summary = (over: Partial<GrowthSummary> = {}): GrowthSummary => ({
  days: 7,
  start_day: "2026-12-07",
  end_day: "2026-12-13",
  events: [
    { day: "2026-12-07", channel: "search", event: "landing_view", count: 5 },
    { day: "2026-12-09", channel: "newsletter", event: "landing_view", count: 2 },
    { day: "2026-12-09", channel: "newsletter", event: "waitlist_submit", count: 3 },
  ],
  waitlist: {
    total: 6,
    pending: 4,
    pending_backlog: 14,
    invited: 1,
    registered: 1,
    by_interest: { beta: 2, blueprint: 0, pro: 1, founding: 3 },
  },
  registrations: 3,
  saved_paths: 1,
  ...over,
});

const item = (list: string, label: string) =>
  within(screen.getByRole("list", { name: list }))
    .getByText(label)
    .closest("li");

beforeEach(() => {
  fetchSummary.mockReset();
});

it("separates server counts from browser reports and shows the invitation backlog", async () => {
  fetchSummary.mockResolvedValue(summary());
  render(<AdminGrowthPage />);

  expect(screen.getByRole("status", { name: "Loading growth numbers" })).toBeInTheDocument();
  expect(await screen.findByText("33%")).toBeVisible();
  expect(fetchSummary).toHaveBeenCalledWith(30, expect.any(AbortSignal));
  expect(screen.getByText("2026-12-07 to 2026-12-13, UTC, both days included")).toBeVisible();
  expect(screen.getByText("1 of 3 new accounts have a saved path.")).toBeVisible();

  expect(screen.getByRole("link", { name: "Review the waitlist" })).toHaveAttribute(
    "href",
    "/admin/waitlist?status=pending",
  );
  expect(screen.getByText(/waiting for an invitation across all dates/)).toHaveTextContent(
    /14\s*waiting for an invitation across all dates/,
  );
  expect(item("Requests by current status", "Pending")).toHaveTextContent("Pending4");
  expect(item("Requests by interest", "Founding")).toHaveTextContent("Founding3");
  expect(item("Requests by interest", "Blueprint")).toHaveTextContent("Blueprint0");
  expect(screen.getByText(/not a purchase/)).toBeVisible();

  expect(screen.getByText(/not unique people and none of them are payments/)).toBeVisible();
  expect(item("Public events by type", "Landing page views")).toHaveTextContent("7");
  expect(screen.getByLabelText("Look at")).toHaveValue("plan_created");
  fireEvent.change(screen.getByLabelText("Look at"), { target: { value: "all" } });
  expect(item("Public events by channel", "Newsletter")).toHaveTextContent("Newsletter5");
  expect(item("Public events by channel", "Partner")).toHaveTextContent("Partner0");
  expect(document.body).not.toHaveTextContent("NaN");
});

it("does not present window counts as the whole queue on an older server", async () => {
  const windowOnly = summary();
  delete windowOnly.waitlist.pending_backlog;
  fetchSummary.mockResolvedValue(windowOnly);
  render(<AdminGrowthPage />);
  expect(await screen.findByText(/waiting for an invitation from this window/)).toHaveTextContent(
    /4\s*waiting for an invitation from this window/,
  );
  expect(screen.queryByText(/across all dates/)).toBeNull();
});

it("never invents an activation rate: n/a with no accounts, 0% when none saved", async () => {
  fetchSummary.mockResolvedValueOnce(summary({ registrations: 0, saved_paths: 0 }));
  const { unmount } = render(<AdminGrowthPage />);
  expect(await screen.findByText("n/a")).toBeVisible();
  expect(screen.getByText("No new accounts yet, so there's no rate.")).toBeVisible();
  expect(document.body).not.toHaveTextContent("NaN");
  unmount();

  fetchSummary.mockResolvedValueOnce(summary({ registrations: 2, saved_paths: 0 }));
  const { unmount: unmount2 } = render(<AdminGrowthPage />);
  expect(await screen.findByText("0%")).toBeVisible();
  expect(screen.getByText("0 of 2 new accounts have a saved path.")).toBeVisible();
  unmount2();

  fetchSummary.mockResolvedValueOnce(summary({ registrations: 300, saved_paths: 1 }));
  const { unmount: unmount3 } = render(<AdminGrowthPage />);
  expect(await screen.findByText("<1%")).toBeVisible();
  unmount3();

  fetchSummary.mockResolvedValueOnce(summary({ registrations: 300, saved_paths: 299 }));
  render(<AdminGrowthPage />);
  expect(await screen.findByText(">99%")).toBeVisible();
});

it("switches the window, cancelling the request it replaces", async () => {
  fetchSummary.mockResolvedValue(summary());
  render(<AdminGrowthPage />);
  await screen.findByText("33%");
  const week = screen.getByRole("button", { name: "7 days" });
  expect(week).toHaveAttribute("aria-pressed", "false");

  fetchSummary.mockReturnValueOnce(new Promise(() => undefined));
  fireEvent.click(week);
  expect(week).toHaveAttribute("aria-pressed", "true");
  expect(fetchSummary).toHaveBeenLastCalledWith(7, expect.any(AbortSignal));
  expect(screen.getByText(/\(updating\)/)).toBeVisible();

  const pending = fetchSummary.mock.calls[1][1] as AbortSignal;
  fireEvent.click(screen.getByRole("button", { name: "90 days" }));
  expect(pending.aborted).toBe(true);
  expect(fetchSummary).toHaveBeenLastCalledWith(90, expect.any(AbortSignal));
});

it("focuses channel mix and the daily trend on one event, with empty days as zero", async () => {
  fetchSummary.mockResolvedValue(summary());
  render(<AdminGrowthPage />);
  await screen.findByText("33%");

  fireEvent.change(screen.getByLabelText("Look at"), { target: { value: "waitlist_submit" } });
  expect(item("Waitlist form sends by channel", "Newsletter")).toHaveTextContent("Newsletter3");
  expect(item("Waitlist form sends by channel", "Search")).toHaveTextContent("Search0");
  expect(
    screen.getByRole("img", {
      name: "Waitlist form sends per day, 2026-12-07 to 2026-12-13: 3 in total, most on 2026-12-09 with 3.",
    }),
  ).toBeInTheDocument();
  const rows = within(screen.getByRole("table")).getAllByRole("row");
  expect(rows).toHaveLength(8); // header + 7 days, quiet days included
  expect(rows[2]).toHaveTextContent("2026-12-080");

  fireEvent.change(screen.getByLabelText("Look at"), { target: { value: "plan_created" } });
  expect(screen.getByText("No plans created reported in this window.")).toBeVisible();
  expect(screen.queryByRole("img")).toBeNull();
});

it("reports a failed load and retries on request", async () => {
  fetchSummary.mockRejectedValueOnce(new Error("Admin access required"));
  render(<AdminGrowthPage />);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Couldn't load growth numbers: Admin access required",
  );

  fetchSummary.mockResolvedValueOnce(summary());
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("33%")).toBeVisible();
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
});

it("links Growth from one admin menu across phone and desktop", () => {
  render(
    <AdminLayout>
      <p>content</p>
    </AdminLayout>,
  );
  const links = screen.getAllByRole("link", { name: "Growth" });
  expect(links).toHaveLength(1);
  expect(screen.getByRole("main")).toHaveAttribute("id", "main-content");
  expect(screen.getByRole("link", { name: "Back to app" })).toHaveAttribute("href", "/dashboard");
  for (const link of links) {
    expect(link).toHaveAttribute("href", "/admin/growth");
    expect(link).toHaveAttribute("aria-current", "page");
  }
  expect(screen.getAllByRole("link", { name: "Waitlist" })[0]).not.toHaveAttribute("aria-current");
});

it("locks duplicate sign-out while the admin session is being cleared", async () => {
  let release!: () => void;
  mockLogout.mockImplementationOnce(() => new Promise<void>((resolve) => { release = resolve; }));
  render(<AdminLayout><p>Account</p></AdminLayout>);
  const button = screen.getByRole("button", { name: "Sign out" });
  fireEvent.click(button);
  expect(button).toBeDisabled();
  fireEvent.click(button);
  expect(mockLogout).toHaveBeenCalledTimes(1);
  release();
  await waitFor(() => expect(button).toBeEnabled());
});
