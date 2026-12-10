import type { Command } from "commander";

import { CliError, exitCodeFor, isInformationalExit } from "@bunizao/cli-kit/errors";
import { examples, helpSection } from "@bunizao/cli-kit/help";
import { formatFromArgv, render } from "@bunizao/cli-kit/output";
import { createProgram } from "@bunizao/cli-kit/program";

import { registerAuth } from "./auth-commands";
import { describeProgram, renderUnicornSkill } from "./describe";
import { AmbiguousError, toCliError } from "./errors";
import { Runtime, type CliIo } from "./runtime";
import { registerSources } from "./source-commands";
import { CATALOGS } from "./sources";
import { registerStudy } from "./study";
import { looksLikeUnitCode } from "./units";
import { registerWorker } from "./worker-commands";

export type { CliIo } from "./runtime";
export { saveFileResult } from "./files";
export { toCliError } from "./errors";
export { pageShape } from "./runtime";

const DESCRIPTION = "Moodle, Ed Discussion and OnTrack in one command, plus the unicorn Worker that remembers your units.";

/** Run the CLI and return its exit code. Errors render once on stderr, never with a credential. */
export async function runCli(io: CliIo): Promise<number> {
  const program = buildProgram(io);
  try {
    const args = rewriteUnitShortcut(io.argv, program);
    await program.parseAsync(args, { from: "user" });
    return 0;
  } catch (error) {
    if (isInformationalExit(error)) return 0;
    const failure = toCliError(error);
    if (failure instanceof AmbiguousError) {
      // The candidates are the result: a person reads them as a table, an agent as JSON.
      const format = formatFromArgv(io.argv, Boolean(io.stdout.isTTY));
      const body = format === "table" ? render(failure.candidates, { format, omitEmpty: true }) : render({ ambiguous: true, candidates: failure.candidates }, { format });
      io.stdout.write(`${body}${body.endsWith("\n") ? "" : "\n"}`);
    }
    io.stderr.write(`error: ${failure.message}\n${failure.hint ? `hint: ${failure.hint}\n` : ""}`);
    return exitCodeFor(failure.code);
  }
}

const TAKES_VALUE = new Set(["--fields", "-o", "--output"]);

/** Index of the first word that is a command, past global flags and their values. */
function firstWord(argv: readonly string[]): number {
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (TAKES_VALUE.has(arg)) index += 1;
    else if (!arg.startsWith("-")) return index;
  }
  return -1;
}

/**
 * `unicorn FIT2094` is `unicorn unit FIT2094`, unless a command already has that name. Any other
 * unknown first word is a usage error here, because the root command has an action of its own and
 * commander would report a mistyped command as "too many arguments".
 */
export function rewriteUnitShortcut(argv: readonly string[], program: Command): string[] {
  const first = firstWord(argv);
  if (first === -1) return [...argv];
  const word = argv[first]!;
  const names = program.commands.flatMap((command) => [command.name(), ...command.aliases()]);
  if (names.includes(word) || word === "help") return [...argv];
  if (looksLikeUnitCode(word)) return [...argv.slice(0, first), "unit", ...argv.slice(first)];
  const close = names.filter((name) => name.startsWith(word.slice(0, 3)) || word.startsWith(name));
  throw new CliError("usage", `Unknown command "${word}".`, close.length ? `Did you mean ${close.map((name) => `\`unicorn ${name}\``).join(" or ")}?` : "Run `unicorn --help` to see the commands. A unit code such as FIT2094 works too.");
}

export function buildProgram(io: CliIo): Command {
  const program = createProgram({ name: "unicorn", version: io.version, description: DESCRIPTION });
  program.configureOutput({
    writeOut: (text) => io.stdout.write(text),
    writeErr: (text) => io.stderr.write(text),
    outputError: () => undefined,
  });
  program.showSuggestionAfterError(true);
  examples(program, [
    "unicorn  # what is due, and your units",
    "unicorn FIT2094  # one unit across Moodle, Ed and OnTrack",
    "unicorn submit FIT1045 1.1P report.pdf  # shows the plan, then asks",
    'unicorn memory add "FIT2094 exam is closed book" --unit FIT2094',
    "unicorn auth login  # start here",
  ]);

  const rt = new Runtime(io);

  // Registration order is help order: what a student does daily first, plumbing last.
  registerStudy(program, rt);
  registerSources(program, rt);
  registerWorker(program, rt);
  registerAuth(program, rt);

  helpSection(
    program
      .command("commands")
      .description("The full command tree as JSON, for agents")
      .action(async () => {
        await rt.print(`${JSON.stringify(describeProgram(program), null, rt.isTty ? 2 : undefined)}\n`);
      }),
    "For agents",
  );

  const skills = helpSection(program.command("skills").description("The skill file that teaches a coding agent to use unicorn"), "For agents");
  skills
    .command("generate")
    .description("Print SKILL.md, rendered from the command tree")
    .action(async (_options: unknown, command: Command) => {
      await rt.print(renderUnicornSkill(describeProgram(program)), rt.opts(command).output);
    });

  return program;
}

export { CATALOGS };
