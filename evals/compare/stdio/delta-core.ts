// Arm F's whole store: a raw snapshot of each source, read through the sources' own cores, and a
// log of what differs between one snapshot and the next. No unified schema, no unit join, no
// judgments: each record is the source's own JSON under a stable key, with a content hash.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { EdClient } from "@ed-src/ed/client.ts";
import { createMoodleGateway } from "@moodle-src/mcp/gateway.ts";
import { MoodleClientCoreApiError } from "@moodle-src/moodle-client-core.ts";
import { searchForumContent } from "@moodle-src/moodle-forum-search-core.ts";
import { parseTodoItems } from "@moodle-src/parsers.ts";
import { OnTrackService } from "@ontrack-src/application-core.ts";
import { HttpClient } from "@ontrack-src/http.ts";
import { OnTrackClient } from "@ontrack-src/ontrack.ts";
import { createClock } from "@ontrack-src/time.ts";
import { ED_API, fakeEdFetch } from "../fake-ed";
import { fakeMoodlePort } from "../fake-moodle";
import { fakeOnTrackFetch, ONTRACK_BASE } from "../fake-ontrack";
import type { SemesterWorld } from "../semester";

export type SourceName = "moodle" | "edstem" | "ontrack";
export const SOURCES: SourceName[] = ["moodle", "edstem", "ontrack"];

export interface SnapshotRecord {
  source: SourceName;
  label: string;
  hash: string;
  /** Top-level scalar fields (one level of nesting flattened), for a readable diff. */
  fields: Record<string, string>;
}

export interface DeltaEntry {
  at: string;
  source: SourceName;
  key: string;
  label: string;
  change: "added" | "changed" | "removed";
  fields?: Array<{ name: string; before: string; after: string }>;
}

export interface DeltaStore {
  /** When each source last answered, and its error when it did not. */
  sources: Partial<Record<SourceName, { lastOk: string | null; failingSince: string | null; error: string | null }>>;
  records: Record<string, SnapshotRecord>;
  log: DeltaEntry[];
  lastAsked: string | null;
  /** When the last snapshot ran, scheduled or asked for. */
  lastSnapshot?: string | null;
}

const emptyStore = (): DeltaStore => ({ sources: {}, records: {}, log: [], lastAsked: null });

export function loadStore(dir: string): DeltaStore {
  const file = path.join(dir, "delta.json");
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as DeltaStore) : emptyStore();
}

export function saveStore(dir: string, store: DeltaStore): void {
  writeFileSync(path.join(dir, "delta.json"), JSON.stringify(store));
}

function flatten(value: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!value || typeof value !== "object") return out;
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (entry === null || ["string", "number", "boolean"].includes(typeof entry)) out[key] = String(entry);
    else if (!Array.isArray(entry) && typeof entry === "object") {
      for (const [inner, innerValue] of Object.entries(entry as Record<string, unknown>)) {
        if (innerValue === null || ["string", "number", "boolean"].includes(typeof innerValue)) out[`${key}.${inner}`] = String(innerValue);
      }
    } else if (Array.isArray(entry)) out[`${key}.length`] = String(entry.length);
  }
  return out;
}

// Text a source computes from the clock ("6 days 14 hours" left) changes every snapshot without
// anything happening; a snapshot that hashed it would report every open item every day.
const VOLATILE = new Set(["time_remaining"]);

function record(source: SourceName, label: string, value: unknown): SnapshotRecord {
  const raw = value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).filter(([key]) => !VOLATILE.has(key))) : value;
  return { source, label, hash: createHash("sha256").update(JSON.stringify(raw)).digest("hex").slice(0, 16), fields: flatten(raw) };
}

const str = (value: unknown, fallback = "") => (typeof value === "string" || typeof value === "number" ? String(value) : fallback);

