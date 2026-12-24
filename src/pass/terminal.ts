// What a page says, for the `unicorn` command (src/cli). Pages are written for an agent that calls
// tools: "fetch with options", "tell the student". In a terminal the reader is the student, or an
// agent with a shell, and what helps them is the command to type. Only Unicorn's own words change;
// what other people wrote stands between ⟪ ⟫ and stays as it is.

import type { Operation } from "@bunizao/cli-kit/operations";
import { jsonSchema } from "@bunizao/cli-kit/operations";

const flag = (name: string, value: string) => (value === "true" ? `--${dashed(name)}` : `--${dashed(name)} ${value.replaceAll('"', "")}`);
const shell = (address: string) => (/^[\w/.:%@~+=-]+$/.test(address) ? address : `'${address.replaceAll("'", "%27")}'`);

const WORDS: Array<[RegExp, string | ((...found: string[]) => string)]> = [
  [/fetch (\/\S+) with options \{"(\w+)": ([^}]*)\}/g, (_all, path, name, value) => `unicorn ${path} ${flag(name!, value!)}`],
  [/fetch(?: again| the same path)? with options \{"(\w+)": ([^}]*)\}/g, (_all, name, value) => `add ${flag(name!, value!)}`],
  [/To read it, fetch (\S+)/g, (_all, address) => `To read it: unicorn ${shell(address!)}`],
  [/Paths start at \/: fetch "\/" to see the units\./g, "unicorn on its own shows your units."],
  [/Fetch "\/" to start\./g, "unicorn on its own shows your units."],
  [/Call changes with cursor "([^"]*)" for the rest\./g, "For the rest: unicorn changes --since $1"],
  [/Cursor for next time: "([^"]*)"/g, "What is new after this: unicorn changes --since $1"],
  [/ can be out of date: tell the student\./g, " can be out of date."],
  [/If the student has done something on a site since,/g, "If you did something on a site since,"],
  [/What you asked the student to approve,/g, "What needed your yes,"],
  [/Ask the student to sign in/g, "Sign in"],
  [/The student can sign in/g, "Sign in"],
  [/The student is ([^\n]+?)\.(?=\n|$)/g, "Signed in as $1."],
  [/They see and edit it at/g, "You can edit it at"],
  [/They see it at (\S+), with your name on the change, and can undo it there\./g, "See it or undo it at $1"],
  [/Where the marker gave no reason for lost marks, say so, and don't put one in their mouth\./g, "Where no reason stands next to lost marks, the marker gave none."],
  [/Nothing on it yet\. When the student [^\n]*/g, "Nothing on it yet."],
  [/^# The student's own page$/gm, "# Your own page"],
  [/The student's rules let you do this without asking\./g, "Your rules let it go without asking."],
  [/Call act again without preview and the student is asked\./g, "Without --preview it asks you first."],
  [/Call act again without preview to do it\./g, "Without --preview it is done."],
  [/ for agents\. Tell them what you would have done, so they can do it themselves\./g, ". Your rules are on your panel, or do it on the site itself."],
  [/The student (can|said|has|wants)\b/g, (_all, verb) => `You ${verb === "has" ? "have" : verb === "wants" ? "want" : verb}`],
  [/\bthe student (can|said|has|takes|decides)\b/g, (_all, verb) => `you ${verb === "has" ? "have" : verb!.replace(/s$/, "")}`],
  [/The student's own page: how they like [^\n]*/g, "Your own page: how you like to be helped, goals, teammates, this week's plan, notes. Also who you are on each site."],
  [/\(options?: ([^)]*)\)/g, (_all, list) => `(${list!.split(", ").map((option) => option.replace(/^[a-z]\w*/, (name) => `--${dashed(name)}`)).join(", ")})`],
  [/The student's\b/g, "Your"],
  [/\b(the|a) student's\b/g, (all, article) => (article === "the" ? "your" : all!)],
  [/\bto the student\b/g, "to you"],
  [/, as the student\b/g, ", as you"],
];

export function forTerminal(text: string): string {
  return text
    .split(/(⟪[^⟫]*⟫)/)
    .map((part) => (part.startsWith("⟪") ? part : WORDS.reduce((said, [found, words]) => said.replace(found, words as string), part)))
    .join("");
}

/** /:unit/ontrack/:task as somebody would type it: /<unit>/ontrack/<task>. */
export function placeInTerminal(pattern: string): string {
  return pattern.replace(/:(\w+)/g, (_all, name: string) => `<${name === "ref" ? "id" : name}>`);
}

/** An action's fields as flags. The words around them stay; files are named after the page. */
export function fieldsInTerminal(fields: string, operation: Operation | undefined): string {
  if (fields === "none") return "";
  const names = operation ? [...Object.keys(jsonSchema(operation.input, "input").properties ?? {}).filter((name) => name !== "files" && name !== "task"), "queries"] : ["section", "text"];
  // Not inside brackets: those explain a field or list what it can be.
  return fields
    .split(/(\([^)]*\))/)
    .map((part) => (part.startsWith("(") ? part : part.replace(/\w+/g, (word) => (names.includes(word) ? `--${dashed(word)}` : word))))
    .join("")
    .replace("files (names)", "files");
}

function dashed(name: string): string {
  return name.replace(/([a-z])([A-Z])/g, "$1-$2").replaceAll("_", "-").toLowerCase();
}
