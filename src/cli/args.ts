// What was typed, as words and flags. There is no list of a page's options or an action's fields
// here: every flag goes to unicorn as it is, and the page or action that takes it checks it, so an
// old copy of this command can use a page that is new.

import { readFileSync } from "node:fs";
import { CliError } from "./errors";

export type Fields = Record<string, string | boolean | string[]>;

export interface Typed {
  words: string[];
  flags: Fields;
}

/** Flags that take no value. Any other flag takes the next word, or `--flag=value`. */
const SWITCHES = new Set([
  "help", "version", "wait", "preview", "fresh", "mine",
  "final", "replace", "reupload", "accept-statement", "accept-tii-eula", "private", "anonymous", "amend", "all", "outline", "answered",
]);

export function parse(argv: readonly string[]): Typed {
  const words: string[] = [];
  const flags: Fields = {};
  for (let index = 0; index < argv.length; index += 1) {
    const word = argv[index]!;
    if (word === "--") {
      words.push(...argv.slice(index + 1));
      break;
    }
    if (word === "-h" || word === "-V") {
      flags[word === "-h" ? "help" : "version"] = true;
      continue;
    }
    if (!word.startsWith("--")) {
      words.push(word);
      continue;
    }
    const equals = word.indexOf("=");
    const name = word.slice(2, equals === -1 ? undefined : equals);
    const next = argv[index + 1];
    let value: string | true;
    if (equals !== -1) value = word.slice(equals + 1);
    else if (SWITCHES.has(name)) value = true;
    else if (next === undefined || next.startsWith("--")) throw new CliError("usage", `--${name} needs a value.`);
    else {
      value = next;
      index += 1;
    }
    const before = flags[name];
    flags[name] = before === undefined ? value : [...(Array.isArray(before) ? before : [String(before)]), String(value)];
  }
  return { words, flags };
}

/** `--body @reply.md` is what is in the file, `--body -` what is piped in, `--body @@name` is "@name". */
export function readValues(flags: Fields, cwd: (path: string) => string, stdin: () => string): Fields {
  const read = (name: string, value: string): string => {
    if (value === "-") return stdin();
    if (value.startsWith("@@")) return value.slice(1);
    if (!value.startsWith("@")) return value;
    try {
      return readFileSync(cwd(value.slice(1)), "utf8");
    } catch {
      throw new CliError("usage", `--${name}: there is no file ${value.slice(1)}.`, `To send the words as they are, write --${name} "@${value}".`);
    }
  };
  return Object.fromEntries(
    Object.entries(flags).map(([name, value]) => [name, Array.isArray(value) ? value.map((entry) => read(name, entry)) : typeof value === "string" ? read(name, value) : value]),
  );
}
