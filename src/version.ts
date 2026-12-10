// The Worker's own version, one of unicorn's three release scopes (docs/RELEASING.md):
//   cli    → package.json "version"      (npm @tuuhub/unicorn, tag cli-vX.Y.Z)
//   worker → WORKER_VERSION below        (the Cloudflare Worker and Node server, tag worker-vX.Y.Z)
//   panel  → web/package.json "version"  (the Next.js panel, tag panel-vX.Y.Z)
// Bump it with `npm run release -- worker <patch|minor|major|x.y.z>`, not by hand.

export const WORKER_VERSION = "0.1.0";

// The D1 schema this Worker expects: the number of the newest file in migrations/. A test
// keeps it in step, so adding a migration means bumping it here too. A Worker and a database
// whose numbers differ need `wrangler d1 migrations apply` (or `unicorn setup`) before they agree.
export const SCHEMA_VERSION = 21;

/** What /health reports under `version`. `build` is the Cloudflare deployment id when the
 * Worker has a version_metadata binding, so two deploys of one version can still be told apart. */
export function versionInfo(build?: { id?: string } | null): { worker: string; schema: number; build?: string } {
  return { worker: WORKER_VERSION, schema: SCHEMA_VERSION, ...(build?.id ? { build: build.id } : {}) };
}

/** -1, 0 or 1 for plain x.y.z versions (a pre-release suffix sorts before its release). */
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
