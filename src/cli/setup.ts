import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import type { Env } from "./config";

// ADR-0054 item 6: `unicorn setup` deploys the Worker from the installed package, so nobody needs
// a clone. The package carries the Worker source, migrations and Wrangler template; setup copies
// them into a project folder it keeps between upgrades and runs the same installer as
// `npm run setup` there (ADR-0027).

export const WORKER_FILES = ["src", "migrations", "scripts", "playbooks", "prompts", "library-seed", "wrangler.jsonc", "tsconfig.json", "package.json"] as const;

export interface SetupOptions {
  packageRoot: string;
  env: Env;
  home?: string;
  dir?: string;
  sources?: string;
  timezone?: string;
  yes?: boolean;
  log: (line: string) => void;
  /** Injected in tests. */
  spawn?: typeof spawnSync;
}

export function workerDir(options: Pick<SetupOptions, "dir" | "env" | "home">): string {
  if (options.dir) return options.dir;
  const data = options.env.XDG_DATA_HOME?.trim() || join(options.home ?? homedir(), ".local", "share");
  return join(data, "unicorn", "worker");
}

/** The D1 id an earlier setup wrote, so an upgrade keeps the same database. */
export function databaseId(jsonc: string): string | undefined {
  const id = /"database_id"\s*:\s*"([^"]*)"/.exec(jsonc)?.[1];
  return id && !/^0+(-0+)*$/.test(id) && !/YOUR|REPLACE|placeholder/i.test(id) ? id : undefined;
}

export function stageWorker(packageRoot: string, target: string): { upgraded: boolean } {
  const template = join(target, "wrangler.jsonc");
  const previous = existsSync(template) ? databaseId(readFileSync(template, "utf8")) : undefined;
  mkdirSync(target, { recursive: true });
  for (const entry of WORKER_FILES) {
    const from = join(packageRoot, entry);
    if (existsSync(from)) cpSync(from, join(target, entry), { recursive: true, force: true });
  }
  // An upgrade keeps its own database. A first setup must never fall back to the id the package
  // was built with, which is the maintainer's, so it starts blank and the installer fills it in.
  const fresh = readFileSync(template, "utf8");
  writeFileSync(template, fresh.replace(/("database_id"\s*:\s*")[^"]*(")/, `$1${previous ?? ""}$2`));
  return { upgraded: Boolean(previous) };
}

export async function runSetup(options: SetupOptions): Promise<number> {
  const target = workerDir(options);
  const { upgraded } = stageWorker(options.packageRoot, target);
  options.log(`${upgraded ? "Upgrading" : "Setting up"} the Worker project in ${target}`);
  const args = [join(target, "scripts", "setup.mjs")];
  if (options.sources) args.push("--sources", options.sources);
  if (options.timezone) args.push("--timezone", options.timezone);
  if (options.yes) args.push("--yes");
  const result = (options.spawn ?? spawnSync)(process.execPath, args, { cwd: target, stdio: "inherit", env: { ...process.env, ...options.env } });
  return result.status ?? 1;
}
