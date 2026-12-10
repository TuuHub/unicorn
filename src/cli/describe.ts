import type { Command, Option } from "commander";

import { isMutating } from "@bunizao/cli-kit/program";

import { label, SOURCE_IDS, sourceOperations } from "./sources";

// `unicorn commands` and the generated SKILL.md both render from the live command tree, which
// itself renders from the source catalogs, so a new upstream Operation shows up in all three.

export interface CommandNode {
  name: string;
  description: string;
  arguments?: { name: string; required: boolean; variadic: boolean; description?: string }[];
  options?: { flags: string; description?: string; required?: true; choices?: readonly string[] }[];
  mutating?: true;
  locality?: "local" | "worker" | "local+worker";
  commands?: CommandNode[];
}

export interface ProgramNode {
  name: string;
  version: string;
  description: string;
  exitCodes: Record<string, number>;
  commands: CommandNode[];
}

/** Commands that run on the student's Worker; the rest run on this machine. */
const WORKER = new Set(["sync", "changes", "briefs", "memory", "plan", "settings", "sources", "open", "worker"]);
const BOTH = new Set(["status", "setup"]);

export function describeProgram(program: Command): ProgramNode {
  return {
    name: program.name(),
    version: program.version() ?? "",
    description: program.description(),
    exitCodes: { ok: 0, network_or_unexpected: 1, usage: 2, auth: 3, not_found: 4, upstream: 5, cancelled: 130 },
    commands: program.commands.filter((command) => command.name() !== "help").map((command) => describe(command, true)),
  };
}

function describe(command: Command, top: boolean): CommandNode {
  const node: CommandNode = { name: command.name(), description: command.description() };
  const args = command.registeredArguments.map((argument) => ({
    name: argument.name(),
    required: argument.required,
    variadic: argument.variadic,
    ...(argument.description ? { description: argument.description } : {}),
  }));
  if (args.length) node.arguments = args;
  const options = command.options
    .filter((option: Option) => !option.hidden)
    .map((option: Option) => ({
      flags: option.flags,
      ...(option.description ? { description: option.description } : {}),
      ...(option.mandatory ? { required: true as const } : {}),
      ...(option.argChoices ? { choices: option.argChoices } : {}),
    }));
  if (options.length) node.options = options;
  if (isMutating(command)) node.mutating = true;
  if (top) node.locality = WORKER.has(command.name()) ? "worker" : BOTH.has(command.name()) ? "local+worker" : "local";
  const children = command.commands.filter((child) => child.name() !== "help").map((child) => describe(child, false));
  if (children.length) node.commands = children;
  return node;
}

/** SKILL.md for shell agents (Claude Code, Codex): what people say, what to run, the rules. */
export function renderUnicornSkill(program: ProgramNode): string {
  const lines = [
    "---",
    "name: unicorn",
    "description: Reads and acts on a university student's Moodle, Ed Discussion and OnTrack from one CLI, and manages the memory, change feed and sync of their unicorn Worker. Use when the user asks what is due, about a unit (e.g. FIT2094), grades, announcements, forum threads, OnTrack tasks, what changed, to submit or download coursework, to reply on a forum, or to remember something.",
    "---",
    "",
    "# unicorn",
    "",
    `\`unicorn\` ${program.version} runs every Moodle, Ed and OnTrack Operation on this machine, and reaches the student's Worker for memory, history and sync. Output is JSON when piped, so read it directly.`,
    "",
    "## What people say, what to run",
    "",
    "Name the unit by its code; unicorn finds which source holds the thing.",
    "",
    "| They say | Run |",
    "| --- | --- |",
    "| what's due / deadlines this week | `unicorn due --days 7` |",
    "| my units / what am I enrolled in | `unicorn units` |",
    "| tell me about FIT2094 | `unicorn FIT2094` |",
    "| my marks / grades | `unicorn grades [UNIT]` |",
    "| announcements / news | `unicorn news [UNIT]` |",
    "| what's on the forum | `unicorn threads [UNIT]` |",
    "| find the week 5 slides / the thread about X | `unicorn find \"QUERY\" [UNIT]` |",
    "| read thread 42 / task 1.1P / that activity | `unicorn read UNIT#42`, `unicorn read UNIT 1.1P` |",
    "| hand in my report | `unicorn submit UNIT TASK FILE... --dry-run`, then `--yes` |",
    "| get the task sheet / the slides | `unicorn download UNIT [ITEM] --to DIR` |",
    "| reply to that thread / tell my tutor | `unicorn reply UNIT#42 -m \"TEXT\"`, `unicorn reply UNIT TASK -m \"TEXT\"` |",
    "| ask on the forum | `unicorn ask UNIT \"TITLE\" -m \"TEXT\"` |",
    "| what changed since Monday | `unicorn changes --since YYYY-MM-DD` |",
    "| what do you remember about me | `unicorn memory`, `unicorn memory search \"QUERY\"` |",
    "| remember that ... | `unicorn memory add \"FACT\" [--unit UNIT]` |",
    "| that's wrong, forget it | `unicorn memory forget ID` |",
    "| digests / summaries | `unicorn briefs` |",
    "| refresh / sync now | `unicorn sync` |",
    "| is everything working | `unicorn status` |",
    "",
    "## Every source Operation",
    "",
    "Each source's full catalog is mounted under its namespace. Arguments and flags come from the Operation's input schema; `unicorn SOURCE COMMAND --help` shows them.",
    "",
  ];
  for (const source of SOURCE_IDS) {
    lines.push(`### ${label(source)}`, "", "| Command | Does | Writes |", "| --- | --- | --- |");
    for (const operation of sourceOperations(source)) {
      const args = (operation.args ?? []).map((arg) => ` ${arg.toUpperCase()}`).join("");
      lines.push(`| \`unicorn ${source} ${operation.name.replaceAll("_", "-")}${args}\` | ${(operation.what ?? operation.title ?? "").replaceAll("|", "\\|")} | ${operation.destructive ? "yes, cannot be undone" : operation.mutates ? "yes" : ""} |`);
    }
    lines.push("");
  }
  lines.push(
    "## Rules",
    "",
    "- A command marked as writing changes something other people can see. Run it with `--dry-run` first, show the user the plan, and only add `--yes` after they agree. Without `--yes` a write from a pipe exits 2 and changes nothing.",
    "- When a result has `ambiguous: true` (exit 2), show the `candidates` and ask which one; never pick for the user.",
    "- A result with `errors` still holds the sources that answered; tell the user which source failed.",
    "- Exit code 3 means a source needs signing in: tell the user to run `unicorn auth login SOURCE`; never ask for their password.",
    "- `status`, `sync`, `changes`, `briefs`, `memory`, `plan`, `settings` and `sources` need a linked Worker (`unicorn auth login worker`). Sync, settings and sources also need its admin token (`unicorn auth login worker --admin`).",
    "- Downloads never replace a file unless `--force` is given.",
    "",
    "## Setup",
    "",
    "```sh",
    "npm install -g @tuuhub/unicorn",
    "unicorn auth login   # pick Moodle, Ed, OnTrack or your Worker",
    "unicorn auth status --check",
    "```",
    "",
    "`unicorn commands` prints the full command tree as JSON.",
    "",
  );
  return lines.join("\n");
}
