import type { Command } from "commander";

import { CliError } from "@bunizao/cli-kit/errors";
import { runOperation } from "@bunizao/cli-kit/operations";
import { render, resolveFormat, writeOutput, type OutputFormat } from "@bunizao/cli-kit/output";
import { createUi, type Ui } from "@bunizao/cli-kit/ui";

import { configPath, readConfig, writeConfig, type Env, type UnicornConfig } from "./config";
import { toCliError } from "./errors";
import { configured, label, resolveSetup, sourceContext, sourceOperations, type SourceId, type SourceSetup } from "./sources";
import { openWorker, requireAdmin, requireWorker, workerHttp, workerTarget, type WorkerSession } from "./worker";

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

export interface SourceError {
  source: SourceId;
  error: string;
}

/** What a write is about to do, in the words a person checks before saying yes. */
export interface Plan {
  /** A verb phrase: "Submit to OnTrack", "Post on Ed". */
  action: string;
  /** What it lands on: "FIT1045 1.1P Hello World". */
  target: string;
  /** One fact per line: each file with its size, the status it becomes. */
  details?: readonly string[];
  /** Other people will see it and it cannot be taken back from here. */
  irreversible?: boolean;
}

/**
 * Everything a command needs: configuration, signed-in sources, the Worker, output and the one
 * gate every write passes through. One per invocation; sign-ins and config are read at most once.
 */
export class Runtime {
  readonly path: string;
  readonly isTty: boolean;
  /** A person is at the keyboard: prompts may be asked. Never true in a pipe or under an agent. */
  readonly interactive: boolean;
  private loaded: Promise<UnicornConfig> | undefined;
  private setup: Promise<SourceSetup> | undefined;
  private readonly contexts = new Map<SourceId, Promise<unknown>>();

  constructor(readonly io: CliIo) {
    this.path = configPath(io.env, io.home);
    this.isTty = Boolean(io.stdout.isTTY);
    this.interactive = Boolean(io.stdin?.isTTY) && Boolean(io.stderr.isTTY);
  }

  now(): Date {
    return this.io.now?.() ?? new Date();
  }

  cwd(): string {
    return this.io.cwd ?? process.cwd();
  }

  config(): Promise<UnicornConfig> {
    return (this.loaded ??= readConfig(this.path));
  }

  async save(change: (config: UnicornConfig) => void): Promise<void> {
    const config = structuredClone(await this.config());
    change(config);
    await writeConfig(this.path, config);
    this.loaded = Promise.resolve(config);
    this.setup = undefined;
    this.contexts.clear();
  }

  async sources(): Promise<SourceSetup> {
    return (this.setup ??= resolveSetup({ env: this.io.env, config: await this.config(), ...(this.io.home ? { home: this.io.home } : {}) }));
  }

  /** The signed-in client or service of one source, created on first use. */
  client(source: SourceId): Promise<unknown> {
    let pending = this.contexts.get(source);
    if (!pending) {
      pending = (async () =>
        sourceContext(source, await this.sources(), {
          env: this.io.env,
          config: await this.config(),
          cwd: this.cwd(),
          say: (message) => this.note(message),
          ...(this.io.home ? { home: this.io.home } : {}),
          ...(this.io.fetch ? { fetch: this.io.fetch } : {}),
        }))();
      this.contexts.set(source, pending);
    }
    return pending;
  }

  /** Run one Operation of a source catalog in-process, with this machine's sign-in. */
  async run(source: SourceId, name: string, input: Record<string, unknown> = {}): Promise<unknown> {
    const operation = sourceOperations(source).find((candidate) => candidate.name === name);
    if (!operation) throw new CliError("unexpected", `${label(source)} has no ${name} Operation.`);
    return runOperation(operation, await this.client(source), input);
  }

  /** Each source in parallel; one that fails or is not set up never hides the others. */
  async across<T>(wanted: readonly SourceId[], task: (source: SourceId) => Promise<T>): Promise<{ results: Map<SourceId, T>; errors: SourceError[] }> {
    const setup = await this.sources();
    const active = wanted.filter((source) => configured(setup, source));
    if (active.length === 0) {
      throw new CliError("auth", wanted.length === 3 ? "No source is set up on this machine." : `${wanted.map(label).join(" and ")} ${wanted.length > 1 ? "are" : "is"} not set up on this machine.`, "Run `unicorn auth login` to sign in.");
    }
    const settled = await Promise.allSettled(active.map(task));
    const results = new Map<SourceId, T>();
    const errors: SourceError[] = [];
    let first: CliError | undefined;
    settled.forEach((outcome, index) => {
      const source = active[index]!;
      if (outcome.status === "fulfilled") {
        results.set(source, outcome.value);
        return;
      }
      const failure = toCliError(outcome.reason);
      first ??= failure;
      errors.push({ source, error: failure.message });
    });
    if (results.size === 0 && first) {
      throw new CliError(first.code, errors.map((entry) => `${label(entry.source)}: ${entry.error}`).join("; "), first.hint);
    }
    return { results, errors };
  }

  // --- The Worker ---------------------------------------------------------------------------

  async worker<T>(task: (session: WorkerSession) => Promise<T>, surface: "door" | "admin" = "door"): Promise<T> {
    const linked = workerTarget(this.io.env, await this.config());
    const target = surface === "admin" ? requireAdmin(linked) : requireWorker(linked);
    const session = await openWorker(target, this.io.fetch, surface);
    try {
      return await task(session);
    } finally {
      await session.close().catch(() => undefined);
    }
  }

  async workerHttp(path: string, init: { method?: string } = {}): Promise<{ status: number; body: unknown }> {
    return workerHttp(requireAdmin(workerTarget(this.io.env, await this.config())), path, { ...init, admin: true }, this.io.fetch);
  }

