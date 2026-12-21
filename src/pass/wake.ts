// Wakes the student's agent when an assessment appears or changes (assignment.new /
// assignment.changed). Runs after the sync cycle, reads the changes ledger past its own cursor,
// and fires the agent hooks the student set up on the panel (a Claude Code routine or a webhook).
//
// Each change wakes at most once: the cursor moves past it before the hooks are called, so a hook
// that fails is not retried by the next cycle. The first run, a run with no hook on, and a source's
// first import only move the cursor: a whole semester showing up at once is not news.

import { AgentHooks, type AssignmentChange, type HookOutcome, type WakeEvent } from "../agent-hooks";
import { ASSESSMENT_KINDS } from "../kernel/courses";
import { AgentLog } from "./agent-log";

const CURSOR_KEY = "pass_wake_cursor";
const BATCH_LIMIT = 200;
const LIST_LIMIT = 20;

export interface AssignmentWakeInput {
  db: D1Database;
  adminToken: string;
  now: Date;
  /** Plugins whose every pulled item was new this cycle: a first import, not news. */
  importedSources?: Set<string>;
  fetcher?: typeof fetch;
}

export type AssignmentWakeOutcome =
  | { status: "off" | "first" | "nothing"; cursor: number }
  | { status: "woke"; cursor: number; event: WakeEvent["type"]; items: number; outcomes: HookOutcome[] };

interface Row {
  seq: number;
  type: string;
  source: string;
  kind: string;
  title: string;
  url: string | null;
  after_json: string | null;
  item_kind: string | null;
  item_title: string | null;
  course: string | null;
}

export async function wakeForAssignments(input: AssignmentWakeInput): Promise<AssignmentWakeOutcome> {
  const { db, now } = input;
  const hooks = new AgentHooks(db, input.adminToken, () => now);
  const [cursor, head, enabled] = await Promise.all([
    readCursor(db),
    db.prepare("SELECT COALESCE(MAX(seq), 0) AS seq FROM changes").first<{ seq: number }>().then((row) => row?.seq ?? 0),
    hooks.anyEnabled(),
  ]);
  if (!enabled || cursor === null) {
    if (cursor !== head) await writeCursor(db, head, now);
    return { status: enabled ? "first" : "off", cursor: head };
  }

  const kinds = [...ASSESSMENT_KINDS];
  const marks = kinds.map(() => "?").join(", ");
  const rows = await db
    .prepare(
      `SELECT c.seq, c.type, c.source, c.kind, c.title, c.url, c.after_json, i.kind AS item_kind, i.title AS item_title, i.course
       FROM changes c LEFT JOIN items i ON i.source = c.source AND i.item_id = c.item_id
       WHERE c.seq > ? AND c.seq <= ?
         AND (
           (c.kind IN (${marks}) AND c.type IN ('item.added', 'deadline.changed', 'content.changed'))
           OR (c.kind = 'file' AND c.type IN ('item.added', 'content.changed') AND i.kind IN (${marks}))
         )
       ORDER BY c.seq
       LIMIT ${BATCH_LIMIT}`,
    )
    .bind(cursor, head, ...kinds, ...kinds)
    .all<Row>();
  // The cursor moves first: a wake is at most once per change.
  await writeCursor(db, head, now);

  const imported = input.importedSources ?? new Set<string>();
  const items: AssignmentChange[] = [];
  const seen = new Set<string>();
  for (const row of rows.results) {
    if (row.type === "item.added" && row.kind !== "file" && imported.has(row.source)) continue;
    const item = describe(row);
    const key = `${item.change}\n${item.title}`;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push(item);
  }
  if (!items.length) return { status: "nothing", cursor: head };

  const origin = await hooks.origin().catch(() => null);
  const type: WakeEvent["type"] = items.some((item) => item.change === "new") ? "assignment.new" : "assignment.changed";
  const event: WakeEvent = {
    type,
    assignments: { since: cursor, items: items.slice(0, LIST_LIMIT) },
    mcpUrl: origin ? `${origin}/mcp` : null,
    panelUrl: origin,
  };
  const outcomes = await hooks.fire(event, { first: true, fetcher: input.fetcher });
  // The panel's wake log: what unicorn saw, whom it woke, and what came back.
  await new AgentLog(db, () => now)
    .record({
      kind: "wake",
      tool: type,
      action: null,
      path: null,
      source: null,
      unit: null,
      args: { since: cursor, items: items.slice(0, LIST_LIMIT) },
      status: outcomes.some((outcome) => outcome.ok) ? "ok" : "error",
      resultText: outcomes.map((outcome) => `${outcome.name}: ${outcome.text}${outcome.link ? ` ${outcome.link}` : ""}`).join("\n") || "No hook answered.",
      actor: outcomes[0]?.name ?? null,
      via: outcomes[0]?.kind ?? null,
    })
    .catch(() => undefined);
  return { status: "woke", cursor: head, event: type, items: items.length, outcomes };
}

function describe(row: Row): AssignmentChange {
  const after = parseJson(row.after_json);
  if (row.kind === "file") {
    return { change: "file", title: row.item_title ?? row.title, course: row.course, url: row.url, detail: row.type === "item.added" ? `new file ${row.title}` : `${row.title} changed` };
  }
  if (row.type === "deadline.changed") {
    const due = typeof after === "string" ? after : null;
    return { change: "due date", title: row.title, course: row.course, url: row.url, ...(due ? { detail: `now ${due}` } : {}) };
  }
  if (row.type === "content.changed") return { change: "spec", title: row.title, course: row.course, url: row.url };
  return { change: "new", title: row.title, course: row.course, url: row.url };
}

function parseJson(value: string | null): unknown {
  if (value === null) return null;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

async function readCursor(db: D1Database): Promise<number | null> {
  const row = await db.prepare(`SELECT value_json FROM settings WHERE key = '${CURSOR_KEY}'`).first<{ value_json: string }>();
  if (!row) return null;
  const value = JSON.parse(row.value_json);
  return typeof value === "number" ? value : null;
}

async function writeCursor(db: D1Database, seq: number, now: Date): Promise<void> {
  await db
    .prepare(
      `INSERT INTO settings (key, value_json, updated_at) VALUES ('${CURSOR_KEY}', ?, ?)
       ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    )
    .bind(JSON.stringify(seq), now.toISOString())
    .run();
}
