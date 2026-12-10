import type { Command } from "commander";

import { helpSection } from "@bunizao/cli-kit/help";
import { operationCommand } from "@bunizao/cli-kit/operation-command";
import { jsonSchema, runOperation, type Operation, type OperationSchema } from "@bunizao/cli-kit/operations";

import { saveFileResult } from "./files";
import type { Plan, Runtime } from "./runtime";
import { label, SOURCE_IDS, sourceOperations, type SourceId } from "./sources";

// Layer 2 (ADR-0054 item 4): every Operation each source core exports, under the source's
// namespace and under the Operation's own name, so the CLI, the MCP tools and the generated skill
// share one vocabulary. Nothing here is written by hand per Operation.

const CATALOG_PACKAGES: Record<SourceId, string> = { moodle: "moodle-cli/core", ed: "edstem-cli/core", ontrack: "ontrack/core" };

/** Help text for inputs a source's schema leaves undescribed. */
const OPTION_HELP: Record<string, string> = {
  "moodle.submit.text": "Online text to save with the submission",
  "moodle.submit.text-file": "Read the online text from a file (.html is sent as HTML)",
  "moodle.submit.final": "Also submit for grading, which Moodle cannot undo",
  "moodle.submit.replace": "Remove the files already in the submission first",
  "moodle.submit.accept-statement": "Tick the submission statement when the site requires one",
};

/**
 * Some Operations plan before they act, with a `dry_run` input. The CLI already has `--dry-run`
 * for every write, so that input comes off the generated command and follows the global flag.
 */
function withoutInput(operation: Operation, property: string): Operation {
  const standard = operation.input["~standard"];
  const input: OperationSchema = {
    "~standard": {
      ...standard,
      jsonSchema: {
        input: (options) => strip(standard.jsonSchema!.input(options), property),
        output: (options) => standard.jsonSchema!.output(options),
      },
    },
  };
  return { ...operation, input };
}

function strip(schema: Record<string, unknown>, property: string): Record<string, unknown> {
  const properties = { ...((schema.properties ?? {}) as Record<string, unknown>) };
  delete properties[property];
  return { ...schema, properties, required: ((schema.required ?? []) as string[]).filter((name) => name !== property) };
}

function plansItself(operation: Operation): boolean {
  const properties = (jsonSchema(operation.input, "input").properties ?? {}) as Record<string, unknown>;
  return "dry_run" in properties;
}

/** An Operation whose result is a file to save: `file`, `task_sheet`, `task_files`, `unit_files`. */
const isFileOperation = (operation: Operation) => !operation.output && !operation.mutates && /^(file|.+_sheet|.+_files)$/.test(operation.name) && !/^list_/.test(operation.name);

/**
 * Reads whose only side effect is the read receipt a browser would also leave. Asking "Go ahead?"
 * before showing a comment history would make reading feel like writing.
 */
const READ_RECEIPTS = new Set(["ontrack.chat"]);

const writes = (source: SourceId, operation: Operation) => Boolean(operation.mutates || operation.destructive) && !READ_RECEIPTS.has(`${source}.${operation.name}`);

function planFor(source: SourceId, operation: Operation, input: Record<string, unknown>): Plan {
  const positional = (operation.args ?? []).map((name) => input[name]).flat().filter((value) => value !== undefined).map(String);
  const rest = Object.entries(input).filter(([key, value]) => !(operation.args ?? []).includes(key) && value !== undefined && value !== false && key !== "dry_run");
  return {
    action: `${label(source)}: ${(operation.title ?? operation.name.replaceAll("_", " ")).toLowerCase()}`,
    target: positional.join(" ") || "your account",
    details: rest.map(([key, value]) => `${key.replaceAll("_", " ")}: ${typeof value === "string" ? value : JSON.stringify(value)}`),
    irreversible: Boolean(operation.destructive),
  };
}

export function registerSources(program: Command, rt: Runtime): void {
  for (const source of SOURCE_IDS) {
    const namespace = helpSection(program.command(source).description(`Everything ${label(source)} can do, one command per Operation of ${CATALOG_PACKAGES[source]}`), "Sources");
    for (const operation of sourceOperations(source)) {
      const selfPlanning = plansItself(operation);
      const generated = operationCommand(selfPlanning ? withoutInput(operation, "dry_run") : operation, {
        action: async (input, _op, command) => {
          const options = rt.opts(command);
          const context = await rt.client(source);
          if (writes(source, operation)) {
            // An Operation that can plan shows its own plan: the files as the source will take them.
            if (selfPlanning && !options.dryRun) await runOperation(operation, context, { ...input, dry_run: true });
            if (selfPlanning && options.dryRun) {
              await rt.emit(command, { dry_run: true, would: await runOperation(operation, context, { ...input, dry_run: true }) });
              return;
            }
            if (!(await rt.gate(command, planFor(source, operation, input)))) return;
          }
          const result = await runOperation(operation, context, selfPlanning ? { ...input, dry_run: false } : input);
          // Bytes are saved, never printed, whichever Operation returned them.
          const saved = await saveFileResult(result, typeof options.to === "string" ? options.to : rt.cwd(), { force: Boolean(options.force) });
          await rt.emit(command, saved ?? result, typeof result === "string" ? result : undefined);
        },
        // addCommand does not pass settings down, so copy the program's: exitOverride keeps a
        // usage error on exit code 2, and the output config keeps it on our stderr.
      }).copyInheritedSettings(namespace);
      for (const option of generated.options) {
        const help = OPTION_HELP[`${source}.${operation.name}.${option.long?.replace(/^--/, "")}`];
        if (help && !option.description) option.description = help;
      }
      if (isFileOperation(operation)) generated.option("--to <dir>", "Folder to save the file in (default: here)").option("--force", "Replace a file that already exists");
      namespace.addCommand(generated);
      helpSection(generated, writes(source, operation) ? "Writes (shown as a plan first; --yes to skip the question)" : "Reads");
    }
  }
}
