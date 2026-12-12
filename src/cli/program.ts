import { Command } from "commander";

import { confirm } from "@bunizao/cli-kit/confirm";
import { CliError, ERROR_CODES, exitCodeFor, isInformationalExit, normalizeError, type ErrorCode } from "@bunizao/cli-kit/errors";
import { operationCommand } from "@bunizao/cli-kit/operation-command";
import { OperationInputError, runOperation, type Operation } from "@bunizao/cli-kit/operations";
import { render, resolveFormat, writeOutput, type OutputFormat } from "@bunizao/cli-kit/output";
import { createProgram } from "@bunizao/cli-kit/program";
import { createUi } from "@bunizao/cli-kit/ui";

import { cloudTarget, openCloud, requireCloud, type CloudSession } from "./cloud";
import { configPath, readConfig, writeConfig, type Env, type UnicornConfig } from "./config";
import { describeProgram, renderUnicornSkill } from "./describe";
import { runSetup } from "./setup";
import { CATALOGS, configured, label, resolveSetup, SOURCE_IDS, sourceContext, sourceOperations, type SourceId, type SourceSetup } from "./sources";
import { deriveUnits, edCourses, looksLikeUnitCode, matchUnits, moodleCourses, moodleDue, ontrackCourses, ontrackDue, sortDue, unitCode, type DueRow, type SourceCourse, type UnitRow } from "./units";

export interface CliIo {
  argv: readonly string[];
  env: Env;
  stdout: NodeJS.WritableStream & { isTTY?: boolean; columns?: number };
  stderr: NodeJS.WritableStream & { isTTY?: boolean };
  stdin?: NodeJS.ReadStream;
  home?: string;
  fetch?: typeof fetch;
  now?: () => Date;
  version: string;
  cwd?: string;
  /** The installed package's root, which `unicorn setup` deploys the Worker from. */
  packageRoot: string;
}

const DESCRIPTION = "Moodle, Ed Discussion and OnTrack in one command, plus your unicorn Worker's memory.";

interface SourceError {
  source: SourceId;
  error: string;
}

/** Run the CLI and return its exit code. Errors render once on stderr, never with a credential. */
export async function runCli(io: CliIo): Promise<number> {
  const program = buildProgram(io);
  const args = rewriteUnitShortcut(io.argv, program);
  try {
    await program.parseAsync(args, { from: "user" });
    return 0;
  } catch (error) {
    if (isInformationalExit(error)) return 0;
    const failure = toCliError(error);
    io.stderr.write(`error: ${failure.message}\n${failure.hint ? `hint: ${failure.hint}\n` : ""}`);
    return exitCodeFor(failure.code);
  }
}

/** `unicorn FIT2094` is `unicorn unit FIT2094`, unless a command already has that name. */
export function rewriteUnitShortcut(argv: readonly string[], program: Command): string[] {
  const first = argv.findIndex((arg) => !arg.startsWith("-"));
  if (first === -1) return [...argv];
  const word = argv[first]!;
  const known = program.commands.some((command) => command.name() === word || command.aliases().includes(word));
  if (known || !looksLikeUnitCode(word)) return [...argv];
  return [...argv.slice(0, first), "unit", ...argv.slice(first)];
}

