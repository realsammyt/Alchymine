const { test: base, expect } = require("@playwright/test");
const { AxeBuilder } = require("@axe-core/playwright");
const { readFile } = require("node:fs/promises");

const guide = "/guides/career-change-experiment";
const pages = [
  "/", "/purpose", "/guides", "/guides/finding-your-purpose", guide,
  "/guides/creative-practice", "/guides/after-a-big-change", "/guides/too-many-interests",
  "/guides/help-without-burning-out", "/about", "/pricing", "/privacy", "/blueprint-example",
];
const site = "https://alchymine.com";
const privateText = "Synthetic notebook entry 340";

// Run against the built frontend. The API is stubbed before the first visit.
// Any request to an outside service or unexpected API fails the test.
const test = base.extend({
  traffic: [async ({ page, context, baseURL }, use) => {
    const requests = { counts: [], invitations: [], feedback: [] };
    const errors = [];
    await context.addCookies([{ name: "test_cookie", value: "private", url: baseURL }]);
    await context.addInitScript(() => {
      Object.defineProperty(navigator, "share", {
        value: async data => { window.lastShare = data; },
      });
    });
    page.on("pageerror", error => errors.push(error.message));
    await context.route("**/*", async route => {
      const req = route.request();
      const { origin, pathname } = new URL(req.url());
      if (origin !== baseURL || (req.postData() || "").includes(privateText)) {
        errors.push("Unexpected network request to " + pathname);
        return route.abort();
      }
      if (!pathname.startsWith("/api/v1/")) return route.continue();
      if (pathname === "/api/v1/auth/refresh/session" && req.method() === "GET") {
        return route.fulfill({ contentType: "application/json", body: "null" });
      }
      const headers = await req.allHeaders();
      if (headers.cookie || headers.authorization || headers.referer || req.method() !== "POST") {
        errors.push("Unexpected public request credentials, referrer or method at " + pathname);
      }
      if (pathname === "/api/v1/growth/event") {
        requests.counts.push(req.postDataJSON());
        return route.fulfill({ status: 204 });
      }
      if (pathname === "/api/v1/auth/waitlist") {
        requests.invitations.push(req.postDataJSON());
        return route.fulfill({ json: { message: "Request received", already_registered: false } });
      }
      if (pathname === "/api/v1/feedback") {
        requests.feedback.push(req.postDataJSON());
        return route.fulfill({ status: 201, json: { id: 1, message: "Received" } });
      }
      errors.push("Unexpected API call " + pathname);
      return route.abort();
    });
    await use(requests);
    for (const payload of requests.counts) {
      expect(Object.keys(payload).sort()).toEqual(["channel", "event"]);
    }
    expect(errors).toEqual([]);
  }, { auto: true }],
});

async function fits(page) {
  await page.evaluate(() => document.fonts.ready);
  const widths = await page.evaluate(() => {
    const root = document.documentElement;
    return [root.clientWidth, root.scrollWidth];
  });
  expect(widths[1], page.url() + " should fit at " + widths[0] + "px").toBe(widths[0]);
}

async function accessibility(page) {
  await fits(page);
  const result = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  const findings = result.violations.map(({ id, nodes }) => ({
    id, locations: nodes.slice(0, 4).map(n => n.target), reason: nodes[0].failureSummary,
  }));
  expect.soft(findings, page.url()).toEqual([]);
}

