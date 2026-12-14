"use client";

import { removeLegacyIntake } from "./memberIntake";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
import {
  loginUser,
  logoutUser,
  registerUser,
  resetRefreshState,
  getMe,
  getSession,
  ApiError,
} from "@/lib/api";
import type { AuthUser } from "@/lib/api";
import {
  clearCachesSafely,
  clearLegacyAuthTokens,
  clearSessionStorageSafely,
} from "@/lib/authStorage";

interface AuthContextValue {
  user: AuthUser | null;
  isLoading: boolean;
  login: (email: string, password: string) => Promise<void>;
  register: (
    email: string,
    password: string,
    promoCode: string,
  ) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export const SESSION_BOOTSTRAP_TIMEOUT_MS = 8000;

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [logoutFailed, setLogoutFailed] = useState(false);
  const [sessionChangedElsewhere, setSessionChangedElsewhere] = useState(false);
  const channel = useRef<BroadcastChannel | null>(null);
  const mountedRef = useRef(true);
  const authVersionRef = useRef(0);
  const mountAbortRef = useRef<AbortController | null>(null);

  // No identifiers or draft content cross tabs. A tab with an open
  // member session must stop showing that member's data after a switch.
  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    let bus: BroadcastChannel;
    try {
      bus = new BroadcastChannel("alchymine-session");
    } catch {
      return;
    }
    channel.current = bus;
    bus.onmessage = (event) => {
      if (event.data !== "changed" || !user) return;
      authVersionRef.current += 1;
      mountAbortRef.current?.abort();
      resetRefreshState();
      clearSessionStorageSafely();
      setSessionChangedElsewhere(true);
      setUser(null);
    };
    return () => {
      channel.current = null;
      bus.close();
    };
  }, [user]);

  // Check for existing session on mount.  httpOnly cookies are the sole
  // browser session authority — /auth/refresh/session sits under the refresh
  // cookie path so the server sees both cookies without widening scope and
  // returns 200 null for anonymous guests without triggering a 401 refresh.
  // Any residual legacy localStorage tokens are purged safely so they cannot
  // linger or mix accounts.
  useEffect(() => {
    mountedRef.current = true;
    clearLegacyAuthTokens();
    removeLegacyIntake();
    const version = ++authVersionRef.current;
    const controller = new AbortController();
    mountAbortRef.current = controller;

    const timeoutId = setTimeout(() => {
      if (!mountedRef.current || authVersionRef.current !== version) return;
      authVersionRef.current += 1;
      if (mountAbortRef.current === controller) {
        mountAbortRef.current = null;
      }
      controller.abort();
      clearLegacyAuthTokens();
      setUser(null);
      setIsLoading(false);
    }, SESSION_BOOTSTRAP_TIMEOUT_MS);

    const clearBootstrapTimer = () => clearTimeout(timeoutId);
    controller.signal.addEventListener("abort", clearBootstrapTimer, {
      once: true,
    });

    getSession(controller.signal)
      .then((me) => {
        if (!mountedRef.current || authVersionRef.current !== version) return;
        setUser(me);
      })
      .catch(() => {
        if (!mountedRef.current || authVersionRef.current !== version) return;
        clearLegacyAuthTokens();
        setUser(null);
      })
      .finally(() => {
        clearBootstrapTimer();
        controller.signal.removeEventListener("abort", clearBootstrapTimer);
        if (mountAbortRef.current === controller) {
          mountAbortRef.current = null;
        }
        if (!mountedRef.current || authVersionRef.current !== version) return;
        setIsLoading(false);
      });

    return () => {
      mountedRef.current = false;
      clearBootstrapTimer();
      controller.signal.removeEventListener("abort", clearBootstrapTimer);
      if (mountAbortRef.current === controller) {
        mountAbortRef.current = null;
      }
      controller.abort();
    };
  }, []);

  const login = useCallback(async (email: string, password: string) => {
    const version = ++authVersionRef.current;
    mountAbortRef.current?.abort();
    clearLegacyAuthTokens();
    let sessionChanged = false;
    try {
      // Tokens are set as httpOnly cookies by the server automatically.
      // We never store tokens in localStorage (XSS risk & account mixing).
      await loginUser(email, password);
      sessionChanged = true;
      channel.current?.postMessage("changed");
      // Clean slate — prevent stale intake/report data from a previous account
      clearSessionStorageSafely();
      const me = await getMe();
      if (!mountedRef.current || authVersionRef.current !== version) return;
      setUser(me);
    } catch (err) {
      if (
        sessionChanged &&
        mountedRef.current &&
        authVersionRef.current === version
      ) {
        setUser(null);
      }
      throw err;
    } finally {
      if (mountedRef.current && authVersionRef.current === version) {
        setIsLoading(false);
      }
    }
  }, []);

  const register = useCallback(
    async (email: string, password: string, promoCode: string) => {
      const version = ++authVersionRef.current;
      mountAbortRef.current?.abort();
      clearLegacyAuthTokens();
      let sessionChanged = false;
      try {
        // Tokens are set as httpOnly cookies by the server automatically.
        await registerUser(email, password, promoCode);
        sessionChanged = true;
        channel.current?.postMessage("changed");
        // Clean slate for new accounts
        clearSessionStorageSafely();
        const me = await getMe();
        if (!mountedRef.current || authVersionRef.current !== version) return;
        setUser(me);
      } catch (err) {
        if (
          sessionChanged &&
          mountedRef.current &&
          authVersionRef.current === version
        ) {
          setUser(null);
        }
        throw err;
      } finally {
        if (mountedRef.current && authVersionRef.current === version) {
          setIsLoading(false);
        }
      }
    },
    [],
  );

  const logout = useCallback(async () => {
    const version = ++authVersionRef.current;
    mountAbortRef.current?.abort();
    // Ask the server to clear the httpOnly cookies, then clean up local state.
    try {
      await logoutUser();
      channel.current?.postMessage("changed");
      if (mountedRef.current) setLogoutFailed(false);
    } catch {
      // A network failure can leave the httpOnly cookies intact.
      if (mountedRef.current && authVersionRef.current === version) setLogoutFailed(true);
    }
    clearLegacyAuthTokens();
    if (authVersionRef.current === version) {
      clearSessionStorageSafely();
      clearCachesSafely();
      if (mountedRef.current) {
        setUser(null);
        setIsLoading(false);
      }
    }
  }, []);

  const value = useMemo(
    () => ({ user, isLoading, login, register, logout }),
    [user, isLoading, login, register, logout],
  );

  return (
    <AuthContext.Provider value={value}>
      {sessionChangedElsewhere ? (
        <main id="main-content" className="mx-auto max-w-lg p-8">
          <h1 className="font-display text-3xl">Sign-in changed in another tab</h1>
          <p className="my-4">This page has been cleared to protect the previous account.</p>
          <button className="text-primary-light underline min-h-[44px]" onClick={() => window.location.reload()}>Reload with the current session</button>
        </main>
      ) : logoutFailed ? (
        <main id="main-content" className="min-h-screen bg-bg grid place-content-center p-6">
          <div className="max-w-md">
            <h1 className="font-display text-3xl mb-4">Sign-out interrupted</h1>
            <p role="alert">Sign-out couldn’t be confirmed. This browser may still be signed in. Reconnect and try again before leaving a shared device.</p>
            <button type="button" className="text-primary-light underline min-h-[44px] mt-4" onClick={logout}>Try signing out again</button>
          </div>
        </main>
      ) : children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return ctx;
}

export { ApiError };
