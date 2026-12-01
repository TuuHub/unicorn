# unicorn

**One campus Operation catalog, split across two execution localities, with zero AI inside.**

Campus data scatters across incompatible systems. One course keeps its syllabus and grades in Moodle, its task portfolio in OnTrack, its Q&A in Ed Discussion, its announcements in Canvas, and its deadline extensions in Gmail. An AI agent reading those pages live sees only a frozen snapshot of one platform at a time. It forgets by the next conversation, misses what changed yesterday, and guesses links between systems that share zero identifiers.

unicorn resolves that split with one unified architecture: a single Operation registry compiled from runtime-neutral `/core` packages, executed across two localities, backed by a zero-LLM memory kernel that any AI agent and human can inspect, steer, and override.

![Unicorn system architecture](docs/diagrams/system-architecture.svg)

## The design philosophy

Five structural choices govern every module in unicorn:

1. **One Operation catalog, zero reimplemented clients.** `moodle-cli/core`, `edstem-cli/core`, and `ontrack/core` publish runtime-neutral fetch clients, typed Zod Operation catalogs, and sign-in flows. unicorn pins those packages, composes them with its memory-kernel Operations into one registry, and renders the local CLI, generated `SKILL.md`, and remote MCP Door from that single source. Upstream improvements and long-tail commands reach every surface on a dependency bump.
2. **Execution follows locality.** Source Operations run in-process on whichever host holds credentials. Live actions and local file transfers (`submit`, `download`) execute on your laptop or VPS against Moodle, Ed, and OnTrack with zero Worker hop. Temporal memory Operations (`changes_since`, `course`, `memory`, `save_plan`) require SQLite/D1 history and run in the cloud host; the CLI reaches them over `/mcp`. Neither host proxies the other's domain.
3. **Zero LLM inside unicorn.** Reasoning runs in the AI client you already use: Claude Code, Codex, Cursor, claude.ai, ChatGPT, or Cowork. Hourly ingestion, change diffing, Unit derivation, bucket labeling, daily digests, and retention execute with deterministic code and zero model cost.
4. **Dual-substrate storage split by reader, zero vectors.** Machines diff SQL rows and evaluate exact timestamps; language models read concise prose. World state lives in SQLite/D1. Agent memory lives in four bounded markdown stores totaling under 4,000 tokens, read in full at every session start. Full reads eliminate probabilistic retrieval misses and make every belief auditable and editable.
5. **Explicit ambiguity and mechanical trust boundaries.** Matching targets in two sources return `candidates` with zero guesswork; unplaced items stay `unlabeled`. Safety holds in code: cloud surfaces stay read-only on campus platforms, user-defined SQL tools pass a hand-rolled tokenizer (`validateSql`) over five read-only views (`v_*`, max 6 view references, paren-depth proof, definition-time `EXPLAIN`, `LIMIT 200`), Cloudflare's `global_fetch_strictly_public` blocks SSRF across OAuth CIMD and Tier-1 manifests, and hosted multi-tenant mode isolates each student in a separate SQLite file.

## How heterogeneous data composes into one model

Unifying Moodle timelines and gradebooks, OnTrack tasks, Ed threads, Canvas courses, Gmail mail, and custom Tier-1 RSS/JSON/MCP manifests demands open intake without degenerating into an opaque JSON dump. unicorn composes every source through four deterministic layers:

![Dual-substrate world state and sovereign memory](docs/diagrams/data-and-memory-model.svg)

1. **Generic `Item` + open `Facet` + five finite primitives.** Every plugin emits a generic `Item` carrying open typed facets whose fields bind onto five irreducible kernel primitives: `temporal` (`due_at` -> timelines and `deadline.changed`), `state` (transitions -> `state.changed`), `relation` (threads and `course-mention` links), `actor` (staff vs peer -> `notice.posted`), and `scalar` (grades -> `grade.changed` and grade-scale bands). Adding a domain concept takes a facet declaration, zero kernel code. Volatile counters (such as Ed view counts) strip before diffing so noise never churns history.
2. **Enrolment-derived Units.** You never configure which platforms a course uses. The Unit resolver joins courses sharing a normalised unit code and term (`course-identity` facet), letting confirmed cross-source relations (`link_items`) override institutional edge cases and returning `ambiguous: true` with `matches` on ties.
3. **Five semantic buckets with provenance (`labeled_by`).** Assessments create per-assignment buckets (`course/<CODE>/<assignment>`); matching Ed categories join them at ingest (`structure`). General notices land in `course/<CODE>/general`; non-course mail lands in `life/events`, `life/admin`, or `life/other`. Free text stays `unlabeled` (`NULL`) until the harness `triage` playbook files it (`triage`) or the student moves it in `/panel/units` (`client`), which future syncs and triage runs preserve.
4. **The lossless derivative over time.** Live tools return current state. Hourly diffing produces an append-only ledger of eight typed change events (`item.added`, `item.archived`, `item.restored`, `deadline.changed`, `state.changed`, `grade.changed`, `content.changed`, `notice.posted`) behind a monotonic `changes_since(cursor)` cursor. Retention archives old items (`item.archived`) while preserving every event forever.

## The dual-loop workflow

![Execution locality and cross-face flows](docs/diagrams/execution-locality.svg)

