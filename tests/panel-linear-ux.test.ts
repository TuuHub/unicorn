import { describe, expect, it } from "vitest";
import { D1ActivityLog } from "../src/activity";
import { D1BriefStore } from "../src/briefs";
import { seedDemo } from "../src/demo/seed";
import { D1DoorRepository } from "../src/mcp/door-repository";
import { D1MemoryStore } from "../src/memory";
import { NotificationStore } from "../src/notify/store";
import { handlePanel, type PanelRuntime } from "../src/panel";
import { servePanelSpa } from "../src/panel-api";
import { computeCsrfToken } from "../src/settings";
import { listChecklistItems } from "../src/widgets/checklist.js";
import { createTestDb } from "./support/sqlite-d1";

const ORIGIN = "https://unicorn-demo.example";
const ADMIN_TOKEN = "demo-secret-token-for-linear-ux-tests";
const NOW = new Date("2026-10-15T01:00:00.000Z");

async function createDemoRuntime(): Promise<{ runtime: PanelRuntime; db: D1Database; csrf: string; pending: Promise<unknown>[] }> {
  const db = await createTestDb();
  await seedDemo(db, NOW);
  const pending: Promise<unknown>[] = [];
  const runtime: PanelRuntime = {
    db,
    demo: true,
    hosted: false,
    adminToken: ADMIN_TOKEN,
    memory: new D1MemoryStore(db, () => NOW),
    activity: new D1ActivityLog(db),
    briefs: new D1BriefStore(db),
    repo: new D1DoorRepository(db),
    timezone: "Australia/Melbourne",
    gradeScale: "monash",
    lastCycle: { at: NOW.toISOString(), byPlugin: {} },
    itemCounts: { "campus-moodle": 30, "campus-ed": 25 },
    configuredSources: 2,
    schedulerRunning: true,
    doorUrl: `${ORIGIN}/mcp`,
    bearerToken: null,
    bearerLabel: "MCP_TOKEN",
    grants: [],
    now: () => NOW,
    waitUntil: (promise) => {
      pending.push(promise);
    },
  };
  const csrf = await computeCsrfToken(ADMIN_TOKEN);
  return { runtime, db, csrf, pending };
}

function postForm(path: string, fields: Record<string, string | string[]>, ajax = true): Request {
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(fields)) {
    if (Array.isArray(v)) v.forEach((item) => body.append(k, item));
    else body.set(k, v);
  }
  const headers: Record<string, string> = {
    origin: ORIGIN,
    "content-type": "application/x-www-form-urlencoded",
  };
  if (ajax) {
    headers["x-unicorn-ajax"] = "1";
    headers.accept = "application/json";
  }
  return new Request(`${ORIGIN}${path}`, { method: "POST", headers, body: body.toString() });
}

