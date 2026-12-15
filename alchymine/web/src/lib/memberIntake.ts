import { getProfile, type IntakeProfileData } from "./api";

// Share simultaneous reads on the same screen. Never leave a profile in a
// browser storage area, or retain a resolved request across pages or sign-ins.
const loading = new Map<string, Promise<IntakeProfileData | null>>();

export function resolveIntake(owner: string): Promise<IntakeProfileData | null> {
  const current = loading.get(owner);
  if (current) return current;
  const request = getProfile(owner)
    .then((profile) => {
      if (profile.id !== owner) throw new Error("The active account changed.");
      return profile.intake;
    })
    .finally(() => loading.delete(owner));
  loading.set(owner, request);
  return request;
}

export function removeLegacyIntake() {
  try {
    sessionStorage.removeItem("alchymine_intake");
  } catch {
    // Session storage may be disabled. It is never a source of profile data.
  }
}

const REPORT = "alchymine_report_id";

export function rememberReport(owner: string, id: string) {
  try {
    sessionStorage.setItem(REPORT, JSON.stringify({ owner, id }));
  } catch {
    // Optional status hint only. The report URL still works.
  }
}

export function recentReport(owner: string | null | undefined): string | null {
  if (!owner) return null;
  try {
    const hint = JSON.parse(sessionStorage.getItem(REPORT) ?? "null");
    if (hint?.owner === owner && typeof hint.id === "string" && hint.id) return hint.id;
  } catch {
    // Blocked storage or a legacy hint without an owner.
  }
  return null;
}