export function buildProgram(io: CliIo): Command {
  const program = createProgram({ name: "unicorn", version: io.version, description: DESCRIPTION });
  program.configureOutput({
    writeOut: (text) => io.stdout.write(text),
    writeErr: (text) => io.stderr.write(text),
    outputError: () => undefined,
  });

  const path = configPath(io.env, io.home);
  let loaded: Promise<UnicornConfig> | undefined;
  const config = () => (loaded ??= readConfig(path));
  let setupPromise: Promise<SourceSetup> | undefined;
  const sources = async () => (setupPromise ??= resolveSetup({ env: io.env, config: await config(), ...(io.home ? { home: io.home } : {}) }));
  const contexts = new Map<SourceId, Promise<unknown>>();
  const context = async (source: SourceId) => {
    let pending = contexts.get(source);
    if (!pending) {
      pending = (async () => sourceContext(source, await sources(), { env: io.env, config: await config(), ...(io.fetch ? { fetch: io.fetch } : {}) }))();
      contexts.set(source, pending);
    }
    return pending;
  };
  const run = async (source: SourceId, name: string, input: Record<string, unknown> = {}) => {
    const operation = sourceOperations(source).find((candidate) => candidate.name === name);
    if (!operation) throw new CliError("unexpected", `${label(source)} has no ${name} Operation.`);
    return runOperation(operation, await context(source), input);
  };

  const isTty = Boolean(io.stdout.isTTY);
  const opts = (command: Command) => command.optsWithGlobals() as Record<string, unknown>;
  const format = (command: Command): OutputFormat => resolveFormat(opts(command) as { json?: boolean; yaml?: boolean; table?: boolean }, isTty);
  const emit = async (command: Command, value: unknown) => {
    const options = opts(command);
    const fmt = format(command);
    const fields = typeof options.fields === "string" ? options.fields.split(",").map((field) => field.trim()).filter(Boolean) : undefined;
    const shaped = fmt === "table" ? tableShape(value) : value;
    const text = render(shaped, {
      format: fmt,
      ...(fields ? { fields } : {}),
      pretty: fmt === "json" && isTty,
      omitEmpty: fmt === "table",
      ...(io.stdout.columns ? { width: io.stdout.columns } : {}),
    });
    await print(io, `${text}${text.endsWith("\n") ? "" : "\n"}`, options.output);
  };
  const note = (text: string) => {
    if (io.stderr.isTTY) io.stderr.write(`${text}\n`);
  };

  // Each source in parallel; one that fails or is not set up never hides the others.
  const across = async <T>(wanted: readonly SourceId[], task: (source: SourceId) => Promise<T>) => {
    const setup = await sources();
    const active = wanted.filter((source) => configured(setup, source));
    if (active.length === 0) {
      throw new CliError("auth", "No source is set up on this machine.", "Run `unicorn auth moodle`, `unicorn auth ed` or `unicorn auth ontrack`.");
    }
    const settled = await Promise.allSettled(active.map(task));
    const results = new Map<SourceId, T>();
    const errors: SourceError[] = [];
    settled.forEach((outcome, index) => {
      const source = active[index]!;
      if (outcome.status === "fulfilled") results.set(source, outcome.value);
      else errors.push({ source, error: toCliError(outcome.reason).message });
    });
    if (results.size === 0 && errors.length > 0) {
      const first = toCliError(settled.find((outcome) => outcome.status === "rejected")!.reason as unknown);
      throw new CliError(first.code, errors.map((entry) => `${label(entry.source)}: ${entry.error}`).join("; "), first.hint);
    }
    return { results, errors };
  };

  const loadUnits = async () => {
    const { results, errors } = await across<SourceCourse[]>(SOURCE_IDS, async (source) => {
      if (source === "moodle") return moodleCourses(await run("moodle", "units", { limit: 200 }));
      if (source === "ed") return edCourses(await run("ed", "list_courses", {}));
      return ontrackCourses(await run("ontrack", "units", { include_inactive: false }));
    });
    return { units: deriveUnits([...results.values()].flat()), errors };
  };

  const withErrors = <T extends object>(value: T, errors: readonly SourceError[]) => (errors.length ? { ...value, errors } : value);

  // Layer 1: Unit-first verbs across every source this machine has credentials for.

  program.action(async (_options: unknown, command: Command) => {
    const days = 14;
    const [{ units, errors }, due] = await Promise.all([loadUnits(), dueAcross(undefined, days)]);
    await emit(command, withErrors({ units, due: due.due }, [...errors, ...due.errors.filter((entry) => !errors.some((other) => other.source === entry.source))]));
  });

  program.command("units").description("Your current units, each with the Moodle, Ed and OnTrack course it spans").action(async (_options: unknown, command: Command) => {
    const { units, errors } = await loadUnits();
    await emit(command, withErrors({ units }, errors));
  });

  const dueAcross = async (unit: string | undefined, days: number) => {
    const now = io.now?.() ?? new Date();
    const { results, errors } = await across<DueRow[]>(["moodle", "ontrack"], async (source) => {
      if (source === "moodle") {
        return moodleDue(await run("moodle", "due", { days, limit: 200, ...(unit ? { unit } : {}) }));
      }
      const projects = ontrackCourses(await run("ontrack", "units", { include_inactive: false }));
      const wanted = unit ? projects.filter((project) => unitCode(project.code, project.name) === (unitCode(unit) ?? unit.toUpperCase())) : projects;
      const lists = await Promise.all(wanted.map(async (project) => ontrackDue(unitCode(project.code, project.name) ?? project.code ?? String(project.id), await run("ontrack", "tasks", { unit: String(project.id) }), now, days)));
      return lists.flat();
    });
    return { due: sortDue([...results.values()].flat()), errors };
  };

  program
    .command("due")
    .description("Deadlines across Moodle and OnTrack, soonest first")
    .argument("[unit]", "Unit code, e.g. FIT2094")
    .option("--days <n>", "How many days ahead", (raw) => positiveInt(raw, "--days"), 14)
    .action(async (unit: string | undefined, options: { days: number }, command: Command) => {
      const { due, errors } = await dueAcross(unit, options.days);
      await emit(command, withErrors({ due }, errors));
    });

  program
    .command("unit")
    .description("One unit across its sources: Moodle sections, OnTrack tasks and recent Ed threads")
    .argument("<unit>", "Unit code, e.g. FIT2094")
    .action(async (reference: string, _options: unknown, command: Command) => {
      const { units } = await loadUnits();
      const matches = matchUnits(units, reference);
      if (matches.length === 0) throw new CliError("not_found", `No current unit matches "${reference}".`, "Run `unicorn units` to see them.");
      if (matches.length > 1) {
        await emit(command, { ambiguous: true, candidates: matches });
        return;
      }
      const target = matches[0]!;
      const sourcesOf = SOURCE_IDS.filter((source) => target[source] !== undefined);
      const { results, errors } = await across<unknown>(sourcesOf, async (source) => {
        const id = target[source]!;
        if (source === "moodle") return run("moodle", "unit", { unit: Number(id) || String(id) });
        if (source === "ed") return run("ed", "list_threads", { courseId: Number(id), limit: 10 });
        return run("ontrack", "tasks", { unit: String(id) });
      });
      await emit(command, withErrors({ unit: target, ...Object.fromEntries(results) }, errors));
    });

  program
    .command("grades")
    .description("Moodle gradebook marks, for every unit or one")
    .argument("[unit]", "Unit code, e.g. FIT2094")
    .action(async (unit: string | undefined, _options: unknown, command: Command) => {
      await emit(command, await run("moodle", "grades", unit ? { unit } : {}));
    });

  program
    .command("news")
    .description("Announcements and recent staff posts on Moodle")
    .argument("[unit]", "Unit code, e.g. FIT2094")
    .action(async (unit: string | undefined, _options: unknown, command: Command) => {
      await emit(command, await run("moodle", "news", unit ? { unit } : {}));
    });

  program
    .command("find")
    .description("Search Moodle activities and Ed threads at once")
    .argument("<query>", "What to look for")
    .argument("[unit]", "Unit code, e.g. FIT2094")
    .action(async (query: string, unit: string | undefined, _options: unknown, command: Command) => {
      const { results, errors } = await across<unknown>(["moodle", "ed"], async (source) => {
        if (source === "moodle") return run("moodle", "find", { query, ...(unit ? { unit } : {}) });
        const courses = edCourses(await run("ed", "list_courses", {}));
        const code = unit ? unitCode(unit) ?? unit.toUpperCase() : undefined;
        const wanted = code ? courses.filter((course) => unitCode(course.code, course.name) === code) : courses;
        const found = await Promise.all(wanted.map(async (course) => ({ unit: unitCode(course.code, course.name) ?? course.code, threads: await run("ed", "search_threads", { courseId: Number(course.id), query }) })));
        return found;
      });
      await emit(command, withErrors(Object.fromEntries(results), errors));
    });

  // Layer 2: every Operation each source core exports, under its own namespace.
  for (const source of SOURCE_IDS) {
    const namespace = program.command(source).description(`Every ${label(source)} Operation, generated from ${CATALOG_PACKAGES[source]}`);
    for (const operation of sourceOperations(source)) {
      // addCommand does not pass settings down, so copy the program's: exitOverride keeps a
      // usage error on exit code 2, and the output config keeps it on our stderr.
      const generated = operationCommand(operation, {
          action: async (input, op, command) => {
            const options = opts(command);
            if (op.mutates || op.destructive) {
              const proceed = await confirm(
                { summary: `${label(source)} ${op.name.replaceAll("_", " ")} ${JSON.stringify(input)}` },
                { yes: Boolean(options.yes), dryRun: Boolean(options.dryRun), interactive: Boolean(io.stdin?.isTTY) && isTty, output: io.stderr as NodeJS.WritableStream as never },
              );
              if (!proceed) return;
            }
            const result = await runOperation(op as Operation, await context(source), input);
            const saved = await saveFileResult(result, typeof options.to === "string" ? options.to : io.cwd ?? process.cwd());
            await emit(command, saved ?? result);
          },
        }).copyInheritedSettings(namespace);
      if (FILE_OPERATIONS.has(operation.name)) generated.option("--to <dir>", "Folder to save the file in (default: here)");
      namespace.addCommand(generated);
    }
  }

  // Kernel Operations live in the Worker; the CLI calls them over /mcp.
  const cloud = async <T>(task: (session: CloudSession) => Promise<T>) => {
    const session = await openCloud(requireCloud(cloudTarget(io.env, await config())), io.fetch);
    try {
      return await task(session);
    } finally {
      await session.close().catch(() => undefined);
    }
  };
  const emitTool = async (command: Command, name: string, args: Record<string, unknown>) => {
    const result = await cloud((session) => session.call(name, args));
    if (format(command) === "table" && result.text) await print(io, `${result.text.trimEnd()}\n`, opts(command).output);
    else await emit(command, result.structured);
  };

  program
    .command("changes")
    .description("What changed since a date: deadlines, grades, staff notices (from your Worker)")
    .option("--since <when>", "ISO date or timestamp, e.g. 2026-12-01")
    .option("--unit <code>", "Only this unit")
    .option("--limit <n>", "At most this many", (raw) => positiveInt(raw, "--limit"))
    .action(async (options: { since?: string; unit?: string; limit?: number }, command: Command) => {
      await emitTool(command, "changes_since", { ...(options.since ? { since: options.since } : {}), ...(options.unit ? { course: options.unit } : {}), ...(options.limit ? { limit: options.limit } : {}) });
    });

  program
    .command("briefs")
    .description("Digests and summaries your Worker wrote (unread by default)")
    .option("--all", "Include read briefs")
    .action(async (options: { all?: boolean }, command: Command) => {
      await emitTool(command, "get_briefs", { unreadOnly: !options.all });
    });

  program
    .command("memory")
    .description("What your agents remember about you and your units")
    .option("--unit <code>", "Only entries about this unit")
    .option("--stale", "Only entries that may be out of date")
    .action(async (options: { unit?: string; stale?: boolean }, command: Command) => {
      await emitTool(command, "get_memory", { ...(options.unit ? { course: options.unit } : {}), ...(options.stale ? { staleOnly: true } : {}) });
    });

  const cloudCommand = program.command("cloud").description("Call any tool on your unicorn Worker");
  cloudCommand
    .command("tools")
    .description("List the Worker's MCP tools")
    .action(async (_options: unknown, command: Command) => {
      await emit(command, { tools: await cloud((session) => session.listTools()) });
    });
  cloudCommand
    .command("call")
    .description("Call one Worker tool with JSON arguments")
    .argument("<tool>", "Tool name, as `unicorn cloud tools` lists it")
    .argument("[json]", "Arguments as a JSON object", "{}")
    .action(async (tool: string, json: string, _options: unknown, command: Command) => {
      let args: unknown;
      try {
        args = JSON.parse(json);
      } catch {
        throw new CliError("usage", "The arguments are not valid JSON.");
      }
      if (!args || typeof args !== "object" || Array.isArray(args)) throw new CliError("usage", "The arguments must be a JSON object.");
      await emitTool(command, tool, args as Record<string, unknown>);
    });

  registerAuth(program, io, { path, config, sources, emit, note });

  program
    .command("setup")
    .description("Deploy or upgrade your own unicorn Worker on Cloudflare from this package")
    .option("--dir <path>", "Where to keep the Worker project (default ~/.local/share/unicorn/worker)")
    .option("--sources <list>", "Sources to onboard, e.g. ed,moodle")
    .option("--timezone <zone>", "IANA time zone, e.g. Australia/Melbourne")
    .action(async (options: { dir?: string; sources?: string; timezone?: string }, command: Command) => {
      const code = await runSetup({ packageRoot: io.packageRoot, env: io.env, ...(io.home ? { home: io.home } : {}), ...options, yes: Boolean(opts(command).yes), log: (line) => io.stderr.write(`${line}\n`) });
      if (code !== 0) throw new CliError("upstream", `Setup stopped (exit ${code}).`);
    });

  program
    .command("commands")
    .description("The full command tree as JSON, for agents")
    .action(async () => {
      await print(io, `${JSON.stringify(describeProgram(program), null, isTty ? 2 : undefined)}\n`);
    });

  const skills = program.command("skills").description("Agent skill files");
  skills
    .command("generate")
    .description("Print SKILL.md for coding agents, rendered from the command tree")
    .action(async (_options: unknown, command: Command) => {
      await print(io, renderUnicornSkill(describeProgram(program)), opts(command).output);
    });

  return program;
}

