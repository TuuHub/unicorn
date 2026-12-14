// ADR-0060: every setting a student can change, as one registry that the door's `get_settings` and
// `update_settings` read and write, so the student's own agent can configure unicorn without the
// panel.
//
// A section owns one group of settings: how to read it (secrets never appear, only whether they are
// set), which fields an agent may change and how each is checked, and how to save it. A change is
// two calls, like the CLI's plan → confirm: the first returns the plan and a token and saves
// nothing; the second, with that token, saves. The token is a hash of the plan itself, so it needs
// no storage and goes stale by itself when the settings move in between.
//
// Credentials stay out (ADR-0022): source sign-ins, notification channel secrets, the sign-in page's
// options and connected apps are read as status at most and changed only on the panel.

import { z } from "zod";

import { DREAM_LEVELS, DreamStore, LEVELS, weekSpend, type DreamLevel } from "./dreams";
import { GRADE_SCALES, type GradeScaleId } from "./grade-scale";
import type { NotificationPrefs, RemindHour } from "./notify/store";
import { REMIND_HOURS } from "./notify/store";
import { DEFAULT_BOARD, loadBoard, saveBoard, WIDGETS, type BoardSlot, type WidgetId, type WidgetSize } from "./panel-board";
import { panelSections } from "./agent-settings-panel";
import { D1ManifestStore } from "./plugins/declarative/store";
import { ASK_CLIENTS, type AskClient, type AppSettings, type SettingsRepository } from "./settings";
import { SOURCE_IDS, type SourceId } from "./sources";

type Values = Record<string, unknown>;

export interface SettingField {
  /** Path inside the section, e.g. "timezone" or "moodle.enabled". */
  key: string;
  /** What the value looks like, for an agent: "boolean", "integer 7–3650", an enum. */
  type: string;
  about: string;
  /** Shown but not changed through an agent. */
  readOnly?: boolean;
}

export interface SettingsSection {
  id: string;
  title: string;
  fields: SettingField[];
  read(): Promise<Values>;
  /** The shape of a change to this section: only editable fields, all optional, nothing else. */
  patch: z.ZodType<Values>;
  /** The values after a checked patch, and anything the student should hear before agreeing. */
  merge(current: Values, patch: Values): { next: Values; warnings: string[] } | Promise<{ next: Values; warnings: string[] }>;
  write(next: Values, current: Values): Promise<void>;
}

export interface SettingChange {
  setting: string;
  from: unknown;
  to: unknown;
}

export interface SettingsPlan {
  changes: SettingChange[];
  warnings: string[];
  /** Pass back as `confirm` to apply exactly this plan. Empty when there is nothing to change. */
  token: string;
  /** The `changes` argument that puts everything back. */
  undo: Record<string, Values>;
}

export class SettingsError extends Error {
  constructor(
    readonly code: "unknown_section" | "invalid_change" | "nothing_to_change",
    readonly problems: string[],
  ) {
    super(problems.join("\n"));
  }
}

// --- the registry ------------------------------------------------------------------------------

export class SettingsRegistry {
  private readonly byId: Map<string, SettingsSection>;

  constructor(readonly sections: SettingsSection[]) {
    this.byId = new Map(sections.map((section) => [section.id, section]));
  }

  ids(): string[] {
    return this.sections.map((section) => section.id);
  }

  async read(ids?: string[]): Promise<Record<string, Values>> {
    const chosen = ids?.length ? ids.map((id) => this.section(id)) : this.sections;
    const values = await Promise.all(chosen.map((section) => section.read()));
    return Object.fromEntries(chosen.map((section, index) => [section.id, values[index]!]));
  }

