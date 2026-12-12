import { homedir } from "node:os";
import { join } from "node:path";

import { CliError } from "@bunizao/cli-kit/errors";
import { operationsFor, type Catalog, type Operation } from "@bunizao/cli-kit/operations";
import { ED_REGIONS, EdClient, edCatalog, isEdRegion } from "edstem-cli/core";
import { createMoodleClientCore, createMoodleGateway, moodleCatalog } from "moodle-cli/core";
import { HttpClient, OnTrackClient, OnTrackService, createClock, ontrackCatalog } from "ontrack/core";

import { readText, yamlScalar, type Env, type UnicornConfig } from "./config";

// ADR-0054: the CLI runs every source Operation in-process on this machine, from the catalogs the
// source cores export. Nothing here routes a source call through the Worker.

export type SourceId = "moodle" | "ed" | "ontrack";
export const SOURCE_IDS: readonly SourceId[] = ["moodle", "ed", "ontrack"];

export const CATALOGS: Readonly<Record<SourceId, Catalog>> = {
  moodle: moodleCatalog,
  ed: edCatalog,
  ontrack: ontrackCatalog,
};

/** Every Operation this host can run: a CLI has a filesystem, so nothing is dropped. */
export function sourceOperations(source: SourceId): readonly Operation[] {
  return operationsFor(CATALOGS[source], { filesystem: true });
}

export interface SourceHost {
  env: Env;
  config: UnicornConfig;
  home?: string;
  fetch?: typeof fetch;
  /** A person is at a terminal, so a Moodle sign-in may open a browser. */
  interactive?: boolean;
}

/** Where each source's credentials come from, without contacting it. */
export interface SourceSetup {
  moodle: { baseUrl?: string };
  ed: { token?: string; apiBaseUrl: string; region: string; from?: string };
  ontrack: { baseUrl?: string; username?: string; token?: string; from?: string };
}

export async function resolveSetup(host: SourceHost): Promise<SourceSetup> {
  const home = host.home ?? homedir();
  const configRoot = host.env.XDG_CONFIG_HOME?.trim() || join(home, ".config");
  const { env, config } = host;

  const moodleYaml = await readText(join(home, ".config", "moodle-cli", "config.yaml"));
  const moodleBase = env.MOODLE_BASE_URL?.trim() || config.moodle?.baseUrl || (moodleYaml ? yamlScalar(moodleYaml, "base_url") : undefined);

  const edYaml = await readText(env.EDSTEM_CONFIG?.trim() || join(home, ".config", "edstem-cli", "config.yaml"));
  const region = [env.EDSTEM_REGION, config.ed?.region, edYaml ? yamlScalar(edYaml, "region") : undefined].find((value) => value && isEdRegion(value)) ?? "au";
  let edToken = env.EDSTEM_TOKEN?.trim() || undefined;
  let edFrom = edToken ? "EDSTEM_TOKEN" : undefined;
  if (!edToken && config.ed?.token) [edToken, edFrom] = [config.ed.token, "unicorn"];
  if (!edToken) {
    const sibling = (await readText(join(home, ".config", "edstem-cli", "token")))?.trim();
    if (sibling) [edToken, edFrom] = [sibling, "edstem-cli"];
  }

  const ontrackYaml = await readText(env.ONTRACK_CONFIG?.trim() || join(configRoot, "ontrack-cli", "config.yaml"));
  const fromYaml = (key: string) => (ontrackYaml ? yamlScalar(ontrackYaml, key) : undefined);
  const ontrack: SourceSetup["ontrack"] = { baseUrl: env.ONTRACK_BASE_URL?.trim() || config.ontrack?.baseUrl || fromYaml("base_url") };
  const envUser = env.ONTRACK_USERNAME?.trim();
  const envToken = (env.ONTRACK_TOKEN ?? env.ONTRACK_AUTH_TOKEN)?.trim();
  if (envUser && envToken) Object.assign(ontrack, { username: envUser, token: envToken, from: "environment" });
  else if (config.ontrack?.username && config.ontrack.token) Object.assign(ontrack, { username: config.ontrack.username, token: config.ontrack.token, from: "unicorn" });
  else if (fromYaml("username") && fromYaml("auth_token")) Object.assign(ontrack, { username: fromYaml("username"), token: fromYaml("auth_token"), from: "ontrack" });

  return {
    moodle: moodleBase ? { baseUrl: moodleBase.replace(/\/+$/, "") } : {},
    ed: { ...(edToken ? { token: edToken } : {}), ...(edFrom ? { from: edFrom } : {}), region, apiBaseUrl: ED_REGIONS[region as keyof typeof ED_REGIONS].apiBaseUrl },
    ontrack,
  };
}

/** Whether a source has what it needs to try, so cross-source verbs skip the rest quietly. */
export function configured(setup: SourceSetup, source: SourceId): boolean {
  if (source === "moodle") return Boolean(setup.moodle.baseUrl);
  if (source === "ed") return Boolean(setup.ed.token);
  return Boolean(setup.ontrack.baseUrl && setup.ontrack.username && setup.ontrack.token);
}

const SIGN_IN_HINT: Record<SourceId, string> = {
  moodle: "Run `unicorn auth moodle --url https://your.moodle.site`.",
  ed: "Run `unicorn auth ed` with an API token from Ed's settings.",
  ontrack: "Run `unicorn auth ontrack --url https://your.ontrack.site`.",
};

/** The signed-in context an Operation from this source runs on. */
export async function sourceContext(source: SourceId, setup: SourceSetup, host: SourceHost): Promise<unknown> {
  if (!configured(setup, source)) throw new CliError("auth", `${label(source)} is not set up on this machine.`, SIGN_IN_HINT[source]);
  const fetchImpl = host.fetch ?? globalThis.fetch;
  if (source === "moodle") {
    const baseUrl = setup.moodle.baseUrl!;
    const { getAuthenticatedSession } = await import("moodle-cli/sign-in");
    let session;
    try {
      session = await getAuthenticatedSession(baseUrl, { env: { ...host.env }, fetch: fetchImpl, nonInteractive: true });
    } catch (error) {
      throw new CliError("auth", `Moodle sign-in failed: ${(error as Error).message}`, SIGN_IN_HINT.moodle);
    }
    return createMoodleGateway(createMoodleClientCore(baseUrl, { cookie: session.cookie, sesskey: session.sesskey, userid: session.userid, fetchImpl }));
  }
  if (source === "ed") {
    return new EdClient({ token: setup.ed.token!, apiBaseUrl: setup.ed.apiBaseUrl, fetch: fetchImpl });
  }
  const { baseUrl, username, token } = setup.ontrack as Required<SourceSetup["ontrack"]>;
  const http = new HttpClient({ baseUrl, credentials: { username, accessToken: token }, fetch: fetchImpl });
  return new OnTrackService({ current: { baseUrl, username } }, new OnTrackClient(http), createClock());
}

export function label(source: SourceId): string {
  return source === "moodle" ? "Moodle" : source === "ed" ? "Ed" : "OnTrack";
}
