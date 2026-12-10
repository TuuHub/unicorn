# unicorn Architecture

This document defines unicorn's unified architecture: a single Operation registry compiled from runtime-neutral source cores and a zero-LLM memory kernel, split across two execution localities and projected onto four user and agent faces. The decision trail lives in [ADR.md](ADR.md); exact vocabulary lives in [GLOSSARY.md](GLOSSARY.md); face-by-face interaction contracts live in [INTERACTION.md](INTERACTION.md).

## 1. System thesis: Live and Memory under one contract

Campus data fragments across incompatible platforms. One university unit can put its syllabus and grades in Moodle, its Q&A in Ed Discussion, its task portfolio in OnTrack, and its deadline extensions in Gmail. Traditional aggregators force a binary trade-off:

- Wrap every source in a lossy common schema, discarding quizzes, file uploads, and forum threads.
- Mount four separate MCP servers into an AI client, flooding context with 60+ disconnected tools that lack cross-source joins and forget everything between sessions.

unicorn resolves both failure modes with three structural rules:

1. **One Operation catalog.** Runtime-neutral `/core` packages (`moodle-cli/core`, `edstem-cli/core`, `ontrack/core`) export their upstream fetch clients, typed Operation catalogs, and sign-in flows. unicorn composes those catalogs with its own memory-kernel Operations into one registry and renders the CLI, `SKILL.md`, and MCP Door from that single source.
2. **Locality-aware execution.** Live source Operations run in-process on whichever host holds credentials. Temporal memory Operations run in the cloud host holding SQLite/D1 history. Neither host proxies the other's domain.
3. **Zero LLM inside unicorn.** Reasoning stays in the AI agent the student already runs. unicorn owns deterministic perception, lossless change tracking, cross-source joins, shared state, and sovereign memory.

Live access answers what a page says at this second. Memory answers what changed since Tuesday, how one Unit spans four systems, what plan you saved on another device, and what corrections your agents must obey. Both layers share the exact same `/core` clients.

## 2. System topology and execution locality

![Unicorn system architecture](diagrams/system-architecture.svg)

unicorn spans two runtime localities plus an external reasoning tier:

- **External reasoning tier (user's own agents).** Claude Code, Codex, Cursor, claude.ai, ChatGPT, and Cowork run every LLM turn on the user's own model subscription or API key.
- **Local host (zero cloud required).** A laptop or VPS runs the published `@tuuhub/unicorn` npm package (binary `unicorn`). The CLI loads the Operation registry, executes live Moodle, Ed, and OnTrack Operations in-process against upstream APIs, handles local file transfers (`submit`, `download`), and generates `SKILL.md` for local shell agents.
- **Cloud memory layer (optional single deployable).** Either a single-user Cloudflare Worker (D1 + Durable Object hourly alarm) or a hosted multi-tenant Node server (`dist/server.mjs`, one SQLite file per student) running the identical request and cycle handlers. It executes hourly read-only ingestion through the same `/core` packages, maintains the lossless change ledger and bounded memory, and serves `/mcp`, `/mcp/admin`, and the Pearl & Ink `/panel`.

![Execution locality and cross-face flows](diagrams/execution-locality.svg)

### Where every Operation executes

| Operation class | Required state | Execution host | Network path |
| --- | --- | --- | --- |
| Live source read (`grades`, `ed threads read`, `moodle attempt`) | Source credentials | Local CLI host | Direct HTTPS to Moodle / Ed / OnTrack (zero Worker hop) |
| Live source mutation or file I/O (`submit`, `download`, `ed replies send`) | Source credentials + local filesystem | Local CLI host only | Direct HTTPS to upstream platform; blocked from cloud surfaces |
| Scheduled source ingestion | Stored cloud credentials + SQLite/D1 | Cloud Worker or Hosted Server | Hourly read-only pull through `/core` clients and Tier-1 manifests |
| Kernel memory query or state write (`changes_since`, `course`, `save_plan`, `memory`) | SQLite/D1 world state & memory | Cloud Worker or Hosted Server | Local CLI calls `POST /mcp`; remote AI clients call `POST /mcp` over OAuth 2.1 |

This split eliminates three architectural liabilities at once: file uploads never stream through a Cloudflare Worker, live queries avoid a double network hop, and the cloud layer stays read-only on upstream campus platforms by construction.

## 3. Operation registry and source core composition

Every sibling campus tool exports a runtime-neutral `/core` entrypoint (`moodle-cli/core`, `edstem-cli/core`, `ontrack/core`) with zero Node-only assumptions in its fetch client:

- **Fetch client.** Handles upstream transport, session context (such as Moodle `sesskey` derivation), pagination, and typed models including full gradebooks and submission states.
- **Operation catalog.** Declares every upstream action as a typed record:
  - `name` and human/agent descriptions (what it does, when to prefer another Operation, follow-up hints, cost estimate),
  - Zod input and output schemas,
  - `mutates: boolean` (gates `--dry-run` previews and `--yes` / `--final` confirmation),
  - `needsLocalFilesystem: boolean` (restricts `submit` and `download` to CLI hosts),
  - bound execution handler taking a configured client instance.
- **Sign-in modules.** Exported browser cookie import, Okta SSO, and CDP login helpers so `unicorn auth` replaces each sibling CLI's login command.

unicorn pins exact versions of these packages and reimplements zero upstream API logic. Upstream Operations reach every unicorn face on a dependency bump; upgrades remain explicit because Operation schemas sit on the MCP and `SKILL.md` contracts.

### Registry composition

unicorn merges the imported source catalogs with its own kernel Operations into one unified registry:

1. **CLI renderer** emits two layers:
   - **Layer 1 (Unit-first cross-source verbs):** `unicorn`, `due`, `find`, `grades`, `news`, `submit`, `download`, `unicorn UNIT`, plus kernel commands (`changes`, `briefs`, `plan`, `memory`, `auth`, `setup`). Each cross-source verb resolves the target Unit from enrolment and routes to whichever source owns the requested entity. Matching targets in two sources return `candidates` with zero guesswork.
   - **Layer 2 (Per-source namespaces):** `unicorn moodle ...`, `unicorn ed ...`, `unicorn ontrack ...`, projected straight from each source's Operation catalog so 100% of upstream actions stay accessible.
2. **Skill generator** renders `SKILL.md` from the exact same metadata (commands, arguments, mutation flags, output rules), eliminating documentation drift for terminal agents.
3. **MCP Door** exposes the 16 fixed kernel Operations, up to 20 user-defined SQL tools, 7 playbooks, and 6 `ui://` widget resources.

## 4. Ingestion lifecycle and two-tier plugin model

On the cloud host, a self-renewing hourly scheduler drives ingestion: a singleton `Scheduler` Durable Object alarm on Cloudflare Workers (re-arming in `finally` without consuming account cron trigger slots) or an in-process hourly loop in hosted Node mode.

### One deterministic cycle

Every cycle runs with zero LLM calls and binds an explicit `now: Date` clock parameter (never SQLite's `julianday('now')`) alongside the student's configured `settings.timezone`:

1. **Optional IdP sign-in step.** If you opt into unattended Okta sign-in and a source session is missing, expired, or within 48 hours of expiry, the scheduler runs sign-in in its own isolated alarm step ahead of ingestion so auth subrequests stay separate from sync budgets.
2. **Pull.** Enabled plugins fetch upstream state. Failures isolate per plugin and write readable error codes (`timeout`, `unauthorized`, `http_<status>`) into `activity_log` and `last_cycle`.
3. **Normalize.** Plugins map payloads to generic `Item` records with optional typed `Facet` arrays and dynamic `Capability` bindings.
4. **Diff and emit events.** The kernel compares each incoming Item against its stored snapshot and appends typed rows to the lossless `events` ledger.
5. **Derive Units and assign buckets.** Structured sources receive deterministic buckets (`labeled_by = 'structure'`); free text stays `NULL` (`unlabeled: true`) until the harness's `triage` playbook or the student assigns it.
6. **Refresh `TERM` memory.** When the active set of current-term Units changes, the kernel rewrites the `term` memory store and files a `term` brief (triggering the `onboard` playbook on cold start).
7. **Zero-LLM daily digest.** Once per local day at 07:00 in `settings.timezone`, if any new events, seven-day deadlines, or staff notices exist, the kernel writes one structured daily brief. Empty mornings write nothing.
8. **Retention.** Non-course Items older than the retention window flip to `archived` and emit an `item.archived` event. Re-appearing Items flip back to hot and emit `item.restored`. Events remain intact forever.

### Two plugin tiers

Plugins own ingestion and facet emission only. Change detection, Unit resolution, bucket indexing, digests, and retention bind to facets and primitives in the kernel.

- **Tier 1 (Declarative manifests).** JSON documents stored in SQLite/D1 and installable without a redeploy. A manifest declares identity, transport (HTTPS JSON, RSS/Atom, or Streamable HTTP MCP client), pagination (`link-header`, cursor, or page number), optional parent-list fan-out, auth (`PLUGIN_SECRET_*` bearer or Google OAuth), and field mappings onto `Item` and `Facet`. **Gmail** ships as a Tier-1 MCP-transport preset targeting Google's remote Gmail MCP, scoped to university domains, unit-code mentions, and a user-editable sender allowlist.
- **Tier 2 (In-repo code plugins).** TypeScript implementations for sources requiring multi-step protocols or rich parsers: **Moodle** (via `moodle-cli/core`, including timelines, gradebooks, and submission states), **Ed Discussion** (via `edstem-cli/core`, including thread categories and staff roles), **OnTrack** (via `ontrack/core`), and **Canvas** (personal access token, Link-header pagination, terms, assignments, submissions, announcements).

## 5. Dual-substrate data and memory model

unicorn splits persistent storage by reader. Machines diff SQL rows and evaluate exact timestamps; language models read concise prose. Mixing the two degrades both.

![Dual-substrate world state and sovereign memory](diagrams/data-and-memory-model.svg)

### Substrate A: Machine-read world state (SQLite / D1)

#### Generic Item, open Facets, and five finite primitives

Every ingested record shares one generic `Item` envelope (`id`, `source`, `kind`, `title`, `timestamp`, `url`, `body`, `raw`, `bucket`, `topic`, `labeled_by`). Plugins attach zero or more open-vocabulary `Facet` objects (`type`, `data`, `capabilities[]`). Each `Capability` binds one facet field onto one of **five irreducible behavior primitives**:

| Primitive | Field semantics | Kernel behavior unlocked | Campus example |
| --- | --- | --- | --- |
| `temporal` | Point in time | `upcoming` window queries, 07:00 digest deadlines, `deadline.changed` events | Assessment `due_at` |
| `state` | Value in a discrete set | Transition diffs, `state.changed` events | Submission status, OnTrack task state |
| `relation` | Reference to another item or unit | Cross-source joins, threading, `course-mention` linking | Forum reply to thread, email to Unit |
| `actor` | Person or role | Staff vs peer filtering, `notice.posted` events | Ed thread author with `authorRole` |
| `scalar` | Numeric measurement | Numeric diffs, `grade.changed` events, grade-scale banding | Assignment mark, grade percentage |

Capabilities remain open and plugin-declared; the five primitives form the fixed kernel surface. Adding a new domain concept binds fields onto an existing primitive with zero kernel code changes. Unbound facet fields still persist in SQLite and remain legible to the user's agent at read time.

#### Lossless typed event ledger

The kernel translates Item and primitive diffs into student-meaningful events, each assigned a monotonic integer `id` that serves as the stateless `changes_since(cursor)` cursor:

- **Lifecycle:** `item.added`, `item.archived`, `item.restored`
- **Field diffs:** `deadline.changed`, `state.changed`, `grade.changed`, `content.changed` (full before and after preserved without clipping)
- **Staff activity:** `notice.posted` (staff announcement or answer, with optional `topic`)

Untracked noise counters (such as Ed view counts or volatile `updated_at` timestamps) strip before diffing so unchanged items never churn the ledger. Events never prune.

#### Derived Units and five buckets

A **Unit** is one real course of study spanning every source that carries it. unicorn derives Units from enrolment. The **Unit resolver** applies a three-step ladder (first match wins):

1. Confirmed cross-source relation (`link_items` on `/mcp/admin`), covering shared Ed forums, irregular codes, or hidden courses.
2. Exact match on normalised unit code (`course-identity` facet, stripping whitespace and term suffixes such as `_S2_2026`), matched on `term` when both sides carry one or falling back to the active offering.
3. No heuristic fallback. Unplaced items return `unlabeled: true` (or `ambiguous: true` with `candidates` when multiple matches tie). The kernel never guesses.

Items organise into five semantic bucket paths:

- `course/<code>/<assignment>` (deadline, submission, OnTrack task, matching Ed category threads, related mail)
- `course/<code>/general` (lectures, exams, uncategorised course notices)
- `life/events` (clubs, seminars, career fairs)
- `life/admin` (enrolment, fees, timetables, official notices)
- `life/other` (everything else)

The `labeled_by` column records provenance: `structure` (deterministic ingest rule), `triage` (harness triage playbook), `client` (agent on-the-spot label or student move in the panel), or `NULL` (unlabelled).

### Substrate B: Agent-read sovereign memory (zero vectors)

Unicorn rejects vector stores for both memory and search. Single-user corpus search runs over SQLite FTS5 (`items_fts`) and typed views with zero embedding calls in the ingestion pipeline. For agent memory, probabilistic retrieval breaks reliability: a missed preference causes an agent to repeat a mistake without notice, and embedded chunks resist human editing.

Instead, unicorn keeps **four bounded Hermes-style markdown stores** totaling under 4,000 tokens (sized to stay within cap even for CJK text):

| Store | Character cap | Writer | Role |
| --- | --- | --- | --- |
| `user` | 1,400 | Agent (`memory`) or student (`/panel/memory`) | Who the student is, schedule constraints, formatting preferences |
| `notes` | 200 entries; snapshot up to 6,000 tokens | Agent (`memory`) or student (`/panel/memory`) | Working follow-ups and context; dated entries older than 21 days flag as stale |
| `term` | 1,000 | Kernel only | Active current-term Units derived from `course-identity` facets |
| `corrections` | 1,400 | Agent (`remember` / `memory`) or student (`/panel/memory`) | Verbatim rules ("Unit A quizzes are a hurdle, not a mark") |

#### Prompt delivery, write hygiene, and Sticky Undo

- **Frozen session snapshot.** When any MCP client initializes `/mcp`, the server serves `prompts/SOUL.md` (identity, session-start protocol, memory rules, live-vs-memory tool selection, untrusted-body defense) followed by a timestamped snapshot of all four stores plus recent rejections. Every tool result also appends one `Memory:` nudge (requesting onboarding when empty, consolidation above 80%, or stale-note review) above its `Next:` follow-up line.
- **Injection screening and optimistic concurrency.** Memory mutations (`add`, `patch`, `remove` by substring) execute in one atomic batch under `expectedUpdatedAt` checks. Because forum posts and emails carry untrusted text, the write screen rejects prompt-injection patterns and invisible or bidirectional Unicode characters. Over-limit writes fail with consolidation guidance and preserve existing lines intact.
- **30-day audit trail and Sticky Undo.** Every MCP tool call, sync cycle, and memory change logs to `activity_log` (recording actor, tool, arguments, timing, added/removed entries, and optional `reason`; long free text logs length only and credentials never log). Clicking **Undo** on an agent's memory write in `/panel/memory` restores the entry and records `rejected: true`. Both `memory` and `remember` refuse to re-add rejected entries, and the session snapshot lists recent rejections so agents stop repeating them. Undoing the undo withdraws the rejection.
- **24-hour panel-edit invalidation.** After the student edits memory in `/panel/memory`, tool results nudge active agent sessions for 24 hours to re-read `get_memory` if their initialization timestamp predates the edit.

## 6. Surfaces and model-collaboration protocols

Every surface projects from the shared Operation registry and storage kernel. [INTERACTION.md](INTERACTION.md) specifies the complete command grammar, prompt lifecycle, widget bridge, and panel layout. In summary:

- **`unicorn` CLI and `SKILL.md`.** Local-first two-layer CLI (Unit-first verbs + per-source namespaces) with TTY-aware tables, compact piped JSON, `--dry-run` / `--yes` mutation guards, and a generated agent skill.
- **MCP Door (`POST /mcp`).** 16 fixed read/state tools (`get_briefs`, `ack_briefs`, `write_brief`, `changes_since`, `course`, `life`, `search_items`, `upcoming`, `get_plan`, `save_plan`, `remember`, `label_items`, `status`, `run_playbook`, `get_memory`, `memory`), up to 20 user-defined SQL tools, 7 MCP prompts (`onboard`, `catch-up`, `weekly-plan`, `decompose-assignment`, `exam-prep`, `forum-brief`, `triage`), and 6 MCP Apps interactive widgets (`ui://unicorn/*`) with full text fallback and capability-gated `ui/message` and `ui/update-model-context` handoffs. Widgets mutate unicorn state only and never write to campus sources.
- **Admin MCP (`POST /mcp/admin`).** Self-deployed operator surface behind `ADMIN_TOKEN` for `link_items`, Tier-1 manifests, and SQL tool lifecycle (`define_tool`, `list_tools`, `delete_tool`, `describe_schema`, `browse_tools`, `install_tool`, `publish_tool`).
- **Pearl & Ink Panel (`/panel`, `/settings`).** Server-rendered human inspection, correction, and onboarding UI (CSP `default-src 'none'`, zero external font or script dependencies except the inline WebGL horn on hosted sign-in). Shows Overview, Changes, Due (with `.ics`), Units (with item regrouping), Briefs (including read briefs and Mark unread), Plans (with stale-line tick guard), Search, Activity Log, Memory (inline edit + Sticky Undo), Playbooks, Connect, Export JSON, and Sources / Deployment (or Account when hosted).

## 7. Security, trust boundaries, and mechanical guards

![Deployment stages and security boundaries](diagrams/deployment-and-trust.svg)

unicorn enforces safety in code and runtime flags, independent of prompt compliance.

### User-defined SQL tool guard

User-defined tools live in SQLite as data (`{ name, description, inputSchema, sql }`), capped at 20 per deployment, and share through PRs to a plain GitHub repository (`unicorn-tools`). Before saving or executing a SQL tool, a hand-rolled tokenizer (`validateSql`, stripping comments and string literals before token inspection) enforces six invariants:

1. First token must be `SELECT` or `WITH`; single statement only; forbidden DDL/DML/PRAGMA keywords rejected.
2. Every table reference in `FROM` and `JOIN` clauses, including full comma-separated join lists (`FROM v_items, oauth_tokens`), must target only the five read-only views (`v_items`, `v_upcoming`, `v_changes`, `v_courses`, `v_buckets`) or declared CTEs. `activity_log`, `source_credentials`, and `oauth_tokens` are unreachable.
3. `MAX_VIEW_REFERENCES = 6` bounds combinatorial cross-join cost before the outer row cap executes.
4. The guard rejects anonymous `?` parameters; only named `:param` placeholders declared in `inputSchema` bind at runtime.
5. A strict parenthesis-depth counter (never negative, ending at zero) guarantees no unmatched `)` or trailing `--` comment can escape the `SELECT * FROM (<sql>) LIMIT 200` wrapper.
6. Definition-time `EXPLAIN` runs against the wrapped statement with typed dummy binds so schema errors surface during `define_tool`, quoting the offending fragment so the client model can repair its query in one retry.

### Network SSRF and OAuth boundaries

- **OAuth 2.1 on `/mcp`.** Supports Dynamic Client Registration (DCR, capped at 20 clients) and Client ID Metadata Documents (CIMD, where a client supplies an `https://` URL as its `client_id`), plus static `MCP_TOKEN` bearer auth on self-deployed Workers and rotatable Personal Access Tokens (`uni_<tenant>_<mac>`) on hosted servers.
- **Unconditional Worker-wide SSRF guard.** Self-deployed Workers enable Cloudflare's `global_fetch_strictly_public` compatibility flag. Every outbound `fetch()` from the Worker, covering both CIMD metadata fetches and every Tier-1 declarative manifest URL, rejects private RFC 1918 and loopback addresses at the runtime boundary. Hosted Node mode disables CIMD because Node lacks `global_fetch_strictly_public`.
- **Cloudflare Access sign-in.** Optional "Continue with email" on self-deployed Workers scopes its Zero Trust Access application to `/login/access` alone (verifying `Cf-Access-Jwt-Assertion` RS256 against published keys and exchanging it for the standard panel session cookie). `/mcp` and OAuth endpoints stay unaffected.

### Credential custody and identity provider policy

- **No self-mutating Worker Secrets.** The Worker holds zero Cloudflare API tokens and cannot modify its own Secrets. Secrets enter through Wrangler or deployment automation.
- **Env-first credential precedence.** Credentials entered through `/settings` encrypt with AES-256-GCM (fresh 12-byte IV per write) using a key derived on demand via HKDF-SHA256 from `ADMIN_TOKEN` (self-deploy) or `HMAC(UNICORN_SECRET, tenant)` (hosted). Environment Worker Secrets take strict precedence over encrypted D1 values. Tier-1 manifests may reference only the dedicated `PLUGIN_SECRET_*` namespace.
- **Key rotation consequence.** Rotating `ADMIN_TOKEN` (self-deploy) or `UNICORN_SECRET` (hosted) changes the derived encryption key; stored source credentials return `{ status: "invalid" }` and surface `needsReentry: true` in `/settings`.
- **Unattended Okta IdP sign-in policy.** If you opt into Worker-side Okta + TOTP sign-in (via `okta-auth`), sign-in runs in a dedicated alarm step, reuses one Okta session across Moodle and OnTrack to avoid 30-second TOTP collisions, caps sign-ins at 6 per day, and halts further attempts on `rejected` or `unsupported` outcomes under `SHA-256(username, password, totpSecret)`. Updating any credential changes the fingerprint and lifts the block, preventing automated university account lockouts.

### Structural multi-tenant isolation

Hosted mode runs the identical Worker handlers (`handleDoor`, `defaultFetch`, `runCycle`) inside a Node 22.19+ server (`dist/server.mjs`) backed by `node:sqlite`. Each student receives an isolated SQLite file (`tenants/<id>.sqlite`) alongside a separate `control.sqlite` for accounts (scrypt) and sessions. User-defined SQL tools execute against a single tenant file and cannot cross file boundaries.

ADR-0056 replaces this storage before hosted mode opens to the public: one self-hosted PostgreSQL database with `FORCE ROW LEVEL SECURITY` keyed on `tenant_id`, sync workers behind an egress proxy that refuses private addresses, and envelope encryption with one data key per tenant under a master key kept off the database host.

## 8. Deployment modes

| Dimension | Local-Only CLI | Self-Deployed Worker | Hosted Multi-Tenant Server |
| --- | --- | --- | --- |
| Install / Provision | `npm install -g @tuuhub/unicorn && unicorn auth` | `unicorn setup` (from npm package) | Sign up on operator URL + paste/push tokens |
| Compute | User's laptop or VPS | User's free Cloudflare account | Operator's Node 22.19+ host (Docker + Caddy) |
| Storage | Local auth cache + filesystem | Single-user Cloudflare D1 | `control.sqlite` + `tenants/<id>.sqlite` today; self-hosted PostgreSQL with row-level security per ADR-0056 |
| Capabilities | All live Source Operations, `submit`, `download`, Unit verbs, `SKILL.md` | Local + hourly memory, change ledger, digests, `/mcp`, `/mcp/admin`, widgets, `/panel` | Same memory, `/mcp`, widgets, `/panel` (no `/mcp/admin`; DCR + PAT) |
| Credential custody | Device only | User's own Cloudflare account | Encrypted per-tenant under operator's `UNICORN_SECRET` |

## 9. Implementation status and unification horizon

unicorn converges its shipped memory-layer PR stack with the Operation-catalog CLI architecture:

- **Built in the memory-layer PR stack (`#2` through `#4`, plus `#8`), recorded in ADR-0046–0053 and ADR-0055:** Zero-LLM Worker kernel, five behavior primitives, lossless event ledger, derived course resolver and five buckets, Tier-1 manifests (JSON/RSS/MCP + Gmail preset), Tier-2 plugins (Ed via `edstem-cli/core`, Moodle via `moodle-cli/core` with gradebooks and Okta sign-in, Canvas), MCP Door (16 tools, 7 playbooks, 6 interactive widgets with capability-gated collaboration loop), Admin MCP, tokenizer-guarded user SQL tools, OAuth 2.1 (DCR + CIMD + `global_fetch_strictly_public`), Hermes-style Memory v2 with `SOUL.md`, 30-day `activity_log`, Sticky Undo (`rejected: true`), full Pearl & Ink `/panel`, Cloudflare Access email sign-in, deterministic notifications over five channels with an outbox (`src/notify/`, ADR-0055), and Hosted Multi-Tenant Node server (`dist/server.mjs`).
- **The Operation-catalog unification (ADR-0054), in progress.** Sections 2, 3, 6 and 8 describe the CLI, `SKILL.md` and `/core` catalogs in their target form. The order:
  1. Done: typed Operation catalogs exported from `moodle-cli/core` (0.14), `edstem-cli/core` (0.9) and `ontrack/core` (0.7.1, with submit, files and `ontrack/sign-in`), with Moodle sign-in from `moodle-cli/sign-in` and OnTrack's Okta sign-in from `ontrack/core`.
  2. Shipped in `@tuuhub/unicorn` 0.1.0 (`src/cli/`): the `unicorn` binary with Layer 1 verbs (`units`, `due`, `unicorn UNIT`, `grades`, `news`, `threads`, `find`, `read`, and the writes `submit`, `download`, `reply`, `ask`), Layer 2 namespaces generated from the three catalogs, Worker commands over `/mcp` and `/mcp/admin` (`status`, `sync`, `changes`, `briefs`, `memory`, `plan`, `settings`, `sources`, `open`), `unicorn auth login|status|logout`, `unicorn setup` from package assets, `unicorn commands` and a generated `SKILL.md`. Every write goes through one gate: plan, `--dry-run`, confirm or `--yes`. Still to come: Moodle forum, message and quiz writes (absent from its catalog), and the Door tools rendering from the same registry.
  3. Wire the OnTrack Tier-2 ingestion plugin and shared Okta IdP step onto `ontrack/core`.
