import type * as Contracts from "@mordomo/contracts";
// The subpath that does not pull in zod: the interface asks which events it can read, and never validates a payload.
import { classifyEvent, classifyRunFrame } from "@mordomo/contracts/events";
import { readHiddenHeader } from "./hiddenNotice";

/** Typed-ish fetch layer for the local MordomoOS API. */

const DEVICE_TOKEN_KEY = "mordomo.deviceToken";

function readDeviceToken(): string {
  try {
    return localStorage.getItem(DEVICE_TOKEN_KEY) ?? "";
  } catch {
    return "";
  }
}

/**
 * The local token is injected into the page when it is opened from this
 * machine; a paired device (plan Onda 3 §1) keeps its own token in the
 * browser instead. Either way every API call carries it in the same header.
 */
const PAGE_TOKEN = document.querySelector<HTMLMetaElement>('meta[name="mordomo-token"]')?.content ?? "";
const TOKEN = PAGE_TOKEN || readDeviceToken();

/** Local token (injected into the page by the API server / the Vite dev plugin) or the paired-device token. */
export function getToken(): string {
  return TOKEN;
}

/** Store (or clear) the paired-device token; the page reloads to pick it up. */
export function setDeviceToken(token: string | null): void {
  try {
    if (token) localStorage.setItem(DEVICE_TOKEN_KEY, token);
    else localStorage.removeItem(DEVICE_TOKEN_KEY);
  } catch {
    /* ignore */
  }
}

/**
 * True when this page runs with a paired device's token rather than the owner's (the token the server injected into
 * the page): it reaches only what its permissions cover, so a screen that is the owner's does not ask for it.
 */
export function isPairedDevice(): boolean {
  return PAGE_TOKEN === "" && TOKEN.length > 0;
}

/** True when this page has no credential at all (remote, not yet paired). */
export function needsPairing(): boolean {
  return TOKEN.length === 0;
}

export interface ApiIssue {
  path?: Array<string | number>;
  message: string;
  code?: string;
}

/**
 * Error thrown for non-2xx responses, timeouts ("timeout") and network
 * failures ("network"). `code` comes from the API envelope
 * `{ error: { code, message, issues? }, message }`; the legacy
 * `{ error: string }` shape is still accepted (code "error").
 */
export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code: string = "error",
    public readonly issues: ApiIssue[] = [],
  ) {
    super(message);
    this.name = "ApiError";
  }
  /** True for network / timeout failures where the service could not be reached. */
  get unreachable(): boolean {
    return this.status === 0;
  }
}

