// The student's oversight of their agent on the campus pass: a log of what it read and did, what
// unicorn woke it for, the actions held for the student's approval, and the student's rules for
// which actions are allowed (ADR-0069, amendment 2).

export type LogKind = "read" | "act" | "wake";
export type LogStatus = "ok" | "error" | "preview" | "pending" | "approved" | "rejected" | "blocked" | "failed";

export interface LogEntry {
  id: string;
  at: string;
  kind: LogKind;
  tool: string;
  action: string | null;
  path: string | null;
  source: string | null;
  unit: string | null;
  args: Record<string, unknown> | null;
  status: LogStatus;
  /** What came back; while it waits for the student, what they are asked (approvals.ts). */
  resultText: string | null;
  actor: string | null;
  via: string | null;
  decidedAt: string | null;
}

interface Row {
  id: string;
  at: string;
  kind: LogKind;
  tool: string;
  action: string | null;
  path: string | null;
  source: string | null;
  unit: string | null;
  args_json: string | null;
  status: LogStatus;
  result_text: string | null;
  actor: string | null;
  via: string | null;
  decided_at: string | null;
  payload_json?: string | null;
}

const RESULT_LIMIT = 6000;
const RETENTION_DAYS = 60;

function toEntry(row: Row): LogEntry {
  return {
    id: row.id,
    at: row.at,
    kind: row.kind,
    tool: row.tool,
    action: row.action,
    path: row.path,
    source: row.source,
    unit: row.unit,
    args: row.args_json ? (JSON.parse(row.args_json) as Record<string, unknown>) : null,
    status: row.status,
    resultText: row.result_text,
    actor: row.actor,
    via: row.via,
    decidedAt: row.decided_at,
  };
}

/** Arguments as the student should see them: file bytes become a name and a size. */
export function displayArgs(args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    if (key === "attachments" && Array.isArray(value)) {
      out[key] = value.map((entry) => {
        const file = entry as { name?: unknown; content_base64?: unknown };
        return { name: file.name, bytes: typeof file.content_base64 === "string" ? Math.floor((file.content_base64.length * 3) / 4) : 0 };
      });
    } else if (value && typeof value === "object" && !Array.isArray(value)) {
      out[key] = displayArgs(value as Record<string, unknown>);
    } else {
      out[key] = value;
    }
  }
  return out;
}

