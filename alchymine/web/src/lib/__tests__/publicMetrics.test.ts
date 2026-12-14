import { capturePublicArrival, channelFor, countPublicEvent, countsEnabled, setCountsEnabled } from "../publicMetrics";

const originalFetch = global.fetch;
const origin = location.origin;
const fetchMock = jest.fn();

beforeEach(() => {
  localStorage.clear();
  history.replaceState(null, "", "/guides");
  fetchMock.mockReset().mockResolvedValue({});
  global.fetch = fetchMock;
  setCountsEnabled(true);
});

afterEach(() => {
  jest.restoreAllMocks();
  Reflect.deleteProperty(navigator, "doNotTrack");
  Reflect.deleteProperty(navigator, "globalPrivacyControl");
  setCountsEnabled(true);
  global.fetch = originalFetch;
});

it.each([
  ["", "", "direct"], ["", origin + "/admin", "direct"], ["", "https://www.google.ca/search?q=private", "search"],
  ["", "https://t.co/link", "social"], ["", "https://some-site.example/?q=private", "referral"],
  ["", "https://notgoogle.com", "referral"], ["", "malformed", "other"],
  ["?utm_source=NEWSLETTER", "", "newsletter"], ["?via=partner&utm_source=direct", "", "partner"],
  ["?via=alex%40example.com", "https://google.com", "other"],
])("maps to a broad channel only (%#)", (query, referrer, expected) => {
  expect(channelFor(query, referrer, origin)).toBe(expected);
});

it("sends only fixed categories with no identity, cookies, URL or referrer", () => {
  history.replaceState(null, "", "/purpose?invite=secret&via=partner#entry");
  countPublicEvent("purpose_start");
  history.replaceState(null, "", "/pricing");
  countPublicEvent("pricing_view");
  expect(fetchMock).toHaveBeenCalledTimes(2);
  for (const [i, event] of ["purpose_start", "pricing_view"].entries()) {
    const [endpoint, options] = fetchMock.mock.calls[i];
    expect(endpoint).toMatch(/\/api\/v1\/growth\/event$/);
    expect(options).toEqual({
      method: "POST", credentials: "omit", referrerPolicy: "no-referrer", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ event, channel: "partner" }), keepalive: true, cache: "no-store", mode: "cors",
    });
  }
  expect(localStorage.length).toBe(0);
});

it("keeps a planner referral in memory across routes without creating a page view", () => {
  history.replaceState(null, "", "/purpose?via=referral&private=omit");
  capturePublicArrival();
  expect(localStorage.length).toBe(0);
  expect(fetchMock).not.toHaveBeenCalled();
  history.replaceState(null, "", "/pricing");
  countPublicEvent("pricing_view");
  expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ event: "pricing_view", channel: "referral" });
});

it("follows an opt-in in another tab and discards channels received while opted out", () => {
  setCountsEnabled(false);
  history.replaceState(null, "", "/purpose?via=partner");
  capturePublicArrival();
  history.replaceState(null, "", "/pricing");
  localStorage.removeItem("alchymine.public-counts.off");
  countPublicEvent("pricing_view");
  expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ event: "pricing_view", channel: "direct" });
});

it("does not accept new event names or treat a failed count as a task failure", () => {
  // @ts-expect-error Test the runtime guard as well as the static type.
  countPublicEvent("free-form notes");
  expect(fetchMock).not.toHaveBeenCalled();
  fetchMock.mockRejectedValueOnce(new Error()).mockImplementationOnce(() => { throw new Error(); });
  expect(() => countPublicEvent("guide_view")).not.toThrow();
  expect(() => countPublicEvent("purpose_start")).not.toThrow();
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it.each([["doNotTrack", "1"], ["globalPrivacyControl", true]])("honours %s even after opting back in", (key, value) => {
  Object.defineProperty(navigator, key, { value, configurable: true });
  setCountsEnabled(true);
  expect(countsEnabled()).toBe(false);
  countPublicEvent("landing_view");
  expect(fetchMock).not.toHaveBeenCalled();
});

it("goes quiet on opt-out, re-reads storage between tabs and handles denied storage", () => {
  expect(setCountsEnabled(false)).toBe(true);
  countPublicEvent("guide_view");
  expect(fetchMock).not.toHaveBeenCalled();
  expect(setCountsEnabled(true)).toBe(true);
  localStorage.setItem("alchymine.public-counts.off", "1");
  expect(countsEnabled()).toBe(false);
  localStorage.clear();
  jest.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("denied"); });
  countPublicEvent("guide_view");
  expect(fetchMock).not.toHaveBeenCalled();
  jest.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("denied"); });
  expect(setCountsEnabled(false)).toBe(false);
  expect(countsEnabled()).toBe(false);
});
