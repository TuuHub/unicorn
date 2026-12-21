export type WidgetSize = "xs" | "s" | "m" | "l";
export type WidgetId =
  | "due"
  | "changes"
  | "units"
  | "briefs"
  | "plan"
  | "grades"
  | "agents"
  | "profile"
  | "calls"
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
  source: { kind: "url" | "file" | "demo"; label: string };
  importedAt: string;
  classes: TimetableClass[];
}

/** One note in the notebook the student shares with their agents (ADR-0061). */
export interface Note {
  id: string;
  title: string;
  body: string;
  pinned: boolean;
  /** "you", or the agent that wrote it. */
  author: string;
  authorId: string;
  /** A message the student left for their agent; open until it has a reply. */
  forAgent: boolean;
  reply: string | null;
  repliedBy: string | null;
  repliedById: string | null;
  repliedAt: string | null;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
  /** The last time unicorn woke the student's agent for this message. */
  wake: NoteWake | null;
}

export interface NoteWake {
  at: string;
  ok: boolean;
  text: string;
  link: string | null;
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
  markedBy?: "done" | "rule" | null;
  staff: boolean;
  snippet: string | null;
  timestamp: string;
  /** A model's reading of a thread or announcement; null when it was not judged. */
  judged?: Judged | null;
}

/** What the forum judge (or the student, correcting it) said about a post. Never a source fact. */
export interface Judged {
  /** judge: the model ("gemini-decision-1") or "student" for the student's own correction. */
  assessment?: { title: string; probability: number; uncertain: boolean; judge: string };
  change?: { answer: "changed" | "clarification"; probability: number; judge: string };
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
  /** A panel page to open instead of the source (the demo's items); null opens url. */
  href?: string | null;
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

export interface SerializedBrief {
  id: string;
  title: string;
  kind: string;
  body: string;
  createdAt: string;
  readAt: string | null;
}

export type PlanBlock =
  | { type: "heading"; level: number; text: string }
  | { type: "prose"; markdown: string }
  | { type: "tasks"; items: Array<{ line: number; checked: boolean; status?: PlanTaskStatus; text: string }> };

/** "[ ]" planned, "[/]" started (In progress on the Overview board), "[x]" done. */
export type PlanTaskStatus = "todo" | "doing" | "done";

export interface SerializedPlan {
  key: string;
  kind: "weekly" | "assignment";
  subject: string;
  title: string;
  course: string | null;
  content: string;
  updatedAt: string;
  done: number;
  total: number;
  blocks: PlanBlock[];
}

export interface ActivityStats {
  toolCalls24h: number;
  errors24h: number;
  syncs24h: number;
  topTools7d: Array<{ name: string; calls: number }>;
  clients7d: Array<{ actor: string; calls: number; lastAt: string }>;
  daily7d: Array<{ day: string; calls: number; errors: number }>;
}

export interface SerializedActivity {
  id: number;
  at: string;
  kind: string;
  name: string;
  status: string;
  durationMs: number | null;
  actor: string | null;
  actorId: string;
  actorName: string;
  sourceName: string | null;
  sourceHue: string | null;
  detail: Record<string, unknown>;
}

export interface MemoryItemView {
  id: string;
  content: string;
  text: string;
  date: string | null;
  old: boolean;
  course: string | null;
  pinned: boolean;
  expiresAt: string | null;
  useCount: number;
  author: string;
  actor: string | null;
  stale: { at: string; title: string; type: string } | null;
  /** Past its end date: still listed here, no longer shown to agents. */
  expired?: boolean;
  /** Synced items the entry rests on, as "source:item_id". */
  evidences?: string[];
  tags?: string[];
  /** In the snapshot agents read when a session starts; false means only memory search finds it. */
  inSnapshot?: boolean;
  updatedAt?: string | null;
}

export interface MemoryStoreView {
  target: "user" | "notes" | "corrections" | "term";
  title: string;
  purpose: string;
  writable: boolean;
  updatedAt: string | null;
  items: MemoryItemView[];
}

export interface MemoryChangeView {
  id: number;
  at: string;
  actor: string | null;
  actorId: string;
  actorName: string;
  target: string;
  storeTitle: string;
  verb: string;
  added: string[];
  removed: string[];
  /** Ids of the entries this change touched. */
  ids?: string[];
  /** Changes that left the words alone, such as a pin or an end date. */
  meta?: Array<{ id: string; entry: string; what: string }>;
  reason: string | null;
  canUndo: boolean;
  undone: boolean;
}

export interface MemoryState {
  stores: MemoryStoreView[];
  changes: MemoryChangeView[];
  total: number;
  stale: number;
  /** Entries every new agent session starts with. */
  atStart?: number;
}

export interface PlaybookView {
  id: string;
  title: string;
  output: string;
  ask: string;
  does: string;
  arguments: Array<{ name: string; required?: boolean; description?: string }>;
  schedule: string[];
  lastRunAt: string | null;
  runCount: number;
}

export interface NotificationPrefs {
  newDeadline: boolean;
  deadlineChanged: boolean;
  grade: boolean;
  notice: boolean;
  syncProblem: boolean;
  agentNote: boolean;
  staffChange: boolean;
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
  origin: string;
  database: boolean;
  bindings: Record<string, boolean>;
  retentionDays: number;
  syncEnabled: boolean;
  emailSignIn: string | null;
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
    demo: boolean;
    /** /mcp serves the campus pass: memory, briefs and playbooks are not on the agent's side. */
    pass?: boolean;
    demoExpiresAt?: string | null;
    demoSessionId?: string | null;
    hosted: boolean;
    csrf: string;
    schedulerRunning: boolean;
    lastCycle: { at: string | null; byPlugin: Record<string, { lastSyncAt: string | null; lastError: string | null }> };
    configuredSources: number;
    itemCounts: Record<string, number>;
    doorUrl: string;
    bearerLabel: string;
    deployment: DeploymentInfo | null;
    unreadBriefCount: number;
    overdueCount: number;
    upcomingCount: number;
  };
  overview: {
    boardLayout: BoardSlot[];
    widgetsMeta: Record<WidgetId, string>;
    widgets: WidgetState;
    timetable?: Timetable | null;
    notebook?: {
      notes: Note[];
      openForAgent: number;
      wakeTargets?: string[];
      /** The Notes widget's old scratchpad, private until the student moves it into the notebook. */
      privateNote?: { text: string; updatedAt: string | null } | null;
    };
    asks: Array<{ label: string; prompt: string }>;
    overdue: SerializedItem[];
    ahead: SerializedItem[];
    recentChanges: SerializedChange[];
    recentActivity: SerializedActivity[];
  };
  courses: string[];
  changes: SerializedChange[];
  deadlines: SerializedItem[];
  grades: SerializedGrade[];
  units: SerializedUnit[];
  briefs: SerializedBrief[];
  plans: {
    currentWeek: string;
    items: SerializedPlan[];
  };
  activity: {
    stats: ActivityStats;
    entries: SerializedActivity[];
  };
  memory: MemoryState;
  // Habits unicorn or an agent noticed in what the student does, waiting for a yes or no.
  suggestions?: SerializedSuggestion[];
  /** Deadlines the student hid ("you"), or a habit they kept hides ("habit", ADR-0058). */
  hiddenDeadlines?: Array<SerializedItem & { hiddenBy: "you" | "habit" }>;
  playbooks: PlaybookView[];
  notifications: {
    prefs: NotificationPrefs;
    channels: ChannelSummary[];
    vapidPublicKey: string;
    subscriptions: Array<{ endpoint: string; label: string | null; createdAt: string }>;
    outbox: NotificationOutboxItem[];
  };
}

