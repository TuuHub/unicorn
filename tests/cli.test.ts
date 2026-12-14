import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";

import { describe, expect, it, vi } from "vitest";

import { readConfig } from "../src/cli/config";
import { buildProgram, rewriteUnitShortcut, runCli, saveFileResult, tableShape, toCliError, type CliIo } from "../src/cli/program";
import { databaseId, stageWorker } from "../src/cli/setup";
import { CATALOGS, SOURCE_IDS, sourceOperations } from "../src/cli/sources";
import { deriveUnits, ontrackDue, unitCode } from "../src/cli/units";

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
    expect(piped.err.text()).toMatch(/--yes/);

    const dry = io(["--dry-run", "ed", "reply-thread", "123", "--body", "hi"], { fetch: edFetch(log) });
    dry.io.env = { ...dry.io.env, EDSTEM_TOKEN: "tok" };
    expect(await runCli(dry.io)).toBe(0);
    expect(log.filter((line) => line.startsWith("POST"))).toEqual([]);
  });

  it("exits 3 with a sign-in hint when nothing is set up", async () => {
    const { io: cli, err } = io(["due"]);
    expect(await runCli(cli)).toBe(3);
    expect(err.text()).toContain("unicorn auth");
  });

  it("exits 3 for Worker commands until a Worker is linked", async () => {
    const { io: cli, err } = io(["changes"]);
    expect(await runCli(cli)).toBe(3);
    expect(err.text()).toContain("unicorn auth cloud");
  });

  it("saves an Ed token only after Ed accepts it, in a file only its owner reads", async () => {
    const stdin = new PassThrough() as unknown as NodeJS.ReadStream;
    (stdin as unknown as PassThrough).end("new-token\n");
    const { io: cli, home } = io(["auth", "ed", "--token-stdin"], { fetch: edFetch(), stdin });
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
    expect(tree.commands.find((command: { name: string }) => command.name === "changes").locality).toBe("cloud");
    expect(tree.commands.find((command: { name: string }) => command.name === "moodle").commands.find((command: { name: string }) => command.name === "submit").mutating).toBe(true);

    const skill = io(["skills", "generate"]);
    expect(await runCli(skill.io)).toBe(0);
    for (const source of SOURCE_IDS) {
      for (const operation of sourceOperations(source)) expect(skill.out.text()).toContain(`unicorn ${source} ${operation.name.replaceAll("_", "-")}`);
    }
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

  it("tables the one list in a result", () => {
    expect(tableShape({ units: [{ a: 1 }], errors: [] })).toEqual({ units: [{ a: 1 }], errors: [] });
    expect(tableShape({ due: [{ a: 1 }], total: 1 })).toEqual([{ a: 1 }]);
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
