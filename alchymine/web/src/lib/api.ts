/**
 * Alchymine API client — typed fetch wrappers for the FastAPI backend.
 */

import { clearLegacyAuthTokens } from "@/lib/authStorage";
import { readPlanGate } from "@/lib/planGate";
import type { PurposeSnapshot, PurposeSummary, PurposePath } from "@/lib/purpose";

const BASE = (process.env.NEXT_PUBLIC_API_URL ?? "") + "/api/v1";

// ─── Shared types ────────────────────────────────────────────────────

export interface IntakePayload {
  full_name: string;
  birth_date: string; // YYYY-MM-DD
  birth_time?: string | null; // HH:MM or null
  birth_timezone?: string | null; // IANA name, e.g. "America/Toronto"
  birth_city?: string | null;
  intention: string; // Primary intention (first selected) — backward compat for report creation
  intentions?: string[]; // All selected intentions (1-3)
  assessment_responses: Record<string, number>;
  wealth_context?: {
    income_range?: string | null;
    has_investments?: boolean | null;
    has_business?: boolean | null;
    has_real_estate?: boolean | null;
    dependents?: number | null;
    debt_level?: string | null;
    financial_goal?: string | null;
  } | null;
}

export interface ReportRequest {
  intake: IntakePayload;
  modules?: string[];
  tone?: string;
}

export interface ReportStatus {
  id: string;
  status: "pending" | "generating" | "complete" | "failed";
  created_at: string;
  updated_at: string | null;
}

// ─── Identity sub-types ──────────────────────────────────────────────

export interface NumerologyProfile {
  life_path: number;
  expression: number;
  soul_urge: number;
  personality: number;
  personal_year: number;
  personal_month: number;
  maturity: number;
  is_master_number: boolean;
  chaldean_name: number | null;
  calculation_system: string;
}

export interface AstrologyProfile {
  sun_sign: string;
  moon_sign: string;
  rising_sign: string | null;
  sun_degree: number;
  moon_degree: number;
  rising_degree: number | null;
  venus_retrograde: boolean;
  mercury_retrograde: boolean;
}

export interface ArchetypeProfile {
  primary: string;
  secondary: string | null;
  shadow: string;
  shadow_secondary: string | null;
  light_qualities: string[];
  shadow_qualities: string[];
}

export interface BigFiveScores {
  openness: number;
  conscientiousness: number;
  extraversion: number;
  agreeableness: number;
  neuroticism: number;
}

export interface PersonalityProfile {
  big_five: BigFiveScores;
  attachment_style: string;
  enneagram_type: number | null;
  enneagram_wing: number | null;
}

export interface IdentityLayer {
  numerology: NumerologyProfile;
  astrology: AstrologyProfile;
  archetype: ArchetypeProfile;
  personality: PersonalityProfile;
  strengths_map: string[];
}

// ─── Report response ─────────────────────────────────────────────────

export interface ReportResponse {
  id: string;
  status: string;
  result: {
    profile_summary?: {
      identity?: IdentityLayer;
      [key: string]: unknown;
    };
    narratives?: Record<
      string,
      { text: string; disclaimers?: string[]; ethics_passed?: boolean }
    >;
    [key: string]: unknown;
  } | null;
  error: string | null;
  created_at: string;
  updated_at: string | null;
}

// ─── Numerology endpoint types ───────────────────────────────────────

export interface NumerologyResponse {
  life_path: number;
  expression: number;
  soul_urge: number;
  personality: number;
  personal_year: number;
  personal_month: number;
  maturity: number;
  is_master_number: boolean;
  chaldean_name: number | null;
  system: string;
  name_used: string;
  birth_date: string;
}

// ─── Astrology endpoint types ────────────────────────────────────────

export interface AstrologyResponse {
  sun_sign: string;
  sun_degree: number;
  moon_sign: string;
  moon_degree: number;
  rising_sign: string | null;
  rising_degree: number | null;
  mercury_retrograde: boolean;
  venus_retrograde: boolean;
  birth_date: string;
  calculation_note: string | null;
}

// ─── Healing types ──────────────────────────────────────────────────

export interface ModalityResponse {
  name: string;
  skill_trigger: string;
  category: string;
  description: string;
  contraindications: string[];
  min_difficulty: string;
  traditions: string[];
  evidence_level: string;
}

export interface ModalityListResponse {
  modalities: ModalityResponse[];
  total: number;
}

export interface HealingMatchResponse {
  modality: string;
  skill_trigger: string;
  preference_score: number;
  contraindicated: boolean;
  difficulty_level: string;
}

export interface HealingMatchListResponse {
  matches: HealingMatchResponse[];
  total: number;
}

export interface BreathworkResponse {
  name: string;
  inhale_seconds: number;
  hold_seconds: number;
  exhale_seconds: number;
  hold_empty_seconds: number;
  cycles: number;
  difficulty: string;
  description: string;
}

// ─── Wealth types ───────────────────────────────────────────────────

export interface WealthProfileResponse {
  wealth_archetype: string;
  description: string;
  primary_levers: string[];
  strengths: string[];
  blind_spots: string[];
  recommended_actions: string[];
  scores: Record<string, number>;
}

export interface PlanPhaseResponse {
  name: string;
  days: [number, number];
  focus_lever: string;
  actions: string[];
  milestones: string[];
}

export interface WealthPlanResponse {
  wealth_archetype: string;
  phases: PlanPhaseResponse[];
  daily_habits: string[];
  weekly_reviews: string[];
}

export interface LeverResponse {
  levers: string[];
}

// ─── Creative types ─────────────────────────────────────────────────

export interface GuilfordScoresResponse {
  fluency: number;
  flexibility: number;
  originality: number;
  elaboration: number;
  sensitivity: number;
  redefinition: number;
}

export interface StyleFingerprintResponse {
  guilford_summary: Record<string, unknown>;
  dna_summary: Record<string, unknown>;
  dominant_components: string[];
  creative_style: string;
  overall_score: number;
  strengths: string[];
  growth_areas: string[];
  recommended_mediums: string[];
}

export interface ProjectResponse {
  title: string;
  description: string;
  type: string;
  medium: string;
  skill_level: string;
}

export interface ProjectListResponse {
  projects: ProjectResponse[];
  total: number;
  orientation: string;
}

// ─── Perspective types ──────────────────────────────────────────────

export interface BiasDetectResponse {
  biases_detected: Array<Record<string, unknown>>;
  total: number;
  disclaimer: string;
}

export interface KeganAssessResponse {
  stage: string;
  stage_number: number;
  name: string;
  description: string;
  strengths: string[];
  growth_edges: string[];
  growth_practices: string[];
  supportive_environments: string[];
  encouragement: string;
  methodology: string;
}

// ─── API functions ───────────────────────────────────────────────────

class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

// Pydantic's structured issue list can contain the original input, including
// private text. Only user-facing string details belong in an Error message.
function responseMessage(body: unknown, fallback: string): string {
  if (typeof body !== "object" || !body || !("detail" in body)) return fallback;
  return typeof body.detail === "string" && body.detail.trim() ? body.detail : fallback;
}

// Maximum time to wait for any single API request before giving up.  Without
// this, a hung connection (e.g. an unreachable or unresponsive API origin on a
// deployed site) never settles, so callers that gate UI on the promise — the
// dashboard "Loading your profile…" spinner, ProtectedRoute, etc. — spin
// forever with no error and no recovery.  Aborting turns an indefinite hang
// into a recoverable ApiError the UI can surface.
const REQUEST_TIMEOUT_MS = 20000;

function createAbortError(): Error {
  if (typeof DOMException !== "undefined") {
    return new DOMException("Aborted", "AbortError");
  }
  const err = new Error("Aborted");
  err.name = "AbortError";
  return err;
}

