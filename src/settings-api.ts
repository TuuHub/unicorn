// /settings/*: the panel's JSON for the three sign-ins and the student's preferences. The caller
// has checked the session (admin-auth.ts); every write here also checks the form token.

import { GRADE_SCALES, isGradeScale, type GradeScaleId } from "./grade-scale";
import type { LoginBrowser } from "./moodle-browser";
import { moodleUsesOkta, oktaStatus, renewMoodleSession, type OktaStatus } from "./moodle-okta";
import { cancelMoodleSignIn, checkMoodleSignIn, startMoodleSignIn, type MoodleSignIn } from "./moodle-sign-in";
import { relative } from "./panel-kit";
import { KeptLists } from "./pass/lists";
import { computeCsrfToken, constantTimeEqual, isAskClient, isValidTimeZone, type AskClient, type LastCycleInfo, type SettingsRepository } from "./settings";
import {
  buildSourceStatuses,
  detectEdRegion,
  isSourceId,
  nonSecretPrefill,
  ONTRACK_DEFAULT_URL,
  presetFor,
  SOURCE_IDS,
  testSource,
  type SourceCredentialStore,
  type SourceEnv,
  type SourceId,
  type SourceStatus,
} from "./sources";

export interface SettingsRuntime {
  adminToken: string;
  repository: SettingsRepository;
  sourceEnv: SourceEnv;
  credentials: SourceCredentialStore;
  lastCycle: LastCycleInfo;
  itemCounts: Record<string, number>;
  schedulerRunning: boolean;
  db: D1Database;
  /** Browser Run, when the Worker has it: the remote window a school without Okta signs in with. */
  browser?: LoginBrowser;
  fetch?: typeof fetch;
  waitUntil?: (promise: Promise<unknown>) => void;
  runSync?: () => Promise<{ ok: boolean; error?: string }>;
  startScheduler?: () => Promise<{ ok: boolean; error?: string }>;
  now?: () => Date;
}

const now = (runtime: SettingsRuntime) => runtime.now?.() ?? new Date();

function answer(body: Record<string, unknown>, status = 200): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}
const no = (error: string, status = 400) => answer({ ok: false, error }, status);
const notFound = () => no("Not found.", 404);

/** What the page shows after a change: the message and the settings as they are now. */
async function saved(runtime: SettingsRuntime, message: string, extra: Record<string, unknown> = {}): Promise<Response> {
  return answer({ ok: true, message, ...extra, payload: await buildSettingsPayload(runtime) });
}

export async function handleSettings(request: Request, runtime: SettingsRuntime): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  if (request.method === "GET") {
    if (path === "/settings/api") return answer(await buildSettingsPayload(runtime));
    if (path === "/settings/sources/moodle/sign-in") return moodleSignInState(runtime);
    return notFound();
  }
  if (request.method !== "POST") return new Response("Method not allowed.", { status: 405, headers: { allow: "GET, POST" } });
  if (request.headers.get("origin") !== url.origin) return no("Invalid request origin.", 403);
  const form = await request.formData();
  if (!constantTimeEqual(String(form.get("csrf") ?? ""), await computeCsrfToken(runtime.adminToken))) {
    return no("Invalid form token. Reload the page and try again.", 403);
  }

  switch (path) {
    case "/settings":
      return saveMaintenance(form, runtime);
    case "/settings/timezone":
      return saveTimezone(form, runtime);
    case "/settings/grade-scale":
      return saveGradeScale(form, runtime);
    case "/settings/ask-client":
      return saveAskClient(form, runtime);
    case "/settings/sync-now":
      return outcome(await runtime.runSync?.(), "sync_failed");
    case "/settings/start-scheduler":
      return outcome(await runtime.startScheduler?.(), "start_failed");
    case "/settings/sources/moodle/sign-in":
      return startMoodle(form, runtime);
    case "/settings/sources/moodle/sign-in/cancel":
      return cancelMoodle(runtime);
    case "/settings/sources/moodle/okta":
      return saveOkta(form, runtime);
  }
  const source = /^\/settings\/sources\/([a-z]+)(\/test|\/disconnect|\/enabled)?$/.exec(path);
  if (!source || !isSourceId(source[1]!)) return notFound();
  const id = source[1];
  if (source[2] === "/test") return testSignIn(runtime, id);
  if (source[2] === "/disconnect") return disconnect(runtime, id);
  if (source[2] === "/enabled") return setEnabled(form, runtime, id);
  return saveSource(form, runtime, id);
}

