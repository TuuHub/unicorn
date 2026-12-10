import { readFile } from "node:fs/promises";

import type { Command } from "commander";

import { CliError } from "@bunizao/cli-kit/errors";
import { examples, helpSection } from "@bunizao/cli-kit/help";
import { mutating } from "@bunizao/cli-kit/program";

import { resolveLocalPath } from "./moodle-files";
import type { Runtime } from "./runtime";
import { runSetup } from "./setup";
import { configured, SOURCE_IDS } from "./sources";
import { workerHttp, workerTarget } from "./worker";
import { compareVersions, SCHEMA_VERSION, VERSION, type VersionInfo } from "../version";

// Your unicorn: the Worker that syncs on a schedule and keeps what agents remember. Its kernel
// Operations need D1, so they run there and the CLI calls them (ADR-0054 item 3). Reads and the
// memory an agent may write go through the Door; sync and settings need the admin token.

const WORKER = "Your unicorn";

function positiveInt(raw: string, flag: string): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) throw new CliError("usage", `${flag} must be a positive whole number.`);
  return value;
}

/** The deployed Worker's versions from its public /health, set against the Worker this package
 * would deploy (the npm package carries the Worker source, so that is this CLI's version). A Worker
 * that is older, or whose schema is, is told to run `unicorn setup`. */
async function workerVersion(target: Parameters<typeof workerHttp>[0], fetchImpl?: typeof fetch): Promise<Record<string, unknown>> {
  const body = await workerHttp(target, "/health", {}, fetchImpl).then(({ body }) => body as Partial<VersionInfo> | null, () => null);
  const deployed = typeof body?.version === "string" ? { version: body.version, memory: body.memory, schema: body.schema, ...(body.build ? { build: body.build } : {}) } : null;
  const upgrade = `unicorn ${VERSION} carries a newer Worker. Upgrade it with \`unicorn setup\`.`;
  if (!deployed) return { versions: null, next: "Your Worker predates versioned releases. Upgrade it with `unicorn setup`." };
  const behind = compareVersions(deployed.version, VERSION) < 0 || (deployed.schema ?? 0) < SCHEMA_VERSION;
  return { versions: deployed, ...(behind ? { next: upgrade } : {}) };
}

const MEMORY_ID = /^m_[0-9a-f]{8}$/;

function memoryId(raw: string): string {
  if (!MEMORY_ID.test(raw)) throw new CliError("usage", `"${raw}" is not a memory id.`, "Ids look like m_1a2b3c4d; `unicorn memory` lists them.");
  return raw;
}