test("only public content appears in the sitemap, with clean canonicals in server HTML", async ({ request }) => {
  const map = await (await request.get("/sitemap.xml")).text();
  const urls = Array.from(map.matchAll(/<loc>([^<]+)<\/loc>/g), m => m[1]);
  expect(urls.sort()).toEqual(pages.map(path => site + path).sort());
  expect(await (await request.get("/robots.txt")).text()).toContain("Sitemap: " + site + "/sitemap.xml");
  for (const path of pages) {
    const response = await request.get(path + "?via=social&one_time=private");
    expect(response.status(), path).toBe(200);
    expect(response.headers()["referrer-policy"]).toBe("no-referrer");
    const html = await response.text();
    const canonical = html.match(/rel="canonical" href="([^"]+)"/)?.[1];
    expect(new URL(canonical).href, path).toEqual(site + path);
    expect(html.includes('property="og:image" content="' + site + '/share.png"'), path).toBe(true);
    expect(html.includes('name="robots" content="index, follow"'), path).toBe(true);
    expect(/<h1\b/.test(html), path).toBe(true);
    if (path.startsWith("/guides/")) {
      const ldMatch = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
      expect(ldMatch, path + " JSON-LD").toBeTruthy();
      const ld = JSON.parse(ldMatch[1]);
      const article = ld["@graph"]?.find(node => node["@type"] === "Article");
      const crumbs = ld["@graph"]?.find(node => node["@type"] === "BreadcrumbList");
      expect(article?.url, path).toBe(site + path);
      expect(article?.image, path).toBe(site + "/share.png");
      expect(crumbs?.itemListElement?.at(-1)?.item, path).toBe(site + path);
    }
  }
  for (const path of ["/signup", "/login", "/dashboard", "/admin/growth", "/journey"]) {
    const html = await (await request.get(path)).text();
    expect(html.includes('name="robots" content="noindex, nofollow"'), path).toBe(true);
  }
});

test("readers can print the worksheet or read it online without being counted as partners", async ({ page, request }) => {
  await page.goto("/guides");
  await page.getByText("Read the five-minute worksheet here").click();
  await expect(page.getByRole("heading", { name: "One thing worth trying" })).toBeVisible();
  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: /one-page worksheet/ }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("purpose-worksheet.pdf");
  const bytes = (await readFile(await file.path())).toString("latin1");
  expect(bytes.startsWith("%PDF-")).toBe(true);
  expect(bytes).toContain(site + "/purpose");
  expect(bytes).not.toContain("via=partner");
  const sheet = await request.get("/partner-worksheet.pdf");
  expect(sheet.status()).toBe(200);
  expect(sheet.headers()["content-type"]).toContain("application/pdf");
  expect((await sheet.body()).toString("latin1")).toContain(site + "/purpose?via=partner");
});

test("a shared guide becomes a private plan with an optional device copy", async ({ page, traffic }) => {
  const button = name => page.getByRole("button", { name, exact: true });
  await page.goto(guide + "?via=partner&one_time=private");
  await expect.poll(() => traffic.counts.length).toBe(1);
  await button("Share this guide").click();
  expect(await page.evaluate(() => window.lastShare)).toEqual({
    title: "Alchymine", url: site + guide + "?via=referral",
  });
  await page.getByRole("link", { name: "Try this in my planner" }).click();
  await expect(page.getByLabel("One action")).toHaveValue(/three-step guide/);
  await page.getByLabel("One action").fill(privateText);
  await button("Start my experiment").click();
  await expect(button("Check in")).toBeVisible();
  await expect.poll(() => traffic.counts).toContainEqual({ event: "plan_created", channel: "partner" });
  await accessibility(page);
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(privateText);
  await button("Share the free exercise").click();
  expect(await page.evaluate(() => window.lastShare)).toEqual({
    title: "Alchymine", url: site + "/purpose?via=referral",
  });
  for (const [label, containsNotes] of [["Download plan and notes", true], ["Add review to calendar", false]]) {
    const file = page.waitForEvent("download");
    await button(label).click();
    const data = await readFile(await (await file).path(), "utf8");
    expect(data.includes(privateText)).toBe(containsNotes);
    if (!containsNotes) {
      expect(data).toContain("BEGIN:VCALENDAR");
      expect(data).toMatch(/\r\nUID:[0-9a-f]{32}\r\n/);
    }
  }
  await button("Keep in this browser").click();
  await expect(page.getByText("Saved in this browser.")).toBeVisible();
  await page.goto("/guides/creative-practice");
  await page.getByRole("link", { name: "Try this in my planner" }).click();
  await button("Open my path").click();
  await expect(page.getByText(privateText, { exact: true })).toBeVisible();
  await button("Clear my path").click();
  await button("Permanently clear path").click();
  await expect(page.getByText("Choose one value")).toBeVisible();
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(privateText);
  expect(traffic.invitations).toEqual([]);
});

