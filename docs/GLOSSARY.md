# Glossary

Domain terms as unicorn uses them. If code and this file disagree, update one of them.

## Core and Operation architecture

- **unicorn:** A unified campus CLI and optional zero-LLM memory layer. One Operation registry compiled from runtime-neutral source cores drives local live actions, generated agent skills, a remote MCP Door with widgets, and the Pearl & Ink web panel. Reasoning always runs in the student's own AI agent.
- **Operation:** A named, schema-typed action on a source (read a thread, submit an assignment) or on the memory kernel (`changes_since`, `course`, `memory`). Each Operation declares Zod input/output schemas, descriptions, a `mutates` flag, a `needsLocalFilesystem` flag, and a bound handler. *Avoid:* capability (reserved for facet bindings), intent, command.
- **Operation Registry:** The single composed catalog merging imported source Operations with unicorn's kernel Operations. The CLI, `SKILL.md`, and MCP Door render from this registry.
- **Source Core (`/core`):** The runtime-neutral TypeScript package exported by each sibling tool (`moodle-cli/core`, `edstem-cli/core`, `ontrack/core`) containing its fetch client, Operation catalog, and sign-in helpers. unicorn pins these packages and reimplements zero upstream client code.
- **Execution Locality:** The rule governing where an Operation runs. Source Operations run in-process on whichever host holds credentials (the local CLI for live reads and file mutations; the cloud host for hourly read-only ingestion). Kernel Operations require SQLite/D1 state and run in the cloud host; the CLI reaches them over `/mcp`.
- **Kernel:** The source-agnostic cloud core owning the Item + Facet model, five behavior primitives, lossless event ledger, derived Unit resolver, five buckets, zero-LLM 07:00 digest, retention, and bounded memory.
- **Plugin:** A cloud ingestion integration declaring identity, auth, fetch, mapping, and emitted facets with zero downstream logic. **Tier 1** plugins are declarative JSON manifests (HTTPS JSON, RSS/Atom, or Streamable HTTP MCP) stored in SQLite/D1. **Tier 2** plugins are in-repo TypeScript modules powered by `/core` packages (Moodle, Ed, OnTrack) plus Canvas.
- **Unit:** One real course of study spanning every source that carries it, derived from enrolment via normalised unit codes (`course-identity` facet, term-aware). Confirmed relations (`link_items`) handle exceptions. *Avoid:* unified course, subject.

## Data, primitives, and change model

- **Item:** The generic normalized record emitted by every plugin: `id`, `source`, `kind`, `title`, `timestamp`, `url`, `body`, `raw`, `bucket`, `topic`, `labeled_by`, and `facets[]`.
- **Facet:** An open-vocabulary typed payload attached to an Item (such as `deadline`, `course-identity`, `course-mention`, `author`, `grade`). Facets form the contract between plugins and the kernel.
- **Capability:** A dynamic declaration inside a Facet binding one data field onto one of the five behavior primitives. Adding a new capability requires zero kernel code changes.
- **Behavior Primitives:** The five irreducible kernel concepts: `temporal` (point in time), `state` (discrete state set), `relation` (reference to another item or unit), `actor` (person or role), and `scalar` (number).
- **Event:** An immutable row in the lossless change ledger (`item.added`, `item.archived`, `item.restored`, `deadline.changed`, `state.changed`, `grade.changed`, `content.changed`, `notice.posted`). Each row carries a monotonic integer `id` used as the stateless `changes_since` cursor. Events never prune.
- **Bucket:** A two-level filing path on an Item: `course/<code>/<assignment>`, `course/<code>/general`, `life/events`, `life/admin`, or `life/other`.
- **`labeled_by`:** Provenance column recording who assigned an Item's bucket: `structure` (deterministic ingest), `triage` (scheduled harness playbook), `client` (agent on-the-spot or student panel regrouping), or `NULL` (returned with `unlabeled: true`).
- **Daily Digest:** A zero-LLM brief written at 07:00 in `settings.timezone` (bound against an injected `now` clock) listing new changes, seven-day deadlines, and staff notices. Skipped when nothing happened.
- **hot / archived:** Retention states on Items. Old non-course Items flip to `archived` and emit `item.archived`; re-appearing Items flip back to hot and emit `item.restored`.

## Memory and agent protocol