export interface RequestOptions {
  signal?: AbortSignal;
  /** Milliseconds before the request is aborted (default 30 s). */
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 30_000;

interface ErrorEnvelope {
  error?: string | { code?: string; message?: string; issues?: ApiIssue[] };
  message?: string;
}

async function parseError(res: Response): Promise<ApiError> {
  let message = res.statusText || `HTTP ${res.status}`;
  let code = "error";
  let issues: ApiIssue[] = [];
  try {
    const body = (await res.json()) as ErrorEnvelope;
    if (body && typeof body.error === "object" && body.error) {
      message = body.error.message ?? body.message ?? message;
      code = body.error.code ?? code;
      issues = Array.isArray(body.error.issues) ? body.error.issues : [];
    } else if (typeof body?.error === "string") {
      message = body.error;
    } else if (typeof body?.message === "string") {
      message = body.message;
    }
  } catch {
    /* non-JSON error body */
  }
  return new ApiError(res.status, message, code, issues);
}

/** The keys that left the settings for the UI preferences (settings version 2), as values. */
export const MOVED_SETTING_KEYS = [
  "themePreset",
  "microApps",
  "dashboardLayout",
  "spaces",
  "activeSpace",
  "hud",
  "brain",
] as const satisfies readonly Contracts.UiPreferenceKey[];

/**
 * Runtime backstop for the settings split: a write to `/api/settings` whose body
 * carries a key that moved to the UI preferences is refused before it leaves the
 * page, however the call was spelled (`putSettings` behind a cast, `api.put` with
 * the URL in a variable, a query string). The route would answer the same `400`.
 * Every UI request goes through `request()`, so this is the one place to check.
 */
export function refuseMovedSettingKeys(method: string, url: string, body: unknown): void {
  if (method.toUpperCase() === "GET" || body === null || typeof body !== "object") return;
  let path: string;
  try {
    path = decodeURIComponent(new URL(url, "http://command-centre.local").pathname);
  } catch {
    return;
  }
  if (
    path
      .replace(/\/{2,}/g, "/")
      .replace(/\/+$/, "")
      .toLowerCase()
      .replace(/^\/api\/v1\//, "/api/") !== "/api/settings"
  )
    return;
  const moved = MOVED_SETTING_KEYS.find((key) => (body as Record<string, unknown>)[key] !== undefined);
  if (moved)
    throw new ApiError(
      400,
      `"${moved}" moved to the UI preferences: write it through PUT /api/ui-preferences, not ${method.toUpperCase()} /api/settings`,
      "moved_to_ui_preferences",
    );
}

/**
 * Every API path goes to the documented version: `/api/<rest>` becomes
 * `/api/v1/<rest>`, exactly once. Anything else is returned unchanged.
 */
export function apiUrl(path: string): string {
  return path.startsWith("/api/") && !path.startsWith("/api/v1/") ? `/api/v1/${path.slice(5)}` : path;
}

async function request<T>(
  method: string,
  url: string,
  body?: unknown,
  opts: RequestOptions = {},
): Promise<T> {
  refuseMovedSettingKeys(method, url, body);
  const controller = new AbortController();
  let timedOut = false;
  const timer = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const forward = () => controller.abort();
  if (opts.signal) {
    if (opts.signal.aborted) controller.abort();
    else opts.signal.addEventListener("abort", forward, { once: true });
  }
  let res: Response;
  try {
    res = await fetch(apiUrl(url), {
      method,
      headers: {
        "x-mordomo-token": TOKEN,
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
  } catch (err) {
    if (timedOut) throw new ApiError(0, "Request timed out", "timeout");
    if (err instanceof DOMException && err.name === "AbortError") throw err; // caller aborted
    throw new ApiError(0, err instanceof Error ? err.message : String(err), "network");
  } finally {
    window.clearTimeout(timer);
    opts.signal?.removeEventListener("abort", forward);
  }
  readHiddenHeader(res.headers);
  if (!res.ok) throw await parseError(res);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

/**
 * One event as the UI sees it: the contract's envelope from `/api/events`
 * (discriminated by `type`), or the UI's own note that the stream came back.
 */
export type OsEvent =
  | Contracts.OsEvent
  | { type: "stream.reconnected"; id?: undefined; ts: number; v?: undefined; payload: Record<string, never> };

export interface StreamOptions {
  /** Named SSE event types to subscribe to in addition to unnamed `message` events. */
  types?: readonly string[];
  onOpen?: () => void;
  /** Called when the browser gives up (readyState CLOSED) or on a hard error. */
  onError?: () => void;
}

export const api = {
  get: <T>(url: string, opts?: RequestOptions) => request<T>("GET", url, undefined, opts),
  post: <T>(url: string, body?: unknown, opts?: RequestOptions) => request<T>("POST", url, body, opts),
  put: <T>(url: string, body?: unknown, opts?: RequestOptions) => request<T>("PUT", url, body, opts),
  patch: <T>(url: string, body?: unknown, opts?: RequestOptions) => request<T>("PATCH", url, body, opts),
  del: <T>(url: string, opts?: RequestOptions) => request<T>("DELETE", url, undefined, opts),

  /** What only the Command Centre reads and writes (theme preset, micro apps, layouts, HUD, Second Brain view). */
  uiPreferences: (opts?: RequestOptions) =>
    request<UiPreferencesDoc>("GET", "/api/ui-preferences", undefined, opts),
  /** Deep-merged on the server; a `dashboardLayout` replaces the stored one (send `dashboardLayoutBase` to detect a conflict). */
  putUiPreferences: (patch: UiPreferencesPatch) =>
    request<UiPreferencesDoc>("PUT", "/api/ui-preferences", patch),
  /** Every settings write in the UI goes through here; the patch type refuses the keys that moved to the preferences. */
  putSettings: <T = unknown>(patch: SettingsPatch) => request<T>("PUT", "/api/settings", patch),

  /**
   * SSE stream of one run's events. An `EventSource` cannot set a header and the credential must not ride in the URL,
   * so each connection asks for a one-use ticket first (`POST /api/stream-tickets`). A dropped connection cannot resume
   * on its own (the ticket is spent), so this reopens it with a new ticket and `since` set to the last frame it saw,
   * until the run's final `run_state` frame arrives or the returned function is called.
   */
  streamRun(runId: string, onEvent: (data: Record<string, unknown>) => void): () => void {
    let closed = false;
    let source: EventSource | null = null;
    let lastId = "";
    let attempt = 0;
    let timer: number | undefined;
    const retry = () => {
      if (closed) return;
      timer = window.setTimeout(open, Math.min(STREAM_MAX_BACKOFF_MS, 1000 * 2 ** attempt));
      attempt += 1;
    };
    const open = () => {
      streamTicket({ target: "run", runId }).then(
        (ticket) => {
          if (closed) return;
          const since = lastId ? `&since=${encodeURIComponent(lastId)}` : "";
          const es = new EventSource(
            apiUrl(
              `/api/runs/${encodeURIComponent(runId)}/stream?ticket=${encodeURIComponent(ticket)}${since}`,
            ),
          );
          source = es;
          es.onopen = () => {
            attempt = 0;
          };
          es.onmessage = (e) => {
            if (e.lastEventId) lastId = e.lastEventId;
            let data: Record<string, unknown>;
            try {
              data = JSON.parse(e.data as string) as Record<string, unknown>;
            } catch {
              return; // ignore malformed
            }
            // A frame of a type this build does not know, or of a version newer than it reads, is dropped: the
            // stream goes on with the next one (docs/events.md, rule 3).
            if (classifyRunFrame(data).kind !== "known") return;
            onEvent(data);
            // The server ends the stream after this frame: reopening it would only ask for the same ending.
            if (data.type === "run_state") {
              closed = true;
              es.close();
            }
          };
          es.onerror = () => {
            es.close();
            retry();
          };
        },
        () => retry(),
      );
    };
    open();
    return () => {
      closed = true;
      window.clearTimeout(timer);
      source?.close();
    };
  },

  /**
   * SSE stream of OS events (`/api/events`), opened with a one-use ticket like `streamRun`. A connection that closes
   * cannot resume itself (the ticket is spent), so `onError` fires on every close and the caller backs off and opens a
   * new stream, which asks for the events after the last id this one saw.
   */
  streamEvents(onEvent: (event: OsEvent) => void, opts: StreamOptions = {}): () => void {
    let closed = false;
    let source: EventSource | null = null;
    const handle = (raw: MessageEvent, fallbackType?: string) => {
      if (raw.lastEventId) lastFeedEventId = raw.lastEventId;
      try {
        const parsed = JSON.parse(raw.data as string) as Partial<Contracts.OsEvent> | null;
        if (!parsed || typeof parsed !== "object") return;
        const type = typeof parsed.type === "string" ? parsed.type : fallbackType;
        if (!type) return;
        // The server speaks the contract; the named SSE event supplies `type` when the data omits it.
        const event = { ...parsed, type };
        // An event of a type this build does not know, or of a version newer than it reads, is dropped: the
        // stream goes on with the next one (docs/events.md, rule 3).
        if (classifyEvent(event).kind !== "known") return;
        onEvent(event as Contracts.OsEvent);
      } catch {
        /* ignore malformed */
      }
    };
    streamTicket({ target: "events" }).then(
      (ticket) => {
        if (closed) return;
        const since = lastFeedEventId ? `&since=${encodeURIComponent(lastFeedEventId)}` : "";
        const es = new EventSource(apiUrl(`/api/events?ticket=${encodeURIComponent(ticket)}${since}`));
        source = es;
        es.onmessage = (e) => handle(e);
        for (const type of opts.types ?? []) {
          es.addEventListener(type, (e) => handle(e as MessageEvent, type));
        }
        es.onopen = () => opts.onOpen?.();
        es.onerror = () => {
          es.close();
          if (!closed) opts.onError?.();
        };
      },
      () => {
        if (!closed) opts.onError?.();
      },
    );
    return () => {
      closed = true;
      source?.close();
    };
  },
};

/** Longest wait before a run stream is reopened. */
const STREAM_MAX_BACKOFF_MS = 10_000;

/** The id of the last frame the events feed delivered: where the next feed asks to resume. */
let lastFeedEventId = "";

/** A one-use ticket to open a stream without a credential in its URL (`POST /api/stream-tickets`). */
function streamTicket(target: { target: "events" } | { target: "run"; runId: string }): Promise<string> {
  return request<{ ticket: string }>("POST", "/api/stream-tickets", target).then((res) => res.ticket);
}

// ---- shared shapes (mirror the API responses we rely on) --------------------
export type ProviderId = Contracts.ProviderId;

export interface Meta {
  name: string;
  theme: "dark" | "light" | "system";
  accentColor: string;
  language: "en" | "pt-BR";
  setupCompleted: boolean;
  version: string;
  /** Remote TLS listener (self-signed): shown on the pairing screen so a device can check the fingerprint. */
  tls?: { port: number; fingerprint: string; hosts: string[] } | null;
}

export interface ModelishOption {
  id: string;
  label: string;
  recommendedFor?: string;
}

export type ProviderCapabilities = Contracts.ProviderCapabilities;

export interface ProviderSnapshot {
  id: ProviderId;
  /** From the provider manifest (older servers omit these). */
  displayName?: string;
  capabilities?: ProviderCapabilities;
  installHint?: string;
  /** What signs the CLI in, run in a terminal (from the manifest; older servers omit it). */
  loginCommand?: string;
  enabled: boolean;
  isDefault: boolean;
  defaultModel: string | null;
  defaultEffort: string;
  health: {
    ok: boolean;
    installed: boolean;
    authenticated: boolean | "unknown";
    version: string | null;
    detail: string;
  };
  /** Installed CLI version (`major.minor.patch`) against the range this release was developed against (older servers omit these). */
  installedVersion?: string | null;
  versionStatus?: Contracts.VersionStatus;
  testedVersions?: Contracts.TestedVersions | null;
}

/** Localized display name/description keyed by UI language (e.g. "pt-BR"). */
export type SkillI18n = Record<string, { name?: string; description?: string }>;

/** One input a skill asks for, as the contract defines it. */
export type SkillInput = Contracts.SkillInput;

export interface Skill {
  slug: string;
  name: string;
  description: string;
  /** Optional translations; the canonical `name`/`description` are what providers receive. */
  i18n?: SkillI18n;
  /** Daily spend cap for runs of this skill in USD (0 = none). */
  budgetUsd?: number;
  triggers: string[];
  inputs: SkillInput[];
  providers: ProviderId[];
  recommendedModel: string | null;
  recommendedEffort: Contracts.EffortLevel;
  mode: "read_only" | "write";
  enabled: boolean;
  version: string;
  guardrails: string[];
  successCriteria: string[];
  resources: string[];
  /** Rich resource entries (kind + size); older servers omit it. */
  resourceFiles?: SkillResource[];
  bodyLineCount: number;
  thick: boolean;
  favorite?: boolean;
  body: string;
  skillFile: string;
}

export type RunRecord = Contracts.RunRecord;

/** A run as `GET /api/runs` lists it: the record without its `request` (the full record is `GET /api/runs/:id`). */
export type RunSummary = Contracts.ApiCallResult<"GET /api/runs">[number];

/** Token usage persisted on a run. */
export type RunUsage = Contracts.RunUsage;

/** Routines v2 schedule kinds (F-BACKEND); a v1 routine reads as `cron`. */
export type RoutineKind = "cron" | "at" | "every" | "on-exit" | "heartbeat";
/** Where a routine actually runs: this desktop, the installed OS service, or a remote box. */
export type RoutineRunner = "local" | "service" | "remote";
export type RoutineContext = "isolated" | "main";
export type RoutineDelivery = "announce" | "webhook" | "none";

export interface RoutineEvery {
  value: number;
  unit: "minutes" | "hours";
}
export interface RoutineOnExit {
  skillSlug: string;
  statuses: string[];
}
export interface RoutineActiveHours {
  start: string;
  end: string;
  tz: string;
}
export interface RoutineHeartbeat {
  intervalMinutes: number;
  activeHours: RoutineActiveHours | null;
  quiet: boolean;
  okToken: string;
}

export interface RoutineStatus {
  id: string;
  name: string;
  skillSlug: string | null;
  prompt: string | null;
  /**
   * Schedule kind; everything below `schedule` belongs to exactly one kind.
   * The routines-v2 fields are optional so a v1 server (and the component
   * gallery fixtures) still typecheck: absent means `cron` / the default.
   */
  kind?: RoutineKind;
  schedule: string;
  /** ISO datetime for `kind: "at"`. */
  at?: string | null;
  every?: RoutineEvery | null;
  onExit?: RoutineOnExit | null;
  heartbeat?: RoutineHeartbeat | null;
  timezone: string;
  /** Effective runner as resolved by the scheduler (not necessarily what the file declares). */
  runner?: RoutineRunner;
  remoteName?: string | null;
  context?: RoutineContext;
  delivery?: RoutineDelivery;
  webhookUrl?: string | null;
  provider: ProviderId;
  model: string | null;
  effort: Contracts.EffortLevel;
  missedPolicy: Contracts.Routine["missedPolicy"];
  enabled: boolean;
  /** Why the routine disabled itself, e.g. `run_once_fired`. */
  endedReason?: string | null;
  nextRunAt: number | null;
  lastFiredAt: number | null;
  lastStatus: string | null;
  /** True when the routine already fired today (settings timezone). */
  firedToday?: boolean;
  recentFailures: number;
  healthy: boolean;
  timeoutMs: number;
  maxAttempts: number;
  /** Daily spend cap in USD (0 = none). */
  budgetUsd?: number;
  retryOnTimeout?: boolean;
  profile: Contracts.Routine["profile"];
  inputs: Record<string, string>;
  notify: boolean;
  backoffMs: number;
  workingDir: string | null;
  artifactsSubdir: string | null;
  createdAt: number;
}

export interface Connector {
  id: string;
  name: string;
  kind: Contracts.Connector["kind"];
  origin: string;
  maintainer: string;
  official: boolean;
  authMethod: Contracts.Connector["authMethod"];
  permissions: string[];
  readOperations: string[];
  writeOperations: string[];
  writeEnabled: boolean;
  risks: string[];
  status: Contracts.Connector["status"];
  notes: string;
  compatibleProviders: ProviderId[];
  /** Last successful read through `GET /api/connectors/:id/data`. */
  lastUsedAt?: number | null;
  /** Present when the connector declares a read-only data mapping. */
  dataMapping?: {
    transport?: Contracts.DataMapping["transport"];
    command?: string | null;
    url?: string | null;
    env?: string[];
    install?: string | null;
  } | null;
}

export interface GraphNode {
  id: number;
  name: string;
  rel: string;
  path: string;
  ext: string;
  area: string | null;
  dir: string;
  size: number;
  mtime: number;
  title: string | null;
  tags: string[];
}

export interface GraphData {
  nodes: GraphNode[];
  edges: Array<{ source: number; target: number; kind: string; why: string }>;
  truncated: boolean;
  totalFiles: number;
}

export interface ArtifactEntry {
  runId: string;
  file: string;
  path: string;
  createdAt: number;
  origin: string;
  skillSlug: string | null;
  provider: string;
  sizeBytes: number | null;
}

export interface SystemInfo {
  version: string;
  home: string;
  packaged: boolean;
  entry: string;
  node: string;
  execPath: string;
  platform: string;
  arch: string;
  pid: number;
  startedAt: number;
  serviceInstalled: boolean;
  releases: string;
  /** Build files on disk vs. the running process (absent on older servers). */
  build?: { installedAt: number; startedAt: number; stale: boolean };
  /** Other MordomoOS service processes still alive on this machine. */
  siblings?: Array<{ pid: number; command: string }>;
}

export interface UpdateCheck {
  enabled: boolean;
  current: string;
  url: string;
  status: {
    current: string;
    latest: string | null;
    url: string;
    upToDate: boolean | null;
    checkedAt: number;
    error: string | null;
  } | null;
}

export interface DoctorReport {
  checks: Array<{ id: string; label: string; status: "ok" | "warn" | "fail" | "skip"; detail: string }>;
  ok: number;
  warn: number;
  fail: number;
}

export interface Metrics {
  total: number;
  last7d: number;
  successRate: number | null;
  avgDurationMs: number | null;
  byProvider: Array<{ provider: string; count: number; success: number }>;
  running: number;
  failedRecent: number;
  /** Spend and token throughput (F-RUNS); older servers omit it. */
  cost?: MetricsCost;
  /** Last 24 hourly buckets, oldest first (tokens sparkline). */
  usageSeries?: UsageSeriesPoint[];
}

/** `GET /api/metrics/history`: hourly samples and their per-day fold (Settings › Trends). */
export interface MetricsDailyPoint {
  day: string;
  spendUsd: number;
  tokens: number;
  runs: number;
  failed: number;
  inboxUnread: number;
  approvalsPending: number;
  approvalWaitAvgMs: number | null;
  samples: number;
}
/** One hourly sample. */
export type MetricsSample = Contracts.MetricsSample;
export interface MetricsHistory {
  days: number;
  samples: MetricsSample[];
  daily: MetricsDailyPoint[];
}

// ---- settings ----
/** Stage layout stored in the UI preferences (`dashboardLayout`). */
export type WindowLayoutDoc = Contracts.UiPreferences["dashboardLayout"];

/** The settings document as `GET /api/settings` returns it. */
export type SettingsDoc = Contracts.Settings;

/** The keys that left the settings for the UI preferences (settings version 2). */
export type MovedSettingKey = Contracts.UiPreferenceKey;
/**
 * `PUT /api/settings` body. A moved key is `never`, so it cannot reach the
 * settings route, not even through a spread (the route answers 400 for it).
 */
export type SettingsPatch = Partial<SettingsDoc> & { [K in MovedSettingKey]?: never };

/** `GET /api/ui-preferences`: what only the Command Centre reads and writes. */
export type UiPreferencesDoc = Contracts.UiPreferences;
/** Which interface mounts: the app frame or the immersive Núcleo. */
export type UiShell = UiPreferencesDoc["shell"];
/** `PUT /api/ui-preferences` body. */
export type UiPreferencesPatch = Partial<Omit<UiPreferencesDoc, "version">> & {
  dashboardLayoutBase?: UiPreferencesDoc["dashboardLayout"];
};

/** `GET /api/devices`: a paired device and what it may do. */
export type DeviceRecord = Contracts.DeviceRecord;

/** Micro app row (`microApps` in the UI preferences). */
export type MicroApp = Contracts.MicroApp;

// ---- desktop ----
export type ArtifactKind = "image" | "video" | "html" | "markdown" | "code" | "other";

/** One row of `/api/artifacts/list` (gallery, search mode, Generations). */
export interface ArtifactListItem {
  id: string;
  file: string;
  path: string;
  runId: string | null;
  skillSlug: string | null;
  createdAt: number;
  kind: ArtifactKind;
  title: string;
  /** Folder under artifacts/ (first path segment), e.g. the run id or "pixel-studio". */
  folder: string;
  sizeBytes: number;
  /** True when `/api/artifacts/raw?p=` can render it inline (png/jpg/svg/webp/gif/mp4/webm). */
  thumbnail: boolean;
}

export interface ArtifactListResponse {
  items: ArtifactListItem[];
  total: number;
  skills: string[];
  folders: string[];
}

export type ObjectiveStepStatus =
  "pending" | "dispatched" | "waiting_approval" | "verifying" | "verified" | "blocked" | "cancelled";
export interface ObjectiveStep {
  id: string;
  objectiveId: string;
  position: number;
  title: string;
  status: ObjectiveStepStatus;
  runId: string | null;
  attempt: number;
  effectsUncertain: boolean;
  blockedReason: string | null;
  nextAction: string | null;
  priority: number;
  evidence: null | {
    verified: boolean;
    checkedAt: number;
    missingExpected: string[];
    artifacts: Array<{ path: string; bytes: number; sha256: string }>;
  };
}
export interface Objective {
  id: string;
  project: string | null;
  title: string;
  description: string;
  status: "active" | "blocked" | "completed" | "cancelled";
  createdAt: number;
  updatedAt: number;
  steps: ObjectiveStep[];
}

/** `GET /api/connectors/:id/data` (F-BACKEND contract; the desktop copes with its absence). */
export interface ConnectorDataItem {
  id: string;
  title: string;
  subtitle?: string;
  ts?: number;
  flagged?: boolean;
  tag?: string;
  href?: string;
}
export interface ConnectorData {
  status: "not_configured" | "ok" | "error";
  syncedAt: number | null;
  message?: string;
  items: ConnectorDataItem[];
  summary?: Record<string, number>;
  /** Copyable setup checklist (install command, env var NAMES, allowlist step). Never a secret value. */
  setup?: string[];
  /** Tool names the MCP server advertised, for the "Test read" panel. */
  tools?: string[];
}

/** `Metrics.cost` (F-RUNS contract), read defensively by the Cost widget. */
export interface MetricsCost {
  todayUsd: number;
  weekUsd: number;
  tokensToday: number;
  burnRatePerHour: number;
  block5h?: { usedPct: number; resetsAt: number };
}

export type NotificationKind = Contracts.NotificationKind;
export type NotificationItem = Contracts.NotificationRecord;

/** A pending approval as returned by `GET /api/approvals`. */
export type ApprovalRecord = Contracts.Approval;

/** Absolute URL of `GET /api/artifacts/raw` for a file (token in the query: `<img>` cannot set headers). */
export function artifactRawUrl(absolutePath: string): string {
  return apiUrl(
    `/api/artifacts/raw?p=${encodeURIComponent(absolutePath)}&token=${encodeURIComponent(TOKEN)}`,
  );
}

/** Can `/api/artifacts/raw` serve this file inline? (mirrors the server allow-list) */
export function isRawViewable(file: string): boolean {
  const ext = file.slice(file.lastIndexOf(".")).toLowerCase();
  return [".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".mp4", ".webm"].includes(ext);
}

/** Micro app entry as the UI preferences' `microApps` lists it (else route-only list). */
export interface MicroAppEntry {
  id: string;
  name: string;
  url: string;
  description?: string;
}

// ---- apps ----
export type SkillResourceKind = "markdown" | "html" | "image" | "pdf" | "other";

/** One file inside a skill folder other than SKILL.md (served by `GET /api/skills/:slug/resource?rel=`). */
export interface SkillResource {
  name: string;
  rel: string;
  kind: SkillResourceKind;
  size: number;
}

/** Response of `POST /api/skills/:slug/run` (202 when an approval is pending). */
export interface SkillRunResponse {
  runId: string | null;
  status: "queued" | "waiting_approval";
  pendingApproval?: ApprovalRecord | null;
}

// ---- shell ----
/** `/api/memory/search` hit (the palette's Files section uses only these fields). */
export interface MemorySearchHit {
  id: number;
  name: string;
  rel: string;
  path?: string;
  ext?: string;
  area?: string | null;
  mtime?: number;
}

/** `POST /api/skills/:slug/run` and `POST /api/runs` response. */
export interface RunLaunchResponse {
  runId: string | null;
  status: "queued" | "waiting_approval" | string;
  pendingApproval?: { id: string; kind: string; description: string } | null;
}

/** `POST /api/backups` response. */
export type BackupCreated = Contracts.BackupInfo;

/** Payloads of the OS events the notification store understands. */
export type ApprovalRequestedPayload = Contracts.OsEventMap["approval.requested"];
export type ApprovalResolvedPayload = Contracts.OsEventMap["approval.resolved"];
export type RunFinishedPayload = Contracts.OsEventMap["run.finished"];
export type RoutineFiredPayload = Contracts.OsEventMap["routine.fired"];

// ---- memory ----
// F-MEMORY: layered recall, daily journal, hygiene, bi-temporal facts, inline fields.
// `GraphNode` gains optional inline fields through declaration merging (append-only).
export interface GraphNode {
  fields?: Record<string, string>;
}

export interface RecallContext {
  path: string;
  section: string;
  excerpt: string;
  score: number;
  why: string;
  via?: string;
}

export interface RecallResult {
  question: string;
  keywords: string[];
  answerContext: RecallContext[];
  tokensEstimate: number;
  candidatesConsidered: number;
  opened: number;
  candidates: Array<{ path: string; score: number; why: string }>;
  durationMs: number;
  /** Nothing answers (cerebro-busca-significado, door 4): `answerContext` is empty and the reason says why. */
  abstained: boolean;
  abstainReason: "no_match" | "weak" | null;
  /** What the local reranker did (door 5). */
  rerank: "off" | "used" | "skipped" | "timeout" | "failed";
}

export interface RecallStats {
  totalRecalls: number;
  totalTokens: number;
  paths: Array<{ path: string; count: number; lastAt: number }>;
  lastAt: number | null;
}

export type JournalSection = "Today" | "Decisions" | "Open loops" | "Runs";

export interface JournalDay {
  date: string;
  path: string;
  content: string;
  created: boolean;
  sections: Array<{ name: string; lines: string[] }>;
  /** Present on the single-day response. */
  dates?: string[];
}

export type HygieneKind =
  "orphan" | "dangling-link" | "stale" | "skill-never-run" | "silent-routine" | "unused-connector";
export type HygieneAction = "open" | "disconnect" | "archive" | "link";

export interface HygieneItem {
  kind: HygieneKind;
  id: string;
  name: string;
  detail: string;
  action: HygieneAction;
}

export interface HygieneReport {
  generatedAt: number;
  counts: Record<HygieneKind, number>;
  items: HygieneItem[];
  thresholds: { staleDays: number; silentRoutineDays: number; unusedConnectorDays: number };
}

export interface Fact {
  id: number;
  subject: string;
  predicate: string;
  object: string;
  validFrom: number;
  validTo: number | null;
  sourceRunId: string | null;
  sourcePath: string | null;
  createdAt: number;
}

export interface FactsResponse {
  facts: Fact[];
  stats: { open: number; expired: number; subjects: number };
}

export interface FieldQueryResponse {
  where: string;
  files: Array<GraphNode & { root: string; indexedAt: number; fields: Record<string, string> }>;
}

// ---- runs ----
/** One hourly bucket of `Metrics.usageSeries`. */
export interface UsageSeriesPoint {
  ts: number;
  tokens: number;
  usd: number;
}

/** `usage` frame of `/api/runs/:id/stream`. */
export type RunUsageEvent = Contracts.RunUsageEvent & { type: "usage"; ts: number };

/** `GET /api/runs/:id/diff?file=` */
export type RunDiffResult =
  | { kind: "git"; file: string; repoRoot: string; diff: string; truncated: boolean; unchanged: boolean }
  | {
      kind: "snapshot";
      file: string;
      content: string | null;
      truncated: boolean;
      untracked: boolean;
      message: string | null;
    }
  | { kind: "unavailable"; file: string; message: string };

/** `POST /api/runs` and `POST /api/skills/:slug/run` */
export interface LaunchRunResponse {
  runId: string | null;
  status: "queued" | "waiting_approval";
  pendingApproval?: ApprovalRecord | null;
  /** Conversation the run belongs to (servers since 0.6). */
  sessionId?: string | null;
}

// ---- sessions (Onda 1) ----
/** A conversation with one provider: runs that continue each other via the provider's own resume. */
export type SessionRecord = Contracts.SessionRecord;
export interface SessionDetail {
  session: SessionRecord;
  runs: RunRecord[];
}

/** `POST /api/approvals/:id/resolve` */
export type ResolveApprovalResponse = ApprovalRecord & { runId: string | null };

// ---- brain ----
/** Second Brain preferences persisted in the UI preferences' `brain` (validated client-side by brain/state.ts). */
export interface BrainSettingsPayload {
  layout?: string;
  view?: string;
  spin?: number;
  showNames?: boolean;
  linkSpring?: number;
  nodeScale?: number;
  clusterSize?: number;
  edgeKinds?: string[];
  localHops?: number;
  focusMode?: boolean;
  workspace?: { pinned: Array<{ id: number; x: number; y: number }>; collapsed: string[] };
}

/** Payload of the `index.progress` SSE event. */
export type IndexProgressPayload = Contracts.IndexProgress;

export interface MemoryPreview {
  kind: "text" | "binary" | "blocked" | "too-large";
  content: string | null;
  message: string | null;
}

// ---- backend ----
/** `GET /api/routines/summary` — the dashboard footer ("n/m fired today", counts per runner). */
export interface RoutineSummary {
  firedToday: number;
  totalToday: number;
  byRunner: Record<string, number>;
  byKind: Record<string, number>;
}

/** One entry of `GET /api/routines/silent?days=30` (hygiene input). */
export interface SilentRoutine {
  id: string;
  name: string;
  enabled: boolean;
  kind: RoutineKind;
  lastFiredAt: number | null;
  lastStatus: string | null;
  failuresInWindow: number;
  reason: "never_fired" | "no_fire_in_window" | "failures";
}

/** One row of `GET /api/routines/:id/history`. */
export interface RoutineHistoryEntry {
  id: number;
  runId: string | null;
  scheduledFor: number | null;
  firedAt: number;
  status: string;
  note: string | null;
  /** Heartbeat outcome: `quiet` when the OK token was printed, `alert` otherwise. */
  outcome: "quiet" | "alert" | null;
  runStatus: string | null;
  durationMs: number | null;
}