export function registerWorker(program: Command, rt: Runtime): void {
  const tool = async (command: Command, name: string, args: Record<string, unknown>, surface: "door" | "admin" = "door") => {
    const result = await rt.worker((session) => session.call(name, args), surface).catch((error: unknown) => {
      // A Worker deployed from an older package does not have the newer operator tools.
      if (/tool .*not found|unknown tool|not found: /i.test((error as Error).message ?? "")) {
        throw new CliError("upstream", `Your Worker does not have \`${name}\` yet.`, "Upgrade it with `unicorn setup`.");
      }
      throw error;
    });
    await rt.emit(command, result.structured, result.text || undefined);
  };

  helpSection(
    program
      .command("status")
      .description("Is everything working: this machine's sign-ins, and your Worker's sync and schedule")
      .action(async (_options: unknown, command: Command) => {
        const setup = await rt.sources();
        const linked = workerTarget(rt.io.env, await rt.config());
        const machine = SOURCE_IDS.map((source) => ({ source, signed_in: configured(setup, source) ? "ready" : "not set up", site: source === "ed" ? setup.ed.apiBaseUrl : setup[source].baseUrl ?? "" }));
        if (!linked) {
          await rt.emit(command, { machine, worker: { linked: false, next: "Run `unicorn auth login worker`, or `unicorn setup` to deploy one." } });
          return;
        }
        const [status, versions] = await Promise.all([
          rt.worker((session) => session.call("status", {})).then((result) => result.structured, (error: unknown) => ({ error: (error as Error).message })),
          workerVersion(linked, rt.io.fetch),
        ]);
        await rt.emit(command, { machine, worker: { url: linked.url, admin: Boolean(linked.adminToken), ...versions, ...(status as object) } });
      }),
    WORKER,
  );

  const sync = helpSection(
    examples(
      program
        .command("sync")
        .description("Make your Worker fetch every source now, or turn its schedule on and off")
        .action(async (_options: unknown, command: Command) => {
          rt.note("Syncing every source on your Worker…");
          const { body } = await rt.workerHttp("/sync", { method: "POST" });
          await rt.emit(command, body);
        }),
      ["unicorn sync  # fetch everything now", "unicorn sync status", "unicorn sync off  # pause the hourly schedule"],
    ),
    WORKER,
  );
  sync.command("status").description("Whether the hourly schedule is running").action(async (_options: unknown, command: Command) => {
    await rt.emit(command, (await rt.workerHttp("/schedule")).body);
  });
  sync.command("on").description("Start the hourly schedule").action(async (_options: unknown, command: Command) => {
    await rt.emit(command, (await rt.workerHttp("/schedule", { method: "POST" })).body);
  });
  sync.command("off").description("Pause the hourly schedule; nothing is deleted").action(async (_options: unknown, command: Command) => {
    await rt.emit(command, (await rt.workerHttp("/schedule", { method: "DELETE" })).body);
  });

  helpSection(
    program
      .command("changes")
      .description("What changed since a date: deadlines, grades, staff notices")
      .option("--since <when>", "ISO date or timestamp, e.g. 2026-12-01")
      .option("--unit <code>", "Only this unit")
      .option("--type <type...>", "Only these change types, e.g. deadline.changed notice.posted")
      .option("--limit <n>", "At most this many", (raw) => positiveInt(raw, "--limit"))
      .action(async (options: { since?: string; unit?: string; type?: string[]; limit?: number }, command: Command) => {
        await tool(command, "changes_since", { ...(options.since ? { since: options.since } : {}), ...(options.unit ? { course: options.unit.toUpperCase() } : {}), ...(options.type?.length ? { types: options.type } : {}), ...(options.limit ? { limit: options.limit } : {}) });
      }),
    WORKER,
  );

  const briefs = helpSection(
    examples(
      program
        .command("briefs")
        .description("Digests and summaries your Worker wrote; unread ones by default")
        .option("--all", "Include the ones you have read")
        .option("--kind <kind>", "Only this kind, e.g. digest or forum-brief")
        .option("--unit <code>", "Only briefs about this unit")
        .action(async (options: { all?: boolean; kind?: string; unit?: string }, command: Command) => {
          await tool(command, "get_briefs", { unreadOnly: !options.all, summaryOnly: true, ...(options.kind ? { kind: options.kind } : {}), ...(options.unit ? { subject: options.unit.toUpperCase() } : {}) });
        }),
      ["unicorn briefs  # unread titles", "unicorn briefs read ID", "unicorn briefs done --all  # mark everything read"],
    ),
    WORKER,
  );
  briefs
    .command("read")
    .description("One brief in full")
    .argument("<id>", "Brief id, as `unicorn briefs` lists it")
    .action(async (id: string, _options: unknown, command: Command) => {
      const result = await rt.worker((session) => session.call("get_briefs", { unreadOnly: false, limit: 100 }));
      const list = ((result.structured as { briefs?: Record<string, unknown>[] } | undefined)?.briefs ?? []) as Record<string, unknown>[];
      const brief = list.find((entry) => String(entry.id) === id);
      if (!brief) throw new CliError("not_found", `No brief has the id "${id}".`, "Run `unicorn briefs --all` to see them.");
      await rt.emit(command, brief, typeof brief.body === "string" ? `${String(brief.title ?? "")}\n\n${brief.body}` : undefined);
    });
  briefs
    .command("done")
    .description("Mark briefs as read; nothing is deleted")
    .argument("[ids...]", "Brief ids")
    .option("--all", "Every unread brief")
    .action(async (ids: string[], options: { all?: boolean }, command: Command) => {
      let wanted = ids;
      if (options.all) {
        const result = await rt.worker((session) => session.call("get_briefs", { unreadOnly: true, summaryOnly: true, limit: 100 }));
        wanted = (((result.structured as { briefs?: { id?: unknown }[] } | undefined)?.briefs ?? []) as { id?: unknown }[]).map((entry) => String(entry.id));
        if (wanted.length === 0) {
          await rt.emit(command, { marked_read: 0 }, "Nothing is unread.");
          return;
        }
      }
      if (wanted.length === 0) throw new CliError("usage", "Give the brief ids, or --all.");
      await tool(command, "ack_briefs", { ids: wanted });
    });

  const memory = helpSection(
    examples(
      program
        .command("memory")
        .description("What your agents remember about you and your units, and how to correct it")
        .option("--unit <code>", "Only entries about this unit")
        .option("--stale", "Only entries that may be out of date")
        .option("--expired", "Only entries past their expiry date")
        .action(async (options: { unit?: string; stale?: boolean; expired?: boolean }, command: Command) => {
          await tool(command, "get_memory", { ...(options.unit ? { course: options.unit.toUpperCase() } : {}), ...(options.stale ? { staleOnly: true } : {}), ...(options.expired ? { expiredOnly: true } : {}) });
        }),
      ['unicorn memory search "exam"', 'unicorn memory add "FIT2094 exam is closed book" --unit FIT2094', 'unicorn memory add "Always show times in Melbourne time" --rule', "unicorn memory forget m_1a2b3c4d"],
    ),
    WORKER,
  );
  memory
    .command("search")
    .description("Find entries by words or meaning")
    .argument("<query>", "What to look for")
    .option("--unit <code>", "Prefer entries about this unit")
    .option("--limit <n>", "At most this many", (raw) => positiveInt(raw, "--limit"))
    .action(async (query: string, options: { unit?: string; limit?: number }, command: Command) => {
      // `memory` has its own --unit, and commander gives a shared flag to the parent.
      options.unit ??= command.parent?.opts<{ unit?: string }>().unit;
      await tool(command, "memory_search", { query, ...(options.unit ? { course: options.unit.toUpperCase() } : {}), ...(options.limit ? { limit: options.limit } : {}) });
    });
  memory
    .command("add")
    .description("Save a fact for every agent to know. Notes by default")
    .argument("<text>", "The fact, in one sentence")
    .option("--me", "A fact about you and how you like to work, not about a unit")
    .option("--rule", "A standing rule or correction, kept word for word")
    .option("--unit <code>", "The unit it is about")
    .option("--importance <1-5>", "5 is never forgotten (default 3)", (raw) => positiveInt(raw, "--importance"))
    .option("--expires <date>", "YYYY-MM-DD after which it no longer holds")
    .action(async (text: string, options: { me?: boolean; rule?: boolean; unit?: string; importance?: number; expires?: string }, command: Command) => {
      options.unit ??= command.parent?.opts<{ unit?: string }>().unit;
      if (options.me && options.rule) throw new CliError("usage", "Use either --me or --rule, not both.");
      if (options.rule) {
        if (options.unit || options.importance || options.expires) throw new CliError("usage", "A rule is kept word for word; put the unit in its text.");
        await tool(command, "remember", { text });
        return;
      }
      if (options.importance !== undefined && options.importance > 5) throw new CliError("usage", "--importance is 1 to 5.");
      if (options.expires && !/^\d{4}-\d{2}-\d{2}$/.test(options.expires)) throw new CliError("usage", "--expires is a date such as 2026-12-31.");
      await tool(command, "memory", { target: options.me ? "user" : "notes", operations: [{ action: "add", content: text, ...(options.unit ? { course: options.unit.toUpperCase() } : {}), ...(options.importance ? { importance: options.importance } : {}), ...(options.expires ? { expires: options.expires } : {}) }], reason: "added from the unicorn CLI" });
    });
  const store = (options: { me?: boolean; rule?: boolean }) => (options.rule ? "corrections" : options.me ? "user" : "notes");
  memory
    .command("edit")
    .description("Replace the text of one entry")
    .argument("<id>", "Entry id, e.g. m_1a2b3c4d", memoryId)
    .argument("<text>", "The new text")
    .option("--me", "The entry is in the facts about you")
    .option("--rule", "The entry is a standing rule")
    .action(async (id: string, text: string, options: { me?: boolean; rule?: boolean }, command: Command) => {
      await tool(command, "memory", { target: store(options), operations: [{ action: "patch", id, content: text }], reason: "edited from the unicorn CLI" });
    });
  memory
    .command("confirm")
    .description("Say a possibly stale entry still holds")
    .argument("<id>", "Entry id, e.g. m_1a2b3c4d", memoryId)
    .option("--me", "The entry is in the facts about you")
    .option("--rule", "The entry is a standing rule")
    .action(async (id: string, options: { me?: boolean; rule?: boolean }, command: Command) => {
      await tool(command, "memory", { target: store(options), operations: [{ action: "confirm", id }], reason: "confirmed from the unicorn CLI" });
    });
  mutating(
    memory
      .command("forget")
      .description("Remove one entry from what agents remember")
      .argument("<id>", "Entry id, e.g. m_1a2b3c4d", memoryId)
      .option("--me", "The entry is in the facts about you")
      .option("--rule", "The entry is a standing rule")
      .action(async (id: string, options: { me?: boolean; rule?: boolean }, command: Command) => {
        if (!(await rt.gate(command, { action: "Forget a memory entry", target: id, details: [`Store: ${store(options)}`] }))) return;
        await tool(command, "memory", { target: store(options), operations: [{ action: "remove", id }], reason: "removed from the unicorn CLI" });
      }),
  );

  const plan = helpSection(
    program
      .command("plan")
      .description("A study plan your agents keep: this week's, or one assignment's")
      .argument("<kind>", "weekly or assignment")
      .argument("<subject>", "An ISO week such as 2026-W50, or the assignment's name")
      .action(async (kind: string, subject: string, _options: unknown, command: Command) => {
        await tool(command, "get_plan", { kind: planKind(kind), subject });
      }),
    WORKER,
  );
  mutating(
    plan
      .command("set")
      .description("Replace a plan with the text of a file")
      .argument("<kind>", "weekly or assignment")
      .argument("<subject>", "An ISO week such as 2026-W50, or the assignment's name")
      .requiredOption("--file <path>", "Markdown file with the plan, or - for stdin")
      .action(async (kind: string, subject: string, options: { file: string }, command: Command) => {
        const content = options.file === "-" ? await readStream(rt.io.stdin ?? process.stdin) : await readFile(resolveLocalPath(options.file, rt.cwd()), "utf8").catch(() => {
          throw new CliError("usage", `File not found: ${options.file}`);
        });
        if (!content.trim()) throw new CliError("usage", "The plan is empty; nothing was saved.");
        if (!(await rt.gate(command, { action: "Replace the plan", target: `${planKind(kind)} ${subject}`, details: [`${content.trim().split("\n").length} lines from ${options.file === "-" ? "stdin" : options.file}`] }))) return;
        await tool(command, "save_plan", { kind: planKind(kind), subject, content });
      }),
  );

  const settings = helpSection(
    examples(
      program
        .command("settings")
        .description("Your Worker's settings: time zone, retention, grade scale, and which sources sync")
        .action(async (_options: unknown, command: Command) => {
          await tool(command, "get_settings", {}, "admin");
        }),
      ["unicorn settings", "unicorn settings set timezone Australia/Melbourne", "unicorn settings set retention-days 365", "unicorn sources disable gmail"],
    ),
    WORKER,
  );
  settings
    .command("set")
    .description("Change one setting")
    .argument("<key>", "timezone, retention-days, sync or grade-scale")
    .argument("<value>", "The new value; `sync` takes on or off")
    .action(async (key: string, value: string, _options: unknown, command: Command) => {
      await tool(command, "update_settings", settingChange(key, value), "admin");
    });

  const sources = helpSection(
    program
      .command("sources")
      .description("The sources your Worker syncs: which are connected, on, and when each last ran")
      .action(async (_options: unknown, command: Command) => {
        await tool(command, "list_sources", {}, "admin");
      }),
    WORKER,
  );
  sources.command("enable").description("Include a source in every sync").argument("<source>", "Source id, as `unicorn sources` lists it").action(async (id: string, _options: unknown, command: Command) => {
    await tool(command, "set_source_enabled", { id, enabled: true }, "admin");
  });
  sources.command("disable").description("Leave a source out of sync; its items and sign-in are kept").argument("<source>", "Source id, as `unicorn sources` lists it").action(async (id: string, _options: unknown, command: Command) => {
    await tool(command, "set_source_enabled", { id, enabled: false }, "admin");
  });

  helpSection(
    program
      .command("open")
      .description("Open your Worker's panel in a browser: the board, or a page of it")
      .argument("[page]", "panel, settings, memory, due, grades or briefs", "panel")
      .option("--print", "Print the address instead of opening it")
      .action(async (page: string, options: { print?: boolean }, command: Command) => {
        const linked = workerTarget(rt.io.env, await rt.config());
        if (!linked) throw new CliError("auth", "No Worker is linked.", "Run `unicorn auth login worker`, or `unicorn setup` to deploy one.");
        const path = PAGES[page];
        if (!path) throw new CliError("usage", `Unknown page "${page}".`, `Pages: ${Object.keys(PAGES).join(", ")}.`);
        const url = `${linked.url}${path}`;
        if (options.print || !rt.interactive) {
          await rt.emit(command, { url }, url);
          return;
        }
        const { openSystemBrowser } = await import("./open");
        await openSystemBrowser(url);
        await rt.emit(command, { opened: url }, `Opened ${url}`);
      }),
    WORKER,
  );

  helpSection(
    program
      .command("setup")
      .alias("upgrade")
      .description("Deploy your own unicorn Worker on Cloudflare from this package, or upgrade it")
      .option("--dir <path>", "Where to keep the Worker project (default ~/.local/share/unicorn/worker)")
      .option("--sources <list>", "Sources to onboard, e.g. ed,moodle")
      .option("--timezone <zone>", "IANA time zone, e.g. Australia/Melbourne")
      .action(async (options: { dir?: string; sources?: string; timezone?: string }, command: Command) => {
        const code = await runSetup({ packageRoot: rt.io.packageRoot, env: rt.io.env, ...(rt.io.home ? { home: rt.io.home } : {}), ...options, yes: Boolean(rt.opts(command).yes), log: (line) => rt.io.stderr.write(`${line}\n`) });
        if (code !== 0) throw new CliError("upstream", `Setup stopped (exit ${code}).`);
        rt.note("Next: `unicorn auth login worker` links this machine to it.");
      }),
    WORKER,
  );

  const worker = helpSection(program.command("worker").description("Call any tool on your Worker directly, for what has no command yet"), WORKER);
  worker
    .command("tools")
    .description("List the Worker's tools")
    .option("--admin", "The operator tools instead of the agent ones")
    .action(async (options: { admin?: boolean }, command: Command) => {
      await rt.emit(command, { tools: await rt.worker((session) => session.listTools(), options.admin ? "admin" : "door") });
    });
  mutating(
    worker
      .command("call")
      .description("Call one tool with JSON arguments")
      .argument("<tool>", "Tool name, as `unicorn worker tools` lists it")
      .argument("[json]", "Arguments as a JSON object", "{}")
      .option("--admin", "Call an operator tool")
      .action(async (name: string, json: string, options: { admin?: boolean }, command: Command) => {
        let args: unknown;
        try {
          args = JSON.parse(json);
        } catch {
          throw new CliError("usage", "The arguments are not valid JSON.");
        }
        if (!args || typeof args !== "object" || Array.isArray(args)) throw new CliError("usage", "The arguments must be a JSON object.");
        if (rt.opts(command).dryRun) {
          await rt.emit(command, { dry_run: true, would: { tool: name, arguments: args } });
          return;
        }
        await tool(command, name, args as Record<string, unknown>, options.admin ? "admin" : "door");
      }),
  );
}

