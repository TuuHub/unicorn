#!/usr/bin/env node
// `unicorn`: the student's campus in a terminal, for them and for an agent that has a shell.
//
// It is thin on purpose. Pages, actions, rules and sign-ins to the sites live in the student's own
// unicorn; what is here is what only their computer can do: files, a browser, and waiting.

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join, relative, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { parse, readValues, type Fields } from "./args";
import { call, type Answer } from "./client";
import { isNewer, newestVersion, PACKAGE, realTools, setup, upgrade, type Tools } from "./deploy";
import { CliError, EXIT } from "./errors";
import { forgetLogin, loginPath, originOf, reach, readLogin, signIn } from "./login";
import { plain, styled } from "./screen";

declare const __VERSION__: string;
const VERSION = typeof __VERSION__ === "string" ? __VERSION__ : "0.0.0";

export const HELP = `unicorn: Moodle, Ed and OnTrack in your terminal, through your own unicorn.

Read
  unicorn                                 your units and what is due
  unicorn FIT2004/grades                  any page, by its address or a Moodle or Ed link
  unicorn search "hash table" FIT2004     find pages; leave out the unit to search them all
  unicorn changes                         what is new in the last 7 days (--days 14, --since <cursor>)
  unicorn pull <page> [folder]            save a page and its files here (--mine: also what you handed in)

Do
  unicorn act submit <page> report.pdf    hand in a file
  unicorn act reply <page> --body @a.md   what a flag takes can come from a file, or from - (stdin)
  unicorn act                             everything you can do, and on which pages
  Your rules decide what asks you first. --preview shows what would be sent, and sends nothing.

Your unicorn
  unicorn setup                           put one on your own Cloudflare account, which is free
  unicorn upgrade                         update it
  unicorn login <address>                 connect this computer to it, in your browser
  unicorn status, unicorn logout

Every page lists the pages under it. A page's options are flags: unicorn FIT2004/ed --limit 50.
Exit codes: 0 done, 2 wrong usage, 3 sign in, 4 no such page, 5 a site refused, 75 waiting for your yes.
`;

const COMMANDS = ["fetch", "search", "changes", "act", "pull", "setup", "upgrade", "login", "logout", "status", "help"];

export interface Io {
  argv: readonly string[];
  env: Record<string, string | undefined>;
  cwd: string;
  out(text: string): void;
  err(text: string): void;
  /** A person is reading: colours, the browser opens, and an action waits for their yes. */
  person: boolean;
  stdin(): string;
  open(url: string): void;
  ask?(question: string): Promise<string>;
  /** Cloudflare and npm, for setup and upgrade. The real ones unless a test brings its own. */
  tools?: Tools;
}

export async function run(io: Io): Promise<number> {
  try {
    return await dispatch(io);
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    io.err(`${error.message}\n${error.hint ? `${error.hint}\n` : ""}`);
    return EXIT[error.kind];
  }
}

async function dispatch(io: Io): Promise<number> {
  const { words, flags } = parse(io.argv);
  if (flags.version) return io.out(`${VERSION}\n`), 0;
  const [first = "", ...rest] = words;
  if (flags.help || first === "help") return io.out(HELP), 0;
  switch (first) {
    case "setup":
    case "upgrade":
      if (rest.length) throw new CliError("usage", `unicorn ${first} takes no words, only flags.`, "--name, --account" + (first === "setup" ? ", --timezone" : ""));
      if (first === "setup") return install(io, flags);
      {
        const ended = await upgrade(io, VERSION, flags, io.tools ?? realTools(io));
        return typeof ended === "number" ? ended : 0;
      }
    case "login":
      return login(io, rest[0]);
    case "logout":
      io.out(forgetLogin(io.env) ? "Signed out on this computer. To disconnect it for good, remove it on your panel's Connect page.\n" : "This computer wasn't connected.\n");
      return 0;
    case "status":
      return status(io);
    case "search": {
      const unit = rest.length > 1 && /^\/?[A-Za-z]{3,4}\d{4}$/.test(rest.at(-1)!) ? rest.pop()!.replace("/", "") : undefined;
      if (!rest.length) throw new CliError("usage", "Search for what?", 'unicorn search "hash table" FIT2004');
      return show(io, await ask(io, "search", { query: rest.join(" "), ...(unit ? { unit } : {}), ...(flags.limit ? { limit: Number(flags.limit) } : {}) }));
    }
    case "changes":
      return show(io, await ask(io, "changes", { ...(flags.since ? { cursor: String(flags.since) } : {}), ...(flags.days ? { days: Number(flags.days) } : {}) }));
    case "act":
      return act(io, rest, flags);
    case "pull":
      return pull(io, rest, flags);
    default: {
      const page = first === "fetch" ? (rest[0] ?? "/") : first;
      const near = first !== "fetch" && /^[a-z]+$/.test(first) ? COMMANDS.find((name) => distance(name, first) <= 2) : undefined;
      if (words.length > (first === "fetch" ? 2 : 1)) throw new CliError("usage", `"${first}" is not a command.`, near ? `Did you mean: unicorn ${[near, ...rest].join(" ")}` : "unicorn --help lists them. A page is one word: unicorn FIT2004/grades");
      const answer = await ask(io, "fetch", { path: page, ...(Object.keys(flags).length ? { options: flags } : {}) });
      return show(io, answer, near && answer.failed ? `Did you mean: unicorn ${near}` : undefined);
    }
  }
}

