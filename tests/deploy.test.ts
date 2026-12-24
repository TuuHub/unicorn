// `unicorn setup` and `unicorn upgrade` (src/cli/deploy.ts) against a made-up Cloudflare that keeps
// what it is told, as wrangler would.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { deployment, isNewer, setup, upgrade, type Ran, type Tools } from "../src/cli/deploy";
import { run, type Io } from "../src/cli/main";

const ME = { id: "a".repeat(32), name: "Sam" };
const CLUB = { id: "b".repeat(32), name: "Chess club" };
const URL_ = "https://unicorn.sam.workers.dev";

interface Worker {
  id: string;
  tag?: string;
  bindings: Array<Record<string, string>>;
  objects?: string;
}

afterEach(() => vi.unstubAllGlobals());

function world(options: { accounts?: Array<typeof ME>; signedIn?: boolean; version?: string; newest?: string | null; clone?: boolean; person?: boolean; answers?: string[]; env?: Record<string, string> } = {}) {
  const root = mkdtempSync(join(tmpdir(), "unicorn-package-"));
  const home = mkdtempSync(join(tmpdir(), "unicorn-home-"));
  mkdirSync(join(root, "dist/worker"), { recursive: true });
  mkdirSync(join(root, "migrations"));
  for (const file of ["0001_a.sql", "0002_b.sql"]) writeFileSync(join(root, "migrations", file), "");
  writeFileSync(
    join(root, "dist/worker/wrangler.json"),
    JSON.stringify({ name: "unicorn", main: "index.js", no_bundle: true, assets: { directory: "../web" }, migrations: [{ tag: "v1" }, { tag: "v2" }], kv_namespaces: [{ binding: "OAUTH_KV" }], d1_databases: [{ binding: "DB", database_name: "unicorn", migrations_dir: "../../migrations" }] }),
  );
  if (options.clone) {
    mkdirSync(join(root, "src/cli"), { recursive: true });
    writeFileSync(join(root, "src/cli/main.ts"), "");
  }

  const accounts = options.accounts ?? [ME];
  const cloud = {
    signedIn: options.signedIn ?? true,
    workers: new Map<string, Worker>(),
    databases: [] as Array<{ uuid: string; name: string; applied: string[] | null }>,
    stores: [] as Array<{ id: string; title: string }>,
    calls: [] as string[],
    folders: new Set<string>(),
    breaks: null as string | null,
    syncing: 0,
    zones: [] as string[],
  };
  const good = (value: unknown = ""): Ran => ({ ok: true, out: typeof value === "string" ? value : JSON.stringify(value), problems: "" });
  const bad = (problems: string): Ran => ({ ok: false, out: "", problems });

  const wrangler: Tools["wrangler"] = async (args, { cwd, env = {} }) => {
    cloud.folders.add(cwd);
    const said = args.join(" ");
    cloud.calls.push(said);
    if (cloud.breaks && said.startsWith(cloud.breaks)) return bad("\u001b[31m✘ [ERROR]\u001b[0m Something at Cloudflare broke.\n\n🪵  Logs were written to somewhere");
    const flag = (name: string) => args[args.indexOf(name) + 1]!;
    const config = () => JSON.parse(readFileSync(flag("-c"), "utf8")) as { name: string; main: string; assets: { directory: string }; kv_namespaces: Array<{ id?: string }>; d1_databases: Array<{ database_id: string; migrations_dir: string }> };
    const database = () => cloud.databases.find(({ uuid }) => uuid === config().d1_databases[0]!.database_id)!;
    if (said === "whoami --json") return cloud.signedIn ? good({ loggedIn: true, accounts }) : { ok: false, out: '{"loggedIn":false}', problems: "" };
    const account = env.CLOUDFLARE_ACCOUNT_ID!;
    if (!account) return bad("More than one account available");
    if (said.startsWith("deployments status")) {
      const worker = cloud.workers.get(`${account}/${flag("--name")}`);
      return worker ? good({ versions: [{ version_id: "an-old-one", percentage: 0 }, { version_id: worker.id, percentage: 100 }] }) : bad("This Worker does not exist on your account. [code: 10007]");
    }
    if (said.startsWith("versions view")) {
      const worker = cloud.workers.get(`${account}/${flag("--name")}`)!;
      expect(args[2]).toBe(worker.id);
      return good({ id: worker.id, annotations: worker.tag ? { "workers/tag": worker.tag } : {}, resources: { bindings: worker.bindings, script_runtime: { migration_tag: worker.objects } } });
    }
    if (said === "d1 list --json") return good(cloud.databases.map(({ uuid, name }) => ({ uuid, name })));
    if (said.startsWith("d1 create")) return cloud.databases.push({ uuid: `db-${cloud.databases.length + 1}`, name: args[2]!, applied: null }), good();
    if (said === "kv namespace list") return good(cloud.stores);
    if (said.startsWith("kv namespace create")) return cloud.stores.push({ id: `kv-${cloud.stores.length + 1}`, title: args[3]! }), good();
    if (said.includes("SELECT name FROM d1_migrations")) return database().applied ? good([{ results: database().applied!.map((name) => ({ name })) }]) : bad("no such table: d1_migrations: SQLITE_ERROR");
    if (said.startsWith("d1 execute")) return cloud.zones.push(/'timezone', '([^']+)'/.exec(said)![1]!), good();
    if (said.startsWith("d1 time-travel info")) return good({ bookmark: "a-bookmark" });
    if (said.startsWith("d1 migrations apply")) return (database().applied = readdirSync(config().d1_databases[0]!.migrations_dir)), good();
    if (said.startsWith("deploy ")) {
      const { name, main, assets, kv_namespaces, d1_databases } = config();
      expect([main, assets.directory, d1_databases[0]!.migrations_dir].every(isAbsolute)).toBe(true);
      const before = cloud.workers.get(`${account}/${name}`);
      const given = args.includes("--secrets-file") ? (JSON.parse(readFileSync(flag("--secrets-file"), "utf8")) as Record<string, string>) : {};
      const kept = (before?.bindings ?? []).filter(({ type, name: secret }) => type === "secret_text" && !(secret! in given));
      const id = `version-${cloud.calls.length}`;
      cloud.workers.set(`${account}/${name}`, {
        id,
        tag: flag("--tag"),
        objects: "v2",
        bindings: [{ type: "d1", name: "DB", id: d1_databases[0]!.database_id }, { type: "durable_object_namespace", name: "SCHEDULER" }, { type: "kv_namespace", name: "OAUTH_KV", namespace_id: kv_namespaces[0]!.id! }, ...kept, ...Object.entries(given).map(([secret, text]) => ({ type: "secret_text", name: secret, text }))],
      });
      writeFileSync(env.WRANGLER_OUTPUT_FILE_PATH!, `${JSON.stringify({ type: "wrangler-session" })}\n${JSON.stringify({ type: "deploy", version_id: id, targets: [URL_] })}\n`);
      return good();
    }
    throw new Error(`Not something wrangler was expected to be asked: ${said}`);
  };

  const live = () => [...cloud.workers.values()].at(-1)!;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url === `${URL_}/health`) return Response.json({ build: live().id });
    const password = live().bindings.find(({ name }) => name === "ADMIN_TOKEN")!.text;
    if (url === `${URL_}/schedule` && new Headers(init?.headers).get("authorization") === `Bearer ${password}`) return (cloud.syncing += 1), Response.json({});
    throw new Error(`Nothing at ${url}`);
  });

  const handed: string[][] = [];
  const tools: Tools = {
    root,
    home,
    pause: 0,
    wrangler,
    signIn: async () => (cloud.signedIn = options.signedIn !== false || !options.env),
    newest: async () => (options.newest === undefined ? (options.version ?? "0.2.0") : options.newest),
    handOver: async (version, args) => (handed.push([version, ...args]), 0),
  };
  const out: string[] = [];
  const err: string[] = [];
  const answers = [...(options.answers ?? [])];
  const io: Io = { argv: [], env: options.env ?? {}, cwd: root, out: (text) => void out.push(text), err: (text) => void err.push(text), person: options.person ?? false, stdin: () => "", open: () => undefined, ...(options.person ? { ask: async (question: string) => (err.push(question), answers.shift() ?? "") } : {}) };
  const secrets = () => readFileSync(join(home, ".unicorn-secrets"), "utf8");
  return { cloud, tools, io, home, root, handed, secrets, said: () => out.join("") + err.join(""), version: options.version ?? "0.2.0" };
}