  async plan(changes: Record<string, Values>): Promise<SettingsPlan & { staged: Array<{ section: SettingsSection; current: Values; next: Values }> }> {
    const entries = Object.entries(changes);
    if (entries.length === 0) throw new SettingsError("nothing_to_change", ["Pass at least one section with the fields to change."]);
    const problems: string[] = [];
    const staged: Array<{ section: SettingsSection; current: Values; next: Values }> = [];
    const warnings: string[] = [];
    const undo: Record<string, Values> = {};
    const all: SettingChange[] = [];
    for (const [id, patch] of entries) {
      const section = this.byId.get(id);
      if (!section) {
        problems.push(`Unknown section "${id}". Sections: ${this.ids().join(", ")}.`);
        continue;
      }
      const readOnly = readOnlyKeys(section, patch);
      if (readOnly.length) {
        problems.push(
          ...readOnly.map(
            (key) =>
              `${id}.${key} is read-only here.${section.id === "sources" ? " Sign-ins are made on the panel, never through an agent." : section.id === "judge" ? " The student sets or removes the key on the panel's Settings page; it never passes through an agent." : ""}`,
          ),
        );
        continue;
      }
      const parsed = section.patch.safeParse(patch);
      if (!parsed.success) {
        problems.push(...parsed.error.issues.map((issue) => `${[id, ...issue.path.map(String)].join(".")}: ${issue.message}`));
        continue;
      }
      const current = await section.read();
      let merged: { next: Values; warnings: string[] };
      try {
        merged = await section.merge(current, parsed.data);
      } catch (error) {
        problems.push(...(error instanceof SettingsError ? error.problems.map((problem) => `${id}.${problem}`) : [String(error)]));
        continue;
      }
      const diff = diffValues(current, merged.next).map((change) => ({ ...change, setting: `${id}.${change.setting}` }));
      if (diff.length === 0) continue;
      all.push(...diff);
      warnings.push(...merged.warnings);
      undo[id] = pickLike(current, parsed.data);
      staged.push({ section, current, next: merged.next });
    }
    if (problems.length) throw new SettingsError(problems.some((p) => p.startsWith("Unknown section")) ? "unknown_section" : "invalid_change", problems);
    return { changes: all, warnings, undo, token: all.length ? await planToken(all) : "", staged };
  }

  /** Saves a plan when `confirm` is its token. Returns the plan either way; `applied` says which. */
  async apply(changes: Record<string, Values>, confirm?: string): Promise<SettingsPlan & { applied: boolean; stale: boolean }> {
    const { staged, ...plan } = await this.plan(changes);
    if (!confirm || plan.changes.length === 0) return { ...plan, applied: false, stale: false };
    if (confirm !== plan.token) return { ...plan, applied: false, stale: true };
    for (const entry of staged) {
      await entry.section.write(entry.next, entry.current);
    }
    return { ...plan, applied: true, stale: false };
  }

  private section(id: string): SettingsSection {
    const section = this.byId.get(id);
    if (!section) throw new SettingsError("unknown_section", [`Unknown section "${id}". Sections: ${this.ids().join(", ")}.`]);
    return section;
  }
}

function readOnlyKeys(section: SettingsSection, patch: unknown): string[] {
  if (!patch || typeof patch !== "object") return [];
  const keys = flatten(patch as Values).map(([key]) => key);
  return section.fields
    .filter((field) => field.readOnly)
    .map((field) => field.key)
    .filter((key) => keys.some((given) => given === key || given.startsWith(`${key}.`) || matchesWildcard(key, given)));
}

// "*.connected" in a field list stands for every source.
function matchesWildcard(pattern: string, key: string): boolean {
  if (!pattern.includes("*")) return false;
  const re = new RegExp(`^${pattern.split(".").map((part) => (part === "*" ? "[^.]+" : part.replace(/[^\w]/g, "\\$&"))).join("\\.")}(\\..*)?$`);
  return re.test(key);
}

/** Leaves of a plain object as dotted paths; arrays and null are leaves. */
function flatten(value: Values, prefix = ""): Array<[string, unknown]> {
  const out: Array<[string, unknown]> = [];
  for (const [key, entry] of Object.entries(value)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (entry && typeof entry === "object" && !Array.isArray(entry)) out.push(...flatten(entry as Values, path));
    else out.push([path, entry]);
  }
  return out;
}

export function diffValues(before: Values, after: Values, prefix = ""): SettingChange[] {
  const changes: SettingChange[] = [];
  for (const key of Object.keys(after)) {
    const setting = prefix ? `${prefix}.${key}` : key;
    const from = before[key];
    const to = after[key];
    if (isPlain(from) && isPlain(to)) changes.push(...diffValues(from, to, setting));
    else if (stableJson(from) !== stableJson(to)) changes.push({ setting, from: from ?? null, to: to ?? null });
  }
  return changes;
}

