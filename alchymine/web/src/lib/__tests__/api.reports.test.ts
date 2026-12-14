import { ApiError, downloadReportPdf, getReport } from "@/lib/api";
import { PlanGateError } from "@/lib/planGate";

function mockResponse(status: number, body: unknown = {}): Response {
  const res = {
    status,
    ok: status >= 200 && status < 300,
    json: async () => body,
    blob: async () => new Blob(["%PDF-"], { type: "application/pdf" }),
  };
  return { ...res, clone: () => res } as unknown as Response;
}

const realFetch = global.fetch;

afterEach(() => {
  global.fetch = realFetch;
  jest.restoreAllMocks();
});

describe("downloadReportPdf", () => {
  it("sends the session cookie, never a Bearer header, and returns the bytes", async () => {
    const fetchMock = jest.fn().mockResolvedValue(mockResponse(200));
    global.fetch = fetchMock as unknown as typeof fetch;

    const blob = await downloadReportPdf("rep/1");

    expect(blob).toBeInstanceOf(Blob);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/api\/v1\/reports\/rep%2F1\/pdf$/);
    expect(init.credentials).toBe("include");
    expect(init.headers).toBeUndefined();
  });

  it("refreshes an expired session cookie once and retries the download", async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(mockResponse(401, { detail: "Expired" }))
      .mockResolvedValueOnce(mockResponse(200))
      .mockResolvedValueOnce(mockResponse(200));
    global.fetch = fetchMock as unknown as typeof fetch;

    await expect(downloadReportPdf("rep-1")).resolves.toBeInstanceOf(Blob);

    const urls = fetchMock.mock.calls.map(([u]) => String(u));
    expect(urls[1]).toMatch(/\/auth\/refresh$/);
    expect(urls[2]).toMatch(/\/reports\/rep-1\/pdf$/);
  });

  it("reports a not-yet-rendered PDF as a 404 the page can retry", async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValue(
        mockResponse(404, { detail: "PDF has not been generated for this report" }),
      ) as unknown as typeof fetch;

    const err = await downloadReportPdf("rep-1").catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(404);
  });

  it("keeps the plan gate as a PlanGateError", async () => {
    global.fetch = jest.fn().mockResolvedValue(
      mockResponse(402, {
        detail: {
          code: "plan_upgrade_required",
          message: "Your current plan doesn't include report downloads.",
        },
      }),
    ) as unknown as typeof fetch;

    const err = await downloadReportPdf("rep-1").catch((e) => e);
    expect(err).toBeInstanceOf(PlanGateError);
  });
});

describe("getReport", () => {
  it("cancels an in-flight poll when the caller aborts", async () => {
    global.fetch = jest.fn(
      (_url: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("Aborted", "AbortError")),
          );
        }),
    ) as unknown as typeof fetch;
    const controller = new AbortController();

    const pending = getReport("rep-1", controller.signal);
    controller.abort();

    // A caller abort stays an AbortError, never a "timed out" ApiError.
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });
});