/** Operations whose result is a file: the CLI writes it to disk instead of printing bytes. */
const FILE_OPERATIONS = new Set(["file", "task_sheet"]);

/** Save `{ name, bytes: Uint8Array }` (OnTrack) or `{ name, blob: base64 }` (Moodle) to `dir`. */
export async function saveFileResult(result: unknown, dir: string): Promise<{ saved: string; name: string; bytes: number; mimeType?: string } | undefined> {
  if (!result || typeof result !== "object") return undefined;
  const file = result as { name?: unknown; bytes?: unknown; blob?: unknown; mimeType?: unknown };
  if (typeof file.name !== "string") return undefined;
  const data = file.bytes instanceof Uint8Array ? file.bytes : typeof file.blob === "string" ? Buffer.from(file.blob, "base64") : undefined;
  if (!data) return undefined;
  const { basename, join, resolve } = await import("node:path");
  const { mkdir, writeFile } = await import("node:fs/promises");
  const name = basename(file.name).replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_") || "download";
  await mkdir(dir, { recursive: true });
  const path = resolve(join(dir, name));
  await writeFile(path, data);
  return { saved: path, name, bytes: data.byteLength, ...(typeof file.mimeType === "string" ? { mimeType: file.mimeType } : {}) };
}

const CATALOG_PACKAGES: Record<SourceId, string> = { moodle: "moodle-cli/core", ed: "edstem-cli/core", ontrack: "ontrack/core" };

