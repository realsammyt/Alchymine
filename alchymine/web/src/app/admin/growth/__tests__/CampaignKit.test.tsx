import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { GrowthSummary } from "@/lib/api";
import { guides } from "@/lib/guides";
import { siteOrigin } from "@/lib/publicSite";
import CampaignKit from "../CampaignKit";

const data: GrowthSummary = {
  days: 7,
  start_day: "2026-12-01",
  end_day: "2026-12-07",
  registrations: 12,
  saved_paths: 5,
  waitlist: {
    total: 0,
    pending: 0,
    invited: 0,
    registered: 0,
    by_interest: { beta: 0, blueprint: 0, founding: 0, pro: 0 },
  },
  events: [
    { event: "guide_view", channel: "partner", day: "2026-12-01", count: 12 },
    { event: "guide_view", channel: "partner", day: "2026-12-02", count: 3 },
    { event: "plan_created", channel: "social", day: "2026-12-01", count: 9 },
  ],
};
const writeText = jest.fn();
beforeEach(() => {
  history.replaceState(null, "", "/admin/growth?email=private#key");
  writeText.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
});
afterEach(() => {
  Reflect.deleteProperty(navigator, "clipboard");
});

it("offers the right downloadable asset without sending anything", () => {
  render(<CampaignKit data={null} />);
  if (siteOrigin === "https://alchymine.com") {
    const sheet = screen.getByRole("link", { name: /partner worksheet/i });
    expect(sheet).toHaveAttribute("download");
    expect(sheet).toHaveAttribute("href", "/partner-worksheet.pdf");
  } else {
    expect(screen.queryByRole("link", { name: /partner worksheet/i })).toBeNull();
  }
  fireEvent.change(screen.getByLabelText("Channel"), { target: { value: "social" } });
  expect(screen.queryByRole("link", { name: /worksheet/i })).toBeNull();
  expect(screen.getByRole("link", { name: /social image/ })).toHaveAttribute("href", "/share.png");
  expect(writeText).not.toHaveBeenCalled();
});

it("only copies public catalog links with the selected channel, even when report data is unavailable", async () => {
  render(<CampaignKit data={null} />);
  expect(writeText).not.toHaveBeenCalled();
  for (const guide of guides) {
    fireEvent.change(screen.getByLabelText("Exercise"), { target: { value: guide.slug } });
    for (const channel of ["partner", "newsletter", "referral", "social"]) {
      fireEvent.change(screen.getByLabelText("Channel"), { target: { value: channel } });
      expect(screen.queryByText("Link copied.")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Copy link only" }));
      await screen.findByText("Link copied.");
      expect(writeText).toHaveBeenLastCalledWith(
        siteOrigin + "/guides/" + guide.slug + "?via=" + channel,
      );
    }
  }
});

it("keeps event totals scoped to a channel and independent of the selected guide", async () => {
  render(<CampaignKit data={data} />);
  expect(screen.getByText("Partner activity over 7 days")).toBeVisible();
  const stat = (label: string) => within(screen.getByText(label).parentElement!);
  expect(stat("Guide views").getByText("15")).toBeVisible();
  expect(stat("New plans").getByText("0")).toBeVisible();
  fireEvent.change(screen.getByLabelText("Exercise"), { target: { value: "creative-practice" } });
  expect(stat("Guide views").getByText("15")).toBeVisible();
  fireEvent.change(screen.getByLabelText("Channel"), { target: { value: "social" } });
  expect(stat("Guide views").getByText("0")).toBeVisible();
  expect(stat("New plans").getByText("9")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Copy draft" }));
  await screen.findByText(/Draft copied/);
  expect(writeText.mock.calls[0][0]).toContain("sketch one object");
  expect(writeText.mock.calls[0][0]).toContain("/guides/creative-practice?via=social");
  expect(writeText.mock.calls[0][0]).not.toMatch(/private|admin|#key|email=/);
});

it("leaves a selectable draft if clipboard access fails", async () => {
  writeText.mockRejectedValue(new Error("denied"));
  render(<CampaignKit data={null} />);
  fireEvent.click(screen.getByRole("button", { name: "Copy draft" }));
  await waitFor(() => expect(screen.getByRole("status", { name: "Draft copy status" })).toHaveTextContent("copy it manually"));
  expect(screen.getByText(/finding-your-purpose\?via=partner/)).toBeVisible();
});

it("writes a distinct draft per channel without copying the admin location or totals", async () => {
  render(<CampaignKit data={data} />);
  const formats = [
    ["partner", /next meeting/],
    ["newsletter", /Set a reminder/],
    ["referral", /No signup or reply needed/],
    ["social", /Try it free/],
  ] as const;
  for (const guide of guides) {
    fireEvent.change(screen.getByLabelText("Exercise"), { target: { value: guide.slug } });
    const versions = new Set<string>();
    for (const [channel, check] of formats) {
      fireEvent.change(screen.getByLabelText("Channel"), { target: { value: channel } });
      fireEvent.click(screen.getByRole("button", { name: "Copy draft" }));
      await screen.findByText(/Draft copied/);
      const draft = writeText.mock.calls[writeText.mock.calls.length - 1][0] as string;
      expect(draft).toMatch(check);
      expect(draft.endsWith(siteOrigin + "/guides/" + guide.slug + "?via=" + channel)).toBe(true);
      expect(draft).not.toMatch(/admin|#key|email=|registrations|2026-12|downloads/i);
      if (channel === "social") expect(draft.replace(siteOrigin, "https://alchymine.com").length).toBeLessThan(280);
      versions.add(draft.split(siteOrigin)[0]);
    }
    expect(versions.size).toBe(4);
  }
});

it("keeps a follow-up tally with its channel and clears it when switching channels", () => {
  render(<CampaignKit data={data} />);
  fireEvent.click(screen.getByText("Review the last two weeks"));
  const replies = screen.getByLabelText("Replied to the follow-up");
  fireEvent.change(replies, { target: { value: "6" } });
  const report = () => screen.getByLabelText("Decision record (plain text)") as HTMLTextAreaElement;
  expect(report().value).toContain("Replied to the follow-up: 6");
  fireEvent.change(screen.getByLabelText("Channel"), { target: { value: "referral" } });
  expect(report().value).toContain("Referral channel");
  expect(report().value).toContain("Replied to the follow-up: unknown");
  expect(report().value).not.toContain("Replied to the follow-up: 6");
  expect(writeText).not.toHaveBeenCalled();
});
