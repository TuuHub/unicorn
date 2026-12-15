// Source registry + credentials (ADR-0038 onboarding by source).
//
// A preset is data, not code: id, label, the fields /settings collects, and how
// to get a token. Deviation from ADR-0038's "stored as PLUGIN_SECRET_*": the
// Worker cannot mutate its own Worker Secrets (ADR-0022), so a token pasted into
// /settings has nowhere else to live — it is encrypted application state in D1
// (`source_credentials`, migration 0014), never plaintext, never rendered back,
// never logged. A Worker Secret set the ops way (`wrangler secret put`) always
// wins over anything pasted, so an existing production deploy is untouched.

import { bumpDataEpoch } from "./db-cache";
import { CanvasPlugin, type CanvasPluginOptions } from "./plugins/campus/canvas-plugin";
import { EdPlugin, type EdPluginOptions, type EdRegion } from "./plugins/campus/ed-plugin";
import { MoodlePlugin, type MoodlePluginOptions } from "./plugins/campus/moodle-plugin";
import { OnTrackPlugin, type OnTrackPluginOptions } from "./plugins/campus/ontrack-plugin";
import type { Plugin } from "./plugins/plugin";
import { oktaLogin, renewMoodleSession, type OktaEnv } from "./moodle-okta";

export type SourceId = "ed" | "moodle" | "canvas" | "ontrack" | "gmail";

export const SOURCE_IDS: SourceId[] = ["ed", "moodle", "canvas", "ontrack", "gmail"];

// The plugin id each source registers items under (kernel/items.source), used to
// join source status against last_cycle results and item counts.
export const PLUGIN_ID: Record<SourceId, string> = {
  ed: "campus-ed",
  moodle: "campus-moodle",
  canvas: "campus-canvas",
  ontrack: "campus-ontrack",
  gmail: "gmail",
};

export type FieldType = "text" | "password" | "select";

export interface SourceField {
  key: string;
  label: string;
  type: FieldType;
  placeholder?: string;
  options?: readonly string[]; // required for type "select"
}

export interface SourcePreset {
  id: SourceId;
  label: string;
  fields: SourceField[];
  // One sentence: how to get a credential, plus the official page to get it from.
  instructions: string;
  instructionsUrl: string;
  // Shown instead of `instructions` on the hosted server (ADR-0046), where there is no wrangler.
  hostedInstructions?: string;
}

export const SOURCE_PRESETS: SourcePreset[] = [
  {
    id: "ed",
    label: "Ed Discussion",
    fields: [{ key: "token", label: "API token", type: "password" }],
    instructions: "Paste an Ed API token. unicorn works out the region.",
    instructionsUrl: "https://edstem.org/settings/api-tokens",
  },
  {
    id: "moodle",
    label: "Moodle",
    fields: [
      { key: "baseUrl", label: "Base URL", type: "text", placeholder: "https://moodle.example.edu" },
      { key: "session", label: "Session cookie (advanced)", type: "password" },
    ],
    instructions: "Run `npm run moodle:push -- <Moodle URL>` from your clone, or paste a session cookie.",
    hostedInstructions:
      "After `okta login`, run `npm run moodle:push -- --hosted <this site> --token <your token from Connect> <Moodle URL>` from a clone of unicorn — or paste your MoodleSession cookie below.",
    instructionsUrl: "https://unicorn.tuuhub.com/docs/unicorn/sources#moodle",
  },
  {
    id: "canvas",
    label: "Canvas",
    fields: [
      { key: "baseUrl", label: "Base URL", type: "text", placeholder: "https://school.instructure.com" },
      { key: "token", label: "Personal access token", type: "password" },
    ],
    instructions: "Make one in Canvas under Account, then Settings.",
    instructionsUrl: "https://canvas.instructure.com/doc/api/file.oauth.html#manual-token-generation",
  },
  {
    id: "ontrack",
    label: "OnTrack",
    fields: [
      { key: "baseUrl", label: "Base URL", type: "text", placeholder: "https://ontrack.example.edu" },
      { key: "username", label: "Username", type: "text", placeholder: "Your OnTrack username" },
      { key: "token", label: "Auth token", type: "password" },
    ],
    instructions: "Paste your OnTrack address, username and Auth-Token from an authenticated browser session or ontrack CLI.",
    instructionsUrl: "https://unicorn.tuuhub.com/docs/unicorn/sources#ontrack",
  },
  {
    id: "gmail",
    label: "Gmail",
    fields: [], // Google OAuth Connect flow (src/oauth.ts) — nothing pasted here.
    instructions: "Set the Google OAuth client secrets with wrangler, then use Connect Gmail below.",
    hostedInstructions: "Use Connect Gmail below if this instance's operator has enabled Google sign-in.",
    instructionsUrl: "https://console.cloud.google.com/apis/credentials",
  },
];

