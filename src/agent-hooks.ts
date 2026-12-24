// ADR-0063: waking the student's agent. A server can't start a conversation over MCP, so when
// something new arrives (src/pass/wake.ts) unicorn calls out to something that starts an agent
// run, and that run reads the news through the connector like any other session.
//
// Two kinds, and nothing app-specific beyond them:
// - routine: a Claude Code routine's API trigger (POST …/routines/trig_…/fire with its own bearer
//   token). The routine has the unicorn connector, so the run it starts can read and write.
// - webhook: any HTTPS endpoint, signed the Standard Webhooks way (webhook-id, webhook-timestamp,
//   webhook-signature), so n8n, Zapier, Make, a GitHub Action or a small script can start whatever
//   agent the student uses.
//
// URLs, tokens and signing secrets are credentials: the student enters them on the panel, they
// are stored encrypted like notification channels (ADR-0022), and no agent tool reads or writes
// them.

import { assertPublicHttpsUrl } from "./notify/channels";
import { decryptFields, deriveCredentialKey, encryptFields } from "./sources";

export type HookKind = "routine" | "webhook";

export interface HookSummary {
  id: string;
  kind: HookKind;
  name: string;
  /** The endpoint's host, or the routine id: never the token or the full URL. */
  hint: string;
  enabled: boolean;
  lastAt: string | null;
  lastOk: boolean | null;
  lastText: string | null;
  lastLink: string | null;
  createdAt: string;
  /** Saved with a different ADMIN_TOKEN: it no longer decrypts and must be entered again. */
  invalid?: boolean;
}

interface RoutineConfig {
  url: string;
  token: string;
}

interface WebhookConfig {
  url: string;
  secret: string;
  authorization: string;
}

interface Hook extends HookSummary {
  config: RoutineConfig | WebhookConfig | null;
}

export const HOOK_LIMIT = 5;
const NAME_LIMIT = 40;
const ROUTINE_URL = /^https:\/\/api\.anthropic\.com\/v1\/claude_code\/routines\/(trig_[A-Za-z0-9_-]{6,80})\/fire$/;
const ROUTINE_ID = /^trig_[A-Za-z0-9_-]{6,80}$/;
// The fire endpoint's beta header. The endpoint accepts requests with and without it; sending it
// keeps working if the beta becomes required again.
const ROUTINE_BETA = "experimental-cc-routine-2026-04-01";
const ROUTINE_TEXT_LIMIT = 65_536;
const TIMEOUT_MS = 10_000;
// Webhook retries keep the same webhook-id, so a receiver that dedupes sees one event. A routine
// is never retried: each fire starts a new session.
const WEBHOOK_RETRY_MS = [1_000, 3_000];

export class HookError extends Error {}

// --- validation ----------------------------------------------------------------------------------

/** A routine's fire URL (or just its trig_ id) and the token generated for it. */
export function validateRoutine(input: { url: string; token: string }): RoutineConfig {
  const raw = input.url.trim();
  const url = ROUTINE_ID.test(raw) ? `https://api.anthropic.com/v1/claude_code/routines/${raw}/fire` : raw;
  if (!ROUTINE_URL.test(url)) {
    throw new HookError("Paste the URL shown under the routine's API trigger: https://api.anthropic.com/v1/claude_code/routines/trig_…/fire");
  }
  const token = input.token.trim();
  if (!/^\S{20,1024}$/.test(token)) throw new HookError("Paste the token shown when you generated it (it starts with sk-ant-oat01-).");
  return { url, token };
}

export function validateWebhook(input: { url: string; authorization?: string }): Omit<WebhookConfig, "secret"> {
  let url: URL;
  try {
    // The same guard as notification webhooks: https, no credentials in it, a public host.
    url = assertPublicHttpsUrl(input.url.trim(), "The webhook URL");
  } catch (error) {
    throw new HookError(error instanceof Error ? error.message : "That isn't a URL.");
  }
  const authorization = (input.authorization ?? "").trim();
  if (authorization.length > 2_000 || /[\r\n]/.test(authorization)) throw new HookError("The Authorization value must be one line.");
  return { url: url.toString(), authorization };
}

