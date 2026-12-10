# Releasing

unicorn ships three things that change at different speeds, so each has its own version and
its own tags. All three use semver; while a scope is 0.x, a breaking change bumps the minor.

| Scope    | Version lives in     | Tag             | What a release does                                    |
| -------- | -------------------- | --------------- | ------------------------------------------------------ |
| `cli`    | `package.json`       | `cli-vX.Y.Z`    | Publishes `@tuuhub/unicorn` to npm, GitHub release     |
| `worker` | `src/version.ts`     | `worker-vX.Y.Z` | GitHub release (everyone deploys their own Worker)     |
| `panel`  | `web/package.json`   | `panel-vX.Y.Z`  | GitHub release (the panel ships inside the Worker)     |

The Worker also carries `SCHEMA_VERSION` in `src/version.ts`: the number of the newest file in
`migrations/`. A test fails when a migration is added without bumping it.

## What reads the versions

- `GET /health` answers `version: { worker, schema, build }`. `build` is the Cloudflare
  deployment id from the `CF_VERSION_METADATA` binding when the Worker has one, so two deploys of
  one version can still be told apart.
- `unicorn --version` prints the CLI version.
- `unicorn status` sets the deployed Worker's `/health` version against the Worker the installed
  CLI would deploy (the npm package carries the Worker source) and says to run `unicorn setup`
  when the deployed one, or its schema, is older.
- The panel reads its own version from `web/package.json` at build time.

## Cutting a release

1. `npm run versions` lists every scope's current version and tag.
2. `npm run release -- <scope> <patch|minor|major|x.y.z>` rewrites the version and starts
   `.github/release-notes/<scope>/<version>.md`. Write the notes: one sentence on what the release
   is, then `## Highlights`, one paragraph per line (the GitHub renderer keeps single newlines).
3. Open a PR, merge it.
4. Run the **Tag release** workflow on `main` with that scope (Actions tab, or
   `gh api -X POST repos/TuuHub/unicorn/actions/workflows/tag-release.yml/dispatches -f ref=main -f 'inputs[scope]=worker'`).
   It tags the commit that set the version (not the tip of `main`) and then:
   - `cli`: starts `release.yml` on the tag, which tests, builds, smoke-tests the packed CLI and
     publishes to npm (trusted publishing, or the `NPM_TOKEN` secret until that is configured).
   - `worker` / `panel`: creates the GitHub release from the notes file, or from generated notes
     since the scope's previous tag. Only CLI releases are marked Latest.

A pre-release version (`0.2.0-rc.0`) is tagged as a GitHub pre-release and published to npm under
the `rc` dist-tag, so it stays off the default install.

Tags are created by the workflow because a tag pushed with `GITHUB_TOKEN` is the only route that
works without a laptop; such a tag starts no workflow on its own, which is why Tag release
starts `release.yml` itself.
