import { adminGetUsage } from "@/lib/api";
import {
  breakEven,
  gateState,
  humanize,
  parseDollars,
  share,
  usd,
} from "@/lib/adminUsage";

describe("usd", () => {
  it("rounds spend up to the cent like the server, and what's left down", () => {
    expect(usd(0)).toBe("$0.00");
    expect(usd(1)).toBe("$0.01");
    expect(usd(10_000)).toBe("$0.01");
    expect(usd(10_001)).toBe("$0.02");
    expect(usd(15_000_000)).toBe("$15.00");
    expect(usd(1_234_567_890)).toBe("$1,234.57");
    expect(usd(10_001, "down")).toBe("$0.01");
    expect(usd(9_999, "down")).toBe("$0.00");
  });
});

describe("share", () => {
  it("truncates so it never claims a threshold that wasn't crossed", () => {
    expect(share(7_996, 10_000)).toBe("79.9%");
    expect(share(8_000, 10_000)).toBe("80.0%");
    expect(share(57, 100)).toBe("57.0%");
    expect(share(12_345, 10_000)).toBe("123.4%");
  });

  it("keeps some from reading as none, and has no answer for a zero whole", () => {
    expect(share(1, 1_000_000)).toBe("<0.1%");
    expect(share(0, 10)).toBe("0.0%");
    expect(share(5, 0)).toBeNull();
    expect(share(0, 0)).toBeNull();
  });
});

describe("gateState", () => {
  it("matches the server: met is blocked, zero blocks everything, 80% is near", () => {
    expect(gateState(0, 0)).toBe("closed");
    expect(gateState(5, -1)).toBe("closed");
    expect(gateState(100, 100)).toBe("reached");
    expect(gateState(101, 100)).toBe("reached");
    expect(gateState(80, 100)).toBe("near");
    expect(gateState(79, 100)).toBe("clear");
    expect(gateState(0, 100)).toBe("clear");
  });
});

it("humanizes surface and plan ids", () => {
  expect(humanize("report_narrative")).toBe("Report narrative");
  expect(humanize("pro")).toBe("Pro");
});

describe("parseDollars", () => {
  it("reads blank as $0 and plain amounts as whole cents", () => {
    expect(parseDollars("")).toBe(0);
    expect(parseDollars("   ")).toBe(0);
    expect(parseDollars("1")).toBe(100);
    expect(parseDollars("1.")).toBe(100);
    expect(parseDollars("0.29")).toBe(29);
    expect(parseDollars(".5")).toBe(50);
    expect(parseDollars(" 12.34 ")).toBe(1234);
  });

  it("refuses anything it would have to guess at", () => {
    for (const bad of ["-1", "abc", "1.234", "1,000", "$5", "1e3", "."]) {
      expect(parseDollars(bad)).toBeNull();
    }
  });
});

describe("breakEven", () => {
  it("counts whole sales a month, rounded up, with the annual spread", () => {
    expect(breakEven(3_000, 10_000, 1)).toEqual({ kind: "sales", perMonth: 4, spread: 4 });
    expect(breakEven(10_000, 10_000, 12)).toEqual({ kind: "sales", perMonth: 1, spread: 12 });
  });

  it("names the cases where there is no meaningful number", () => {
    expect(breakEven(-1, 10_000, 1)).toEqual({ kind: "loss" });
    expect(breakEven(-1, 0, 1)).toEqual({ kind: "loss" });
    expect(breakEven(0, 10_000, 1)).toEqual({ kind: "nothing-left" });
    expect(breakEven(0, 0, 1)).toEqual({ kind: "flat" });
    expect(breakEven(500, 0, 1)).toEqual({ kind: "first-sale" });
  });
});

describe("adminGetUsage", () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
  });

  it("asks for the top accounts, uncached", async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ as_of: "x" }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    await expect(adminGetUsage(5)).resolves.toEqual({ as_of: "x" });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toMatch(/\/api\/v1\/admin\/usage\?top=5$/);
    expect(init).toMatchObject({ cache: "no-store", credentials: "include" });
  });
});