const PAGES: Record<string, string> = { panel: "/panel", settings: "/settings", memory: "/panel/memory", due: "/panel/due", grades: "/panel/grades", briefs: "/panel/briefs", changes: "/panel/changes", connect: "/panel/connect" };

function planKind(raw: string): "weekly" | "assignment" {
  if (raw !== "weekly" && raw !== "assignment") throw new CliError("usage", "The plan kind is weekly or assignment.");
  return raw;
}

/** One `settings set KEY VALUE` as the Worker's update_settings input, checked before it is sent. */
export function settingChange(key: string, value: string): Record<string, unknown> {
  switch (key) {
    case "timezone":
      return { timezone: value };
    case "retention-days": {
      const days = Number(value);
      if (!Number.isInteger(days) || days < 7 || days > 3650) throw new CliError("usage", "retention-days is a whole number from 7 to 3650.");
      return { retentionDays: days };
    }
    case "sync":
      if (value !== "on" && value !== "off") throw new CliError("usage", "sync is on or off.");
      return { syncEnabled: value === "on" };
    case "grade-scale":
      return { gradeScale: value };
    default:
      throw new CliError("usage", `Unknown setting "${key}".`, "Settings: timezone, retention-days, sync, grade-scale.");
  }
}

async function readStream(stream: NodeJS.ReadableStream): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  return Buffer.concat(chunks).toString("utf8");
}
