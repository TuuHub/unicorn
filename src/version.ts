// unicorn's versions (ADR-0059, RELEASING.md in unicorn-internal).
//
// One product version, the "version" in package.json: what npm publishes as @tuuhub/unicorn, what
// the v* tag names, and what the Worker and the panel report. The schema has its own number, so a
// Worker can say it is newer than its database.

import pkg from "../package.json" with { type: "json" };

export const VERSION: string = pkg.version;

/** The D1 schema: the number of the newest file in migrations/. tests/version.test.ts keeps it in
 * step, so a PR that adds a migration bumps it. A Worker newer than its database needs
 * `wrangler d1 migrations apply` (or `unicorn setup`). */
export const SCHEMA_VERSION = 31;

export interface VersionInfo {
  version: string;
  schema: number;
  /** The Cloudflare deployment id, when the Worker has a version_metadata binding. */
  build?: string;
}

/** What /health reports, so the panel, the sign-in page and `unicorn status` read one shape. */
export function versionInfo(build?: { id?: string } | null): VersionInfo {
  return { version: VERSION, schema: SCHEMA_VERSION, ...(build?.id ? { build: build.id } : {}) };
}