function awaitWithAbort<T>(
  promise: Promise<T>,
  signal?: AbortSignal | null,
): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(createAbortError());
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(createAbortError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

/**
 * `fetch` with a hard timeout.  Aborts the request after
 * `REQUEST_TIMEOUT_MS` and converts the resulting abort into an ApiError so
 * the UI fails gracefully instead of hanging.  If the caller supplies its own
 * `signal` (e.g. for unmount cancellation), it is honoured as well.
 */
async function fetchWithTimeout(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const callerSignal = init?.signal ?? undefined;
  if (callerSignal?.aborted) {
    throw createAbortError();
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  const onCallerAbort = () => controller.abort();
  if (callerSignal) {
    callerSignal.addEventListener("abort", onCallerAbort, {
      once: true,
    });
  }
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } catch (err) {
    // Distinguish our timeout from a caller-initiated abort: rethrow the
    // latter untouched so callers can ignore it, but surface the former as a
    // friendly, recoverable error.
    if (
      (err instanceof DOMException || err instanceof Error) &&
      err.name === "AbortError" &&
      !callerSignal?.aborted
    ) {
      throw new ApiError(
        0,
        "Request timed out. Please check your connection and try again.",
      );
    }
    throw err;
  } finally {
    clearTimeout(timer);
    callerSignal?.removeEventListener("abort", onCallerAbort);
  }
}

/** Map an ApiError from an auth endpoint to a user-friendly message. */
export function friendlyAuthError(
  err: unknown,
  context: "login" | "signup" | "forgot-password" | "reset-password",
): string {
  if (!(err instanceof ApiError)) {
    return "An unexpected error occurred";
  }
  // Connection refused / DNS failure
  if (err.status === 0 || err.status === 404) {
    return "Unable to connect to server. Please try again.";
  }
  if (err.status === 500) {
    return "Something went wrong. Please try again.";
  }
  if (context === "login" && err.status === 401) {
    return "Invalid email or password";
  }
  if (context === "signup") {
    if (err.status === 403) return "Invalid invitation code";
    if (err.status === 409) return "An account with this email already exists";
  }
  // 400 validation — show the backend's detail message
  if (err.status === 400 && err.message && err.message !== `HTTP 400`) {
    return err.message;
  }
  return err.message || "An unexpected error occurred";
}

// Auth endpoints where a 401 is a real auth failure (e.g. wrong password) or
// would recurse, never an expired session cookie to refresh.
const NO_REFRESH_AUTH_PATHS = new Set([
  "/auth/login",
  "/auth/register",
  "/auth/refresh",
  "/auth/logout",
  "/auth/forgot-password",
  "/auth/reset-password",
  "/auth/waitlist",
]);

function shouldAttemptRefresh(url: string, skipAuthRefresh: boolean): boolean {
  if (skipAuthRefresh || typeof window === "undefined") return false;
  const withoutQuery = url.split(/[?#]/, 1)[0];
  if (withoutQuery.startsWith(BASE)) {
    const suffix = withoutQuery.slice(BASE.length);
    if (NO_REFRESH_AUTH_PATHS.has(suffix)) return false;
  }
  return true;
}

// Coalesce concurrent 401 refreshes onto one cookie-backed /auth/refresh call,
// and isolate retries from explicit login/register/logout transitions.
let inflightRefresh: Promise<boolean> | null = null;
let refreshController: AbortController | null = null;
let sessionEpoch = 0;

export function resetRefreshState(): void {
  sessionEpoch += 1;
  refreshController?.abort();
  refreshController = null;
  inflightRefresh = null;
}

async function performRefresh(signal: AbortSignal): Promise<boolean> {
  clearLegacyAuthTokens();
  try {
    const refreshRes = await fetchWithTimeout(`${BASE}/auth/refresh`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
      signal,
    });
    return refreshRes.ok;
  } catch {
    return false;
  }
}

async function refreshSession(signal?: AbortSignal | null): Promise<boolean> {
  if (signal?.aborted) {
    throw createAbortError();
  }
  if (!inflightRefresh) {
    refreshController = new AbortController();
    const refreshPromise = performRefresh(refreshController.signal).finally(() => {
      if (inflightRefresh === refreshPromise) {
        inflightRefresh = null;
        refreshController = null;
      }
    });
    inflightRefresh = refreshPromise;
  }
  return awaitWithAbort(inflightRefresh, signal);
}

interface InternalRequestOptions {
  allow202?: boolean;
  skipAuthRefresh?: boolean;
}

async function request<T>(
  url: string,
  options?: RequestInit,
  internal: boolean | InternalRequestOptions = false,
): Promise<T> {
  const { allow202 = false, skipAuthRefresh = false } =
    typeof internal === "boolean" ? { allow202: internal } : internal;

  const requestEpoch = sessionEpoch;
  const callerSignal = options?.signal ?? undefined;
  const fetchInit: RequestInit = {
    ...options,
    credentials: "include",
    cache: "no-store",
    referrerPolicy: "no-referrer",
    headers: {
      "Content-Type": "application/json",
      ...options?.headers,
    },
  };

  let res = await fetchWithTimeout(url, fetchInit);

  // Attempt cookie session refresh on 401 for authenticated endpoints.
  // httpOnly cookies are the sole browser session authority; never read or
  // write localStorage tokens or override cookies with a legacy Bearer header.
  if (res.status === 401 && requestEpoch === sessionEpoch && shouldAttemptRefresh(url, skipAuthRefresh)) {
    if (callerSignal?.aborted) {
      throw createAbortError();
    }
    const refreshed = await refreshSession(callerSignal);
    if (callerSignal?.aborted) {
      throw createAbortError();
    }
    if (refreshed && sessionEpoch === requestEpoch) {
      res = await fetchWithTimeout(url, fetchInit);
    }
  }

  // 202 is used for "still generating" status — throw so callers can
  // handle polling.  Callers that expect 202 as a success (e.g. report
  // creation) pass allow202=true to receive the parsed body instead.
  if (res.status === 202 && !allow202) {
    const body = await res
      .json()
      .catch(() => ({ detail: "Still processing" }));
    throw new ApiError(202, responseMessage(body, "Still processing"));
  }

  if (!res.ok) {
    // A plan refusal has a structured `detail` object, so the generic
    // path below would stringify it to "[object Object]" and show that
    // to a user. It is also not a fault, so it gets its own type and
    // renders as an upsell.
    const gate = await readPlanGate(res);
    if (gate) throw gate;

    const body = await res.json().catch(() => ({ detail: "Unknown error" }));
    throw new ApiError(res.status, responseMessage(body, `HTTP ${res.status}`));
  }

  if (res.status === 204) return undefined as T;
  return res.json();
}

// ─── Reports ────────────────────────────────────────────────────────

export async function createReport(
  intake: IntakePayload,
  modules: string[] = ["full"],
  tone: string = "balanced",
  userId?: string,
): Promise<ReportStatus> {
  return request<ReportStatus>(
    `${BASE}/reports`,
    {
      method: "POST",
      body: JSON.stringify({ intake, modules, tone, user_id: userId }),
    },
    true, // POST /reports returns 202 on success — don't throw
  );
}

// ─── Free assessment summary (#343) ─────────────────────────────────
// Deterministic scoring of the Discover answers: no plan gate, no AI,
// no report. The summary stores nothing; saving answers is a separate,
// explicit call that names the account the page was opened for.

export interface AssessmentSummary {
  big_five: BigFiveScores;
  attachment_style: string | null;
  risk_tolerance: "conservative" | "moderate" | "aggressive" | null;
  creative_strengths: string[];
  perspective: { stage: string; name: string; description: string } | null;
  next_step: "purpose" | "practice";
}

export async function getAssessmentSummary(
  responses: Record<string, number>,
): Promise<AssessmentSummary> {
  return request<AssessmentSummary>(`${BASE}/assessment/summary`, {
    method: "POST",
    body: JSON.stringify({ responses }),
  });
}

export async function saveAssessmentAnswers(
  userId: string,
  responses: Record<string, number>,
): Promise<{ user_id: string; saved: number }> {
  return request(`${BASE}/assessment/answers`, {
    method: "PUT",
    body: JSON.stringify({ user_id: userId, responses }),
  });
}

export async function fetchReportStatus(id: string, signal?: AbortSignal): Promise<ReportStatus> {
  return request<ReportStatus>(`${BASE}/reports/${encodeURIComponent(id)}/status`, {
    signal,
    cache: "no-store",
  });
}

export async function getReport(
  id: string,
  signal?: AbortSignal,
): Promise<ReportResponse> {
  return request<ReportResponse>(
    `${BASE}/reports/${encodeURIComponent(id)}`,
    { signal },
  );
}

/**
 * Fetch a finished report's PDF. The PDF renders after the narrative, so a
 * 404 on a complete report usually means "not ready yet": callers offer a
 * retry. 402/429 plan refusals throw PlanGateError, like `request`.
 */
export async function downloadReportPdf(id: string): Promise<Blob> {
  const url = `${BASE}/reports/${encodeURIComponent(id)}/pdf`;
  const init: RequestInit = {
    credentials: "include",
    cache: "no-store",
    referrerPolicy: "no-referrer",
  };
  // Same cookie refresh as `request`, which can't be reused here because
  // it parses every success as JSON.
  const requestEpoch = sessionEpoch;
  let res = await fetchWithTimeout(url, init);
  if (
    res.status === 401 &&
    requestEpoch === sessionEpoch &&
    shouldAttemptRefresh(url, false) &&
    (await refreshSession()) &&
    requestEpoch === sessionEpoch
  ) {
    res = await fetchWithTimeout(url, init);
  }
  if (!res.ok) {
    const gate = await readPlanGate(res);
    if (gate) throw gate;
    throw new ApiError(res.status, `HTTP ${res.status}`);
  }
  return res.blob();
}

export interface ReportListItem {
  id: string;
  status: string;
  result: Record<string, unknown> | null;
  error: string | null;
  created_at: string;
  updated_at: string | null;
}

export interface ReportListResponse {
  reports: ReportListItem[];
  count: number;
  skip: number;
  limit: number;
}

export async function listUserReports(
  userId: string,
  opts?: { skip?: number; limit?: number },
): Promise<ReportListResponse> {
  const params = new URLSearchParams();
  if (opts?.skip) params.set("skip", String(opts.skip));
  if (opts?.limit) params.set("limit", String(opts.limit));
  const query = params.toString();
  return request<ReportListResponse>(
    `${BASE}/reports/user/${encodeURIComponent(userId)}${query ? `?${query}` : ""}`,
  );
}

// ─── Numerology ─────────────────────────────────────────────────────

export async function getNumerology(
  name: string,
  birthDate?: string,
  system: string = "pythagorean",
): Promise<NumerologyResponse> {
  const params = new URLSearchParams();
  if (birthDate) params.set("birth_date", birthDate);
  if (system !== "pythagorean") params.set("system", system);
  const query = params.toString();
  return request<NumerologyResponse>(
    `${BASE}/numerology/${encodeURIComponent(name)}${query ? `?${query}` : ""}`,
  );
}

// ─── Astrology ──────────────────────────────────────────────────────

export async function getAstrology(
  birthDate: string,
  birthTime?: string,
  birthCity?: string,
): Promise<AstrologyResponse> {
  const params = new URLSearchParams();
  if (birthTime) params.set("birth_time", birthTime);
  if (birthCity) params.set("birth_city", birthCity);
  const query = params.toString();
  return request<AstrologyResponse>(
    `${BASE}/astrology/${birthDate}${query ? `?${query}` : ""}`,
  );
}

// ─── Healing ────────────────────────────────────────────────────────

export async function getHealingModalities(): Promise<ModalityListResponse> {
  return request<ModalityListResponse>(`${BASE}/healing/modalities`);
}

export async function getHealingMatch(
  profile: Record<string, unknown>,
): Promise<HealingMatchListResponse> {
  return request<HealingMatchListResponse>(`${BASE}/healing/match`, {
    method: "POST",
    body: JSON.stringify(profile),
  });
}

export async function getBreathwork(
  intention: string,
): Promise<BreathworkResponse> {
  return request<BreathworkResponse>(
    `${BASE}/healing/breathwork/${encodeURIComponent(intention)}`,
  );
}

// ─── Healing Skills ─────────────────────────────────────────────────

export interface HealingSkill {
  name: string;
  modality: string;
  title: string;
  description: string;
  steps: string[];
  evidence_rating: "A" | "B" | "C" | "D";
  contraindications: string[];
  duration_minutes: number;
  /**
   * Licensing metadata, the same four fields and the same rules as
   * `PackManifest`. The engine schema defaults `license` and
   * `attribution` for bundled content and requires an external skills
   * directory to declare its own, so both always arrive filled in.
   * `source_url` is the only one that can be absent.
   */
  license: string;
  attribution: string;
  source_url: string | null;
  bundled: boolean;
}

export async function listHealingSkills(
  modality?: string,
  signal?: AbortSignal,
): Promise<HealingSkill[]> {
  const params = modality
    ? `?modality=${encodeURIComponent(modality)}`
    : "";
  return request<HealingSkill[]>(`${BASE}/healing/skills${params}`, { signal });
}

export async function getHealingSkill(
  name: string,
  signal?: AbortSignal,
): Promise<HealingSkill> {
  return request<HealingSkill>(
    `${BASE}/healing/skills/${encodeURIComponent(name)}`,
    { signal },
  );
}

// ─── Biorhythm ──────────────────────────────────────────────────────

export interface BiorhythmResult {
  date: string;
  physical: number;
  emotional: number;
  intellectual: number;
  days_alive: number;
}

export interface BiorhythmRangeResponse {
  results: BiorhythmResult[];
  days_requested: number;
  evidence_rating: string;
  methodology_note: string;
}

export async function getBiorhythmRange(
  birthDate: string,
  startDate: string,
  days: number = 30,
): Promise<BiorhythmRangeResponse> {
  return request<BiorhythmRangeResponse>(`${BASE}/biorhythm/range`, {
    method: "POST",
    body: JSON.stringify({
      birth_date: birthDate,
      start_date: startDate,
      days,
    }),
  });
}

// ─── Wealth ─────────────────────────────────────────────────────────

export async function getWealthProfile(
  data: Record<string, unknown>,
): Promise<WealthProfileResponse> {
  return request<WealthProfileResponse>(`${BASE}/wealth/profile`, {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export async function getWealthPlan(
  data: Record<string, unknown>,
): Promise<WealthPlanResponse> {
  return request<WealthPlanResponse>(`${BASE}/wealth/plan`, {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export async function getWealthLevers(
  data: Record<string, unknown>,
): Promise<LeverResponse> {
  return request<LeverResponse>(`${BASE}/wealth/levers`, {
    method: "POST",
    body: JSON.stringify(data),
  });
}

// ─── Creative ───────────────────────────────────────────────────────

export async function getCreativeAssessment(
  responses: Record<string, number>,
): Promise<GuilfordScoresResponse> {
  return request<GuilfordScoresResponse>(`${BASE}/creative/assessment`, {
    method: "POST",
    body: JSON.stringify({ responses }),
  });
}

export async function getCreativeStyle(
  data: Record<string, unknown>,
): Promise<StyleFingerprintResponse> {
  return request<StyleFingerprintResponse>(`${BASE}/creative/style`, {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export async function getCreativeProjects(
  data: Record<string, unknown>,
): Promise<ProjectListResponse> {
  return request<ProjectListResponse>(`${BASE}/creative/projects`, {
    method: "POST",
    body: JSON.stringify(data),
  });
}

// ─── Perspective ────────────────────────────────────────────────────

export async function detectBiases(text: string): Promise<BiasDetectResponse> {
  return request<BiasDetectResponse>(`${BASE}/perspective/biases/detect`, {
    method: "POST",
    body: JSON.stringify({ text }),
  });
}

export async function getKeganAssessment(
  responses: Record<string, unknown>,
): Promise<KeganAssessResponse> {
  return request<KeganAssessResponse>(`${BASE}/perspective/kegan/assess`, {
    method: "POST",
    body: JSON.stringify({ responses }),
  });
}

// ─── Journal ──────────────────────────────────────────────────────

export interface JournalEntry {
  id: string;
  user_id: string;
  system: string;
  entry_type: string;
  title: string;
  content: string;
  tags: string[];
  mood_score: number | null;
  created_at: string;
  updated_at: string;
}

export interface JournalListResponse {
  entries: JournalEntry[];
  total: number;
  page: number;
  per_page: number;
}

export interface JournalStatsResponse {
  total_entries: number;
  entries_by_system: Record<string, number>;
  entries_by_type: Record<string, number>;
  average_mood: number | null;
  streak_days: number;
  tags_used: string[];
}

export async function createJournalEntry(
  data: Record<string, unknown>,
): Promise<JournalEntry> {
  return request<JournalEntry>(`${BASE}/journal`, {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export async function getJournalEntries(
  userId: string,
  opts?: {
    system?: string;
    entryType?: string;
    page?: number;
    perPage?: number;
  },
): Promise<JournalListResponse> {
  const params = new URLSearchParams({ user_id: userId });
  if (opts?.system) params.set("system", opts.system);
  if (opts?.entryType) params.set("entry_type", opts.entryType);
  if (opts?.page) params.set("page", String(opts.page));
  if (opts?.perPage) params.set("per_page", String(opts.perPage));
  return request<JournalListResponse>(`${BASE}/journal?${params}`);
}

export async function getJournalStats(
  userId: string,
): Promise<JournalStatsResponse> {
  return request<JournalStatsResponse>(`${BASE}/journal/stats/${userId}`);
}

export async function updateJournalEntry(
  entryId: string,
  data: Record<string, unknown>,
): Promise<JournalEntry> {
  return request<JournalEntry>(`${BASE}/journal/${entryId}`, {
    method: "PUT",
    body: JSON.stringify(data),
  });
}

export async function deleteJournalEntry(entryId: string): Promise<void> {
  return request<void>(`${BASE}/journal/${entryId}`, {
    method: "DELETE",
  });
}

// ─── Outcomes ─────────────────────────────────────────────────────

export interface SystemProgress {
  system: string;
  engagement_score: number;
  milestones_total: number;
  milestones_completed: number;
  completion_pct: number;
  active_days: number;
  last_activity: string | null;
}

export interface OutcomeSummary {
  user_id: string;
  overall_score: number;
  systems: SystemProgress[];
  total_milestones: number;
  completed_milestones: number;
  total_journal_entries: number;
  active_plan_day: number | null;
  generated_at: string;
}

export async function getOutcomeSummary(
  userId: string,
  journalCount?: number,
): Promise<OutcomeSummary> {
  const params = new URLSearchParams();
  if (journalCount !== undefined)
    params.set("journal_count", String(journalCount));
  const query = params.toString();
  return request<OutcomeSummary>(
    `${BASE}/outcomes/summary/${userId}${query ? `?${query}` : ""}`,
  );
}

export async function createMilestone(
  data: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(`${BASE}/outcomes/milestones`, {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export async function logActivity(
  data: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(`${BASE}/outcomes/activity`, {
    method: "POST",
    body: JSON.stringify(data),
  });
}

// ─── Auth ──────────────────────────────────────────────────────────

export interface TokenResponse {
  access_token: string;
  refresh_token: string;
  token_type: string;
}

export interface AuthUser {
  id: string;
  email: string;
  version: string;
  created_at: string;
  is_admin: boolean;
}

export async function registerUser(
  email: string,
  password: string,
  promoCode: string,
): Promise<TokenResponse> {
  resetRefreshState();
  clearLegacyAuthTokens();
  const tokens = await request<TokenResponse>(
    `${BASE}/auth/register`,
    {
      method: "POST",
      body: JSON.stringify({ email, password, promo_code: promoCode }),
    },
    { skipAuthRefresh: true },
  );
  resetRefreshState();
  return tokens;
}

export async function loginUser(
  email: string,
  password: string,
): Promise<TokenResponse> {
  resetRefreshState();
  clearLegacyAuthTokens();
  const tokens = await request<TokenResponse>(
    `${BASE}/auth/login`,
    {
      method: "POST",
      body: JSON.stringify({ email, password }),
    },
    { skipAuthRefresh: true },
  );
  resetRefreshState();
  return tokens;
}

export async function getSession(
  signal?: AbortSignal,
): Promise<AuthUser | null> {
  const user = await request<AuthUser | null | undefined>(
    `${BASE}/auth/refresh/session`,
    signal ? { signal } : undefined,
  );
  return user ?? null;
}

export async function getMe(signal?: AbortSignal): Promise<AuthUser> {
  return request<AuthUser>(`${BASE}/auth/me`, signal ? { signal } : undefined);
}

export async function logoutUser(): Promise<{ message: string }> {
  resetRefreshState();
  clearLegacyAuthTokens();
  try {
    return await request<{ message: string }>(
      `${BASE}/auth/logout`,
      {
        method: "POST",
      },
      { skipAuthRefresh: true },
    );
  } finally {
    resetRefreshState();
    clearLegacyAuthTokens();
  }
}

export async function forgotPassword(
  email: string,
): Promise<{ message: string }> {
  return request<{ message: string }>(
    `${BASE}/auth/forgot-password`,
    {
      method: "POST",
      body: JSON.stringify({ email }),
    },
    { skipAuthRefresh: true },
  );
}

export async function resetPassword(
  token: string,
  newPassword: string,
): Promise<{ message: string }> {
  return request<{ message: string }>(
    `${BASE}/auth/reset-password`,
    {
      method: "POST",
      body: JSON.stringify({ token, new_password: newPassword }),
    },
    { skipAuthRefresh: true },
  );
}

// ─── Integration / Cross-System types ────────────────────────────

export interface BridgeInsightResponse {
  source_system: string;
  target_system: string;
  bridge_type: string;
  insight: string;
  action: string;
  confidence: number;
}

export interface ProfileSynthesisRequest {
  numerology?: Record<string, unknown> | null;
  archetype?: Record<string, unknown> | null;
  personality?: Record<string, unknown> | null;
  wealth_archetype?: string | null;
  creative_style?: string | null;
  kegan_stage?: number | null;
}

export interface IntakeProfileData {
  full_name: string;
  birth_date: string;
  birth_time?: string | null;
  birth_timezone?: string | null;
  birth_city?: string | null;
  intention: string;
  intentions: string[];
  assessment_responses?: Record<string, unknown> | null;
  family_structure?: string | null;
  wealth_context?: IntakePayload["wealth_context"];
}

export interface ProfileResponse {
  id: string;
  version: string;
  created_at: string | null;
  updated_at: string | null;
  intake: IntakeProfileData | null;
  identity: Record<string, unknown> | null;
  healing: Record<string, unknown> | null;
  wealth: Record<string, unknown> | null;
  creative: Record<string, unknown> | null;
  perspective: Record<string, unknown> | null;
}

// ─── Cross-system bridges ───────────────────────────────────────

export interface BridgeResponse {
  id: string;
  name: string;
  source_system: string;
  target_system: string;
  description: string;
  insight_keys: string[];
}

export async function getBridges(
  source?: string,
): Promise<BridgeResponse[]> {
  const params = new URLSearchParams();
  if (source) params.set("source", source);
  const qs = params.toString();
  return request<BridgeResponse[]>(
    `${BASE}/bridges${qs ? `?${qs}` : ""}`,
  );
}

// ─── Integration API functions ────────────────────────────────────

export async function synthesizeCrossSystems(
  data: ProfileSynthesisRequest,
): Promise<BridgeInsightResponse[]> {
  return request<BridgeInsightResponse[]>(`${BASE}/integration/synthesize`, {
    method: "POST",
    body: JSON.stringify(data),
  });
}

// ─── Spiral routing ──────────────────────────────────────────────

export interface SpiralRouteResult {
  primary_system: string;
  recommendations: {
    system: string;
    score: number;
    reason: string;
    entry_action: string;
    priority: number;
  }[];
  for_you_today: string;
  evidence_level: string;
  calculation_type: string;
  methodology: string;
}

export async function getSpiralRoute(
  intention: string,
): Promise<SpiralRouteResult> {
  return request<SpiralRouteResult>(`${BASE}/spiral/route`, {
    method: "POST",
    body: JSON.stringify({ intention }),
  });
}

// ─── Healing Spiral Route ─────────────────────────────────────────────

export interface HealingSpiralModality {
  modality: string;
  category: string;
  description: string;
  evidence_level: string;
  entry_action: string;
}

export interface HealingSpiralRouteResponse {
  primary_system: string;
  healing_rank: number;
  healing_score: number;
  healing_reason: string;
  healing_entry_action: string;
  for_you_today: string;
  recommended_modalities: HealingSpiralModality[];
  evidence_level: string;
  calculation_type: string;
}

export async function getHealingSpiralRoute(opts?: {
  intention?: string;
  lifePath?: number;
  personalityOpenness?: number;
  personalityNeuroticism?: number;
}): Promise<HealingSpiralRouteResponse> {
  const params = new URLSearchParams();
  if (opts?.intention) params.set("intention", opts.intention);
  if (opts?.lifePath != null) params.set("life_path", String(opts.lifePath));
  if (opts?.personalityOpenness != null)
    params.set("personality_openness", String(opts.personalityOpenness));
  if (opts?.personalityNeuroticism != null)
    params.set("personality_neuroticism", String(opts.personalityNeuroticism));
  const query = params.toString();
  return request<HealingSpiralRouteResponse>(
    `${BASE}/healing/spiral-route${query ? `?${query}` : ""}`,
  );
}

// ─── Profile API functions ────────────────────────────────────────

export async function getProfile(userId: string): Promise<ProfileResponse> {
  return request<ProfileResponse>(
    `${BASE}/profile/${encodeURIComponent(userId)}`,
    { cache: "no-store" },
  );
}

// ─── Profile Completeness ────────────────────────────────────────────

export interface SectionCompleteness {
  complete: boolean;
  answered: number;
  total: number;
}

export interface CompletenessResponse {
  big_five: SectionCompleteness;
  attachment: SectionCompleteness;
  risk_tolerance: SectionCompleteness;
  enneagram: SectionCompleteness;
  perspective: SectionCompleteness;
  creativity: SectionCompleteness;
  identity_computed: boolean;
  overall_pct: number;
  total_answered: number;
  total_questions: number;
}

export async function getCompleteness(
  userId: string,
): Promise<CompletenessResponse> {
  return request<CompletenessResponse>(
    `${BASE}/profile/${encodeURIComponent(userId)}/completeness`,
  );
}

// ─── Profile Reassess ────────────────────────────────────────────────

export interface ReassessResponse {
  system: string;
  status: string;
  updated_data: Record<string, unknown>;
  narrative: string | null;
}

export async function reassessProfile(
  userId: string,
  system: string,
  assessmentResponses: Record<string, unknown>,
  regenerateNarrative = false,
): Promise<ReassessResponse> {
  return request<ReassessResponse>(
    `${BASE}/profile/${encodeURIComponent(userId)}/layers/${system}/reassess`,
    {
      method: "PATCH",
      body: JSON.stringify({
        assessment_responses: assessmentResponses,
        regenerate_narrative: regenerateNarrative,
      }),
    },
  );
}

export async function saveIntake(
  userId: string,
  data: {
    full_name: string;
    birth_date: string;
    birth_time?: string | null;
    birth_timezone?: string | null;
    birth_city?: string | null;
    intention: string;
    intentions: string[];
    wealth_context?: IntakePayload["wealth_context"];
  },
): Promise<ProfileResponse> {
  return request<ProfileResponse>(
    `${BASE}/profile/${encodeURIComponent(userId)}/intake`,
    {
      method: "PUT",
      body: JSON.stringify({ data }),
    },
  );
}

// ─── Admin types ──────────────────────────────────────────────────

export interface AdminUser {
  id: string;
  email: string | null;
  is_admin: boolean;
  is_active: boolean;
  created_at: string;
  last_login_at: string | null;
  invite_code_used: string | null;
}

export interface AdminUserDetail extends AdminUser {
  version: string;
  updated_at: string;
  has_intake: boolean;
  has_identity: boolean;
  has_healing: boolean;
  has_wealth: boolean;
  has_creative: boolean;
  has_perspective: boolean;
}

export interface PaginatedUsers {
  users: AdminUser[];
  total: number;
  page: number;
  per_page: number;
}

export interface InviteCode {
  id: number;
  code: string;
  created_by: string | null;
  max_uses: number;
  uses_count: number;
  expires_at: string | null;
  is_active: boolean;
  note: string | null;
  created_at: string;
  updated_at: string;
}

export interface PaginatedInviteCodes {
  codes: InviteCode[];
  total: number;
  page: number;
  per_page: number;
}

export interface AnalyticsOverview {
  total_users: number;
  active_users: number;
  admin_users: number;
  new_users_today: number;
  new_users_week: number;
  new_users_month: number;
  total_invite_codes: number;
  active_invite_codes: number;
  total_reports: number;
  total_journal_entries: number;
  feedback_new: number;
  feedback_total: number;
}

export interface DailyUserCount {
  date: string;
  count: number;
}

export interface UserAnalytics {
  daily_counts: DailyUserCount[];
  period_days: number;
}

export interface InviteUserResult {
  email: string;
  invite_code: string;
  email_sent: boolean;
}

export interface InviteUsersResponse {
  results: InviteUserResult[];
  total_invited: number;
  total_emails_sent: number;
}

// ─── Admin API functions ──────────────────────────────────────────

export async function adminGetUsers(opts?: {
  page?: number;
  perPage?: number;
  search?: string;
  sortBy?: string;
  sortOrder?: string;
  activeOnly?: boolean;
}): Promise<PaginatedUsers> {
  const params = new URLSearchParams();
  if (opts?.page) params.set("page", String(opts.page));
  if (opts?.perPage) params.set("per_page", String(opts.perPage));
  if (opts?.search) params.set("search", opts.search);
  if (opts?.sortBy) params.set("sort_by", opts.sortBy);
  if (opts?.sortOrder) params.set("sort_order", opts.sortOrder);
  if (opts?.activeOnly) params.set("active_only", "true");
  const query = params.toString();
  return request<PaginatedUsers>(
    `${BASE}/admin/users${query ? `?${query}` : ""}`,
  );
}

export async function adminGetUser(userId: string): Promise<AdminUserDetail> {
  return request<AdminUserDetail>(`${BASE}/admin/users/${userId}`);
}

export async function adminUpdateUserStatus(
  userId: string,
  isActive: boolean,
): Promise<AdminUser> {
  return request<AdminUser>(`${BASE}/admin/users/${userId}/status`, {
    method: "PATCH",
    body: JSON.stringify({ is_active: isActive }),
  });
}

export async function adminToggleAdmin(
  userId: string,
  isAdmin: boolean,
): Promise<AdminUser> {
  return request<AdminUser>(`${BASE}/admin/users/${userId}/admin`, {
    method: "PATCH",
    body: JSON.stringify({ is_admin: isAdmin }),
  });
}

const MAX_INVITE_CODE_ID = 2_147_483_647;

function assertPositiveInviteCodeId(codeId: number): number {
  if (
    !Number.isSafeInteger(codeId) ||
    codeId < 1 ||
    codeId > MAX_INVITE_CODE_ID
  ) {
    throw new Error("Code ID must be a positive integer.");
  }
  return codeId;
}

export interface AdminGetInviteCodesOptions {
  page?: number;
  perPage?: number;
  activeOnly?: boolean;
  codeId?: number;
  signal?: AbortSignal;
}

export async function adminGetInviteCodes(
  opts?: AdminGetInviteCodesOptions,
): Promise<PaginatedInviteCodes> {
  const params = new URLSearchParams();
  if (opts?.page) params.set("page", String(opts.page));
  if (opts?.perPage) params.set("per_page", String(opts.perPage));
  if (opts?.activeOnly) params.set("active_only", "true");
  if (opts?.codeId !== undefined) {
    params.set("code_id", String(assertPositiveInviteCodeId(opts.codeId)));
  }
  const query = params.toString();
  return request<PaginatedInviteCodes>(
    `${BASE}/admin/invite-codes${query ? `?${query}` : ""}`,
    { signal: opts?.signal, cache: "no-store" },
  );
}

export async function adminCreateInviteCode(data: {
  code?: string;
  max_uses?: number;
  expires_at?: string;
  note?: string;
}): Promise<InviteCode> {
  return request<InviteCode>(`${BASE}/admin/invite-codes`, {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export async function adminBulkCreateInviteCodes(data: {
  count: number;
  max_uses?: number;
  expires_at?: string;
  note?: string;
}): Promise<InviteCode[]> {
  return request<InviteCode[]>(`${BASE}/admin/invite-codes/bulk`, {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export async function adminUpdateInviteCode(
  codeId: number,
  data: {
    is_active?: boolean;
    max_uses?: number;
    expires_at?: string;
    note?: string;
  },
): Promise<InviteCode> {
  const safeId = assertPositiveInviteCodeId(codeId);
  return request<InviteCode>(`${BASE}/admin/invite-codes/${safeId}`, {
    method: "PATCH",
    body: JSON.stringify(data),
  });
}

export async function adminDeleteInviteCode(codeId: number): Promise<void> {
  const safeId = assertPositiveInviteCodeId(codeId);
  await request<void>(`${BASE}/admin/invite-codes/${safeId}`, {
    method: "DELETE",
  });
}

export async function adminInviteUsers(data: {
  emails: string[];
  note?: string;
  expires_in_days?: number;
}): Promise<InviteUsersResponse> {
  return request<InviteUsersResponse>(`${BASE}/admin/invite`, {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export async function adminGetAnalyticsOverview(): Promise<AnalyticsOverview> {
  return request<AnalyticsOverview>(`${BASE}/admin/analytics/overview`);
}

export async function adminGetUserAnalytics(
  days?: number,
): Promise<UserAnalytics> {
  const params = days ? `?days=${days}` : "";
  return request<UserAnalytics>(`${BASE}/admin/analytics/users${params}`);
}

// ─── Waitlist types ───────────────────────────────────────────────

export type WaitlistInterest = "beta" | "blueprint" | "pro" | "founding";

export interface GrowthWaitlist {
  total: number;
  pending: number;
  pending_backlog?: number;
  invited: number;
  registered: number;
  by_interest: Record<WaitlistInterest, number>;
}

export interface GrowthSummary {
  days: number;
  start_day: string;
  end_day: string;
  events: { day: string; channel: string; event: string; count: number }[];
  waitlist: GrowthWaitlist;
  registrations: number;
  saved_paths: number;
}

export function getGrowthSummary(days: 7 | 30 | 90, signal?: AbortSignal): Promise<GrowthSummary> {
  return request(`${BASE}/admin/growth?days=${days}`, { signal, cache: "no-store" });
}

export interface WaitlistEntry {
  id: number;
  email: string;
  interest: WaitlistInterest;
  status: "pending" | "invited" | "registered";
  invite_code_id: number | null;
  notes: string | null;
  created_at: string;
}

export interface PaginatedWaitlist {
  entries: WaitlistEntry[];
  total: number;
  page: number;
  per_page: number;
}

export interface WaitlistLookupResponse {
  entries: WaitlistEntry[];
}

export interface WaitlistInviteResult {
  entry_id: number;
  email: string;
  invite_code: string;
  email_sent: boolean;
}

export interface WaitlistInviteResponse {
  results: WaitlistInviteResult[];
  total_invited: number;
  total_emails_sent: number;
  total_skipped: number;
}

// ─── Waitlist API functions ───────────────────────────────────────

export async function joinWaitlist(
  email: string,
  interest: WaitlistInterest = "beta",
): Promise<{ message: string; already_registered: boolean }> {
  const res = await fetchWithTimeout(`${BASE}/auth/waitlist`, {
    method: "POST",
    credentials: "omit",
    referrerPolicy: "no-referrer",
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, interest }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({ detail: "Unknown error" }));
    throw new ApiError(res.status, responseMessage(body, `HTTP ${res.status}`));
  }
  return res.json();
}

export async function adminGetWaitlist(opts?: {
  page?: number;
  perPage?: number;
  status?: string;
  signal?: AbortSignal;
}): Promise<PaginatedWaitlist> {
  const params = new URLSearchParams();
  if (opts?.page) params.set("page", String(opts.page));
  if (opts?.perPage) params.set("per_page", String(opts.perPage));
  if (opts?.status) params.set("status", opts.status);
  const query = params.toString();
  return request<PaginatedWaitlist>(
    `${BASE}/admin/waitlist${query ? `?${query}` : ""}`,
    { signal: opts?.signal, cache: "no-store" },
  );
}

export async function adminLookupWaitlistByEmail(
  email: string,
  signal?: AbortSignal,
): Promise<WaitlistLookupResponse> {
  return request<WaitlistLookupResponse>(`${BASE}/admin/waitlist/lookup`, {
    method: "POST",
    body: JSON.stringify({ email }),
    signal,
    cache: "no-store",
  });
}

export async function adminInviteWaitlistEntries(data: {
  entry_ids: number[];
  expires_in_days?: number;
}): Promise<WaitlistInviteResponse> {
  return request<WaitlistInviteResponse>(`${BASE}/admin/waitlist/invite`, {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export async function adminDeleteWaitlistEntry(entryId: number): Promise<void> {
  await request<{ message: string }>(`${BASE}/admin/waitlist/${entryId}`, {
    method: "DELETE",
  });
}

// ─── Feedback types ───────────────────────────────────────────────

export interface FeedbackPayload {
  category?: string;
  message: string;
  email?: string;
  page_url?: string;
}

export interface FeedbackItem {
  id: number;
  category: string;
  message: string;
  email: string | null;
  page_url: string | null;
  status: "new" | "reviewed" | "resolved" | "dismissed";
  admin_note: string | null;
  created_at: string;
  updated_at: string;
}

export interface PaginatedFeedback {
  items: FeedbackItem[];
  total: number;
  page: number;
  per_page: number;
}

// ─── Feedback API functions ───────────────────────────────────────

export async function submitFeedback(
  payload: FeedbackPayload,
): Promise<{ id: number; message: string }> {
  const res = await fetchWithTimeout(`${BASE}/feedback`, {
    method: "POST",
    credentials: "omit",
    cache: "no-store",
    referrerPolicy: "no-referrer",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({ detail: "Unknown error" }));
    throw new ApiError(res.status, responseMessage(body, `HTTP ${res.status}`));
  }
  return res.json();
}

export async function listAdminFeedback(opts?: {
  page?: number;
  perPage?: number;
  status?: string;
  category?: string;
}): Promise<PaginatedFeedback> {
  const params = new URLSearchParams();
  if (opts?.page) params.set("page", String(opts.page));
  if (opts?.perPage) params.set("per_page", String(opts.perPage));
  if (opts?.status) params.set("status", opts.status);
  if (opts?.category) params.set("category", opts.category);
  const query = params.toString();
  // The API returns { entries: [...], total, page, per_page }.
  // Normalize to { items: [...], ... } to match PaginatedFeedback.
  const raw = await request<
    Omit<PaginatedFeedback, "items"> & {
      entries?: FeedbackItem[];
      items?: FeedbackItem[];
    }
  >(`${BASE}/admin/feedback${query ? `?${query}` : ""}`);
  return {
    ...raw,
    items: raw.items ?? raw.entries ?? [],
  };
}

export async function patchFeedback(
  feedbackId: number,
  data: {
    status?: FeedbackItem["status"];
    admin_note?: string;
  },
): Promise<FeedbackItem> {
  return request<FeedbackItem>(`${BASE}/admin/feedback/${feedbackId}`, {
    method: "PATCH",
    body: JSON.stringify(data),
  });
}

// ─── Practice ────────────────────────────────────────────────────────
//
// Every route here is auth-only. Nothing on this path is metered and
// nothing calls an LLM, so none of it can return a plan gate.
//
// `today` is required on the two read routes and is the user's *local*
// day. Build it with `localDayKey()` from `@/lib/localDay`, never from
// `toISOString()`, which is UTC.

export interface PracticeSelfCheck {
  failure_mode: string;
  question: string;
}

export interface PracticeDefinition {
  slug: string;
  title: string;
  order: number;
  summary: string;
  purposes: string[];
  category: string;
  builds_on: string[];
  related: string[];
  use_when: string[];
  description: string;
  expected_shift: string;
  applications: string[];
  daily_prompts: string[];
  self_check: PracticeSelfCheck;
  scaffold_note: string;
  duration_minutes: number;
  evidence_rating: string;
  contraindications: string[];
  tags: string[];
  featured: boolean;
}

export interface PracticeResponse {
  pack_id: string;
  progression_depth: number;
  practice: PracticeDefinition;
}

export interface PackManifest {
  schema_version: string;
  pack_id: string;
  title: string;
  summary: string;
  version: string;
  license: string;
  attribution: string;
  source_url: string | null;
  bundled: boolean;
}

export interface PackResponse {
  manifest: PackManifest;
  practice_count: number;
}

export interface ProtocolItem {
  pack_id: string;
  slug: string;
  title: string;
  /** One line saying what the practice is, so the card reads on its own. */
  summary: string;
  purpose: string;
  purposes: string[];
  category: string;
  duration_minutes: number;
  reason: string;
  reason_template: string;
}

export interface ProtocolSlotEntry {
  pack_id: string;
  slug: string;
  prompt: string;
}

export interface TodayResponse {
  day_key: string;
  generated_at: string;
  protocol_size: number;
  items: ProtocolItem[];
  slots: Record<string, ProtocolSlotEntry[]>;
}

export interface PracticeSummaryResponse {
  day_key: string;
  days_practiced_last_7: number;
  /** Oldest first: index 0 is six days before `day_key`, index 6 is it. */
  last_7: boolean[];
  by_purpose: Record<string, number>;
  total_completed: number;
}

export interface PracticeLogEntry {
  id: string;
  user_id: string;
  pack_id: string;
  practice_slug: string;
  primary_purpose: string;
  purposes: string[];
  category: string;
  status: string;
  protocol_slot: string | null;
  duration_minutes: number | null;
  occurred_at: string;
  day_key: string;
  created_at: string | null;
  reflection: string | null;
  self_check_response: string | null;
  /** Null when the completion has no integration entry yet. */
  integration?: PracticeLogIntegration | null;
}

/** Which parts of a completion's integration entry hold an answer. Never the text. */
export interface PracticeLogIntegration {
  capacity_answered: boolean;
  note_answered: boolean;
  /**
   * Whether each prompt's own save has landed. Null means nobody can say
   * (an entry from before the markers, or a save that named no `source`),
   * and should be read as unanswered.
   */
  self_check_saved: boolean | null;
  reading_saved: boolean | null;
}

export interface PracticeLogListResponse {
  entries: PracticeLogEntry[];
  /**
   * How many rows match the filter, which can exceed `entries.length`.
   * A caller deciding something from the rows has to read this too, or
   * it is deciding from one page and calling it the whole day.
   */
  total: number;
  page: number;
  per_page: number;
}

export interface PracticeLogCreate {
  pack_id: string;
  practice_slug: string;
  day_key: string;
  status?: "completed" | "skipped" | "started";
  protocol_slot?: "morning" | "day" | "evening" | "unscheduled" | null;
  duration_minutes?: number | null;
  reflection?: string | null;
  self_check_response?: string | null;
}

export interface IntegrationEntry {
  id: string;
  user_id: string;
  practice_log_id: string | null;
  intention_entry_id: string | null;
  reflection_entry_id: string | null;
  purpose: string;
  capacity_delta: number | null;
  note: string | null;
  created_at: string | null;
}

export interface IntegrationCreate {
  practice_log_id: string;
  intention_entry_id?: string | null;
  reflection_entry_id?: string | null;
  capacity_delta?: number | null;
  note?: string | null;
  /** Which prompt on the completed card this save came from. */
  source?: "self_check" | "reading";
}

/** Today's protocol. `today` is the caller's local day, and is required. */
export async function getPracticeToday(
  today: string,
  opts?: { refresh?: boolean; signal?: AbortSignal },
): Promise<TodayResponse> {
  const params = new URLSearchParams({ today });
  if (opts?.refresh) params.set("refresh", "true");
  return request<TodayResponse>(`${BASE}/practice/today?${params.toString()}`, {
    signal: opts?.signal,
  });
}

/** The rhythm figures for the seven days ending on `today`. */
export async function getPracticeSummary(
  today: string,
  signal?: AbortSignal,
): Promise<PracticeSummaryResponse> {
  return request<PracticeSummaryResponse>(
    `${BASE}/practice/summary?today=${encodeURIComponent(today)}`,
    { signal },
  );
}

export async function logPractice(
  entry: PracticeLogCreate,
): Promise<PracticeLogEntry> {
  return request<PracticeLogEntry>(`${BASE}/practice/log`, {
    method: "POST",
    body: JSON.stringify(entry),
  });
}

/**
 * A page of the caller's own practice log, newest first.
 *
 * `from` and `to` are inclusive local day keys and filter on the same
 * `day_key` the log was written with, so "today" means the user's today
 * rather than the server's. Build them with `localDayKey()`.
 */
export async function listPracticeLog(opts?: {
  from?: string;
  to?: string;
  status?: "completed" | "skipped" | "started";
  page?: number;
  perPage?: number;
  signal?: AbortSignal;
}): Promise<PracticeLogListResponse> {
  const params = new URLSearchParams();
  if (opts?.from) params.set("from", opts.from);
  if (opts?.to) params.set("to", opts.to);
  if (opts?.status) params.set("status", opts.status);
  if (opts?.page) params.set("page", String(opts.page));
  if (opts?.perPage) params.set("per_page", String(opts.perPage));
  const query = params.toString();
  return request<PracticeLogListResponse>(
    `${BASE}/practice/log${query ? `?${query}` : ""}`,
    { signal: opts?.signal },
  );
}

/**
 * Save the integration record for one completed practice.
 *
 * A save, not an insert: the record is keyed on the practice log row,
 * so calling this twice for one completion returns the same entry with
 * the second call's fields merged in rather than a second entry. Fields
 * left out are kept, and notes accumulate instead of overwriting. The
 * response carries the merged row, which is what to render.
 */
export async function createIntegration(
  entry: IntegrationCreate,
): Promise<IntegrationEntry> {
  return request<IntegrationEntry>(`${BASE}/practice/integration`, {
    method: "POST",
    body: JSON.stringify(entry),
  });
}

export async function listPractices(
  opts?: { packId?: string; purpose?: string; signal?: AbortSignal },
): Promise<PracticeResponse[]> {
  const params = new URLSearchParams();
  if (opts?.packId) params.set("pack_id", opts.packId);
  if (opts?.purpose) params.set("purpose", opts.purpose);
  const query = params.toString();
  return request<PracticeResponse[]>(
    `${BASE}/practices${query ? `?${query}` : ""}`,
    { signal: opts?.signal },
  );
}

export async function listPracticePacks(
  signal?: AbortSignal,
): Promise<PackResponse[]> {
  return request<PackResponse[]>(`${BASE}/practices/packs`, { signal });
}

/**
 * The two stored settings that shape every protocol.
 *
 * `active_pack_ids` is `null` when the user has never picked a subset,
 * meaning every mounted pack. Null is a real value here rather than an
 * absence, and the recommender reads it that way.
 */
export interface EcologySettings {
  protocol_size: number;
  active_pack_ids: string[] | null;
}

/**
 * A change to one setting or both.
 *
 * An omitted field is left alone, which is what makes this a PATCH. So
 * `active_pack_ids` is the awkward one: sending `null` and omitting it
 * are different requests, since null means every mounted pack. Build
 * the object with only the keys that actually changed.
 */
export interface EcologySettingsUpdate {
  protocol_size?: number;
  active_pack_ids?: string[] | null;
}

/** The protocol sizes the server accepts. Anything else is a 422, not a clamp. */
export const PROTOCOL_SIZES = [3, 4, 5, 6, 7] as const;
export type ProtocolSize = (typeof PROTOCOL_SIZES)[number];

/**
 * The caller's practice settings.
 *
 * A user who has never opened the settings has no stored row yet, and
 * this answers the defaults rather than 404: "you have not changed
 * anything" is not an error state.
 */
export async function getEcologySettings(
  signal?: AbortSignal,
): Promise<EcologySettings> {
  return request<EcologySettings>(`${BASE}/practice/ecology`, { signal });
}

/**
 * Save a change to the practice settings.
 *
 * The server refuses rather than corrects: a size out of range, a pack
 * id that is not mounted, an empty pack list and a body that asks for
 * no change are all 422s, each with a sentence written for the reader.
 * Nothing is written in any of those cases.
 *
 * An accepted change clears the stored protocol, so the next
 * `getPracticeToday` recomputes rather than replaying the old one.
 */
export async function updateEcologySettings(
  patch: EcologySettingsUpdate,
): Promise<EcologySettings> {
  return request<EcologySettings>(`${BASE}/practice/ecology`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
}

// ─── Journey ─────────────────────────────────────────────────────────

/** One column of the journey chart. */
export interface JourneyDay {
  day_key: string;
  completed: number;
  /** The distinct capacities practiced that day, in fixed display order. */
  purposes: string[];
  loops: number;
  /**
   * Mean recorded shift for that day's loops, or `null` when there were
   * none. Null rather than 0: zero is a real self-report meaning nothing
   * moved, and a day nobody wrote about is not that.
   */
  average_shift: number | null;
}

export interface JourneyTotals {
  days_practiced: number;
  completed: number;
  loops_closed: number;
  /** Reaches back past the window, so "practicing since" is answerable. */
  first_practice_day: string | null;
  first_loop_day: string | null;
}

export interface JourneyTimeseriesResponse {
  /** The window's last day, as the caller sent it. */
  day_key: string;
  start_day: string;
  window_days: number;
  /** Always exactly `window_days` long, oldest first, zero-filled. */
  days: JourneyDay[];
  by_purpose: Record<string, number>;
  totals: JourneyTotals;
}

/** The windows the server accepts. Anything else is a 422, not a clamp. */
export const JOURNEY_WINDOWS = [7, 30, 90] as const;
export type JourneyWindow = (typeof JOURNEY_WINDOWS)[number];

/**
 * The caller's practice and integration history as a day-by-day series.
 *
 * `today` is the caller's local day and is required, for the same reason
 * every practice route takes one: the server is in UTC and the user is
 * not.
 */
export async function getJourneyTimeseries(
  today: string,
  days: number,
  signal?: AbortSignal,
): Promise<JourneyTimeseriesResponse> {
  const params = new URLSearchParams({ today, days: String(days) });
  return request<JourneyTimeseriesResponse>(
    `${BASE}/journey/timeseries?${params.toString()}`,
    { signal },
  );
}

// Purpose text never travels in URLs, including when removing a path.
export function getPurpose(signal?: AbortSignal): Promise<PurposeSnapshot> {
  return request(`${BASE}/purpose`, { cache: "no-store", signal });
}

export function getPurposeSummary(signal?: AbortSignal): Promise<PurposeSummary> {
  return request(`${BASE}/purpose/summary`, { cache: "no-store", signal });
}

export function savePurpose(
  userId: string,
  revision: string | null,
  path: PurposePath,
): Promise<PurposeSnapshot> {
  return request(`${BASE}/purpose`, {
    method: "PUT",
    body: JSON.stringify({ user_id: userId, revision, path }),
  });
}

export function deletePurpose(userId: string, revision: string): Promise<PurposeSnapshot> {
  return request(`${BASE}/purpose`, {
    method: "DELETE",
    body: JSON.stringify({ user_id: userId, revision }),
  });
}

export { ApiError };

// ─── Admin usage (#246) ─────────────────────────────────────────────

/** Money is in micro-dollars (1,000,000 = $1) unless a field says cents. */
export interface AdminUsageSurfaceRow {
  surface: string;
  calls: number;
  cost_micros: number;
  cost_cents: number;
}

export interface AdminUsageModelRow {
  model: string;
  calls: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
  cost_micros: number;
}

export interface AdminUsageTopUser {
  user_id: string;
  email: string | null;
  plan: string;
  calls: number;
  cost_micros: number;
  cost_cents: number;
  allowance_cents: number;
  pct_of_allowance: number;
}

export interface AdminUsage {
  as_of: string;
  recent_costs?: {
    start_day: string;
    end_day: string;
    days_with_records: number;
    active_accounts: number;
    records: number;
    estimated_records: number;
    unattributed_micros: number;
    median_micros: number | null;
    p95_micros: number | null;
  };
  today: {
    period_key: string;
    spend_micros: number;
    spend_cents: number;
    ceiling_micros: number;
    /** Negative once the day has gone past its ceiling. */
    remaining_micros: number;
    llm_calls: number;
    llm_call_ceiling: number;
    record_count: number;
    estimated_record_count: number;
  };
  month: {
    month_key: string;
    spend_micros: number;
    spend_cents: number;
    budget_micros: number;
    remaining_micros: number;
    pct_of_budget: number;
  };
  by_surface: { today: AdminUsageSurfaceRow[]; month: AdminUsageSurfaceRow[] };
  by_model: { today: AdminUsageModelRow[]; month: AdminUsageModelRow[] };
  top_users: AdminUsageTopUser[];
}

export function adminGetUsage(top = 20, signal?: AbortSignal): Promise<AdminUsage> {
  return request(`${BASE}/admin/usage?top=${top}`, { signal, cache: "no-store" });
}

export interface CheckoutSandboxStatus {
  enabled: boolean;
  last_verified_at: string | null;
}

export function getCheckoutSandbox(signal: AbortSignal): Promise<CheckoutSandboxStatus> {
  return request(`${BASE}/admin/checkout-sandbox`, { signal });
}

export async function openCheckoutSandbox(attempt: string, signal: AbortSignal) {
  const { url } = await request<{ url: string }>(`${BASE}/admin/checkout-sandbox`, {
    signal, method: "POST", body: JSON.stringify({ attempt }),
  });
  const target = new URL(url);
  if (target.origin !== "https://checkout.stripe.com" || target.username || target.password ||
      !target.pathname.startsWith("/c/pay/cs_test_")) {
    throw new Error("Could not verify the test checkout link.");
  }
  return target.href;
}
