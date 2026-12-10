import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";

import { describe, expect, it, vi } from "vitest";

import { readConfig } from "../src/cli/config";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";

import { AmbiguousError } from "../src/cli/errors";
import { saveFile } from "../src/cli/files";
import { buildProgram, pageShape, rewriteUnitShortcut, runCli, saveFileResult, toCliError, type CliIo } from "../src/cli/program";
import { databaseId, stageWorker } from "../src/cli/setup";
import { CATALOGS, SOURCE_IDS, sourceOperations } from "../src/cli/sources";
import { splitTarget, threadNumber } from "../src/cli/study";
import { deriveUnits, dueTable, ontrackDue, unitCode } from "../src/cli/units";
import { settingChange } from "../src/cli/worker-commands";
import { registerSettingsTools } from "../src/mcp/admin-settings";
import { DEFAULT_SETTINGS, isValidTimeZone, type AppSettings } from "../src/settings";
import { SCHEMA_VERSION, WORKER_VERSION } from "../src/version";

function sink() {
  let text = "";
  const stream = new PassThrough() as unknown as NodeJS.WritableStream & { isTTY?: boolean };
  (stream as unknown as PassThrough).on("data", (chunk) => (text += String(chunk)));
  return { stream, text: () => text };
}

const ED_USER = {
  user: { id: 1, name: "Test Student", role: "student" },
  courses: [
    { course: { id: 38322, code: "FIT2094 2026 S2", name: "Databases", year: "2026", session: "Semester 2", status: "active" }, role: { role: "student" } },
    { course: { id: 38435, code: "FIT2014", name: "Theory of computation", year: "2026", session: "Semester 2", status: "active" }, role: { role: "student" } },
    { course: { id: 1, code: "OLD1001", name: "Archived", year: "2024", session: "S1", status: "archived" }, role: { role: "student" } },
  ],
};

function edFetch(log: string[] = []) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    log.push(`${init?.method ?? "GET"} ${url.pathname}`);
    if (url.pathname === "/api/user") return new Response(JSON.stringify(ED_USER), { status: 200 });
    if (url.pathname === "/api/courses/38322/threads/42" || (url.pathname === "/api/threads/9001" && (init?.method ?? "GET") === "GET")) {
      return new Response(JSON.stringify({ thread: { id: 9001, number: 42, course_id: 38322, type: "question", title: "Is the exam closed book?", document: "Asking.", user_id: 2, created_at: "2026-12-01T00:00:00Z", answers: [], comments: [] }, users: [] }), { status: 200 });
    }
    if (init?.method === "POST" && url.pathname === "/api/threads/9001/comments") return new Response(JSON.stringify({ comment: { id: 77, type: "answer" } }), { status: 200 });
    return new Response(null, { status: 404 });
  }) as unknown as typeof fetch;
}

function io(argv: string[], extra: Partial<CliIo> = {}) {
  const home = mkdtempSync(join(tmpdir(), "unicorn-cli-"));
  const out = sink();
  const err = sink();
  return {
    io: { argv, env: { HOME: home }, home, stdout: out.stream, stderr: err.stream, version: "0.0.0-test", packageRoot: process.cwd(), ...extra } as CliIo,
    out,
    err,
    home,
  };
}

