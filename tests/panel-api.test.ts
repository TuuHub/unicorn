// The panel's JSON, over a whole made-up semester (scripts/seed), which is also what the local
// panel runs on.

import { beforeAll, describe, expect, it, vi } from "vitest";
import { seedSemester } from "../scripts/seed/seed";
import { buildPanelRuntime, defaultFetch } from "../src/index";
import { buildPanelBootstrap, servePanelSpa } from "../src/panel-api";
import { HttpStatusError } from "../src/plugins/http-error";
import { EdPlugin } from "../src/plugins/campus/ed-plugin";
import type { Env } from "../src/runtime/cycle";
import { ADMIN, get, ORIGIN, panelRuntime, post } from "./support/panel";
import { createTestDb } from "./support/sqlite-d1";

const NOW = new Date("2026-10-06T02:00:00.000Z");

let db: D1Database;
beforeAll(async () => {
  db = await createTestDb();
  await seedSemester(db, NOW);
});
const runtime = (over = {}) => panelRuntime(db, { now: () => NOW, ...over });

describe("what the panel opens with", () => {
  it("has every page's data", async () => {
    const boot = await buildPanelBootstrap(runtime());
    expect(boot.units.map((unit) => unit.code)).toContain("FIT2004");
    expect(boot.units.every((unit) => unit.shortName && unit.itemCount > 0)).toBe(true);
    expect(boot.deadlines.length).toBeGreaterThan(4);
    expect(boot.changes.length).toBeGreaterThan(0);
    expect(boot.grades.some((grade) => grade.grade)).toBe(true);
    expect(boot.me.sections.map((section) => section.name)).toEqual(expect.arrayContaining(["Preferences", "This week"]));
    expect(boot.meta).toMatchObject({ timezone: "Australia/Melbourne", doorUrl: `${ORIGIN}/mcp`, configuredSources: 3 });
  });

  it("lists deadlines of all three sites", async () => {
    const boot = await buildPanelBootstrap(runtime());
    const sources = new Set(boot.deadlines.map((item) => item.source));
    expect(sources).toContain("campus-moodle");
    expect(sources).toContain("campus-ontrack");
  });

  it("counts what is late and what is ahead the way the Overview shows it", async () => {
    const { meta, overview } = await buildPanelBootstrap(runtime());
    expect(meta.overdueCount).toBe(overview.overdue.length);
    expect(meta.upcomingCount).toBe(overview.overdue.length + overview.ahead.length);
    expect(overview.ahead.every((item) => Date.parse(item.dueAt!) >= NOW.getTime())).toBe(true);
    expect(overview.asks.length).toBeGreaterThan(0);
  });

  it("never carries the MCP token or the panel's own secret", async () => {
    const text = await (await get(runtime(), "/panel/api/bootstrap")).text();
    expect(text).not.toContain("mcp-secret");
    expect(text).not.toContain(ADMIN);
  });

  it("opens on an empty database too", async () => {
    const boot = await buildPanelBootstrap(panelRuntime(await createTestDb(), { now: () => NOW }));
    expect(boot).toMatchObject({ deadlines: [], units: [], me: { id: 0, updatedAt: null }, meta: { overdueCount: 0, upcomingCount: 0 } });
  });
});

describe("one unit", () => {
  it("groups its items by assignment, and says where one can be moved", async () => {
    const response = await get(runtime(), "/panel/api/unit/%46IT2004");
    const body = (await response.json()) as { unit: { code: string; sources: Array<{ id: string }> }; buckets: Array<{ bucket: string }>; targets: Array<{ label: string }> };
    expect(body.unit.code).toBe("FIT2004");
    expect(body.unit.sources.map((source) => source.id).sort()).toEqual(["campus-ed", "campus-moodle"]);
    expect(body.buckets.length).toBeGreaterThan(1);
    expect(body.targets.at(-1)!.label).toBe("General");
  });

  it("sends nothing again when nothing changed", async () => {
    const first = await get(runtime(), "/panel/api/unit/FIT2004");
    const again = await get(runtime(), "/panel/api/unit/FIT2004", { "if-none-match": first.headers.get("etag")! });
    expect(again.status).toBe(304);
  });

  it("answers 404 for a unit the student doesn't take", async () => {
    expect((await get(runtime(), "/panel/api/unit/ZZZ9999")).status).toBe(404);
  });
});

