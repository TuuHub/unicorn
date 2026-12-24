// `unicorn setup` and `unicorn upgrade`: unicorn on the student's own Cloudflare account.
//
// The package carries the finished Worker, panel and migrations, so nothing is built here. Cloudflare's
// own tool, wrangler, does the sign-in and the uploads. What is running is asked of Cloudflare each
// time and never kept on this computer: an upgrade uses the database and the connected apps the
// Worker has now, whichever computer it is run from.

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Fields } from "./args";
import { CliError, EXIT } from "./errors";
import type { Io } from "./main";
import { plain } from "./screen";
import type { Env } from "./shared";

declare const __WRANGLER__: string;
/** The wrangler this package was built and tried with. */
const WRANGLER = typeof __WRANGLER__ === "string" ? __WRANGLER__ : "4.151.3";
export const PACKAGE = "@tuuhub/unicorn";
const SECRETS = ["ADMIN_TOKEN", "MCP_TOKEN"];

export interface Ran {
  ok: boolean;
  out: string;
  problems: string;
}

/** The programs and places this uses, so a test can stand in for Cloudflare and npm. */
export interface Tools {
  /** The folder of this package, with dist/ and migrations/ in it. */
  root: string;
  home: string;
  wrangler(args: string[], options: { cwd: string; env?: Env }): Promise<Ran>;
  /** Cloudflare's sign-in, on this terminal and in the browser. */
  signIn(cwd: string): Promise<boolean>;
  /** The newest published version, or null when npm can't be asked. */
  newest(): Promise<string | null>;
  /** Runs a newer version of this command instead. */
  handOver(version: string, args: string[]): Promise<number>;
  /** How long to wait between looks at a Worker that was just put there. */
  pause: number;
}

interface Config {
  name: string;
  main: string;
  assets: { directory: string };
  migrations: Array<{ tag: string }>;
  kv_namespaces: Array<{ binding: string; id?: string }>;
  d1_databases: Array<{ binding: string; database_name: string; database_id?: string; migrations_dir: string }>;
}

/** The Worker that is on Cloudflare now. */
interface Running {
  versionId: string;
  /** unicorn's own version, or null for one put there some other way. */
  version: string | null;
  database: string;
  apps: string | null;
  secrets: string[];
  objects: string | null;
}

interface Account {
  id: string;
  name: string;
  running: Running | null;
}

export interface Installed {
  url: string;
  /** The panel password, when this run made the Worker. */
  password?: string;
  secretsFile: string;
}

/** Puts unicorn on Cloudflare, or repairs and updates the one that is there. Safe to run again. */
export async function setup(io: Io, version: string, flags: Fields, tools: Tools): Promise<Installed> {
  const { name, account, zone } = readFlags(flags, ["name", "account", "timezone"], io.env);
  return inFolder(async (folder) => {
    const cloudflare = await connect(io, tools, folder, name, account);
    if (cloudflare.account.running) io.err(`${name} is already there, version ${cloudflare.account.running.version ?? "unknown"}. Updating it; your sign-ins and settings stay.\n`);
    return install(io, tools, version, name, cloudflare, zone);
  });
}

/** Updates the unicorn that is running. Never makes a new one, so a wrong name or account can't. */
export async function upgrade(io: Io, version: string, flags: Fields, tools: Tools): Promise<Installed | number> {
  const { name, account } = readFlags(flags, ["name", "account"], io.env);
  const clone = existsSync(join(tools.root, "src/cli/main.ts"));
  const newest = clone ? null : await tools.newest();
  if (!clone) {
    if (newest && isNewer(newest, version)) {
      io.err(`Unicorn ${newest} is out. Using it.\n`);
      return tools.handOver(newest, ["upgrade", "--name", name, ...(account ? ["--account", account] : [])]);
    }
    if (!newest) io.err("Couldn't ask npm whether there is a newer version.\n");
  }
  return inFolder(async (folder) => {
    const cloudflare = await connect(io, tools, folder, name, account);
    const { running } = cloudflare.account;
    if (!running) throw new CliError("not_found", `There is no ${name} in the Cloudflare account ${cloudflare.account.name}.`, "To make one: unicorn setup. If yours has another name or is in another account, add --name or --account.");
    // A clone's version says little about what is in it, so that is always put there.
    if (!clone && running.version === version) {
      io.out(`Already on ${version}${newest ? ", the newest" : ""}.\n`);
      return 0;
    }
    return install(io, tools, version, name, cloudflare);
  });
}