export function presetFor(id: SourceId): SourcePreset {
  const preset = SOURCE_PRESETS.find((candidate) => candidate.id === id);
  if (!preset) {
    throw new Error(`Unknown source id: ${id}`);
  }
  return preset;
}

export function isSourceId(value: string): value is SourceId {
  return (SOURCE_IDS as string[]).includes(value);
}

// --- Encryption --------------------------------------------------------------
//
// AES-256-GCM; the key is derived from ADMIN_TOKEN via HKDF-SHA256 (WebCrypto),
// never stored anywhere itself. Salt and info are fixed, documented constants —
// they don't need to be secret (HKDF's security comes from the input key
// material), they just need to be stable so re-deriving the key always produces
// the same bytes. A random 12-byte IV is drawn per value and stored alongside
// the ciphertext (both base64), per the standard AES-GCM nonce-reuse rule.
const HKDF_SALT = new TextEncoder().encode("unicorn/source-credentials/v1/salt");
const HKDF_INFO = new TextEncoder().encode("unicorn/source-credentials/v1/aes-256-gcm");
const IV_BYTES = 12;

export async function deriveCredentialKey(adminToken: string): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(adminToken), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: HKDF_SALT, info: HKDF_INFO },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

function fromBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

export interface EncryptedValue {
  ciphertext: string; // base64
  iv: string; // base64
}

export async function encryptFields(
  fields: Record<string, string>,
  adminToken: string,
  preDerivedKey?: CryptoKey,
): Promise<EncryptedValue> {
  const key = preDerivedKey ?? (await deriveCredentialKey(adminToken));
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const plaintext = new TextEncoder().encode(JSON.stringify(fields));
  const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plaintext);
  return { ciphertext: toBase64(new Uint8Array(encrypted)), iv: toBase64(iv) };
}

// Returns null on any failure (wrong key after ADMIN_TOKEN rotation, corrupted
// row, tampered ciphertext) — callers treat that exactly like "not configured"
// plus a "re-enter token" hint. Never throws: a bad credential row must never
// crash the sync cycle.
export async function decryptFields(
  value: EncryptedValue,
  adminToken: string,
  preDerivedKey?: CryptoKey,
): Promise<Record<string, string> | null> {
  try {
    const key = preDerivedKey ?? (await deriveCredentialKey(adminToken));
    const decrypted = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBase64(value.iv) }, key, fromBase64(value.ciphertext));
    const parsed = JSON.parse(new TextDecoder().decode(decrypted));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    return parsed as Record<string, string>;
  } catch {
    return null;
  }
}

// --- Credential store ----------------------------------------------------------

export type CredentialLookup =
  | { status: "none" }
  | { status: "ok"; fields: Record<string, string> }
  | { status: "invalid" }; // a row exists but no longer decrypts (ADMIN_TOKEN rotated)

export interface SourceCredentialStore {
  get(sourceId: SourceId): Promise<CredentialLookup>;
  getAll?(): Promise<Map<SourceId, CredentialLookup>>;
  save(sourceId: SourceId, fields: Record<string, string>): Promise<void>;
  delete(sourceId: SourceId): Promise<void>;
}