describe("one Ed thread", () => {
  const read = async (edThread?: Parameters<typeof runtime>[0]) => (await (await get(runtime(edThread), "/panel/api/ed/5001")).json()) as { view: { title: string } | null; problem: string | null };

  it("comes live from Ed", async () => {
    const thread = { thread: { id: 5001, number: 12, course_id: 100, user_id: 7, title: "Is Q3 graded on style?", category: "Assignments", document: "Asking.", answers: [], comments: [] }, users: [{ id: 7, name: "Sam", course_role: "student" }] };
    const { view, problem } = await read({ edThread: (id: number) => new EdPlugin({ token: "t", fetch: async () => Response.json(thread) }).thread(id) });
    expect(view!.title).toBe("Is Q3 graded on style?");
    expect(problem).toBeNull();
  });

  it("says why it can't be read", async () => {
    const failing = (error: Error) => ({ edThread: async () => Promise.reject(error) });
    expect((await read()).problem).toContain("Ed isn't connected");
    expect((await read(failing(new HttpStatusError(404, "gone")))).problem).toContain("deleted or made private");
    expect((await read(failing(new Error("offline")))).problem).toContain("Try again in a minute");
  });
});

it("searches everything that was synced", async () => {
  const { items } = (await (await get(runtime(), "/panel/api/search?q=assignment")).json()) as { items: Array<{ title: string; href: string | null }> };
  expect(items.length).toBeGreaterThan(0);
  expect((await (await get(runtime(), "/panel/api/search?q=")).json()) as object).toMatchObject({ items: [] });
});

it("gives a calendar app the deadlines", async () => {
  const response = await get(runtime(), "/panel/due.ics");
  expect(response.headers.get("content-type")).toContain("text/calendar");
  expect((await response.text()).match(/BEGIN:VEVENT/g)!.length).toBeGreaterThan(4);
});

it("shows the MCP token on Connect only, uncached", async () => {
  const response = await get(runtime(), "/panel/api/connect");
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toMatchObject({ doorUrl: `${ORIGIN}/mcp`, bearerToken: "mcp-secret", hooks: [], grants: [] });
});

it("files an item where the student moves it", async () => {
  const unit = async () => (await (await get(runtime(), "/panel/api/unit/FIT2004")).json()) as { buckets: Array<{ bucket: string; items: Array<{ source: string; itemId: string; kind: string }> }> };
  const general = "course/FIT2004/general";
  const item = (await unit()).buckets.find((group) => group.bucket !== general)!.items.find((entry) => entry.kind === "thread")!;
  expect(await (await post(runtime(), "/panel/label", { source: item.source, itemId: item.itemId, bucket: general })).json()).toMatchObject({ ok: true, bucket: general });
  expect((await unit()).buckets.find((group) => group.bucket === general)!.items.map((entry) => entry.itemId)).toContain(item.itemId);
  expect((await post(runtime(), "/panel/label", { source: item.source, itemId: item.itemId, bucket: "course/ZZZ9999/general" })).status).toBe(400);
});

describe("a write", () => {
  it("needs the panel's own origin and a form token", async () => {
    const layout = JSON.stringify([{ id: "due", size: "l" }]);
    expect((await post(runtime(), "/panel/board", { layout }, { origin: "https://evil.example" })).status).toBe(403);
    expect((await post(runtime(), "/panel/board", { layout }, { csrf: "wrong" })).status).toBe(403);
    expect((await post(runtime(), "/panel/board", { layout })).status).toBe(200);
  });

  it("does nothing at an address of the old panel", async () => {
    for (const path of ["/panel/memory/notes", "/panel/plans/toggle", "/panel/briefs/ack", "/panel/playbooks"]) expect((await post(runtime(), path, {})).status).toBe(404);
  });
});