function isPlain(value: unknown): value is Values {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** The current values of exactly the keys a patch names, so passing it back restores them. */
function pickLike(current: Values, patch: Values): Values {
  const out: Values = {};
  for (const [key, entry] of Object.entries(patch)) {
    const now = current[key];
    out[key] = entry && typeof entry === "object" && !Array.isArray(entry) && now && typeof now === "object" && !Array.isArray(now) ? pickLike(now as Values, entry as Values) : (now ?? null);
  }
  return out;
}

export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson((value as Values)[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

async function planToken(changes: SettingChange[]): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(stableJson(changes)));
  return [...new Uint8Array(digest)]
    .slice(0, 6)
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

// --- the built-in sections ---------------------------------------------------------------------

export interface SourceState {
  id: SourceId;
  label: string;
  /** A credential (or the Gmail token) is saved. */
  connected: boolean;
  lastSyncAt: string | null;
  lastError: string | null;
}

export interface BuiltinSectionDeps {
  db: D1Database;
  settings: SettingsRepository;
  isValidTimeZone(zone: string): boolean;
  /** Every built-in source and whether it is connected. */
  sourceStates(): Promise<SourceState[]>;
  notifications: {
    prefs(): Promise<NotificationPrefs>;
    savePrefs(prefs: NotificationPrefs): Promise<void>;
    /** Which channels have something saved; never the secret itself. */
    summaries(): Promise<Array<{ id: string; configured: boolean }>>;
  };
  now?: () => Date;
  /** The forum judge (ADR-0067): whether a key is in use and the mode. The key itself never comes here. */
  judge?: () => Promise<{ keySet: boolean; mode: string }>;
  /** For checking a timetable link before it is saved. */
  fetch?: typeof fetch;
}

const GRADE_SCALE_IDS = Object.keys(GRADE_SCALES) as [GradeScaleId, ...GradeScaleId[]];
const WIDGET_IDS = Object.keys(WIDGETS) as [WidgetId, ...WidgetId[]];
const WIDGET_SIZES = ["xs", "s", "m", "l"] as const satisfies readonly WidgetSize[];
const DOMAIN = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/;
const EMAIL = /^[^\s@]{1,64}@([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/;

export function builtinSections(deps: BuiltinSectionDeps): SettingsSection[] {
  return [
    generalSection(deps),
    sourcesSection(deps),
    gmailSection(deps),
    notificationsSection(deps),
    overviewSection(deps),
    dreamsSection(deps),
    ...(deps.judge ? [judgeSection(deps.judge)] : []),
    ...panelSections({ db: deps.db, settings: deps.settings, now: deps.now ?? (() => new Date()), fetch: deps.fetch ?? ((input, init) => fetch(input, init)) }),
  ];
}

function generalSection(deps: BuiltinSectionDeps): SettingsSection {
  const view = (s: AppSettings) => ({ timezone: s.timezone, gradeScale: s.gradeScale, askClient: s.askClient ?? null, syncEnabled: s.syncEnabled, retentionDays: s.retentionDays });
  return {
    id: "general",
    title: "Time zone, grades, the chat app prompts open in, sync and retention",
    fields: [
      { key: "timezone", type: "IANA time zone", about: "Decides what 'today' and 'this week' mean, and when the daily digest goes out." },
      { key: "gradeScale", type: GRADE_SCALE_IDS.join(" | "), about: "How a mark reads on Grades: a percentage plus the school's band (HD, H1, A)." },
      { key: "askClient", type: `${ASK_CLIENTS.join(" | ")} | null`, about: "The chat app a prompt in the panel (Catch me up, Plan my week…) opens in with one click. null: the student picks each time." },
      { key: "syncEnabled", type: "boolean", about: "false pauses every scheduled sync; nothing new arrives until it is on again." },
      { key: "retentionDays", type: "integer 7–3650", about: "How long changes and read briefs are kept before they are deleted." },
    ],
    read: async () => view(await deps.settings.get()),
    patch: z.strictObject({
      timezone: z
        .string()
        .trim()
        .refine((zone) => deps.isValidTimeZone(zone), "must be an IANA time zone, e.g. Australia/Melbourne")
        .optional(),
      gradeScale: z.enum(GRADE_SCALE_IDS).optional(),
      askClient: z.enum(ASK_CLIENTS).nullable().optional(),
      syncEnabled: z.boolean().optional(),
      retentionDays: z.number().int().min(7).max(3650).optional(),
    }),
    merge(current, patch) {
      const next = { ...current, ...patch };
      const warnings: string[] = [];
      if (current.syncEnabled === true && next.syncEnabled === false) warnings.push("Sync stops: nothing new arrives from any source until it is turned back on.");
      if (typeof next.retentionDays === "number" && next.retentionDays < (current.retentionDays as number)) {
        warnings.push(`Changes and read briefs older than ${next.retentionDays} days are deleted at the next sync. That cannot be undone.`);
      }
      return { next, warnings };
    },
    async write(next) {
      const settings = await deps.settings.get();
      await deps.settings.save({
        ...settings,
        timezone: next.timezone as string,
        gradeScale: next.gradeScale as GradeScaleId,
        askClient: (next.askClient as AskClient | null) ?? null,
        syncEnabled: next.syncEnabled as boolean,
        retentionDays: next.retentionDays as number,
      });
    },
  };
}

/**
 * Read-only: an agent may learn whether the forum judge is on, never set or see its key (ADR-0022).
 * The key is set and removed on the panel only.
 */
function judgeSection(judge: () => Promise<{ keySet: boolean; mode: string }>): SettingsSection {
  return {
    id: "judge",
    title: "Forum judge: whether new forum posts are read by Gemini (key set on the panel only)",
    fields: [
      { key: "judgeKeySet", type: "boolean", about: "A Gemini key is in use. Set or removed only on the panel's Settings page, never through an agent.", readOnly: true },
      { key: "mode", type: "on | shadow | off", about: "on: judgments are stored and confident assessment links file threads.", readOnly: true },
    ],
    read: async () => {
      const state = await judge();
      return { judgeKeySet: state.keySet, mode: state.mode };
    },
    patch: z.strictObject({}),
    merge: (current) => ({ next: current, warnings: [] }),
    async write() {
      // Nothing an agent can change here.
    },
  };
}

function dreamsSection(deps: BuiltinSectionDeps): SettingsSection {
  const now = deps.now ?? (() => new Date());
  const store = new DreamStore(deps.db, now);
  const tokens = (n: number) => `about ${Math.round(n / 1000)}k tokens`;
  return {
    id: "dreams",
    title: "Dreams: the agent working on its own while the student is away",
    fields: [
      {
        key: "level",
        type: DREAM_LEVELS.join(" | "),
        about: `How much the student's agent may do on its own, by estimated tokens a week. ${DREAM_LEVELS.map((level) => `${level}: ${LEVELS[level].about}${LEVELS[level].weeklyTokens ? ` At most ${tokens(LEVELS[level].weeklyTokens)} a week.` : ""}`).join(" ")} unicorn wakes the agent only when there is work, through the hook on the panel's Connect page.`,
      },
      { key: "hour", type: "integer 0–23", about: "Local hour a night's run may start; it starts within three hours of it." },
      { key: "weekTokens", type: "integer", about: "Estimated tokens this week's runs used.", readOnly: true },
      { key: "weekAllowance", type: "integer", about: "The level's estimated weekly allowance.", readOnly: true },
      { key: "lastRun", type: "object | null", about: "The last run: when, which jobs, whether the agent was woken and whether it finished.", readOnly: true },
    ],
    async read() {
      const [config, state, settings] = await Promise.all([store.config(), store.state(), deps.settings.get()]);
      const last = state.history[0] ?? null;
      return {
        level: config.level,
        hour: config.hour,
        weekTokens: weekSpend(state, now(), settings.timezone),
        weekAllowance: LEVELS[config.level].weeklyTokens,
        lastRun: last ? { at: last.at, jobs: last.jobs.map((job) => job.name), woke: last.ok, finished: last.ok ? await store.finished(last.id) : false, text: last.text } : null,
      };
    },
    patch: z.strictObject({ level: z.enum(DREAM_LEVELS).optional(), hour: z.number().int().min(0).max(23).optional() }),
    merge(current, patch) {
      const next = { ...current, ...patch };
      const warnings: string[] = [];
      const from = LEVELS[current.level as DreamLevel];
      const to = LEVELS[next.level as DreamLevel];
      if (to.weeklyTokens > from.weeklyTokens) {
        warnings.push(`The agent may use up to ${tokens(to.weeklyTokens)} a week of the student's own plan or API account, on nights unicorn finds work. It needs a hook on Connect to be woken.`);
      }
      return { next, warnings };
    },
    async write(next) {
      const config = await store.config();
      await store.saveConfig({ ...config, level: next.level as DreamLevel, hour: next.hour as number });
    },
  };
}

function sourcesSection(deps: BuiltinSectionDeps): SettingsSection {
  const manifests = new D1ManifestStore(deps.db);
  return {
    id: "sources",
    title: "Which sources sync",
    fields: [
      { key: "<source>.enabled", type: "boolean", about: `Sources: ${SOURCE_IDS.join(", ")}. false pauses one: its items and its sign-in stay, the sync skips it.` },
      { key: "*.connected", type: "boolean", about: "Whether a sign-in is saved. Signing in happens on the panel only.", readOnly: true },
      { key: "*.label", type: "string", about: "", readOnly: true },
      { key: "*.lastSyncAt", type: "time", about: "", readOnly: true },
      { key: "*.lastError", type: "string", about: "", readOnly: true },
    ],
    async read() {
      const [settings, states, gmail] = await Promise.all([deps.settings.get(), deps.sourceStates(), manifests.list().catch(() => [])]);
      const gmailEnabled = gmail.find((manifest) => manifest.id === "gmail")?.enabled ?? false;
      return Object.fromEntries(
        states.map((state) => [
          state.id,
          {
            label: state.label,
            enabled: state.id === "gmail" ? gmailEnabled : !settings.disabledSources.includes(state.id),
            connected: state.connected,
            lastSyncAt: state.lastSyncAt,
            lastError: state.lastError,
          },
        ]),
      );
    },
    patch: z.strictObject(Object.fromEntries(SOURCE_IDS.map((id) => [id, z.strictObject({ enabled: z.boolean() }).optional()]))) as z.ZodType<Values>,
    merge(current, patch) {
      const next: Values = structuredClone(current);
      const warnings: string[] = [];
      for (const [id, change] of Object.entries(patch) as Array<[SourceId, { enabled: boolean } | undefined]>) {
        if (!change) continue;
        const state = next[id] as { enabled: boolean; connected: boolean; label: string };
        if (id === "gmail" && change.enabled && !state.connected) {
          throw new SettingsError("invalid_change", ["gmail.enabled: Gmail is not connected. The student connects it on the panel (Settings → Sources)."]);
        }
        if (state.enabled === change.enabled) continue;
        state.enabled = change.enabled;
        if (change.enabled && !state.connected) warnings.push(`${state.label} is not signed in yet: it shows on the panel's Settings, where the student signs in. Credentials never go through an agent.`);
      }
      return { next, warnings };
    },
    async write(next, current) {
      const settings = await deps.settings.get();
      let disabled = [...settings.disabledSources];
      let added = [...settings.addedSources];
      for (const id of SOURCE_IDS) {
        const after = (next[id] as { enabled: boolean; connected: boolean } | undefined) ?? null;
        const before = (current[id] as { enabled: boolean } | undefined) ?? null;
        if (!after || !before || after.enabled === before.enabled) continue;
        if (id === "gmail") {
          await manifests.setEnabled("gmail", after.enabled);
          continue;
        }
        disabled = disabled.filter((entry) => entry !== id);
        if (!after.enabled) disabled.push(id);
        // Turning on a source that has no sign-in puts its card on /settings, as "Add source" does.
        if (after.enabled && !after.connected && !added.includes(id)) added = [...added, id];
      }
      await deps.settings.save({ ...settings, disabledSources: disabled, addedSources: added });
    },
  };
}

function gmailSection(deps: BuiltinSectionDeps): SettingsSection {
  const list = (pattern: RegExp, example: string) =>
    z
      .array(z.string().trim().toLowerCase())
      .max(50)
      .transform((entries) => [...new Set(entries.filter(Boolean))])
      .refine((entries) => entries.every((entry) => pattern.test(entry)), `each entry must look like ${example}`)
      .optional();
  return {
    id: "gmail",
    title: "Which mail Gmail reads",
    fields: [
      { key: "domains", type: "string[]", about: "University domains: mail from these is read, e.g. monash.edu, student.monash.edu." },
      { key: "allowlist", type: "string[]", about: "Single senders read even outside those domains, e.g. convenor@example.edu. Mail naming a unit code is always read." },
    ],
    read: async () => {
      const settings = await deps.settings.get();
      return { domains: settings.gmailDomains, allowlist: settings.gmailAllowlist };
    },
    patch: z.strictObject({ domains: list(DOMAIN, "monash.edu"), allowlist: list(EMAIL, "name@example.edu") }),
    merge: (current, patch) => ({ next: { ...current, ...patch }, warnings: [] }),
    async write(next) {
      const settings = await deps.settings.get();
      await deps.settings.save({ ...settings, gmailDomains: next.domains as string[], gmailAllowlist: next.allowlist as string[] });
    },
  };
}

function notificationsSection(deps: BuiltinSectionDeps): SettingsSection {
  const hour = z.number().int().min(0).max(23);
  return {
    id: "notifications",
    title: "What unicorn notifies about, and when",
    fields: [
      { key: "newDeadline", type: "boolean", about: "An assessment or task with a due date appears." },
      { key: "deadlineChanged", type: "boolean", about: "A due date moves." },
      { key: "grade", type: "boolean", about: "A grade is released or changes." },
      { key: "notice", type: "boolean", about: "Teaching staff post." },
      { key: "syncProblem", type: "boolean", about: "A source stops syncing (sign-in expired)." },
      { key: "agentNote", type: "boolean", about: "An agent replies to the student's message, leaves a note, or adds to one of theirs. Sent right away, outside quiet hours." },
      { key: "staffChange", type: "boolean", about: "The forum judge (Gemini) read a staff post as changing what the student must do. A model's reading, so it can be wrong; off by default. Needs the judge's key, set on the panel." },
      { key: "remindHours", type: `subset of ${REMIND_HOURS.join(", ")}`, about: "Reminders this many hours before an unsubmitted deadline." },
      { key: "quietHours", type: "{start, end} hours 0–23, or null", about: "Messages wait until quiet hours end, in the student's time zone. null turns them off." },
      { key: "channels", type: "per channel: configured", about: "Where messages go. Channels are set up on the panel (Notifications); their secrets never go through an agent.", readOnly: true },
    ],
    async read() {
      const [prefs, channels] = await Promise.all([deps.notifications.prefs(), deps.notifications.summaries().catch(() => [])]);
      return {
        newDeadline: prefs.newDeadline,
        deadlineChanged: prefs.deadlineChanged,
        grade: prefs.grade,
        notice: prefs.notice,
        syncProblem: prefs.syncProblem,
        agentNote: prefs.agentNote,
        staffChange: prefs.staffChange,
        remindHours: prefs.remindHours,
        quietHours: prefs.quietStart === null || prefs.quietEnd === null ? null : { start: prefs.quietStart, end: prefs.quietEnd },
        channels: Object.fromEntries(channels.map((channel) => [channel.id, channel.configured])),
      };
    },
    patch: z.strictObject({
      newDeadline: z.boolean().optional(),
      deadlineChanged: z.boolean().optional(),
      grade: z.boolean().optional(),
      notice: z.boolean().optional(),
      syncProblem: z.boolean().optional(),
      agentNote: z.boolean().optional(),
      staffChange: z.boolean().optional(),
      remindHours: z
        .array(z.number().int())
        .refine((hours) => hours.every((h) => (REMIND_HOURS as readonly number[]).includes(h)), `each must be one of ${REMIND_HOURS.join(", ")}`)
        .transform((hours) => REMIND_HOURS.filter((h) => hours.includes(h)))
        .optional(),
      quietHours: z
        .strictObject({ start: hour, end: hour })
        .refine((q) => q.start !== q.end, "start and end must differ")
        .nullable()
        .optional(),
    }),
    merge(current, patch) {
      const next = { ...current, ...patch };
      const warnings: string[] = [];
      const channels = Object.values((current.channels ?? {}) as Record<string, boolean>);
      if (!channels.some(Boolean)) warnings.push("No notification channel is set up yet, so nothing is sent until the student adds one on the panel (Notifications).");
      return { next, warnings };
    },
    async write(next) {
      const prefs = await deps.notifications.prefs();
      const quiet = next.quietHours as { start: number; end: number } | null;
      await deps.notifications.savePrefs({
        ...prefs,
        newDeadline: next.newDeadline as boolean,
        deadlineChanged: next.deadlineChanged as boolean,
        grade: next.grade as boolean,
        notice: next.notice as boolean,
        syncProblem: next.syncProblem as boolean,
        agentNote: next.agentNote as boolean,
        staffChange: next.staffChange as boolean,
        remindHours: next.remindHours as RemindHour[],
        quietStart: quiet?.start ?? null,
        quietEnd: quiet?.end ?? null,
      });
    },
  };
}

function overviewSection(deps: BuiltinSectionDeps): SettingsSection {
  return {
    id: "overview",
    title: "The Overview board: which widgets, in what order, how wide",
    fields: [
      { key: "widgets", type: '[{id, size}] in order, or "default"', about: "The board top to bottom. Leaving a widget out hides it. size: xs (compact), s (small), m (medium), l (full width)." },
      { key: "available", type: "id → name", about: "Every widget id there is.", readOnly: true },
    ],
    read: async () => ({ widgets: await loadBoard(deps.db), available: { ...WIDGETS } }),
    patch: z.strictObject({
      widgets: z
        .union([
          z.literal("default"),
          z
            .array(z.strictObject({ id: z.enum(WIDGET_IDS), size: z.enum(WIDGET_SIZES).default("s") }))
            .min(1, "keep at least one widget, or pass \"default\"")
            .refine((slots) => new Set(slots.map((slot) => slot.id)).size === slots.length, "each widget can appear once"),
        ])
        .optional(),
    }),
    merge(current, patch) {
      if (patch.widgets === undefined) return { next: current, warnings: [] };
      const widgets = patch.widgets === "default" ? DEFAULT_BOARD : (patch.widgets as BoardSlot[]);
      return { next: { ...current, widgets }, warnings: [] };
    },
    async write(next) {
      const widgets = next.widgets as BoardSlot[];
      await saveBoard(deps.db, stableJson(widgets) === stableJson(DEFAULT_BOARD) ? null : widgets);
    },
  };
}

// --- text an agent reads ---------------------------------------------------------------------

const PANEL_ONLY =
  "Only on the panel, never through an agent: source sign-ins and tokens, the forum judge's key, notification channel secrets, the sign-in page's options, and connected apps.";

export function renderSettings(registry: SettingsRegistry, values: Record<string, Values>, panelUrl: string | null): string {
  const blocks = Object.entries(values).map(([id, sectionValues]) => {
    const section = registry.sections.find((entry) => entry.id === id)!;
    const editable = section.fields.filter((field) => !field.readOnly);
    const lines = editable.map((field) => `- \`${field.key}\` (${field.type}): ${field.about}`);
    return [`## ${id}: ${section.title}`, "```json", JSON.stringify(sectionValues, null, 1), "```", ...lines].join("\n");
  });
  return [...blocks, `${PANEL_ONLY}${panelUrl ? ` Settings: ${new URL("/panel/settings", panelUrl).toString()}` : ""}`].join("\n\n");
}

export function renderPlan(plan: SettingsPlan, state: { applied: boolean; stale: boolean }): string {
  if (plan.changes.length === 0) return "Nothing to change: every value is already set that way.";
  const lines = plan.changes.map((change) => `- ${change.setting}: ${JSON.stringify(change.from)} → ${JSON.stringify(change.to)}`);
  const warnings = plan.warnings.map((warning) => `! ${warning}`);
  if (state.applied) {
    return ["Saved.", ...lines, ...warnings, `To put it back: update_settings({changes: ${JSON.stringify(plan.undo)}}).`].join("\n");
  }
  return [
    state.stale ? "The settings changed since that plan, so nothing was saved. This is the plan now:" : "Plan (nothing saved yet):",
    ...lines,
    ...warnings,
    `Show the student this plan. Only after they agree, call update_settings again with the same changes and confirm:"${plan.token}".`,
  ].join("\n");
}
