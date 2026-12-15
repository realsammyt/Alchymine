import {
  adminGetWaitlist,
  adminLookupWaitlistByEmail,
  type GrowthWaitlist,
  type WaitlistInviteResponse,
  type WaitlistInviteResult,
} from "@/lib/api";

function mockJsonResponse(status: number, body: unknown): Response {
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

const realFetch = global.fetch;

afterEach(() => {
  global.fetch = realFetch;
  jest.restoreAllMocks();
});

describe("adminGetWaitlist", () => {
  it("requests /api/v1/admin/waitlist with query params, no-store cache, and abort signal", async () => {
    const fetchMock = jest.fn().mockResolvedValue(
      mockJsonResponse(200, {
        entries: [],
        total: 0,
        page: 2,
        per_page: 20,
      }),
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    const controller = new AbortController();
    const res = await adminGetWaitlist({
      page: 2,
      perPage: 20,
      status: "pending",
      signal: controller.signal,
    });

    expect(res).toEqual({ entries: [], total: 0, page: 2, per_page: 20 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/v1/admin/waitlist?page=2&per_page=20&status=pending");
    expect(init.cache).toBe("no-store");
    expect(init.credentials).toBe("include");
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("aborts cleanly when caller signal aborts", async () => {
    const fetchMock = jest.fn((_url: string, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          const err = new Error("Aborted");
          err.name = "AbortError";
          reject(err);
        });
      });
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const controller = new AbortController();
    const pending = adminGetWaitlist({ page: 1, perPage: 20, signal: controller.signal });
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });

  it("models the exact FastAPI /admin/waitlist/invite response contract", () => {
    const item: WaitlistInviteResult = {
      entry_id: 42,
      email: "person@example.com",
      invite_code: "token-abc",
      email_sent: false,
    };
    const response: WaitlistInviteResponse = {
      results: [item],
      total_invited: 1,
      total_emails_sent: 0,
      total_skipped: 0,
    };
    expect(response.results[0].entry_id).toBe(42);
    expect(response.results[0].email_sent).toBe(false);
    expect(response.total_skipped).toBe(0);
  });

  it("models GrowthWaitlist with optional pending_backlog for rolling compatibility", () => {
    const legacyShape: GrowthWaitlist = {
      total: 3,
      pending: 1,
      invited: 1,
      registered: 1,
      by_interest: { beta: 1, blueprint: 0, pro: 1, founding: 1 },
    };
    const withBacklog: GrowthWaitlist = {
      ...legacyShape,
      pending_backlog: 7,
    };
    expect(legacyShape.pending_backlog).toBeUndefined();
    expect(withBacklog.pending_backlog).toBe(7);
  });
});

describe("adminLookupWaitlistByEmail", () => {
  it("sends the email in a POST body with no-store, no-referrer, credentials, and abort signal", async () => {
    const fetchMock = jest.fn().mockResolvedValue(
      mockJsonResponse(200, {
        entries: [
          {
            id: 7,
            email: "person@example.com",
            interest: "pro",
            status: "invited",
            invite_code_id: 99,
            notes: null,
            created_at: "2026-12-10T00:00:00Z",
          },
        ],
      }),
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    const controller = new AbortController();
    const res = await adminLookupWaitlistByEmail(
      "Person@Example.com",
      controller.signal,
    );

    expect(res.entries).toHaveLength(1);
    expect(res.entries[0].invite_code_id).toBe(99);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/v1/admin/waitlist/lookup");
    expect(url).not.toContain("Person@Example.com");
    expect(url).not.toContain("email");
    expect(init.method).toBe("POST");
    expect(init.body).toBe(JSON.stringify({ email: "Person@Example.com" }));
    expect(init.cache).toBe("no-store");
    expect(init.credentials).toBe("include");
    expect(init.referrerPolicy).toBe("no-referrer");
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("aborts cleanly when caller signal aborts", async () => {
    const fetchMock = jest.fn((_url: string, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          const err = new Error("Aborted");
          err.name = "AbortError";
          reject(err);
        });
      });
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const controller = new AbortController();
    const pending = adminLookupWaitlistByEmail(
      "person@example.com",
      controller.signal,
    );
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });
});