describe("the page itself", () => {
  const html = "<!doctype html><html><head><title>unicorn</title><script src=\"/app.js\"></script></head><body></body></html>";
  const assets = {
    fetch: async (request: Request) => {
      const path = new URL(request.url).pathname;
      return path === "/panel/index.html" || path === "/panel/due/index.html" ? new Response(html, { headers: { etag: '"1"' } }) : new Response(null, { status: 404 });
    },
  } as unknown as Fetcher;

  it("carries its data ahead of its scripts, where nothing in it can end the script tag", async () => {
    const spiked = await createTestDb();
    await seedSemester(spiked, NOW);
    await spiked.prepare("UPDATE items SET title = '</script><script>alert(1)</script>' WHERE item_id IN (SELECT item_id FROM items WHERE kind = 'assessment')").run();
    const page = await servePanelSpa(assets, panelRuntime(spiked, { now: () => NOW }), new URL(`${ORIGIN}/panel/due/`));
    const text = await page!.text();
    expect(text).not.toContain("<script>alert(1)");
    expect(text.indexOf("__unicorn_boot")).toBeLessThan(text.indexOf("/app.js"));
    const boot = JSON.parse(text.match(/<script id="__unicorn_boot" type="application\/json">(.*?)<\/script>/s)![1]!);
    expect(boot.deadlines[0].title).toBe("</script><script>alert(1)</script>");
    expect(page!.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
  });

  function env(over: Partial<Record<keyof Env | "ASSETS", unknown>> = {}): Env {
    return {
      DB: db,
      ADMIN_TOKEN: ADMIN,
      MCP_TOKEN: "mcp-secret",
      ASSETS: assets,
      SCHEDULER: { idFromName: () => ({}), get: () => ({ fetch: async () => Response.json({ scheduled: true }) }) },
      ...over,
    } as unknown as Env;
  }
  const signedIn = { headers: { authorization: `Basic ${btoa(`unicorn:${ADMIN}`)}` } };
  const open = (path: string, over = {}) => defaultFetch(new Request(`${ORIGIN}${path}`, signedIn), env(over), { waitUntil: vi.fn() } as unknown as ExecutionContext);

  it("needs a sign-in", async () => {
    const response = await defaultFetch(new Request(`${ORIGIN}/panel`), env(), {} as ExecutionContext);
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toContain("/login");
    expect((await open("/panel/")).status).toBe(200);
  });

  it.each([
    ["/panel/units/FIT2004", "/panel/units/?code=FIT2004"],
    ["/panel/ed/5001", "/panel/ed/?id=5001"],
    ["/panel/changes", "/panel"],
    ["/panel/briefs/", "/panel"],
    ["/panel/memory", "/panel/me/"],
    ["/panel/plans", "/panel/me/"],
    ["/panel/playbooks", "/panel/connect/"],
  ])("sends the old address %s to %s", async (from, to) => {
    const response = await open(from);
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(`${ORIGIN}${to}`);
  });

  it("says what is missing when the panel was not built", async () => {
    const response = await open("/panel/", { ASSETS: undefined });
    expect(response.status).toBe(503);
    expect(await response.text()).toContain("npx @tuuhub/unicorn setup");
  });

  it("opens with the settings the student saved", async () => {
    // One bad column in the statements read with them once sent every setting back to its default.
    const saved = await createTestDb();
    await saved
      .prepare("INSERT INTO settings (key, value_json, updated_at) VALUES ('app', ?, ?)")
      .bind(JSON.stringify({ timezone: "Asia/Shanghai", gradeScale: "percent", askClient: "gemini" }), NOW.toISOString())
      .run();
    expect(await buildPanelRuntime(env({ DB: saved }), undefined, ORIGIN, "/panel/api/bootstrap")).toMatchObject({ timezone: "Asia/Shanghai", gradeScale: "percent", askClient: "gemini", schedulerRunning: true });
  });
});