function outcome(result: { ok: boolean; error?: string } | undefined, fallback: string): Response {
  return result?.ok === false ? no(result.error ?? fallback, 502) : answer({ ok: true });
}

// --- preferences --------------------------------------------------------------------------------

async function saveMaintenance(form: FormData, runtime: SettingsRuntime): Promise<Response> {
  const retentionDays = Number(form.get("retentionDays"));
  if (!Number.isInteger(retentionDays) || retentionDays < 7 || retentionDays > 3650) return no("Retention must be between 7 and 3650 days.");
  await runtime.repository.save({ ...(await runtime.repository.get()), retentionDays, syncEnabled: form.get("syncEnabled") === "on" });
  return saved(runtime, "Sync and storage saved.");
}

async function saveTimezone(form: FormData, runtime: SettingsRuntime): Promise<Response> {
  const timezone = String(form.get("timezone") ?? "").trim();
  if (!isValidTimeZone(timezone)) return no("Timezone must be a valid IANA name, e.g. Australia/Melbourne.");
  await runtime.repository.save({ ...(await runtime.repository.get()), timezone });
  return saved(runtime, "Timezone saved.");
}

async function saveGradeScale(form: FormData, runtime: SettingsRuntime): Promise<Response> {
  const gradeScale = form.get("gradeScale");
  if (!isGradeScale(gradeScale)) return no("Pick one of the grade scales.");
  await runtime.repository.save({ ...(await runtime.repository.get()), gradeScale });
  return saved(runtime, "Grade scale saved.");
}

const ASK_CLIENT_NAMES: Record<AskClient, string> = { chatgpt: "ChatGPT", claude: "Claude", gemini: "Gemini" };

async function saveAskClient(form: FormData, runtime: SettingsRuntime): Promise<Response> {
  const raw = String(form.get("askClient") ?? "");
  if (raw && !isAskClient(raw)) return no("Pick ChatGPT, Claude or Gemini, or ask each time.");
  const askClient = isAskClient(raw) ? raw : null;
  await runtime.repository.save({ ...(await runtime.repository.get()), askClient });
  return answer({ ok: true, askClient, message: askClient ? `Prompts open in ${ASK_CLIENT_NAMES[askClient]}.` : "You'll pick an app each time." });
}

// --- sign-ins -----------------------------------------------------------------------------------

async function saveSource(form: FormData, runtime: SettingsRuntime, id: SourceId): Promise<Response> {
  const preset = presetFor(id);
  const lookup = await runtime.credentials.get(id);
  const base = lookup.status === "ok" ? lookup.fields : {};
  const merged: Record<string, string> = { ...base };
  for (const field of preset.fields) {
    const submitted = String(form.get(field.key) ?? "").trim();
    // A blank secret keeps the one saved; only Remove clears it.
    if (submitted || field.type !== "password") merged[field.key] = submitted;
  }
  if (id === "moodle") {
    const baseUrl = await moodleBaseUrl(runtime, merged.baseUrl);
    if (!baseUrl) return no(NO_MOODLE_ADDRESS);
    merged.baseUrl = baseUrl;
  }
  if (id === "ontrack") merged.baseUrl = (merged.baseUrl || ONTRACK_DEFAULT_URL).replace(/\/$/, "");
  // An Ed token works on one regional host; finding it now shows a wrong token here, not at the next sync.
  if (id === "ed" && merged.token && merged.token !== base.token) {
    const region = await detectEdRegion(merged.token, runtime.fetch ?? fetch);
    if (!region) return no("Ed did not accept that token in AU, US or EU. Copy it again from Ed's API tokens page.");
    merged.region = region;
  }
  await runtime.credentials.save(id, merged);
  await new KeptLists(runtime.db).forget(id);
  return saved(runtime, `${preset.label} saved.`);
}

async function testSignIn(runtime: SettingsRuntime, id: SourceId): Promise<Response> {
  const result = await testSource(id, runtime.sourceEnv, runtime.credentials);
  const text = result.ok
    ? `Works. It returned ${result.count} item${result.count === 1 ? "" : "s"} just now.`
    : `Didn't work: ${describeSourceError(id, result.error)}`;
  return answer({ ok: result.ok, cardResult: { id, ok: result.ok, text }, ...(result.ok ? {} : { error: text }) });
}