interface CredentialRow {
  source_id?: string;
  ciphertext: string;
  iv: string;
}

export class D1SourceCredentialStore implements SourceCredentialStore {
  private readonly cache = new Map<SourceId, CredentialLookup>();
  private allLoadedPromise: Promise<Map<SourceId, CredentialLookup>> | null = null;
  // Per-instance key cache (single-request lifetime; never shared globally across Worker requests).
  private keyPromise: Promise<CryptoKey> | null = null;

  constructor(
    private readonly db: D1Database,
    private readonly adminToken: string,
  ) {}

  private getKey(): Promise<CryptoKey> {
    if (!this.keyPromise) {
      const pending = deriveCredentialKey(this.adminToken);
      pending.catch(() => {
        if (this.keyPromise === pending) {
          this.keyPromise = null;
        }
      });
      this.keyPromise = pending;
    }
    return this.keyPromise;
  }

  async getAll(): Promise<Map<SourceId, CredentialLookup>> {
    if (this.allLoadedPromise) {
      return this.allLoadedPromise;
    }
    this.allLoadedPromise = this.loadAll();
    try {
      return await this.allLoadedPromise;
    } catch (error) {
      this.allLoadedPromise = null;
      throw error;
    }
  }

  private async loadAll(): Promise<Map<SourceId, CredentialLookup>> {
    const stmt = this.db.prepare("SELECT source_id, ciphertext, iv FROM source_credentials") as unknown as {
      all?: () => Promise<{ results: CredentialRow[] }>;
    };
    if (typeof stmt.all !== "function") {
      // Minimal test doubles may only implement prepare().bind().first().
      const entries = await Promise.all(SOURCE_IDS.map(async (id) => [id, await this.get(id)] as const));
      return new Map(entries);
    }
    const rows = await stmt.all();
    const byId = new Map<string, CredentialRow>();
    for (const row of rows.results) {
      if (row.source_id) {
        byId.set(row.source_id, row);
      }
    }
    const key = byId.size > 0 ? await this.getKey() : undefined;
    await Promise.all(
      SOURCE_IDS.map(async (id) => {
        const row = byId.get(id);
        if (!row) {
          this.cache.set(id, { status: "none" });
          return;
        }
        const fields = await decryptFields(row, this.adminToken, key);
        this.cache.set(id, fields ? { status: "ok", fields } : { status: "invalid" });
      }),
    );
    return new Map(this.cache);
  }

  async get(sourceId: SourceId): Promise<CredentialLookup> {
    const cached = this.cache.get(sourceId);
    if (cached) {
      return cached;
    }
    const row = await this.db
      .prepare("SELECT ciphertext, iv FROM source_credentials WHERE source_id = ?")
      .bind(sourceId)
      .first<CredentialRow>();
    if (!row) {
      const lookup: CredentialLookup = { status: "none" };
      this.cache.set(sourceId, lookup);
      return lookup;
    }
    const fields = await decryptFields(row, this.adminToken, await this.getKey());
    const lookup: CredentialLookup = fields ? { status: "ok", fields } : { status: "invalid" };
    this.cache.set(sourceId, lookup);
    return lookup;
  }

  async save(sourceId: SourceId, fields: Record<string, string>): Promise<void> {
    const encrypted = await encryptFields(fields, this.adminToken, await this.getKey());
    await this.db
      .prepare(
        `INSERT INTO source_credentials (source_id, ciphertext, iv, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT (source_id) DO UPDATE SET ciphertext = excluded.ciphertext, iv = excluded.iv, updated_at = excluded.updated_at`,
      )
      .bind(sourceId, encrypted.ciphertext, encrypted.iv, new Date().toISOString())
      .run();
    this.cache.set(sourceId, { status: "ok", fields: { ...fields } });
    this.allLoadedPromise = null;
    bumpDataEpoch(this.db);
  }