describe("unit codes", () => {
  it("reads codes from each source's course naming", () => {
    expect(unitCode("FIT2094_S2_2026")).toBe("FIT2094");
    expect(unitCode("FIT2094 2026 S2")).toBe("FIT2094");
    expect(unitCode("ATS2946 - S2 2026")).toBe("ATS2946");
    expect(unitCode("IT Student Portal")).toBeUndefined();
  });

  it("joins the same unit across sources and keeps the rest apart", () => {
    const units = deriveUnits([
      { source: "moodle", id: 46382, code: "FIT2094_S2_2026", name: "FIT2094 Databases - S2 2026" },
      { source: "ed", id: 38322, code: "FIT2094 2026 S2", name: "Databases" },
      { source: "ontrack", id: 9, code: "FIT2094", name: "Databases" },
      { source: "moodle", id: 46579, code: "ATS2946 - S2 2026", name: "ATS2946 - Critical thinking: How to analyse arguments - Semester 2 2026" },
      { source: "moodle", id: 9680, code: "FIT-Student-Portal", name: "IT Student Portal" },
    ]);
    expect(units).toEqual([
      { unit: "ATS2946", name: "Critical thinking: How to analyse arguments", moodle: 46579 },
      { unit: "FIT-Student-Portal", name: "IT Student Portal", moodle: 9680 },
      { unit: "FIT2094", name: "Databases", moodle: 46382, ed: 38322, ontrack: 9 },
    ]);
  });

  it("keeps OnTrack tasks still owed inside the window, overdue ones flagged", () => {
    const now = new Date("2026-12-10T00:00:00Z");
    const tasks = [
      { abbreviation: "1.1P", name: "Intro", status: "complete", status_label: "Complete", target_date: "2026-12-11" },
      { abbreviation: "2.1P", name: "Late", status: "working_on_it", status_label: "Working On It", target_date: "2026-12-01" },
      { abbreviation: "3.1C", name: "Soon", status: "not_started", status_label: "Not Started", target_date: "2026-12-15" },
      { abbreviation: "9.1HD", name: "Far", status: "not_started", status_label: "Not Started", target_date: "2027-03-01" },
    ];
    expect(ontrackDue("FIT2094", tasks, now, 14)).toEqual([
      { due: "2026-12-01", unit: "FIT2094", name: "2.1P Late", source: "ontrack", status: "overdue" },
      { due: "2026-12-15", unit: "FIT2094", name: "3.1C Soon", source: "ontrack", status: "Not Started" },
    ]);
  });
});