interface AuthDeps {
  path: string;
  config: () => Promise<UnicornConfig>;
  sources: () => Promise<SourceSetup>;
  emit: (command: Command, value: unknown) => Promise<void>;
  note: (text: string) => void;
}

function registerAuth(program: Command, io: CliIo, deps: AuthDeps): void {
  const auth = program.command("auth").description("Sign in on this machine; your Worker signs in on its own");
  const ui = () => createUi({ ...(io.stdin ? { input: io.stdin } : {}), output: io.stderr as never, env: io.env as NodeJS.ProcessEnv });
  const save = async (change: (config: UnicornConfig) => void) => {
    const config = structuredClone(await deps.config());
    change(config);
    await writeConfig(deps.path, config);
  };
  const secret = async (fromStdin: boolean | undefined, message: string) => {
    if (fromStdin) return (await readAll(io.stdin ?? process.stdin)).trim();
    const prompt = ui();
    if (!prompt.interactive) throw new CliError("usage", `${message} is required.`, "Pipe it in with --token-stdin.");
    return (await prompt.password(message)).trim();
  };

  auth
    .command("status")
    .description("Which sources this machine can reach, and from where")
    .action(async (_options: unknown, command: Command) => {
      const setup = await deps.sources();
      const config = await deps.config();
      const cloud = cloudTarget(io.env, config);
      await deps.emit(command, {
        sources: [
          { source: "moodle", ready: configured(setup, "moodle"), site: setup.moodle.baseUrl ?? null, signIn: "env MOODLE_SESSION, moodle-cli's session cache, or browser cookies" },
          { source: "ed", ready: configured(setup, "ed"), site: setup.ed.apiBaseUrl, signIn: setup.ed.from ?? null },
          { source: "ontrack", ready: configured(setup, "ontrack"), site: setup.ontrack.baseUrl ?? null, signIn: setup.ontrack.from ?? null },
          { source: "cloud", ready: Boolean(cloud), site: cloud?.url ?? null, signIn: cloud ? "MCP token" : null },
        ],
        config: deps.path,
      });
    });

  auth
    .command("moodle")
    .description("Sign in to Moodle: reuses your browser's session, or opens a browser to sign in")
    .option("--url <url>", "Your Moodle site, e.g. https://learning.monash.edu")
    .action(async (options: { url?: string }, command: Command) => {
      const setup = await deps.sources();
      let url = options.url?.trim() || setup.moodle.baseUrl;
      if (!url) {
        const prompt = ui();
        if (!prompt.interactive) throw new CliError("usage", "--url is required.");
        url = await prompt.text("Your Moodle site address", { placeholder: "https://learning.example.edu" });
      }
      const baseUrl = httpsUrl(url, "--url");
      const { getAuthenticatedSessionWithBrowserFallback } = await import("moodle-cli/sign-in");
      deps.note(`Signing in to ${new URL(baseUrl).host}…`);
      let session;
      try {
        session = await getAuthenticatedSessionWithBrowserFallback(baseUrl, { env: { ...io.env }, captureMobileToken: true, onBrowserOpened: (opened) => deps.note(`Opened ${new URL(opened).host} in a browser. Sign in there.`) });
      } catch (error) {
        throw new CliError("auth", `Moodle sign-in failed: ${(error as Error).message}`);
      }
      await save((config) => {
        config.moodle = { baseUrl };
      });
      await deps.emit(command, { source: "moodle", site: baseUrl, signedIn: true, userid: session.userid });
    });

  auth
    .command("ed")
    .description("Save an Ed API token (Ed > Settings > API tokens)")
    .option("--region <region>", "au, us or eu", "au")
    .option("--token-stdin", "Read the token from stdin")
    .action(async (options: { region: string; tokenStdin?: boolean }, command: Command) => {
      const { ED_REGIONS, EdClient, isEdRegion } = await import("edstem-cli/core");
      if (!isEdRegion(options.region)) throw new CliError("usage", "--region must be au, us or eu.");
      const token = await secret(options.tokenStdin, `Ed API token (from ${ED_REGIONS[options.region].tokenUrl})`);
      if (!token) throw new CliError("usage", "The token is empty.");
      const client = new EdClient({ token, apiBaseUrl: ED_REGIONS[options.region].apiBaseUrl, ...(io.fetch ? { fetch: io.fetch } : {}) });
      const user = await client.fetchUser().catch((error: unknown) => {
        throw new CliError("auth", `Ed refused the token: ${(error as Error).message}`);
      });
      await save((config) => {
        config.ed = { token, region: options.region };
      });
      await deps.emit(command, { source: "ed", region: options.region, signedIn: true, name: (user as { user?: { name?: string } }).user?.name ?? null });
    });

  auth
    .command("ontrack")
    .description("Sign in to OnTrack: with Okta (OKTA_USERNAME, OKTA_PASSWORD, OKTA_TOTP_SECRET) or a pasted auth token")
    .option("--url <url>", "Your OnTrack site, e.g. https://ontrack.infotech.monash.edu")
    .option("--username <name>", "OnTrack username, when pasting a token")
    .option("--token-stdin", "Read the auth token from stdin")
    .action(async (options: { url?: string; username?: string; tokenStdin?: boolean }, command: Command) => {
      const setup = await deps.sources();
      const url = options.url?.trim() || setup.ontrack.baseUrl;
      if (!url) throw new CliError("usage", "--url is required.");
      const baseUrl = httpsUrl(url, "--url");
      let username: string;
      let token: string;
      const okta = { username: io.env.OKTA_USERNAME?.trim(), password: io.env.OKTA_PASSWORD, totpSecret: io.env.OKTA_TOTP_SECRET?.trim() };
      if (!options.username && okta.username && okta.password && okta.totpSecret) {
        const { signInToOnTrack } = await import("ontrack/core");
        deps.note(`Signing in to ${new URL(baseUrl).host} through Okta…`);
        try {
          const session = await signInToOnTrack({ baseUrl, credentials: okta as { username: string; password: string; totpSecret: string }, ...(io.fetch ? { fetch: io.fetch as never } : {}), onProgress: deps.note });
          [username, token] = [session.username, session.accessToken];
        } catch (error) {
          // Never retried: a rejected password retried can lock the account.
          throw new CliError("auth", `Okta sign-in to OnTrack failed: ${(error as Error).message}`);
        }
      } else {
        username = options.username?.trim() || (await textOrFail(ui(), "OnTrack username"));
        token = await secret(options.tokenStdin, "OnTrack auth token");
      }
      const { HttpClient, OnTrackClient, OnTrackService, createClock } = await import("ontrack/core");
      const service = new OnTrackService({ current: { baseUrl, username } }, new OnTrackClient(new HttpClient({ baseUrl, credentials: { username, accessToken: token }, ...(io.fetch ? { fetch: io.fetch } : {}) })), createClock());
      await service.projects({ includeInactive: false }).catch((error: unknown) => {
        throw new CliError("auth", `OnTrack refused the sign-in: ${(error as Error).message}`);
      });
      await save((config) => {
        config.ontrack = { baseUrl, username, token };
      });
      await deps.emit(command, { source: "ontrack", site: baseUrl, username, signedIn: true });
    });

  auth
    .command("cloud")
    .description("Link your unicorn Worker, for changes, briefs and memory")
    .option("--url <url>", "Your Worker, e.g. https://unicorn.you.workers.dev")
    .option("--token-stdin", "Read the MCP_TOKEN from stdin")
    .action(async (options: { url?: string; tokenStdin?: boolean }, command: Command) => {
      const url = options.url?.trim() || (await textOrFail(ui(), "Worker address"));
      const target = { url: httpsUrl(url, "--url").replace(/\/+$/, ""), token: await secret(options.tokenStdin, "MCP_TOKEN") };
      const session = await openCloud(target, io.fetch);
      const tools = await session.listTools().finally(() => session.close().catch(() => undefined));
      await save((config) => {
        config.cloud = target;
      });
      await deps.emit(command, { source: "cloud", site: target.url, linked: true, tools: tools.length });
    });

  auth
    .command("logout")
    .description("Forget the credentials unicorn saved for one source")
    .argument("<source>", "moodle, ed, ontrack or cloud")
    .action(async (source: string, _options: unknown, command: Command) => {
      if (!["moodle", "ed", "ontrack", "cloud"].includes(source)) throw new CliError("usage", "source must be moodle, ed, ontrack or cloud.");
      await save((config) => {
        delete config[source as keyof UnicornConfig];
      });
      if (source === "moodle") {
        const { invalidateCachedSession } = await import("moodle-cli/sign-in");
        const baseUrl = (await deps.sources()).moodle.baseUrl;
        if (baseUrl) await invalidateCachedSession(baseUrl).catch(() => undefined);
      }
      await deps.emit(command, { source, signedOut: true });
    });
}