test("a guest reviews two experiments, finds a thread and carries the path to another browser", async ({ page, browser, baseURL }) => {
  const button = name => page.getByRole("button", { name, exact: true });
  const checkIn = async note => {
    await button("Check in").click();
    await page.getByText("I tried it", { exact: true }).click();
    await page.getByText("More energy", { exact: true }).click();
    await page.getByLabel("What did you notice?").fill(note);
    await button("Save check-in").click();
  };
  const finish = async learning => {
    await button("Review experiment").click();
    await page.getByLabel("What did you learn?").fill(learning);
    await page.getByText("Keep going", { exact: true }).click();
    await button("Finish review").click();
  };
  await page.goto("/purpose");
  await page.getByText("Start from an example").click();
  await accessibility(page);
  await button("How can I help without wearing myself out?").click();
  await button("Start my experiment").click();
  await checkIn("First note.");
  await finish(privateText);
  await expect(button("Look across my experiments")).toHaveCount(0);
  await button("Plan another week").click();
  await page.getByText("Bring someone in").click();
  await expect(page.getByLabel("One action")).toHaveValue(/Invite someone to join me/);
  await accessibility(page);
  await button("Start my experiment").click();
  await checkIn("Private check-in note.");
  const unprinted = [page.getByText("Private check-in note."), page.getByRole("heading", { name: "Past experiments" })];
  for (const item of unprinted) await expect(item).toBeVisible();
  await page.evaluate(() => { window.print = () => { window.printed = true; }; });
  await button("Print this page").click();
  expect(await page.evaluate(() => window.printed)).toBe(true);
  // One sheet, with none of the controls or the invitation form.
  await page.emulateMedia({ media: "print" });
  await expect(page.getByText("What I noticed")).toBeVisible();
  await expect(page.getByText("Take it with you")).toBeHidden();
  for (const item of unprinted) await expect(item).toBeHidden();
  const sheet = await page.pdf({ format: "A4" });
  expect(sheet.toString("latin1").match(/\/Type\s*\/Page\b/g)).toHaveLength(1);
  await page.emulateMedia({ media: null });
  await finish("Company helped.");
  await button("Look across my experiments").click();
  await expect(page.getByText("Care in 2 of 2")).toBeVisible();
  await accessibility(page);
  await button("Back to my path").click();
  const download = page.waitForEvent("download");
  await button("Save a copy to open later").click();
  const saved = await (await download).path();

  const elsewhere = await browser.newContext({ baseURL, viewport: { width: 320, height: 800 } });
  try {
    await elsewhere.route("**/api/v1/**", route => route.fulfill({ contentType: "application/json", body: "null" }));
    const other = await elsewhere.newPage();
    await other.goto("/purpose");
    await other.getByLabel("Open a copy I saved").setInputFiles(saved);
    await expect(other.getByText("Company helped.")).toBeVisible();
    await expect(other.getByRole("button", { name: "Keep in this browser" })).toBeVisible();
    expect(await other.evaluate(() => JSON.stringify(localStorage))).not.toContain(privateText);
    // Bringing a copy back to a device with a path asks before replacing it.
    await other.getByRole("button", { name: "Keep in this browser" }).click();
    await other.getByLabel("Open a copy I saved").setInputFiles(saved);
    await expect(other.getByRole("heading", { level: 1 })).toBeFocused();
    await accessibility(other);
    await other.getByRole("button", { name: "Replace my path" }).click();
    await expect(other.getByText("Your copy is open.")).toBeVisible();
  } finally {
    await elsewhere.close();
  }
});

