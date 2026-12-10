import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

// The CLI's own settings and credentials, one JSON file readable only by its owner. Each source
// also falls back to its sibling CLI's files and env vars, so a student who already uses
// moodle-cli, edstem-cli or ontrack starts signed in.

export interface UnicornConfig {
  moodle?: { baseUrl?: string };
  ed?: { token?: string; region?: string };
  /** The session itself lives in ontrack's own encrypted cache, which `ontrack/sign-in` reads. */
  ontrack?: { baseUrl?: string };
  /** `token` is the Worker's MCP_TOKEN; `adminToken` its ADMIN_TOKEN, only needed to sync and change settings. */
  worker?: { url?: string; token?: string; adminToken?: string };
}

export type Env = Readonly<Record<string, string | undefined>>;

export function configPath(env: Env, home = homedir()): string {
  const explicit = env.UNICORN_CONFIG?.trim();
  if (explicit) return explicit;
  const root = env.XDG_CONFIG_HOME?.trim() || join(home, ".config");
  return join(root, "unicorn", "config.json");
}

export async function readConfig(path: string): Promise<UnicornConfig> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as UnicornConfig) : {};
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new Error(`Could not read ${path}: ${(error as Error).message}`);
  }
}

/** Write atomically with mode 0600: the file holds tokens. */
export async function writeConfig(path: string, config: UnicornConfig): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  await chmod(temporary, 0o600);
  await rename(temporary, path);
}

/** One top-level `key: value` from a sibling CLI's flat YAML config, without a YAML parser. */
export function yamlScalar(source: string, key: string): string | undefined {
  const match = new RegExp(`^${key}:[ \\t]*(.*)$`, "m").exec(source);
  const raw = match?.[1]?.replace(/\s+#.*$/, "").trim();
  if (!raw) return undefined;
  const quoted = /^(['"])(.*)\1$/.exec(raw);
  return quoted ? quoted[2] : raw;
}

export async function readText(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return undefined;
  }
}
