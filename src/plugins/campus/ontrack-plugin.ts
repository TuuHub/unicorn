import { parseTerm } from "../../kernel/courses";
import type { Facet, ItemInput, JsonValue } from "../../kernel/types";
import { HttpStatusError } from "../http-error";
import type { Plugin } from "../plugin";
import { asArray, asBoolean, asNumber, asOptionalNumber, asRecord, asString, toJson } from "../source-values";

// OnTrack (Doubtfire) read-only campus plugin.
//
// Endpoints, auth headers (`Username` and `Auth-Token`), date precedence and status labels
// follow ontrack-cli's HttpClient, OnTrackClient and ProjectSnapshot:
// - GET api/projects?include_inactive=false
// - GET api/projects/:projectId
// - GET api/units/:unitId
// - GET api/projects/:projectId/task_def_id/:taskDefId/comments
//
// Strictly read-only: only GET requests, never follows redirects with credentials, and bounds
// comment requests per pull to stay comfortably within Cloudflare Workers' subrequest budget.

const REQUEST_TIMEOUT_MS = 30_000;
const PROJECT_CONCURRENCY = 4;
const COMMENT_CONCURRENCY = 4;
const MAX_COMMENT_FETCHES = 30;
const EPOCH = "1970-01-01T00:00:00.000Z";

const STATUS_LABELS: Readonly<Record<string, string>> = {
  ready_for_feedback: "Ready for Feedback",
  not_started: "Not Started",
  working_on_it: "Working On It",
  need_help: "Need Help",
  redo: "Redo",
  feedback_exceeded: "Feedback Exceeded",
  fix_and_resubmit: "Fix and Resubmit",
  discuss: "Discuss",
  demonstrate: "Demonstrate",
  complete: "Complete",
  fail: "Fail",
  time_exceeded: "Time Exceeded",
  assess_in_portfolio: "Assess in Portfolio",
  attention_required: "Attention Required",
  rediscuss: "Rediscuss",
};

const ACTIONABLE_STATUSES = new Set([
  "fix_and_resubmit",
  "redo",
  "need_help",
  "discuss",
  "rediscuss",
  "attention_required",
]);

const IDLE_STATUSES = new Set(["not_started", "working_on_it"]);

interface GradeDefinition {
  value: number;
  name: string;
  abbreviation: string;
}

const FALLBACK_GRADES: readonly GradeDefinition[] = [
  { value: -1, name: "Fail", abbreviation: "F" },
  { value: 0, name: "Pass", abbreviation: "P" },
  { value: 1, name: "Credit", abbreviation: "C" },
  { value: 2, name: "Distinction", abbreviation: "D" },
  { value: 3, name: "High Distinction", abbreviation: "HD" },
];

interface ParsedUnitSummary {
  id: number;
  code: string;
  name: string;
  startDate: string | null;
  endDate: string | null;
  active: boolean | null;
  allowFlexibleDates: boolean | null;
}

interface ParsedProjectSummary {
  id: number;
  unit: ParsedUnitSummary;
  targetGrade: number | null;
  userId: number | null;
}

interface ParsedTaskDefinition {
  id: number;
  abbreviation: string;
  name: string;
  description: string | null;
  targetGrade: number | null;
  startDate: string | null;
  targetDate: string | null;
  dueDate: string | null;
  isGraded: boolean | null;
  maxQualityPts: number | null;
  gradeDueDates: Record<string, string>;
  gradeStartDates: Record<string, string>;
}

interface ParsedTask {
  id: number;
  taskDefinitionId: number;
  status: string;
  dueDate: string | null;
  targetDueDate: string | null;
  targetStartDate: string | null;
  submissionDate: string | null;
  completionDate: string | null;
  extensions: number | null;
  timesAssessed: number | null;
  grade: number | null;
  qualityPts: number | null;
  includeInPortfolio: boolean | null;
  numNewComments: number;
}

interface ParsedProject {
  id: number;
  unit: ParsedUnitSummary;
  targetGrade: number | null;
  submittedGrade: number | null;
  flexibleDates: boolean;
  specialConsiderationDays: number;
  tasks: ParsedTask[];
}