interface Cloudflare {
  account: Account;
  /** wrangler for this account, stopping with what it said when it fails. */
  wrangler(doing: string, args: string[], env?: Env): Promise<string>;
  /** The same, for a failure that means something. */
  attempt(args: string[]): Promise<Ran>;
  folder: string;
}

async function install(io: Io, tools: Tools, version: string, name: string, { account, wrangler, attempt, folder }: Cloudflare, zone?: string): Promise<Installed> {
  const { running } = account;
  const say = (text: string) => io.err(`${text}\n`);
  const config = readConfig(tools.root);
  const files = readdirSync(config.d1_databases[0]!.migrations_dir).filter((file) => file.endsWith(".sql")).sort();
  if (running?.objects && !config.migrations.some(({ tag }) => tag === running.objects)) throw tooOld(version);

  config.name = name;
  const database = config.d1_databases[0]!;
  database.database_name = name;
  database.database_id = running?.database ?? (await databaseId(wrangler, name));
  const configFile = join(folder, "wrangler.json");
  const save = () => writeFileSync(configFile, JSON.stringify(config, null, 2));
  save();

  const applied = await attempt(["d1", "execute", "DB", "--remote", "--json", "--command", "SELECT name FROM d1_migrations", "-c", configFile]);
  if (!applied.ok && !/no such table/i.test(applied.out + applied.problems)) throw failed("Couldn't read the database", applied);
  const done = applied.ok ? (json<Array<{ results?: Array<{ name: string }> }>>(applied.out)[0]?.results ?? []).map((row) => row.name) : [];
  // Later than ours, not only unknown: a database can carry an extra one from somebody's own change.
  if (done.some((file) => !files.includes(file) && file > files.at(-1)!)) throw tooOld(version);
  say("Setting up the database");
  const migrating = files.some((file) => !done.includes(file));
  // Where the database was, in case the update turns out badly. Cloudflare keeps this for days.
  const bookmark = running && migrating ? json<{ bookmark?: string }>(await wrangler("Couldn't mark the database's state", ["d1", "time-travel", "info", "DB", "--json", "-c", configFile])).bookmark : undefined;
  // Before the Worker: new code reads the new tables, and old code doesn't mind them.
  if (migrating) await wrangler("Couldn't update the database", ["d1", "migrations", "apply", "DB", "--remote", "-c", configFile]);
  if (zone) {
    if (!running) say(`Times are for ${zone}. For another place, change it on your panel, in Settings, or add --timezone Australia/Melbourne`);
    // Only fills it in: one chosen on the panel stays. The zone was checked, so it has no quotes in it.
    await wrangler("Couldn't save the time zone", ["d1", "execute", "DB", "--remote", "--command", `INSERT INTO settings (key, value_json, updated_at) VALUES ('app', json_object('timezone', '${zone}'), datetime('now')) ON CONFLICT(key) DO UPDATE SET value_json = json_insert(value_json, '$.timezone', '${zone}')`, "-c", configFile]);
  }
  // By its id, always: without one, wrangler makes a new store and every connected app is signed out.
  config.kv_namespaces.find(({ binding }) => binding === "OAUTH_KV")!.id = running?.apps ?? (await storeId(wrangler, `${name}-oauth-kv`));
  save();

  const secretsFile = join(tools.home, `.${name}-secrets`);
  const secrets = takeSecrets(secretsFile, SECRETS.filter((secret) => !running?.secrets.includes(secret)));
  const given = join(folder, "secrets.json");
  writeFileSync(given, JSON.stringify(secrets), { mode: 0o600 });

  say("Putting Unicorn on Cloudflare");
  const report = join(folder, "deploy.ndjson");
  await wrangler("Couldn't put Unicorn on Cloudflare", ["deploy", "-c", configFile, "--keep-vars", "--tag", version, "--message", `Unicorn ${version}`, ...(Object.keys(secrets).length ? ["--secrets-file", given] : [])], { WRANGLER_OUTPUT_FILE_PATH: report });
  const { url, versionId } = deployment(readFileSync(report, "utf8"));
  if (!url) throw new CliError("failed", "Unicorn is on Cloudflare, but Cloudflare gave no address for it.", "Open the Worker in the Cloudflare dashboard to find its address.");

  say("Waiting for it to answer");
  const up = await until(tools.pause, async () => ((await (await fetch(`${url}/health`)).json()) as { build?: string }).build === versionId);
  if (!up) throw new CliError("failed", `Unicorn is on Cloudflare, but ${url} doesn't answer as version ${version} yet.`, `Look again in a few minutes: ${url}/health`);
  if (!running && !(await until(tools.pause, async () => (await fetch(`${url}/schedule`, { method: "POST", headers: { authorization: `Bearer ${secrets.ADMIN_TOKEN}` } })).ok))) {
    say("The hourly sync didn't start. Press Start hourly sync on your panel, in Settings.");
  }
  if (running) {
    io.out(`Unicorn ${version} is running at ${url}${running.version && running.version !== version ? `, up from ${running.version}` : ""}.\n`);
    say(`To go back to what was running before:\n  npx wrangler rollback ${running.versionId} --name ${name}${bookmark ? `\nand, for the database too, which loses what came in since:\n  npx wrangler d1 time-travel restore ${name} --bookmark ${bookmark}` : ""}`);
  }
  return { url, secretsFile, ...(running ? {} : { password: secrets.ADMIN_TOKEN! }) };
}