describe("unicorn CLI", () => {
  it("mounts every Operation of every source catalog under its namespace", () => {
    const { io: cli } = io([]);
    const program = buildProgram(cli);
    for (const source of SOURCE_IDS) {
      const namespace = program.commands.find((command) => command.name() === source)!;
      expect(namespace.commands.map((command) => command.name()).sort()).toEqual(
        sourceOperations(source).map((operation) => operation.name.replaceAll("_", "-")).sort(),
      );
      expect(sourceOperations(source).length).toBe(CATALOGS[source].operations.length);
    }
  });

  it("treats a bare unit code as the unit view", () => {
    const program = buildProgram(io([]).io);
    expect(rewriteUnitShortcut(["FIT2094", "--json"], program)).toEqual(["unit", "FIT2094", "--json"]);
    expect(rewriteUnitShortcut(["--json", "fit2094"], program)).toEqual(["--json", "unit", "fit2094"]);
    expect(rewriteUnitShortcut(["units"], program)).toEqual(["units"]);
    expect(rewriteUnitShortcut(["due", "FIT2094"], program)).toEqual(["due", "FIT2094"]);
  });

  it("derives units from Ed with only an Ed token, without archived courses", async () => {
    const { io: cli, out } = io(["units"], { fetch: edFetch() });
    cli.env = { ...cli.env, EDSTEM_TOKEN: "tok" };
    expect(await runCli(cli)).toBe(0);
    expect(JSON.parse(out.text())).toEqual({
      units: [
        { unit: "FIT2014", name: "Theory of computation", ed: 38435 },
        { unit: "FIT2094", name: "Databases", ed: 38322 },
      ],
    });
  });

  it("reuses edstem-cli's saved token", async () => {
    const { io: cli, out, home } = io(["ed", "list-courses"], { fetch: edFetch() });
    mkdirSync(join(home, ".config", "edstem-cli"), { recursive: true });
    writeFileSync(join(home, ".config", "edstem-cli", "token"), "saved-token\n");
    expect(await runCli(cli)).toBe(0);
    expect(JSON.parse(out.text()).map((course: { id: number }) => course.id)).toEqual([38322, 38435]);
  });

  it("refuses a write from a pipe without --yes and shows the plan with --dry-run", async () => {
    const log: string[] = [];
    const piped = io(["ed", "reply-thread", "123", "--body", "hi"], { fetch: edFetch(log) });
    piped.io.env = { ...piped.io.env, EDSTEM_TOKEN: "tok" };
    expect(await runCli(piped.io)).toBe(2);
    expect(piped.err.text()).toMatch(/--dry-run .* --yes/);

    const dry = io(["--dry-run", "ed", "reply-thread", "123", "--body", "hi"], { fetch: edFetch(log) });
    dry.io.env = { ...dry.io.env, EDSTEM_TOKEN: "tok" };
    expect(await runCli(dry.io)).toBe(0);
    expect(JSON.parse(dry.out.text())).toMatchObject({ dry_run: true, would: { target: "123", details: ["body: hi"] } });
    expect(log.filter((line) => line.startsWith("POST"))).toEqual([]);
  });

  it("replies to an Ed thread by its number in the unit, after showing where it will go", async () => {
    const log: string[] = [];
    const dry = io(["reply", "FIT2094#42", "-m", "Yes, closed book.", "--dry-run"], { fetch: edFetch(log) });
    dry.io.env = { ...dry.io.env, EDSTEM_TOKEN: "tok" };
    expect([await runCli(dry.io), dry.err.text(), log]).toEqual([0, "", log]);
    expect(JSON.parse(dry.out.text())).toMatchObject({ dry_run: true, would: { action: "Reply on Ed", target: "FIT2094 #42 Is the exam closed book?", irreversible: true } });
    expect(log.filter((line) => line.startsWith("POST"))).toEqual([]);

    const sent = io(["reply", "FIT2094#42", "-m", "Yes, closed book.", "--yes"], { fetch: edFetch(log) });
    sent.io.env = { ...sent.io.env, EDSTEM_TOKEN: "tok" };
    expect([await runCli(sent.io), sent.err.text()]).toEqual([0, ""]);
    expect(log.filter((line) => line.startsWith("POST"))).toEqual(["POST /api/threads/9001/comments"]);
    expect(JSON.parse(sent.out.text())).toMatchObject({ source: "ed", unit: "FIT2094", number: 42 });
  });

  it("exits 3 with a sign-in hint when nothing is set up", async () => {
    const { io: cli, err } = io(["due"]);
    expect(await runCli(cli)).toBe(3);
    expect(err.text()).toContain("unicorn auth login");
  });

  it("exits 3 for Worker commands until a Worker is linked", async () => {
    const { io: cli, err } = io(["changes"]);
    expect(await runCli(cli)).toBe(3);
    expect(err.text()).toContain("unicorn auth login worker");
  });

  it("saves an Ed token only after Ed accepts it, in a file only its owner reads", async () => {
    const stdin = new PassThrough() as unknown as NodeJS.ReadStream;
    (stdin as unknown as PassThrough).end("new-token\n");
    const { io: cli, home } = io(["auth", "login", "ed", "--token-stdin"], { fetch: edFetch(), stdin });
    expect(await runCli(cli)).toBe(0);
    const path = join(home, ".config", "unicorn", "config.json");
    expect(await readConfig(path)).toEqual({ ed: { token: "new-token", region: "au" } });
    const { statSync } = await import("node:fs");
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it("describes the command tree and renders a skill with every Operation", async () => {
    const commands = io(["commands"]);
    expect(await runCli(commands.io)).toBe(0);
    const tree = JSON.parse(commands.out.text());
    expect(tree.commands.find((command: { name: string }) => command.name === "changes").locality).toBe("worker");
    for (const verb of ["submit", "reply", "ask"]) expect(tree.commands.find((command: { name: string }) => command.name === verb).mutating).toBe(true);
    expect(tree.commands.find((command: { name: string }) => command.name === "moodle").commands.find((command: { name: string }) => command.name === "submit").mutating).toBe(true);

    const skill = io(["skills", "generate"]);
    expect(await runCli(skill.io)).toBe(0);
    for (const source of SOURCE_IDS) {
      for (const operation of sourceOperations(source)) expect(skill.out.text()).toContain(`unicorn ${source} ${operation.name.replaceAll("_", "-")}`);
    }
    expect(skill.out.text()).toContain("unicorn auth login SOURCE");
    expect(skill.out.text()).not.toMatch(/auth cloud|unicorn auth (moodle|ed|ontrack)\b/);
  });

  it("never prints a token in an error", async () => {
    const failing = vi.fn(async () => new Response(JSON.stringify({ code: "bad_token" }), { status: 401 })) as unknown as typeof fetch;
    const { io: cli, err } = io(["units"], { fetch: failing });
    cli.env = { ...cli.env, EDSTEM_TOKEN: "very-secret-token" };
    expect(await runCli(cli)).toBe(3);
    expect(err.text()).not.toContain("very-secret-token");
  });

  it("maps source errors onto the shared exit codes", () => {
    expect(toCliError(Object.assign(new Error("x"), { name: "EdAuthExpiredError" })).code).toBe("auth");
    expect(toCliError(new TypeError("fetch failed")).code).toBe("network");
    expect(toCliError(Object.assign(new Error("gone"), { code: "not_found" })).code).toBe("not_found");
  });

  it("lays a result out as the tables a person reads", () => {
    expect(pageShape({ due: [{ a: 1 }], total: 1 })).toEqual({ sections: [{ title: "", value: [{ a: 1 }] }], errors: [] });
    const page = pageShape({ due: [{ a: 1 }], units: [{ b: 2 }], errors: [{ source: "moodle", error: "signed out" }] });
    expect(page.sections.map((section) => section.title)).toEqual(["Due", "Units"]);
    expect(page.errors).toEqual([{ source: "moodle", error: "signed out" }]);
  });

  it("prints the candidates and exits 2 when a reference is ambiguous", async () => {
    const ambiguous = Object.assign(new Error('"a2" matches 2 activities.'), { name: "ReferenceError", code: "ambiguous", candidates: [{ id: 1, name: "Assignment 2", type: "assign" }, { id: 2, name: "A2 rubric", type: "resource" }] });
    const failure = toCliError(ambiguous);
    expect(failure).toBeInstanceOf(AmbiguousError);
    expect((failure as AmbiguousError).candidates).toEqual([
      { source: "moodle", id: 1, name: "Assignment 2", detail: "assign" },
      { source: "moodle", id: 2, name: "A2 rubric", detail: "resource" },
    ]);
    expect(failure.code).toBe("usage");
  });

  it("points a sibling CLI's hint at the unicorn command", () => {
    const failure = toCliError(Object.assign(new Error("Signed out."), { category: "auth", hint: "Run `ontrack auth login` again." }));
    expect(failure.code).toBe("auth");
    expect(failure.hint).toBe("Run `unicorn auth login ontrack` again.");
  });

  it("reads targets the way people type them", () => {
    expect(splitTarget("FIT2094#42", undefined)).toEqual({ unitRef: "FIT2094", item: "#42" });
    expect(splitTarget("FIT2094", "1.1P")).toEqual({ unitRef: "FIT2094", item: "1.1P" });
    expect(threadNumber("#42")).toBe(42);
    expect(threadNumber("1.1P")).toBeUndefined();
  });

  it("shows deadlines to a person as days from now", () => {
    const rows = dueTable([{ due: "2026-12-11T06:00:00.000Z", unit: "FIT2094", name: "A2", source: "moodle" }], new Date("2026-12-10T06:00:00Z"));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ in: "1d", unit: "FIT2094", name: "A2", source: "moodle" });
  });
});