interface ParsedUnit extends ParsedUnitSummary {
  description: string | null;
  gradeDefinitions: GradeDefinition[];
  taskDefinitions: ParsedTaskDefinition[];
}

interface ParsedComment {
  id: number;
  comment: string;
  hasAttachment: boolean;
  type: string;
  authorId: number;
  authorName: string;
  recipientId: number;
  createdAt: string;
  status: string | null;
}

export interface OnTrackPluginOptions {
  baseUrl: string;
  username: string;
  token: string;
  fetch?: typeof fetch;
  now?: () => Date;
}

export class OnTrackPlugin implements Plugin {
  readonly id = "campus-ontrack";
  private readonly baseUrl: string;
  private readonly apiBase: URL;
  private readonly username: string;
  private readonly token: string;
  private readonly fetcher: typeof fetch;
  private completeKinds: string[] = [];

  constructor(options: OnTrackPluginOptions) {
    this.baseUrl = options.baseUrl.trim().replace(/\/+$/, "");
    this.apiBase = new URL(`${this.baseUrl}/`);
    this.username = options.username.trim();
    this.token = options.token.trim();
    if (!this.username || !this.token) {
      throw new Error("OnTrack username and auth token are required.");
    }
    try {
      new Headers({ Username: this.username, "Auth-Token": this.token });
    } catch {
      throw new Error("OnTrack credentials are not valid HTTP header values.");
    }
    if (options.fetch) {
      const injectedFetch = options.fetch;
      this.fetcher = (input, init) => injectedFetch(input, init);
    } else {
      this.fetcher = globalThis.fetch.bind(globalThis);
    }
  }

  /** Kinds the last pull listed in full: items of these kinds missing from the pull are archived. */
  complete(): string[] {
    return this.completeKinds;
  }

  async pull(): Promise<ItemInput[]> {
    this.completeKinds = [];
    const rawProjects = await this.getJson("api/projects", { include_inactive: "false" });
    const summaries = asArray(rawProjects)
      .map(parseProjectSummary)
      .filter((entry): entry is ParsedProjectSummary => entry !== null && entry.unit.active !== false);

    if (summaries.length === 0) {
      this.completeKinds = ["course", "task"];
      return [];
    }

    const loaded = await mapWithConcurrency(summaries, PROJECT_CONCURRENCY, async (summary) => {
      const [rawProject, rawUnit] = await Promise.all([
        this.getJson(`api/projects/${summary.id}`),
        this.getJson(`api/units/${summary.unit.id}`),
      ]);
      const project = parseProject(rawProject);
      const unit = parseUnit(rawUnit);
      return {
        summary,
        project: {
          ...project,
          flexibleDates: unit.allowFlexibleDates ?? project.flexibleDates,
        },
        unit,
      };
    });

    const commentTargets: Array<{
      projectId: number;
      taskDefId: number;
      priority: number;
      recency: string;
    }> = [];
    for (const entry of loaded) {
      for (const task of entry.project.tasks) {
        const priority = commentFetchPriority(task);
        if (priority === 0) continue;
        commentTargets.push({
          projectId: entry.project.id,
          taskDefId: task.taskDefinitionId,
          priority,
          recency: task.completionDate ?? task.submissionDate ?? task.dueDate ?? "",
        });
      }
    }
    commentTargets.sort(
      (a, b) =>
        b.priority - a.priority ||
        b.recency.localeCompare(a.recency) ||
        a.projectId - b.projectId ||
        a.taskDefId - b.taskDefId,
    );
    const boundedTargets = commentTargets.slice(0, MAX_COMMENT_FETCHES);
    const commentsByTask = new Map<string, ParsedComment[]>();
    await mapWithConcurrency(boundedTargets, COMMENT_CONCURRENCY, async (target) => {
      try {
        const raw = await this.getJson(`api/projects/${target.projectId}/task_def_id/${target.taskDefId}/comments`);
        commentsByTask.set(
          `${target.projectId}:${target.taskDefId}`,
          asArray(raw)
            .map(parseComment)
            .filter((entry): entry is ParsedComment => entry !== null),
        );
      } catch (error) {
        // Propagate expired/invalid session errors; skip unreadable comments on a single task.
        if (error instanceof HttpStatusError && (error.status === 401 || error.status === 419)) {
          throw error;
        }
      }
    });

    const items: ItemInput[] = [];
    for (const entry of loaded) {
      const { summary, project, unit } = entry;
      const gradeMap = buildGradeMap(unit.gradeDefinitions);
      const defById = new Map(unit.taskDefinitions.map((def) => [def.id, def]));
      items.push(this.mapCourse(project, unit, gradeMap));
      for (const task of project.tasks) {
        const def = defById.get(task.taskDefinitionId);
        const comments = commentsByTask.get(`${project.id}:${task.taskDefinitionId}`) ?? [];
        items.push(this.mapTask(project, unit, task, def, comments, gradeMap, summary.userId));
      }
    }

    this.completeKinds = ["course", "task"];
    return items;
  }