  async delete(sourceId: SourceId): Promise<void> {
    await this.db.prepare("DELETE FROM source_credentials WHERE source_id = ?").bind(sourceId).run();
    this.cache.set(sourceId, { status: "none" });
    this.allLoadedPromise = null;
    bumpDataEpoch(this.db);
  }
}

function fieldsOf(lookup: CredentialLookup): Record<string, string> | undefined {
  return lookup.status === "ok" ? lookup.fields : undefined;
}

// --- Env / D1 precedence -------------------------------------------------------
//
// Env slice this module needs. A plain object (not the full Worker Env) so tests
// don't have to fake bindings this module never touches.
export interface SourceEnv extends OktaEnv {
  ED_API_TOKEN?: string;
  MOODLE_BASE_URL?: string;
  MOODLE_SESSION?: string;
  CANVAS_BASE_URL?: string;
  PLUGIN_SECRET_CANVAS_TOKEN?: string;
  ONTRACK_BASE_URL?: string;
  ONTRACK_USERNAME?: string;
  PLUGIN_SECRET_ONTRACK_TOKEN?: string;
}

// Secret precedence: a Worker Secret set the ops way always wins over a value
// pasted into /settings, so an existing deploy that already has ED_API_TOKEN /
// MOODLE_SESSION / PLUGIN_SECRET_CANVAS_TOKEN / CANVAS_BASE_URL set is completely
// untouched by this feature.
function secretWins(envValue: string | undefined, stored: string | undefined): string | undefined {
  return envValue && envValue.length > 0 ? envValue : stored || undefined;
}

// A student's saved Moodle address takes precedence over an optional operator default.
function moodleUrl(stored?: string, envValue?: string): string {
  return stored?.trim() || envValue?.trim() || "";
}

export function resolveEdCredentials(env: SourceEnv, lookup: CredentialLookup): EdPluginOptions | null {
  const stored = fieldsOf(lookup);
  const token = secretWins(env.ED_API_TOKEN, stored?.token);
  if (!token) {
    return null;
  }
  const region = isEdRegion(stored?.region) ? stored.region : "au";
  return { token, region, apiBaseUrl: ED_API_BASES[region] };
}

// Each Ed region is its own API host and a token works on exactly one of them (the same
// table edstem-cli uses). Saving a token tries all three and keeps the one that answers.
export const ED_API_BASES: Record<EdRegion, string> = {
  au: "https://edstem.org/api/",
  us: "https://us.edstem.org/api/",
  eu: "https://eu.edstem.org/api/",
};

function isEdRegion(value: unknown): value is EdRegion {
  return typeof value === "string" && Object.hasOwn(ED_API_BASES, value);
}

/** The region whose API accepts this token, or null when none does. */
export async function detectEdRegion(token: string, fetcher: typeof fetch = fetch): Promise<EdRegion | null> {
  const regions = Object.keys(ED_API_BASES) as EdRegion[];
  const accepted = await Promise.all(
    regions.map(async (region) => {
      try {
        const response = await fetcher(`${ED_API_BASES[region]}user`, { headers: { authorization: `Bearer ${token}` } });
        return response.ok;
      } catch {
        return false;
      }
    }),
  );
  return regions.find((_, index) => accepted[index]) ?? null;
}

// A Moodle session is the one credential that expires, and D1 only ever holds one written by a
// sign-in (browser, Okta or pasted) after the deploy, so here the stored session beats the
// MOODLE_SESSION secret: the secret is only the starting point. With an Okta login and no session
// yet, the plugin starts signed out and signs in on its first pull.
export function resolveMoodleCredentials(env: SourceEnv, lookup: CredentialLookup): MoodlePluginOptions | null {
  const stored = fieldsOf(lookup);
  const session = stored?.session || env.MOODLE_SESSION || "";
  const baseUrl = moodleUrl(stored?.baseUrl, env.MOODLE_BASE_URL);
  if (!baseUrl || (!session && !oktaLogin(env, stored))) {
    return null;
  }
  return {
    baseUrl,
    session,
    ...(stored?.session && stored.cookieName ? { cookieName: stored.cookieName } : {}),
  };
}

