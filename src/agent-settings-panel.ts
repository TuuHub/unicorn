// ADR-0060 sections for what the Overview keeps beside its board: the semester's weeks, the class
// timetable, and each widget's options. Notes stay out: they are the student's own scratchpad and
// are never shown to an agent.

import { z } from "zod";

import { SettingsError, type SettingsSection } from "./agent-settings";
import { cleanBreaks, loadWidgetState, mondayOf, resolveTerm, saveWidgetState, type TermBreak, type TermSettings } from "./panel-widgets";
import type { SettingsRepository } from "./settings";
import { feedUrl, fetchFeed, importText, loadTimetable, saveTimetable, TimetableError, type TimetableClass } from "./timetable";

type Values = Record<string, unknown>;

export interface PanelSectionDeps {
  db: D1Database;
  settings: SettingsRepository;
  now: () => Date;
  fetch: typeof fetch;
}

export function panelSections(deps: PanelSectionDeps): SettingsSection[] {
  return [termSection(deps), timetableSection(deps), widgetOptionsSection(deps)];
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

function termSection(deps: PanelSectionDeps): SettingsSection {
  const orNull = <T extends z.ZodTypeAny>(schema: T) => schema.nullable().optional();
  return {
    id: "term",
    title: "The semester's weeks, for the Week widget and the calendar",
    fields: [
      { key: "start", type: "YYYY-MM-DD or null", about: "Monday of teaching week 1. null works it out from the timetable, then Moodle." },
      { key: "weeks", type: "integer 1–26 or null", about: "Teaching weeks, not counting breaks. null: from the timetable, else 12." },
      { key: "breaks", type: "[{after, weeks}] or null", about: "Mid-semester breaks: after teaching week `after`, lasting 1 or 2 weeks; at most two. [] means none; null works it out." },
      { key: "swotWeeks", type: "integer 0–3 or null", about: "SWOT vacation before exams. null: 1." },
      { key: "examWeeks", type: "integer 0–4 or null", about: "Exam period. null: 3." },
      { key: "shown", type: "object", about: "What the panel shows now, with `source` saying who set week 1 (you, timetable, moodle).", readOnly: true },
    ],
    async read() {
      const [state, timetable, settings] = await Promise.all([loadWidgetState(deps.db), loadTimetable(deps.db), deps.settings.get()]);
      const view = await resolveTerm(deps.db, state, timetable, settings.timezone, deps.now(), null);
      const { set: _set, name: _name, ...shown } = view;
      return { ...state.term, shown };
    },
    patch: z.strictObject({
      start: orNull(z.string().regex(DAY, "must be YYYY-MM-DD")),
      weeks: orNull(z.number().int().min(1).max(26)),
      breaks: orNull(z.array(z.strictObject({ after: z.number().int().min(1), weeks: z.number().int().min(1).max(2) })).max(2)),
      swotWeeks: orNull(z.number().int().min(0).max(3)),
      examWeeks: orNull(z.number().int().min(0).max(4)),
    }),
    merge(current, patch) {
      const next: Values = { ...current, ...patch };
      const warnings: string[] = [];
      if (typeof patch.start === "string") {
        if (!Number.isFinite(Date.parse(`${patch.start}T00:00:00Z`))) throw new SettingsError("invalid_change", ["start: not a real date."]);
        const monday = mondayOf(patch.start);
        if (monday !== patch.start) warnings.push(`Week 1 starts on a Monday, so ${patch.start} becomes ${monday}.`);
        next.start = monday;
      }
      if (Array.isArray(next.breaks)) {
        const given = next.breaks as TermBreak[];
        const weeks = (next.weeks as number | null) ?? ((current.shown as { weeks?: number } | undefined)?.weeks ?? 12);
        const kept = cleanBreaks(given, weeks);
        if (kept.length !== given.length) throw new SettingsError("invalid_change", [`breaks: each must start after a different teaching week between 1 and ${weeks - 1}.`]);
        next.breaks = kept;
      }
      return { next, warnings };
    },
    async write(next) {
      const state = await loadWidgetState(deps.db);
      const term: TermSettings = {
        start: (next.start as string | null) ?? null,
        weeks: (next.weeks as number | null) ?? null,
        breaks: (next.breaks as TermBreak[] | null) ?? null,
        swotWeeks: (next.swotWeeks as number | null) ?? null,
        examWeeks: (next.examWeeks as number | null) ?? null,
      };
      await saveWidgetState(deps.db, { ...state, term }, deps.now());
    },
  };
}

// The feed link carries a private token, so it never comes back out: an agent sees its host and a
// short fingerprint, enough to tell two links apart in a plan.
const FEED = Symbol("feed");

async function fingerprint(url: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(url));
  return [...new Uint8Array(digest)]
    .slice(0, 2)
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

async function linkLabel(url: string): Promise<string> {
  return `${new URL(url).host} #${await fingerprint(url)}`;
}

function timetableSection(deps: PanelSectionDeps): SettingsSection {
  return {
    id: "timetable",
    title: "The class timetable behind the Classes widget",
    fields: [
      {
        key: "link",
        type: "calendar link (https:// or webcal://) or null",
        about:
          "The timetable's 'subscribe' link (Allocate+ and most uni timetables have one). unicorn fetches it now and twice a day after. null removes the timetable. The link is private: it is never shown back, only its host. Only take it if the student offers it; an .ics file is imported on the panel.",
      },
      { key: "from", type: "string", about: "Where the classes came from.", readOnly: true },
      { key: "classes", type: "integer", about: "Classes imported.", readOnly: true },
      { key: "importedAt", type: "time", about: "", readOnly: true },
    ],
    async read() {
      const state = await loadTimetable(deps.db);
      if (!state) return { link: null, from: null, classes: 0, importedAt: null };
      const link = state.source.kind === "url" ? await linkLabel(state.source.url) : null;
      const from = state.source.kind === "url" ? "link" : state.source.kind === "file" ? `file ${state.source.name}` : "demo";
      return { link, from, classes: state.classes.length, importedAt: state.importedAt };
    },
    patch: z.strictObject({ link: z.string().trim().min(1).max(2000).nullable().optional() }),
    async merge(current, patch) {
      if (patch.link === undefined) return { next: current, warnings: [] };
      if (patch.link === null) {
        return { next: { ...current, link: null, from: null, classes: 0, importedAt: null }, warnings: current.classes ? ["The Classes widget empties until a timetable is imported again."] : [] };
      }
      const settings = await deps.settings.get();
      let classes: TimetableClass[];
      let url: URL;
      try {
        url = feedUrl(patch.link as string);
        classes = importText(await fetchFeed(url, deps.fetch), settings.timezone, deps.now());
      } catch (error) {
        if (error instanceof TimetableError) throw new SettingsError("invalid_change", [`link: ${error.message}`]);
        throw error;
      }
      const next: Values = { ...current, link: await linkLabel(url.toString()), from: "link", classes: classes.length, importedAt: current.importedAt };
      Object.defineProperty(next, FEED, { value: { url: url.toString(), classes }, enumerable: false });
      const warnings = current.from && current.from !== "link" ? [`It replaces the timetable imported from ${current.from}.`] : [];
      return { next, warnings };
    },
    async write(next) {
      const feed = (next as { [FEED]?: { url: string; classes: TimetableClass[] } })[FEED];
      const now = deps.now();
      if (next.link === null) await saveTimetable(deps.db, null, now);
      else if (feed) await saveTimetable(deps.db, { source: { kind: "url", url: feed.url }, importedAt: now.toISOString(), classes: feed.classes }, now);
    },
  };
}

// Each widget's options, as the panel's widgets read them (web/src/components/overview). The
// defaults here must match the panel's; a test keeps the two lists of keys in step.
export const WIDGET_OPTIONS = {
  clock: {
    face: { type: z.enum(["analog", "digital"]), default: "analog", about: "analog or digital" },
    hour12: { type: z.boolean(), default: true, about: "12-hour time; false for 24-hour" },
    seconds: { type: z.boolean(), default: false, about: "show seconds" },
    studyZone: { type: z.boolean(), default: true, about: "also show the time where they study when the device is elsewhere" },
  },
  focus: {
    breakMin: { type: z.union([z.literal(5), z.literal(10), z.literal(15)]), default: 5, about: "break length in minutes: 5, 10 or 15" },
    autoBreak: { type: z.boolean(), default: false, about: "start breaks by themselves" },
    goal: { type: z.union([z.literal(0), z.literal(4), z.literal(6), z.literal(8)]), default: 0, about: "focus sessions a day: 0 (off), 4, 6 or 8" },
  },
  calendar: {
    weekStart: { type: z.enum(["mon", "sun"]), default: "mon", about: "first day of the week" },
    weekNumbers: { type: z.boolean(), default: true, about: "a column of semester week numbers" },
    classes: { type: z.boolean(), default: true, about: "classes under the selected day" },
  },
  classes: {
    skipAhead: { type: z.boolean(), default: true, about: "show the next day once today's classes are over" },
    rooms: { type: z.boolean(), default: true, about: "show rooms" },
    ends: { type: z.boolean(), default: true, about: "show end times" },
  },
} as const;

type OptionWidget = keyof typeof WIDGET_OPTIONS;

function widgetOptionsSection(deps: PanelSectionDeps): SettingsSection {
  const widgets = Object.keys(WIDGET_OPTIONS) as OptionWidget[];
  const defaults = (id: OptionWidget) => Object.fromEntries(Object.entries(WIDGET_OPTIONS[id]).map(([key, option]) => [key, option.default]));
  return {
    id: "widgets",
    title: "Options of the Overview's widgets",
    fields: widgets.flatMap((id) => Object.entries(WIDGET_OPTIONS[id]).map(([key, option]) => ({ key: `${id}.${key}`, type: describeType(option.default), about: option.about }))),
    async read() {
      const state = await loadWidgetState(deps.db);
      return Object.fromEntries(widgets.map((id) => [id, { ...defaults(id), ...pick(state.prefs[id] ?? {}, Object.keys(WIDGET_OPTIONS[id])) }]));
    },
    patch: z.strictObject(
      Object.fromEntries(
        widgets.map((id) => [id, z.strictObject(Object.fromEntries(Object.entries(WIDGET_OPTIONS[id]).map(([key, option]) => [key, option.type.optional()]))).optional()]),
      ),
    ) as unknown as z.ZodType<Values>,
    merge(current, patch) {
      const next: Values = structuredClone(current);
      for (const [id, change] of Object.entries(patch)) {
        if (change) next[id] = { ...(next[id] as Values), ...(change as Values) };
      }
      return { next, warnings: [] };
    },
    async write(next) {
      const state = await loadWidgetState(deps.db);
      const prefs = { ...state.prefs };
      for (const id of widgets) {
        // Only what differs from the default is stored, as the panel does.
        const base = defaults(id);
        const changed = Object.fromEntries(Object.entries(next[id] as Values).filter(([key, value]) => base[key] !== value)) as Record<string, string | number | boolean>;
        if (Object.keys(changed).length) prefs[id] = changed;
        else delete prefs[id];
      }
      await saveWidgetState(deps.db, { ...state, prefs }, deps.now());
    },
  };
}

function describeType(value: unknown): string {
  return typeof value === "boolean" ? "boolean" : typeof value === "number" ? "number" : "string";
}

function pick(values: Record<string, unknown>, keys: string[]): Values {
  return Object.fromEntries(Object.entries(values).filter(([key]) => keys.includes(key)));
}
