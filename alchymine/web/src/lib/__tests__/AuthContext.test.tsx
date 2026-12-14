import { StrictMode } from "react";
import { act, fireEvent, renderHook, screen, waitFor } from "@testing-library/react";

import {
  AuthProvider,
  SESSION_BOOTSTRAP_TIMEOUT_MS,
  useAuth,
} from "@/lib/AuthContext";
import * as api from "@/lib/api";

jest.mock("@/lib/api", () => ({
  loginUser: jest.fn(),
  registerUser: jest.fn(),
  logoutUser: jest.fn(),
  resetRefreshState: jest.fn(),
  getMe: jest.fn(),
  getSession: jest.fn(),
  ApiError: class ApiError extends Error {
    constructor(
      public status: number,
      message: string,
    ) {
      super(message);
      this.name = "ApiError";
    }
  },
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const USER_A: api.AuthUser = {
  id: "user-a",
  email: "a@example.com",
  version: "2.0",
  created_at: "2026-01-01T00:00:00Z",
  is_admin: false,
};

const USER_B: api.AuthUser = {
  id: "user-b",
  email: "b@example.com",
  version: "2.0",
  created_at: "2026-01-02T00:00:00Z",
  is_admin: false,
};

const localStorageDesc = Object.getOwnPropertyDescriptor(
  window,
  "localStorage",
);
const sessionStorageDesc = Object.getOwnPropertyDescriptor(
  window,
  "sessionStorage",
);
const cachesDesc = Object.getOwnPropertyDescriptor(window, "caches");

function restoreBrowserStorage() {
  if (localStorageDesc) {
    Object.defineProperty(window, "localStorage", localStorageDesc);
  }
  if (sessionStorageDesc) {
    Object.defineProperty(window, "sessionStorage", sessionStorageDesc);
  }
  if (cachesDesc) {
    Object.defineProperty(window, "caches", cachesDesc);
  } else {
    delete (window as unknown as { caches?: unknown }).caches;
  }
}

function blockAllStorage() {
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    get() {
      throw new DOMException("localStorage blocked", "SecurityError");
    },
  });
  Object.defineProperty(window, "sessionStorage", {
    configurable: true,
    get() {
      throw new DOMException("sessionStorage blocked", "SecurityError");
    },
  });
  Object.defineProperty(window, "caches", {
    configurable: true,
    get() {
      throw new DOMException("caches blocked", "SecurityError");
    },
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  restoreBrowserStorage();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

afterEach(() => {
  jest.useRealTimers();
  restoreBrowserStorage();
  jest.restoreAllMocks();
});

describe("AuthProvider", () => {
  it("uses only getSession on anonymous mount without calling getMe or writing storage", async () => {
    const setItemSpy = jest.spyOn(Storage.prototype, "setItem");
    (api.getSession as jest.Mock).mockResolvedValueOnce(null);

    const { result } = renderHook(() => useAuth(), { wrapper: AuthProvider });

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.user).toBeNull();
    expect(api.getSession).toHaveBeenCalledTimes(1);
    expect(api.getMe).not.toHaveBeenCalled();
    expect(setItemSpy).not.toHaveBeenCalled();
  });

  it("cleans up legacy localStorage auth tokens on mount without removing unrelated keys", async () => {
    window.localStorage.setItem("access_token", "legacy-access");
    window.localStorage.setItem("refresh_token", "legacy-refresh");
    window.localStorage.setItem("alchymine.guest-purpose.v1", '{"guest":true}');

    (api.getSession as jest.Mock).mockResolvedValueOnce(USER_A);

    const { result } = renderHook(() => useAuth(), { wrapper: AuthProvider });

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.user).toEqual(USER_A);
    expect(api.getSession).toHaveBeenCalledTimes(1);
    expect(api.getMe).not.toHaveBeenCalled();
    expect(window.localStorage.getItem("access_token")).toBeNull();
    expect(window.localStorage.getItem("refresh_token")).toBeNull();
    expect(window.localStorage.getItem("alchymine.guest-purpose.v1")).toBe(
      '{"guest":true}',
    );
  });

  it("handles blocked localStorage, sessionStorage, and caches across mount, login, register, and logout", async () => {
    blockAllStorage();

    (api.getSession as jest.Mock).mockRejectedValueOnce(
      new api.ApiError(401, "Unauthenticated"),
    );
    (api.getMe as jest.Mock)
      .mockResolvedValueOnce(USER_A)
      .mockResolvedValueOnce(USER_B);
    (api.loginUser as jest.Mock).mockResolvedValueOnce({
      access_token: "a",
      refresh_token: "r",
      token_type: "bearer",
    });
    (api.registerUser as jest.Mock).mockResolvedValueOnce({
      access_token: "b",
      refresh_token: "r2",
      token_type: "bearer",
    });
    (api.logoutUser as jest.Mock).mockRejectedValueOnce(
      new Error("network offline"),
    );

    const { result } = renderHook(() => useAuth(), { wrapper: AuthProvider });

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.user).toBeNull();

    await act(async () => {
      await result.current.login("a@example.com", "password123");
    });
    expect(result.current.user).toEqual(USER_A);

    await act(async () => {
      await result.current.register("b@example.com", "password123", "INVITE");
    });
    expect(result.current.user).toEqual(USER_B);

    await act(async () => {
      await result.current.logout();
    });
    expect(screen.getByRole("alert")).toHaveTextContent("browser may still be signed in");
    (api.logoutUser as jest.Mock).mockResolvedValueOnce({ message: "ok" });
    fireEvent.click(screen.getByRole("button", { name: "Try signing out again" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(result.current.user).toBeNull();
  });

  it("handles async CacheStorage rejections safely on logout", async () => {
    Object.defineProperty(window, "caches", {
      configurable: true,
      value: {
        keys: jest
          .fn()
          .mockRejectedValue(new DOMException("Denied", "SecurityError")),
        delete: jest.fn(),
      },
    });
    (api.getSession as jest.Mock).mockResolvedValueOnce(USER_A);
    (api.logoutUser as jest.Mock).mockResolvedValueOnce({ message: "ok" });

    const { result } = renderHook(() => useAuth(), { wrapper: AuthProvider });
    await waitFor(() => expect(result.current.user).toEqual(USER_A));

    await act(async () => {
      await result.current.logout();
    });
    expect(result.current.user).toBeNull();
  });

  it("ignores a late mount session response that resolves after login", async () => {
    const mountSession = deferred<api.AuthUser | null>();
    let mountSignal: AbortSignal | undefined;

    (api.getSession as jest.Mock).mockImplementationOnce(
      (signal?: AbortSignal) => {
        mountSignal = signal;
        return mountSession.promise;
      },
    );
    (api.getMe as jest.Mock).mockResolvedValueOnce(USER_B);
    (api.loginUser as jest.Mock).mockResolvedValueOnce({
      access_token: "b",
      refresh_token: "rb",
      token_type: "bearer",
    });

    const { result } = renderHook(() => useAuth(), { wrapper: AuthProvider });
    expect(result.current.isLoading).toBe(true);

    await act(async () => {
      await result.current.login("b@example.com", "password123");
    });

    expect(mountSignal?.aborted).toBe(true);
    expect(result.current.user).toEqual(USER_B);
    expect(result.current.isLoading).toBe(false);

    // Stale mount response arrives late with the previous account.
    await act(async () => {
      mountSession.resolve(USER_A);
      await Promise.resolve();
    });

    expect(result.current.user).toEqual(USER_B);
    expect(result.current.isLoading).toBe(false);
  });

  it("ignores a late mount session response that resolves after logout", async () => {
    const mountSession = deferred<api.AuthUser | null>();
    (api.getSession as jest.Mock).mockReturnValueOnce(mountSession.promise);
    (api.logoutUser as jest.Mock).mockResolvedValueOnce({ message: "ok" });

    const { result } = renderHook(() => useAuth(), { wrapper: AuthProvider });

    await act(async () => {
      await result.current.logout();
    });
    expect(result.current.user).toBeNull();
    expect(result.current.isLoading).toBe(false);

    await act(async () => {
      mountSession.resolve(USER_A);
      await Promise.resolve();
    });

    expect(result.current.user).toBeNull();
  });

  it("ignores a late mount session response under React StrictMode remount", async () => {
    const firstMount = deferred<api.AuthUser | null>();
    const secondMount = deferred<api.AuthUser | null>();
    const signals: Array<AbortSignal | undefined> = [];

    (api.getSession as jest.Mock)
      .mockImplementationOnce((signal?: AbortSignal) => {
        signals.push(signal);
        return firstMount.promise;
      })
      .mockImplementationOnce((signal?: AbortSignal) => {
        signals.push(signal);
        return secondMount.promise;
      });

    const { result } = renderHook(() => useAuth(), {
      wrapper: ({ children }) => (
        <StrictMode>
          <AuthProvider>{children}</AuthProvider>
        </StrictMode>
      ),
    });

    await waitFor(() => expect(signals).toHaveLength(2));
    expect(signals[0]?.aborted).toBe(true);
    expect(signals[1]?.aborted).toBe(false);

    await act(async () => {
      secondMount.resolve(USER_B);
      await Promise.resolve();
    });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.user).toEqual(USER_B);

    // Late resolution from the aborted first mount must not overwrite USER_B.
    await act(async () => {
      firstMount.resolve(USER_A);
      await Promise.resolve();
    });
    expect(result.current.user).toEqual(USER_B);
  });

  it("bounds mount session bootstrap with a timeout, aborts, unblocks guests, and ignores late replies", async () => {
    jest.useFakeTimers();
    const hungMount = deferred<api.AuthUser | null>();
    let mountSignal: AbortSignal | undefined;

    (api.getSession as jest.Mock).mockImplementationOnce(
      (signal?: AbortSignal) => {
        mountSignal = signal;
        return hungMount.promise;
      },
    );

    const { result } = renderHook(() => useAuth(), { wrapper: AuthProvider });
    expect(result.current.isLoading).toBe(true);
    expect(mountSignal?.aborted).toBe(false);

    await act(async () => {
      await jest.advanceTimersByTimeAsync(SESSION_BOOTSTRAP_TIMEOUT_MS);
    });

    expect(mountSignal?.aborted).toBe(true);
    expect(result.current.isLoading).toBe(false);
    expect(result.current.user).toBeNull();
    expect(jest.getTimerCount()).toBe(0);

    // A late reply arriving after timeout must not flip state to a stale user.
    await act(async () => {
      hungMount.resolve(USER_A);
      await Promise.resolve();
    });
    expect(result.current.user).toBeNull();
    expect(result.current.isLoading).toBe(false);
  });

  it("clears the mount bootstrap timer on prompt settle, disabled-account error, and unmount", async () => {
    jest.useFakeTimers();

    (api.getSession as jest.Mock).mockResolvedValueOnce(null);
    const { result, unmount } = renderHook(() => useAuth(), {
      wrapper: AuthProvider,
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.isLoading).toBe(false);
    expect(jest.getTimerCount()).toBe(0);
    unmount();

    (api.getSession as jest.Mock).mockRejectedValueOnce(
      new api.ApiError(403, "Account is disabled"),
    );
    const disabledHook = renderHook(() => useAuth(), { wrapper: AuthProvider });
    await act(async () => {
      await Promise.resolve();
    });
    expect(disabledHook.result.current.isLoading).toBe(false);
    expect(disabledHook.result.current.user).toBeNull();
    expect(jest.getTimerCount()).toBe(0);
    disabledHook.unmount();

    const pending = deferred<api.AuthUser | null>();
    (api.getSession as jest.Mock).mockReturnValueOnce(pending.promise);
    const unmountingHook = renderHook(() => useAuth(), {
      wrapper: AuthProvider,
    });
    expect(jest.getTimerCount()).toBe(1);
    unmountingHook.unmount();
    expect(jest.getTimerCount()).toBe(0);
  });

  it("does not strand isLoading on invalid login and clears stale user if post-login getMe fails", async () => {
    const mountSession = deferred<api.AuthUser | null>();
    (api.getSession as jest.Mock).mockReturnValueOnce(mountSession.promise);
    (api.loginUser as jest.Mock).mockRejectedValueOnce(
      new api.ApiError(401, "Invalid email or password"),
    );

    const { result } = renderHook(() => useAuth(), { wrapper: AuthProvider });

    await act(async () => {
      await expect(
        result.current.login("bad@example.com", "wrong"),
      ).rejects.toMatchObject({ status: 401 });
    });

    expect(result.current.isLoading).toBe(false);
    expect(result.current.user).toBeNull();

    // Sign in as USER_A, then switch to USER_B where loginUser swaps cookies
    // but getMe subsequently fails — stale USER_A must be cleared.
    (api.loginUser as jest.Mock).mockResolvedValueOnce({
      access_token: "a",
      refresh_token: "ra",
      token_type: "bearer",
    });
    (api.getMe as jest.Mock).mockResolvedValueOnce(USER_A);
    await act(async () => {
      await result.current.login("a@example.com", "correct");
    });
    expect(result.current.user).toEqual(USER_A);

    (api.loginUser as jest.Mock).mockResolvedValueOnce({
      access_token: "b",
      refresh_token: "rb",
      token_type: "bearer",
    });
    (api.getMe as jest.Mock).mockRejectedValueOnce(
      new api.ApiError(500, "Profile lookup failed"),
    );
    await act(async () => {
      await expect(
        result.current.login("b@example.com", "correct"),
      ).rejects.toMatchObject({ status: 500 });
    });
    expect(result.current.user).toBeNull();
  });
});