async function textOrFail(ui: ReturnType<typeof createUi>, message: string): Promise<string> {
  if (!ui.interactive) throw new CliError("usage", `${message} is required.`);
  return (await ui.text(message)).trim();
}

function httpsUrl(value: string, flag: string): string {
  let url: URL;
  try {
    url = new URL(/^[a-z]+:\/\//i.test(value) ? value : `https://${value}`);
  } catch {
    throw new CliError("usage", `${flag} is not a URL.`);
  }
  if (url.protocol !== "https:") throw new CliError("usage", `${flag} must be an https:// address.`);
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

function positiveInt(raw: string, flag: string): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) throw new CliError("usage", `${flag} must be a positive whole number.`);
  return value;
}

/** A table reads one list: unwrap `{ units: [...] }`, keeping the list when it is the only one. */
export function tableShape(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const entries = Object.entries(value as Record<string, unknown>);
  const lists = entries.filter(([, entry]) => Array.isArray(entry));
  if (lists.length === 1 && entries.every(([key, entry]) => Array.isArray(entry) || key === "total" || key === "errors" || typeof entry !== "object")) {
    return lists[0]![1];
  }
  return value;
}

async function print(io: CliIo, text: string, output?: unknown): Promise<void> {
  if (typeof output === "string" && output) await writeOutput(text, { output });
  else io.stdout.write(text);
}

