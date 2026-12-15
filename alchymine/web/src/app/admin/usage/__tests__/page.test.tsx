import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import AdminUsagePage from "../page";
import AdminLayout from "../../layout";
import { adminGetUsage, type AdminUsage } from "@/lib/api";

jest.mock("@/lib/api", () => ({
  ...jest.requireActual("@/lib/api"),
  adminGetUsage: jest.fn(),
  getCheckoutSandbox: jest.fn().mockResolvedValue({ enabled: false, last_verified_at: null }),
}));
jest.mock("next/navigation", () => ({ usePathname: () => "/admin/usage" }));
const mockLogout = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ logout: mockLogout }) }));
jest.mock("@/components/shared/AdminRoute", () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

const fetchUsage = adminGetUsage as jest.MockedFunction<typeof adminGetUsage>;

type Over = {
  today?: Partial<AdminUsage["today"]>;
  month?: Partial<AdminUsage["month"]>;
  top_users?: AdminUsage["top_users"];
  by_model?: AdminUsage["by_model"];
};

const usage = (over: Over = {}): AdminUsage => ({
  as_of: "2026-12-13T14:02:11.123456+00:00",
  today: {
    period_key: "2026-12-13",
    spend_micros: 3_210_000,
    spend_cents: 321,
    ceiling_micros: 15_000_000,
    remaining_micros: 11_790_000,
    llm_calls: 120,
    llm_call_ceiling: 2000,
    record_count: 120,
    estimated_record_count: 3,
    ...over.today,
  },
  month: {
    month_key: "2026-12",
    spend_micros: 120_000_000,
    spend_cents: 12_000,
    budget_micros: 300_000_000,
    remaining_micros: 180_000_000,
    pct_of_budget: 40,
    ...over.month,
  },
  by_surface: {
    today: [
      { surface: "chat", calls: 100, cost_micros: 2_000_000, cost_cents: 200 },
      { surface: "report_narrative", calls: 20, cost_micros: 1_210_000, cost_cents: 121 },
      { surface: "unattributed", calls: 0, cost_micros: 0, cost_cents: 0 },
    ],
    month: [
      { surface: "chat", calls: 4000, cost_micros: 90_000_000, cost_cents: 9000 },
      { surface: "unattributed", calls: 2, cost_micros: 5_000, cost_cents: 1 },
    ],
  },
  by_model: over.by_model ?? {
    today: [
      {
        model: "claude-haiku-4-5",
        calls: 100,
        input_tokens: 123_456,
        output_tokens: 7_890,
        cache_read_input_tokens: 50_000,
        cache_creation_input_tokens: 1_200,
        cost_micros: 2_000_000,
      },
    ],
    month: [],
  },
  top_users: over.top_users ?? [
    {
      user_id: "u-1",
      email: "heavy@example.com",
      plan: "pro",
      calls: 300,
      cost_micros: 3_000_000,
      cost_cents: 300,
      allowance_cents: 275,
      pct_of_allowance: 109.1,
    },
    {
      user_id: "u-2",
      email: null,
      plan: "free",
      calls: 4,
      cost_micros: 40_000,
      cost_cents: 4,
      allowance_cents: 0,
      pct_of_allowance: 0,
    },
  ],
});

const region = (name: string) => screen.getByRole("region", { name });

it("separates measured 28-day costs from the calculator and cautions on small samples", async () => {
  fetchUsage.mockResolvedValue({
    ...usage(),
    recent_costs: {
      start_day: "2026-11-15", end_day: "2026-12-12",
      days_with_records: 4, active_accounts: 3, records: 100, estimated_records: 2,
      unattributed_micros: 22_000, median_micros: 100_000, p95_micros: 2_300_000,
    },
  });
  render(<AdminUsagePage />);
  const block = await screen.findByRole("region", { name: "Cost per active account" });
  expect(block).toHaveTextContent("4 of 28 days");
  expect(block).toHaveTextContent("fewer than 20 accounts");
  expect(block).toHaveTextContent("$2.30");
  expect(block).toHaveTextContent("$0.03 without an account");
  expect(screen.queryByText("Open Stripe test checkout")).toBeNull();
});

beforeEach(() => {
  fetchUsage.mockReset();
});

it("shows today's spend and calls against the hard limits, and the month against its budget", async () => {
  fetchUsage.mockResolvedValue(usage());
  render(<AdminUsagePage />);

  expect(screen.getByRole("status", { name: "Loading usage" })).toBeInTheDocument();
  expect(await screen.findByText("$3.21")).toBeVisible();
  expect(fetchUsage).toHaveBeenCalledTimes(1);
  expect(fetchUsage).toHaveBeenCalledWith(20, expect.any(AbortSignal));

  expect(screen.getByText(/As of 2026-12-13 14:02 UTC\. It only updates when you refresh\./)).toBeVisible();
  expect(screen.getByRole("heading", { name: "Today, 2026-12-13 UTC" })).toBeVisible();
  expect(screen.getByText("of $15.00")).toBeVisible();
  expect(screen.getByText("$11.79 left.")).toBeVisible();
  expect(screen.getByText("of 2,000")).toBeVisible();
  expect(screen.getByText("1,880 left.")).toBeVisible();
  expect(screen.getByText("2.5%")).toBeVisible();
  expect(screen.getByText(/3 of 120 records/)).toBeVisible();

  expect(screen.getByRole("heading", { name: "This month, 2026-12 UTC" })).toBeVisible();
  expect(screen.getByText("of $300.00, 40.0%")).toBeVisible();
  expect(screen.getByText("$180.00 left this month.")).toBeVisible();
  expect(screen.queryByText(/Advisory/)).toBeNull();
  expect(document.body).not.toHaveTextContent("NaN");
});

it("says plainly when a daily limit is met, passed, or set to zero", async () => {
  fetchUsage.mockResolvedValueOnce(
    usage({
      today: {
        spend_micros: 15_400_001,
        remaining_micros: -400_001,
        llm_calls: 2003,
        record_count: 0,
        estimated_record_count: 0,
      },
    }),
  );
  const { unmount } = render(<AdminUsagePage />);
  expect(
    await screen.findByText(
      "Over the ceiling by $0.41. New paid model calls are refused until 00:00 UTC.",
    ),
  ).toBeVisible();
  expect(
    screen.getByText("Ceiling met. New paid model calls are refused until 00:00 UTC."),
  ).toBeVisible();
  expect(screen.getByText("No paid calls recorded today.")).toBeVisible();
  unmount();

  fetchUsage.mockResolvedValueOnce(
    usage({
      today: { ceiling_micros: 0, remaining_micros: -3_210_000, llm_call_ceiling: 0 },
    }),
  );
  render(<AdminUsagePage />);
  expect(
    await screen.findByText("The ceiling is $0.00, so every paid model call is refused."),
  ).toBeVisible();
  expect(
    screen.getByText("The ceiling is 0, so every paid model call is refused."),
  ).toBeVisible();
});

it("raises the 80% advisory exactly at 80%, and names an overshoot", async () => {
  const month = (spend: number) =>
    usage({
      month: { spend_micros: spend, remaining_micros: 300_000_000 - spend },
    });

  fetchUsage.mockResolvedValueOnce(month(239_880_000)); // 79.96%
  const first = render(<AdminUsagePage />);
  expect(await screen.findByText("of $300.00, 79.9%")).toBeVisible();
  expect(screen.queryByText(/Advisory/)).toBeNull();
  first.unmount();

  fetchUsage.mockResolvedValueOnce(month(240_000_000));
  const second = render(<AdminUsagePage />);
  expect(await screen.findByText(/^Advisory: 80% or more/)).toBeVisible();
  expect(screen.getByText(/Nothing stops automatically/)).toBeVisible();
  second.unmount();

  fetchUsage.mockResolvedValueOnce(month(312_345_678));
  const third = render(<AdminUsagePage />);
  expect(await screen.findByText(/^Over budget by \$12\.35\./)).toBeVisible();
  expect(screen.getByText("of $300.00, 104.1%")).toBeVisible();
  expect(screen.getByText("Nothing left this month.")).toBeVisible();
  third.unmount();

  fetchUsage.mockResolvedValueOnce(
    usage({ month: { budget_micros: 0, remaining_micros: -120_000_000, pct_of_budget: 0 } }),
  );
  render(<AdminUsagePage />);
  expect(await screen.findByText("spent, with no budget set")).toBeVisible();
  expect(screen.getByText("No monthly budget is set, so there's no share to show.")).toBeVisible();
  expect(region("This month, 2026-12 UTC")).not.toHaveTextContent(/\d\.\d%/);
});

it("breaks spend down by surface and model, for today or the month", async () => {
  fetchUsage.mockResolvedValue(usage());
  render(<AdminUsagePage />);
  await screen.findByText("$3.21");

  const surfaces = region("Spend by surface, today");
  expect(within(surfaces).getByRole("row", { name: /Report narrative/ })).toHaveTextContent(
    "Report narrative20$1.21",
  );
  expect(within(surfaces).getByRole("row", { name: /Unattributed/ })).toHaveTextContent(
    "Unattributed0$0.00",
  );
  expect(screen.getByText(/Unattributed is spend recorded without an account/)).toBeVisible();
  expect(region("Spend by model, today")).toHaveTextContent(
    "claude-haiku-4-5100123,4567,89050,0001,200$2.00",
  );

  const month = screen.getByRole("button", { name: "This month" });
  expect(month).toHaveAttribute("aria-pressed", "false");
  fireEvent.click(month);
  expect(month).toHaveAttribute("aria-pressed", "true");
  expect(
    within(region("Spend by surface, this month")).getByRole("row", { name: /Chat/ }),
  ).toHaveTextContent("Chat4,000$90.00");
  expect(screen.getByText("No model calls this month.")).toBeVisible();
  expect(fetchUsage).toHaveBeenCalledTimes(1);
});

it("keeps account emails out of the page until asked for", async () => {
  fetchUsage.mockResolvedValue(usage());
  render(<AdminUsagePage />);
  await screen.findByText("$3.21");

  expect(document.body).not.toHaveTextContent("heavy@example.com");
  const toggle = screen.getByRole("button", { name: "Show 2 accounts and their emails" });
  expect(toggle).toHaveAttribute("aria-expanded", "false");

  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  const table = region("Accounts by spend");
  const heavy = within(table).getByRole("link", { name: "heavy@example.com" });
  expect(heavy).toHaveAttribute("href", "/admin/users/u-1");
  expect(heavy.closest("tr")).toHaveTextContent("Pro300$3.00$2.75109.0%, reached");
  // No email: falls back to the id. Free funds nothing, so there's no share of it.
  expect(within(table).getByRole("link", { name: "u-2" }).closest("tr")).toHaveTextContent(
    "Free4$0.04Nonen/a",
  );

  fireEvent.click(screen.getByRole("button", { name: "Hide accounts" }));
  expect(document.body).not.toHaveTextContent("heavy@example.com");
});

it("says so when no account has spend, without offering a reveal", async () => {
  fetchUsage.mockResolvedValue(usage({ top_users: [] }));
  render(<AdminUsagePage />);
  expect(await screen.findByText("No account has spend this month.")).toBeVisible();
  expect(screen.queryByRole("button", { name: /accounts/ })).toBeNull();
});

it("reports a failed load and retries on request", async () => {
  fetchUsage.mockRejectedValueOnce(new Error("Admin access required"));
  render(<AdminUsagePage />);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Couldn't load usage: Admin access required",
  );
  // The calculator doesn't depend on the measured numbers.
  expect(screen.getByRole("heading", { name: /proposed prices/ })).toBeVisible();

  fetchUsage.mockResolvedValueOnce(usage());
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("$3.21")).toBeVisible();
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
});

