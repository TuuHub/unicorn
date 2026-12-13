// unicorn's versions (ADR-0059, RELEASING.md in unicorn-internal).
//
// One product version, the "version" in package.json. It is what npm publishes as
// @tuuhub/unicorn, what the v* tag names, and what the Worker, the Node server and the panel
// report, because they all ship from that one package: `unicorn setup` deploys the Worker
// source the installed CLI carries.
//
// Below it, internal versions for subsystems whose design changes on its own schedule. They are
// never published or tagged; they say which design a running Worker has, and they move in the PR
// that changes that design.

import pkg from "../package.json" with { type: "json" };

export const VERSION: string = pkg.version;

/** The memory design (ADR-0047, ADR-0057 and its amendments): major when the data model or the
 * agent contract changes, minor for behaviour within it. History in ADR-0059. */
export const MEMORY_VERSION = "6.0";

/** The D1 schema: the number of the newest file in migrations/. tests/version.test.ts keeps it in
 * step, so a PR that adds a migration bumps it. A Worker newer than its database needs
 * `wrangler d1 migrations apply` (or `unicorn setup`). */
export const SCHEMA_VERSION = 25;

export interface VersionInfo {
  version: string;
  memory: string;
  schema: number;
  /** The Cloudflare deployment id, when the Worker has a version_metadata binding. */
  build?: string;
}

/** What /health reports, so the panel, the sign-in page and `unicorn status` read one shape. */
export function versionInfo(build?: { id?: string } | null): VersionInfo {
  return { version: VERSION, memory: MEMORY_VERSION, schema: SCHEMA_VERSION, ...(build?.id ? { build: build.id } : {}) };
}

/** -1, 0 or 1 for x.y.z versions (a pre-release suffix sorts before its release). */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => {
    const [core = "", pre] = v.replace(/^v/, "").split("-", 2);
    return { parts: core.split(".").map((n) => Number.parseInt(n, 10) || 0), pre };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < 3; i += 1) {
    const d = (x.parts[i] ?? 0) - (y.parts[i] ?? 0);
    if (d !== 0) return Math.sign(d);
  }
  if (x.pre === y.pre) return 0;
  if (x.pre === undefined) return 1;
  if (y.pre === undefined) return -1;
  return x.pre < y.pre ? -1 : 1;
}