function tooOld(version: string): CliError {
  return new CliError("failed", `What is running is newer than this command, ${version}. Nothing was changed.`, `Use the newest: npx ${PACKAGE}@latest upgrade`);
}

// --- Cloudflare ----------------------------------------------------------------------------------

async function connect(io: Io, tools: Tools, folder: string, name: string, wanted?: string): Promise<Cloudflare> {
  const run = (args: string[], env: Env = {}) => tools.wrangler(args, { cwd: folder, env });
  type Who = { loggedIn?: boolean; accounts?: Array<{ id: string; name: string }> };
  const who = async (): Promise<Who> => {
    const ran = await run(["whoami", "--json"]);
    return ran.ok ? json<Who>(ran.out) : {};
  };
  let me = await who();
  if (!me.loggedIn) {
    if (io.env.CLOUDFLARE_API_TOKEN) throw new CliError("auth", "Cloudflare doesn't accept the token in CLOUDFLARE_API_TOKEN.");
    io.err("Signing in to Cloudflare. Your browser opens; allow it there.\n");
    if (!(await tools.signIn(folder)) || !(me = await who()).loggedIn) throw new CliError("auth", "Not signed in to Cloudflare.", "Run this again. On a computer without a browser, set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID instead.");
  }
  const accounts = me.accounts ?? [];
  const look = async (account: { id: string; name: string }): Promise<Account> => ({ ...account, running: await running(run, account.id, name) });
  const account = await choose(io, accounts, look, wanted);
  const env = { CLOUDFLARE_ACCOUNT_ID: account.id };
  return {
    account,
    folder,
    attempt: (args) => run(args, env),
    wrangler: async (doing, args, more = {}) => {
      const ran = await run(args, { ...env, ...more });
      if (!ran.ok) throw failed(doing, ran);
      return ran.out;
    },
  };
}

/** The account given, the only one, the only one that has unicorn already, or the one they pick. */
async function choose(io: Io, accounts: Array<{ id: string; name: string }>, look: (account: { id: string; name: string }) => Promise<Account>, wanted?: string): Promise<Account> {
  if (wanted) {
    const known = accounts.find(({ id, name }) => id === wanted || name === wanted);
    if (!known && !/^[0-9a-f]{32}$/.test(wanted)) throw new CliError("usage", `You have no Cloudflare account called ${wanted}.`, list(accounts));
    return look(known ?? { id: wanted, name: wanted });
  }
  if (!accounts.length) throw new CliError("auth", "Cloudflare didn't say which account this is for.", "Add --account <id>. The id is in the address of your Cloudflare dashboard.");
  if (accounts.length === 1) return look(accounts[0]!);
  const looked = await Promise.all(accounts.map(look));
  const having = looked.filter((account) => account.running);
  if (having.length === 1) return having[0]!;
  if (!io.ask) throw new CliError("usage", "You have more than one Cloudflare account. Say which with --account <id>:", list(accounts));
  const answer = Number(await io.ask(`Which Cloudflare account?\n${accounts.map(({ name }, index) => `  ${index + 1}  ${name}`).join("\n")}\nNumber: `));
  if (!looked[answer - 1]) throw new CliError("usage", "That is not one of them. Nothing was changed.");
  return looked[answer - 1]!;
}

