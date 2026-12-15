import {
  adminDeleteWaitlistEntry,
  openCheckoutSandbox,
  ApiError,
  createReport,
  deletePurpose,
  forgotPassword,
  friendlyAuthError,
  getMe,
  getPurpose,
  getPurposeSummary,
  getReport,
  getSession,
  IntakePayload,
  loginUser,
  logoutUser,
  registerUser,
  resetPassword,
  savePurpose,
  submitFeedback,
} from "@/lib/api";
import { PlanGateError } from "@/lib/planGate";
import type { PurposePath } from "@/lib/purpose";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function mockResponse(status: number, body: unknown): Response {
  const res = {
    status,
    ok: status >= 200 && status < 300,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
  return {
    ...res,
    clone: () => res as unknown as Response,
  } as unknown as Response;
}

const SAMPLE_PATH: PurposePath = {
  experiments: [
    {
      start_day: "2026-12-01",
      review_day: "2026-12-14",
      minutes: 15,
      strength: "listening",
      value: "honesty",
      audience: "a friend",
      moment: "coffee chat",
      direction: "show up without rushing",
      action: "ask one open question",
      cue: "after lunch",
      fallback: "send a quick note",
      signal: "felt present",
      checkins: [],
      review: null,
    },
  ],
};

const INTAKE: IntakePayload = {
  full_name: "Maria Elena Vasquez",
  birth_date: "1992-03-15",
  intention: "purpose",
  assessment_responses: {},
};

const UPGRADE_DETAIL = {
  code: "plan_upgrade_required",
  message: "Full reports are part of a paid plan. Upgrade to generate yours.",
  retry_at: null,
  meter: null,
  plan: "free",
  upgrade_url: "/pricing",
};

const ALLOWANCE_DETAIL = {
  code: "plan_allowance_reached",
  message: "You've used this month's included reports. Upgrade to keep going.",
  retry_at: "2026-09-01T00:00:00+00:00",
  meter: "spend_micros_monthly",
  plan: "pro",
  upgrade_url: "/pricing",
};

const realFetch = global.fetch;
const localStorageDescriptor = Object.getOwnPropertyDescriptor(
  window,
  "localStorage",
);

function restoreLocalStorage() {
  if (localStorageDescriptor) {
    Object.defineProperty(window, "localStorage", localStorageDescriptor);
  }
}

beforeEach(() => {
  restoreLocalStorage();
  window.localStorage.clear();
});

afterEach(() => {
  global.fetch = realFetch;
  restoreLocalStorage();
  jest.restoreAllMocks();
});

describe("api.ts cookie-only browser auth transport", () => {
  it.each(["https://checkout.stripe.com.invalid/c/pay/cs_test_id",
    "https://name@checkout.stripe.com/c/pay/cs_test_id",
    "https://checkout.stripe.com/c/pay/cs_live_id", "http://checkout.stripe.com/c/pay/cs_test_id"])(
    "refuses unexpected test checkout targets (%#)", async url => {
      global.fetch = jest.fn().mockResolvedValue(mockResponse(200, { url }));
      await expect(openCheckoutSandbox("attempt", new AbortController().signal)).rejects.toThrow(/verify/);
    }
  );
  it("accepts a hosted test URL and sends only the retry key", async () => {
    const url = "https://checkout.stripe.com/c/pay/cs_test_id#details";
    global.fetch = jest.fn().mockResolvedValue(mockResponse(200, { url }));
    await expect(openCheckoutSandbox("attempt", new AbortController().signal)).resolves.toBe(url);
    expect(global.fetch).toHaveBeenCalledWith(expect.stringContaining("/admin/checkout-sandbox"),
      expect.objectContaining({ method: "POST", body: JSON.stringify({ attempt: "attempt" }) }));
  });

  it.each([null, { detail: [{ input: "private" }] }, { detail: { message: "private" } }, { detail: " " }])(
    "keeps unrecognized validation data out of the displayed error (%#)",
    async body => {
      global.fetch = jest.fn().mockResolvedValue(mockResponse(422, body));
      await expect(getPurpose()).rejects.toMatchObject({ status: 422, message: "HTTP 422" });
    },
  );

  it("accepts an empty successful delete response without decoding JSON", async () => {
    const json = jest.fn().mockRejectedValue(new SyntaxError("empty"));
    global.fetch = jest.fn().mockResolvedValue({ ...mockResponse(204, null), json });
    await expect(adminDeleteWaitlistEntry(3)).resolves.toBeUndefined();
    expect(json).not.toHaveBeenCalled();
    expect(global.fetch).toHaveBeenCalledWith(expect.stringContaining("/admin/waitlist/3"),
      expect.objectContaining({ method: "DELETE", cache: "no-store", referrerPolicy: "no-referrer" }));
  });

  it("uses cookies for account data and omits them from anonymous feedback", async () => {
    window.localStorage.setItem("access_token", "stale-user-a-token");
    window.localStorage.setItem("refresh_token", "stale-user-a-refresh");

    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(
        mockResponse(200, { user_id: "user-b", revision: "rev-1", path: null }),
      )
      .mockResolvedValueOnce(mockResponse(201, { id: 7, message: "thanks" }));
    global.fetch = fetchMock as unknown as typeof fetch;

    await getPurpose();
    await submitFeedback({ message: "Helpful flow" });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][1].credentials).toBe("include");
    expect(fetchMock.mock.calls[1][1]).toMatchObject({
      credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer",
    });
    for (const [, init] of fetchMock.mock.calls as [string, RequestInit][]) {
      const headers = (init.headers ?? {}) as Record<string, string>;
      expect(headers.Authorization).toBeUndefined();
      expect(headers.authorization).toBeUndefined();
    }
  });

  it("refreshes using only the httpOnly cookie, clears legacy tokens, and never writes tokens to localStorage", async () => {
    window.localStorage.setItem("access_token", "stale-access");
    window.localStorage.setItem("refresh_token", "stale-refresh");
    window.localStorage.setItem("alchymine.guest-purpose.v1", '{"keep":true}');

    const setItemSpy = jest.spyOn(Storage.prototype, "setItem");

    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(mockResponse(401, { detail: "Token expired" }))
      .mockResolvedValueOnce(
        mockResponse(200, {
          access_token: "fresh-access-from-json",
          refresh_token: "fresh-refresh-from-json",
          token_type: "bearer",
        }),
      )
      .mockResolvedValueOnce(
        mockResponse(200, { user_id: "user-b", revision: "rev-2", path: null }),
      );
    global.fetch = fetchMock as unknown as typeof fetch;

    const snapshot = await getPurpose();
    expect(snapshot).toEqual({
      user_id: "user-b",
      revision: "rev-2",
      path: null,
    });

    // Legacy auth keys purged, unrelated guest storage preserved, zero writes.
    expect(window.localStorage.getItem("access_token")).toBeNull();
    expect(window.localStorage.getItem("refresh_token")).toBeNull();
    expect(window.localStorage.getItem("alchymine.guest-purpose.v1")).toBe(
      '{"keep":true}',
    );
    expect(setItemSpy).not.toHaveBeenCalled();

    // Refresh call sends {} with credentials: "include" and no legacy refresh_token.
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const [refreshUrl, refreshInit] = fetchMock.mock.calls[1] as [
      string,
      RequestInit,
    ];
    expect(refreshUrl).toMatch(/\/api\/v1\/auth\/refresh$/);
    expect(refreshInit.method).toBe("POST");
    expect(refreshInit.credentials).toBe("include");
    expect(refreshInit.body).toBe("{}");

    // Retried call uses cookies only (no Bearer header) and keeps cache: "no-store".
    const [retryUrl, retryInit] = fetchMock.mock.calls[2] as [
      string,
      RequestInit,
    ];
    expect(retryUrl).toMatch(/\/api\/v1\/purpose$/);
    expect(retryInit.credentials).toBe("include");
    expect(retryInit.cache).toBe("no-store");
    const retryHeaders = (retryInit.headers ?? {}) as Record<string, string>;
    expect(retryHeaders.Authorization).toBeUndefined();
  });

  it("works cleanly when localStorage is blocked during refresh", async () => {
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      get() {
        throw new DOMException("Storage blocked", "SecurityError");
      },
    });

    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(mockResponse(401, { detail: "Expired" }))
      .mockResolvedValueOnce(mockResponse(200, {}))
      .mockResolvedValueOnce(
        mockResponse(200, {
          id: "u1",
          email: "a@b.co",
          version: "2.0",
          created_at: "2026-01-01",
          is_admin: false,
        }),
      ) as unknown as typeof fetch;

    await expect(getMe()).resolves.toMatchObject({ id: "u1" });
  });

  it("surfaces the original 401 without redirecting or looping when refresh fails", async () => {
    window.localStorage.setItem("access_token", "stale-access");
    window.localStorage.setItem("refresh_token", "stale-refresh");
    const initialHref = window.location.href;

    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(
        mockResponse(401, { detail: "Could not validate credentials" }),
      )
      .mockResolvedValueOnce(
        mockResponse(401, { detail: "Refresh token expired" }),
      );
    global.fetch = fetchMock as unknown as typeof fetch;

    const err = await getMe().catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(401);
    expect(err.message).toBe("Could not validate credentials");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(window.localStorage.getItem("access_token")).toBeNull();
    expect(window.localStorage.getItem("refresh_token")).toBeNull();
    expect(window.location.href).toBe(initialHref);
  });

  it("does not loop refresh when the post-refresh retry also returns 401", async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(mockResponse(401, { detail: "Expired" }))
      .mockResolvedValueOnce(mockResponse(200, {}))
      .mockResolvedValueOnce(mockResponse(401, { detail: "User not found" }));
    global.fetch = fetchMock as unknown as typeof fetch;

    const err = await getMe().catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(401);
    expect(err.message).toBe("User not found");
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("coalesces simultaneous 401 refreshes into a single /auth/refresh request", async () => {
    const refreshDeferred = deferred<Response>();
    let refreshCount = 0;
    const attemptsByPath: Record<string, number> = {};

    const fetchMock = jest.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/auth/refresh")) {
        refreshCount += 1;
        return refreshDeferred.promise;
      }
      attemptsByPath[url] = (attemptsByPath[url] ?? 0) + 1;
      if (attemptsByPath[url] === 1) {
        return Promise.resolve(mockResponse(401, { detail: "Expired" }));
      }
      if (url.endsWith("/auth/me")) {
        return Promise.resolve(
          mockResponse(200, {
            id: "u1",
            email: "u1@example.com",
            version: "2.0",
            created_at: "2026-01-01",
            is_admin: false,
          }),
        );
      }
      if (url.endsWith("/purpose")) {
        return Promise.resolve(
          mockResponse(200, { user_id: "u1", revision: "r1", path: null }),
        );
      }
      return Promise.resolve(
        mockResponse(200, {
          user_id: "u1",
          has_path: false,
          review_due: false,
          next_review_day: null,
          checkin_count: 0,
          direction: null,
          action: null,
        }),
      );
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const p1 = getMe();
    const p2 = getPurpose();
    const p3 = getPurposeSummary();

    // Flush microtasks so all three hit 401 and enter refreshSession.
    await Promise.resolve();
    await Promise.resolve();
    expect(refreshCount).toBe(1);

    refreshDeferred.resolve(mockResponse(200, {}));
    const [me, snapshot, summary] = await Promise.all([p1, p2, p3]);

    expect(refreshCount).toBe(1);
    expect(me.id).toBe("u1");
    expect(snapshot.revision).toBe("r1");
    expect(summary.user_id).toBe("u1");

    // Once settled, a later 401 can initiate a fresh refresh.
    attemptsByPath["/api/v1/auth/me"] = 0;
    const secondRefresh = deferred<Response>();
    fetchMock.mockImplementationOnce(() =>
      Promise.resolve(mockResponse(401, { detail: "Expired again" })),
    );
    fetchMock.mockImplementationOnce(() => {
      refreshCount += 1;
      return secondRefresh.promise;
    });
    fetchMock.mockImplementationOnce(() =>
      Promise.resolve(
        mockResponse(200, {
          id: "u1",
          email: "u1@example.com",
          version: "2.0",
          created_at: "2026-01-01",
          is_admin: false,
        }),
      ),
    );
    const later = getMe();
    await Promise.resolve();
    await Promise.resolve();
    expect(refreshCount).toBe(2);
    secondRefresh.resolve(mockResponse(200, {}));
    await expect(later).resolves.toMatchObject({ id: "u1" });
  });

  it("preserves caller abort during coalesced refresh without aborting sibling requests", async () => {
    const refreshDeferred = deferred<Response>();
    const purposeRetries: string[] = [];
    let summaryCalls = 0;

    global.fetch = jest.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/auth/refresh")) {
        return refreshDeferred.promise;
      }
      if (url.endsWith("/purpose")) {
        purposeRetries.push(url);
        return Promise.resolve(mockResponse(401, { detail: "Expired" }));
      }
      summaryCalls += 1;
      if (summaryCalls === 1) {
        return Promise.resolve(mockResponse(401, { detail: "Expired" }));
      }
      return Promise.resolve(
        mockResponse(200, {
          user_id: "u1",
          has_path: true,
          review_due: false,
          next_review_day: "2026-12-14",
          checkin_count: 1,
          direction: "d",
          action: "a",
        }),
      );
    }) as unknown as typeof fetch;

    const c1 = new AbortController();
    const c2 = new AbortController();

    const p1 = getPurpose(c1.signal);
    const p2 = getPurposeSummary(c2.signal);

    await Promise.resolve();
    await Promise.resolve();

    // Abort caller 1 while the shared refresh is still pending.
    c1.abort();
    const err1 = await p1.catch((e) => e);
    expect(err1?.name).toBe("AbortError");

    // Shared refresh completes; caller 2 retries and succeeds, caller 1 does not retry.
    refreshDeferred.resolve(mockResponse(200, {}));
    await expect(p2).resolves.toMatchObject({ user_id: "u1", has_path: true });
    expect(purposeRetries).toHaveLength(1);
    expect(summaryCalls).toBe(2);
  });

  it("rejects immediately without fetching when given an already-aborted signal", async () => {
    const fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;

    const controller = new AbortController();
    controller.abort();

    const err = await getPurpose(controller.signal).catch((e) => e);
    expect(err?.name).toBe("AbortError");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("preserves caller abort during the post-refresh retry", async () => {
    const controller = new AbortController();
    let callNum = 0;

    global.fetch = jest.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      callNum += 1;
      if (callNum === 1) {
        return Promise.resolve(mockResponse(401, { detail: "Expired" }));
      }
      if (callNum === 2) {
        return Promise.resolve(mockResponse(200, {}));
      }
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("Aborted", "AbortError"));
        });
      });
    }) as unknown as typeof fetch;

    const promise = getPurpose(controller.signal);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    controller.abort();
    const err = await promise.catch((e) => e);
    expect(err?.name).toBe("AbortError");
    expect(err).not.toBeInstanceOf(ApiError);
  });

  it("preserves 409 Conflict from a failed retry instead of masking it as 401", async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(mockResponse(401, { detail: "Token expired" }))
      .mockResolvedValueOnce(mockResponse(200, {}))
      .mockResolvedValueOnce(
        mockResponse(409, { detail: "Purpose path revision conflict" }),
      ) as unknown as typeof fetch;

    const saveErr = await savePurpose("user-1", "rev-old", SAMPLE_PATH).catch(
      (e) => e,
    );
    expect(saveErr).toBeInstanceOf(ApiError);
    expect(saveErr.status).toBe(409);
    expect(saveErr.message).toBe("Purpose path revision conflict");

    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(mockResponse(401, { detail: "Token expired" }))
      .mockResolvedValueOnce(mockResponse(200, {}))
      .mockResolvedValueOnce(
        mockResponse(409, { detail: "Account mismatch" }),
      ) as unknown as typeof fetch;

    const deleteErr = await deletePurpose("user-1", "rev-old").catch((e) => e);
    expect(deleteErr).toBeInstanceOf(ApiError);
    expect(deleteErr.status).toBe(409);
    expect(deleteErr.message).toBe("Account mismatch");
  });

  it("preserves 402 and 429 PlanGateError from a failed retry", async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(mockResponse(401, { detail: "Expired" }))
      .mockResolvedValueOnce(mockResponse(200, {}))
      .mockResolvedValueOnce(
        mockResponse(402, { detail: UPGRADE_DETAIL }),
      ) as unknown as typeof fetch;

    const err402 = await createReport(INTAKE).catch((e) => e);
    expect(err402).toBeInstanceOf(PlanGateError);
    expect(err402.code).toBe("plan_upgrade_required");

    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(mockResponse(401, { detail: "Expired" }))
      .mockResolvedValueOnce(mockResponse(200, {}))
      .mockResolvedValueOnce(
        mockResponse(429, { detail: ALLOWANCE_DETAIL }),
      ) as unknown as typeof fetch;

    const err429 = await createReport(INTAKE).catch((e) => e);
    expect(err429).toBeInstanceOf(PlanGateError);
    expect(err429.code).toBe("plan_allowance_reached");
    expect(err429.retryAt).toEqual(new Date("2026-09-01T00:00:00+00:00"));
  });

  it("preserves 202 polling status and retry network errors after refresh", async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(mockResponse(401, { detail: "Expired" }))
      .mockResolvedValueOnce(mockResponse(200, {}))
      .mockResolvedValueOnce(
        mockResponse(202, { detail: "Still generating" }),
      ) as unknown as typeof fetch;

    const err202 = await getReport("rep-1").catch((e) => e);
    expect(err202).toBeInstanceOf(ApiError);
    expect(err202.status).toBe(202);
    expect(err202.message).toBe("Still generating");

    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(mockResponse(401, { detail: "Expired" }))
      .mockResolvedValueOnce(mockResponse(200, {}))
      .mockRejectedValueOnce(new TypeError("Failed to fetch")) as unknown as typeof fetch;

    const netErr = await getMe().catch((e) => e);
    expect(netErr).toBeInstanceOf(TypeError);
    expect(netErr.message).toBe("Failed to fetch");
  });

  it("does not trigger /auth/refresh on invalid login or non-session auth endpoints", async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(
        mockResponse(401, { detail: "Invalid email or password" }),
      )
      .mockResolvedValueOnce(mockResponse(401, { detail: "Unauthorized" }))
      .mockResolvedValueOnce(mockResponse(401, { detail: "Unauthorized" }))
      .mockResolvedValueOnce(mockResponse(401, { detail: "Unauthorized" }))
      .mockResolvedValueOnce(mockResponse(401, { detail: "Unauthorized" }));
    global.fetch = fetchMock as unknown as typeof fetch;

    const loginErr = await loginUser("a@b.co", "wrong").catch((e) => e);
    expect(loginErr).toBeInstanceOf(ApiError);
    expect(loginErr.status).toBe(401);
    expect(friendlyAuthError(loginErr, "login")).toBe(
      "Invalid email or password",
    );

    await expect(registerUser("a@b.co", "password123", "CODE")).rejects.toMatchObject({
      status: 401,
    });
    await expect(logoutUser()).rejects.toMatchObject({ status: 401 });
    await expect(forgotPassword("a@b.co")).rejects.toMatchObject({
      status: 401,
    });
    await expect(resetPassword("tok", "newpass123")).rejects.toMatchObject({
      status: 401,
    });

    // Exactly 5 requests — zero /auth/refresh calls.
    expect(fetchMock).toHaveBeenCalledTimes(5);
    const urls = fetchMock.mock.calls.map(([u]) => String(u));
    expect(urls.some((u) => u.includes("/auth/refresh"))).toBe(false);
  });

  it("does not retry a pre-logout request under a new session after logout runs during refresh", async () => {
    const refreshDeferred = deferred<Response>();
    let purposeCalls = 0;

    global.fetch = jest.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/auth/refresh")) {
        return refreshDeferred.promise;
      }
      if (url.endsWith("/auth/logout")) {
        return Promise.resolve(mockResponse(200, { message: "Logged out" }));
      }
      purposeCalls += 1;
      return Promise.resolve(mockResponse(401, { detail: "Expired" }));
    }) as unknown as typeof fetch;

    const pendingPurpose = getPurpose();
    await Promise.resolve();
    await Promise.resolve();

    await logoutUser();
    refreshDeferred.resolve(mockResponse(200, {}));

    const err = await pendingPurpose.catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(401);
    // Must not retry the pre-logout request after logout invalidated the epoch.
    expect(purposeCalls).toBe(1);
  });

  it("preserves TokenResponse return shape for loginUser/registerUser while purging legacy localStorage tokens", async () => {
    window.localStorage.setItem("access_token", "old-access");
    window.localStorage.setItem("refresh_token", "old-refresh");

    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(
        mockResponse(200, {
          access_token: "tok-a",
          refresh_token: "tok-r",
          token_type: "bearer",
        }),
      ) as unknown as typeof fetch;

    const tokens = await loginUser("user@example.com", "secret123");
    expect(tokens).toEqual({
      access_token: "tok-a",
      refresh_token: "tok-r",
      token_type: "bearer",
    });
    expect(window.localStorage.getItem("access_token")).toBeNull();
    expect(window.localStorage.getItem("refresh_token")).toBeNull();
  });

  it("bootstraps anonymous visitors with one GET /auth/refresh/session 200 null (or 204) and zero refresh calls", async () => {
    const setItemSpy = jest.spyOn(Storage.prototype, "setItem");
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(mockResponse(200, null))
      .mockResolvedValueOnce(mockResponse(204, null));
    global.fetch = fetchMock as unknown as typeof fetch;

    await expect(getSession()).resolves.toBeNull();
    await expect(getSession()).resolves.toBeNull();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [url, init] of fetchMock.mock.calls as [string, RequestInit][]) {
      expect(url).toMatch(/\/api\/v1\/auth\/refresh\/session$/);
      expect(init.credentials).toBe("include");
      expect(init.cache).toBe("no-store");
      expect(init.referrerPolicy).toBe("no-referrer");
      const headers = (init.headers ?? {}) as Record<string, string>;
      expect(headers.Authorization).toBeUndefined();
      expect(headers.authorization).toBeUndefined();
    }
    expect(setItemSpy).not.toHaveBeenCalled();
  });

  it("bootstraps a signed-in user in one GET /auth/refresh/session call", async () => {
    const user = {
      id: "u1",
      email: "u1@example.com",
      version: "2.0",
      created_at: "2026-01-01",
      is_admin: false,
    };
    const fetchMock = jest.fn().mockResolvedValueOnce(mockResponse(200, user));
    global.fetch = fetchMock as unknown as typeof fetch;

    await expect(getSession()).resolves.toEqual(user);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toMatch(
      /\/api\/v1\/auth\/refresh\/session$/,
    );
  });

  it("coalesces 401 refresh and retries GET /auth/refresh/session alongside sibling requests", async () => {
    const refreshDeferred = deferred<Response>();
    let refreshCalls = 0;
    let sessionCalls = 0;
    let purposeCalls = 0;

    global.fetch = jest.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/auth/refresh")) {
        refreshCalls += 1;
        return refreshDeferred.promise;
      }
      if (url.endsWith("/auth/refresh/session")) {
        sessionCalls += 1;
        if (sessionCalls === 1) {
          return Promise.resolve(mockResponse(401, { detail: "Expired" }));
        }
        return Promise.resolve(
          mockResponse(200, {
            id: "u1",
            email: "u1@example.com",
            version: "2.0",
            created_at: "2026-01-01",
            is_admin: false,
          }),
        );
      }
      purposeCalls += 1;
      if (purposeCalls === 1) {
        return Promise.resolve(mockResponse(401, { detail: "Expired" }));
      }
      return Promise.resolve(
        mockResponse(200, { user_id: "u1", revision: "rev-1", path: null }),
      );
    }) as unknown as typeof fetch;

    const pSession = getSession();
    const pPurpose = getPurpose();

    await Promise.resolve();
    await Promise.resolve();
    expect(refreshCalls).toBe(1);

    refreshDeferred.resolve(mockResponse(200, {}));
    const [sessionUser, snapshot] = await Promise.all([pSession, pPurpose]);

    expect(refreshCalls).toBe(1);
    expect(sessionCalls).toBe(2);
    expect(purposeCalls).toBe(2);
    expect(sessionUser).toMatchObject({ id: "u1", email: "u1@example.com" });
    expect(snapshot.revision).toBe("rev-1");
  });

  it("preserves caller abort and logout epoch races for getSession without retrying", async () => {
    // 1) Aborting getSession while refresh is in flight does not abort sibling getPurpose.
    const refreshDeferred = deferred<Response>();
    let sessionCalls = 0;
    let purposeCalls = 0;

    global.fetch = jest.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/auth/refresh")) {
        return refreshDeferred.promise;
      }
      if (url.endsWith("/auth/refresh/session")) {
        sessionCalls += 1;
        return Promise.resolve(mockResponse(401, { detail: "Expired" }));
      }
      purposeCalls += 1;
      if (purposeCalls === 1) {
        return Promise.resolve(mockResponse(401, { detail: "Expired" }));
      }
      return Promise.resolve(
        mockResponse(200, { user_id: "u1", revision: "r2", path: null }),
      );
    }) as unknown as typeof fetch;

    const controller = new AbortController();
    const pSession = getSession(controller.signal);
    const pPurpose = getPurpose();

    await Promise.resolve();
    await Promise.resolve();

    controller.abort();
    const abortErr = await pSession.catch((e) => e);
    expect(abortErr?.name).toBe("AbortError");

    refreshDeferred.resolve(mockResponse(200, {}));
    await expect(pPurpose).resolves.toMatchObject({ revision: "r2" });
    expect(sessionCalls).toBe(1);

    // 2) Logout during in-flight getSession refresh invalidates retry.
    const logoutRefreshDeferred = deferred<Response>();
    let preLogoutSessionCalls = 0;

    global.fetch = jest.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/auth/refresh")) {
        return logoutRefreshDeferred.promise;
      }
      if (url.endsWith("/auth/logout")) {
        return Promise.resolve(mockResponse(200, { message: "Logged out" }));
      }
      preLogoutSessionCalls += 1;
      return Promise.resolve(mockResponse(401, { detail: "Expired" }));
    }) as unknown as typeof fetch;

    const pendingSession = getSession();
    await Promise.resolve();
    await Promise.resolve();

    await logoutUser();
    logoutRefreshDeferred.resolve(mockResponse(200, {}));

    const logoutErr = await pendingSession.catch((e) => e);
    expect(logoutErr).toBeInstanceOf(ApiError);
    expect(logoutErr.status).toBe(401);
    expect(preLogoutSessionCalls).toBe(1);
  });

  it("does not trigger /auth/refresh on 403 disabled account and surfaces stale 401 without looping", async () => {
    const fetchMock403 = jest
      .fn()
      .mockResolvedValueOnce(
        mockResponse(403, { detail: "Account is disabled" }),
      );
    global.fetch = fetchMock403 as unknown as typeof fetch;

    const disabledErr = await getSession().catch((e) => e);
    expect(disabledErr).toBeInstanceOf(ApiError);
    expect(disabledErr.status).toBe(403);
    expect(fetchMock403).toHaveBeenCalledTimes(1);

    window.localStorage.setItem("access_token", "stale-access");
    const fetchMockStale = jest
      .fn()
      .mockResolvedValueOnce(
        mockResponse(401, { detail: "Could not validate credentials" }),
      )
      .mockResolvedValueOnce(
        mockResponse(401, { detail: "Refresh token expired" }),
      );
    global.fetch = fetchMockStale as unknown as typeof fetch;

    const staleErr = await getSession().catch((e) => e);
    expect(staleErr).toBeInstanceOf(ApiError);
    expect(staleErr.status).toBe(401);
    expect(fetchMockStale).toHaveBeenCalledTimes(2);
    expect(window.localStorage.getItem("access_token")).toBeNull();
  });
});