export class AgentLog {
  constructor(
    private readonly db: D1Database,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async record(entry: Omit<LogEntry, "id" | "at" | "decidedAt"> & { payload?: Record<string, unknown> }): Promise<string> {
    const id = crypto.randomUUID();
    await this.db
      .prepare(
        `INSERT INTO agent_log (id, at, kind, tool, action, path, source, unit, args_json, status, result_text, actor, via, payload_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id,
        this.now().toISOString(),
        entry.kind,
        entry.tool,
        entry.action,
        entry.path,
        entry.source,
        entry.unit,
        entry.args ? JSON.stringify(displayArgs(entry.args)) : null,
        entry.status,
        entry.resultText ? entry.resultText.slice(0, RESULT_LIMIT) : null,
        entry.actor,
        entry.via,
        entry.payload ? JSON.stringify(entry.payload) : null,
      )
      .run();
    return id;
  }

  async list(options: { kind?: LogKind; limit?: number; before?: string } = {}): Promise<LogEntry[]> {
    const where: string[] = [];
    const binds: unknown[] = [];
    if (options.kind) {
      where.push("kind = ?");
      binds.push(options.kind);
    }
    if (options.before) {
      where.push("at < ?");
      binds.push(options.before);
    }
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
    const rows = await this.db
      .prepare(
        `SELECT id, at, kind, tool, action, path, source, unit, args_json, status, result_text, actor, via, decided_at FROM agent_log
         ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY at DESC LIMIT ${limit}`,
      )
      .bind(...binds)
      .all<Row>();
    return rows.results.map(toEntry);
  }

  async get(id: string): Promise<LogEntry | null> {
    const row = await this.db.prepare("SELECT * FROM agent_log WHERE id = ?").bind(id).first<Row>();
    return row ? toEntry(row) : null;
  }

  /** The id of the same action, down to its last argument, when it already waits for the student. */
  async waiting(action: string, path: string, payload: Record<string, unknown>): Promise<string | null> {
    const row = await this.db
      .prepare("SELECT id FROM agent_log WHERE status = 'pending' AND action = ? AND path = ? AND payload_json = ? LIMIT 1")
      .bind(action, path, JSON.stringify(payload))
      .first<{ id: string }>();
    return row?.id ?? null;
  }

  /** What waits for the student, and what they decided in the last few days, newest first. */
  async decisions(days = 3, limit = 10): Promise<LogEntry[]> {
    const since = new Date(this.now().getTime() - days * 86_400_000).toISOString();
    const rows = await this.db
      .prepare(
        `SELECT id, at, kind, tool, action, path, source, unit, args_json, status, result_text, actor, via, decided_at FROM agent_log
         WHERE status = 'pending' OR (status IN ('approved', 'rejected', 'failed') AND decided_at >= ?) ORDER BY COALESCE(decided_at, at) DESC LIMIT ${limit}`,
      )
      .bind(since)
      .all<Row>();
    return rows.results.map(toEntry);
  }

  async pending(): Promise<LogEntry[]> {
    const rows = await this.db
      .prepare("SELECT id, at, kind, tool, action, path, source, unit, args_json, status, result_text, actor, via, decided_at FROM agent_log WHERE status = 'pending' ORDER BY at")
      .all<Row>();
    return rows.results.map(toEntry);
  }

  /** The held action with its full arguments, for running it once approved. */
  async held(id: string): Promise<(LogEntry & { payload: Record<string, unknown> }) | null> {
    const row = await this.db.prepare("SELECT * FROM agent_log WHERE id = ? AND status = 'pending'").bind(id).first<Row>();
    if (!row || !row.payload_json) return null;
    return { ...toEntry(row), payload: JSON.parse(row.payload_json) as Record<string, unknown> };
  }

  /** Claims a held action for running: only one approval can take it, even if two land at once. */
  async take(id: string): Promise<(LogEntry & { payload: Record<string, unknown> }) | null> {
    const held = await this.held(id);
    if (!held) return null;
    const claimed = await this.db
      .prepare("UPDATE agent_log SET status = 'approved', decided_at = ?, payload_json = NULL WHERE id = ? AND status = 'pending'")
      .bind(this.now().toISOString(), id)
      .run();
    return (claimed.meta?.changes ?? 0) > 0 ? held : null;
  }

  async decide(id: string, status: "approved" | "rejected" | "failed", resultText?: string): Promise<void> {
    await this.db
      .prepare("UPDATE agent_log SET status = ?, decided_at = ?, payload_json = NULL, result_text = COALESCE(?, result_text) WHERE id = ?")
      .bind(status, this.now().toISOString(), resultText ? resultText.slice(0, RESULT_LIMIT) : null, id)
      .run();
  }

  /** Counts for the page's summary line: the last 24 hours, and the agents seen this week. */
  async stats(): Promise<{ reads24h: number; acts24h: number; failed24h: number; wakes24h: number; agents7d: string[] }> {
    const now = this.now().getTime();
    const day = new Date(now - 86_400_000).toISOString();
    const week = new Date(now - 7 * 86_400_000).toISOString();
    const [counts, agents] = await Promise.all([
      this.db
        .prepare(
          `SELECT SUM(kind = 'read') AS reads, SUM(kind = 'act' AND status NOT IN ('preview', 'pending')) AS acts,
                  SUM(status IN ('error', 'failed', 'blocked')) AS failed, SUM(kind = 'wake') AS wakes
           FROM agent_log WHERE at >= ?`,
        )
        .bind(day)
        .first<{ reads: number | null; acts: number | null; failed: number | null; wakes: number | null }>(),
      this.db.prepare("SELECT DISTINCT actor FROM agent_log WHERE at >= ? AND kind != 'wake' AND actor IS NOT NULL LIMIT 8").bind(week).all<{ actor: string }>(),
    ]);
    return {
      reads24h: counts?.reads ?? 0,
      acts24h: counts?.acts ?? 0,
      failed24h: counts?.failed ?? 0,
      wakes24h: counts?.wakes ?? 0,
      agents7d: agents.results.map((row) => row.actor),
    };
  }

  async prune(days = RETENTION_DAYS): Promise<void> {
    const cutoff = new Date(this.now().getTime() - days * 86_400_000).toISOString();
    await this.db.prepare("DELETE FROM agent_log WHERE at < ? AND status != 'pending'").bind(cutoff).run();
  }
}

// --- the student's rules -------------------------------------------------------------------------

/** allow: the agent acts at once. approve: the student is asked first, in the conversation or on the
 * panel (approvals.ts). block: never. */
export type ActMode = "allow" | "approve" | "block";
export const ACT_ACTIONS = ["submit", "post", "reply", "comment", "set_status", "answer", "mark_read"] as const;
export type ActAction = (typeof ACT_ACTIONS)[number];

export interface ActRule {
  action: ActAction;
  /** A site (moodle, ed, ontrack), or null for every site. */
  source: string | null;
  /** A unit code, or null for every unit. */
  unit: string | null;
  mode: ActMode;
}

export interface ActPolicies {
  defaults: Record<ActAction, ActMode>;
  rules: ActRule[];
}

/** Two things can't be taken back and are seen by others: handing work in, and posting on a forum. */
export const DEFAULT_POLICIES: ActPolicies = {
  defaults: { submit: "approve", post: "approve", reply: "approve", comment: "allow", set_status: "allow", answer: "allow", mark_read: "allow" },
  rules: [],
};

const MODES = new Set<ActMode>(["allow", "approve", "block"]);

export function parsePolicies(raw: unknown): ActPolicies {
  const input = (raw && typeof raw === "object" ? raw : {}) as Partial<ActPolicies>;
  const defaults = { ...DEFAULT_POLICIES.defaults };
  for (const action of ACT_ACTIONS) {
    const mode = (input.defaults as Record<string, unknown> | undefined)?.[action];
    if (typeof mode === "string" && MODES.has(mode as ActMode)) defaults[action] = mode as ActMode;
  }
  const rules = Array.isArray(input.rules)
    ? input.rules
        .filter((rule): rule is ActRule => Boolean(rule) && (ACT_ACTIONS as readonly string[]).includes(rule.action) && MODES.has(rule.mode))
        .map((rule) => ({
          action: rule.action,
          source: typeof rule.source === "string" && ["moodle", "ed", "ontrack"].includes(rule.source) ? rule.source : null,
          unit: typeof rule.unit === "string" && /^[A-Za-z]{3,4}\d{4}$/.test(rule.unit) ? rule.unit.toUpperCase() : null,
          mode: rule.mode,
        }))
        .slice(0, 100)
    : [];
  return { defaults, rules };
}

export async function loadPolicies(db: D1Database): Promise<ActPolicies> {
  const row = await db.prepare("SELECT value_json FROM settings WHERE key = 'pass_policies'").first<{ value_json: string }>();
  return parsePolicies(row ? JSON.parse(row.value_json) : null);
}

export async function savePolicies(db: D1Database, policies: ActPolicies, now = new Date()): Promise<ActPolicies> {
  const clean = parsePolicies(policies);
  await db
    .prepare(
      `INSERT INTO settings (key, value_json, updated_at) VALUES ('pass_policies', ?, ?)
       ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    )
    .bind(JSON.stringify(clean), now.toISOString())
    .run();
  return clean;
}

/** The strictest matching rule wins among the most specific ones; with none, the action's default. */
export function modeFor(policies: ActPolicies, action: string, source: string, unit: string | null): ActMode {
  const strict: Record<ActMode, number> = { allow: 0, approve: 1, block: 2 };
  const matching = policies.rules.filter(
    (rule) => rule.action === action && (rule.source === null || rule.source === source) && (rule.unit === null || (unit !== null && rule.unit === unit)),
  );
  if (!matching.length) return policies.defaults[action as ActAction] ?? "approve";
  const specificity = (rule: ActRule) => (rule.unit ? 2 : 0) + (rule.source ? 1 : 0);
  const top = Math.max(...matching.map(specificity));
  return matching.filter((rule) => specificity(rule) === top).reduce<ActMode>((mode, rule) => (strict[rule.mode] > strict[mode] ? rule.mode : mode), "allow");
}

/** Best-effort client name from a User-Agent, for calls that arrive without an OAuth client name. */
export function actorFromUserAgent(userAgent: string | null): string | null {
  if (!userAgent) return null;
  const ua = userAgent.toLowerCase();
  if (ua.includes("claude-code") || ua.includes("claude code")) return "Claude Code";
  if (ua.includes("claude")) return "Claude";
  if (ua.includes("openai") || ua.includes("chatgpt")) return "ChatGPT";
  if (ua.includes("cursor")) return "Cursor";
  if (ua.includes("codex")) return "Codex";
  return null;
}
