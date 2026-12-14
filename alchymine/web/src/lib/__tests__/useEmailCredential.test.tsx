import React from "react";
import { renderHook } from "@testing-library/react";
import { useEmailCredential } from "../useEmailCredential";

it.each([
  ["/signup?from=purpose#invite=a%2Bb%26c", "invite", "a+b&c", "/signup?from=purpose"],
  ["/signup?invite=older&from=purpose", "invite", "older", "/signup?from=purpose"],
  ["/reset-password#token=temporary", "token", "temporary", "/reset-password"],
  ["/reset-password?token=legacy", "token", "legacy", "/reset-password"],
  ["/signup?invite=old#invite=current", "invite", "current", "/signup"],
] as const)("removes a one-use value from history but keeps it in the form (%#)", (path, name, value, cleaned) => {
  window.history.replaceState({ next: true }, "", path);
  const { result } = renderHook(() => useEmailCredential(name), { wrapper: React.StrictMode });
  expect(result.current[0]).toBe(value);
  expect(location.pathname + location.search + location.hash).toBe(cleaned);
  expect(history.state).toEqual({ next: true });
  expect(localStorage.length).toBe(0);
});
