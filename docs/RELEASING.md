# Versions and releases

Decided in ADR-0059.

## One product version

unicorn has one public version: `"version"` in `package.json`. It is what npm publishes as
`@tuuhub/unicorn`, what the GitHub tag names (`v0.1.0`), and what the Worker, the Node server and
the panel report. They are one product shipped from one package: `unicorn setup` deploys the Worker
source the installed CLI carries, and the panel is built into that Worker. Semver; while unicorn is
0.x, a breaking change bumps the minor.

## Internal versions

Subsystems whose design moves on its own schedule get an internal version in `src/version.ts`.
They are never published or tagged. They say which design a running Worker has, and they move in
the PR that changes that design, with the change recorded in the subsystem's ADR.

| Version          | Now   | Bump when                                                                 |
| ---------------- | ----- | ------------------------------------------------------------------------- |
| `MEMORY_VERSION` | `5.1` | Major: the memory data model or the agent contract changes. Minor: behaviour within it (retrieval, ranking, staleness, fixes that change results). |
| `SCHEMA_VERSION` | `22`  | A migration is added. It is the newest file number in `migrations/`; `tests/version.test.ts` fails until it matches. |

Add another (for example the Door's tool contract) only when people need to tell two designs of it
apart on a running Worker.

## Where they show

- `GET /health`: `{ "status", "version", "memory", "schema", "build", … }`. `build` is the Cloudflare
  deployment id from the `CF_VERSION_METADATA` binding, so two deploys of one version differ.
- The sign-in page footer: `v<version>`, with the build id and date on hover.
- Once the CLI ships: `unicorn --version` prints it, and `unicorn status` sets the deployed
  Worker's `/health` against the version that CLI would deploy and says to run `unicorn setup`
  when the Worker or its schema is older.

## Cutting a release

The Tag release and Release workflows arrive with the CLI (`@tuuhub/unicorn`). Until then a
version bump is just the `package.json` change and its release notes.


1. `npm version <patch|minor|major> --no-git-tag-version` and write
   `.github/release-notes/<version>.md`: one sentence on what the release is, `## Highlights`, then a
   section per change, one paragraph per line. Mention any internal version that moved
   ("Memory 5.1: …", "Schema 23").
2. Open a PR, merge it.
3. Run the **Tag release** workflow on `main` (Actions tab, or
   `gh api -X POST repos/TuuHub/unicorn/actions/workflows/tag-release.yml/dispatches -f ref=main`).
   It tags the commit that set the version as `v<version>` and starts `release.yml` on the tag,
   which tests, builds, smoke-tests the packed CLI, publishes to npm and creates the GitHub release.

A pre-release (`0.2.0-rc.0`) goes to npm under the `rc` dist-tag and is a GitHub pre-release, so it
stays off the default install. Tags come from the workflow because cloud sessions cannot push tags;
a tag pushed with `GITHUB_TOKEN` starts no workflow, which is why Tag release starts `release.yml`
itself.
