import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { builtinSections, SettingsRegistry } from "../src/agent-settings";
import { WIDGET_OPTIONS } from "../src/agent-settings-panel";
import { NotificationStore } from "../src/notify/store";
import { loadWidgetState } from "../src/panel-widgets";
import { D1SettingsRepository, isValidTimeZone } from "../src/settings";
import { loadTimetable } from "../src/timetable";
import { createTestDb } from "./support/sqlite-d1";

const NOW = new Date("2026-08-20T00:00:00.000Z");
const ICS = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "BEGIN:VEVENT",
  "UID:fit2004-lec",
  "SUMMARY:FIT2004 Lecture 01",
  "DTSTART:20260728T000000Z",
  "DTEND:20260728T015000Z",
  "RRULE:FREQ=WEEKLY;COUNT=12",
  "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");

async function setup(feed: (url: string) => Response = () => new Response(ICS)) {
  const db = await createTestDb();
  const settings = new D1SettingsRepository(db);
  const fetched: string[] = [];
  const fetcher = (async (input: RequestInfo | URL) => {
    fetched.push(String(input));
    return feed(String(input));
  }) as typeof fetch;
  const registry = new SettingsRegistry(
    builtinSections({ db, settings, isValidTimeZone, notifications: new NotificationStore(db, "admin-secret"), sourceStates: async () => [], now: () => NOW, fetch: fetcher }),
  );
  const save = async (changes: Record<string, Record<string, unknown>>) => {
    const plan = await registry.apply(changes);
    return registry.apply(changes, plan.token);
  };
  return { db, registry, fetched, save };
}

describe("panel settings for agents (ADR-0060)", () => {
  it("lists the panel sections after the built-in ones", async () => {
    const { registry } = await setup();
    expect(registry.ids()).toEqual(["general", "sources", "gmail", "notifications", "overview", "dreams", "term", "timetable", "widgets"]);
  });

  it("sets the semester's weeks and breaks, moving week 1 to its Monday", async () => {
    const { registry, db, save } = await setup();
    const changes = { term: { start: "2026-07-29", weeks: 12, breaks: [{ after: 9, weeks: 1 }], examWeeks: 2 } };
    const plan = await registry.apply(changes);
    expect(plan.warnings[0]).toContain("becomes 2026-07-27");
    expect(plan.changes.map((c) => c.setting)).toEqual(["term.start", "term.weeks", "term.breaks", "term.examWeeks"]);
    await save(changes);
    expect((await loadWidgetState(db)).term).toEqual({ start: "2026-07-27", weeks: 12, breaks: [{ after: 9, weeks: 1 }], swotWeeks: null, examWeeks: 2 });
    const shown = (await registry.read(["term"])).term!.shown as { source: string; start: string };
    expect(shown).toMatchObject({ source: "you", start: "2026-07-27" });
  });

  it("refuses a break outside the teaching weeks", async () => {
    const { registry } = await setup();
    await expect(registry.plan({ term: { weeks: 12, breaks: [{ after: 12, weeks: 1 }] } })).rejects.toThrow(/term\.breaks/);
  });

  it("imports a timetable link, checked before it is saved, and never shows the link back", async () => {
    const { registry, db, fetched, save } = await setup();
    const link = "webcal://my-timetable.example.edu/feed/secret-token.ics";
    const plan = await registry.apply({ timetable: { link } });
    expect(fetched).toEqual(["https://my-timetable.example.edu/feed/secret-token.ics"]);
    expect(JSON.stringify(plan)).not.toContain("secret-token");
    expect(plan.changes).toContainEqual({ setting: "timetable.classes", from: 0, to: 12 });
    expect((await loadTimetable(db))).toBeNull();
    await save({ timetable: { link } });
    const saved = await loadTimetable(db);
    expect(saved?.source).toEqual({ kind: "url", url: "https://my-timetable.example.edu/feed/secret-token.ics" });
    const read = (await registry.read(["timetable"])).timetable!;
    expect(read.link).toMatch(/^my-timetable\.example\.edu #[0-9a-f]{4}$/);
    expect(JSON.stringify(read)).not.toContain("secret-token");

    await save({ timetable: { link: null } });
    expect(await loadTimetable(db)).toBeNull();
  });

  it("says why a timetable link did not work", async () => {
    const { registry } = await setup(() => new Response("nope", { status: 404 }));
    await expect(registry.plan({ timetable: { link: "https://x.example.edu/a.ics" } })).rejects.toThrow(/timetable\.link: The link answered with an error \(404\)/);
    await expect(registry.plan({ timetable: { link: "http://x.example.edu/a.ics" } })).rejects.toThrow(/https:\/\//);
  });

  it("changes widget options and stores only what differs from the default, as the panel does", async () => {
    const { registry, db, save } = await setup();
    expect((await registry.read(["widgets"])).widgets!.clock).toEqual({ face: "analog", hour12: true, seconds: false, studyZone: true });
    await save({ widgets: { clock: { hour12: false, seconds: true }, focus: { breakMin: 10 } } });
    expect((await loadWidgetState(db)).prefs).toEqual({ clock: { hour12: false, seconds: true }, focus: { breakMin: 10 } });
    await expect(registry.plan({ widgets: { focus: { breakMin: 7 } } })).rejects.toThrow(/widgets\.focus\.breakMin/);
    await save({ widgets: { clock: { hour12: true, seconds: false } } });
    expect((await loadWidgetState(db)).prefs).toEqual({ focus: { breakMin: 10 } });
  });

  it("knows the same options and defaults as the panel's widgets", () => {
    const files: Record<string, string> = {
      clock: "web/src/components/overview/ClockWidget.tsx",
      focus: "web/src/components/overview/FocusWidget.tsx",
      calendar: "web/src/components/overview/SmallWidgets.tsx",
      classes: "web/src/components/overview/ClassesWidget.tsx",
    };
    for (const [id, file] of Object.entries(files)) {
      const source = readFileSync(file, "utf8");
      const match = source.match(new RegExp(`usePrefs\\("${id}", (\\w+)\\)`));
      expect(match, id).toBeTruthy();
      const literal = source.match(new RegExp(`const ${match![1]}: \\w+ = (\\{[^}]*\\})`))![1]!;
      const defaults = JSON.parse(literal.replace(/(\w+):/g, '"$1":'));
      const ours = Object.fromEntries(Object.entries(WIDGET_OPTIONS[id as keyof typeof WIDGET_OPTIONS]).map(([key, option]) => [key, option.default]));
      expect(ours, id).toEqual(defaults);
    }
  });
});