describe("unicorn setup", () => {
  it("puts everything there, in the order that is safe, and starts the sync", async () => {
    const { cloud, tools, io, version, home, secrets, said } = world();
    const { url, password } = await setup(io, version, { timezone: "Asia/Tokyo" }, tools);
    expect(url).toBe(URL_);
    const order = ["d1 create", "d1 migrations apply", "kv namespace create", "deploy "].map((start) => cloud.calls.findIndex((call) => call.startsWith(start)));
    expect(order.every((at, index) => at > (order[index - 1] ?? -1))).toBe(true);
    expect(cloud.zones).toEqual(["Asia/Tokyo"]);
    expect(said()).toContain("Times are for Asia/Tokyo.");
    expect(cloud.syncing).toBe(1);
    // The password is on this computer, readable by its owner only, and not in what was printed or passed as an argument.
    expect(secrets()).toContain(`ADMIN_TOKEN=${password}\n`);
    expect(secrets()).toMatch(/^MCP_TOKEN=.{32}$/m);
    if (process.platform !== "win32") expect(statSync(join(home, ".unicorn-secrets")).mode & 0o777).toBe(0o600);
    expect(said() + cloud.calls.join()).not.toContain(password);
    expect([...cloud.folders].some((folder) => existsSync(folder))).toBe(false);
  });

  it("shows a person their password and opens the panel, and tells an agent only where the password is", async () => {
    const person = world({ person: true });
    const opened: string[] = [];
    expect(await run({ ...person.io, argv: ["setup"], tools: person.tools, open: (url) => void opened.push(url) })).toBe(0);
    const password = /ADMIN_TOKEN=(.+)/.exec(person.secrets())![1]!;
    expect(person.said()).toContain(`Your password: ${password}\n`);
    expect(opened).toEqual([`${URL_}/panel/connect`]);
    const agent = world();
    expect(await run({ ...agent.io, argv: ["setup"], tools: agent.tools, open: (url) => void opened.push(url) })).toBe(0);
    expect(agent.said()).toContain("The password is the ADMIN_TOKEN line in");
    expect(agent.said()).not.toContain(/ADMIN_TOKEN=(.+)/.exec(agent.secrets())![1]!);
    expect(opened).toHaveLength(1);
  });

  it("changes nothing that matters when it is run again", async () => {
    const { cloud, tools, io, version, secrets } = world();
    await setup(io, version, {}, tools);
    const [before, file] = [cloud.workers.get(`${ME.id}/unicorn`)!, secrets()];
    const again = await setup(io, version, { timezone: "UTC" }, tools);
    expect(again.password).toBeUndefined();
    const after = cloud.workers.get(`${ME.id}/unicorn`)!;
    expect(after.id).not.toBe(before.id);
    expect(new Set(after.bindings.map((entry) => JSON.stringify(entry)))).toEqual(new Set(before.bindings.map((entry) => JSON.stringify(entry))));
    expect([cloud.databases.length, cloud.stores.length, cloud.syncing, secrets()]).toEqual([1, 1, 1, file]);
  });

  it("goes on with the same password after a setup that stopped halfway", async () => {
    const { cloud, tools, io, version, secrets, said } = world();
    cloud.breaks = "deploy ";
    await expect(setup(io, version, {}, tools)).rejects.toMatchObject({ message: "Couldn't put Unicorn on Cloudflare. Cloudflare said:", hint: "✘ [ERROR] Something at Cloudflare broke." });
    const file = secrets();
    cloud.breaks = null;
    const { password } = await setup(io, version, {}, tools);
    expect(file).toContain(`ADMIN_TOKEN=${password}\n`);
    expect([secrets(), cloud.databases.length, cloud.stores.length]).toEqual([file, 1, 1]);
    expect(said()).not.toContain(password);
  });

  it("never takes a failed answer for an account without Unicorn", async () => {
    const { cloud, tools, io, version, home } = world();
    await setup(io, version, {}, tools);
    cloud.breaks = "deployments status";
    const calls = cloud.calls.length;
    await expect(setup(io, version, {}, tools)).rejects.toThrow("Couldn't ask Cloudflare what is running");
    expect(cloud.calls.slice(calls)).toEqual(["whoami --json", "deployments status --name unicorn --json"]);
    expect(readdirSync(home)).toEqual([".unicorn-secrets"]);
  });

  it("leaves another Worker with the same name alone", async () => {
    const { cloud, tools, io, version } = world();
    cloud.workers.set(`${ME.id}/unicorn`, { id: "theirs", bindings: [{ type: "kv_namespace", name: "CACHE", namespace_id: "x" }] });
    await expect(setup(io, version, {}, tools)).rejects.toThrow("has a Worker called unicorn that isn't Unicorn");
    await setup(io, version, { name: "my-unicorn" }, tools);
    expect(cloud.workers.get(`${ME.id}/unicorn`)!.id).toBe("theirs");
    expect(cloud.databases.map(({ name }) => name)).toEqual(["my-unicorn"]);
  });

  it("asks which account, or uses the one that has Unicorn", async () => {
    const accounts = [ME, CLUB];
    const agent = world({ accounts });
    await expect(setup(agent.io, "0.2.0", {}, agent.tools)).rejects.toMatchObject({ kind: "usage", hint: expect.stringContaining(`${CLUB.id}  Chess club`) });
    await setup(agent.io, "0.2.0", { account: CLUB.id }, agent.tools);
    expect([...agent.cloud.workers.keys()]).toEqual([`${CLUB.id}/unicorn`]);
    await setup(agent.io, "0.2.0", {}, agent.tools);
    expect([...agent.cloud.workers.keys()]).toEqual([`${CLUB.id}/unicorn`]);

    const person = world({ accounts, person: true, answers: ["9", "1"] });
    await expect(setup(person.io, "0.2.0", {}, person.tools)).rejects.toThrow("not one of them");
    await setup(person.io, "0.2.0", {}, person.tools);
    expect([...person.cloud.workers.keys()]).toEqual([`${ME.id}/unicorn`]);
  });

  it("signs in to Cloudflare first, or says how to without a browser", async () => {
    const { cloud, tools, io, version } = world({ signedIn: false });
    await setup(io, version, {}, tools);
    expect(cloud.workers.size).toBe(1);
    const token = world({ signedIn: false, env: { CLOUDFLARE_API_TOKEN: "expired" } });
    await expect(setup(token.io, version, {}, token.tools)).rejects.toThrow("doesn't accept the token in CLOUDFLARE_API_TOKEN");
  });

  it("refuses flags it doesn't know, a made-up time zone and a name Cloudflare can't take", async () => {
    const { cloud, tools, io, version } = world();
    await expect(setup(io, version, { zone: "UTC" }, tools)).rejects.toMatchObject({ kind: "usage", message: "There is no --zone here." });
    await expect(setup(io, version, { timezone: "x'); DROP TABLE items; --" }, tools)).rejects.toThrow("not a time zone");
    await expect(setup(io, version, { name: "My Unicorn" }, tools)).rejects.toThrow("can't be the name");
    expect(cloud.calls).toEqual([]);
  });
});

