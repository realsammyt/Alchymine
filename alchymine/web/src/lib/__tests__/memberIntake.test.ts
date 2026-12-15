import { act, renderHook, waitFor } from "@testing-library/react";
import { getProfile, fetchReportStatus } from "../api";
import { useIntake, useReportStatus } from "../useApi";
import { rememberReport, removeLegacyIntake } from "../memberIntake";

jest.mock("../api", () => ({ getProfile: jest.fn(), fetchReportStatus: jest.fn() }));

const read = getProfile as jest.Mock;
const status = fetchReportStatus as jest.Mock;
const profile = (id: string) => ({
  id,
  intake: {
    full_name: id,
    birth_date: "1991-02-03",
    wealth_context: { financial_goal: "private" },
  },
});

beforeEach(() => {
  sessionStorage.clear();
  read.mockReset();
  status.mockReset();
});
afterEach(() => {
  jest.restoreAllMocks();
  sessionStorage.clear();
});

it("removes legacy personal details and coalesces only simultaneous same-account reads", async () => {
  sessionStorage.setItem("alchymine_intake", JSON.stringify({ fullName: "left behind" }));
  sessionStorage.setItem("unrelated", "keep");
  removeLegacyIntake();
  read.mockResolvedValue(profile("one"));
  const { result, unmount } = renderHook(() => [useIntake("one"), useIntake("one")]);
  await waitFor(() => expect(result.current[0].loading).toBe(false));
  expect(read).toHaveBeenCalledTimes(1);
  expect(result.current[1].data?.fullName).toBe("one");
  expect(result.current[0].data).not.toHaveProperty("wealth_context");
  expect(sessionStorage.getItem("alchymine_intake")).toBeNull();
  expect(sessionStorage.getItem("unrelated")).toEqual("keep");
  unmount();
  const other = renderHook(() => useIntake("one"));
  await waitFor(() => expect(other.result.current.loading).toBe(false));
  expect(read).toHaveBeenCalledTimes(2);
});

it("does not display a previous account, even for the render before effects run", async () => {
  read.mockResolvedValueOnce(profile("one")).mockReturnValueOnce(new Promise(() => {}));
  const seen: (string | undefined)[] = [];
  const { result, rerender } = renderHook(
    (id: string | null) => {
      const state = useIntake(id);
      if (id !== "one") seen.push(state.data?.fullName);
      return state;
    },
    { initialProps: "one" as string | null },
  );
  await waitFor(() => expect(result.current.data?.fullName).toEqual("one"));
  rerender("pending-two");
  expect(result.current.loading).toBe(true);
  rerender(null);
  expect(seen.every((name) => name === undefined)).toBe(true);
  expect(result.current.data).toBeNull();
});

it("drops a delayed first reply and never accepts a response with a mismatched owner", async () => {
  let finish!: (v: object) => void;
  read
    .mockReturnValueOnce(
      new Promise((done) => {
        finish = done;
      }),
    )
    .mockResolvedValueOnce(profile("two"))
    .mockResolvedValueOnce(profile("one"));
  const { result, rerender } = renderHook((id) => useIntake(id), { initialProps: "one" });
  rerender("two");
  await waitFor(() => expect(result.current.data?.fullName).toBe("two"));
  await act(async () => finish(profile("one")));
  expect(result.current.data?.fullName).toBe("two");
  rerender("three");
  await waitFor(() => expect(result.current.error).toMatch(/account changed/));
  expect(result.current.data).toBeNull();
});

it("ignores foreign and unscoped report hints and requests only the owner's status", async () => {
  sessionStorage.setItem("alchymine_report_id", "legacy-report");
  const { result, rerender } = renderHook((id) => useReportStatus(id), { initialProps: "one" });
  rememberReport("three", "recent");
  rerender("two");
  expect(status).not.toHaveBeenCalled();
  status.mockResolvedValue({ id: "recent", status: "complete" });
  rerender("three");
  await waitFor(() => expect(result.current.status).toBe("complete"));
  expect(status).toHaveBeenCalledWith("recent", expect.any(AbortSignal));
  rerender("four");
  expect(result.current.reportId).toBeNull();
  expect(status.mock.calls[0][1].aborted).toBe(true);
});

it("still works if reading sessionStorage throws", async () => {
  jest.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw Error("blocked");
  });
  read.mockResolvedValueOnce(profile("safe"));
  renderHook(() => useReportStatus("safe"));
  const { result } = renderHook(() => useIntake("safe"));
  await waitFor(() => expect(result.current.data?.fullName).toBe("safe"));
  expect(status).not.toHaveBeenCalled();
});