function list(accounts: Array<{ id: string; name: string }>): string {
  return accounts.map(({ id, name }) => `  ${id}  ${name}`).join("\n");
}

async function running(run: (args: string[], env: Env) => Promise<Ran>, account: string, name: string): Promise<Running | null> {
  const env = { CLOUDFLARE_ACCOUNT_ID: account };
  const status = await run(["deployments", "status", "--name", name, "--json"], env);
  if (!status.ok) {
    // 10007: no such Worker. Anything else must not be taken for that, or it would get a new password.
    if (/\b10007\b|does not exist|has no deployments/i.test(status.out + status.problems)) return null;
    throw failed("Couldn't ask Cloudflare what is running", status);
  }
  const live = json<{ versions: Array<{ version_id: string; percentage: number }> }>(status.out).versions.sort((a, b) => b.percentage - a.percentage)[0]!;
  const seen = await run(["versions", "view", live.version_id, "--name", name, "--json"], env);
  if (!seen.ok) throw failed("Couldn't ask Cloudflare what is running", seen);
  const { resources, annotations } = json<{ annotations?: Record<string, string>; resources: { bindings: Array<{ type: string; name: string; id?: string; database_id?: string; namespace_id?: string }>; script_runtime?: { migration_tag?: string } } }>(seen.out);
  // Secrets alone are what a setup that stopped halfway used to leave.
  if (resources.bindings.every(({ type }) => type === "secret_text")) return null;
  const bound = (type: string, binding: string) => resources.bindings.find((entry) => entry.type === type && entry.name === binding);
  const database = bound("d1", "DB");
  if (!database || !bound("durable_object_namespace", "SCHEDULER")) throw new CliError("failed", `Your Cloudflare account has a Worker called ${name} that isn't Unicorn. Nothing was changed.`, "Give Unicorn another name: --name my-unicorn");
  return {
    versionId: live.version_id,
    version: annotations?.["workers/tag"] ?? null,
    database: database.id ?? database.database_id!,
    apps: bound("kv_namespace", "OAUTH_KV")?.namespace_id ?? null,
    secrets: resources.bindings.filter(({ type }) => type === "secret_text").map((entry) => entry.name),
    objects: resources.script_runtime?.migration_tag ?? null,
  };
}

/** The database a half-finished setup left, or a new one. */
async function databaseId(wrangler: Cloudflare["wrangler"], name: string): Promise<string> {
  const find = async () => json<Array<{ uuid: string; name: string }>>(await wrangler("Couldn't list your databases", ["d1", "list", "--json"])).find((entry) => entry.name === name)?.uuid;
  const there = await find();
  if (there) return there;
  await wrangler("Couldn't make the database", ["d1", "create", name]);
  const made = await find();
  if (!made) throw new CliError("failed", "Cloudflare made the database but doesn't list it yet.", "Run this again in a minute.");
  return made;
}

/** The same for the store of connected apps. */
async function storeId(wrangler: Cloudflare["wrangler"], title: string): Promise<string> {
  const find = async () => json<Array<{ id: string; title: string }>>(await wrangler("Couldn't list your stores", ["kv", "namespace", "list"])).find((entry) => entry.title === title)?.id;
  const there = await find();
  if (there) return there;
  await wrangler("Couldn't make the store for connected apps", ["kv", "namespace", "create", title]);
  const made = await find();
  if (!made) throw new CliError("failed", "Cloudflare made the store for connected apps but doesn't list it yet.", "Run this again in a minute.");
  return made;
}

/**
 * The panel password and the token for agents that can't sign in. Saved before they are used, and
 * taken from the file when it has them: the password also encrypts the saved sign-ins, so a setup
 * that stopped halfway must go on with the same one.
 */
function takeSecrets(file: string, names: string[]): Record<string, string> {
  const saved = existsSync(file) ? readFileSync(file, "utf8") : "";
  return Object.fromEntries(
    names.map((name) => {
      const known = [...saved.matchAll(new RegExp(`^${name}=(.+)$`, "gm"))].at(-1)?.[1];
      const value = known ?? randomBytes(24).toString("base64url");
      if (!known) {
        appendFileSync(file, `${name}=${value}\n`, { mode: 0o600 });
        chmodSync(file, 0o600);
      }
      return [name, value];
    }),
  );
}

