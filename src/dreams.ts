// Dreams: the student's agent works on its own while the student is away.
//
// unicorn has no model (ADR-0034), so it never does the work itself. What it can do cheaply, on
// every hourly cycle and without a single token, is notice that there is work: memory that needs
// tidying, changes the student hasn't seen, a week ending, an exam coming. When there is, and the
// student's dream level allows it, unicorn wakes their agent through the hooks they set up on
// Connect (ADR-0063) with a short list of jobs. The agent runs the `dream` playbook, which runs each
// job's own playbook and files one brief at the end.
//
// The level is a token budget. Each job has a rough cost, each level a weekly allowance, and a
// night's list is cut to what is left of the week. Quiet nights cost nothing: no work, no wake.

import { AgentHooks } from "./agent-hooks";
import { routineBriefId } from "./briefs";
import { bumpDataEpoch } from "./db-cache";
import { localDateParts } from "./digest";
import { ASSESSMENT_KINDS } from "./kernel/courses";
import type { MemoryHealth } from "./memory";
import { maintenanceReasons } from "./memory-maintenance";

export const DREAM_LEVELS = ["off", "light", "standard", "deep"] as const;
export type DreamLevel = (typeof DREAM_LEVELS)[number];

export const DREAM_JOBS = ["consolidate", "catch-up", "forum-brief", "decompose-assignment", "exam-prep", "weekly-plan", "zoom-out", "learn-habits"] as const;
export type DreamJobName = (typeof DREAM_JOBS)[number];

export interface DreamJob {
  name: DreamJobName;
  /** The playbook's argument, when it takes one (exam-prep's unit code). */
  course?: string;
  /** Why tonight, in one line for the agent and the panel. */
  why: string;
  /** Rough tokens one run of this job takes. */
  tokens: number;
}

/**
 * Rough tokens per run: the playbook's prefetched data, the tool calls its procedure makes, and the
 * writing. Measured by eye on a mid-size term (5 units, ~80 memory entries); a big term costs more.
 * The panel calls them estimates, and so should anything that shows them.
 */
export const JOB_TOKENS: Record<DreamJobName, number> = {
  consolidate: 40_000,
  "catch-up": 30_000,
  "forum-brief": 25_000,
  "decompose-assignment": 50_000,
  "exam-prep": 60_000,
  "weekly-plan": 40_000,
  "zoom-out": 60_000,
  "learn-habits": 30_000,
};
/** What starting a run costs before any job: the session's instructions and the memory snapshot. */
export const RUN_TOKENS = 15_000;

export interface LevelInfo {
  label: string;
  about: string;
  /** Estimated tokens a week, at most. */
  weeklyTokens: number;
  /** Days between runs, at least. */
  minDaysApart: number;
  jobs: readonly DreamJobName[];
}

export const LEVELS: Record<DreamLevel, LevelInfo> = {
  off: { label: "Off", about: "Your agent only works when you ask it to.", weeklyTokens: 0, minDaysApart: 0, jobs: [] },
  light: {
    label: "Light",
    about: "At most once a week, and only when memory needs tidying.",
    weeklyTokens: 60_000,
    minDaysApart: 6,
    jobs: ["consolidate"],
  },
  standard: {
    label: "Standard",
    about: "At most once a night: tidies memory, catches up on what changed, and before each Monday plans the week and zooms out.",
    weeklyTokens: 400_000,
    minDaysApart: 1,
    jobs: ["consolidate", "catch-up", "weekly-plan", "zoom-out"],
  },
  deep: {
    label: "Deep",
    about: "Standard, plus forum briefs, day-by-day plans for assignments due soon, revision plans before exams, and learning your habits.",
    weeklyTokens: 1_200_000,
    minDaysApart: 1,
    jobs: ["consolidate", "catch-up", "forum-brief", "decompose-assignment", "exam-prep", "weekly-plan", "zoom-out", "learn-habits"],
  },
};

export interface DreamConfig {
  level: DreamLevel;
  /** Local hour the night's run may start, 0–23. It starts within three hours of it. */
  hour: number;
  /** The panel's origin when the level was last saved there, so a wake can name the MCP URL. */
  origin?: string | null;
}

export interface DreamRecord {
  id: string;
  at: string;
  /** "scheduled" from the cycle, "manual" from Dream now. */
  via: "scheduled" | "manual";
  jobs: DreamJob[];
  tokens: number;
  ok: boolean;
  text: string;
  link: string | null;
}