export function resolveCanvasCredentials(env: SourceEnv, lookup: CredentialLookup): CanvasPluginOptions | null {
  const stored = fieldsOf(lookup);
  const token = secretWins(env.PLUGIN_SECRET_CANVAS_TOKEN, stored?.token);
  const baseUrl = secretWins(env.CANVAS_BASE_URL, stored?.baseUrl);
  if (!token || !baseUrl) {
    return null;
  }
  return { baseUrl, token };
}

export function resolveOnTrackCredentials(env: SourceEnv, lookup: CredentialLookup): OnTrackPluginOptions | null {
  const stored = fieldsOf(lookup);
  const token = secretWins(env.PLUGIN_SECRET_ONTRACK_TOKEN, stored?.token)?.trim();
  const username = secretWins(env.ONTRACK_USERNAME, stored?.username)?.trim();
  const baseUrl = secretWins(env.ONTRACK_BASE_URL, stored?.baseUrl)?.trim();
  if (!token || !username || !baseUrl) {
    return null;
  }
  try {
    const parsed = new URL(baseUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  } catch {
    return null;
  }
  return { baseUrl, username, token };
}

// Non-secret field values only, for prefilling the /settings form — password
// fields never round-trip (see resolve*Credentials for the full, secret-including
// resolution used to actually build a plugin).
export function nonSecretPrefill(id: SourceId, env: SourceEnv, lookup: CredentialLookup): Record<string, string> {
  const stored = fieldsOf(lookup);
  if (id === "ed") {
    return { region: isEdRegion(stored?.region) ? stored.region : "au" };
  }
  if (id === "moodle") {
    return { baseUrl: moodleUrl(stored?.baseUrl, env.MOODLE_BASE_URL) };
  }
  if (id === "canvas") {
    return { baseUrl: secretWins(env.CANVAS_BASE_URL, stored?.baseUrl) ?? "" };
  }
  if (id === "ontrack") {
    return {
      baseUrl: secretWins(env.ONTRACK_BASE_URL, stored?.baseUrl) ?? "",
      username: secretWins(env.ONTRACK_USERNAME, stored?.username) ?? "",
    };
  }
  return {};
}

// --- Plugin construction --------------------------------------------------------

function buildPluginFromLookup(
  id: SourceId,
  env: SourceEnv,
  lookup: CredentialLookup,
  credentials: SourceCredentialStore,
): Plugin | null {
  if (id === "ed") {
    const options = resolveEdCredentials(env, lookup);
    return options ? new EdPlugin(options) : null;
  }
  if (id === "moodle") {
    const options = resolveMoodleCredentials(env, lookup);
    if (!options) return null;
    const renew = () => renewMoodleSession({ baseUrl: options.baseUrl.replace(/\/$/, ""), env, credentials });
    return new MoodlePlugin({ ...options, renew });
  }
  if (id === "canvas") {
    const options = resolveCanvasCredentials(env, lookup);
    return options ? new CanvasPlugin(options) : null;
  }
  if (id === "ontrack") {
    const options = resolveOnTrackCredentials(env, lookup);
    return options ? new OnTrackPlugin(options) : null;
  }
  return null; // gmail is a declarative-plugin manifest, built by runtime/cycle.ts.
}

async function buildPlugin(id: SourceId, env: SourceEnv, credentials: SourceCredentialStore): Promise<Plugin | null> {
  if (id === "gmail") {
    return null;
  }
  return buildPluginFromLookup(id, env, await credentials.get(id), credentials);
}

// Builds every configured campus plugin (Ed, Moodle, Canvas, OnTrack) from env-or-D1
// credentials, skipping any source with nothing configured on either side.
// Gmail is not included: it is a manifest-driven DeclarativePlugin installed by
// the OAuth connect flow, assembled by runtime/cycle.ts alongside the others.
export async function buildSourcePlugins(env: SourceEnv, credentials: SourceCredentialStore): Promise<Plugin[]> {
  const campusIds = ["ed", "moodle", "canvas", "ontrack"] as const;
  const lookups = credentials.getAll
    ? await credentials.getAll()
    : new Map(await Promise.all(campusIds.map(async (id) => [id, await credentials.get(id)] as const)));
  const plugins: Plugin[] = [];
  for (const id of campusIds) {
    const plugin = buildPluginFromLookup(id, env, lookups.get(id) ?? { status: "none" }, credentials);
    if (plugin) {
      plugins.push(plugin);
    }
  }
  return plugins;
}

export type SourceTestResult = { ok: true; count: number } | { ok: false; error: string };

// Runs a source's pull() without ingesting anything — no kernel, no D1 item
// writes — purely to answer "does this credential work right now?" for the
// Test connection button.
export async function testSource(id: SourceId, env: SourceEnv, credentials: SourceCredentialStore): Promise<SourceTestResult> {
  if (id === "gmail") {
    return { ok: false, error: "Gmail is tested by reconnecting — use Connect Gmail." };
  }
  const plugin = await buildPlugin(id, env, credentials);
  if (!plugin) {
    return { ok: false, error: "Not configured yet — save a credential first." };
  }
  try {
    const items = await plugin.pull();
    return { ok: true, count: items.length };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

// --- Status view for /settings --------------------------------------------------

export interface SourceStatusRow {
  lastSyncAt: string | null;
  lastError: string | null;
}

export interface SourceStatus {
  id: SourceId;
  label: string;
  configured: boolean;
  needsReentry: boolean; // a credential row exists but no longer decrypts
  lastSyncAt: string | null;
  lastError: string | null;
  items: number;
}

// Active item counts per plugin id, for the Sources cards. One query, grouped —
// not N+1 per source.
export async function itemCountsByPlugin(db: D1Database): Promise<Record<string, number>> {
  const rows = await db
    .prepare("SELECT source, COUNT(*) AS count FROM items WHERE archived_at IS NULL GROUP BY source")
    .all<{ source: string; count: number }>();
  return Object.fromEntries(rows.results.map((row) => [row.source, row.count]));
}

export async function buildSourceStatuses(
  env: SourceEnv,
  credentials: SourceCredentialStore,
  lastCycleByPlugin: Record<string, SourceStatusRow>,
  itemCounts: Record<string, number>,
  gmailConfigured: boolean,
): Promise<SourceStatus[]> {
  const lookups = credentials.getAll
    ? await credentials.getAll()
    : new Map(
        await Promise.all(
          SOURCE_PRESETS.filter((preset) => preset.id !== "gmail").map(
            async (preset) => [preset.id, await credentials.get(preset.id)] as const,
          ),
        ),
      );
  const statuses: SourceStatus[] = [];
  for (const preset of SOURCE_PRESETS) {
    const lookup = preset.id === "gmail" ? { status: "none" as const } : (lookups.get(preset.id) ?? { status: "none" as const });
    const plugin = preset.id === "gmail" ? null : buildPluginFromLookup(preset.id, env, lookup, credentials);
    const pluginId = PLUGIN_ID[preset.id];
    const cycleRow = lastCycleByPlugin[pluginId];
    statuses.push({
      id: preset.id,
      label: preset.label,
      configured: preset.id === "gmail" ? gmailConfigured : plugin !== null,
      needsReentry: lookup.status === "invalid",
      lastSyncAt: cycleRow?.lastSyncAt ?? null,
      lastError: cycleRow?.lastError ?? null,
      items: itemCounts[pluginId] ?? 0,
    });
  }
  return statuses;
}