/** What wrangler wrote about a deployment, one JSON object a line. */
export function deployment(lines: string): { url: string | null; versionId: string | null } {
  const last = lines.split("\n").filter(Boolean).map((line) => JSON.parse(line) as { type: string; targets?: string[]; version_id?: string }).filter((entry) => entry.type === "deploy").at(-1);
  return { url: last?.targets?.find((target) => target.startsWith("https://")) ?? null, versionId: last?.version_id ?? null };
}

function failed(doing: string, { out, problems }: Ran): CliError {
  const said = plain(`${problems}\n${out}`).split("\n").filter((line) => line.trim() && !/^[─\s]+$|⛅|Logs were written|🪵|If you think this is a bug/.test(line));
  return new CliError("failed", `${doing}. Cloudflare said:`, said.slice(0, 20).join("\n"));
}

function json<T>(text: string): T {
  // wrangler can put a notice before the JSON.
  const start = text.search(/^[[{]/m);
  try {
    return JSON.parse(text.slice(start)) as T;
  } catch {
    throw new CliError("failed", "Cloudflare's tool gave an answer this command can't read.", plain(text).slice(0, 500));
  }
}

// --- this package --------------------------------------------------------------------------------

/** The config the package was built with (scripts/build-worker.mjs), its paths made absolute. */
function readConfig(root: string): Config {
  const folder = join(root, "dist/worker");
  let config: Config;
  try {
    config = JSON.parse(readFileSync(join(folder, "wrangler.json"), "utf8")) as Config;
  } catch {
    throw new CliError("failed", "This copy of the command has no Worker in it.", "In a clone of the repository, use npm run setup or npm run upgrade, which build it.");
  }
  config.main = resolve(folder, config.main);
  config.assets.directory = resolve(folder, config.assets.directory);
  for (const database of config.d1_databases) database.migrations_dir = resolve(folder, database.migrations_dir);
  return config;
}

function readFlags(flags: Fields, allowed: string[], env: Env): { name: string; account?: string; zone: string } {
  const unknown = Object.keys(flags).find((flag) => !allowed.includes(flag));
  if (unknown) throw new CliError("usage", `There is no --${unknown} here.`, `There is ${allowed.map((flag) => `--${flag}`).join(", ")}.`);
  const text = (flag: string) => (typeof flags[flag] === "string" ? flags[flag].trim() : undefined);
  const name = text("name") ?? "unicorn";
  if (!/^[a-z0-9][a-z0-9-]{0,53}$/.test(name)) throw new CliError("usage", `${name} can't be the name of a Worker.`, "Use small letters, numbers and dashes.");
  const zone = text("timezone") || env.SETUP_TIMEZONE?.trim() || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
  } catch {
    throw new CliError("usage", `${zone} is not a time zone.`, "Use a name such as Australia/Melbourne.");
  }
  const account = text("account") ?? env.CLOUDFLARE_ACCOUNT_ID;
  return { name, zone, ...(account ? { account } : {}) };
}

/** Is version `a` newer than `b`? Both are releases: npm's "latest" is never a pre-release. */
export function isNewer(a: string, b: string): boolean {
  const [left, right] = [a, b].map((version) => version.split(/[-+]/)[0]!.split(".").map(Number));
  const at = left!.findIndex((part, index) => part !== right![index]);
  return at !== -1 && left![at]! > right![at]!;
}

/** Tries for about a minute and a half: a new address takes a while to be known everywhere. */
async function until(pause: number, ready: () => Promise<boolean>): Promise<boolean> {
  for (let tries = 0; tries < 30; tries += 1) {
    if (await ready().catch(() => false)) return true;
    await new Promise((done) => setTimeout(done, pause));
  }
  return false;
}

/** A folder for the config and the secrets on their way, gone afterwards. wrangler runs in it, so it reads no .env of the student's. */
async function inFolder<T>(work: (folder: string) => Promise<T>): Promise<T> {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "unicorn-")));
  const clear = () => rmSync(folder, { recursive: true, force: true });
  const stopped = () => {
    clear();
    process.exit(EXIT.cancelled);
  };
  process.once("SIGINT", stopped);
  try {
    return await work(folder);
  } finally {
    process.off("SIGINT", stopped);
    clear();
  }
}