export interface DreamState {
  /** Local date of the last run that woke the agent. */
  lastDate: string | null;
  lastAt: string | null;
  /** ISO week the spend below belongs to. */
  week: string | null;
  /** Estimated tokens of this week's runs. */
  spent: number;
  /** The run the agent should do now; `dream` playbook reads it. */
  pending: DreamRecord | null;
  /** The last few runs, newest first. */
  history: DreamRecord[];
}

export const DEFAULT_CONFIG: DreamConfig = { level: "off", hour: 3 };
const EMPTY_STATE: DreamState = { lastDate: null, lastAt: null, week: null, spent: 0, pending: null, history: [] };
const HISTORY_LIMIT = 10;
const WINDOW_HOURS = 3;
// A pending run the agent never picked up stops being "tonight's" after this long.
const PENDING_HOURS = 18;

export function isDreamLevel(value: unknown): value is DreamLevel {
  return typeof value === "string" && (DREAM_LEVELS as readonly string[]).includes(value);
}

// --- what is worth doing -------------------------------------------------------------------------

export interface DreamSignals {
  /** Why memory needs tidying (memory-maintenance's reasons); empty when it doesn't. */
  maintenance: string[];
  /** Changes recorded since the last run (or the last day). */
  changes: number;
  /** Staff notices since the last run. */
  notices: number;
  /** Assessments due within 10 days that have no plan. */
  unplanned: number;
  /** Units with an exam due within 14 days and no exam-prep brief this week. */
  exams: string[];
}

export interface DreamPlanInput {
  now: Date;
  timeZone: string;
  config: DreamConfig;
  state: DreamState;
  signals: DreamSignals;
  /** Dream now: no time window, no days-apart rule. The budget still holds. */
  manual?: boolean;
}

export interface DreamPlan {
  jobs: DreamJob[];
  tokens: number;
  /** What the week has left after this run. */
  remaining: number;
  /** Jobs that were worth doing but didn't fit the week's budget. */
  dropped: DreamJobName[];
}

/** Local weekday, 0 = Sunday. */
export function localWeekday(now: Date, timeZone: string): number {
  const [y, m, d] = localDateParts(now, timeZone).date.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay();
}