function cleanName(name: string, kind: HookKind): string {
  const value = name.replace(/\s+/g, " ").trim().slice(0, NAME_LIMIT);
  return value || (kind === "routine" ? "Claude Code routine" : "Webhook");
}

function hintOf(kind: HookKind, url: string): string {
  if (kind === "routine") return url.match(ROUTINE_URL)?.[1] ?? "routine";
  return new URL(url).host;
}

function randomId(prefix: string, bytes = 6): string {
  return `${prefix}${[...crypto.getRandomValues(new Uint8Array(bytes))].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** A Standard Webhooks signing secret: whsec_ and 32 random bytes in base64. */
export function newSigningSecret(): string {
  return `whsec_${base64(crypto.getRandomValues(new Uint8Array(32)))}`;
}

/** The Standard Webhooks signature of one delivery: v1, then base64(HMAC-SHA256(id.timestamp.body)). */
export async function signWebhook(secret: string, id: string, timestamp: number, body: string): Promise<string> {
  const keyBytes = Uint8Array.from(atob(secret.replace(/^whsec_/, "")), (ch) => ch.charCodeAt(0));
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${id}.${timestamp}.${body}`));
  return `v1,${base64(new Uint8Array(mac))}`;
}

// --- the store -----------------------------------------------------------------------------------

interface HookRow {
  id: string;
  kind: HookKind;
  name: string;
  hint: string;
  ciphertext: string;
  iv: string;
  enabled: number;
  last_at: string | null;
  last_status: string | null;
  last_link: string | null;
  created_at: string;
}

function lastStatus(value: string | null): { ok: boolean | null; text: string | null } {
  if (!value) return { ok: null, text: null };
  try {
    const parsed = JSON.parse(value) as { ok?: unknown; text?: unknown };
    return { ok: parsed.ok === true, text: typeof parsed.text === "string" ? parsed.text : null };
  } catch {
    return { ok: null, text: null };
  }
}

export class AgentHooks {
  private keyPromise: Promise<CryptoKey> | null = null;