test("a guide counts one guest article view and skips signed-in previews", async ({ page, traffic }) => {
  await page.goto("/guides?via=partner");
  await page.getByRole("link", { name: /Test a career change/ }).click();
  await expect.poll(() => traffic.counts).toEqual([{ event: "guide_view", channel: "partner" }]);
  await page.route("**/api/v1/auth/refresh/session", route => route.fulfill({
    json: { id: "reviewer", email: "reviewer@example.com", is_admin: true, version: 1 },
  }));
  await page.goto("/pricing?via=social");
  await expect(page.getByRole("heading", { name: "You have an account" })).toBeVisible();
  await expect(page.getByRole("radio")).toHaveCount(0);
  await accessibility(page);
  await page.goto(guide);
  await expect(page.getByRole("link", { name: "Dashboard" })).toBeVisible();
  await accessibility(page);
  expect(traffic.counts).toEqual([{ event: "guide_view", channel: "partner" }]);
});

test("members can stop after 20 answers and take a private result without profile details", async ({ page, traffic }) => {
  await page.setViewportSize({ width: 320, height: 780 });
  await page.route("**/api/v1/auth/refresh/session", route => route.fulfill({
    json: { id: "member", email: "member@example.com", is_admin: false, version: 1 },
  }));
  await page.route("**/api/v1/profile/member", route => {
    expect(route.request().method()).toBe("GET");
    return route.fulfill({ json: { id: "member", intake: null } });
  });
  const summaries = [];
  await page.route("**/api/v1/assessment/summary", route => {
    const request = route.request();
    expect(request.method()).toBe("POST");
    const { responses } = request.postDataJSON();
    summaries.push(responses);
    return route.fulfill({ json: {
      big_five: { openness: 50, conscientiousness: 50, extraversion: 50, agreeableness: 50, neuroticism: 50 },
      creative_strengths: [], attachment_style: null, risk_tolerance: null,
      perspective: null, next_step: "purpose",
    } });
  });
  const heading = n => page.getByRole("heading", { name: new RegExp("Question " + n + " of 67") });
  const button = name => page.getByRole("button", { name });
  await page.goto("/discover/assessment");
  await expect(heading(1)).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Quick navigation" })).toHaveCount(0);
  await accessibility(page);
  await button(/^Agree$/).press("Space");
  await expect(heading(2)).toBeFocused();
  await button("Previous").click();
  await expect(button(/^Agree$/)).toHaveAttribute("aria-pressed", "true");
  for (let n = 1; n <= 20; n++) {
    await expect(heading(n)).toBeVisible();
    await button("Neutral").click();
  }
  await expect(button("See my free summary")).toBeVisible();
  expect(summaries).toEqual([]);
  await button("See my free summary").click();
  await expect(page.getByRole("heading", { name: "Your free summary" })).toBeFocused();
  expect(summaries).toHaveLength(1);
  expect(Object.keys(summaries[0])).toHaveLength(20);
  expect(summaries[0].bf_e1).toBe(3);
  await expect(button(/Save my answers|Generate full report/)).toHaveCount(0);
  await expect(page.getByText("More patterns")).toHaveCount(0);
  await accessibility(page);
  const download = page.waitForEvent("download");
  await button("Download my summary").click();
  const copy = await readFile(await (await download).path(), "utf8");
  expect(copy).toContain("Openness");
  expect(copy).toContain("One idea to try");
  expect(copy).not.toMatch(/bf_e1|member@example.com/);
  await button(/Continue with 47/).click();
  await expect(heading(21)).toBeFocused();
  await button("Summary so far").click();
  await button("Show another idea").click();
  const selected = await page.getByText(/After a busy moment/).innerText();
  const updatedDownload = page.waitForEvent("download");
  await button("Download my summary").click();
  expect(await readFile(await (await updatedDownload).path(), "utf8")).toContain(selected);
  const requests = [];
  await page.route("**/api/v1/purpose", route => {
    requests.push(route.request().method());
    return route.fulfill({ json: { user_id: "member", revision: null, path: null } });
  });
  await page.getByRole("link", { name: "Start a purpose experiment" }).click();
  await expect(page.getByLabel("One action")).toHaveValue(selected);
  await expect(page).toHaveURL(/\/purpose$/);
  await expect(button("Save to my account")).toBeVisible();
  expect(requests).toEqual(["GET"]);
  await accessibility(page);
  expect(traffic.counts).toEqual([]);
});

