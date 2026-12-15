import { fireEvent, render, screen, within } from "@testing-library/react";
import PricingWhatIf from "../PricingWhatIf";

const plan = (name: RegExp) => screen.getByRole("group", { name });
const type = (scope: HTMLElement, label: RegExp, value: string) =>
  fireEvent.change(within(scope).getByLabelText(label), { target: { value } });
const overhead = (value: string) =>
  fireEvent.change(screen.getByLabelText(/Fixed overhead per month/), { target: { value } });
const zeroCosts = (scope: HTMLElement) => {
  for (const label of [
    /AI model use/,
    /Payment processing/,
    /Support and refunds/,
    /Acquisition/,
  ]) {
    type(scope, label, "0");
  }
};
const row = (scope: HTMLElement, term: string) =>
  within(scope).getByText(term).closest("div") as HTMLElement;

it("starts from the proposed prices with nothing guessed", () => {
  render(<PricingWhatIf />);
  for (const name of [
    /^Blueprint, \$33\.00 one-time$/,
    /^Pro monthly, \$11\.00 per month$/,
    /^Pro annual, \$111\.00 per year$/,
  ]) {
    const group = plan(name);
    for (const input of within(group).getAllByRole("textbox")) {
      expect(input).toHaveValue("");
    }
  }
  const blueprint = plan(/^Blueprint/);
  expect(screen.queryByText("100.0%")).toBeNull();
  expect(screen.queryByText("Break-even")).toBeNull();
  expect(screen.queryByText("Contribution per sale")).toBeNull();
  zeroCosts(blueprint);
  expect(row(blueprint, "Contribution per sale")).toHaveTextContent("$33.00");
  expect(row(blueprint, "Margin")).toHaveTextContent("100.0%");
  expect(blueprint).toHaveTextContent("Enter your monthly overhead to see break-even.");
  overhead("0");
  expect(blueprint).toHaveTextContent(
    "With no overhead, each sale adds $33.00 from the first payment.",
  );
  type(blueprint, /Acquisition/, " ");
  expect(within(blueprint).queryByText("Contribution per sale")).toBeNull();
  expect(screen.getByText(/aren't live and nothing here charges anyone/)).toBeVisible();
});

it("works out contribution, margin and break-even from what you enter", () => {
  render(<PricingWhatIf />);
  overhead("100");
  const blueprint = plan(/^Blueprint/);
  type(blueprint, /AI model use/, "1.50");
  type(blueprint, /Payment processing/, "1.25");
  type(blueprint, /Support and refunds/, ".25");
  type(blueprint, /Acquisition/, "0");

  expect(row(blueprint, "Variable cost per sale")).toHaveTextContent("$3.00");
  expect(row(blueprint, "Contribution per sale")).toHaveTextContent("$30.00");
  expect(row(blueprint, "Margin")).toHaveTextContent("90.9%");
  // $100 / $30 = 3.33, and a third of a sale doesn't happen.
  expect(blueprint).toHaveTextContent("4 sales a month.");

  const annual = plan(/^Pro annual/);
  zeroCosts(annual);
  type(annual, /Acquisition/, "11");
  expect(row(annual, "Contribution per sale")).toHaveTextContent("$100.00");
  expect(annual).toHaveTextContent(
    "1 sale a month, or 12 subscribers active at once if each payment is spread over its 12 months.",
  );

  // Editing one plan leaves the others alone.
  expect(within(plan(/^Pro monthly/)).queryByText("Contribution per sale")).toBeNull();
});

it("uses the volume and monthly goal to find the acquisition ceiling without double-counting", () => {
  render(<PricingWhatIf />);
  const group = plan(/^Blueprint/);
  zeroCosts(group);
  overhead("100");
  type(group, /AI model use/, "3");
  type(group, /Acquisition/, "4");
  type(group, /Payments this month/, "6");
  // 6 payments at $26 less $100 overhead, $80 available for acquisition.
  expect(group).toHaveTextContent("leave $56.00 before tax");
  expect(group).toHaveTextContent("spend at most $13.33");
  fireEvent.change(screen.getByLabelText(/Monthly surplus goal/), { target: { value: "60" } });
  expect(group).toHaveTextContent("spend at most $3.33");
  type(group, /AI model use/, "");
  expect(group).not.toHaveTextContent("spend at most");
  type(group, /AI model use/, "3");
  expect(within(group).getByLabelText(/Payments this month/)).toHaveValue("6");
  type(group, /Payments this month/, "4");
  expect(group).toHaveTextContent("falls $40.00 short");
  type(group, /Payments this month/, "0.2");
  expect(group).toHaveTextContent("positive whole number");
  expect(group).not.toHaveTextContent("falls $40.00 short");
  expect(document.body).not.toHaveTextContent(/NaN|Infinity/);
});

it("says when no number of sales breaks even", () => {
  render(<PricingWhatIf />);
  const monthly = plan(/^Pro monthly/);
  zeroCosts(monthly);
  overhead("0");

  type(monthly, /AI model use/, "12");
  expect(row(monthly, "Contribution per sale")).toHaveTextContent("-$1.00");
  expect(row(monthly, "Margin")).toHaveTextContent("−9.0%");
  expect(monthly).toHaveTextContent(
    "Never. Each sale loses $1.00, so more sales only widen the loss.",
  );

  type(monthly, /AI model use/, "11");
  expect(monthly).toHaveTextContent(
    "Each sale exactly covers its own costs. With no overhead there's nothing to break even on, and no profit either.",
  );
  overhead("50");
  expect(monthly).toHaveTextContent(
    "Never. Each sale only covers its own costs, so nothing is left for overhead.",
  );
  expect(document.body).not.toHaveTextContent(/NaN|Infinity/);
});

it("flags an amount it can't read instead of treating it as zero", () => {
  render(<PricingWhatIf />);
  const blueprint = plan(/^Blueprint/);
  type(blueprint, /Payment processing/, "2.5%");
  const input = within(blueprint).getByLabelText(/Payment processing/);
  expect(input).toHaveAttribute("aria-invalid", "true");
  expect(input).toHaveAccessibleDescription(/Use a plain amount like 1\.25/);
  expect(blueprint).toHaveTextContent("Fix the highlighted amount to see results.");
  expect(within(blueprint).queryByText("Contribution per sale")).toBeNull();

  overhead("lots");
  zeroCosts(plan(/^Pro monthly/));
  expect(plan(/^Pro monthly/)).toHaveTextContent("Fix the overhead amount to see break-even.");
  expect(row(plan(/^Pro monthly/), "Contribution per sale")).toHaveTextContent("$11.00");
});

it("keeps what you type in memory only", () => {
  const setItem = jest.spyOn(Storage.prototype, "setItem");
  const fetchSpy = jest.fn();
  const realFetch = global.fetch;
  global.fetch = fetchSpy as unknown as typeof fetch;
  try {
    render(<PricingWhatIf />);
    overhead("100");
    type(plan(/^Blueprint/), /AI model use/, "2");
    expect(setItem).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  } finally {
    global.fetch = realFetch;
    setItem.mockRestore();
  }
});