- **`SOUL.md`:** The system prompt served as MCP `instructions` at session initialization, defining tone, session-start steps, memory rules, live-vs-memory routing, and untrusted-body defense, followed by a frozen memory snapshot.
- **Memory Stores:** Four bounded Hermes-style markdown stores in `agent_notes` totaling under 4,000 tokens: `user` (1,400 chars), `notes` (200 entries, loaded whole into the snapshot up to 6,000 tokens; dated entries older than 21 days flagged stale), `term` (1,000 chars, kernel-only), and `corrections` (1,400 chars).
- **Sticky Undo / Rejection:** Clicking Undo on an agent memory edit in `/panel/memory` restores the store and logs `rejected: true` in `activity_log`. Future `memory` and `remember` calls refuse to re-add rejected text, and session snapshots list recent rejections for 30 days.
- **Brief:** A durable inbox entry (`briefs` table) written by the 07:00 digest, kernel term changes, or scheduled routines (`write_brief`). Read via `get_briefs`, acknowledged via `ack_briefs`, and inspectable (read or unread) in `/panel/briefs`.
- **Plan:** A shared per-subject Markdown checklist (`plans` table) read via `get_plan`, written via `save_plan`, and tickable across devices and `/panel/plans` behind a stale-line guard.
- **Playbook:** A named Markdown procedure (`onboard`, `catch-up`, `weekly-plan`, `decompose-assignment`, `exam-prep`, `forum-brief`, `triage`) served as an MCP prompt and via `run_playbook`. Executed by the user's own AI agent.
- **Routine:** A scheduled run of a playbook executed by the client harness (Claude Code routines, Cowork scheduled tasks) against `/mcp`.
- **Activity Log:** The 30-day audit table (`activity_log`) recording every MCP tool call (client name, tool, arguments, timing, error), source sync, and memory diff (actor, reason, added/removed entries, rejection flag). Unreachable by user-defined SQL tools.

## Surfaces and protocols

- **`unicorn` CLI:** The published npm terminal binary rendering Layer 1 Unit-first cross-source verbs, Layer 2 auto-generated per-source namespaces, local file transfers, and cloud kernel commands over `/mcp`.
- **`SKILL.md`:** The machine-generated agent skill emitted by `unicorn skills generate` from the Operation registry so terminal coding agents drive `unicorn` over the shell.
- **Door (`POST /mcp`):** The primary remote MCP endpoint mounted by AI clients: OAuth 2.1, `SOUL.md`, 16 fixed tools, up to 20 user-defined SQL tools, 7 playbooks, and 6 interactive widgets. Read-only on campus sources.
- **Admin MCP (`POST /mcp/admin`):** Self-deployed operator surface behind `ADMIN_TOKEN` for `link_items`, Tier-1 manifests, and SQL tool lifecycle. Disabled on hosted servers.
- **Widget (`ui://unicorn/*`):** One of six static HTML MCP Apps resources (`brief card`, `course view`, `changes feed`, `plan checklist`, `deadline timeline`, `connection status`) paired with full text fallback and capability-gated `ui/message` and `ui/update-model-context` handoffs. Mutates unicorn state only.
- **User-Defined Tool:** A read-only query tool defined as data (`name`, `description`, `inputSchema`, `sql`) over the five `v_*` views, validated by a hand-rolled SQL tokenizer guard (`MAX_VIEW_REFERENCES = 6`, paren-depth check, definition-time `EXPLAIN`, forced `LIMIT 200`). Shareable via `unicorn-tools` GitHub PRs.
- **Panel (`/panel`, `/settings`):** The Pearl & Ink server-rendered web surface for inspecting activity logs, editing memory with Sticky Undo, regrouping Unit items, managing sources, and connecting AI clients.
- **DCR / CIMD:** OAuth 2.1 client onboarding methods on `/mcp`. Dynamic Client Registration (RFC 7591, capped at 20 clients) works in both cloud modes. Client ID Metadata Documents (`https://` `client_id`) run on Cloudflare Workers only, gated on `global_fetch_strictly_public`.

## Deployment and auth

- **Self-Deployed Worker:** A single-user Cloudflare Worker + D1 + Durable Object scheduler deployed to the student's free Cloudflare account via `unicorn setup`.
- **Hosted Mode:** A multi-tenant Node 22.19+ server (`dist/server.mjs`, Docker + Caddy) running the identical Worker handlers with structural isolation (one SQLite file per student under `tenants/<id>.sqlite`).
- **Identity Provider Sign-In:** Optional Worker-side Okta + TOTP sign-in via `okta-auth` running in an isolated alarm step, reusing one Okta session across Moodle and OnTrack, capped at 6/day, and fingerprint-locked (`SHA-256`) on rejection to prevent account lockouts.
- **Credential Precedence:** Environment Worker Secrets win over AES-256-GCM encrypted D1 credentials keyed via HKDF-SHA256 from `ADMIN_TOKEN` (self-deploy) or `HMAC(UNICORN_SECRET, tenant)` (hosted). Tier-1 manifests access only `PLUGIN_SECRET_*`.
- **Cloudflare Access Sign-In:** Optional "Continue with email" on self-deployed Workers, scoped to `/login/access` alone so `/mcp` and OAuth stay unaffected.

## Retired and historical

- **Resident Pi agent / `POST /agent` / `ask`:** Retired (ADR-0034). Reasoning moved out of the Worker into the student's own AI clients.
- **Server-side LLM / Workers AI / BYOK / Subscription Token / Degradation Chain / Job Registry:** Retired (ADR-0034). unicorn calls zero models.
- **Telegram Converse / model-written notifier:** Retired (ADR-0032, ADR-0034). Notifications came back in ADR-0055 as deterministic rules with an outbox and five delivery channels; no model writes them.
- **Local Credential Broker (`PUT /credentials/:source`):** Unbuilt proposal (ADR-0052) superseded by optional Worker-side Identity Provider sign-in (ADR-0053); the cloud signs in on its own and `unicorn auth` never pushes (ADR-0054).
- **Source Adapter:** Historical term (ADR-0012) superseded by Tier-2 code plugins powered by `/core` packages.