  constructor(
    private readonly db: D1Database,
    private readonly adminToken: string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private key(): Promise<CryptoKey> {
    this.keyPromise ??= deriveCredentialKey(this.adminToken);
    return this.keyPromise;
  }

  private async rows(): Promise<HookRow[]> {
    const result = await this.db.prepare("SELECT * FROM agent_hooks ORDER BY created_at").all<HookRow>();
    return result.results;
  }

  private summary(row: HookRow): HookSummary {
    const last = lastStatus(row.last_status);
    return {
      id: row.id,
      kind: row.kind,
      name: row.name,
      hint: row.hint,
      enabled: row.enabled === 1,
      lastAt: row.last_at,
      lastOk: last.ok,
      lastText: last.text,
      lastLink: row.last_link,
      createdAt: row.created_at,
    };
  }

  async list(): Promise<HookSummary[]> {
    const rows = await this.rows();
    const key = rows.length ? await this.key() : undefined;
    return Promise.all(
      rows.map(async (row) => {
        const fields = await decryptFields(row, this.adminToken, key);
        return fields ? this.summary(row) : { ...this.summary(row), invalid: true };
      }),
    );
  }

  private async load(onlyEnabled: boolean, id?: string): Promise<Hook[]> {
    const rows = (await this.rows()).filter((row) => (!onlyEnabled || row.enabled === 1) && (!id || row.id === id));
    const key = rows.length ? await this.key() : undefined;
    return Promise.all(
      rows.map(async (row) => {
        const fields = await decryptFields(row, this.adminToken, key);
        const config = fields ? (row.kind === "routine" ? { url: fields.url, token: fields.token } : { url: fields.url, secret: fields.secret, authorization: fields.authorization ?? "" }) : null;
        return { ...this.summary(row), config, invalid: !fields || undefined };
      }),
    );
  }

  /**
   * Saves a new hook. A webhook gets a signing secret, returned once so the student can give it to
   * the receiver; the panel never shows it again.
   */
  async add(kind: HookKind, input: { name?: string; url: string; token?: string; authorization?: string }): Promise<{ hook: HookSummary; secret: string | null }> {
    const count = await this.db.prepare("SELECT COUNT(*) AS n FROM agent_hooks").first<{ n: number }>();
    if ((count?.n ?? 0) >= HOOK_LIMIT) throw new HookError(`Up to ${HOOK_LIMIT} hooks. Remove one first.`);
    let fields: Record<string, string>;
    let secret: string | null = null;
    if (kind === "routine") {
      fields = { ...validateRoutine({ url: input.url, token: input.token ?? "" }) };
    } else if (kind === "webhook") {
      secret = newSigningSecret();
      fields = { ...validateWebhook({ url: input.url, authorization: input.authorization }), secret };
    } else {
      throw new HookError("Unknown kind of hook.");
    }
    const at = this.now().toISOString();
    const row: HookRow = {
      id: randomId("hook_"),
      kind,
      name: cleanName(input.name ?? "", kind),
      hint: hintOf(kind, fields.url),
      ...(await encryptFields(fields, this.adminToken, await this.key())),
      enabled: 1,
      last_at: null,
      last_status: null,
      last_link: null,
      created_at: at,
    };
    await this.db
      .prepare("INSERT INTO agent_hooks (id, kind, name, hint, ciphertext, iv, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)")
      .bind(row.id, row.kind, row.name, row.hint, row.ciphertext, row.iv, at, at)
      .run();
    return { hook: this.summary(row), secret };
  }

  async setEnabled(id: string, enabled: boolean): Promise<boolean> {
    const result = await this.db.prepare("UPDATE agent_hooks SET enabled = ?, updated_at = ? WHERE id = ?").bind(enabled ? 1 : 0, this.now().toISOString(), id).run();
    return (result.meta?.changes ?? 0) > 0;
  }

  async remove(id: string): Promise<boolean> {
    const result = await this.db.prepare("DELETE FROM agent_hooks WHERE id = ?").bind(id).run();
    return (result.meta?.changes ?? 0) > 0;
  }

  /** The panel's origin when a hook was added, so a wake from the cycle can name the MCP URL. */
  async rememberOrigin(origin: string): Promise<void> {
    if (!/^https:\/\/[^/\s]+$/.test(origin)) return;
    await this.db
      .prepare(
        `INSERT INTO settings (key, value_json, updated_at) VALUES ('agent_hooks_origin', ?, ?)
         ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      )
      .bind(JSON.stringify(origin), this.now().toISOString())
      .run();
  }

  async origin(): Promise<string | null> {
    const row = await this.db.prepare("SELECT value_json FROM settings WHERE key = 'agent_hooks_origin'").first<{ value_json: string }>();
    const value = row ? JSON.parse(row.value_json) : null;
    return typeof value === "string" ? value : null;
  }

  /** Whether any hook is switched on, without decrypting one. */
  async anyEnabled(): Promise<boolean> {
    return (await this.rows()).some((row) => row.enabled === 1);
  }

  private async record(outcome: HookOutcome, at: string): Promise<void> {
    await this.db
      .prepare("UPDATE agent_hooks SET last_at = ?, last_status = ?, last_link = ? WHERE id = ?")
      .bind(at, JSON.stringify({ ok: outcome.ok, text: outcome.text }), outcome.link, outcome.id)
      .run();
  }

  /**
   * Calls every enabled hook (or the one named) with the event, and records how each went. `first`
   * calls only the first enabled hook that still decrypts: one change starts one run, not one per hook.
   */
  async fire(event: WakeEvent, options: { id?: string; first?: boolean; fetcher?: typeof fetch; sleep?: (ms: number) => Promise<void> } = {}): Promise<HookOutcome[]> {
    const loaded = await this.load(!options.id, options.id);
    const hooks = options.first ? loaded.filter((hook) => hook.config).slice(0, 1) : loaded;
    const at = this.now();
    const outcomes = await Promise.all(hooks.map((hook) => fireOne(hook, event, at, options.fetcher ?? fetch, options.sleep ?? defaultSleep)));
    await Promise.all(outcomes.map((outcome) => this.record(outcome, at.toISOString()).catch(() => undefined)));
    return outcomes;
  }
}

// --- firing --------------------------------------------------------------------------------------

export interface WakeEvent {
  type: "test" | "assignment.new" | "assignment.changed";
  /** assignment.new / assignment.changed (src/pass/wake.ts): what changed, and the changes cursor before it. */
  assignments?: { since: number; items: AssignmentChange[] };
  /** The MCP address, so a receiver knows which unicorn to connect to. */
  mcpUrl: string | null;
  panelUrl: string | null;
}

export interface AssignmentChange {
  change: "new" | "due date" | "spec" | "file";
  title: string;
  course: string | null;
  url: string | null;
  detail?: string;
}

export interface HookOutcome {
  id: string;
  name: string;
  kind: HookKind;
  ok: boolean;
  text: string;
  link: string | null;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** What a routine is told, and the `text` of a webhook's payload. */
export function wakeText(event: WakeEvent): string {
  if (event.assignments) return assignmentText(event);
  return "unicorn test: the student pressed Send test on the panel to check that unicorn can start this run. Nothing to do. When an assessment appears or changes, a run like this one is told what to read.";
}

/** An assignment wake: unicorn saw an assessment appear or change; the run works out what to do. */
function assignmentText(event: WakeEvent): string {
  const { since, items } = event.assignments!;
  return [
    event.type === "assignment.new" ? "unicorn saw a new assessment for the student:" : "unicorn saw an assessment change for the student:",
    ...items.map((item) => `- ${item.course ? `${item.course}: ` : ""}${item.title} (${item.change}${item.detail ? `: ${item.detail}` : ""})`),
    "",
    `With the unicorn connector: call changes({cursor:${since}}) for the details, then read the assessment and the unit's rules with the source tools. Work out what the student needs to do and by when, and break the work down for them within the unit's rules on AI use. Submitting or posting needs the student's yes in a chat: never do it from this run.`,
    event.mcpUrl ? `unicorn's MCP server: ${event.mcpUrl}` : "",
  ]
    .filter((line, index, all) => line !== "" || all[index - 1] !== "")
    .join("\n")
    .slice(0, ROUTINE_TEXT_LIMIT);
}

export function webhookPayload(event: WakeEvent, deliveryId: string, at: Date): Record<string, unknown> {
  return {
    type: event.type,
    id: deliveryId,
    timestamp: at.toISOString(),
    data: {
      ...(event.assignments ? { assignments: event.assignments, next: { tool: "changes", arguments: { cursor: event.assignments.since } } } : {}),
      mcpUrl: event.mcpUrl,
      panelUrl: event.panelUrl,
      text: wakeText(event),
    },
  };
}

async function timedFetch(fetcher: typeof fetch, url: string, init: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    return await fetcher(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function failure(hook: Hook, text: string): HookOutcome {
  return { id: hook.id, name: hook.name, kind: hook.kind, ok: false, text, link: null };
}

async function fireOne(hook: Hook, event: WakeEvent, at: Date, fetcher: typeof fetch, sleep: (ms: number) => Promise<void>): Promise<HookOutcome> {
  if (!hook.config) return failure(hook, "Saved with an older key. Remove it and add it again.");
  try {
    return hook.kind === "routine" ? await fireRoutine(hook, hook.config as RoutineConfig, event, fetcher) : await fireWebhook(hook, hook.config as WebhookConfig, event, at, fetcher, sleep);
  } catch (error) {
    const aborted = error instanceof Error && error.name === "AbortError";
    return failure(hook, aborted ? "No answer within 10 seconds." : "Couldn't reach it.");
  }
}

async function fireRoutine(hook: Hook, config: RoutineConfig, event: WakeEvent, fetcher: typeof fetch): Promise<HookOutcome> {
  const response = await timedFetch(fetcher, config.url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${config.token}`,
      "anthropic-version": "2023-06-01",
      "anthropic-beta": ROUTINE_BETA,
      "content-type": "application/json",
    },
    body: JSON.stringify({ text: wakeText(event) }),
  });
  const json = (await response.json().catch(() => null)) as { claude_code_session_url?: unknown; error?: { message?: unknown } } | null;
  if (response.ok) {
    const link = typeof json?.claude_code_session_url === "string" && json.claude_code_session_url.startsWith("https://") ? json.claude_code_session_url : null;
    return { id: hook.id, name: hook.name, kind: hook.kind, ok: true, text: `Started a run of ${hook.name}.`, link };
  }
  const reason =
    response.status === 401
      ? "The routine turned the token down. Generate a new one and add the routine again."
      : response.status === 403
        ? "This account can't fire routines from the API."
        : response.status === 404
          ? "No such routine. Check the URL."
          : response.status === 429
            ? "The routine hit its hourly limit. Try again later."
            : response.status === 400 && typeof json?.error?.message === "string" && /paus/i.test(json.error.message)
              ? "The routine is paused."
              : `The routine answered ${response.status}.`;
  return failure(hook, reason);
}

async function fireWebhook(hook: Hook, config: WebhookConfig, event: WakeEvent, at: Date, fetcher: typeof fetch, sleep: (ms: number) => Promise<void>): Promise<HookOutcome> {
  const deliveryId = randomId("msg_", 10);
  const body = JSON.stringify(webhookPayload(event, deliveryId, at));
  let last = "";
  for (let attempt = 0; attempt <= WEBHOOK_RETRY_MS.length; attempt += 1) {
    if (attempt > 0) await sleep(WEBHOOK_RETRY_MS[attempt - 1]);
    const timestamp = Math.floor(Date.now() / 1000);
    const headers: Record<string, string> = {
      "content-type": "application/json",
      "user-agent": "unicorn-webhooks/1",
      "webhook-id": deliveryId,
      "webhook-timestamp": String(timestamp),
      "webhook-signature": await signWebhook(config.secret, deliveryId, timestamp, body),
    };
    if (config.authorization) headers.authorization = config.authorization;
    let response: Response;
    try {
      response = await timedFetch(fetcher, config.url, { method: "POST", headers, body });
    } catch (error) {
      last = error instanceof Error && error.name === "AbortError" ? "No answer within 10 seconds." : "Couldn't reach it.";
      continue;
    }
    if (response.ok) {
      // A receiver may answer with a link to the run it started; the panel shows it beside the hook.
      const json = (await response.json().catch(() => null)) as { link?: unknown } | null;
      const link = typeof json?.link === "string" && /^https:\/\//.test(json.link) ? json.link : null;
      return { id: hook.id, name: hook.name, kind: hook.kind, ok: true, text: `Sent to ${hook.name}.`, link };
    }
    last = `It answered ${response.status}.`;
    if (response.status !== 429 && response.status < 500) break;
  }
  return failure(hook, last);
}

// --- the panel -----------------------------------------------------------------------------------

/**
 * POST /panel/agent-hooks. `action`: add (kind, name, url, token for a routine, authorization for a
 * webhook), enable (id, on), test (id), remove (id). Answers with every hook, and after adding a
 * webhook, its signing secret, which is shown this once.
 */
export async function handleAgentHooksPost(
  hooks: AgentHooks,
  form: FormData,
  context: { mcpUrl: string | null; panelUrl: string | null; fetcher?: typeof fetch },
): Promise<Response> {
  const json = (body: Record<string, unknown>, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
  const text = (name: string) => String(form.get(name) ?? "");
  const id = text("id");
  try {
    switch (text("action")) {
      case "add": {
        const kind = text("kind") as HookKind;
        if (context.panelUrl) await hooks.rememberOrigin(context.panelUrl).catch(() => undefined);
        const added = await hooks.add(kind, { name: text("name"), url: text("url"), token: text("token"), authorization: text("authorization") });
        return json({ ok: true, hooks: await hooks.list(), secret: added.secret, added: added.hook.id });
      }
      case "enable":
        if (!(await hooks.setEnabled(id, text("on") === "1"))) throw new HookError("No such hook.");
        return json({ ok: true, hooks: await hooks.list() });
      case "test": {
        const [outcome] = await hooks.fire({ type: "test", mcpUrl: context.mcpUrl, panelUrl: context.panelUrl }, { id, fetcher: context.fetcher });
        if (!outcome) throw new HookError("No such hook.");
        return json({ ok: true, hooks: await hooks.list(), outcome });
      }
      case "remove":
        await hooks.remove(id);
        return json({ ok: true, hooks: await hooks.list() });
      default:
        return json({ ok: false, error: "Unknown action." }, 400);
    }
  } catch (error) {
    if (error instanceof HookError) return json({ ok: false, error: error.message }, 400);
    throw error;
  }
}