  private async getJson(path: string, query?: Record<string, string>): Promise<unknown> {
    const url = new URL(path.replace(/^\//, ""), this.apiBase);
    if (query) {
      for (const [key, value] of Object.entries(query)) {
        url.searchParams.set(key, value);
      }
    }
    const response = await this.fetcher(url, {
      method: "GET",
      headers: {
        Accept: "application/json",
        Username: this.username,
        "Auth-Token": this.token,
      },
      redirect: "manual",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (response.status === 401 || response.status === 419) {
      throw new HttpStatusError(response.status, "OnTrack authentication failed.");
    }
    if (!response.ok) {
      throw new HttpStatusError(response.status, `OnTrack API returned HTTP ${response.status}.`);
    }
    try {
      return await response.json();
    } catch {
      throw new Error("OnTrack API returned invalid JSON.");
    }
  }

  private mapCourse(project: ParsedProject, unit: ParsedUnit, gradeMap: Map<number, string>): ItemInput {
    const term = parseTerm(unit.code) ?? parseTerm(unit.name);
    const startDate = unit.startDate ?? project.unit.startDate;
    const timestamp = startDate ? `${startDate}T00:00:00.000Z` : EPOCH;
    const status = unit.active === false ? "archived" : "active";
    const targetGrade = project.targetGrade !== null ? formatGrade(project.targetGrade, gradeMap) : null;

    return {
      id: `course:${project.id}`,
      source: this.id,
      kind: "course",
      title: unit.name || unit.code || `OnTrack unit ${unit.id}`,
      timestamp,
      url: `${this.baseUrl}/#/projects/${project.id}`,
      raw: toJson({
        id: project.id,
        unit_id: unit.id,
        code: unit.code,
        name: unit.name,
        active: unit.active,
        start_date: startDate,
        end_date: unit.endDate,
        target_grade: project.targetGrade,
        submitted_grade: project.submittedGrade,
        special_consideration_days: project.specialConsiderationDays,
      }),
      facets: [
        {
          type: "course-identity",
          data: {
            platform: "ontrack",
            platformId: String(project.id),
            unitId: String(unit.id),
            code: unit.code,
            status,
            ...(term ? { term } : {}),
            ...(targetGrade ? { targetGrade } : {}),
          },
          capabilities: [{ name: "has-course-status", primitive: "state", field: "status" }],
        },
      ],
    };
  }

  private mapTask(
    project: ParsedProject,
    unit: ParsedUnit,
    task: ParsedTask,
    def: ParsedTaskDefinition | undefined,
    comments: ParsedComment[],
    gradeMap: Map<number, string>,
    studentUserId: number | null,
  ): ItemInput {
    const abbrev = def?.abbreviation || `TD-${task.taskDefinitionId}`;
    const name = def?.name || "";
    const title = name
      ? name.toLowerCase().startsWith(abbrev.toLowerCase())
        ? name
        : `${abbrev} ${name}`
      : abbrev;

    const targetGradeKey = project.flexibleDates && project.targetGrade !== null ? String(project.targetGrade) : "";
    const effectiveDue = resolveEffectiveDue(project.flexibleDates, targetGradeKey, task, def);
    const effectiveStart = resolveEffectiveStart(project.flexibleDates, targetGradeKey, task, def);
    const deadline = effectiveDue && project.specialConsiderationDays > 0
      ? addCivilDays(effectiveDue, project.specialConsiderationDays)
      : effectiveDue;
    const targetDate = task.targetDueDate ?? def?.targetDate ?? null;

    // OnTrack dates are civil dates without a time of day. Noon UTC maps to the same calendar
    // date in every timezone from UTC-12 to UTC+11:59 (including Australia/Melbourne).
    const dueAt = deadline ? civilDateToDueIso(deadline) : null;
    const timestamp = dueAt ?? (effectiveStart ? `${effectiveStart}T00:00:00.000Z` : EPOCH);

    const facets: Facet[] = [
      {
        type: "course-membership",
        data: { course: `course:${project.id}` },
        capabilities: [{ name: "belongs-to-course", primitive: "relation", field: "course" }],
      },
      {
        type: "submission",
        data: {
          status: task.status,
          statusLabel: statusLabel(task.status),
          ...(task.submissionDate ? { submittedOn: task.submissionDate } : {}),
          ...(task.completionDate ? { completedOn: task.completionDate } : {}),
        },
        capabilities: [{ name: "has-submission-status", primitive: "state", field: "status" }],
      },
    ];

    if (dueAt && deadline) {
      facets.push({
        type: "deadline",
        data: {
          dueAt,
          dueDate: deadline,
          dateOnly: true,
          ...(targetDate && targetDate !== deadline ? { targetDate } : {}),
          ...(effectiveStart ? { startDate: effectiveStart } : {}),
        },
        capabilities: [{ name: "has-deadline", primitive: "temporal", field: "dueAt" }],
      });
    }

    if (task.grade !== null) {
      facets.push({
        type: "grade",
        data: {
          grade: formatGrade(task.grade, gradeMap),
          ...(task.qualityPts !== null ? { qualityPts: task.qualityPts } : {}),
          ...(def?.maxQualityPts !== null && def?.maxQualityPts !== undefined && def.maxQualityPts > 0
            ? { maxQualityPts: def.maxQualityPts }
            : {}),
        },
        capabilities: [{ name: "has-grade", primitive: "state", field: "grade" }],
      });
    } else if (task.qualityPts !== null) {
      facets.push({
        type: "grade",
        data: {
          grade: task.qualityPts,
          ...(def?.maxQualityPts !== null && def?.maxQualityPts !== undefined && def.maxQualityPts > 0
            ? { range: `0–${def.maxQualityPts}` }
            : {}),
        },
        capabilities: [{ name: "has-grade", primitive: "scalar", field: "grade" }],
      });
    }

    const taskTargetGrade = def?.targetGrade !== null && def?.targetGrade !== undefined
      ? formatGrade(def.targetGrade, gradeMap)
      : null;
    facets.push({
      type: "ontrack-task",
      data: {
        abbreviation: abbrev,
        taskId: task.id,
        taskDefinitionId: task.taskDefinitionId,
        unitCode: unit.code,
        ...(taskTargetGrade ? { targetGrade: taskTargetGrade } : {}),
        ...(task.includeInPortfolio !== null ? { includeInPortfolio: task.includeInPortfolio } : {}),
      },
      capabilities: [],
    });

    // Put newest comments first so snippets always surface tutor feedback ahead of boilerplate
    // task descriptions, and new feedback comments emit content.changed events cleanly.
    const sortedComments = [...comments].sort(
      (a, b) => b.createdAt.localeCompare(a.createdAt) || b.id - a.id,
    );
    const body = buildTaskBody(sortedComments, def?.description ?? null, targetDate, deadline, studentUserId);

    const stableComments = sortedComments.map((entry) => ({
      id: entry.id,
      author: entry.authorName,
      author_id: entry.authorId,
      created_at: entry.createdAt,
      type: entry.type,
      comment: entry.comment,
      has_attachment: entry.hasAttachment,
      ...(entry.status ? { status: entry.status } : {}),
    }));

    return {
      id: `task:${project.id}:${task.taskDefinitionId}`,
      source: this.id,
      kind: "task",
      title,
      timestamp,
      url: `${this.baseUrl}/#/projects/${project.id}/tasks/${task.taskDefinitionId}`,
      ...(body ? { body } : {}),
      raw: toJson({
        id: task.id,
        task_definition_id: task.taskDefinitionId,
        abbreviation: abbrev,
        name,
        status: task.status,
        status_label: statusLabel(task.status),
        target_grade: def?.targetGrade ?? null,
        start_date: effectiveStart,
        target_date: targetDate,
        due_date: effectiveDue,
        deadline,
        submission_date: task.submissionDate,
        completion_date: task.completionDate,
        extensions: task.extensions,
        times_assessed: task.timesAssessed,
        grade: task.grade,
        quality_pts: task.qualityPts,
        include_in_portfolio: task.includeInPortfolio,
        comments: stableComments,
      } as unknown as JsonValue),
      facets,
    };
  }
}

export function statusLabel(status: string): string {
  return STATUS_LABELS[status] ?? status.replace(/_/g, " ");
}

function commentFetchPriority(task: ParsedTask): number {
  if (task.numNewComments > 0 || ACTIONABLE_STATUSES.has(task.status)) return 3;
  if ((task.timesAssessed ?? 0) > 0) return 2;
  if (task.submissionDate !== null || task.completionDate !== null || !IDLE_STATUSES.has(task.status)) return 1;
  return 0;
}

function buildTaskBody(
  commentsNewestFirst: ParsedComment[],
  description: string | null,
  targetDate: string | null,
  deadline: string | null,
  studentUserId: number | null,
): string {
  const sections: string[] = [];
  const commentLines: string[] = [];
  for (const entry of commentsNewestFirst) {
    const cleanText = entry.comment.replace(/\s+/g, " ").trim();
    const display = cleanText || (entry.hasAttachment ? "[attachment]" : "");
    if (!display) continue;
    const isStudent = studentUserId !== null && entry.authorId === studentUserId;
    const date = entry.createdAt.length >= 10 ? entry.createdAt.slice(0, 10) : "";
    const prefix = isStudent
      ? `Student comment (${entry.authorName}${date ? `, ${date}` : ""})`
      : `Feedback from ${entry.authorName}${date ? ` (${date})` : ""}`;
    commentLines.push(`${prefix}: ${display}`);
  }
  if (commentLines.length > 0) {
    sections.push(commentLines.join("\n"));
  }
  const cleanDescription = description?.replace(/\s+/g, " ").trim();
  if (cleanDescription) {
    sections.push(cleanDescription);
  }
  if (targetDate && deadline && targetDate !== deadline) {
    sections.push(`Target date: ${targetDate} · Due date: ${deadline}`);
  }
  return sections.join("\n\n");
}

function resolveEffectiveDue(
  flexibleDates: boolean,
  targetGradeKey: string,
  task: ParsedTask,
  def: ParsedTaskDefinition | undefined,
): string | null {
  if (flexibleDates) {
    if (task.targetDueDate) return task.targetDueDate;
    const gradeDate = targetGradeKey ? def?.gradeDueDates[targetGradeKey] : undefined;
    if (gradeDate) return gradeDate;
  }
  return task.dueDate ?? def?.targetDate ?? def?.dueDate ?? null;
}

function resolveEffectiveStart(
  flexibleDates: boolean,
  targetGradeKey: string,
  task: ParsedTask,
  def: ParsedTaskDefinition | undefined,
): string | null {
  if (flexibleDates) {
    if (task.targetStartDate) return task.targetStartDate;
    const gradeStart = targetGradeKey ? def?.gradeStartDates[targetGradeKey] : undefined;
    if (gradeStart) return gradeStart;
  }
  const base = def?.startDate ?? null;
  if (base && task.extensions !== null && task.extensions < 0) {
    return addCivilDays(base, task.extensions * 7);
  }
  return base;
}

function parseCivilDate(value: unknown): string | null {
  const text = asString(value).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const [year, month, day] = text.split("-").map(Number) as [number, number, number];
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() + 1 !== month || check.getUTCDate() !== day) {
    return null;
  }
  return text;
}

function addCivilDays(civilDate: string, days: number): string {
  if (days === 0) return civilDate;
  const [year, month, day] = civilDate.split("-").map(Number) as [number, number, number];
  const date = new Date(Date.UTC(year, month - 1, day + days));
  const y = String(date.getUTCFullYear()).padStart(4, "0");
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function civilDateToDueIso(civilDate: string): string {
  return `${civilDate}T12:00:00.000Z`;
}

function parseInstant(value: unknown): string | null {
  const text = asString(value).trim();
  if (!text) return null;
  const parsed = Date.parse(text);
  return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
}

function parseNullableBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function parseUnitSummary(value: unknown): ParsedUnitSummary | null {
  const data = asRecord(value);
  const id = asNumber(data.id);
  if (id <= 0) return null;
  return {
    id,
    code: asString(data.code).trim(),
    name: asString(data.name).trim(),
    startDate: parseCivilDate(data.start_date),
    endDate: parseCivilDate(data.end_date),
    active: parseNullableBoolean(data.active),
    allowFlexibleDates: parseNullableBoolean(data.allow_flexible_dates),
  };
}

function parseProjectSummary(value: unknown): ParsedProjectSummary | null {
  const data = asRecord(value);
  const id = asNumber(data.id);
  const unit = parseUnitSummary(data.unit);
  if (id <= 0 || !unit) return null;
  return {
    id,
    unit,
    targetGrade: asOptionalNumber(data.target_grade),
    userId: asOptionalNumber(data.user_id),
  };
}

function parseTask(value: unknown): ParsedTask | null {
  const data = asRecord(value);
  const id = asNumber(data.id);
  const taskDefinitionId = asNumber(data.task_definition_id);
  if (id <= 0 || taskDefinitionId <= 0) return null;
  const numNew = asOptionalNumber(data.num_new_comments);
  return {
    id,
    taskDefinitionId,
    status: asString(data.status).trim() || "not_started",
    dueDate: parseCivilDate(data.due_date),
    targetDueDate: parseCivilDate(data.target_due_date),
    targetStartDate: parseCivilDate(data.target_start_date),
    submissionDate: parseCivilDate(data.submission_date),
    completionDate: parseCivilDate(data.completion_date),
    extensions: asOptionalNumber(data.extensions),
    timesAssessed: asOptionalNumber(data.times_assessed),
    grade: asOptionalNumber(data.grade),
    qualityPts: asOptionalNumber(data.quality_pts),
    includeInPortfolio: parseNullableBoolean(data.include_in_portfolio),
    numNewComments: numNew !== null && numNew >= 0 ? Math.trunc(numNew) : 0,
  };
}

function parseProject(value: unknown): ParsedProject {
  const data = asRecord(value);
  const id = asNumber(data.id);
  const unit = parseUnitSummary(data.unit);
  if (id <= 0 || !unit) {
    throw new Error("OnTrack project response is missing id or unit.");
  }
  const specCon = asOptionalNumber(data.spec_con_days);
  return {
    id,
    unit,
    targetGrade: asOptionalNumber(data.target_grade),
    submittedGrade: asOptionalNumber(data.submitted_grade),
    flexibleDates: unit.allowFlexibleDates ?? false,
    specialConsiderationDays: specCon !== null && specCon > 0 ? Math.trunc(specCon) : 0,
    tasks: asArray(data.tasks)
      .map(parseTask)
      .filter((entry): entry is ParsedTask => entry !== null),
  };
}

function parseTaskDefinition(value: unknown): ParsedTaskDefinition | null {
  const data = asRecord(value);
  const id = asNumber(data.id);
  if (id <= 0) return null;
  const gradeDueDates: Record<string, string> = {};
  const gradeStartDates: Record<string, string> = {};
  for (const raw of asArray(data.grade_due_dates)) {
    const entry = asRecord(raw);
    const grade = asOptionalNumber(entry.target_grade);
    if (grade === null) continue;
    const due = parseCivilDate(entry.target_due_date);
    const start = parseCivilDate(entry.start_date);
    if (due) gradeDueDates[String(grade)] = due;
    if (start) gradeStartDates[String(grade)] = start;
  }
  const desc = asString(data.description).trim();
  return {
    id,
    abbreviation: asString(data.abbreviation).trim(),
    name: asString(data.name).trim(),
    description: desc || null,
    targetGrade: asOptionalNumber(data.target_grade),
    startDate: parseCivilDate(data.start_date),
    targetDate: parseCivilDate(data.target_date),
    dueDate: parseCivilDate(data.due_date),
    isGraded: parseNullableBoolean(data.is_graded),
    maxQualityPts: asOptionalNumber(data.max_quality_pts),
    gradeDueDates,
    gradeStartDates,
  };
}

function parseGradeDefinitions(value: unknown): GradeDefinition[] {
  const fallbackByValue = new Map(FALLBACK_GRADES.map((entry) => [entry.value, entry]));
  const parsed: GradeDefinition[] = [];
  for (const raw of asArray(value)) {
    const data = asRecord(raw);
    const gradeValue = asOptionalNumber(data.value);
    const abbreviation = asString(data.abbreviation).trim();
    const name = asString(data.name).trim() || asString(data.label).trim() || fallbackByValue.get(gradeValue ?? NaN)?.name || "";
    if (gradeValue === null || !abbreviation || !name) continue;
    parsed.push({ value: gradeValue, name, abbreviation });
  }
  return parsed;
}

function parseUnit(value: unknown): ParsedUnit {
  const data = asRecord(value);
  const summary = parseUnitSummary(data);
  if (!summary) {
    throw new Error("OnTrack unit response is invalid.");
  }
  const desc = asString(data.description).trim();
  return {
    ...summary,
    description: desc || null,
    gradeDefinitions: parseGradeDefinitions(data.grade_definitions),
    taskDefinitions: asArray(data.task_definitions)
      .map(parseTaskDefinition)
      .filter((entry): entry is ParsedTaskDefinition => entry !== null),
  };
}

function formatPartyName(party: Record<string, unknown>): string {
  const parts = [asString(party.first_name).trim(), asString(party.last_name).trim()].filter(
    (part) => part.length > 0 && part !== "-",
  );
  return parts.join(" ") || asString(party.email).trim() || "Staff";
}

function parseComment(value: unknown): ParsedComment | null {
  const data = asRecord(value);
  const id = asNumber(data.id);
  const createdAt = parseInstant(data.created_at);
  if (id <= 0 || !createdAt) return null;
  const author = asRecord(data.author);
  const recipient = asRecord(data.recipient);
  const status = asString(data.status).trim();
  return {
    id,
    comment: asString(data.comment),
    hasAttachment: asBoolean(data.has_attachment, false),
    type: asString(data.type).trim() || "text",
    authorId: asNumber(author.id),
    authorName: formatPartyName(author),
    recipientId: asNumber(recipient.id),
    createdAt,
    status: status || null,
  };
}

function buildGradeMap(definitions: readonly GradeDefinition[]): Map<number, string> {
  const source = definitions.length > 0 ? definitions : FALLBACK_GRADES;
  const map = new Map<number, string>();
  for (const def of source) {
    if (!map.has(def.value)) {
      map.set(def.value, `${def.abbreviation} (${def.name})`);
    }
  }
  return map;
}

function formatGrade(value: number, gradeMap: Map<number, string>): string {
  return gradeMap.get(value) ?? String(value);
}

async function mapWithConcurrency<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  if (items.length === 0) return [];
  const out = new Array<R>(items.length);
  let nextIndex = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (nextIndex < items.length) {
      const index = nextIndex++;
      out[index] = await fn(items[index]!);
    }
  });
  await Promise.all(workers);
  return out;
}
