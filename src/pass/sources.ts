// Which campus sources have a sign-in saved, for the campus pass's tool list (ADR-0070).

import { resolveEdCredentials, resolveMoodleCredentials, type SourceCredentialStore, type SourceEnv } from "../sources";
import type { PassSource } from "./upstream";

export async function passConfiguredSources(env: SourceEnv, credentials: SourceCredentialStore): Promise<PassSource[]> {
  const lookups = credentials.getAll ? await credentials.getAll() : null;
  const get = async (id: "moodle" | "ed" | "ontrack") => lookups?.get(id) ?? (await credentials.get(id));
  const [moodle, ed, ontrack] = await Promise.all([get("moodle"), get("ed"), get("ontrack")]);
  const out: PassSource[] = [];
  if (resolveMoodleCredentials(env, moodle)) out.push("moodle");
  if (resolveEdCredentials(env, ed)) out.push("ed");
  if (ontrack.status === "ok") out.push("ontrack");
  return out;
}