describe("unicorn upgrade", () => {
  /** A unicorn from before, with one table fewer, and its own database and store by other names. */
  function old(options: Parameters<typeof world>[0] = {}) {
    const made = world(options);
    made.cloud.databases.push({ uuid: "db-theirs", name: "unicorn-2025", applied: ["0001_a.sql"] });
    made.cloud.workers.set(`${ME.id}/unicorn`, { id: "before", tag: "0.1.0", objects: "v1", bindings: [{ type: "d1", name: "DB", id: "db-theirs" }, { type: "durable_object_namespace", name: "SCHEDULER" }, { type: "kv_namespace", name: "OAUTH_KV", namespace_id: "kv-theirs" }, { type: "secret_text", name: "ADMIN_TOKEN" }, { type: "secret_text", name: "MCP_TOKEN" }] });
    return made;
  }

  it("keeps the database, the connected apps and the secrets the Worker has, and says how to go back", async () => {
    const { cloud, tools, io, version, home, said } = old();
    expect(await upgrade(io, version, {}, tools)).toMatchObject({ url: URL_ });
    const { bindings, tag } = cloud.workers.get(`${ME.id}/unicorn`)!;
    expect(tag).toBe("0.2.0");
    expect(bindings).toEqual(expect.arrayContaining([{ type: "d1", name: "DB", id: "db-theirs" }, { type: "kv_namespace", name: "OAUTH_KV", namespace_id: "kv-theirs" }, { type: "secret_text", name: "ADMIN_TOKEN" }]));
    expect(cloud.databases).toEqual([{ uuid: "db-theirs", name: "unicorn-2025", applied: ["0001_a.sql", "0002_b.sql"] }]);
    expect([cloud.stores, readdirSync(home), cloud.zones, cloud.syncing]).toEqual([[], [], [], 0]);
    expect(cloud.calls.findIndex((call) => call.startsWith("d1 time-travel"))).toBeLessThan(cloud.calls.findIndex((call) => call.startsWith("d1 migrations")));
    expect(said()).toContain("Unicorn 0.2.0 is running at https://unicorn.sam.workers.dev, up from 0.1.0.");
    expect(said()).toContain("npx wrangler rollback before --name unicorn");
    expect(said()).toContain("--bookmark a-bookmark");
  });

  it("does nothing when it is on the newest already, except from a clone", async () => {
    const { cloud, tools, io, said } = old({ version: "0.1.0" });
    expect(await upgrade(io, "0.1.0", {}, tools)).toBe(0);
    expect(said()).toBe("Already on 0.1.0, the newest.\n");
    expect(cloud.workers.get(`${ME.id}/unicorn`)!.id).toBe("before");
    const clone = old({ clone: true, version: "0.1.0" });
    await upgrade(clone.io, "0.1.0", {}, clone.tools);
    expect(clone.cloud.workers.get(`${ME.id}/unicorn`)!.id).not.toBe("before");
  });

  it("lets a newer version do it, and still works when npm can't be asked", async () => {
    const newer = old({ newest: "0.10.0" });
    expect(await upgrade(newer.io, "0.2.0", { account: ME.id }, newer.tools)).toBe(0);
    expect(newer.handed).toEqual([["0.10.0", "upgrade", "--name", "unicorn", "--account", ME.id]]);
    expect(newer.cloud.calls).toEqual([]);
    const offline = old({ newest: null });
    expect(await upgrade(offline.io, "0.2.0", {}, offline.tools)).toMatchObject({ url: URL_ });
  });

  it("never makes a new one", async () => {
    const { cloud, tools, io, version } = old();
    await expect(upgrade(io, version, { name: "unicron" }, tools)).rejects.toMatchObject({ kind: "not_found", message: "There is no unicron in the Cloudflare account Sam." });
    expect(cloud.calls.some((call) => /create|apply|^deploy /.test(call))).toBe(false);
  });

  it("won't put an older version over a newer one", async () => {
    const tables = old();
    tables.cloud.databases[0]!.applied = ["0001_a.sql", "0002_b.sql", "0003_c.sql"];
    await expect(upgrade(tables.io, "0.2.0", {}, tables.tools)).rejects.toThrow("What is running is newer than this command, 0.2.0. Nothing was changed.");
    const objects = old();
    objects.cloud.workers.get(`${ME.id}/unicorn`)!.objects = "v9";
    await expect(upgrade(objects.io, "0.2.0", {}, objects.tools)).rejects.toThrow("Nothing was changed");
    for (const { cloud } of [tables, objects]) expect(cloud.calls.some((call) => /apply|^deploy /.test(call))).toBe(false);
  });

  it("doesn't mind a migration of the student's own from before", async () => {
    const { cloud, tools, io, version } = old();
    cloud.databases[0]!.applied = ["0001_a.sql", "0001_my_own.sql"];
    expect(await upgrade(io, version, {}, tools)).toMatchObject({ url: URL_ });
  });

  it("leaves what is running alone when the database can't be updated", async () => {
    const { cloud, tools, io, version } = old();
    cloud.breaks = "d1 migrations apply";
    await expect(upgrade(io, version, {}, tools)).rejects.toThrow("Couldn't update the database");
    expect(cloud.workers.get(`${ME.id}/unicorn`)!.id).toBe("before");
  });
});

it("reads the address and the version out of wrangler's report, and compares versions by number", () => {
  expect(deployment('{"type":"wrangler-session"}\n')).toEqual({ url: null, versionId: null });
  expect(deployment('{"type":"deploy","version_id":"v","targets":["schedule: 0 * * * *","https://unicorn.sam.workers.dev"]}\n')).toEqual({ url: URL_, versionId: "v" });
  expect([isNewer("0.10.0", "0.9.9"), isNewer("0.2.0", "0.2.0"), isNewer("0.1.9", "0.2.0"), isNewer("1.0.0", "0.9.0")]).toEqual([true, false, false, true]);
});