function ask(io: Io, tool: Parameters<typeof call>[0], args: Record<string, unknown>): Promise<Answer> {
  return call(tool, args, io.env, VERSION);
}

/** "No path /x.", "Moodle: No item matches '1'." */
const NOT_THERE = /^(?:(?:Moodle|Ed|OnTrack): )?(?:No path|No [\w ]+ match(?:es)?\b|unicorn doesn't know that link|.*\b(?:404|not found)\b)/i;

function show(io: Io, answer: Answer, hint?: string): number {
  const text = `${plain(answer.text).trimEnd()}\n`;
  if (!answer.failed) return io.out(io.person ? styled(text) : text), 0;
  io.err(`${text}${hint ? `${hint}\n` : ""}`);
  const code = (answer.meta.error as { code?: string } | undefined)?.code;
  return code === "SOURCE_SIGN_IN" ? EXIT.auth : NOT_THERE.test(answer.text) ? EXIT.not_found : EXIT.site;
}

// --- doing ---------------------------------------------------------------------------------------

/** `act <action> <page> [files] [--field value]`: sends the files, then does it or waits for a yes. */
async function act(io: Io, [action, path, ...files]: string[], { preview, wait, ...given }: Fields): Promise<number> {
  if (!action || !path) return show(io, await ask(io, "act", { action: action ?? "", path: "" }));
  const local = new Map(files.map((file) => [basename(file), readLocal(io, file)]));
  if (local.size < files.length) throw new CliError("usage", "Two of the files have the same name. Rename one.");
  const fields = { ...readValues(given, (file) => resolve(io.cwd, file), io.stdin), ...(files.length ? { files: [...local.keys()] } : {}) };
  const request = { action, path, fields, ...(preview ? { preview: true } : {}) };

  let answer = await ask(io, "act", files.length ? { ...request, fields: { ...fields, reupload: true } } : request);
  const links = answer.meta.links as Array<{ name: string; url: string }> | undefined;
  if (links?.length) {
    for (const { name, url } of links) {
      const bytes = local.get(name)!;
      const sent = await reach(url, { method: "PUT", body: bytes as unknown as BodyInit });
      if (!sent.ok) throw new CliError("failed", `${name} didn't arrive: ${plain(await sent.text()).trim()}`);
      io.err(`Sent ${name} to your unicorn, ${size(bytes.length)}, SHA-256 ${createHash("sha256").update(bytes).digest("hex").slice(0, 12)}…\n`);
    }
    answer = await ask(io, "act", request);
  }
  if (!answer.meta.held) return show(io, answer);
  return decided(io, answer, wait === true);
}

/** The student's rule says to ask first. Their yes is on the panel, where an agent can't press it. */
async function decided(io: Io, answer: Answer, wait: boolean): Promise<number> {
  const id = String(answer.meta.id);
  const panel = `${readLogin(io.env)!.origin}/panel/agent/`;
  io.out(`${plain(String(answer.meta.question))}\n\nNothing is sent until you say yes: ${panel}\n`);
  if (!io.person && !wait) {
    io.out(`Waiting for the student. To wait here, add --wait. To look again: unicorn waiting/${id}\n`);
    return EXIT.waiting;
  }
  if (io.person) io.open(panel);
  io.err("Waiting for your answer. Ctrl-C stops waiting; the question stays on your panel.\n");
  let misses = 0;
  for (let pause = 1_000; ; pause = Math.min(pause * 1.3, 10_000)) {
    await new Promise((done) => setTimeout(done, pause));
    let now: Answer;
    try {
      now = await ask(io, "fetch", { path: `/waiting/${id}` });
      misses = 0;
    } catch (error) {
      // A laptop that slept or changed networks: their answer is safe on the panel, so keep asking.
      if (!(error instanceof CliError) || error.kind !== "failed") throw error;
      if ((misses += 1) >= 10) throw new CliError("waiting", `${error.message} Nothing is lost: the question is still on your panel.`, `To look again: unicorn waiting/${id}`);
      continue;
    }
    if (now.meta.decision === "pending") continue;
    if (now.failed) return show(io, now);
    io.out(`${plain(now.text)}\n`);
    return now.meta.decision === "approved" ? 0 : now.meta.decision === "rejected" ? EXIT.failed : EXIT.site;
  }
}

function readLocal(io: Io, file: string): Buffer {
  const path = resolve(io.cwd, file);
  if (!statSync(path, { throwIfNoEntry: false })?.isFile()) throw new CliError("usage", `There is no file ${file} here.`);
  return readFileSync(path);
}

// --- files ---------------------------------------------------------------------------------------

/** A page as a .md file, with the files it names next to it; or one file. */
async function pull(io: Io, [page, into = "."]: string[], { mine, ...flags }: Fields): Promise<number> {
  if (!page) throw new CliError("usage", "Pull which page?", "unicorn pull FIT2099/ontrack/5.1P");
  const folder = resolve(io.cwd, into);
  const top = await ask(io, "fetch", { path: page, options: { ...flags, pull: "" } });
  if (top.failed) return show(io, top);
  mkdirSync(folder, { recursive: true });
  const saved: string[] = [];
  /** What went wrong, or null once the file is here. */
  const keep = async (answer: Answer): Promise<string | null> => {
    const file = answer.meta.file as { url: string } | undefined;
    if (!file) return plain(answer.text).split("\n")[0]!;
    const response = await reach(file.url);
    if (!response.ok) return plain(await response.text()).trim();
    const name = /filename\*=UTF-8''([^;]+)/.exec(response.headers.get("content-disposition") ?? "")?.[1];
    saved.push(save(folder, name ? decodeURIComponent(name) : "file", new Uint8Array(await response.arrayBuffer())));
    return null;
  };
  const missed: string[] = [];
  if (top.meta.file) {
    const problem = await keep(top);
    if (problem) throw new CliError("site", problem);
  } else {
    const name = `${page.replace(/^https?:\/\/[^/]+/i, "").split(/[/?#]/).filter(Boolean).slice(-2).join("-") || "campus"}.md`;
    saved.push(save(folder, name, Buffer.from(`${plain(top.text).trimEnd()}\n`)));
    const { files, own } = filesOn(top.text);
    for (const path of mine ? [...files, ...own] : files) {
      const problem = await keep(await ask(io, "fetch", { path, options: { pull: "" } }));
      // A task often has no sheet, or no files from staff: its page says so, and that is no failure.
      if (problem && !/\bno (task )?(sheet|files|resources)\b/i.test(problem)) missed.push(`${path}: ${problem}`);
    }
    if (own.length && !mine) io.err(`Left out ${own.length === 1 ? "the file" : `the ${own.length} files`} you handed in. To save ${own.length === 1 ? "it" : "them"} too, add --mine.\n`);
  }
  io.out(`${saved.join("\n")}\n`);
  if (missed.length) io.err(`Not saved:\n${missed.join("\n")}\n`);
  return missed.length ? EXIT.site : 0;
}

/** The files a page names, as paths: those from the unit, and those the student handed in. */
export function filesOn(text: string): { files: string[]; own: string[] } {
  const [own, rest] = [/^\s*Handed in: /, /^(?!\s*Handed in: )/].map((side) => text.split("\n").filter((line) => side.test(line)).join("\n"));
  return { files: paths(rest!), own: paths(own!) };
}

function paths(text: string): string[] {
  const found = text.match(/\/moodle\/items\/\d+\/file\b|\/files\/[^\s⟫]+|https:\/\/[^\s⟫]+\/(?:pluginfile|webservice\/pluginfile)\.php\/[^\s⟫]+|\/[A-Z]{3,4}\d{4}\/ontrack\/[^\s/]+\/(?:sheet|files)\b/g) ?? [];
  // A path at the end of a clause takes the comma with it.
  return [...new Set(found.map((path) => path.replace(/[.,;:)'"]+$/, "")))];
}

/** Never writes over a file that is different: the student may have worked in it. */
function save(folder: string, name: string, bytes: Uint8Array): string {
  const safe = basename(plain(name).replace(/[\\/:]/g, "_")).replace(/^\.+/, "") || "file";
  const kind = extname(safe);
  for (let copy = 1; ; copy += 1) {
    const path = join(folder, copy === 1 ? safe : `${safe.slice(0, safe.length - kind.length)} (${copy})${kind}`);
    const there = statSync(path, { throwIfNoEntry: false });
    if (there && !(there.isFile() && Buffer.from(bytes).equals(readFileSync(path)))) continue;
    if (!there) writeFileSync(path, bytes, { flag: "wx" });
    const near = relative(process.cwd(), path);
    return `${near.startsWith("..") ? path : near}  ${size(bytes.length)}${there ? ", already here" : ""}`;
  }
}

function size(bytes: number): string {
  return bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

// --- their unicorn -------------------------------------------------------------------------------

/** `setup`, then what only the student can do: their password, the three sites, their AI app. */
async function install(io: Io, flags: Fields): Promise<number> {
  const { url, password, secretsFile } = await setup(io, VERSION, flags, io.tools ?? realTools(io));
  if (!password) return 0;
  io.out(`
Your Unicorn is running: ${url}/panel

${io.person ? `Your password: ${password}\nIt is also in ${secretsFile}. Keep it.` : `The password is the ADMIN_TOKEN line in ${secretsFile}. Tell the student where it is; don't read it out.`}

1. Sign in on your panel, then to Moodle, Ed and OnTrack on Connect.
2. Add ${url}/mcp to Claude or ChatGPT as a custom connector.
3. For a terminal: npm install -g ${PACKAGE}, then unicorn login ${url}
`);
  if (!io.person) return 0;
  io.open(`${url}/panel/connect`);
  return 0;
}

// --- this computer -------------------------------------------------------------------------------

async function login(io: Io, address?: string): Promise<number> {
  const given = address ?? readLogin(io.env)?.origin;
  if (!given) throw new CliError("usage", "Which unicorn is yours?", "unicorn login https://unicorn.<you>.workers.dev");
  const { origin } = await signIn(originOf(given), {
    env: io.env,
    open: io.open,
    say: (text) => io.err(`${text}\n`),
    ...(io.ask ? { paste: () => io.ask!("If the browser is on another computer, paste the address it ends up at: ") } : {}),
  });
  io.out(`Connected to ${origin}. Try: unicorn\n`);
  return 0;
}

async function status(io: Io): Promise<number> {
  const known = readLogin(io.env);
  if (!known) throw new CliError("auth", "This computer isn't connected to your unicorn yet.", "Run: unicorn login https://<your unicorn's address>");
  const health = (await (await reach(`${known.origin}/health`)).json().catch(() => ({}))) as { version?: string; scheduler?: string };
  const changes = await ask(io, "changes", { days: 1 });
  const newest = await newestVersion();
  const update = newest && [health.version ?? VERSION, VERSION].some((version) => isNewer(newest, version)) ? `Unicorn ${newest} is out. To update: npx ${PACKAGE}@latest upgrade\n` : "";
  const read = changes.text.split("\n").filter((line) => /^(Last read|Not connected|.*sign in)/i.test(line));
  io.out(`Your unicorn: ${known.origin}, version ${health.version ?? "unknown"}. This command: ${VERSION}.\n${update}${plain(read.join("\n"))}\nPanel: ${known.origin}/panel\nSign-in: ${io.env.UNICORN_TOKEN ? "UNICORN_TOKEN" : loginPath(io.env)}\n`);
  return 0;
}

function distance(a: string, b: string): number {
  let row = [...Array(b.length + 1).keys()];
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length]!;
}

// --- the process ---------------------------------------------------------------------------------

function openInBrowser(url: string): void {
  const [command, ...args] = process.platform === "darwin" ? ["open", url] : process.platform === "win32" ? ["rundll32", "url.dll,FileProtocolHandler", url] : ["xdg-open", url];
  spawn(command!, args, { stdio: "ignore", detached: true }).on("error", () => undefined).unref();
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const person = Boolean(process.stdout.isTTY && process.stdin.isTTY) && !process.env.CLAUDECODE;
  process.stdout.on("error", (error: NodeJS.ErrnoException) => process.exit(error.code === "EPIPE" ? 0 : 1));
  process.exitCode = await run({
    argv: process.argv.slice(2),
    env: process.env,
    cwd: process.cwd(),
    out: (text) => void process.stdout.write(text),
    err: (text) => void process.stderr.write(text),
    person,
    stdin: () => readFileSync(0, "utf8"),
    open: openInBrowser,
    ...(person
      ? {
          ask: async (question: string) => {
            const line = createInterface({ input: process.stdin, output: process.stderr });
            try {
              return await line.question(question);
            } finally {
              line.close();
            }
          },
        }
      : {}),
  });
  // A question still open on the terminal must not keep a finished command alive.
  process.stdin.unref?.();
}
