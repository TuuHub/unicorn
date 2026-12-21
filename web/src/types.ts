export type WidgetSize = "xs" | "s" | "m" | "l";
export type WidgetId =
  | "due"
  | "changes"
  | "units"
  | "plan"
  | "grades"
  | "clock"
  | "week"
  | "calendar"
  | "notes"
  | "classes"
  | "focus";

export interface TermBreak {
  /** The break starts after this teaching week. */
  after: number;
  weeks: number;
}

/** The semester's shape: when week 1 starts and who said so, the breaks, SWOT vac and exams. */
export interface TermSetting {
  start: string | null;
  source: "you" | "timetable" | "moodle" | null;
  weeks: number;
  breaks: TermBreak[];
  swotWeeks: number;
  examWeeks: number;
  /** Which values the student set themselves; the rest are worked out. */
  set: { start: boolean; weeks: boolean; breaks: boolean; swotWeeks: boolean; examWeeks: boolean };
  name: string | null;
}

export interface TimetableClass {
  id: string;
  title: string;
  unit: string | null;
  kind: string | null;
  start: string;
  end: string;
  location: string | null;
}

/** The imported class timetable; a linked feed shows only its host. */
export interface Timetable {
  source: { kind: "url" | "file"; label: string };
  importedAt: string;
  classes: TimetableClass[];
}

export interface WidgetState {
  term: TermSetting;
  /** Each widget's display options, by widget id. */
  prefs?: Record<string, Record<string, string | number | boolean>>;
}

export interface BoardSlot {
  id: WidgetId;
  size: WidgetSize;
}

export interface SerializedItem {
  source: string;
  sourceName: string;
  sourceId: string;
  sourceHue: string;
  itemId: string;
  kind: string;
  title: string;
  url: string | null;
  href: string | null;
  external: boolean;
  course: string | null;
  bucket: string | null;
  dueAt: string | null;
  state: string | null;
  handedIn: boolean;
  /** Set when the student said so themselves: "done" (handed in elsewhere). */
  markedBy?: "done" | null;
  staff: boolean;
  snippet: string | null;
  timestamp: string;
}

export interface SerializedChange {
  seq: number;
  type: string;
  source: string;
  sourceName: string;
  sourceId: string;
  sourceHue: string;
  itemId: string;
  kind: string;
  title: string;
  course: string | null;
  href: string | null;
  external: boolean;
  field: string | null;
  before: unknown;
  after: unknown;
  createdAt: string;
}

export interface SerializedGrade {
  itemId: string;
  title: string;
  url: string | null;
  course: string | null;
  updatedAt: string;
  grade: string | null;
  range: string | null;
  status: string | null;
  feedback: string | null;
  order: number;
  percent: number | null;
  band: { label: string; tier: 1 | 2 | 3 | 4 | 5 } | null;
}

export interface UnitSourceChip {
  id: string;
  name: string;
  hue: string;
}

export interface SerializedUnit {
  code: string;
  title: string | null;
  shortName: string;
  term: string | null;
  sources: UnitSourceChip[];
  itemCount: number;
  changed7d: number;
  due30d: number;
  nextDue: SerializedItem | null;
}

/** "[ ]" planned, "[/]" started (In progress on the Overview board), "[x]" done. */
export type TaskStatus = "todo" | "doing" | "done";

export interface MeTask {
  /** Counted from the top of the page, not the section. */
  line: number;
  status: TaskStatus;
  text: string;
}

export type MeBlock = { type: "heading"; text: string } | { type: "prose"; markdown: string } | { type: "tasks"; items: MeTask[] };

export interface MeSection {
  name: string;
  /** What stands under the heading, as written. */
  text: string;
  blocks: MeBlock[];
}

/** Who wrote something: an agent's app, or null for the student. */
export type MeAuthor = { name: string; id: string } | null;

/** The student's own page, which their agents read and may add to (src/me.ts). */
export interface MeView {
  /** The version shown; writing needs it to be the newest. */
  id: number;
  sections: MeSection[];
  updatedAt: string | null;
  by: MeAuthor;
}

export interface MeChange {
  id: number;
  /** The version it changed: going back to it takes this change out. */
  before: number;
  at: string;
  /** Only checkboxes changed. */
  tick: boolean;
  added: string[];
  removed: string[];
  by: MeAuthor;
}

export interface NotificationPrefs {
  newDeadline: boolean;
  deadlineChanged: boolean;
  grade: boolean;
  notice: boolean;
  syncProblem: boolean;
  remindHours: number[];
  quietStart: number | null;
  quietEnd: number | null;
  panelUrl: string | null;
}

export interface ChannelSummary {
  id: "webpush" | "ntfy" | "telegram" | "discord" | "email";
  configured: boolean;
  hint: string | null;
  lastError: string | null;
  lastSentAt: string | null;
}

export interface NotificationOutboxItem {
  id: string;
  channel: string;
  title: string;
  status: string;
  attempts: number;
  last_error: string | null;
  created_at: string;
  sent_at: string | null;
}

export interface DeploymentInfo {
  /** Bindings and secrets it was deployed without. */
  missing: string[];
  /** The address that can sign in with an email code, or null. */
  emailSignIn: string | null;
  /** Where to make the Cloudflare token that sets it up. */
  emailTokenUrl: string;
}

export type AskClient = "chatgpt" | "claude" | "gemini";