- **Fast live loop (local host, zero cloud required):** You or a terminal coding agent run Unit-first verbs (`unicorn due`, `unicorn grades UNIT`, `unicorn submit "UNIT TASK" report.pdf`) or auto-generated per-source namespaces (`unicorn moodle ...`, `unicorn ed ...`, `unicorn ontrack ...`). Reads print aligned tables on TTY and compact JSON on pipes. Mutating Operations preview their exact write plan under `--dry-run` and require explicit `--yes` or `--final` confirmation before executing straight from your machine.
- **Continuous memory loop (hourly cloud cycle):** A self-renewing Durable Object alarm (or in-process loop in hosted mode) runs read-only `/core` plugins and Tier-1 manifests against an injected `now` clock and `settings.timezone`. If you opt into Okta + TOTP sign-in, an isolated alarm step refreshes Moodle and OnTrack together under one Okta session, capping at 6 sign-ins per day and halting on a rejected `SHA-256` credential fingerprint to prevent account lockouts. Each cycle updates Units, buckets, `term` memory, and retention; at `07:00` local time it writes one zero-LLM daily digest brief whenever something happened.

## How unicorn collaborates with agents and humans

unicorn operates as a three-party closed loop across your AI agents, the memory kernel, and the Pearl & Ink `/panel`.

- **Every AI agent arrives briefed (`/mcp` + `SKILL.md`):** On `initialize`, the MCP Door serves `prompts/SOUL.md` plus a frozen timestamped snapshot of four bounded memory stores (`user` 1,400 chars, `notes` 2,200 chars, `term` 1,000 chars, `corrections` 1,400 chars) and recent rejections. Every door tool result appends a `Memory:` steering line (onboarding, 80% consolidation, 21-day stale-note review, or 24-hour panel-edit reload) above its `Next:` follow-up line. Seven shared playbooks (`onboard`, `catch-up`, `weekly-plan`, `decompose-assignment`, `exam-prep`, `forum-brief`, `triage`) run on demand or on client schedules; six `ui://unicorn/*` MCP Apps widgets render native cards in Claude and ChatGPT with complete plain-text fallback and capability-gated `ui/message` and `ui/update-model-context` handoffs.
- **The human holds final authority (Pearl & Ink `/panel`):** Every MCP tool call and sync logs to a 30-day `activity_log` (`/panel/activity`, never logging credentials). Memory writes pass injection and bidirectional-Unicode screening before saving. In `/panel/memory`, every agent edit displays a diff and its stated `reason` beside your stores: click any entry to edit inline, or click **Undo** to restore it and mark `rejected: true` (**Sticky Undo**). For 30 days, every AI client receives that rejection in its session snapshot, active sessions get a 24-hour reload nudge, and both `memory` and `remember` refuse to write rejected text back. Plan ticks in `/panel/plans` verify the exact line text against concurrent edits, and bucket moves in `/panel/units` lock placement across future syncs.

## Start local, add cloud memory when ready

### Stage 1: Unified local CLI (zero cloud)

```bash
npm install -g unicorn
unicorn auth
unicorn units
unicorn due --days 14
```

Run `unicorn skills generate` to emit `SKILL.md` for Claude Code, Codex, or Cursor.

### Stage 2: Continuous cloud memory (optional)

```bash
unicorn setup
```

Deploys your single-user Cloudflare Worker straight from the npm package (or use [SETUP.md](SETUP.md) for a source checkout or a Docker + Caddy hosted multi-tenant server serving one SQLite file per student).

## Four faces, one registry

| Face | Where it runs | Primary consumer | What it exposes |
| --- | --- | --- | --- |
| **`unicorn` CLI** | Local host (laptop or VPS) | Students, scripts, shell pipelines | Layer 1 Unit-first verbs, Layer 2 per-source namespaces, local `submit` / `download`, kernel commands over `/mcp` |
| **Generated `SKILL.md`** | Local host | Claude Code, Codex, Cursor | Deterministic shell contract rendered from the Operation registry |
| **MCP Door (`/mcp`)** | Cloudflare Worker or Hosted Node server | Claude, ChatGPT, Cowork, Cursor, mobile | OAuth 2.1, `SOUL.md` + memory snapshot, 16 fixed tools, up to 20 user SQL tools, 7 playbooks, 6 `ui://` widgets |
| **Pearl & Ink Panel (`/panel`)** | Cloudflare Worker or Hosted Node server | Student in a browser | 30-day activity log, inline memory edits with Sticky Undo, changes feed, unit regrouping, plans, `.ics` export, settings |

Self-deployed Workers also expose `POST /mcp/admin` (bearer `ADMIN_TOKEN`) for confirmed relations, Tier-1 manifests, and SQL tool lifecycle.

## Documentation

| Document | Audience & Scope |
| --- | --- |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Complete technical specification: Operation registry, execution locality, dual-substrate storage, SQL tokenizer guard, security boundaries, and build status |
| [docs/INTERACTION.md](docs/INTERACTION.md) | Interaction design across all four faces: CLI grammar, `SKILL.md`, MCP Door, playbooks, widgets, Pearl & Ink `/panel`, and closed loops |
| [SETUP.md](SETUP.md) | Progressive installation and operations guide for humans and coding agents (local CLI, Cloudflare Worker self-deploy, hosted Docker server) |
| [docs/GLOSSARY.md](docs/GLOSSARY.md) | Authoritative domain vocabulary, avoided terms, and retired historical concepts |
| [docs/ADR.md](docs/ADR.md) | Append-only architecture decision trail recording why each design choice happened |

User guides and live command references publish at [unicorn.tuuhub.com/docs](https://unicorn.tuuhub.com/docs).

## Source core packages

The sibling CLIs remain usable standalone and supply unicorn's upstream `/core` packages:

- [moodle-cli](https://github.com/bunizao/moodle-cli) (`moodle-cli/core`)
- [edstem-cli](https://github.com/bunizao/edstem-cli) (`edstem-cli/core`)
- [ontrack](https://github.com/bunizao/ontrack-cli) (`ontrack/core`)

## License

Apache License 2.0. See [LICENSE](LICENSE).