test("the fictional Blueprint leads into a free editable teaching exercise", async ({ page, traffic }, testInfo) => {
  await page.goto("/pricing");
  await page.getByRole("link", { name: /read a fictional Blueprint example/i }).click();
  await expect(page).toHaveURL(/\/blueprint-example$/);
  await expect(page.getByRole("note")).toContainText("Sam is fictional");
  await expect(page.getByRole("heading", { name: "Sam’s decision" })).toBeVisible();
  await expect(page.locator("article input, article form")).toHaveCount(0);
  expect(traffic.invitations).toEqual([]);
  await page.evaluate(() => document.fonts.ready);
  for (const format of ["Letter", "A4"]) {
    const bytes = await page.pdf({ format, path: testInfo.outputPath("sample-" + format + ".pdf") });
    // Chromium emits one uncompressed page dictionary per sheet.
    const count = bytes.toString("latin1").match(/\/Type\s*\/Page\b/g)?.length;
    expect(count, format + " print length").toBe(2);
  }
  await page.getByRole("link", { name: "Try the teaching experiment" }).click();
  await expect(page.getByLabel("One action")).toHaveValue(/three-step guide/);
  expect(traffic.invitations).toEqual([]);
});

test("a visitor can select an offer without paying and can disable public counts", async ({ page, traffic }) => {
  await page.goto("/pricing?via=social");
  await expect.poll(() => traffic.counts).toContainEqual({ event: "pricing_view", channel: "social" });
  await page.getByRole("radio", { name: "Alchymine Pro" }).check();
  await expect(page.getByRole("radio", { name: "Alchymine Pro" })).toHaveAccessibleDescription(/\$11 per month or \$111 a year/);
  await expect(page.getByText(/keep your first choice/)).toBeVisible();
  const email = "test340@example.com";
  await page.getByLabel("Email address for waitlist").fill(email);
  await page.getByRole("button", { name: "Request invitation" }).click();
  await expect(page.getByText(/Request received/)).toBeVisible();
  expect(traffic.invitations).toEqual([{ email, interest: "pro" }]);
  await expect.poll(() => traffic.counts).toContainEqual({ event: "waitlist_submit", channel: "social" });
  await page.goto("/privacy#counts");
  await page.getByRole("button", { name: "Turn counts off" }).click();
  const count = traffic.counts.length;
  await page.goto("/");
  await expect(page.getByRole("link", { name: "Explore my purpose" })).toBeVisible();
  await page.goto("/privacy#counts");
  await expect(page.getByRole("button", { name: "Turn counts on" })).toBeVisible();
  expect(traffic.counts).toHaveLength(count);
});

test("a shared browser offers a second guest a separate session without exposing an earlier plan", async ({ page }) => {
  await page.goto(guide);
  await page.getByRole("link", { name: "Try this in my planner" }).click();
  await page.getByLabel("One action").fill(privateText);
  await page.getByRole("button", { name: "Start my experiment" }).click();
  await page.getByRole("button", { name: "Keep in this browser" }).click();
  await expect(page.getByText("Saved in this browser.")).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Start a separate plan" }).click();
  await expect(page.getByText("Choose one value")).toBeVisible();
  await expect(page.getByText(privateText)).toHaveCount(0);
  await accessibility(page);
  await page.reload();
  await page.getByRole("button", { name: "Open my path" }).click();
  await expect(page.getByText(privateText, { exact: true })).toBeVisible();
});