function workerFetch(build: (path: string) => McpServer, seen: string[] = []) {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    seen.push(`${request.method} ${url.pathname} ${request.headers.get("authorization") ?? ""}`);
    if (request.method !== "POST") return new Response(null, { status: 405 });
    const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true, sessionIdGenerator: undefined });
    await build(url.pathname).connect(transport);
    return transport.handleRequest(request);
  }) as typeof fetch;
}

const WORKER_ENV = { UNICORN_URL: "https://unicorn.example.workers.dev", UNICORN_TOKEN: "door-token", UNICORN_ADMIN_TOKEN: "admin-token" };

function settingsWorker(state: { settings: AppSettings }) {
  return () => {
    const server = new McpServer({ name: "test", version: "1" });
    registerSettingsTools(server, {
      settings: { get: async () => state.settings, save: async (next) => void (state.settings = next) },
      isValidTimeZone,
      listSources: async (settings) =>
        (["moodle", "edstem"] as const).map((id) => ({ id, label: id, configured: id === "moodle", enabled: !settings.disabledSources.some((entry) => entry === id), lastSyncAt: null, lastError: null })),
    });
    return server;
  };
}

describe("your unicorn", () => {
  it("saves a memory through the Door with the store, unit and importance the flags name", async () => {
    const calls: unknown[] = [];
    const seen: string[] = [];
    const door = () => {
      const server = new McpServer({ name: "test", version: "1" });
      server.registerTool("memory", { inputSchema: { target: z.string(), operations: z.array(z.record(z.string(), z.unknown())), reason: z.string().optional() } }, async (args) => {
        calls.push(args);
        return { content: [{ type: "text" as const, text: "Saved m_1a2b3c4d." }] };
      });
      return server;
    };
    const { io: cli } = io(["memory", "add", "FIT2094 exam is closed book", "--unit", "fit2094", "--importance", "5"], { fetch: workerFetch(door, seen) });
    cli.env = { ...cli.env, ...WORKER_ENV };
    expect(await runCli(cli)).toBe(0);
    expect(calls).toEqual([{ target: "notes", operations: [{ action: "add", content: "FIT2094 exam is closed book", course: "FIT2094", importance: 5 }], reason: "added from the unicorn CLI" }]);
    expect(new Set(seen.map((line) => line.split(" ").slice(1).join(" ")))).toEqual(new Set(["/mcp Bearer door-token"]));
  });

  it("reads and changes settings on the operator surface with the admin token", async () => {
    const state = { settings: { ...DEFAULT_SETTINGS } };
    const seen: string[] = [];
    const set = io(["settings", "set", "timezone", "Australia/Melbourne"], { fetch: workerFetch(settingsWorker(state), seen) });
    set.io.env = { ...set.io.env, ...WORKER_ENV };
    expect(await runCli(set.io)).toBe(0);
    expect(state.settings.timezone).toBe("Australia/Melbourne");
    expect(new Set(seen.map((line) => line.split(" ").slice(1).join(" ")))).toEqual(new Set(["/mcp/admin Bearer admin-token"]));

    const bad = io(["settings", "set", "timezone", "Mars/Olympus"], { fetch: workerFetch(settingsWorker(state)) });
    bad.io.env = { ...bad.io.env, ...WORKER_ENV };
    expect(await runCli(bad.io)).toBe(5);
    expect(state.settings.timezone).toBe("Australia/Melbourne");
  });

  it("says when the deployed Worker is older than the one this package would deploy", async () => {
    const status = () => {
      const server = new McpServer({ name: "test", version: "1" });
      server.registerTool("status", {}, async () => ({ content: [{ type: "text" as const, text: "ok" }], structuredContent: { scheduler: "running" } }));
      return server;
    };
    const run = async (health: unknown) => {
      const mcp = workerFetch(status);
      const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(input, init);
        if (request.method === "GET" && new URL(request.url).pathname === "/health") return Response.json(health);
        return mcp(input, init);
      }) as typeof fetch;
      const cli = io(["status"], { fetch: fetchImpl });
      cli.io.env = { ...cli.io.env, ...WORKER_ENV };
      expect(await runCli(cli.io)).toBe(0);
      return JSON.parse(cli.out.text()).worker as { scheduler: string; version: { deployed: unknown; next?: string } };
    };
    const current = await run({ status: "ready", version: { worker: WORKER_VERSION, schema: SCHEMA_VERSION } });
    expect(current.scheduler).toBe("running");
    expect(current.version.deployed).toEqual({ worker: WORKER_VERSION, schema: SCHEMA_VERSION });
    expect(current.version.next).toBeUndefined();
    expect((await run({ status: "ready", version: { worker: "0.0.1", schema: SCHEMA_VERSION } })).version.next).toMatch(/unicorn setup/);
    expect((await run({ status: "ready", version: { worker: WORKER_VERSION, schema: SCHEMA_VERSION - 1 } })).version.next).toMatch(/unicorn setup/);
    expect((await run({ status: "ready" })).version).toMatchObject({ deployed: null, next: expect.stringMatching(/unicorn setup/) });
  });

  it("pauses and resumes a source, and refuses one it does not know", async () => {
    const state = { settings: { ...DEFAULT_SETTINGS } };
    const run = async (...argv: string[]) => {
      const cli = io(argv, { fetch: workerFetch(settingsWorker(state)) });
      cli.io.env = { ...cli.io.env, ...WORKER_ENV };
      return { code: await runCli(cli.io), out: cli.out.text(), err: cli.err.text() };
    };
    expect((await run("sources", "disable", "edstem")).code).toBe(0);
    expect(state.settings.disabledSources).toEqual(["edstem"]);
    const listed = await run("sources");
    expect(JSON.parse(listed.out).sources.map((source: { id: string; enabled: boolean }) => [source.id, source.enabled])).toEqual([["moodle", true], ["edstem", false]]);
    expect((await run("sources", "enable", "edstem")).code).toBe(0);
    expect(state.settings.disabledSources).toEqual([]);
    const unknown = await run("sources", "disable", "nope");
    expect(unknown.code).toBe(5);
    expect(unknown.err).toContain("moodle, edstem");
  });

  it("asks for the admin token before changing the Worker", async () => {
    const { io: cli, err } = io(["sync"]);
    cli.env = { ...cli.env, UNICORN_URL: WORKER_ENV.UNICORN_URL, UNICORN_TOKEN: "door-token" };
    expect(await runCli(cli)).toBe(3);
    expect(err.text()).toContain("unicorn auth login worker --admin");
  });

  it("checks a setting before it leaves this machine", () => {
    expect(settingChange("retention-days", "365")).toEqual({ retentionDays: 365 });
    expect(settingChange("sync", "off")).toEqual({ syncEnabled: false });
    expect(() => settingChange("retention-days", "3")).toThrow(/7 to 3650/);
    expect(() => settingChange("colour", "red")).toThrow(/Unknown setting/);
  });
});