it("refreshes only when asked, keeping the last numbers on screen meanwhile", async () => {
  fetchUsage.mockResolvedValueOnce(usage());
  render(<AdminUsagePage />);
  await screen.findByText("$3.21");

  fetchUsage.mockReturnValueOnce(new Promise(() => undefined));
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  expect(fetchUsage).toHaveBeenCalledTimes(2);
  expect(screen.getByText(/\(updating\)/)).toBeVisible();
  expect(screen.getByText("$3.21")).toBeVisible();
  expect(screen.getByRole("button", { name: "Refresh" })).toBeDisabled();
});

it("links Usage from one admin menu across phone and desktop", () => {
  render(
    <AdminLayout>
      <p>content</p>
    </AdminLayout>,
  );
  const links = screen.getAllByRole("link", { name: "Usage" });
  expect(links).toHaveLength(1);
  expect(screen.getByRole("main")).toHaveAttribute("id", "main-content");
  expect(screen.getByRole("link", { name: "Back to app" })).toHaveAttribute("href", "/dashboard");
  for (const link of links) {
    expect(link).toHaveAttribute("href", "/admin/usage");
    expect(link).toHaveAttribute("aria-current", "page");
  }
  expect(screen.getAllByRole("link", { name: "Growth" })[0]).not.toHaveAttribute(
    "aria-current",
  );
});