test("feedback preserves keyboard focus and privacy requests omit identity and page details", async ({ page, traffic }) => {
  await page.setViewportSize({ width: 320, height: 660 });
  await page.goto("/about?token=omit");
  const open = page.getByRole("button", { name: "Share feedback" });
  await open.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await accessibility(page);
  await page.keyboard.press("Escape");
  await expect(open).toBeFocused();
  await open.click();
  await dialog.getByLabel("Message").fill("A useful exercise");
  await dialog.getByRole("button", { name: "Send feedback" }).click();
  await expect(dialog.getByText("Thank you")).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(open).toBeFocused();
  await page.goto("/privacy?token=omit#request");
  await page.getByLabel("What do you need?").selectOption("remove");
  await page.getByLabel("Contact email").fill("demo@example.com");
  await page.getByRole("button", { name: "Send request" }).click();
  await expect(page.getByText(/Request received/)).toBeVisible();
  expect(traffic.feedback).toEqual([
    { category: "general", message: "A useful exercise" },
    { category: "other", message: "Privacy request: remove my email from the invitation waitlist.", email: "demo@example.com" },
  ]);
});

test("public screens fit a phone and expose accessible controls", async ({ page }) => {
  test.setTimeout(120_000);
  for (const path of ["/", "/guides", guide, "/purpose", "/about", "/pricing", "/privacy", "/blueprint-example"]) {
    await page.setViewportSize({ width: 320, height: 820 });
    await page.goto(path);
    if (path === "/purpose") await expect(page.getByText("Choose one value")).toBeVisible();
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await accessibility(page);
    await page.setViewportSize({ width: 375, height: 800 });
    await fits(page);
    await page.setViewportSize({ width: 1366, height: 840 });
    await fits(page);
  }
});

test("the owner can review a pilot on a phone without member overlays or public events", async ({ page, traffic }) => {
  // Keep the rest of the outbound guard in place. Only the following two
  // read-only requests can supply an administrator and their aggregate view.
  await page.route("**/api/v1/auth/refresh/session", async route => {
    expect(route.request().method()).toBe("GET");
    await route.fulfill({ json: {
      id: "11111111-2222-4333-8444-555555555555",
      email: "test-admin@example.org", is_admin: true,
      version: 1, created_at: "2026-11-10T00:00:00Z",
    } });
  });
  await page.route("**/api/v1/admin/growth?days=30", async route => {
    expect(route.request().method()).toBe("GET");
    await route.fulfill({ json: {
      days: 30, start_day: "2026-11-15", end_day: "2026-12-14",
      registrations: 3, saved_paths: 1,
      waitlist: { total: 0, pending: 0, invited: 0, registered: 0, pending_backlog: 0,
        by_interest: { beta: 0, blueprint: 0, pro: 0, founding: 0 } },
      events: [
        { day: "2026-12-07", channel: "partner", event: "plan_created", count: 6 },
        { day: "2026-12-14", channel: "partner", event: "plan_created", count: 30 },
      ],
    } });
  });
  await page.goto("/admin/growth");
  await expect(page.getByRole("heading", { name: "New accounts" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Admin" })).toHaveCount(1);
  await expect(page.getByRole("button", { name: /Open feedback form|Open chat/i })).toHaveCount(0);
  await page.getByText("Review the last two weeks", { exact: true }).click();
  const record = page.getByLabel("Decision record (plain text)", { exact: true });
  const tried = page.getByLabel("Tried the action", { exact: true });
  await page.getByLabel("Replied to the follow-up", { exact: true }).fill("5");
  await tried.fill("7");
  await expect(tried).toHaveAttribute("aria-invalid", "true");
  await tried.fill("0");
  expect(await record.inputValue()).toContain("Tried the action: 0");
  expect(await record.inputValue()).toContain("New plans: 0 to 6 (+6)");
  await accessibility(page);
  for (const width of [320, 375, 1366]) {
    await page.setViewportSize({ width, height: 810 });
    await fits(page);
    await record.click({ position: { x: 8, y: 10 } });
    await expect(record).toBeFocused();
    await expect(page.getByRole("link", { name: "Back to app" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
  }
  await page.getByLabel("Channel", { exact: true }).selectOption("newsletter");
  await expect(tried).toHaveValue("");
  expect(await record.inputValue()).toContain("Tried the action: unknown");
  expect(traffic.counts).toEqual([]);
});