// --- the real tools ------------------------------------------------------------------------------

export function realTools(io: Io): Tools {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  // Not a setting of the student's: their Cloudflare tool shouldn't start reporting because of us.
  const quiet: Env = { ...process.env, WRANGLER_SEND_METRICS: "false", WRANGLER_SEND_ERROR_REPORTS: "false" };
  let program: Promise<string> | undefined;
  const wrangler = () => (program ??= findWrangler(io, root));
  return {
    root,
    home: homedir(),
    pause: 3_000,
    async wrangler(args, { cwd, env }) {
      return exec(process.execPath, [await wrangler(), ...args], { cwd, env: { ...quiet, NO_COLOR: "1", ...env } });
    },
    async signIn(cwd) {
      return (await exec(process.execPath, [await wrangler(), "login"], { cwd, env: quiet, here: true })).ok;
    },
    newest: newestVersion,
    async handOver(version, args) {
      const { command, before, shell } = npm();
      const ran = await exec(command, [...before, "exec", "--yes", `--package=${PACKAGE}@${version}`, "--", "unicorn", ...args], { cwd: io.cwd, env: process.env, here: true, shell });
      return ran.code;
    },
  };
}

export async function newestVersion(): Promise<string | null> {
  try {
    const response = await fetch(`https://registry.npmjs.org/${PACKAGE}/latest`, { signal: AbortSignal.timeout(4_000) });
    return response.ok ? String(((await response.json()) as { version: string }).version) : null;
  } catch {
    return null;
  }
}

/** The clone's own wrangler, or a copy of the version this was built with, fetched once. */
async function findWrangler(io: Io, root: string): Promise<string> {
  const own = join(root, "node_modules/wrangler");
  if (existsSync(join(own, "package.json"))) return join(own, "bin/wrangler.js");
  const cache = join(io.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "unicorn");
  const folder = join(cache, `wrangler-${WRANGLER}`);
  const program = join(folder, "node_modules/wrangler/bin/wrangler.js");
  if (existsSync(program)) return program;
  io.err("Getting Cloudflare's deployment tool, once (about 60 MB)\n");
  mkdirSync(cache, { recursive: true });
  // Into a folder of its own first: a download that stopped halfway must not look finished.
  const next = mkdtempSync(join(cache, "next-"));
  try {
    writeFileSync(join(next, "package.json"), '{"private":true}\n');
    const { command, before, shell } = npm();
    const ran = await exec(command, [...before, "install", `wrangler@${WRANGLER}`, "--ignore-scripts", "--no-audit", "--no-fund", "--loglevel=error"], { cwd: next, env: process.env, shell });
    if (!ran.ok) throw new CliError("failed", "Couldn't get Cloudflare's deployment tool from npm.", plain(ran.problems || ran.out).trim());
    for (const old of readdirSync(cache)) if (old.startsWith("wrangler-") || (old.startsWith("next-") && old !== basename(next))) rmSync(join(cache, old), { recursive: true, force: true });
    renameSync(next, folder);
  } finally {
    rmSync(next, { recursive: true, force: true });
  }
  return program;
}

/** npm as a Node program where npx started us, which also spares Windows its npm.cmd. */
function npm(): { command: string; before: string[]; shell: boolean } {
  const script = process.env.npm_execpath;
  return script && /npm-cli\.js$/.test(script) ? { command: process.execPath, before: [script], shell: false } : { command: "npm", before: [], shell: process.platform === "win32" };
}

function exec(command: string, args: string[], { cwd, env, here = false, shell = false }: { cwd: string; env: Env; here?: boolean; shell?: boolean }): Promise<Ran & { code: number }> {
  return new Promise((done, stop) => {
    const child = spawn(command, args, { cwd, env: env as NodeJS.ProcessEnv, shell, stdio: here ? "inherit" : ["ignore", "pipe", "pipe"] });
    let out = "";
    let problems = "";
    child.stdout?.setEncoding("utf8").on("data", (text: string) => (out += text));
    child.stderr?.setEncoding("utf8").on("data", (text: string) => (problems += text));
    child.on("error", (error: NodeJS.ErrnoException) => stop(error.code === "ENOENT" ? new CliError("failed", `There is no ${command} on this computer.`) : error));
    child.on("close", (code) => done({ ok: code === 0, code: code ?? 1, out, problems }));
  });
}