describe("Linear-grade panel UX & APIs", () => {
  it("returns compact JSON fragments for X-Unicorn-Fragment: 1 with ETag 304 and Vary header", async () => {
    const { runtime } = await createDemoRuntime();
    const fullRes = await handlePanel(new Request(`${ORIGIN}/panel/plans`), runtime);
    expect(fullRes.status).toBe(200);
    const fullHtml = await fullRes.text();
    expect(fullHtml).toContain('data-preload="1"');
    expect(fullHtml).toContain('data-has-shell="1"');
    expect(fullHtml).toContain("<div hidden data-plans-state>");
    expect(fullHtml).toContain("__ASK_ENC__");

    const fragRes = await handlePanel(new Request(`${ORIGIN}/panel/plans`, { headers: { "x-unicorn-fragment": "1" } }), runtime);
    expect(fragRes.status).toBe(200);
    expect(fragRes.headers.get("content-type")).toContain("application/json");
    expect(fragRes.headers.get("vary")).toContain("X-Unicorn-Fragment");
    expect(fragRes.headers.get("content-security-policy")).toContain("worker-src 'self'");
    const etag = fragRes.headers.get("etag");
    expect(etag).toMatch(/^W\/"[0-9a-f]{32}"$/);

    const frag = (await fragRes.json()) as { title: string; active: string; mainClass: string; innerHtml: string };
    expect(frag.title).toContain("plans");
    expect(frag.active).toBe("/panel/plans");
    expect(frag.mainClass).toContain("main");
    expect(frag.innerHtml).not.toContain("<style>");
    expect(frag.innerHtml).not.toContain("<aside");
    expect(frag.innerHtml).not.toContain("<script data-shell>");
    expect(frag.innerHtml).not.toContain('type="speculationrules"');
    expect(frag.innerHtml.length).toBeLessThan(fullHtml.length);

    const res304 = await handlePanel(
      new Request(`${ORIGIN}/panel/plans`, { headers: { "x-unicorn-fragment": "1", "if-none-match": etag! } }),
      runtime,
    );
    expect(res304.status).toBe(304);
  });

  it("bundles all core fragments and command palette index in GET /panel/api/preload without /panel/connect or side-effects", async () => {
    const { runtime, db } = await createDemoRuntime();
    const res = await handlePanel(new Request(`${ORIGIN}/panel/api/preload`), runtime);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");

    const data = (await res.json()) as {
      sessionScope: string;
      fragments: Record<string, { title: string; active: string; mainClass: string; innerHtml: string }>;
      palette: { units: unknown[]; plans: unknown[]; deadlines: unknown[]; briefs: unknown[] };
    };
    const routes = Object.keys(data.fragments);
    expect(routes).toEqual(
      expect.arrayContaining([
        "/panel",
        "/panel/changes",
        "/panel/due",
        "/panel/grades",
        "/panel/units",
        "/panel/briefs",
        "/panel/plans",
        "/panel/activity",
        "/panel/memory",
        "/panel/playbooks",
        "/panel/notifications",
      ]),
    );
    expect(routes).not.toContain("/panel/connect");
    expect(data.palette.units.length).toBeGreaterThanOrEqual(4);
    expect(data.palette.plans.length).toBeGreaterThanOrEqual(1);
    expect(data.palette.deadlines.length).toBeGreaterThanOrEqual(1);

    // Preload must be read-only and never write notifications panelUrl.
    const prefs = await new NotificationStore(db, ADMIN_TOKEN).prefs();
    expect(prefs.panelUrl).toBeNull();
  });

  it("supports live JSON search on /panel/api/search and /panel/api/memory-search", async () => {
    const { runtime } = await createDemoRuntime();
    const searchRes = await handlePanel(new Request(`${ORIGIN}/panel/api/search?q=FIT2004`), runtime);
    expect(searchRes.status).toBe(200);
    const search = (await searchRes.json()) as { ok: boolean; count: number; items: unknown[]; html: string };
    expect(search.ok).toBe(true);
    expect(search.count).toBeGreaterThan(0);
    expect(search.items.length).toBeGreaterThan(0);
    expect(search.count).toBeGreaterThanOrEqual(search.items.length);
    expect(search.html).toContain("FIT2004");

    const memRes = await handlePanel(new Request(`${ORIGIN}/panel/api/memory-search?q=Thursdays`), runtime);
    expect(memRes.status).toBe(200);
    const mem = (await memRes.json()) as { ok: boolean; count: number; html: string };
    expect(mem.ok).toBe(true);
    expect(mem.count).toBeGreaterThan(0);
    expect(mem.html).toContain("Thursdays");
  });

  it("handles rapid sequential AJAX plan toggles cleanly with updated revisions and zero redirects", async () => {
    const { runtime, db, csrf, pending } = await createDemoRuntime();
    const plan = await db
      .prepare("SELECT kind, subject, content, updated_at FROM plans WHERE kind = 'weekly' ORDER BY updated_at DESC LIMIT 1")
      .first<{ kind: string; subject: string; content: string; updated_at: string }>();
    expect(plan).not.toBeNull();

    // Find two checklist lines in the seeded plan using the real checklist parser (0-based lines)
    const items = listChecklistItems(plan!.content).slice(0, 2);
    expect(items.length).toBe(2);

    // Toggle 1
    const first = items[0]!;
    const want1 = first.checked ? "0" : "1";
    const r1 = await handlePanel(
      postForm("/panel/plans/toggle", {
        csrf,
        kind: plan!.kind,
        subject: plan!.subject,
        line: String(first.line),
        text: first.text,
        checked: want1,
        expectedUpdatedAt: plan!.updated_at,
      }),
      runtime,
    );
    expect(r1.status).toBe(200);
    const d1 = (await r1.json()) as { ok: boolean; updatedAt: string; done: number; total: number };
    expect(d1.ok).toBe(true);
    expect(d1.updatedAt).toBeTruthy();

    // Toggle 2 chained with d1.updatedAt
    const second = items[1]!;
    const want2 = second.checked ? "0" : "1";
    const r2 = await handlePanel(
      postForm("/panel/plans/toggle", {
        csrf,
        kind: plan!.kind,
        subject: plan!.subject,
        line: String(second.line),
        text: second.text,
        checked: want2,
        expectedUpdatedAt: d1.updatedAt,
      }),
      runtime,
    );
    expect(r2.status).toBe(200);
    const d2 = (await r2.json()) as { ok: boolean; updatedAt: string; done: number; total: number };
    expect(d2.ok).toBe(true);
    expect(d2.total).toBe(d1.total);

    // Coalesced batch toggle reverts both items in a single D1 CAS write
    const rBatch = await handlePanel(
      postForm("/panel/plans/toggle", {
        csrf,
        kind: plan!.kind,
        subject: plan!.subject,
        expectedUpdatedAt: d2.updatedAt,
        batch: JSON.stringify([
          { line: first.line, text: first.text, checked: first.checked },
          { line: second.line, text: second.text, checked: second.checked },
        ]),
      }),
      runtime,
    );
    expect(rBatch.status).toBe(200);
    const dBatch = (await rBatch.json()) as { ok: boolean; count: number; total: number };
    expect(dBatch.ok).toBe(true);
    expect(dBatch.count).toBe(2);
    await Promise.all(pending);
  });

  it("supports AJAX JSON mutations for Briefs, Memory, Board, Units move, and Notifications", async () => {
    const { runtime, db, csrf } = await createDemoRuntime();

    // Briefs read + unread
    const brief = (await runtime.briefs.list({ unreadOnly: false, limit: 1 }))[0]!;
    const brRead = await handlePanel(postForm("/panel/briefs/read", { csrf, id: brief.id }), runtime);
    expect(brRead.status).toBe(200);
    expect((await brRead.json()) as { ok: boolean }).toMatchObject({ ok: true });
    const brUnread = await handlePanel(postForm("/panel/briefs/unread", { csrf, id: brief.id }), runtime);
    expect(brUnread.status).toBe(200);
    expect((await brUnread.json()) as { ok: boolean }).toMatchObject({ ok: true });

    // Memory add -> returns reconciled storesHtml + sideHtml
    const memAdd = await handlePanel(postForm("/panel/memory/notes", { csrf, op: "add", content: "Prefer Linear-speed UI interactions" }), runtime);
    expect(memAdd.status).toBe(200);
    const memData = (await memAdd.json()) as { ok: boolean; storesHtml: string; sideHtml: string; total: number };
    expect(memData.ok).toBe(true);
    expect(memData.storesHtml).toContain("Prefer Linear-speed UI interactions");
    expect(memData.sideHtml).toContain("Recent memory changes");
    expect(memData.total).toBeGreaterThan(0);

    // Overview board save & reset
    const boardSave = await handlePanel(
      postForm("/panel/board", { csrf, layout: JSON.stringify([{ id: "plan", size: "m" }, { id: "due", size: "s" }]) }),
      runtime,
    );
    expect(boardSave.status).toBe(200);
    expect((await boardSave.json()) as { ok: boolean; reset: boolean }).toMatchObject({ ok: true, reset: false });
    const boardReset = await handlePanel(postForm("/panel/board", { csrf, reset: "1" }), runtime);
    expect(boardReset.status).toBe(200);
    expect((await boardReset.json()) as { ok: boolean; reset: boolean }).toMatchObject({ ok: true, reset: true });

    // Unit bucket move
    const item = await db
      .prepare("SELECT source, item_id, course FROM items WHERE course IS NOT NULL LIMIT 1")
      .first<{ source: string; item_id: string; course: string }>();
    const mv = await handlePanel(
      postForm("/panel/label", { csrf, source: item!.source, itemId: item!.item_id, code: item!.course, bucket: `course/${item!.course}/general` }),
      runtime,
    );
    expect(mv.status).toBe(200);
    expect((await mv.json()) as { ok: boolean; moved: number }).toMatchObject({ ok: true, moved: 1 });

    // Notifications prefs
    const notif = await handlePanel(
      postForm("/panel/notifications/prefs", { csrf, digest: "on", remindHours: ["24", "6"] }),
      runtime,
    );
    expect(notif.status).toBe(200);
    expect((await notif.json()) as { ok: boolean; saved: string }).toMatchObject({ ok: true, saved: "prefs" });
  });

  it("deduplicates SVG logos via MARKS_SPRITE and keeps every inline <script> syntactically valid across all views", async () => {
    const { runtime } = await createDemoRuntime();
    const routes = [
      "/panel",
      "/panel/changes",
      "/panel/due",
      "/panel/grades",
      "/panel/units",
      "/panel/units/FIT2004",
      "/panel/briefs",
      "/panel/plans",
      "/panel/activity",
      "/panel/memory",
      "/panel/playbooks",
      "/panel/notifications",
      "/panel/search?q=FIT2004",
      "/panel/connect",
    ];
    for (const route of routes) {
      const res = await handlePanel(new Request(`${ORIGIN}${route}`), runtime);
      expect(res.status, route).toBe(200);
      const html = await res.text();
      // Every inline <script> parses cleanly
      for (const [, attrs, body] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
        if (/type=["']speculationrules["']/i.test(attrs ?? "")) {
          expect(() => JSON.parse(body ?? ""), route).not.toThrow();
        } else {
          expect(() => new Function(body ?? ""), route).not.toThrow();
        }
      }
      if (route === "/panel/activity") {
        // Sprite emitted once, rows reference <use href="#m-..."> instead of repeating full logo paths
        expect(html).toContain('id="m-c-claude"');
        const uses = html.match(/<use href="#m-/g) ?? [];
        expect(uses.length).toBeGreaterThanOrEqual(10);
        const frag = await (await handlePanel(new Request(`${ORIGIN}${route}`, { headers: { "x-unicorn-fragment": "1" } }), runtime)).text();
        expect(frag.length).toBeLessThan(90_000);
      }
    }
  });

  it("serves structured Next.js bootstrap JSON, unit/connect APIs, and hydrates SPA HTML via servePanelSpa", async () => {
    const { runtime } = await createDemoRuntime();
    const bootRes = await handlePanel(new Request(`${ORIGIN}/panel/api/bootstrap`), runtime);
    expect(bootRes.status).toBe(200);
    const boot = (await bootRes.json()) as {
      meta: { csrf: string; demo: boolean; timezone: string };
      plans: { currentWeek: string; items: Array<{ key: string; blocks: unknown[] }> };
      units: Array<{ code: string }>;
      deadlines: unknown[];
      changes: unknown[];
      briefs: unknown[];
      memory: { stores: unknown[]; changes: unknown[]; total: number };
      playbooks: unknown[];
    };
    expect(boot.meta.demo).toBe(true);
    expect(boot.meta.csrf).toBeTruthy();
    expect(boot.units.length).toBeGreaterThanOrEqual(4);
    expect(boot.plans.items.length).toBeGreaterThanOrEqual(1);
    expect(boot.deadlines.length).toBeGreaterThanOrEqual(5);
    expect(boot.memory.total).toBeGreaterThan(0);

    const unitRes = await handlePanel(new Request(`${ORIGIN}/panel/api/unit/FIT2004`), runtime);
    expect(unitRes.status).toBe(200);
    const unitJson = (await unitRes.json()) as { ok: boolean; unit: { code: string }; targets: unknown[] };
    expect(unitJson.ok).toBe(true);
    expect(unitJson.unit.code).toBe("FIT2004");
    expect(unitJson.targets.length).toBeGreaterThan(0);

    const connRes = await handlePanel(new Request(`${ORIGIN}/panel/api/connect`), runtime);
    expect(connRes.status).toBe(200);
    expect(connRes.headers.get("cache-control")).toBe("no-store");

    // Verify servePanelSpa embeds __unicorn_boot cleanly and redirects legacy /panel/units/:code URLs.
    const fakeAssets = {
      async fetch(req: Request) {
        const p = new URL(req.url).pathname;
        if (p === "/panel/index.html" || p === "/panel/plans/index.html") {
          return new Response("<!doctype html><html><head><title>unicorn</title></head><body><div id=\"root\"></div></body></html>", {
            status: 200,
            headers: { "content-type": "text/html; charset=utf-8" },
          });
        }
        if (p === "/panel/plans/index.txt") {
          return new Response('0:{"c":["","panel","plans",""]}\n', {
            status: 200,
            headers: { "content-type": "text/plain; charset=utf-8" },
          });
        }
        return new Response("Not found", { status: 404 });
      },
    } as unknown as Fetcher;

    const rscRes = await servePanelSpa(fakeAssets, runtime, new URL(`${ORIGIN}/panel/plans/index.txt`));
    expect(rscRes!.status).toBe(200);
    expect(rscRes!.headers.get("content-type")).toContain("text/plain");
    expect(await rscRes!.text()).toContain('"plans"');

    const spaRes = await servePanelSpa(fakeAssets, runtime, new URL(`${ORIGIN}/panel/plans`));
    expect(spaRes).not.toBeNull();
    expect(spaRes!.status).toBe(200);
    const spaHtml = await spaRes!.text();
    expect(spaHtml).toContain('<script id="__unicorn_boot" type="application/json">');
    expect(spaHtml).toContain("FIT2004");

    const legacyUnitRes = await servePanelSpa(fakeAssets, runtime, new URL(`${ORIGIN}/panel/units/FIT2004`));
    expect(legacyUnitRes!.status).toBe(302);
    expect(legacyUnitRes!.headers.get("location")).toBe(`${ORIGIN}/panel/units/?code=FIT2004`);
  });
});