export function localIsoWeek(now: Date, timeZone: string): string {
  const [y, m, d] = localDateParts(now, timeZone).date.split("-").map(Number);
  const day = new Date(Date.UTC(y!, m! - 1, d!));
  const weekday = day.getUTCDay() || 7;
  day.setUTCDate(day.getUTCDate() + 4 - weekday);
  const yearStart = new Date(Date.UTC(day.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((day.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${day.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

/**
 * Tonight's jobs, or null when the agent should sleep through. Pure: every input is passed in, so the
 * cycle, the panel's preview and the tests agree on what a night would do.
 */
export function planDream(input: DreamPlanInput): DreamPlan | null {
  const { now, timeZone, config, state, signals } = input;
  const level = LEVELS[config.level];
  if (config.level === "off") return null;
  const { date, hour } = localDateParts(now, timeZone);
  if (!input.manual) {
    // Inside the window after the chosen hour; the cycle runs hourly, so a missed hour still lands.
    const sinceHour = (hour - config.hour + 24) % 24;
    if (sinceHour >= WINDOW_HOURS) return null;
    if (state.lastDate && daysBetween(state.lastDate, date) < level.minDaysApart) return null;
  }

  const allowed = new Set(level.jobs);
  // The night before Monday: a 3 am run on Monday, or a 10 pm run on Sunday. Twelve hours on from
  // the run lands on Monday either way, so the weekly plan is ready for the week it covers.
  const weekStarts = localWeekday(new Date(now.getTime() + 12 * 3_600_000), timeZone) === 1;
  const wanted: DreamJob[] = [];
  const add = (name: DreamJobName, why: string, course?: string) => {
    if (allowed.has(name)) wanted.push({ name, why, tokens: JOB_TOKENS[name], ...(course ? { course } : {}) });
  };
  // Order is priority: when the week's budget runs short, the tail is dropped.
  if (signals.maintenance.length) add("consolidate", signals.maintenance.join("; "));
  for (const code of signals.exams) add("exam-prep", `${code} has an exam within two weeks`, code);
  if (signals.unplanned > 0) add("decompose-assignment", `${signals.unplanned} assessment${signals.unplanned === 1 ? "" : "s"} due within 10 days without a plan`);
  if (signals.changes > 0) add("catch-up", `${signals.changes} change${signals.changes === 1 ? "" : "s"} since the last run`);
  if (signals.notices > 0) add("forum-brief", `${signals.notices} staff notice${signals.notices === 1 ? "" : "s"} since the last run`);
  if (weekStarts || input.manual) {
    add("weekly-plan", "a new week starts");
    add("zoom-out", "a week ended: step back to the whole term");
  }
  if (weekStarts) add("learn-habits", "weekly look at how the student works");
  if (!wanted.length) return null;

  const week = localIsoWeek(now, timeZone);
  const spent = state.week === week ? state.spent : 0;
  let left = level.weeklyTokens - spent - RUN_TOKENS;
  const jobs: DreamJob[] = [];
  const dropped: DreamJobName[] = [];
  for (const job of wanted) {
    if (job.tokens <= left) {
      jobs.push(job);
      left -= job.tokens;
    } else {
      dropped.push(job.name);
    }
  }
  if (!jobs.length) return null;
  const tokens = RUN_TOKENS + jobs.reduce((sum, job) => sum + job.tokens, 0);
  return { jobs, tokens, remaining: Math.max(0, level.weeklyTokens - spent - tokens), dropped };
}

// --- reading the signals -------------------------------------------------------------------------

// The submitted states the door's decompose-assignment prefetch skips; a near enough copy for a
// signal (the playbook checks each candidate again).
const DONE_STATES = ["submitted", "late", "graded", "marked", "complete", "completed", "done", "pending_review", "ready_for_feedback", "signed_off", "passed", "excused", "exempt", "turned_in", "handed_in"]
  .map((state) => `'${state}'`)
  .join(", ");
const EXAM_TITLE = /\b(exam|final|mid-?semester test|midterm|test)\b|考试|期末/i;

export async function gatherSignals(
  db: D1Database,
  input: { now: Date; since: string | null; health: MemoryHealth | null },
): Promise<DreamSignals> {
  const since = input.since ?? new Date(input.now.getTime() - 86_400_000).toISOString();
  const nowIso = input.now.toISOString();
  const kinds = [...ASSESSMENT_KINDS].map((kind) => `'${kind}'`).join(", ");
  const soon = (days: number) => new Date(input.now.getTime() + days * 86_400_000).toISOString();
  const weekAgo = new Date(input.now.getTime() - 7 * 86_400_000).toISOString();
  const [changes, notices, unplanned, exams, prepped] = await Promise.all([
    db.prepare("SELECT COUNT(*) AS n FROM changes WHERE created_at > ?").bind(since).first<{ n: number }>(),
    db.prepare("SELECT COUNT(*) AS n FROM changes WHERE created_at > ? AND type = 'notice.posted'").bind(since).first<{ n: number }>(),
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM items i
         WHERE i.archived_at IS NULL AND i.kind IN (${kinds}) AND i.due_at > ? AND i.due_at <= ?
           AND LOWER(REPLACE(COALESCE(i.state, ''), ' ', '_')) NOT IN (${DONE_STATES})
           AND NOT EXISTS (SELECT 1 FROM plans p WHERE p.kind = 'assignment' AND p.subject = i.source || ':' || i.item_id)`,
      )
      .bind(nowIso, soon(10))
      .first<{ n: number }>(),
    db
      .prepare(`SELECT DISTINCT course, title FROM items WHERE archived_at IS NULL AND kind IN (${kinds}) AND course IS NOT NULL AND due_at > ? AND due_at <= ?`)
      .bind(nowIso, soon(14))
      .all<{ course: string; title: string }>(),
    db.prepare("SELECT DISTINCT subject FROM briefs WHERE kind = 'exam-prep' AND created_at > ?").bind(weekAgo).all<{ subject: string }>(),
  ]).catch(() => [null, null, null, { results: [] }, { results: [] }] as const);
  const done = new Set((prepped?.results ?? []).map((row) => row.subject.toUpperCase()));
  const examUnits = [...new Set((exams?.results ?? []).filter((row) => EXAM_TITLE.test(row.title)).map((row) => row.course))].filter((code) => !done.has(code.toUpperCase())).sort();
  return {
    maintenance: input.health ? maintenanceReasons(input.health) : [],
    changes: changes?.n ?? 0,
    notices: notices?.n ?? 0,
    unplanned: unplanned?.n ?? 0,
    exams: examUnits.slice(0, 3),
  };
}

// --- storage -------------------------------------------------------------------------------------

function parseConfig(value: unknown): DreamConfig {
  const raw = (value && typeof value === "object" ? value : {}) as Partial<DreamConfig>;
  const hour = typeof raw.hour === "number" && Number.isInteger(raw.hour) && raw.hour >= 0 && raw.hour <= 23 ? raw.hour : DEFAULT_CONFIG.hour;
  const origin = typeof raw.origin === "string" && /^https:\/\/[^/\s]+$/.test(raw.origin) ? raw.origin : null;
  return { level: isDreamLevel(raw.level) ? raw.level : DEFAULT_CONFIG.level, hour, ...(origin ? { origin } : {}) };
}

function parseState(value: unknown): DreamState {
  const raw = (value && typeof value === "object" ? value : {}) as Partial<DreamState>;
  return {
    ...EMPTY_STATE,
    ...raw,
    spent: typeof raw.spent === "number" ? raw.spent : 0,
    history: Array.isArray(raw.history) ? raw.history.slice(0, HISTORY_LIMIT) : [],
  };
}

async function readKey(db: D1Database, key: string): Promise<unknown> {
  const row = await db.prepare("SELECT value_json FROM settings WHERE key = ?").bind(key).first<{ value_json: string }>();
  if (!row) return null;
  try {
    return JSON.parse(row.value_json);
  } catch {
    return null;
  }
}

async function writeKey(db: D1Database, key: string, value: unknown, at: string): Promise<void> {
  await db
    .prepare(
      `INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    )
    .bind(key, JSON.stringify(value), at)
    .run();
  bumpDataEpoch(db);
}

export class DreamStore {
  constructor(
    private readonly db: D1Database,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async config(): Promise<DreamConfig> {
    return parseConfig(await readKey(this.db, "dreams"));
  }

  async saveConfig(config: DreamConfig): Promise<void> {
    await writeKey(this.db, "dreams", parseConfig(config), this.now().toISOString());
  }

  async state(): Promise<DreamState> {
    return parseState(await readKey(this.db, "dream_state"));
  }

  async saveState(state: DreamState): Promise<void> {
    await writeKey(this.db, "dream_state", state, this.now().toISOString());
  }

  /** The run the agent should do now, if one was started recently and not finished. */
  async pending(): Promise<DreamRecord | null> {
    const state = await this.state();
    const run = state.pending;
    if (!run) return null;
    if (this.now().getTime() - Date.parse(run.at) > PENDING_HOURS * 3_600_000) return null;
    return (await this.finished(run.id)) ? null : run;
  }

  /** The agent files `write_brief({kind:"dream", idempotencyKey:<run id>})` when it is done. */
  async finished(id: string): Promise<boolean> {
    const row = await this.db.prepare("SELECT 1 AS ok FROM briefs WHERE id = ?").bind(routineBriefId("dream", id)).first<{ ok: number }>();
    return row !== null;
  }

  /** Records a run: this week's spend, the last run date, and the history the panel shows. */
  async record(run: DreamRecord, timeZone: string): Promise<DreamState> {
    const state = await this.state();
    const at = new Date(run.at);
    const week = localIsoWeek(at, timeZone);
    const next: DreamState = {
      ...state,
      // A run that didn't wake anything spent nothing, and shouldn't hold off the next night.
      ...(run.ok ? { lastDate: localDateParts(at, timeZone).date, lastAt: run.at } : {}),
      week,
      spent: (state.week === week ? state.spent : 0) + (run.ok ? run.tokens : 0),
      pending: run.ok ? run : state.pending,
      history: [run, ...state.history].slice(0, HISTORY_LIMIT),
    };
    await this.saveState(next);
    return next;
  }
}

export function newDreamId(now: Date): string {
  const random = [...crypto.getRandomValues(new Uint8Array(3))].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `dream_${now.toISOString().slice(0, 10).replace(/-/g, "")}_${random}`;
}

/** Spend this week, for the panel and get_settings. */
export function weekSpend(state: DreamState, now: Date, timeZone: string): number {
  return state.week === localIsoWeek(now, timeZone) ? state.spent : 0;
}

// --- waking the agent ----------------------------------------------------------------------------

export interface DreamOutcome {
  status: "off" | "asleep" | "no-hook" | "woke" | "failed";
  plan?: DreamPlan;
  run?: DreamRecord;
}

/**
 * The cycle's step (and Dream now's): decide, and when there is work, wake the agent through the
 * first enabled hook. Never throws for a hook that fails; the run is recorded either way.
 */
export async function dream(options: {
  db: D1Database;
  adminToken: string;
  now: Date;
  timeZone: string;
  health: MemoryHealth | null;
  manual?: boolean;
  mcpUrl?: string | null;
  panelUrl?: string | null;
  fetcher?: typeof fetch;
}): Promise<DreamOutcome> {
  const store = new DreamStore(options.db, () => options.now);
  const config = await store.config();
  if (config.level === "off") return { status: "off" };
  const state = await store.state();
  const signals = await gatherSignals(options.db, { now: options.now, since: state.lastAt, health: options.health });
  const plan = planDream({ now: options.now, timeZone: options.timeZone, config, state, signals, manual: options.manual });
  if (!plan) return { status: "asleep" };
  const hooks = new AgentHooks(options.db, options.adminToken, () => options.now);
  if (!(await hooks.enabledNames()).length) return { status: "no-hook", plan };
  const id = newDreamId(options.now);
  const [outcome] = await hooks.fire(
    {
      type: "dream",
      dream: { id, level: config.level, jobs: plan.jobs.map(({ name, course, why }) => ({ name, why, ...(course ? { course } : {}) })) },
      mcpUrl: options.mcpUrl ?? (config.origin ? `${config.origin}/mcp` : null),
      panelUrl: options.panelUrl ?? config.origin ?? null,
    },
    { first: true, fetcher: options.fetcher },
  );
  const run: DreamRecord = {
    id,
    at: options.now.toISOString(),
    via: options.manual ? "manual" : "scheduled",
    jobs: plan.jobs,
    tokens: plan.tokens,
    ok: outcome?.ok ?? false,
    text: outcome ? (outcome.ok ? `Woke ${outcome.name}.` : `${outcome.name}: ${outcome.text}`) : "No hook could be called.",
    link: outcome?.link ?? null,
  };
  await store.record(run, options.timeZone);
  return { status: run.ok ? "woke" : "failed", plan, run };
}

// --- the panel -----------------------------------------------------------------------------------

export interface DreamsView {
  level: DreamLevel;
  hour: number;
  levels: Array<{ id: DreamLevel; label: string; about: string; weeklyTokens: number }>;
  weekTokens: number;
  history: Array<DreamRecord & { finished: boolean }>;
}

export async function dreamsView(db: D1Database, now: Date, timeZone: string): Promise<DreamsView> {
  const store = new DreamStore(db, () => now);
  const [config, state] = await Promise.all([store.config(), store.state()]);
  const history = await Promise.all(state.history.slice(0, 5).map(async (run) => ({ ...run, finished: run.ok ? await store.finished(run.id) : false })));
  return {
    level: config.level,
    hour: config.hour,
    levels: DREAM_LEVELS.map((id) => ({ id, label: LEVELS[id].label, about: LEVELS[id].about, weeklyTokens: LEVELS[id].weeklyTokens })),
    weekTokens: weekSpend(state, now, timeZone),
    history,
  };
}

/** POST /panel/dreams. `action`: save (level, hour) or run (Dream now). Answers with the view. */
export async function handleDreamsPost(
  form: FormData,
  context: { db: D1Database; adminToken: string; now: Date; timeZone: string; origin: string | null; health: () => Promise<MemoryHealth | null>; fetcher?: typeof fetch },
): Promise<Response> {
  const json = (body: Record<string, unknown>, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
  const store = new DreamStore(context.db, () => context.now);
  const action = String(form.get("action") ?? "");
  if (action === "save") {
    const level = String(form.get("level") ?? "");
    const hour = Number(form.get("hour") ?? DEFAULT_CONFIG.hour);
    if (!isDreamLevel(level)) return json({ ok: false, error: "Pick a level." }, 400);
    if (!Number.isInteger(hour) || hour < 0 || hour > 23) return json({ ok: false, error: "Pick an hour." }, 400);
    const origin = context.origin && context.origin.startsWith("https://") ? context.origin : null;
    await store.saveConfig({ level, hour, ...(origin ? { origin } : {}) });
    return json({ ok: true, dreams: await dreamsView(context.db, context.now, context.timeZone) });
  }
  if (action === "run") {
    const config = await store.config();
    if (config.level === "off") return json({ ok: false, error: "Pick a level first." }, 400);
    const outcome = await dream({
      db: context.db,
      adminToken: context.adminToken,
      now: context.now,
      timeZone: context.timeZone,
      health: await context.health().catch(() => null),
      manual: true,
      mcpUrl: context.origin ? `${context.origin}/mcp` : null,
      panelUrl: context.origin,
      fetcher: context.fetcher,
    });
    const view = await dreamsView(context.db, context.now, context.timeZone);
    if (outcome.status === "asleep") return json({ ok: true, dreams: view, text: "Nothing to do right now, or this week's allowance is used up." });
    if (outcome.status === "no-hook") return json({ ok: false, dreams: view, error: "Add a hook in step 4 first, so Unicorn can wake your agent." });
    return json({ ok: outcome.status === "woke", dreams: view, ...(outcome.status === "woke" ? { text: outcome.run!.text } : { error: outcome.run?.text ?? "Couldn't wake your agent." }) });
  }
  return json({ ok: false, error: "Unknown action." }, 400);
}