async function disconnect(runtime: SettingsRuntime, id: SourceId): Promise<Response> {
  await runtime.credentials.delete(id);
  await new KeptLists(runtime.db).forget(id);
  const settings = await runtime.repository.get();
  await runtime.repository.save({ ...settings, disabledSources: settings.disabledSources.filter((entry) => entry !== id) });
  return saved(runtime, `Signed out of ${presetFor(id).label}.`);
}

async function setEnabled(form: FormData, runtime: SettingsRuntime, id: SourceId): Promise<Response> {
  const enabled = form.get("enabled") === "1";
  const settings = await runtime.repository.get();
  const others = settings.disabledSources.filter((entry) => entry !== id);
  await runtime.repository.save({ ...settings, disabledSources: enabled ? others : [...others, id] });
  return saved(runtime, `${presetFor(id).label} ${enabled ? "resumed" : "paused"}.`);
}

/** Keeps the Okta login and signs in once, so a wrong password shows here and not at the next sync. */
async function saveOkta(form: FormData, runtime: SettingsRuntime): Promise<Response> {
  const fail = (text: string) => answer({ ok: false, error: text, cardResult: { id: "moodle", ok: false, text } }, 400);
  const baseUrl = await moodleBaseUrl(runtime, String(form.get("baseUrl") ?? ""));
  if (!baseUrl) return fail(NO_MOODLE_ADDRESS);
  const lookup = await runtime.credentials.get("moodle");
  const stored = lookup.status === "ok" ? lookup.fields : {};
  const next = {
    ...stored,
    baseUrl,
    oktaUsername: String(form.get("oktaUsername") ?? "").trim() || stored.oktaUsername || "",
    oktaPassword: String(form.get("oktaPassword") ?? "") || stored.oktaPassword || "",
    oktaTotpSecret: String(form.get("oktaTotpSecret") ?? "").replace(/\s+/g, "") || stored.oktaTotpSecret || "",
  };
  if (!next.oktaUsername || !next.oktaPassword || !next.oktaTotpSecret) return fail("Okta needs all three: username, password and the authenticator setup key.");
  await runtime.credentials.save("moodle", next);
  await new KeptLists(runtime.db).forget("moodle");
  try {
    const cookie = await renewMoodleSession({ baseUrl, env: runtime.sourceEnv, credentials: runtime.credentials, fetch: runtime.fetch, manual: true });
    if (!cookie) return fail("Okta login wasn't saved. Try again.");
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
  return saved(runtime, "Signed in through Okta.", {
    cardResult: { id: "moodle", ok: true, text: "Signed in through Okta. When Moodle's session runs out, Unicorn signs in again by itself." },
  });
}

const NO_MOODLE_ADDRESS = "Enter your Moodle address, starting with https://.";

async function moodleBaseUrl(runtime: SettingsRuntime, submitted?: string): Promise<string | null> {
  const raw = submitted?.trim() || nonSecretPrefill("moodle", runtime.sourceEnv, await runtime.credentials.get("moodle")).baseUrl || "";
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" ? `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}` : null;
  } catch {
    return null;
  }
}

// A school without Okta signs in through a remote browser (moodle-sign-in.ts): the panel opens its
// window, then asks here every few seconds whether the student is in.

function moodleSignIn(runtime: SettingsRuntime, baseUrl: string): MoodleSignIn | null {
  if (!runtime.browser) return null;
  return { db: runtime.db, browser: runtime.browser, credentials: runtime.credentials, baseUrl, fetch: runtime.fetch, now: () => now(runtime).getTime() };
}

async function startMoodle(form: FormData, runtime: SettingsRuntime): Promise<Response> {
  const baseUrl = await moodleBaseUrl(runtime, String(form.get("baseUrl") ?? ""));
  if (!baseUrl) return no(NO_MOODLE_ADDRESS);
  const signIn = moodleSignIn(runtime, baseUrl);
  if (!signIn) return notFound();
  const state = await startMoodleSignIn(signIn);
  return state.state === "failed" ? no(state.error, 502) : answer({ ok: true, signIn: waiting(state, runtime) });
}

async function moodleSignInState(runtime: SettingsRuntime): Promise<Response> {
  const signIn = moodleSignIn(runtime, "");
  if (!signIn) return notFound();
  return answer({ ok: true, signIn: waiting(await checkMoodleSignIn(signIn), runtime) });
}

function waiting(state: Awaited<ReturnType<typeof checkMoodleSignIn>>, runtime: SettingsRuntime): Record<string, unknown> {
  return state.state === "waiting" ? { ...state, closesIn: relative(new Date(state.expiresAt).toISOString(), now(runtime)) } : { ...state };
}