export interface SettingsSourceItem {
  id: "moodle" | "ed" | "gmail" | "canvas";
  label: string;
  hue: string;
  description: string;
  shown: boolean;
  configured: boolean;
  enabled: boolean;
  stored: boolean;
  needsReentry: boolean;
  state: { tone: "ok" | "warn" | "bad" | "idle"; text: string };
  items: number;
  lastSyncAt: string | null;
  lastError: string | null;
  errorText: string | null;
  instructions: string;
  instructionsUrl: string;
  fields: Array<{ key: string; label: string; type: "text" | "password" | "select"; placeholder?: string }>;
  prefill: Record<string, string>;
  okta:
    | { state: "off" }
    | { state: "ready"; lastSignInAt?: string | null }
    | { state: "waiting"; failures: number; nextAttemptAt?: number | null }
    | { state: "blocked"; message: string }
    | null;
  usesOkta: boolean;
}

export interface SettingsPluginItem {
  id: string;
  name: string;
  enabled: boolean;
  summary: string;
  manifestJson: string;
  items: number;
  lastSyncAt: string | null;
  lastError: string | null;
  state: { tone: "ok" | "warn" | "bad" | "idle"; text: string };
}

export interface SettingsApiPayload {
  csrf: string;
  now: string;
  hosted: boolean;
  demo: boolean;
  schedulerRunning: boolean;
  lastCycle: { at: string | null; byPlugin: Record<string, { lastSyncAt: string | null; lastError: string | null }> };
  googleConfigured: boolean;
  gmailConnected: boolean;
  hasRemoteBrowser: boolean;
  canAddPlugins: boolean;
  settings: {
    timezone: string;
    gradeScale: string;
    syncEnabled: boolean;
    retentionDays: number;
    gmailDomains: string[];
    gmailAllowlist: string[];
  };
  commonTimezones: string[];
  gradeScales: Array<{ id: string; name: string; bands: Array<{ label: string; min: number; tier: 1 | 2 | 3 | 4 | 5 }> }>;
  sources: SettingsSourceItem[];
  plugins: SettingsPluginItem[];
  grants: Array<{ id: string; clientId: string; clientName: string | null; scope: string[]; createdAt: number | null }>;
  /** The forum judge's key: whether one is set and its last 4 characters, never the key. Null where it can't be set. */
  judgeKey?: { available: boolean; set: boolean; from: "env" | "panel" | null; last4: string | null; updatedAt: string | null } | null;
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
  /** Threads and announcements judged to change a requirement in the last 30 days. */
  judgedChanges?: SerializedItem[];
  upcoming: SerializedItem[];
  changes: SerializedChange[];
}

