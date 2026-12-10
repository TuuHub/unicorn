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
  locality?: "local" | "cloud" | "local+cloud";
  commands?: CommandNode[];
}

export interface ProgramNode {
  name: string;
  version: string;
  description: string;
  exitCodes: Record<string, number>;
  commands: CommandNode[];
}

const CLOUD = new Set(["changes", "briefs", "memory", "cloud"]);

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
  if (top) node.locality = CLOUD.has(command.name()) ? "cloud" : command.name() === "setup" ? "local+cloud" : "local";
  const children = command.commands.filter((child) => child.name() !== "help").map((child) => describe(child, false));
  if (children.length) node.commands = children;
  return node;
}

/** SKILL.md for shell agents (Claude Code, Codex): what people say, what to run, the rules. */
export function renderUnicornSkill(program: ProgramNode): string {
  const lines = [
    "---",
    "name: unicorn",
    "description: Reads and acts on a university student's Moodle, Ed Discussion and OnTrack from one CLI, and reads the memory and change feed in their unicorn Worker. Use when the user asks what is due, about a unit (e.g. FIT2094), grades, announcements, forum threads, OnTrack tasks, what changed, or to submit or download coursework.",
    "---",
    "",
    "# unicorn",
    "",
    `\`unicorn\` ${program.version} runs every Moodle, Ed and OnTrack Operation on this machine, and reaches the student's Worker for memory and history. Output is JSON when piped, so read it directly.`,
    "",
    "## What people say, what to run",
    "",
    "| They say | Run |",
    "| --- | --- |",
    "| what's due / deadlines this week | `unicorn due --days 7` |",
    "| my units / what am I enrolled in | `unicorn units` |",
    "| tell me about FIT2094 | `unicorn FIT2094` |",
    "| my marks / grades | `unicorn grades [UNIT]` |",
    "| announcements / news | `unicorn news [UNIT]` |",
    "| find the week 5 slides / the thread about X | `unicorn find \"QUERY\" [UNIT]` |",
    "| what changed since Monday | `unicorn changes --since YYYY-MM-DD` |",
    "| what do you remember about me | `unicorn memory` |",
    "| digests / summaries | `unicorn briefs` |",
    "",
    "## Every source Operation",
    "",
    "Each source's full catalog is mounted under its namespace. Arguments and flags come from the Operation's input schema; `unicorn <source> <command> --help` shows them.",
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
    "- A command marked as writing changes something other people can see. Run it with `--dry-run` first, show the user the plan, and only add `--yes` after they agree.",
    "- When a result has `ambiguous: true`, show the `candidates` and ask which one; never pick for the user.",
    "- A result with `errors` still holds the sources that answered; tell the user which source failed.",
    "- Exit code 3 means a source needs signing in: tell the user to run `unicorn auth <source>`; never ask for their password.",
    "- `changes`, `briefs` and `memory` need a linked Worker (`unicorn auth cloud`).",
    "",
    "## Setup",
    "",
    "```sh",
    "npm install -g @tuuhub/unicorn",
    "unicorn auth moodle --url https://your.moodle.site",
    "unicorn auth ed",
    "unicorn auth ontrack --url https://your.ontrack.site",
    "unicorn auth status",
    "```",
    "",
    "`unicorn commands` prints the full command tree as JSON.",
    "",
  );
  return lines.join("\n");
}