async function cancelMoodle(runtime: SettingsRuntime): Promise<Response> {
  const signIn = moodleSignIn(runtime, "");
  if (signIn) await cancelMoodleSignIn(signIn);
  return answer({ ok: true });
}

// --- what the page shows ------------------------------------------------------------------------

/** Green works, amber needs a look soon, red is broken, idle is off or not set up. */
interface CardState {
  tone: "ok" | "warn" | "bad" | "idle";
  text: string;
}

const LATE_MS = 2 * 3_600_000;

function cardState(status: SourceStatus, enabled: boolean, okta: OktaStatus | null, at: Date): CardState {
  if (okta?.state === "blocked") return { tone: "bad", text: "Okta sign-in stopped" };
  const state = syncState(status, enabled, at);
  return okta?.state === "waiting" && state.tone !== "bad" ? { tone: "warn", text: `Okta failed ${okta.failures}× · retrying` } : state;
}

function syncState(status: SourceStatus, enabled: boolean, at: Date): CardState {
  if (status.needsReentry) return { tone: "bad", text: "Saved sign-in no longer works" };
  if (!status.configured) return { tone: "idle", text: "Not connected" };
  if (!enabled) return { tone: "idle", text: "Paused" };
  if (status.lastError) return { tone: "bad", text: "Last sync failed" };
  const items = `${status.items} item${status.items === 1 ? "" : "s"}`;
  if (!status.lastSyncAt) return { tone: "warn", text: `Not synced yet · ${items}` };
  return { tone: at.getTime() - Date.parse(status.lastSyncAt) > LATE_MS ? "warn" : "ok", text: `Synced ${relative(status.lastSyncAt, at)} · ${items}` };
}

/** Sync errors are stored as codes ("pull:http_303"): what they mean for this site. */
export function describeSourceError(id: SourceId, raw: string): string {
  const site = presetFor(id).label;
  const code = raw.replace(/^(pull|ingest):/, "");
  const redirect = /^http_30\d$/.test(code) || /HTTP 30\d/.test(code);
  if (id === "moodle" && redirect) return "Moodle signed this session out. Sign in again, or let Okta do it for you.";
  if (code.startsWith("okta_")) return raw.includes(" ") ? raw : `Okta sign-in failed (${code.slice(5).replace(/_/g, " ")}).`;
  if (code === "rate_limited" || code === "http_429" || /rate\s*limit\s*exceeded/i.test(code)) return `${site} asked for fewer requests. Unicorn tries again next hour.`;
  if (code === "unauthorized" || /HTTP 40[13]/.test(code)) return `${site} refused the saved sign-in. Sign in again.`;
  if (code === "timeout" || code === "network") return `${site} didn't answer. Unicorn tries again next hour.`;
  if (code === "sesskey_missing") return "Moodle's page loaded without a session key, which usually means it signed you out.";
  if (/^http_5\d\d$/.test(code)) return `${site} had an error of its own (${code.slice(5)}). Unicorn tries again next hour.`;
  return raw;
}

const SOURCE_COPY: Record<SourceId, string> = {
  moodle: "Your units, deadlines, submissions and grades.",
  ed: "Threads, answers and lessons from your units' forums.",
  ontrack: "Portfolio tasks, their status, due dates and your tutor's comments.",
};