  // --- Output -------------------------------------------------------------------------------

  opts(command: Command): Record<string, unknown> {
    return command.optsWithGlobals() as Record<string, unknown>;
  }

  format(command: Command): OutputFormat {
    return resolveFormat(this.opts(command) as { json?: boolean; yaml?: boolean; table?: boolean }, this.isTty);
  }

  /**
   * Print a result. A pipe gets compact JSON. A terminal gets tables: one list as one table,
   * several lists each under its own heading, so `unicorn` reads as a page instead of a dump.
   */
  async emit(command: Command, value: unknown, text?: string): Promise<void> {
    const options = this.opts(command);
    const format = this.format(command);
    if (format === "table" && text !== undefined) return this.print(`${text.trimEnd()}\n`, options.output);
    const fields = typeof options.fields === "string" ? options.fields.split(",").map((field) => field.trim()).filter(Boolean) : undefined;
    const width = this.io.stdout.columns;
    const one = (shaped: unknown) =>
      render(shaped, { format, ...(fields ? { fields } : {}), pretty: format === "json" && this.isTty, omitEmpty: format === "table", ...(width ? { width } : {}) });
    let body: string;
    if (format !== "table") body = one(value);
    else {
      const { sections, errors } = pageShape(value);
      body = sections.length === 1 && !sections[0]!.title ? one(sections[0]!.value) : sections.map((section) => `${section.title}\n${one(section.value)}`.trimEnd()).join("\n\n");
      // A source that failed is a warning beside the result, not a row in it.
      for (const entry of errors) this.io.stderr.write(`warning: ${label(entry.source)}: ${entry.error}\n`);
    }
    await this.print(`${body}${body.endsWith("\n") ? "" : "\n"}`, options.output);
  }

  async print(text: string, output?: unknown): Promise<void> {
    if (typeof output === "string" && output) await writeOutput(text, { output });
    else this.io.stdout.write(text);
  }

  /** Progress for a person. Silent in a pipe, so `--json` output and agent transcripts stay clean. */
  note(text: string): void {
    if (this.io.stderr.isTTY) this.io.stderr.write(`${text}\n`);
  }

  ui(): Ui {
    return createUi({ ...(this.io.stdin ? { input: this.io.stdin } : {}), output: this.io.stderr as never, env: this.io.env as NodeJS.ProcessEnv, interactive: this.interactive });
  }

  // --- Writes -------------------------------------------------------------------------------

  /**
   * The gate every write passes through. `--dry-run` prints the plan and stops. `--yes` goes
   * ahead. A person at a terminal sees the plan and is asked. Anything else (a pipe, an agent)
   * is refused with the plan in the error, because a silent write is worse than a failed one.
   */
  async gate(command: Command, plan: Plan): Promise<boolean> {
    const options = this.opts(command);
    if (options.dryRun) {
      await this.emit(command, { dry_run: true, would: plan }, `Would ${lowerFirst(plan.action)}: ${plan.target}${planBody(plan)}\nNothing was sent. Run it again without --dry-run to go ahead.`);
      return false;
    }
    if (options.yes) return true;
    if (!this.interactive) {
      throw new CliError("usage", `${plan.action} needs confirming: ${plan.target}.`, "Add --dry-run to see the plan, or --yes to go ahead.");
    }
    const ui = this.ui();
    ui.note(`${plan.action}: ${plan.target}${planBody(plan)}${plan.irreversible ? "\n\nThis cannot be undone from here." : ""}`, "Plan");
    const agreed = await ui.confirm("Go ahead?", { initial: false });
    if (!agreed) this.io.stderr.write("Nothing was sent.\n");
    return agreed;
  }
}

function planBody(plan: Plan): string {
  return plan.details?.length ? `\n${plan.details.map((line) => `  ${line}`).join("\n")}` : "";
}

function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
}

interface Section {
  title: string;
  value: unknown;
}

const TITLES: Record<string, string> = { due: "Due", units: "Units", moodle: "Moodle", ed: "Ed", ontrack: "OnTrack", threads: "Threads", tasks: "Tasks", candidates: "Candidates", sources: "Sources", worker: "Worker" };

/** Split a result into the tables a person reads: every list or object under its own heading. */
export function pageShape(value: unknown): { sections: Section[]; errors: SourceError[] } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { sections: [{ title: "", value }], errors: [] };
  const record = value as Record<string, unknown>;
  const errors = Array.isArray(record.errors) ? (record.errors as SourceError[]).filter((entry) => entry && typeof entry.error === "string" && typeof entry.source === "string") : [];
  const entries = Object.entries(record).filter(([key]) => key !== "errors" || errors.length === 0);
  const nested = entries.filter(([, entry]) => entry !== null && typeof entry === "object");
  const scalars = entries.filter(([, entry]) => entry === null || typeof entry !== "object");
  if (nested.length === 0) return { sections: [{ title: "", value: Object.fromEntries(entries) }], errors };
  if (nested.length === 1 && Array.isArray(nested[0]![1]) && scalars.every(([key]) => key === "total" || key === "dry_run")) {
    return { sections: [{ title: "", value: nested[0]![1] }], errors };
  }
  const sections: Section[] = [];
  if (scalars.length) sections.push({ title: "", value: Object.fromEntries(scalars) });
  for (const [key, entry] of nested) {
    if (Array.isArray(entry) && entry.length === 0) continue;
    sections.push({ title: TITLES[key] ?? key.charAt(0).toUpperCase() + key.slice(1).replaceAll("_", " "), value: entry });
  }
  if (sections.length === 0) sections.push({ title: "", value: "Nothing to show." });
  if (sections.length === 1) sections[0]!.title = "";
  return { sections, errors };
}