async function readAll(stream: NodeJS.ReadableStream): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  return Buffer.concat(chunks).toString("utf8");
}

const KNOWN = new Set<string>(ERROR_CODES);

/** Map each source core's errors onto the shared exit codes. */
export function toCliError(error: unknown): CliError {
  if (error instanceof CliError) return error;
  if (error instanceof OperationInputError) return new CliError("usage", error.message);
  if (error && typeof error === "object") {
    const candidate = error as { name?: string; code?: unknown; kind?: unknown; message?: string; hint?: unknown };
    const message = candidate.message ?? String(error);
    const hint = typeof candidate.hint === "string" ? candidate.hint : undefined;
    if (candidate.name === "EdAuthExpiredError" || candidate.kind === "auth_expired") return new CliError("auth", message, "Run `unicorn auth ed` with a fresh token.");
    if (candidate.name === "EdCourseNotFoundError" || candidate.name === "ReferenceError" && /not found|no .* match/i.test(message)) return new CliError("not_found", message);
    if (candidate.kind === "network") return new CliError("network", message);
    if (candidate.name === "EdApiError") return new CliError("upstream", message);
    if (candidate.name === "AuthError") return new CliError("auth", message, hint);
    if (typeof candidate.code === "string" && KNOWN.has(candidate.code)) return new CliError(candidate.code as ErrorCode, message, hint);
    if (candidate.name === "TypeError" && /fetch failed/i.test(message)) return new CliError("network", "The network request failed.");
  }
  return normalizeError(error);
}

export { CATALOGS };