describe("file results", () => {
  it("writes OnTrack bytes and Moodle base64 to disk instead of printing them", async () => {
    const dir = mkdtempSync(join(tmpdir(), "unicorn-files-"));
    const sheet = await saveFileResult({ name: "FIT2094-1.1P.pdf", bytes: new Uint8Array([37, 80, 68, 70]) }, dir);
    expect(sheet).toMatchObject({ name: "FIT2094-1.1P.pdf", bytes: 4 });
    expect(readFileSync(sheet!.saved, "utf8")).toBe("%PDF");
    const slide = await saveFileResult({ name: "../../week 1.txt", blob: Buffer.from("hi").toString("base64"), bytes: 2, mimeType: "text/plain" }, dir);
    expect(slide!.saved).toBe(join(dir, "week 1.txt"));
    expect(await saveFileResult({ units: [] }, dir)).toBeUndefined();
  });

  it("keeps a file that is already there unless told to replace it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "unicorn-files-"));
    await saveFile({ name: "a.txt", bytes: Buffer.from("one") }, dir);
    await expect(saveFile({ name: "a.txt", bytes: Buffer.from("two") }, dir)).rejects.toThrow(/already exists/);
    expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("one");
    await saveFile({ name: "a.txt", bytes: Buffer.from("two") }, dir, { force: true });
    expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("two");
  });
});

describe("unicorn setup", () => {
  it("copies the Worker project and keeps the database of an earlier setup", () => {
    const pkg = mkdtempSync(join(tmpdir(), "unicorn-pkg-"));
    mkdirSync(join(pkg, "src"));
    writeFileSync(join(pkg, "src", "index.ts"), "export {};\n");
    writeFileSync(join(pkg, "wrangler.jsonc"), '{ "d1_databases": [{ "database_id": "1d643c3d-effa-4675-ad8b-2f5af97aa855" }] }');
    const target = mkdtempSync(join(tmpdir(), "unicorn-worker-"));
    expect(stageWorker(pkg, target)).toEqual({ upgraded: false });
    expect(readFileSync(join(target, "wrangler.jsonc"), "utf8")).toContain('"database_id": ""');
    writeFileSync(join(target, "wrangler.jsonc"), '{ "d1_databases": [{ "database_id": "abc-123" }] }');
    expect(stageWorker(pkg, target)).toEqual({ upgraded: true });
    expect(databaseId(readFileSync(join(target, "wrangler.jsonc"), "utf8"))).toBe("abc-123");
    expect(readFileSync(join(target, "src", "index.ts"), "utf8")).toBe("export {};\n");
  });
});
