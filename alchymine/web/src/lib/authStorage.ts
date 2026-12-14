/**
 * Safe browser storage cleanup helpers for web authentication transport.
 *
 * httpOnly cookies are the browser session authority. Any residual legacy
 * tokens in localStorage are removed without ever throwing when browser
 * storage or CacheStorage is blocked (e.g. strict privacy modes or
 * sandboxed contexts).
 */

const LEGACY_AUTH_STORAGE_KEYS = ["access_token", "refresh_token"] as const;

export function clearLegacyAuthTokens(): void {
  if (typeof window === "undefined") return;
  try {
    const storage = window.localStorage;
    for (const key of LEGACY_AUTH_STORAGE_KEYS) {
      storage?.removeItem?.(key);
    }
  } catch {
    // Storage may be blocked in privacy modes or sandboxed contexts.
  }
}

export function clearSessionStorageSafely(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage?.clear?.();
  } catch {
    // Storage may be blocked in privacy modes or sandboxed contexts.
  }
}

export function clearCachesSafely(): void {
  if (typeof window === "undefined") return;
  try {
    if (!("caches" in window) || !window.caches) return;
    const cacheStorage = window.caches;
    void cacheStorage
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((key) => key.startsWith("alchymine-")).map((key) =>
            Promise.resolve()
              .then(() => cacheStorage.delete(key))
              .catch(() => false),
          ),
        ),
      )
      .catch(() => {});
  } catch {
    // CacheStorage may be blocked or unavailable.
  }
}