export interface PanelBootstrap {
  meta: {
    now: string;
    /** The chat app prompts open in with one click; null asks each time. */
    askClient?: AskClient | null;
    /** The whole prompt behind each fixed chip, by the line on the chip. */
    prompts?: Record<string, string>;
    timezone: string;
    gradeScale: string;
    gradeScaleName: string;
    csrf: string;
    schedulerRunning: boolean;
    lastCycle: { at: string | null; byPlugin: Record<string, { lastSyncAt: string | null; lastError: string | null }> };
    configuredSources: number;
    itemCounts: Record<string, number>;
    doorUrl: string;
    deployment: DeploymentInfo;
    overdueCount: number;
    upcomingCount: number;
  };
  overview: {
    boardLayout: BoardSlot[];
    widgetsMeta: Record<WidgetId, string>;
    widgets: WidgetState;
    timetable?: Timetable | null;
    asks: Array<{ label: string; prompt: string }>;
    overdue: SerializedItem[];
    ahead: SerializedItem[];
  };
  me: MeView;
  courses: string[];
  changes: SerializedChange[];
  deadlines: SerializedItem[];
  grades: SerializedGrade[];
  units: SerializedUnit[];
  /** Deadlines the student hid. */
  hiddenDeadlines: SerializedItem[];
  notifications: {
    prefs: NotificationPrefs;
    channels: ChannelSummary[];
    subscriptions: Array<{ endpoint: string; label: string | null; createdAt: string }>;
    outbox: NotificationOutboxItem[];
  };
}

export type SourceId = "moodle" | "ed" | "ontrack";

export interface SettingsSourceItem {
  id: SourceId;
  label: string;
  description: string;
  configured: boolean;
  enabled: boolean;
  /** Signed in on this page, not from a Worker secret. */
  stored: boolean;
  needsReentry: boolean;
  state: { tone: "ok" | "warn" | "bad" | "idle"; text: string };
  items: number;
  lastSyncAt: string | null;
  errorText: string | null;
  instructions: string;
  instructionsUrl: string;
  fields: Array<{ key: string; label: string; type: "text" | "password"; placeholder?: string }>;
  prefill: Record<string, string>;
  okta:
    | { state: "off" }
    | { state: "ready"; lastSignInAt?: string }
    | { state: "waiting"; failures: number; nextAttemptAt?: number }
    | { state: "blocked"; message: string }
    | null;
  usesOkta: boolean;
}

/** Signing in to Moodle in a browser window on the server (src/moodle-sign-in.ts). */
export type MoodleWindow =
  | { state: "none" }
  | { state: "waiting"; liveViewUrl: string; closesIn: string; seen: "starting" | "login_page" | "rejected"; status?: number }
  | { state: "done" }
  | { state: "failed"; error: string };

export interface SettingsApiPayload {
  csrf: string;
  now: string;
  schedulerRunning: boolean;
  lastCycle: PanelBootstrap["meta"]["lastCycle"];
  /** Moodle can be signed in to in a window this page opens. */
  hasRemoteBrowser: boolean;
  settings: {
    timezone: string;
    gradeScale: string;
    askClient: AskClient | null;
    syncEnabled: boolean;
    retentionDays: number;
  };
  commonTimezones: string[];
  gradeScales: Array<{ id: string; name: string; bands: Array<{ label: string; min: number; tier: 1 | 2 | 3 | 4 | 5 }> }>;
  sources: SettingsSourceItem[];
}

export interface UnitDetailPayload {
  ok: boolean;
  unit: {
    code: string;
    title: string | null;
    shortName: string;
    term: string | null;
    sources: UnitSourceChip[];
  };
  targets: Array<{ bucket: string; label: string }>;
  buckets: Array<{
    bucket: string;
    label: string;
    dueAt: string | null;
    state: string | null;
    items: SerializedItem[];
  }>;
  unlabeled: SerializedItem[];
  upcoming: SerializedItem[];
  changes: SerializedChange[];
}

export interface ConnectPayload {
  ok: boolean;
  csrf: string;
  doorUrl: string;
  bearerToken: string | null;
  origin: string;
  hooks: AgentHook[];
  /** Apps connected with a sign-in; `logo` is their mark's id. */
  grants: Array<{ id: string; name: string; logo: string; createdAt: number | null }>;
}

/** Something unicorn calls to wake the student's agent (ADR-0063). Its secrets never reach the panel. */
export interface AgentHook {
  id: string;
  kind: "routine" | "webhook";
  name: string;
  hint: string;
  enabled: boolean;
  lastAt: string | null;
  lastOk: boolean | null;
  lastText: string | null;
  lastLink: string | null;
  createdAt: string;
  invalid?: boolean;
}

/** One line of the agent log (src/pass/agent-log.ts). */
export interface AgentLogEntry {
  id: string;
  at: string;
  kind: "read" | "act" | "wake";
  tool: string;
  action: string | null;
  path: string | null;
  source: string | null;
  unit: string | null;
  args: Record<string, unknown> | null;
  status: "ok" | "error" | "preview" | "pending" | "approved" | "rejected" | "blocked" | "failed";
  resultText: string | null;
  actor: string | null;
  /** The app's logo key (marks.ts), for ClientBadge. */
  actorId: string;
  via: string | null;
  decidedAt: string | null;
}

export type AgentActMode = "allow" | "approve" | "block";
export type AgentAction = "submit" | "post" | "reply" | "comment" | "set_status" | "answer" | "mark_read";

export interface AgentRule {
  action: AgentAction;
  source: string | null;
  unit: string | null;
  mode: AgentActMode;
}

export interface AgentPolicies {
  defaults: Record<AgentAction, AgentActMode>;
  rules: AgentRule[];
}

export interface AgentPayload {
  ok: boolean;
  csrf: string;
  pending: AgentLogEntry[];
  entries: AgentLogEntry[];
  policies: AgentPolicies;
  actions: AgentAction[];
  more: boolean;
  stats: { reads24h: number; acts24h: number; failed24h: number; wakes24h: number; agents7d: Array<{ name: string; actorId: string }> };
}