export async function buildSettingsPayload(runtime: SettingsRuntime) {
  const at = now(runtime);
  const [settings, csrf, statuses] = await Promise.all([
    runtime.repository.get(),
    computeCsrfToken(runtime.adminToken),
    buildSourceStatuses(runtime.sourceEnv, runtime.credentials, runtime.lastCycle.byPlugin, runtime.itemCounts),
  ]);
  const sources = await Promise.all(
    SOURCE_IDS.map(async (id) => {
      const status = statuses.find((candidate) => candidate.id === id)!;
      const preset = presetFor(id);
      const lookup = await runtime.credentials.get(id);
      const prefill = nonSecretPrefill(id, runtime.sourceEnv, lookup);
      const enabled = !settings.disabledSources.includes(id);
      const okta = id === "moodle" ? await oktaStatus(runtime.sourceEnv, lookup.status === "ok" ? lookup.fields : undefined) : null;
      return {
        id,
        label: preset.label,
        description: SOURCE_COPY[id],
        configured: status.configured,
        enabled,
        stored: lookup.status !== "none",
        needsReentry: status.needsReentry,
        state: cardState(status, enabled, okta, at),
        items: status.items,
        lastSyncAt: status.lastSyncAt,
        errorText: status.needsReentry
          ? "The saved sign-in can't be read any more, usually because ADMIN_TOKEN changed. Enter it again."
          : enabled && status.lastError
            ? describeSourceError(id, status.lastError)
            : null,
        instructions: preset.instructions,
        instructionsUrl: preset.instructionsUrl,
        fields: preset.fields,
        prefill,
        okta,
        usesOkta: okta !== null && (okta.state !== "off" || (await siteUsesOkta(runtime, prefill.baseUrl ?? ""))),
      };
    }),
  );
  return {
    csrf,
    now: at.toISOString(),
    schedulerRunning: runtime.schedulerRunning,
    lastCycle: runtime.lastCycle,
    hasRemoteBrowser: Boolean(runtime.browser),
    settings: {
      timezone: settings.timezone,
      gradeScale: settings.gradeScale,
      askClient: settings.askClient ?? null,
      syncEnabled: settings.syncEnabled,
      retentionDays: settings.retentionDays,
    },
    commonTimezones: COMMON_TIMEZONES,
    gradeScales: (Object.keys(GRADE_SCALES) as GradeScaleId[]).map((id) => ({ id, name: GRADE_SCALES[id].name, bands: GRADE_SCALES[id].bands })),
    sources,
  };
}

// --- does this Moodle send sign-in to Okta? -----------------------------------------------------
//
// The card offers Okta first where the school uses it. The answer is kept for a week, and found in
// the background, so the page never waits for the school's server.

const OKTA_PROBE_KEY = "moodle_okta_probe";
const OKTA_RECHECK_MS = 7 * 86_400_000;
const OKTA_RETRY_MS = 3_600_000;

interface OktaProbe {
  baseUrl: string;
  usesOkta: boolean;
  checkedAt: string;
}

async function siteUsesOkta(runtime: SettingsRuntime, baseUrl: string): Promise<boolean> {
  if (!baseUrl.startsWith("https://")) return false;
  const row = await runtime.db.prepare("SELECT value_json FROM settings WHERE key = ?").bind(OKTA_PROBE_KEY).first<{ value_json: string }>();
  const known = row ? (JSON.parse(row.value_json) as OktaProbe) : null;
  const matches = known?.baseUrl === baseUrl;
  if (!matches || now(runtime).getTime() - Date.parse(known!.checkedAt) >= OKTA_RECHECK_MS) runtime.waitUntil?.(probeOkta(runtime, baseUrl).catch(() => undefined));
  return matches && known!.usesOkta === true;
}

async function probeOkta(runtime: SettingsRuntime, baseUrl: string): Promise<void> {
  const at = now(runtime);
  const probe: OktaProbe = await moodleUsesOkta(baseUrl, runtime.fetch ?? fetch).then(
    (usesOkta) => ({ baseUrl, usesOkta, checkedAt: at.toISOString() }),
    // A site that can't be reached is asked again in an hour.
    () => ({ baseUrl, usesOkta: false, checkedAt: new Date(at.getTime() - OKTA_RECHECK_MS + OKTA_RETRY_MS).toISOString() }),
  );
  await runtime.db
    .prepare(
      `INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    )
    .bind(OKTA_PROBE_KEY, JSON.stringify(probe), at.toISOString())
    .run();
}

const COMMON_TIMEZONES = [
  "UTC",
  "Australia/Sydney",
  "Australia/Melbourne",
  "Australia/Brisbane",
  "Australia/Perth",
  "Australia/Adelaide",
  "Australia/Darwin",
  "Australia/Hobart",
  "Asia/Singapore",
  "Asia/Kuala_Lumpur",
  "Asia/Hong_Kong",
  "Asia/Shanghai",
  "Asia/Tokyo",
  "Asia/Seoul",
  "Asia/Kolkata",
  "Asia/Jakarta",
  "Asia/Dubai",
  "Asia/Bangkok",
  "Europe/London",
  "Europe/Dublin",
  "Europe/Paris",
  "Europe/Berlin",
  "Europe/Madrid",
  "Europe/Rome",
  "Europe/Amsterdam",
  "Europe/Moscow",
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Los_Angeles",
  "America/Toronto",
  "America/Vancouver",
  "America/Sao_Paulo",
  "America/Mexico_City",
  "Pacific/Auckland",
  "Pacific/Fiji",
  "Pacific/Honolulu",
  "Africa/Cairo",
  "Africa/Johannesburg",
  "Africa/Lagos",
];