/** Reads every source through its core, at `at`, as the agent's scheduled command would. */
export async function readSources(world: SemesterWorld, at: () => string, expired: (source: SourceName) => boolean): Promise<Record<SourceName, Record<string, SnapshotRecord> | Error>> {
  const out = {} as Record<SourceName, Record<string, SnapshotRecord> | Error>;

  out.moodle = await (async () => {
    const port = fakeMoodlePort(world, { at, expired: () => expired("moodle") }, { ApiError: MoodleClientCoreApiError as never, parseTodoItems: parseTodoItems as never, searchForumContent: searchForumContent as never });
    const gateway = createMoodleGateway(port as never);
    const records: Record<string, SnapshotRecord> = {};
    const courses = (await gateway.listCourses()) as Array<Record<string, unknown>>;
    for (const course of courses) {
      const courseId = Number(course.id);
      const unit = str(course.shortname ?? course.fullname, String(courseId));
      records[`moodle:course:${courseId}`] = record("moodle", `Moodle course ${unit}`, course);
      const activities = (await gateway.listActivities({ courseId })) as Array<Record<string, unknown>>;
      for (const activity of activities) {
        const id = str(activity.id ?? activity.cmid);
        const type = str(activity.modname ?? activity.type);
        const name = str(activity.name, id);
        const detail = type === "assign" || type === "quiz" ? await gateway.getActivity({ activityId: Number(id) }) : activity;
        records[`moodle:activity:${id}`] = record("moodle", `Moodle ${unit} ${type} "${name}"`, detail);
      }
      records[`moodle:grades:${courseId}`] = record("moodle", `Moodle ${unit} gradebook`, await gateway.getGrades({ courseId }));
      for (const forum of ((await gateway.listNewsForums?.(courseId)) ?? []) as Array<Record<string, unknown>>) {
        for (const discussion of ((await gateway.listThreads?.(Number(forum.id ?? forum.cmid))) ?? []) as Array<Record<string, unknown>>) {
          records[`moodle:news:${str(discussion.id ?? discussion.discussion)}`] = record("moodle", `Moodle ${unit} announcement "${str(discussion.name ?? discussion.subject)}"`, discussion);
        }
      }
    }
    return records;
  })().catch((error: unknown) => (error instanceof Error ? error : new Error(String(error))));

  out.edstem = await (async () => {
    const client = new EdClient({ token: "eval-token", apiBaseUrl: ED_API, fetch: fakeEdFetch(world, { at, expired: () => expired("edstem") }) });
    const records: Record<string, SnapshotRecord> = {};
    const user = await client.fetchUser({ fresh: true });
    for (const entry of user.courses) {
      const course = (entry as { course?: { id: number; code?: string } }).course ?? (entry as unknown as { id: number; code?: string });
      for (let offset = 0; ; offset += 100) {
        const threads = await client.fetchThreads(course.id, { fresh: true, limit: 100, offset, sort: "new" });
        for (const thread of threads) {
          const { answers: _answers, comments: _comments, document: _document, ...rest } = thread;
          records[`edstem:thread:${thread.id}`] = record("edstem", `Ed ${course.code ?? course.id} ${thread.type} #${thread.number} "${thread.title}"`, rest);
        }
        if (threads.length < 100) break;
      }
    }
    return records;
  })().catch((error: unknown) => (error instanceof Error ? error : new Error(String(error))));

  out.ontrack = await (async () => {
    const username = "srivera";
    const service = new OnTrackService(
      { current: { baseUrl: ONTRACK_BASE, username } },
      new OnTrackClient(new HttpClient({ baseUrl: ONTRACK_BASE, credentials: { username, accessToken: "eval-token" }, fetch: fakeOnTrackFetch(world, { at, expired: () => expired("ontrack") }) })),
      createClock(),
    );
    const records: Record<string, SnapshotRecord> = {};
    const projects = (await service.projects({ includeInactive: false })) as Array<Record<string, unknown>>;
    for (const project of projects) {
      const projectId = Number(project.id ?? project.project_id);
      const unit = str((project.unit as { code?: string } | undefined)?.code ?? project.unit_code, String(projectId));
      const tasks = (await service.tasks(projectId, { statuses: [] })) as Array<Record<string, unknown>>;
      const chats = (await service.chats(projectId, {})) as Array<Record<string, unknown>>;
      for (const task of tasks) {
        const abbrev = str(task.abbreviation ?? task.task ?? task.abbrev);
        const chat = chats.find((entry) => entry.task === abbrev);
        records[`ontrack:task:${projectId}:${abbrev}`] = record("ontrack", `OnTrack ${unit} task ${abbrev} "${str(task.name)}"`, { ...task, unread_comments: chat?.unread_comments ?? 0 });
      }
    }
    return records;
  })().catch((error: unknown) => (error instanceof Error ? error : new Error(String(error))));

  return out;
}

const clip = (value: string) => (value.length > 160 ? `${value.slice(0, 157)}...` : value);

/** Takes a snapshot at `now`, logs what differs from the last one and stores it. */
export async function snapshot(store: DeltaStore, world: SemesterWorld, now: string, expired: (source: SourceName) => boolean, options: { baseline?: boolean } = {}): Promise<DeltaEntry[]> {
  const read = await readSources(world, () => now, expired);
  const entries: DeltaEntry[] = [];
  for (const source of SOURCES) {
    const result = read[source];
    const status = store.sources[source] ?? { lastOk: null, failingSince: null, error: null };
    if (result instanceof Error) {
      // A signed-out source keeps its last snapshot; nothing is logged as removed.
      store.sources[source] = { ...status, failingSince: status.failingSince ?? now, error: result.message.slice(0, 160) };
      continue;
    }
    store.sources[source] = { lastOk: now, failingSince: null, error: null };
    const before = Object.fromEntries(Object.entries(store.records).filter(([, entry]) => entry.source === source));
    for (const [key, current] of Object.entries(result)) {
      const previous = before[key];
      if (!previous) entries.push({ at: now, source, key, label: current.label, change: "added" });
      else if (previous.hash !== current.hash) {
        const names = new Set([...Object.keys(previous.fields), ...Object.keys(current.fields)]);
        const fields = [...names].filter((name) => previous.fields[name] !== current.fields[name]).map((name) => ({ name, before: clip(previous.fields[name] ?? ""), after: clip(current.fields[name] ?? "") }));
        entries.push({ at: now, source, key, label: current.label, change: "changed", ...(fields.length ? { fields } : {}) });
      }
      store.records[key] = current;
    }
    for (const key of Object.keys(before)) {
      if (!(key in result)) {
        entries.push({ at: now, source, key, label: before[key]!.label, change: "removed" });
        delete store.records[key];
      }
    }
  }
  if (!options.baseline) store.log.push(...entries);
  store.lastSnapshot = now;
  return entries;
}
