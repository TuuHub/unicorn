// Puts unicorn on your own Cloudflare account: the database, the two secrets and the Worker. For
// people and coding agents alike, and safe to run again: it reuses the database and keeps the
// secrets, because the panel password is also what your saved sign-ins are encrypted with.
//
//   npm run setup [-- --timezone Australia/Melbourne]
//
// Wrangler's own sign-in and questions pass straight through.

import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const CONFIG = "wrangler.jsonc";
const SECRETS_FILE = join(homedir(), ".unicorn-secrets");

/** The Worker's address in the lines of JSON wrangler writes about a deployment, or null. */
export function deployedUrl(lines) {
  const deploys = lines.split("\n").filter(Boolean).map((line) => JSON.parse(line)).filter((entry) => entry.type === "deploy");
  return deploys.flatMap((entry) => entry.targets ?? []).find((target) => target.startsWith("https://")) ?? null;
}

/** The id of the database called unicorn in `wrangler d1 list --json`, or null. */
export function databaseId(list) {
  try {
    return JSON.parse(list).find((database) => database.name === "unicorn")?.uuid ?? null;
  } catch {
    return null;
  }
}

/** wrangler.jsonc with this database's id. The file keeps its comments. */
export function withDatabaseId(config, id) {
  const field = /("database_id"\s*:\s*")[^"]*(")/;
  if (!field.test(config)) throw new Error(`Could not find database_id in ${CONFIG}.`);
  return config.replace(field, `$1${id}$2`);
}

/** The time zone from `--timezone X`, `--timezone=X` or SETUP_TIMEZONE, else this computer's. */
export function timeZoneFrom(argv, env = {}) {
  const at = argv.findIndex((arg) => arg === "--timezone" || arg.startsWith("--timezone="));
  const given = at === -1 ? env.SETUP_TIMEZONE : argv[at].includes("=") ? argv[at].split("=")[1] : argv[at + 1];
  const zone = given?.trim() || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
  } catch {
    throw new Error(`${zone} is not a time zone. Use a name such as Australia/Melbourne.`);
  }
  return zone;
}

const say = (text) => process.stdout.write(`${text}\n`);
const step = (text) => say(`\n▸ ${text}`);

function fail(text) {
  say(`\n✗ ${text}`);
  process.exit(1);
}

/** Runs a command on this terminal and stops when it fails. */
function run(command, args, env = {}) {
  const { status } = spawnSync(command, args, { stdio: "inherit", env: { ...process.env, ...env } });
  if (status !== 0) fail(`\`${command} ${args.join(" ")}\` failed.`);
}

/** Runs a command and returns what it printed. Its errors still reach the terminal when asked. */
function read(command, args, stderr = "pipe") {
  const { status, stdout, stderr: problems } = spawnSync(command, args, { encoding: "utf8", stdio: ["inherit", "pipe", stderr] });
  return { ok: status === 0, out: stdout ?? "", problems: problems ?? "" };
}

/** The two secrets: the panel password and the token for agents that can't sign in. Kept when set. */
function storeSecrets() {
  const listed = read("npx", ["wrangler", "secret", "list"]);
  // A new password would lock every saved sign-in, so make one only when there is no Worker yet.
  if (!listed.ok && !/10007|does not exist/i.test(listed.out + listed.problems)) fail(`Could not read the Worker's secrets.\n${listed.problems}`);
  let made = false;
  for (const name of ["ADMIN_TOKEN", "MCP_TOKEN"]) {
    if (listed.out.includes(`"${name}"`)) continue;
    const value = randomBytes(24).toString("base64url");
    const { status } = spawnSync("npx", ["wrangler", "secret", "put", name], { input: value, stdio: ["pipe", "inherit", "inherit"] });
    if (status !== 0) fail(`Could not store ${name}.`);
    appendFileSync(SECRETS_FILE, `${name}=${value}\n`, { mode: 0o600 });
    made = true;
  }
  if (made) chmodSync(SECRETS_FILE, 0o600);
  return made;
}

/** Starts the hourly sync. A new Worker can take some seconds to answer everywhere, so this tries for a while. The password goes over stdin: a process's arguments are public on this computer. */
function startSync(url) {
  const password = [...readFileSync(SECRETS_FILE, "utf8").matchAll(/^ADMIN_TOKEN=(.+)$/gm)].at(-1)?.[1];
  const { status } = spawnSync("curl", ["-fsS", "--retry", "8", "--retry-delay", "3", "--retry-all-errors", "-X", "POST", `${url}/schedule`, "-H", "@-"], { input: `Authorization: Bearer ${password}`, stdio: ["pipe", "ignore", "inherit"] });
  return status === 0;
}

function main() {
  const timezone = timeZoneFrom(process.argv.slice(2), process.env);
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (major < 22 || (major === 22 && minor < 19)) fail(`unicorn needs Node 22.19 or newer; this is ${process.versions.node}.`);
  run("npm", ["ci"]);

  if (!read("npx", ["wrangler", "whoami"]).out.includes("Account ID")) {
    step("Signing in to Cloudflare (a browser window may open)");
    run("npx", ["wrangler", "login"]);
  }

  step("Setting up the database");
  const find = () => databaseId(read("npx", ["wrangler", "d1", "list", "--json"], "inherit").out);
  let id = find();
  if (!id) {
    read("npx", ["wrangler", "d1", "create", "unicorn"], "inherit");
    id = find();
  }
  if (!id) fail("Could not create the database. The lines above say why.");
  writeFileSync(CONFIG, withDatabaseId(readFileSync(CONFIG, "utf8"), id));
  run("npm", ["run", "db:migrate"]);
  // Only fills the time zone in; one chosen on the panel stays.
  run("npx", [
    "wrangler",
    "d1",
    "execute",
    "unicorn",
    "--remote",
    "--command",
    `INSERT INTO settings (key, value_json, updated_at) VALUES ('app', json_object('timezone', '${timezone}'), datetime('now')) ON CONFLICT(key) DO UPDATE SET value_json = json_insert(value_json, '$.timezone', '${timezone}')`,
  ]);

  step("Storing the panel password and the agent token");
  const made = storeSecrets();

  step("Building the panel and deploying");
  run("npm", ["run", "web:build"]);
  const report = join(mkdtempSync(join(tmpdir(), "unicorn-setup-")), "deploy.ndjson");
  run("npx", ["wrangler", "deploy"], { WRANGLER_OUTPUT_FILE_PATH: report });
  const url = deployedUrl(readFileSync(report, "utf8"));
  if (!url) fail("Deployed, but Cloudflare gave no address for it. Open the Worker in the Cloudflare dashboard to find it.");

  const syncing = made ? startSync(url) : true;
  say(`
✓ unicorn is running.

  1. Open ${url}/panel. ${made ? `Your password is ADMIN_TOKEN in ${SECRETS_FILE}.` : "Your password is the one you already had."}
  2. On Connect, sign in to Moodle, Ed and OnTrack.${syncing ? "" : " Then press Start hourly sync in Settings."}
  3. Add ${url}/mcp to Claude or ChatGPT as a custom connector and sign in when it asks.
`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    main();
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
}