export interface ConnectPayload {
  ok: boolean;
  csrf: string;
  doorUrl: string;
  bearerToken: string | null;
  bearerLabel: string;
  hosted: boolean;
  demo: boolean;
  demoExpiresAt?: string | null;
  origin: string;
  grants: Array<{
    id: string;
    clientId: string;
    createdAt: number | null;
    expiresAt: number | null;
    scope: string[];
    clientName: string | null;
  }>;
  hooks?: AgentHook[];
  dreams?: DreamsInfo | null;
}

export type DreamLevel = "off" | "light" | "standard" | "deep";

/** One time unicorn woke the agent to dream (src/dreams.ts). */
export interface DreamRun {
  id: string;
  at: string;
  via: "scheduled" | "manual";
  jobs: Array<{ name: string; course?: string; why: string; tokens: number }>;
  tokens: number;
  ok: boolean;
  text: string;
  link: string | null;
  finished: boolean;
}

export interface DreamsInfo {
  level: DreamLevel;
  hour: number;
  levels: Array<{ id: DreamLevel; label: string; about: string; weeklyTokens: number }>;
  weekTokens: number;
  history: DreamRun[];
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

export interface SerializedSuggestion {
  id: string;
  kind: "deadline.hide" | "deadline.done" | "plan.rhythm" | "agent";
  target: "user" | "notes" | "corrections";
  content: string;
  count: number;
  evidences: string[];
  rule: { course: string | null; stem: string; example: string } | null;
  proposedBy: string;
  createdAt: string;
  updatedAt: string;
}

/** One entry from an onboarding import, waiting for the student to keep or skip it (ADR-0062). */
export interface ImportEntryView {
  id: string;
  target: "user" | "notes" | "corrections" | "instructions";
  content: string;
  source: string;
  batch: string;
  kind: string;
  course: string | null;
  date: string | null;
  expires: string | null;
  confidence: "stated" | "inferred";
  issues: Array<{ code: string; level: "block" | "warn" | "info"; message: string }>;
  selected: boolean;
  duplicateOf: string | null;
  createdAt: string;
}

export interface ImportApiView {
  staffSeen: number;
  prompts: { questions: string; export: string };
  questions: string[];
  maxChars: number;
  pending: ImportEntryView[];
}

export interface ImportPasteResult {
  ok: boolean;
  error?: string;
  source: string | null;
  mode: "json" | "lines" | "none";
  problems: Array<{ code: string; message: string }>;
  dropped: Array<{ index: number; reason: string; text: string | null }>;
  staged: number;
  alreadyKept: number;
  blocked: Array<{ text: string; issues: Array<{ code: string; message: string }> }>;
  repairPrompt: string | null;
  pending: ImportEntryView[];
}

export interface InstructionsView {
  text: string;
  updatedAt: string | null;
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
  demo: boolean;
  pending: AgentLogEntry[];
  entries: AgentLogEntry[];
  policies: AgentPolicies;
  actions: AgentAction[];
  more: boolean;
  stats: { reads24h: number; acts24h: number; failed24h: number; wakes24h: number; agents7d: Array<{ name: string; actorId: string }> };
}
