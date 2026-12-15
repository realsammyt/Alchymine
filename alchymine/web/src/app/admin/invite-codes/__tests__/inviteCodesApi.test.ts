import {
  adminBulkCreateInviteCodes,
  adminCreateInviteCode,
  adminDeleteInviteCode,
  adminGetInviteCodes,
  adminUpdateInviteCode,
} from "@/lib/api";

function mockJsonResponse(status: number, body?: unknown): Response {
  const res = {
    status,
    ok: status >= 200 && status < 300,
    json: async () => body,
    text: async () => (body === undefined ? "" : JSON.stringify(body)),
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

describe("adminGetInviteCodes", () => {
  it("requests /api/v1/admin/invite-codes with code_id, active_only, no-store, and abort signal", async () => {
    const fetchMock = jest.fn().mockResolvedValue(
      mockJsonResponse(200, {
        codes: [],
        total: 0,
        page: 1,
        per_page: 20,
      }),
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    const controller = new AbortController();
    const res = await adminGetInviteCodes({
      page: 1,
      perPage: 20,
      activeOnly: true,
      codeId: 99,
      signal: controller.signal,
    });

    expect(res).toEqual({ codes: [], total: 0, page: 1, per_page: 20 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      "/api/v1/admin/invite-codes?page=1&per_page=20&active_only=true&code_id=99",
    );
    expect(init.cache).toBe("no-store");
    expect(init.credentials).toBe("include");
    expect(init.referrerPolicy).toBe("no-referrer");
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("refuses non-positive or overflow codeId before issuing a network request", async () => {
    const fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;

    await expect(adminGetInviteCodes({ codeId: 0 })).rejects.toThrow(
      /positive integer/i,
    );
    await expect(adminGetInviteCodes({ codeId: -4 })).rejects.toThrow(
      /positive integer/i,
    );
    await expect(adminGetInviteCodes({ codeId: 1.5 })).rejects.toThrow(
      /positive integer/i,
    );
    await expect(
      adminGetInviteCodes({ codeId: 2_147_483_648 }),
    ).rejects.toThrow(/positive integer/i);
    expect(fetchMock).not.toHaveBeenCalled();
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
    const pending = adminGetInviteCodes({
      page: 1,
      perPage: 20,
      codeId: 42,
      signal: controller.signal,
    });
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });
});

describe("admin invite code mutation methods", () => {
  it("preserves single and bulk creation endpoints and payloads", async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(
        mockJsonResponse(201, {
          id: 10,
          code: "AUTO-CODE",
          created_by: "admin-1",
          max_uses: 2,
          uses_count: 0,
          expires_at: null,
          is_active: true,
          note: "Batch",
          created_at: "2026-12-10T00:00:00Z",
          updated_at: "2026-12-10T00:00:00Z",
        }),
      )
      .mockResolvedValueOnce(mockJsonResponse(201, []));
    global.fetch = fetchMock as unknown as typeof fetch;

    await adminCreateInviteCode({ max_uses: 2, note: "Batch" });
    await adminBulkCreateInviteCodes({ count: 3, max_uses: 1, note: "Bulk" });

    expect(fetchMock.mock.calls[0][0]).toBe("/api/v1/admin/invite-codes");
    expect(fetchMock.mock.calls[0][1]?.method).toBe("POST");
    expect(fetchMock.mock.calls[1][0]).toBe("/api/v1/admin/invite-codes/bulk");
    expect(fetchMock.mock.calls[1][1]?.method).toBe("POST");
  });

  it("handles 204 No Content on adminDeleteInviteCode and PATCH on adminUpdateInviteCode", async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(
        mockJsonResponse(200, {
          id: 77,
          code: "CODE-77",
          created_by: "admin-1",
          max_uses: 1,
          uses_count: 0,
          expires_at: null,
          is_active: false,
          note: null,
          created_at: "2026-12-10T00:00:00Z",
          updated_at: "2026-12-10T00:00:00Z",
        }),
      )
      .mockResolvedValueOnce(mockJsonResponse(204));
    global.fetch = fetchMock as unknown as typeof fetch;

    const updated = await adminUpdateInviteCode(77, { is_active: false });
    expect(updated.is_active).toBe(false);
    expect(fetchMock.mock.calls[0][0]).toBe("/api/v1/admin/invite-codes/77");
    expect(fetchMock.mock.calls[0][1]?.method).toBe("PATCH");

    const deleted = await adminDeleteInviteCode(77);
    expect(deleted).toBeUndefined();
    expect(fetchMock.mock.calls[1][0]).toBe("/api/v1/admin/invite-codes/77");
    expect(fetchMock.mock.calls[1][1]?.method).toBe("DELETE");
  });

  it("rejects invalid codeId on update and delete before network call", async () => {
    const fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;

    await expect(
      adminUpdateInviteCode(0, { is_active: false }),
    ).rejects.toThrow(/positive integer/i);
    await expect(adminDeleteInviteCode(-1)).rejects.toThrow(
      /positive integer/i,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
