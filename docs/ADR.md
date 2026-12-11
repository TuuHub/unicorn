# Architecture Decision Records — unicorn

Status legend: **Accepted** = decided in the grilling session on 2026-07-06.

---

## ADR-0001 — Deployment model: single-user self-deploy template

**Status:** Accepted, then **amended by ADR-0046**: a hosted multi-tenant server runs beside self-deploy, and self-deploy stays the default.

**Context.** "Users fully deployed on Cloudflare free accounts." Two readings: a template each user deploys to their own CF account, or a multi-tenant service we operate.

**Decision.** Single-user self-deploy template. Each user one-click-deploys their own Worker + D1 to their own free CF account. We maintain code, not a service.

**Consequences.**
- BYOK and subscription tokens are trivially the *user's own* credentials in *their own* Worker secrets — no tenant isolation, no encrypted multi-tenant key vault.
- Moodle session cookies are per-user and private by construction.
- No user accounts, no auth system, no shared free-tier quota contention.
- The trade-off: no central operation means no cross-user features and each user bears their own setup.

---

## ADR-0002 — Worker runtime & client code: pure TypeScript, reimplement the needed subset

**Status:** Accepted, then **superseded by ADR-0054**: the sibling CLIs are TypeScript and publish their clients as `/core` exports, so unicorn imports them instead of reimplementing. Kept for history.

**Context.** The Worker needs Ed and Moodle API access. `edstem-cli/client.py` is a thin REST wrapper (~533 lines); the Moodle side we need is timeline/assessment calls, but `moodle-cli` carries ~1700 lines of scraper/parser/BeautifulSoup logic. Options considered: reuse Python via CF Python Workers, or rewrite in TS.

**Decision.** Pure TypeScript Worker. Reimplement only the subset of API calls actually needed (Ed: courses/lessons/threads; Moodle: timeline + keep-alive). Python CLIs remain independent for local/agent use.

**Rationale.** CF Python Workers are beta with heavy limits (no full requests/httpx, C-extension gaps, Browser Rendering is a Puppeteer JS API). Betting the core product on that is the wrong risk. If Moodle only needs the timeline AJAX API (no scraping fallback), the actual rewrite is far smaller than 1700 lines.

**Consequences.**
- Two client implementations to maintain (Python CLI + TS Worker), but each is thin.

**Validation (2026-07-06, resolved).** Inspected `moodle-cli`. The concern "Moodle has no API" is half-right: the *token* webservice (`/webservice/rest/server.php`) is usually disabled by schools. But `moodle-cli` doesn't scrape for the data we need — it calls Moodle's own internal front-end JSON API at `/lib/ajax/service.php` (session cookie + `sesskey` auth). Everything on the v1 track is clean JSON:
- `core_calendar_get_action_events_by_timesort` → timeline/ddls (`get_todo`, [client.py:227](../../moodle-cli/moodle_cli/client.py:227))
- `core_course_get_enrolled_courses_by_timeline_classification` → course list
- `mod_forum_get_discussion_posts` → forum posts

Only **course contents** (`_scrape_course_contents`, [client.py:222](../../moodle-cli/moodle_cli/client.py:222)) uses BeautifulSoup, and it's off the track-assessment path. So the TS rewrite is a thin `POST /lib/ajax/service.php?sesskey=X&info=Y` wrapper + a few methodnames + JSON parsing — the 708-line scraper is essentially unused. The rewrite is far smaller than the "1700 lines" this ADR originally feared.

**Residual risk (moved, not closed).** The cost shifts from *parsing* to *auth*: `sesskey` is bound to the logged-in session and must be kept fresh alongside the session cookie. The real spike is no longer "can we get the data" (yes, JSON) but "how long does session cookie + sesskey survive CF cron keep-alive, and how often must the user re-push" — which is exactly the ADR-0003 keep-alive line.

---

## ADR-0003 — Moodle auth: layered keep-alive with optional full-auto

**Status:** Accepted

**Context.** Moodle has no long-lived token path here; auth is Okta SSO via `okta-auth` (Playwright + TOTP, headless-capable locally, **not** runnable inside a Worker — no browser, and Okta Verify push-only schools can't be automated at all). CF cron *can* keep an existing session cookie alive cheaply.

**Decision.** Layered:
1. **Default (keep-alive):** user logs in once locally via `okta`, pushes the resulting cookie to the Worker with one command; Worker cron keep-alives it. Session death is a rare event → notify user to re-push (weeks apart).
2. **Opt-in (full-auto):** user may store password + TOTP secret in Worker secrets and let a future Browser-Rendering flow re-login unattended. User chooses their own security level.

**Consequences.**
- v1 ships the keep-alive layer only; full-auto is later and gated behind explicit opt-in.
- Never forces credentials-in-cloud; the safe path is the default.
- Push mechanism (a `moodle sync --push <worker-url>` style command or a small script) is a required deliverable on the CLI side. **Open:** decide whether it lives in `moodle-cli` or a standalone script.

**Mechanism (2026-07-06, resolved from code).** `sesskey` is not JSON — it's extracted from the dashboard HTML (`_ensure_session` → `parse_page_context(DASHBOARD_PATH)`, [client.py:154](../../moodle-cli/moodle_cli/client.py:154)). This is the Worker's one residual HTML parse, but it's a single regex for the `sesskey` value, not the 708-line scraper. It also determines the keep-alive mechanism: `sesskey` is bound server-side to the session, so a periodic `GET /my` (dashboard) does double duty — it keeps the session cookie warm **and** yields a fresh `sesskey` for subsequent AJAX calls. One cron tick, both jobs. The user pushes only the session cookie; the Worker derives `sesskey` itself on each tick.

---

## ADR-0004 — Server-side LLM: Worker stores subscription tokens, with degradation chain

**Status:** Accepted (with recorded risk)

**Context.** The end goal is OpenClaw-style breadth: connect as many subscription plans as OpenClaw connects, the same way it connects them — not just BYOK. Server-side automation (daily summaries, agentic annotation) needs a model.

**Decision.** Worker stores subscription tokens in secrets and calls the model on the user's plan quota. Degradation chain for reliability:

> **subscription token → BYOK API key → skip LLM step + notify**

Refresh failure or a rejected token auto-falls-back to a user-configured API key; if none, the LLM step is skipped (data still ingests normally) and the user is notified. **The data pipeline never fails because of an LLM outage.**

**Risk register (explicit).**
- Subscription-token use against unofficial endpoints carries ToS and fingerprint-detection risk; provider header/fingerprint changes can break it without warning. Accepted knowingly; the degradation chain is the mitigation that keeps the product functional when it breaks.
- Follow OpenClaw's connection method per provider as the reference implementation.

**Consequences.**
- Data ingestion (Ed/Moodle → D1 → Events) is fully decoupled from LLM availability.
- BYOK must be built as a first-class fallback, not an afterthought.

---

## ADR-0007 — LLM provider layer: Vercel AI SDK interface + custom subscription providers

**Status:** Accepted

**Context.** End-state needs OpenClaw-breadth provider coverage. Options considered: hand-rolled per-provider adapters, depending on OpenClaw's provider layer as a library (rejected: designed for persistent Node/local runtimes, extraction cost ≥ writing our own), or Vercel AI SDK.

**Decision.** All job code talks only to the **Vercel AI SDK interface** (`generateText` etc., Workers-native).
- **BYOK layer:** official AI SDK providers (Anthropic, OpenAI, Google, OpenRouter, DeepSeek, any OpenAI-compatible) — free breadth, zero maintenance.
- **Subscription layer:** two self-written custom AI SDK providers, `claude-subscription` and `codex-subscription`, implementing OAuth refresh + official-client-mimicking fetch (protocol reference: OpenClaw's implementation, code our own, Workers-compatible). Community packages like `ai-sdk-provider-claude-code` don't work — they spawn CLIs, Workers has no subprocess.
- Degradation chain (ADR-0004) becomes provider-instance swapping: `job → AI SDK → [claude-subscription | codex-subscription | any BYOK provider] → skip + notify`.

**Consequences.**
- The fragile part (subscription mimicry) is quarantined inside two small provider packages; when providers change fingerprints, only those packages change — job code untouched.
- Subscription coverage is deliberately narrow (Claude + Codex only); breadth comes from BYOK.

---

## ADR-0008 — Agent Job framework: pluggable registry with metering and hard budget caps

**Status:** Accepted

**Context.** End-state server-side agent duties (daily digest, Ed↔assessment association, real-time post triage, study planning, and more later) must be user-selectable, not hardcoded features. User requires accurate token accounting.

**Decision.** Agent Jobs are entries in a **job registry**: each job has an enable/disable toggle, its own schedule, a model/credential preference, and metered usage. Budget control is three-layer:
1. **Metering:** every LLM call's real `usage` (from API responses) is logged to D1 per job.
2. **Estimation:** projections are measured-data-backfilled ("this job used X tokens last week, projected Y/month") — not static guesses, since post length varies too much for a static table to be honest.
3. **Hard cap:** user sets a monthly ceiling (tokens or $). On breach, LLM jobs auto-pause and notify; the data pipeline (ingestion → D1 → Events) keeps running regardless.

**Job catalog (end-state, all user-selectable, none hardcoded-on).**
- **Daily digest** — new-post summaries + upcoming ddls + change alerts, one readable digest/day. Highest value density; the main subscription-quota consumer.
- **Ed post ↔ assessment association** — when a new Ed post mentions an extension / correction / added requirement, the agent identifies it and attaches it to the matching assessment; important changes escalate to a push. This is the core "tame the chaos" value.
- **Real-time post triage** — after each pull, judge which posts are important (staff announcements, high-value answers) and push immediately rather than waiting for the daily digest. High call frequency, heavy quota consumption — off by default.
- **Proactive study planning** — suggest a schedule from ddls + workload. Accuracy-sensitive; risks spray-of-suggestions, so gated behind explicit opt-in.
- **Extensible:** the registry is open; more jobs can be added without touching the framework.

**Consequences.**
- "User-selectable + accurate token estimation" is satisfied structurally: toggles + measured metering + hard caps.
- LLM budget exhaustion never kills data freshness (consistent with ADR-0004 degradation chain).
- **Open:** default-on set for a fresh deploy (leaning: daily digest on, everything else off).

---

## ADR-0005 — Data model: unified Course / Assessment / Event; agent-proposed cross-platform matching

**Status:** Accepted, then **generalized by ADR-0016**. Course/Assessment/Event are no longer the universal schema — they are facets the campus plugin declares over the generic Item model. The cross-platform matching decision below still holds *within the campus plugin*, **amended by ADR-0054**: Units are derived from shared unit codes, and confirmation is needed only for exceptions.

**Context.** Multi-course, multi-platform (Ed + Moodle). Same real course appears in both with different names/ids ("COMP1234" vs "Intro to Programming").

**Decision.** Unified D1 schema: one `courses` table (cross-platform mapping to one real course), one `assessments` table (`source` field marks origin), one `events` table (change timeline). Cross-platform course matching is **proposed by the user's MCP-client agent** (it reads both course lists, suggests mappings, writes them back via an MCP tool) and **confirmed by the user**. No server-side heuristic matcher, no server-side LLM for matching.

**Consequences.**
- Clean MCP queries ("what haven't I submitted, when is it due").
- Keeps the Worker LLM-free for querying and matching — matching intelligence lives in the client agent the user already pays for.
- Change detection and assessment tracking are first-class (rules out the "store raw JSON blobs" shortcut).
- **Open:** the exact MCP tool surface for propose/confirm mapping needs specifying.

---

## ADR-0006 — v1 scope, ingestion cadence, and onboarding

**Status:** Accepted

**Decisions.**
- **v1 face = MCP server** (+ cron engine + D1). Web dashboard and IM (Telegram/Discord) bot are v2/v3. This consumes the "Claude or Codex account access" requirement for interactive use — the user connects from their own client, zero chat UI to build.
- **Tracking semantics (v1):** ddl calendar + change detection (Moodle timeline → assessments, diff snapshots for new/rescheduled/status-changed) **and** submission-status monitoring. Ed-post-to-assessment association is deferred (needs matching logic).
- **Ingestion cadence: user-configurable per source.** No fixed schedule baked in; frequency stored in config. Single-user volume sits comfortably inside CF free tier regardless.
- **Onboarding: Deploy-to-Cloudflare button + settings page.** README button provisions Worker + D1; the Worker serves a minimal password-protected settings page for token/frequency/subscription credentials, writing to D1/secrets. Course mapping goes through the MCP agent. Non-technical users can complete setup without a terminal.

**Consequences.**
- v1 deliverables: TS Worker with cron ingestion (Ed token + Moodle keep-alive), unified D1 schema, MCP endpoint, settings page, Deploy button.
- Deferred: IM bot, web dashboard, Ed↔assessment association, Moodle full-auto re-login, local runner fallback.
- **Open risks carried forward:** Moodle timeline reachability without scraping (ADR-0002); cookie-push command home (ADR-0003); MCP mapping tool surface (ADR-0005).

---

## ADR-0009 — Surfaces: shared kernel, three faces

**Status:** Accepted, then **amended by ADR-0026** — the web-dashboard face is demoted to rendered reports and IM is upgraded to the primary conversational face; the shared-kernel principle stands. Kept for history.

**Context.** End-state has three surfaces: MCP server (v1), web dashboard (v2), IM bot (v3). Risk is duplicating change-detection / dedup / push logic across them.

**Decision.** The **cron engine + D1 + job registry is the single source of truth**. Surfaces are thin faces over it:
- **MCP** — query + write-back interface for the user's own agent (course-mapping proposals, "what's due", etc.).
- **Web dashboard** — read-only visualization (assessment timeline, unread posts) + the settings page.
- **IM bot** — proactive push channel + lightweight Q&A.

All three read/write the same tables; no surface owns business logic.

**Consequences.** Adding a surface is adding a face, not reimplementing the core. Push/dedup/change-detection live once, in the kernel.

---

## ADR-0010 — Notification channel: pluggable notifier abstraction

**Status:** Accepted

**Context.** Daily digest, important-post alerts, and imminent-ddl reminders all need an outbound channel. Single-user self-deploy, no server ops.

**Decision.** A `notifier` interface with built-in adapters: Telegram bot, Discord webhook, email (Resend / MailChannels). User fills their own webhook/token in the settings page. The IM-bot surface (ADR-0009) reuses this same layer.

**Consequences.** Users pick their channel; adding a channel is one adapter. Cost is writing a few adapters up front.

---

## ADR-0011 — Data retention: hot current term, cold archive

**Status:** Accepted

**Context.** D1 free tier is 5GB; a single user won't hit it for years, but unbounded history slows queries and change-detection scans and mixes dead courses into active ones.

**Decision.** Active data (current-term courses / assessments / events) stays hot. Past-term data is flagged `archived` — still queryable, excluded from cron pulls. Post bodies may be reduced to metadata after expiry.

**Consequences.** Queries and change-detection stay scoped to the current term. Clean architecture without a real space pressure.

---

## ADR-0012 — Platform extensibility: source-adapter abstraction, two sources first

**Status:** Accepted, then **subsumed by ADR-0017/0018**. The source-adapter idea grew into the full two-tier plugin model; "adapter" ≈ a Tier-2 code plugin. Kept for history.

**Context.** "Campus toolkit" implies aggregation beyond Ed + Moodle (Canvas, Gradescope, Blackboard, email, timetables…).

**Decision.** Define a **source-adapter interface**: `fetch → normalize to Course/Assessment/Event`. v1 implements only Ed + Moodle. Later platforms are one adapter each; the kernel and unified data model (ADR-0005) don't change.

**Consequences.** The adapter interface must be designed general enough up front to absorb future sources without kernel churn — the one place where a bit of up-front generality is warranted. Everything downstream (jobs, surfaces, retention) is source-agnostic by construction.

---

## ADR-0013 — Secrets: CF Secrets baseline, sensitive items quarantined

**Status:** Accepted

**Context.** The Worker must hold subscription OAuth tokens, optional Moodle password + TOTP, and the Ed token. Single-user self-deploy means the threat model is "the user's own CF account is secure" — acceptable. But CF Secrets are plaintext-readable to anyone with API access, and leakage via logs / error echoes is the real risk.

**Decision.** Layered:
- **Baseline:** all credentials in CF Secrets (threat model = user's own CF account). No client-held master-key encryption — cron is unattended, so a decryption key would have to live in Secrets anyway; zero net gain, added complexity.
- **Quarantine for the most sensitive (subscription tokens, Moodle password):** isolated in dedicated secrets and inside the dedicated provider packages (ADR-0007). Never logged, never echoed back, settings page is **write-only** for these fields (accepts input, never renders the stored value).

**Consequences.** Leakage surface (logs, error responses, settings-page reads) is closed for the high-value credentials. Baseline stays simple.

---

## ADR-0014 — Repository structure: single flat repo, no workspaces

**Status:** Accepted

**Context.** unicorn has several conceptual parts (kernel, source adapters, surfaces, custom subscription providers). Question: split into multiple repos, a workspace monorepo, or one flat package.

**Decision.** One flat repo, `TuuHub/unicorn`, single package. Kernel, adapters, and surfaces are folders, not packages. No pnpm/npm workspaces yet.

**Rationale.**
- The product is **one Cloudflare Worker, one deployable** (ADR-0001, ADR-0009). Dashboard, settings page, and IM-bot webhook are routes/handlers in the same Worker, not separate services. Multi-repo for a single deployable is pure coordination overhead for a solo dev — cross-repo version alignment, cross-repo PRs, duplicated CI — with no payoff.
- Source adapters normalize to unicorn's own Course/Assessment/Event model (ADR-0005); they have no reuse value outside unicorn, so they don't justify package boundaries.
- The **only** genuinely independently-reusable unit is the custom subscription providers (`claude-subscription`, `codex-subscription`, ADR-0007) — general AI SDK providers useful to anyone. When they prove out, they should become their **own top-level repos** (not sub-packages of unicorn), extractable via `git subtree split`. Pre-splitting now is paying interest on a future hypothesis.

**Consequences.**
- Simplest possible structure until a real second publishable unit exists.
- Workspaces get adopted only when/if the subscription providers are extracted — the moment that need is real will be obvious.

---

## ADR-0015 — Product reframe: AI-native information aggregation platform; campus is the flagship plugin

**Status:** Accepted (reframes ADR-0006 scope; campus remains v1's sharp edge)

**Context.** The campus toolkit is really one instance of a broader thing: an AI-native information aggregation platform where sources arrive as pluggable plugins. The design center of gravity is the plugin system — "how to accept everything" (海纳百川).

**Decision.** unicorn is a **plugin platform first**. Ed/Moodle become the **official flagship plugin bundle** used to dogfood the kernel. v1 still ships the campus plugin working end-to-end (keeps a real pain point pulling on the design), but the kernel API is designed for *arbitrary sources* from line one.

**Rationale.** "Aggregate all information" is a gravity well that kills side projects — no concrete pain to steer design. The live version of the reframe is "platform is the product, campus is the proof": build a general ingestion kernel, prove it against a real chaos (assessment tracking). "AI-native" is not marketing — it's the mechanism (below) that lets the schema stay loose because an LLM supplies structure at read time, so the platform can sit further toward "generic" than a traditional aggregator could.

**Consequences.**
- ADR-0005 (rigid unified Course/Assessment/Event) is generalized by ADR-0016; those types become facets the campus plugin declares, not the universal schema.
- ADR-0012 (source-adapter) is subsumed by the fuller plugin model (ADR-0017/0018).
- Scope discipline: v1 = kernel + campus plugin, not "everything." Breadth comes from plugins added later, not from v1 boiling the ocean.

---

## ADR-0016 — Universal data model: hybrid generic Item + optional typed facets

**Status:** Accepted (generalizes ADR-0005)

**Context.** A platform that accepts everything can't force all sources into a rigid schema (Course/Assessment/Event fits campus, not email/RSS/GitHub/etc.). But a fully generic blob makes the platform unable to *do* anything — tracking, change detection, and cross-source reasoning need structure. The spectrum's tension: **more generic = less the platform can do for you.**

**Decision.** Hybrid. Every record is a **generic Item** (`id, source, kind, title, timestamp, url, body, raw`). Plugins may attach **optional typed facets** (e.g. `deadline`, `thread`, `grade`). Structured features light up when a facet is present; records with no facet still store fine. The LLM supplies missing structure at read time (the AI-native lever from ADR-0015).

**Consequences.**
- 海纳百川 (generic base) and actual usefulness (facets) coexist instead of trading off.
- ADR-0005's Course/Assessment/Event become facets the campus plugin declares — not a universal schema.
- Facets are the contract between plugins and platform features (see ADR-0018).

---

## ADR-0017 — Plugin runtime: two tiers (declarative manifests + code plugins); no dynamic sandbox in v1

**Status:** Accepted (subsumes ADR-0012)

**Context.** What *is* a plugin technically, under single-deployable (ADR-0001), single-repo (ADR-0014), free-tier, self-deploy constraints? Rejected up front: dynamic third-party sandboxed plugins (need Workers for Platforms — paid — plus a trust/security model that is its own project; deferred to v3+), and one-Worker-per-plugin (violates single deployable).

**Decision.** Two tiers, both running inside the one Worker:
- **Tier 1 — declarative plugins (manifest).** Most sources are "hit an API, map fields to Item/facets." A manifest declares source, auth kind, fetch spec, and field→Item/facet mapping; a generic engine runs all manifests. **AI is the killer feature here:** an agent reads a sample response and generates the mapping — the user says "connect this API" and the agent writes the plugin. Covers REST/RSS/JSON APIs. Install = add a manifest, no code.
- **Tier 2 — code plugins (in-repo TS).** For sources needing real logic (Moodle's `sesskey` dance, OAuth flows, HTML parsing). Implement the Plugin interface, compiled into the Worker, added via PR + redeploy. Campus is Tier 2.

**Consequences.**
- 海纳百川 is achieved mostly through Tier-1 declarative manifests + AI-generated mappings, not a risky dynamic sandbox.
- Both tiers honor single-deployable and free-tier self-deploy.
- **Deferred (v3+):** dynamic third-party plugin loading (Workers for Platforms + trust model).

---

## ADR-0018 — Plugin contract: ingestion + facet declaration only; downstream is facet-driven

**Status:** Accepted

**Context.** Does a plugin only ingest (fetch + map → Item/facets), or does it also bundle its own jobs and notification logic? This is the line that decides whether "platform" is real.

**Decision.** Plugins are **ingestion-only**. A plugin declares: identity, auth, fetch, mapping, and **which facets it emits** — nothing more. Change detection, tracking, agent jobs (ADR-0008), notifications (ADR-0010), and retention (ADR-0011) all operate **generically over Items + facets** at the platform level. A plugin emitting a `deadline`-capable facet inherits ddl-reminder behavior for free, zero downstream code.

**Rationale.** Facets are the contract; the platform binds behavior to facets, not to plugins. The alternative (plugins bundle jobs) recreates "每个插件各自为政" — logic duplication, the kernel stops being a kernel, and facets earn nothing.

**Consequences.**
- Adding a source is: emit the right facets → inherit all platform capabilities.
- The kernel stays a kernel; plugins stay thin.

---

## ADR-0019 — Facet vocabulary: open facets, behavior bound to declared capabilities

**Status:** Accepted

**Context.** If facets are the plugin↔platform contract, who defines them? Closed vocabulary (platform-predefined) guarantees behavior works but forces novel sources down to generic Items — against 海纳百川. Fully open facets are infinitely extensible but a facet with no platform handler does nothing structured.

**Decision.** **Open facets, with platform behavior bound to declared *capabilities*, not facet names.** A facet declares standard capabilities (e.g. `has-deadline` with a `due_at` field, `has-unread`, `has-thread`); the generic tracker / notifier / change-detector binds to any facet declaring that capability — regardless of whether it's named `deadline`, `exam`, or `renewal`. Novel facets with no standard capability still store fine; the LLM reasons over them at read time (ADR-0015 / ADR-0016).

**Consequences.**
- Openness and usefulness stop fighting: vocabulary is open, behavior attaches to capabilities.
- **Refined by ADR-0020:** capabilities are *not* a fixed built-in list either. A capability is a dynamic declaration binding a facet field onto one of a small fixed set of **behavior primitives**. The finite, carefully-designed kernel surface is the *primitive* set, not a capability list — capabilities stay unbounded and dynamic.

---

## ADR-0020 — Behavior primitives: the finite kernel surface; capabilities bind to them dynamically

**Status:** Accepted (refines ADR-0019)

**Context.** ADR-0019 said "the capability set is the kernel API surface to design up front." That conflated two layers. A challenge surfaced it: why can't capabilities be whatever plugins declare, dynamically? They can. The distinction:
- **Declaration layer** — fully dynamic. A plugin declares any facet with any capabilities/fields; zero kernel change.
- **Behavior layer** — needs code. For the platform to *do* something (remind before a time, treat a change as an event, render a calendar), something must know what a field means.

The insight: the behavior layer can also be dynamic, if the kernel ships a small set of **generic behavior primitives** and a capability is a *binding* of a facet field onto a primitive — instead of one hardcoded handler per capability.

**Decision.** The kernel ships **five behavior primitives**. A capability is a dynamic declaration mapping facet field(s) onto a primitive. `has-deadline`, `has-exam-date`, `has-event-start` are three declarations against the *one* temporal primitive — not three handlers.

| Primitive | A field is… | Platform behavior unlocked | campus use |
|-----------|-------------|----------------------------|------------|
| **temporal** | a point in time | offset reminders, change-is-event, timeline/calendar render | deadlines, calendar |
| **state** | a value in a state set | transition-is-event, notify-on-transition-to-X | submission status, read/unread (2-state) |
| **relation** | a reference to another item | threading, grouping | forum threads, course membership |
| **actor** | a person/entity | filter/group by actor | author (staff vs peer) |
| **scalar** | a number | threshold alerts, trend | grade, unread count, price |

**Consequences.**
- The finite, deliberately-designed kernel surface is **these five primitives** — few, irreducible, cross-domain. Capabilities above them are unbounded and dynamic.
- A new domain capability (e.g. `has-grade`) is usually just a declaration onto `scalar` + a threshold config — no kernel change. Kernel code changes only if a genuinely new *primitive* is ever needed (rare by construction).
- Notification content is generic templating or AI-generated; reminder cadence is user-configurable per facet — none of it is hardcoded per capability.
- This is the concrete "AI-native lets the schema stay loose" mechanism: primitives give structured behavior where fields bind; the LLM covers everything unbound at read time.
- **Delivery boundary:** v1 implements validation, primitive-typed Events, temporal queries, confirmed relations, and generic facet access. Per-facet reminder cadence, transition targets, and scalar threshold policies follow after v1; they build on these primitives without changing plugin contracts.

---

## ADR-0021 — Scheduling: self-renewing Durable Object alarm

**Status:** Accepted (refines ADR-0006's cron mechanism)

**Context.** Cloudflare cron triggers are limited at the account level, and the deployment account already uses every slot. Deleting another product's trigger or requiring a paid plan would violate single-user self-deploy. The scheduling mechanism is not part of the plugin contract; only reliable periodic execution matters.

**Decision.** A singleton `Scheduler` Durable Object owns an alarm. Starting it schedules an immediate cycle; every alarm executes the source → kernel → retention → optional job pipeline and re-arms itself for one hour later in `finally`. Protected `POST/GET/DELETE /schedule` controls and inspects it.

**Consequences.** unicorn remains one Worker and runs automatically without consuming an account cron slot. Alarm state is durable and failures cannot prevent re-arming. Per-source cadence remains deferred; v1 uses one hourly cycle for every enabled source.

---

## ADR-0022 — Settings and secrets: status only, no self-mutation

**Status:** Accepted (corrects ADR-0006/0013's settings mechanism)

**Context.** A Worker cannot write its own Cloudflare Secrets without holding a high-privilege Cloudflare API token. Giving the application that token to save users one setup command would enlarge the blast radius far beyond the source credentials it protects.

**Decision.** Credentials enter through Wrangler or deployment automation and remain Worker Secrets. The settings page may show only whether bindings exist; it edits non-secret D1 configuration such as retention and enable toggles. It never renders secret values and never stores credentials in D1.

**Consequences.** First deploy retains a short CLI step, but the Worker never holds authority to rewrite its own deployment. Moodle session push is automated by `npm run moodle:push`, which pipes the cookie directly from `okta-auth` to Wrangler.

---

## ADR-0023 — Product reframe: unicorn is a resident agent; the kernel is its body

**Status:** Accepted (extends ADR-0015; promotes the jobs layer from periphery to product center)

**Context.** With the maintained dashboard rejected and MCP reading as "just a tool server," the product looked like an accessory to someone else's agent. The missing observation: an MCP-only unicorn is passive (answers only when asked) and amnesiac (client sessions forget). Meanwhile ADR-0004/0007/0008/0021 had already built the organs of an agent — server-side LLM with a degradation chain, providers, a budget-capped job registry, a durable scheduler. The question was never "can it be an agent" but "is the agent the product."

**Decision.** unicorn is a **resident secretary agent** running on the user's own free Cloudflare account. Its v1 mandate is exactly one job: **triage** — watch every facet event, suppress noise, speak only when something matters, and remember every correction. Anatomy:

- **Body (thick — the moat):** plugin runtime, deterministic zero-LLM ingestion, facet model, change detection, scheduler. Generic agent frameworks cannot replicate this cheaply: their perception is browser-and-scrape; ours is structured pipelines inside free quota, including authenticated sources behind SSO (ADR-0003).
- **Brain (thin — deliberately commodity):** an event-driven loop. Deterministic rules run first (a new deadline within 7 days is always important; no material change is dropped); a cheap model sees only the ambiguous middle; a better model handles planning/digest. Every call sits behind ADR-0008 budget caps, and the degradation chain guarantees perception survives brain death.
- **Coalescing:** facet events are debounced in a window (~10 min) so one bulk edit becomes one triage call and at most one notification. "Never spam" is a product invariant enforced structurally, not by prompt.

**Rationale.** The loop is commoditizable — any Hermes/OpenClaw-style framework rebuilds it in a weekend. The body is not. Effort distribution therefore stays roughly 9:1 body:brain, and every new feature passes the **weekend test**: if a generic framework could copy it in a weekend, keep it thin; if not, that is where unicorn invests. Because the kernel also serves external brains (ADR-0026's MCP face), unicorn degrades gracefully into "their best sensor pack" even if resident loops lose to generic frameworks — betting on the body means the brain war is won either way.

**Consequences.**
- Reasoning stays split: the resident loop performs short reflexes only; open-ended multi-step reasoning belongs to the user's own client via MCP. No server-side multi-turn agent loop.
- Memory becomes a real design surface → ADR-0024.
- Surfaces re-rank around the agent → ADR-0026.
- Triage judgment quality is the product's life-line; precision work on it is roadmap, not polish.

---

## ADR-0024 — Agent memory: dual substrate — facts in D1, judgment in capped notes; no vectors

**Status:** Accepted

**Context.** An agent that remembers corrections needs memory beyond world state. Candidate substrates: relational rows, a vector store, plain notes. The deciding question is **who reads it**.

**Decision.** Two substrates, split by reader:

- **World state** (what is true out there): structured Items/facets/Events in D1 (ADR-0016). The reader is the machine — change detection is a SQL diff and notifications fire at exact times; that cannot cron off prose.
- **Agent memory** (what unicorn believes about the user's world): **one markdown notes document** (optionally split by domain: preferences, per-course patterns) stored in D1, read in full on every reasoning call, and writable through an MCP tool so the user's own agent can persist judgments ("this course's quizzes don't count"). Two resident write paths exist, both narrow: a **corrections inbox** — replies to the Telegram bot are captured verbatim (zero-LLM) as dated entries in a `corrections` domain the triage judge reads next cycle — and **consolidation**: near the cap a budget-capped model call compresses the notes (merges duplicates, distills raw corrections into rules, drops obsolete entries). The resident loop never authors judgments beyond what the user literally said. The reader is the LLM — prose is its native format, and judgments are irregular enough to resist schema.
- **A hard token cap** on the notes (~4k, enforced across all domains combined). At 80% of the cap the resident consolidation pass compresses automatically; at the cap, writes fail with consolidation guidance. Forced forgetting is hygiene: it keeps density high enough that reading everything every time stays the correct strategy.

**Vectors are rejected** for both potential uses:
1. *Agent memory:* retrieval is probabilistic — a judgment that fails to be retrieved re-spams the user silently, which is fatal for a never-spam secretary. The corpus is KB-scale and fits in context; retrieval where full-read is possible is strictly information loss. Wrong memories must be findable and editable — open the note, fix the line; a vector store offers neither.
2. *Corpus search:* structured queries answer most questions (deadlines are fields, not similarity targets), keyword matching covers single-user term-scale data, and the MCP client filters candidates natively. Embeddings would also insert a model call into the zero-LLM ingestion path, violating ADR-0015's LLM-optional principle.

**Reversal condition.** Vectors may return only as an optional retrieval plugin (never in the ingestion path) when the archived corpus outgrows what an agent can read **and** keyword queries demonstrably fail real questions.

**Consequences.**
- Memory is fully auditable: the user can read and edit everything the agent believes.
- No embedding-model dependency, no index maintenance, no new budget line.

---

## ADR-0025 — Runtime form: event-driven serverless is load-bearing; capability ladder for heavier work

**Status:** Accepted (stress-tests ADR-0001/0021 against the agent mandate)

**Context.** Resident-agent frameworks are long-lived daemons on a VPS or local machine. Does the agent reframe (ADR-0023) force that form? The deciding variable is **duty cycle**: unicorn's secretary reacts for seconds per hour and idles otherwise — the textbook profile for event-driven serverless. Auditing free-tier limits against single-user load, everything (requests/day, D1 quotas, DO limits, memory) has 100×+ headroom; the single real wall is per-invocation CPU time (~10 ms on free). LLM calls are subrequest I/O and burn no CPU.

**Decision.** unicorn stays a single event-driven Worker. Daemonization is rejected: it pays for an always-on machine that idles 99.9% of the time, adds ops and attack surface, and — decisively — exits the free account that is unicorn's identity (ADR-0001). "Generic frameworks cannot run in this cost structure" is the moat reading of that constraint.

Long work is **step-chaining, not a process**: agentic tasks are discrete checkpoints (each LLM call is a natural breakpoint), state lives in the DO/D1, and alarms chain the steps (ADR-0021). What a Worker genuinely cannot do reduces to a real browser and a shell, handled by a **capability ladder**:

1. **Free core (non-negotiable):** ingestion, triage loop, step-chained tasks, and Browser Rendering within its free daily allowance for automated re-auth (upgrades ADR-0003's full-auto option; the laptop `moodle:push` peripheral remains the zero-dependency fallback).
2. **Paid muscle (optional plugin):** Cloudflare Containers for shell-grade work — scale-to-zero burst compute attached to a DO, not a daemon, so it does not break the form. The core never depends on it.
3. **Relief valve:** Workers Paid raises the CPU wall from 10 ms to 30 s with zero architecture change. The free tier is design discipline; paid is a valve, never the foundation.

Three engineering rules are **v1 foundations, not optimizations**, because they are how the design clears the CPU wall and stays trustworthy under retries:
- **Per-source step-chaining.** Each source syncs in its own invocation: subrequest and CPU budgets reset, and one source's failure cannot cascade.
- **Notification outbox.** Events flow through an outbox table and are delivered with idempotency keys and retry. A secretary that double-sends the same reminder loses trust instantly.
- **Lazy bodies.** Hot-store metadata + facets only; fetch full bodies on demand (when triage flags an item or MCP queries it).

**Reversal condition.** The daemon question reopens only if the mandate ever requires hours of *continuous* stateful work per day — in-process state that cannot be checkpointed (a live browser session, a shell environment) rather than mere task length.

**Consequences.**
- The wall's failure signal is explicit: single-step CPU kills in logs *after* chaining and lazy bodies → chain finer first, then open the valve.
- The architecture is tier-portable: scaling up is configuration, not migration — the structural advantage over the daemon form, where outgrowing the machine means moving house.

---

## ADR-0026 — Surfaces: pull/push two faces around the agent; UI is output, not asset

**Status:** Accepted (amends ADR-0009; ADR-0010's notifier layer is unchanged), then **amended by ADR-0054**: the CLI becomes a face over the Operation registry.

**Context.** ADR-0009's three faces predate the agent reframe. A maintained web dashboard duplicates what any MCP client renders on demand; a daily-driver CLI duplicates what MCP clients (Claude Code included) already are. Generated views are near-free in the LLM era; maintained views are inventory that rots.

**Decision.** Two faces over the kernel:

- **Push / converse — IM (primary face).** Telegram/Discord via ADR-0010 notifiers, upgraded from a delivery channel to a *conversational surface*: the user talks to unicorn where the pushes arrive, and it answers with memory (ADR-0024) and world state. Webhooks fit the Worker natively — ack fast, work in the background.
- **Pull — MCP.** Reframed from "the product" to "the port where other brains consult unicorn": the user's own Claude/agents pull structured, compact, filtered tool responses. Tool design *is* the context engineering — tools return projections, never dumps.

Web is demoted to **rendered reports**: `/settings` (exists, ADR-0022) plus `/digest` — HTML written at digest time, served as-is, linked from notifications. Zero framework, zero client state: an output artifact, not a surface.

Explicitly not built: a maintained dashboard; a daily-driver CLI (the setup installer is excluded — ADR-0027); ACP support (an agent-to-client protocol is coherent now that unicorn *is* an agent, but it is deferred until an editor-facing use case exists — MCP + IM cover every current consumer).

**Consequences.**
- Every MCP-speaking agent — and transitively every ACP-speaking client those agents plug into — becomes a unicorn interface for free; protocol-ecosystem growth accrues to the kernel.
- ADR-0009's core ("adding a surface is adding a face") stands; only the roster changed.

---

## ADR-0027 — Onboarding: one in-repo setup script, shared by humans and agents

**Status:** Accepted (completes ADR-0006's onboarding sketch; upholds ADR-0022's no-self-mutation), then **amended by ADR-0054**: unicorn ships as an npm package and `unicorn setup` deploys from it.

**Context.** Self-deploy is currently a README command list (login, D1 create, jsonc edit, migrate, secrets, session push, deploy, schedule start). Every manual step is an abandonment point. There are two audiences: humans in a terminal, and coding agents (Claude Code) told "deploy this."

**Decision.** One **in-repo installer**: `npm run setup` — a single linear Node script orchestrating: prerequisite checks → `wrangler login` → `d1 create` (capture `database_id`, write it back to `wrangler.jsonc`) → migrations → generate random `ADMIN_TOKEN`/`MCP_TOKEN` and feed `wrangler secret put` → optional `moodle:push` → deploy → `POST /schedule`. Wrangler runs as a child process with inherited stdio, so its own interactive flows (browser OAuth) pass through untouched — no PTY tricks solving a problem that does not exist. A `SETUP.md` documents the same path for agents: the cloning user says "deploy me" and the agent runs the same script. One path, two audiences.

Rejected for now: a published `npx create-unicorn` package. Deploy already requires the cloned repo (migrations, `wrangler.jsonc`), and publishing adds template-download machinery for zero current external users. Revisit when a real second deployer exists — it is an hour of wrapping then.

**Consequences.**
- Onboarding collapses to `git clone` + one command (+ the unavoidable browser OAuth).
- The installer is disposable glue, not a maintained surface — it does not violate ADR-0026's no-CLI stance.
- Secrets still enter only through Wrangler (ADR-0022 upheld).

---

## ADR-0028 — Resident brain: Pi behind a narrow runtime seam

**Status:** Accepted (supersedes ADR-0007's Vercel AI SDK choice and amends ADR-0023's prohibition on server-side multi-turn loops)

**Context.** ADR-0023 correctly kept the resident brain thin, but its blanket rejection of a server-side multi-turn loop also blocked the conversational IM surface promised by ADR-0026. The existing one-shot `TextGenerator` is enough for digest and triage; it is not enough to answer a follow-up question, call several Unicorn tools, stop safely, resume with history, or expose one consistent loop to HTTP and Telegram. Cloudflare OS now runs `pi-agent-core` inside Workers, removing the runtime-compatibility uncertainty while leaving persistence and product policy to the host.

**Decision.** unicorn uses `@earendil-works/pi-ai` for model transport and `@earendil-works/pi-agent-core` for bounded conversational tool loops. Pi is the brain implementation, not the Unicorn kernel. The external `ResidentAgent` interface contains only `run(turn)` and `reset(conversationId)`; Pi contexts, messages, tools, provider events, and replay details stay inside that module.

The production-default provider is the native Cloudflare Workers AI binding. A small fetch adapter translates its non-streaming text/tool response into the OpenAI event stream already consumed by Pi, so no Cloudflare account token is stored inside the Worker. An explicit `AI_API_KEY` and optional `AI_BASE_URL` take precedence for BYOK deployments. Provider selection remains behind the same runtime seam.

The resident loop is deliberately narrower than a general-purpose agent:

- Read-only Unicorn tools expose compact D1 projections for items, upcoming deadlines, changes, memory, and sync status.
- No arbitrary network, SQL, shell, code execution, plugin installation, settings mutation, or source-side write is available.
- Durable Object routing serializes turns per conversation; D1 stores messages, idempotent turn results, and measured job usage.
- A bounded recent-history window is replayed. Old rows remain auditable without entering every prompt.
- Provider failure, timeout, budget exhaustion, and loop exhaustion are explicit domain failures. Ingestion remains independent.

The existing `TextGenerator` interface stays as the one-shot seam for digest, triage, and memory consolidation, with a Pi adapter replacing the AI SDK adapter. This keeps those deep modules unchanged and prevents Pi types from spreading through the codebase.

**Consequences.**

- ADR-0007's provider implementation changes from Vercel AI SDK to Pi, while its provider-isolation intent remains.
- ADR-0023 now permits bounded multi-turn reasoning for direct user conversations; scheduled triage stays a deterministic-first one-shot judge.
- ADR-0026's Telegram converse face becomes real without weakening MCP as the port for external brains.
- `nodejs_compat` becomes part of the Worker runtime contract and must be verified by Wrangler dry-run and production smoke tests.
- Workers AI becomes a first-class Worker binding; no model secret is required for the default edge deployment.
- Pi version changes are explicit upgrades, not floating dependency updates, because message and event semantics sit on a persistence seam.

---

## ADR-0029 — Product: unicorn is the agent, the harness is the product, users bring their own client

**Status:** Accepted (2026-09-16; supersedes ADR-0023's "no server-side multi-step reasoning" and its 9:1 body:brain rule; extends ADR-0028)

**Context.** Mounting Ed, Moodle, OnTrack and an email MCP separately into a client agent does not work in practice: 60+ source-shaped tools, no cross-source join, and the client model rarely plans a multi-source query on its own. The three jobs the user actually wants are not one-shot lookups:

1. **Plan the week** — a cross-course to-do for the next 7 days that knows which emails to search (extension, reschedule, due) and asks back when the data is ambiguous.
2. **Assignment reminder and decomposition** — when an assessment enters its due window, read its spec, split it into tasks, and lay them out day by day.
3. **Staff forum brief** — what teaching staff said on the forum since the last brief, delivered wherever the user's agent runs.

All three need a strong model running a bounded multi-step loop over persistent state, plus a scheduler that acts when nobody is asking. Several alternative shapes were considered and rejected in the same session: a query-time "meta-MCP" that routes among N mounted MCP servers (tool-selection just moves down a level, tokens and latency double); a zero-LLM cache with course-shaped tools and `query(sql)` (cannot plan a week or split an assignment); a template ladder / JSON plan DSL for weak client models (the use cases need reasoning, not form-filling); LLM-written scripts in Dynamic Workers (paid, beta).

**Decision.** unicorn is the agent. The user's own client (Claude Code, Claude Cowork, a Grok bot, Hermes, anything that speaks MCP) is a thin front; unicorn does the reasoning server-side with the user's own model credentials. Three commitments:

- **Brain is first-class.** The Pi loop (ADR-0028) becomes the product surface. It runs up to a dozen tool turns per request, drives itself from **playbooks** (ADR-0031), and owns durable **plans** and **briefs**. A capable BYOK model is the recommended production configuration; the native Workers AI binding remains the zero-secret default and the degradation path, not the design target.
- **Body stays.** Hourly ingestion into D1, change detection, capped memory and the scheduler are unchanged (ADR-0015 – ADR-0025). They exist so the brain never re-fetches four sources per question and can answer "what changed", which no client session can.
- **Harness is the investment.** Playbooks, tool projections, memory, plan state, budget caps and scheduled triggers are the analogue of a coding agent's skills, tools, memory and hooks. That is where new effort goes; new sources are plugins (ADR-0017, ADR-0033), not new reasoning code.

**Consequences.**
- ADR-0023's weekend test still applies to the body; the brain is exempt because the value is in the playbooks and state, which are unicorn-specific.
- The MCP surface for clients shrinks to a door (ADR-0030); the IM converse face is retired (ADR-0032).
- Token cost lives in unicorn's ADR-0008 ledger under one job (`resident-agent`), never in the client.

---

## ADR-0030 — Door: a two-tool MCP front for client agents, a separate admin MCP for operators

**Status:** Accepted (amends ADR-0026's MCP face)

**Context.** The existing `/mcp` exposes ~15 kernel-shaped tools (items, events, relations, manifests, jobs, memory). That is the right surface for an operator, and the wrong one for a client agent that should just hand the question over. Tool count in the client's context is the whole problem ADR-0029 exists to solve.

**Decision.** Two MCP endpoints on the same Worker:

- **`POST /mcp` — the door** (bearer `MCP_TOKEN`). Exactly four tools:
  - `ask({ question, conversationId? })` → `{ answer, toolsUsed, usage }`. Runs one resident-agent turn (ADR-0028 seam) through the per-conversation Durable Object. `conversationId` defaults to `"mcp"`; clients may pass their own to keep separate threads.
  - `get_briefs({ unreadOnly? = true, limit? = 20 })` → `[{ id, kind, subject, title, body, createdAt, readAt }]`, newest first.
  - `ack_briefs({ ids })` → marks briefs read.
  - `remember({ text })` → appends a dated line to the `corrections` memory domain verbatim (zero-LLM; replaces the Telegram `/remember` command).
  The server's `instructions` field tells the client: call `get_briefs` at the start of a session and whenever the user asks what is new; route every question about courses, deadlines, forums, email or planning to `ask`; never answer those from its own knowledge.
- **`POST /mcp/admin` — the operator surface** (bearer `ADMIN_TOKEN`). The existing tool set unchanged (`list_items`, `get_item`, `list_upcoming`, `list_changes`, relations, manifests, agent jobs, memory). Operators and setup agents use it; client agents never mount it.

`POST /agent` (ADR-0028) stays as the raw HTTP form of `ask` for scripts.

**Consequences.**
- A client sees four tools and one sentence of instructions; the 60-tool problem is gone by construction.
- `ask` is synchronous. The turn budget is 55 s wall (under the default MCP client timeout) with the loop capped by ADR-0031's turn limit; a timeout is an explicit `timed_out` error, never a partial answer presented as complete.
- `mcp-server.test.ts` splits into door and admin suites; the door suite proves the four tools and the instructions text.

---

## ADR-0031 — Playbooks: procedures are the harness; plans and briefs are durable state

**Status:** Accepted

**Context.** ADR-0028's loop has four read tools, four turns and a generic system prompt. It can answer "what is due", not "plan my week". The missing pieces are procedure (what to gather, what to search, when to ask back, what to output), richer tools shaped for those procedures, and state that outlives one turn.

**Decision.**

**Playbooks.** A playbook is a markdown procedure bundled in the Worker (`src/agent/playbooks/*.md`, imported as text) with a small header: `id`, `title`, `trigger` (`on-demand`, `daily`, `weekly`, or `assessment-due-window`), and `output` (`answer` or `brief`). Three ship in v1:

| id | trigger | output | procedure summary |
|----|---------|--------|-------------------|
| `weekly-plan` | on-demand; also `weekly` (Monday, at the resident job's `schedule_hour_utc`) | brief | List courses. Pull deadlines for 14 days with submission status, open OnTrack-style tasks, staff posts for 7 days, and emails matching due / extension / reschedule / exam / quiz. Rank by due date and effort. Lay out 7 days. If two deadlines collide or a spec is missing, say what is unknown and ask one question. Output: per-day checklist plus a "needs your input" list. |
| `decompose-assignment` | `assessment-due-window` (an assessment enters 7 days to due, is not submitted, and has no plan yet) and on-demand | brief + plan | Read the assessment body, the course's staff posts that mention it, and emails that mention it. Split into 3–7 concrete tasks with an estimated hour each. Spread across the days left, lighter on weekends per memory. Save as a plan keyed by the assessment. Output the plan. |
| `forum-brief` | `daily` (at `schedule_hour_utc`) and on-demand | brief | For each active course, staff-authored threads (author role `staff`/`admin`, or thread type `announcement`, or pinned) since the last forum brief. Group by course. One line per thread: what changed for the student, with the link. Skip courses with nothing. Empty result → no brief. |

Playbook text is part of the system prompt for every `ask` turn (three procedures fit in about a thousand tokens), so the model follows the matching procedure when the question calls for it and answers directly otherwise. Scheduled runs invoke one playbook explicitly through a `PlaybookRunner` that runs an ephemeral loop (no conversation history) and stores the result as a brief.

**Tools.** The resident tool set grows to fit the procedures, all read-only on sources:
`list_courses`, `get_course_overview(course)` (identity, assessments with status, recent staff posts, emails mentioning the code, whether an OnTrack-style task source exists), `search_items(query, kind?, course?, since?)` (D1 `LIKE` over title and body, projection only), `get_item(source, itemId)` (full body), `list_upcoming`, `list_changes`, `list_staff_posts(course?, since?)`, `list_memory`, `get_sync_status`, `get_plan(kind, subject)`, `save_plan(kind, subject, content)`, `remember(text)`. The loop limit rises from 4 to 12 turns; the wall budget is 50 s. Tool results stay projections (ADR-0026).

**State.** Two tables, both single-user and unbounded only by retention:
- `plans(id, kind, subject, content, created_at, updated_at)` — `kind` is `weekly` or `assignment`; `subject` is an ISO week or `source item_id`. One current row per (kind, subject).
- `briefs(id, kind, subject, title, body, created_at, read_at)` — `kind` is `weekly-plan`, `assignment-plan`, `forum-brief` or `digest`. The existing daily digest writes its output here too so `get_briefs` is the one inbox.

**Budget.** All Pi usage — `ask` turns and scheduled playbooks — is metered under the existing `resident-agent` job (ADR-0008). A scheduled playbook that would exceed the cap is skipped with a logged reason and a one-line brief saying so; `ask` fails with `budget_exhausted` as today.

**Consequences.**
- Playbook edits are the primary way to improve the product; they are reviewed like code and covered by tests that assert the prompt contains each procedure.
- Staff detection relies on the Ed thread payload (`user.role` / `type` / `is_pinned`); the Ed plugin gains an `authorRole` field on its `author` facet.
- Course attribution for items without a `course-membership` facet (emails) uses unit-code mentions (ADR-0033).
- Migrations: `0009_plans.sql`, `0010_briefs.sql`.

---

## ADR-0032 — Delivery: pull-only; the Telegram converse face is retired

**Status:** Accepted (amends ADR-0026; ADR-0010's notifier stays for operational alerts)

**Context.** ADR-0026 made Telegram the primary converse face because MCP was "just a tool server". With ADR-0029 the user talks to unicorn through their own agent, and an IM conversation loop is a second front to maintain for a user who is no longer the target. Push is still wanted for scheduled output, but MCP clients cannot receive pushes, and the user chose the simplest option: the client pulls.

**Decision.**
- `POST /telegram`, `src/telegram.ts` and `TELEGRAM_WEBHOOK_SECRET` are removed. `/remember` becomes the `remember` door tool; `/reset` is `DELETE /agent`.
- Scheduled playbook output and the daily digest are **briefs** (ADR-0031), read through `get_briefs` and acknowledged through `ack_briefs`. The door's instructions ask clients to pull briefs on session start.
- The notifier and outbox (ADR-0010, ADR-0025) are kept for what they are good at: operational alerts (sync failures, budget exhausted) and the existing triage pings. They no longer carry conversational content. Telegram remains available there as one channel among three.

**Consequences.**
- A T-7 reminder is seen when the user next opens their agent; for a student that is daily and was judged acceptable.
- One brain, one door, no second loop to keep in sync with it.
- SETUP and README drop the Telegram bot setup for conversation and keep it under notifications.

---

## ADR-0033 — Remote MCP servers as ingest sources; Gmail through Google's official MCP

**Status:** Accepted

**Context.** The user's paradigm is "plug an MCP in". ADR-0029 rejected doing that at query time; doing it at ingest time fits ADR-0017's Tier-1 model exactly: a manifest names a remote MCP server, one tool, fixed arguments, and a field mapping, and the hourly cycle calls it like any other declarative source. Gmail is the first target: Google ships a remote Gmail MCP at `https://gmailmcp.googleapis.com/mcp/v1` with `search_threads` / `get_thread`, authenticated by OAuth against the user's own Google Cloud OAuth client (no dynamic client registration). Monash student mail is Google Workspace, so Gmail is the campus email source, and a self-deploy (ADR-0001) means each user's own OAuth client in testing mode needs no Google verification.

**Decision.**
- The declarative manifest gains a transport: `{ "transport": { "type": "mcp", "url", "tool", "arguments", "auth" } }`, where `auth` is either the existing `PLUGIN_SECRET_*` bearer binding or `{ "type": "oauth", "provider": "google" }`. The plugin is a Streamable HTTP MCP **client**; it calls the one tool, takes `structuredContent` (or parses the first text content as JSON), and applies the existing `itemsPath` + mapping language. Everything else in the manifest is unchanged, so `install_plugin` on the admin MCP accepts it.
- **OAuth** is a one-time browser dance from `/settings`: `GET /settings/oauth/<pluginId>/start` redirects to the provider, `GET /settings/oauth/callback` exchanges the code and stores the refresh token in D1 (`oauth_tokens(plugin_id, provider, refresh_token, access_token, expires_at, scope, updated_at)`). Client id and secret live in Worker Secrets (`PLUGIN_SECRET_GOOGLE_CLIENT_ID`, `PLUGIN_SECRET_GOOGLE_CLIENT_SECRET`); ADR-0022 holds because the Worker never mutates its own secrets — the refresh token is application state in the user's own D1, like the Moodle session would be if it were not a secret. Access tokens are refreshed on demand.
- A **Gmail preset manifest** ships in-repo (`src/plugins/presets/gmail.json`) and is installable in one click from `/settings`: `search_threads` with `query: "newer_than:14d"` and `pageSize: 50`, kind `email`, facets `author` (from sender) and `course-mention` (`codes`: unit codes matched by `/\b[A-Z]{3}\d{4}\b/` over subject and snippet, with a `relation` capability named `mentions-course`). The kernel provides the extractor so any source (RSS, other mailboxes) can declare the same facet.
- `get_course_overview` and `search_items` (ADR-0031) join emails to courses through `course-mention.codes` ↔ `course-identity.code`.

**Consequences.**
- Adding a source is a JSON manifest, again; existing edstem/moodle/ontrack MCP servers can be mounted the same way if their tools return JSON.
- Gmail cannot be exercised end-to-end in CI; the plugin is tested against a fake MCP server, the OAuth flow against a fake token endpoint, and the preset is validated against the manifest schema. First real-account verification is a deploy-time smoke step recorded in SETUP.
- Migration: `0011_oauth_tokens.sql`.

---

## ADR-0034 — Brain removed: unicorn is the memory layer; reasoning runs in the user's harness

**Status:** Accepted (2026-09-21; supersedes ADR-0029 and ADR-0028; retires the LLM layer of ADR-0004/0007/0008, the notifier of ADR-0010/0032, and the judgment-notes half of ADR-0024; amends ADR-0031)

**Context.** ADR-0029 put a Pi loop inside the Worker because, at the time, no client could act while the user was away. Two facts changed within a week of shipping it:

1. Harnesses now run strong models on a schedule and reach remote MCP servers from there — Claude Code routines and Cowork scheduled tasks through claude.ai connectors. "Nobody is asking" no longer requires a model in the Worker.
2. The sibling CLIs (Ed, Moodle, OnTrack) became remote MCP servers. The client can query live sources from any device, so unicorn is no longer needed for reach.

Meanwhile the in-Worker model layer was the least reliable component: the free Workers AI model leaked tool-call markup and skipped `save_plan`; BYOK meant paying twice for a model the user already pays for in the client; every brief row in production was model-produced, so the whole proactive story rested on the weakest part. The layer plus its outbox and notifier is about 4,800 lines including tests.

The question that survives is: **with every source mounted directly in the client, what can it still not do?** Exactly four things — remember (a baseline, so mutations are visible), join (one course across three systems), keep shared state (plans, briefs, labels reachable from any client and any routine), and render (a widget instead of prose). None needs a model in the Worker.

**Decision.** unicorn is the **memory layer** of the user's campus agent. Reasoning runs in the harness.

- **Delete** `src/agent/*` except the playbook markdown, the `ask` tool and `POST /agent`, the Workers AI / BYOK runtime, the model jobs (`daily-digest`, `triage`, `memory-consolidation`), the token ledger and caps, `src/notifier.ts` and `src/outbox.ts`. No degradation path is kept; a branch nobody tests is a liability.
- **Keep** the body unchanged: hourly ingestion, Items and facets, change detection, retention, the scheduler, the corrections memory behind `remember`. The judgment-notes memory domain (ADR-0024) is retired; buckets and labels (ADR-0036) replace it.
- **Replace** model-written briefs with a zero-LLM daily digest (changes since the last digest, deadlines in the next 7 days, staff posts) written once a day at 07:00 in the user's timezone and skipped when empty, and with `write_brief` for routines (ADR-0035).
- **Move** playbooks out of the Worker's prompt and into the client: they are served as MCP prompts and through `run_playbook` (ADR-0035) and executed by whichever model the user already runs.

The rule that settles every future "why not just mount it in Claude" question: **a source mounted in the client is live; the same source ingested by unicorn is memory. Both at once is the design, not a conflict.**

**Consequences.**
- About 4,800 lines removed; `src/runtime/cycle.ts` shrinks to ingest, diff, digest and retention. Tables from migrations 0005–0008 are dropped in a new migration; `plans` and `briefs` stay.
- ADR-0023's weekend test applies to the whole Worker again; there is no exempt brain.
- README and SETUP lose model configuration entirely; the first-run path has no AI credential of any kind.
- The ADR trail is the story: the loop was built, measured against harness-side scheduling, and removed. Knowing what to delete is the engineering claim.

---

## ADR-0035 — Door v2: state tools, MCP prompts, OAuth for connectors, user-defined SQL tools

**Status:** Accepted (2026-09-21; supersedes ADR-0030)

**Context.** The door exposes `ask`, `get_briefs`, `ack_briefs`, `remember`; the one capability nobody else has, "what changed", is reachable only by paying for an `ask` turn. Connectors on claude.ai and ChatGPT need OAuth: ChatGPT accepts OAuth or no auth only, and Claude's static-header option is a beta gated on an organisation admin. ChatGPT consumes tools only, no prompts or resources. Users want to shape their own tools without a redeploy and without running code in the Worker.

**Decision.**

**Tools.** The door (`/mcp`) exposes, all read-only on sources:

| tool | returns |
|---|---|
| `get_briefs`, `ack_briefs` | the durable inbox (unchanged) |
| `write_brief({ kind, subject, title, body, idempotencyKey })` | for routines; a repeated key is a no-op |
| `changes_since({ cursor?, limit? })` | `{ events[], nextCursor, counts }` — the lossless feed of ADR-0036; the server holds no client state |
| `course({ code })` | one course across every source, grouped by bucket |
| `life()` | the non-course buckets |
| `search_items({ query, kind?, course?, since? })` | FTS5 over title and body, ranked |
| `get_plan`, `save_plan`, `remember` | unchanged |
| `run_playbook({ name })` | `{ instructions, data }` — the playbook text plus the data it needs, for tool-only clients |
| `label_items([{ source, itemId, bucket, topic? }])` | the triage routine's write path |
| `status()` | last sync and error per source, no secrets |

Plus up to 20 **user-defined tools** (below). Server `instructions` tell the client to pull briefs on session start, to call `changes_since` when asked what is new, and to use `remember` on every correction.

**Prompts.** Each playbook is registered under `prompts/list` with the same markdown `run_playbook` returns. Contract for playbook text: door tools are required; source MCPs (Ed, Moodle, canvas-mcp, Gmail) are optional enrichment, and the procedure must complete without them. Four playbooks: `weekly-plan`, `decompose-assignment`, `forum-brief`, `triage`.

**Auth.** The Worker is an OAuth 2.1 authorization server via `workers-oauth-provider` with dynamic client registration on, since both Claude and ChatGPT register themselves. The consent page sits behind the existing `/settings` Basic auth; for a single-user deployment, logging in is entering `ADMIN_TOKEN`. The `MCP_TOKEN` bearer path stays for local Claude Code and development. Both credentials map to the door identity. The admin surface stays bearer-only.

**User-defined tools.** A tool is data, not code: `{ name, description, inputSchema, sql }`. Admin tools `define_tool`, `list_tools`, `delete_tool`, `describe_schema`; the door lists defined tools dynamically and emits `tools/list_changed`. Guards are mechanical: `SELECT` or `WITH` only, one statement, bound parameters, access limited to the views `v_items`, `v_upcoming`, `v_changes`, `v_courses`, `v_buckets`, an enforced `LIMIT 200`, an `EXPLAIN` at definition time, a cap of 20. Sharing is a GitHub repository (`unicorn-tools`) with an `index.json`: admin `browse_tools`, `install_tool`, and `publish_tool`, which returns a PR-ready payload for the user's agent to open with `gh`. No hosted registry.

**Client packaging.** A Claude Code plugin bundles the door's MCP config (token via `${CLAUDE_PLUGIN_OPTION_…}`), the playbooks as skills, a SessionStart hook that pulls briefs, and a `setup-routines` skill that creates the four routines through the harness's scheduler. ChatGPT is a tier-0 client: OAuth connector, `run_playbook`, widgets (ADR-0037); ChatGPT Tasks calling connectors is undocumented and offered as best effort. Cowork uses the connector plus its scheduled tasks.

**Consequences.**
- The door has about twelve fixed tools plus the user's own; `ask` and `POST /agent` are gone (ADR-0034).
- `mcp-door.test.ts` proves each tool, the prompts list, the OAuth metadata endpoints, and every SQL guard.
- ChatGPT Free cannot add connectors; Claude Free can. Onboarding docs say so.

---

## ADR-0036 — Change model and buckets: lossless events, five buckets, harness-side triage, term-aware course linking

**Status:** Accepted (2026-09-21; supersedes ADR-0005's agent-proposed matching; extends ADR-0016, ADR-0020, ADR-0033)

**Context.** Events today are `item.created`, `item.updated`, `capability.changed`. Archiving emits nothing; a moved deadline is buried in a `capability.changed` row the reader has to decode. The `relations` table exists but no read path consults it; courses are joined at query time by a code-prefix `LIKE`. Ed threads carry a category that students use as the unit of conversation ("Assignment 2"), and most of what students care about is posted by staff. Gmail ingests the whole inbox for 14 days. Regex classification of posts was rejected: it misses.

**Decision.**

**Events.** Typed by what a student would ask about, not by which column changed: `item.added`, `item.archived`, `item.restored`, `deadline.changed` (before, after), `state.changed`, `grade.changed`, `content.changed` (full before and after, never clipped), `notice.posted` (a staff post, with an optional `topic`). Every row carries a monotonic id (the cursor), `course`, `bucket`, `source`, `kind`, `url`. Events are never pruned; retention archives Items and emits `item.archived`. (Amended 2026-09-29: migration `0016` removed the v1 counter noise `0012` had copied in — `item.updated` and scalar/actor `capability.changed` rows, which this ADR already says are not news. Nothing from the v2 vocabulary is ever pruned.)

**Buckets.** A two-level path stored on the Item: `course/<code>/<assignment>`, `course/<code>/general`, `life/events`, `life/admin`, `life/other`. Structured sources are labelled deterministically at ingest: assessments own their bucket; Ed threads land in the assignment bucket whose title matches their category, otherwise `general`. Free text (email, general forum posts) is labelled by the `triage` playbook running as a routine, through `label_items`, with `labeled_by` recording `structure`, `triage` or `client`. Unlabelled Items are still returned, flagged `unlabeled`, and the client model decides on the spot. No regex.

**Course linking.** A resolver, first hit wins: (1) a confirmed relation from `link_items`; (2) exact match on normalised code (uppercase, whitespace and `_S2_2026`-style suffixes stripped) with `term` when both sides carry one, falling back to the current active offering when one does not; (3) nothing automatic beyond that — `suggest_links` lists fuzzy title candidates for the user's agent to confirm. `course-identity` gains `term`. Assessment ↔ Ed category uses the same ladder on normalised titles. Ambiguity returns every match with `ambiguous: true`; the server never guesses.

**Gmail scope.** University domains, mail mentioning a course code, and a sender allowlist edited in `/settings`. Not the whole inbox.

**Consequences.**
- Migration `0012`: events v2, `bucket` / `topic` / `labeled_by` on Items, `term` on `course-identity`, an FTS5 table over title and body. Existing event rows are kept under their old types; the cursor starts at the current max id.
- The Ed plugin emits the thread category; the Canvas plugin (ADR-0038) emits `course_code` and term.
- `course()` and `life()` are views over buckets; `changes_since` is flat and lets widgets group.

---

## ADR-0037 — Widgets: MCP Apps resources, six widgets, text fallback, unicorn-state-only actions

**Status:** Accepted (2026-09-21)

**Context.** Both ChatGPT and Claude (web, desktop, mobile, on individual plans) render the MCP Apps extension: a tool result points at a `ui://` resource served as `text/html;profile=mcp-app`. Rendering has open reliability bugs on some desktop and Claude Code paths. The user's judgment: for a question a student asks every day, a good widget is more reliable than a page of prose.

**Decision.** Six widgets, one implementation for both clients, each a static HTML file bundled at build and served as a `ui://unicorn/<name>` resource:

| widget | tool | actions |
|---|---|---|
| brief card | `get_briefs` | `ack_briefs` |
| course view (buckets, expandable threads) | `course` | none |
| changes feed (grouped course → bucket) | `changes_since` | none |
| plan checklist | `get_plan` | `save_plan` |
| deadline timeline | `search_items` / upcoming | none |
| connection status | `status` | none |

Every tool result also carries its full text content; the widget is additive and the text is the fallback. Widget actions call door tools only and mutate unicorn state only: `ack_briefs`, `save_plan`, `remember`, `label_items`. A widget never writes to a source; posting to Ed or submitting to Canvas is the user's agent calling the source's own MCP.

**Consequences.**
- Build order: brief card, course view, changes feed; the rest after Canvas.
- Tests snapshot each widget's HTML and assert the text content is complete without it.
- Writing to sources from a widget would need its own security model and is out of scope by decision, not by omission.

---

## ADR-0038 — Canvas: Tier-2 ingest plugin; canvas-mcp is the live toolbelt; onboarding by source

**Status:** Accepted (2026-09-21; extends ADR-0017, ADR-0033)

**Context.** Canvas is the LMS most universities outside Monash run, students can mint their own personal access tokens, and Ed + Canvas is a common pairing (USyd, UNSW, Stanford, Berkeley). `vishalsachdev/canvas-mcp` is an active MIT FastMCP server with 102 tools, a `--role student` profile, a stateless HTTP mode that takes the caller's token per request, and no term or planner output. The Tier-1 manifest does one fetch with no pagination or fan-out, which Canvas needs. Blackboard has no personal-token path and is out.

**Decision.**
- **Ingest** is a Tier-2 plugin, `src/plugins/campus/canvas-plugin.ts`: courses (with `include[]=term`), assignments, the user's own submissions, announcements and discussion topics, Link-header pagination, configured by `CANVAS_BASE_URL` and `PLUGIN_SECRET_CANVAS_TOKEN`. It emits `course-identity` (code, term), assessments (temporal + state), staff posts (actor) and threads. Pagination and the course-code cache follow canvas-mcp's implementation.
- **Live** access is canvas-mcp's student profile, recommended in docs and named in playbooks as the optional enrichment source for Canvas users. unicorn does not call it for ingest: a cron that needs four GETs should not depend on a Python service the user has to keep alive.
- **Upstream**: a PR to canvas-mcp surfacing the term it already fetches.
- **Onboarding by source**: `/settings` gains a source form — pick a preset (Ed, Moodle, Canvas, Gmail), enter the base URL, paste the token (stored as a `PLUGIN_SECRET_*`, never through a model), capture the browser timezone, show last sync and errors. `npm run setup` asks which sources the user has and configures only those. The Canvas test bed is a Free-for-Teacher account. Piazza is the next candidate source.

**Consequences.**
- The campus plugin is Ed + Moodle + Canvas; Moodle stays the hard one (Okta), so a Canvas + Ed student onboards with two tokens and no browser session push.
- Canvas is marketed only after one real Canvas + Ed student has installed it.
- First external users are named friends, not a post; the post comes after three successful installs.

---

# Amendments — 2026-09-27

Six deviations and additions made while building ADR-0034–0038, recorded as their own ADRs rather than silently edited into the originals — the trail is the story (ADR-0034's closing line). Each below either extends its parent ADR's decision or documents where the shipped code took a different path, with the exact behaviour verified against source.

## ADR-0039 — Source credentials: AES-GCM in D1, keyed by ADMIN_TOKEN, env secrets take precedence

**Status:** Accepted (2026-09-27; amends ADR-0038's onboarding-by-source and ADR-0013/ADR-0022's secrets model)

**Context.** ADR-0038 says a pasted `/settings` token is "stored as a `PLUGIN_SECRET_*`, never through a model" — but ADR-0022 already established that the Worker cannot mutate its own Cloudflare Secrets. A token pasted into a browser form has nowhere in Secrets to land. The wave2/sources branch (`src/sources.ts`, `migrations/0014_source_credentials.sql`) resolves this the only way available: application state in the Worker's own D1.

**Decision.** A pasted credential is AES-256-GCM encrypted and stored in a new `source_credentials` table (`source_id`, `ciphertext`, `iv`, `updated_at`), never plaintext, never rendered back. The encryption key is never itself stored: it is derived on every use via HKDF-SHA256 (WebCrypto) from `ADMIN_TOKEN`, with a fixed, documented salt and info string (`unicorn/source-credentials/v1/salt` / `.../aes-256-gcm` — these don't need to be secret, only stable, so re-derivation always yields the same key bytes). A fresh random 12-byte IV is drawn per encryption and stored alongside the ciphertext.

Precedence is env-first: `resolveEdCredentials` / `resolveMoodleCredentials` / `resolveCanvasCredentials` (`src/sources.ts`) each call a `secretWins(envValue, stored)` helper that returns the env value whenever it's non-empty, falling through to the decrypted D1 value only when no Worker Secret is set. An existing production deploy with `ED_API_TOKEN` / `MOODLE_SESSION` / `PLUGIN_SECRET_CANVAS_TOKEN` already set is untouched by this feature — nothing pasted into `/settings` can override an operator-set secret.

**Consequence, verified in code.** `decryptFields` never throws; on any failure — including a wrong key after `ADMIN_TOKEN` rotation — it returns `null`, and `D1SourceCredentialStore.get` turns that into `{ status: "invalid" }` rather than `{ status: "ok" }` or a crash. `buildSourceStatuses` surfaces this as `needsReentry: true` on the source's `/settings` card. So: **rotating `ADMIN_TOKEN` makes every stored source credential permanently undecryptable** — not corrupted, not recoverable, genuinely a different key — and the student must re-paste each one. This is a real operational cost of rotating the admin password that ADR-0038 does not mention; document it wherever `ADMIN_TOKEN` rotation is discussed (see docs/UPGRADING.md).

**Consequences.**
- ADR-0038's "stored as a `PLUGIN_SECRET_*`" line is superseded by this ADR for anything entered through `/settings`; a `PLUGIN_SECRET_*` set via `wrangler secret put` still works exactly as ADR-0033 describes and always wins.
- Migration `0014_source_credentials.sql` is additive (one new table); no existing data is touched.
- `ADMIN_TOKEN` now has a second responsibility beyond authentication: it is key material. A password manager or secret rotation policy that rotates it on a timer must budget for re-entering every source credential afterward.

---

## ADR-0040 — Door: `upcoming` added past ADR-0035's tool list

**Status:** Accepted (2026-09-27; extends ADR-0035)

**Context.** ADR-0035's door table has no dedicated "what's due" tool — `search_items` and `changes_since` cover search and the change feed, but "what's due in the next two weeks across every course" needs either a `course()` call per course or a scan. Every playbook that plans time (`weekly-plan`, `decompose-assignment`) needs exactly this query, more than once, before any planning logic runs.

**Decision.** The door gained a fourteenth tool, `upcoming({ days = 14, course?, includeOverdue = false })` → items with a deadline in the window, ordered by due date, with an `includeOverdue` flag reaching back 90 days for missed deadlines. It renders through the same `deadlineTimeline` widget as `search_items` (shared `ItemList` shape) and shares its `Next:` suggestions with the playbook data-fetchers in `door.ts` (`weekly-plan` and `decompose-assignment` both call `repo.upcoming` directly rather than re-deriving the window from `search_items`).

**Consequences.**
- The door is 14 fixed tools, not ADR-0035's twelve-ish count (`get_briefs`, `ack_briefs`, `write_brief`, `changes_since`, `course`, `life`, `search_items`, `upcoming`, `get_plan`, `save_plan`, `remember`, `label_items`, `status`, `run_playbook`).
- Every doc that enumerates door tools (README, ARCHITECTURE §7, `docs/CONNECTORS.md` where relevant) must list `upcoming` or it silently undercounts.

---

## ADR-0041 — Widgets: a model-collaboration loop, not a dead end

**Status:** Accepted (2026-09-27; extends ADR-0037)

**Context.** ADR-0037 specified six static widgets with an action model limited to calling a door tool. Verified against the MCP Apps extension spec (SEP-1865, `specification/2026-01-26/apps.mdx`, read 2026-09-26) and ChatGPT's older, non-MCP-Apps host, a widget can do two more things that make it worth more than a card: hand the model a message, and tell the model what a completed action changed — without waiting for the user to type anything.

**Decision.** `src/widgets/bridge.js` implements both, gated by declared host capability rather than by guessing which host is running:

- **`ui/message` / `sendFollowUpMessage` handoff.** A widget button ("Discuss this", "Break this down") calls `ui/message` with a user-role text message, so the host relays it to the model exactly as if the user had typed it. ChatGPT's pre-extension Apps SDK never speaks this postMessage protocol at all — it injects `window.openai.sendFollowUpMessage` as a global instead — so `sendMessage()` checks for that function first and falls back to `ui/message` only when it's absent.
- **`ui/update-model-context` advisory updates.** After a widget action succeeds against unicorn's own state (e.g. checking off a plan item calls `save_plan`), the widget calls `ui/update-model-context` with a one-line factual summary. This is advisory only: it never expects or waits for a reply, and a host that rejects or doesn't support the call has the failure swallowed — the widget's own action already succeeded, so a failed advisory update must never present as an error.
- **Capability discovery, not brand detection.** Both calls are gated behind `hostCapabilities.message` / `hostCapabilities.updateModelContext` from the `ui/initialize` handshake result (`detectCapabilities()` in `bridge.js`); `window.openai.sendFollowUpMessage`'s mere presence also counts as message support. A host that declares neither capability gets the corresponding button hidden entirely — never rendered and disabled, never a click that silently does nothing.
- **A consistent tool contract underlies this**: every door tool's text output ends with a deterministic `Next:` line (`nextLine()` in `door.ts`) naming concrete follow-up calls, and every tool error returns both a text block (`Error (code): message\nNext: hint`) and `structuredContent: { error: { code, message, hint } }` (`errorResult()` in `door.ts`; the same `{code, message, hint}` shape is used by the user-tool guard's `ToolError`). A widget's `callTool()` wrapper and a client model parsing raw tool output both read the same shape.

**Consequences.**
- A widget is not required to degrade to "read-only card" on a capable host — it can genuinely continue the conversation.
- Capability gating means the same widget HTML ships to every host; there is no per-host build.
- The `Next:`/error-shape contract is now load-bearing for widgets as well as for text-only clients — changing it is a breaking change on two fronts, not one, exactly as door-contracts.ts's header comment already warns for `structuredContent`.

---

## ADR-0042 — User-tool SQL guard: hardened against comma-joins, wrap-escaping, and unbounded joins

**Status:** Accepted (2026-09-27; amends ADR-0035's user-defined tools)

**Context.** ADR-0035's guard description ("`SELECT`/`WITH` only, one statement, bound parameters, view-only access, forced `LIMIT 200`") describes the policy, not the implementation's adversarial coverage. Building it against actual adversarial SQL (not just well-formed mistakes) surfaced three gaps a naive token-after-keyword guard leaves open.

**Decision.** `src/tools/user-tools.ts`'s `validateSql` is a hand-rolled tokenizer (comments and string/quoted-identifier literals are stripped and recognized before any keyword check runs — the exact place naive regex guards get smuggled past) with four hardening passes past the original policy:

1. **Comma-joins are walked in full.** `FROM v_items, oauth_tokens` names a second table with no `FROM`/`JOIN` keyword in front of it. `validateFromList`'s loop walks the *entire* comma-separated reference list every `FROM`/`JOIN` introduces (`target [[AS] alias] (, target [[AS] alias])*`), so every named table gets the same allowed-view/CTE check, not just the first one.
2. **A view-reference cap** (`MAX_VIEW_REFERENCES = 6`) bounds how many times one statement may reference a view or CTE. `v_items` computes two correlated subqueries per row (`due_at`, `state`); an unbounded comma/cross join multiplies that cost combinatorially as a cartesian product *before* the outer `LIMIT 200` ever trims the output, so the cap exists independently of the row limit.
3. **The `LIMIT 200` wrap can't be escaped by parens or comments.** `wrapSql` splices the tool's SQL into `SELECT * FROM (<sql>) LIMIT 200`. A stray unmatched `)` closes that wrapper's own `(` early, which can turn the rest of `<sql>` — typically ending in a `--` line comment with no trailing newline — into text that swallows the wrapper's real `) LIMIT 200`, executing with whatever limit (or none) the attacker wrote. A paren-depth counter that must never go negative and must end at exactly zero closes this off structurally, independent of which token would otherwise carry the escape.
4. **`EXPLAIN` runs against the wrapped SQL at definition time**, with dummy bind values typed from the declared `inputSchema` (never executed against real data). A tool whose SQL is well-formed by the tokenizer but references a non-existent column, or is otherwise invalid, fails at `define_tool` time with SQLite's own error message quoted back — not at first call time.

Unchanged from the original policy and still enforced: `SELECT`/`WITH` only as the first token; no anonymous `?` parameters (named `:param` only, and every one must be declared in `inputSchema`); a forbidden-keyword list (`insert`, `update`, `delete`, `drop`, `pragma`, …) checked as bare tokens outside string literals; `sqlite_*` identifiers forbidden whether quoted or not; `load_extension(...)` and `pragma_*(...)` table-valued function calls forbidden; schema-qualified (`schema.table`) and table-valued-function FROM/JOIN targets forbidden.

**Consequences.**
- The guard's adversarial coverage is now proportionate to what it protects: a single-user D1 database reachable by any door client, including a stolen OAuth token scoped to `memory`.
- `MAX_VIEW_REFERENCES` is a genuine usability limit, not just a security one — a tool needing more than six view/CTE references is asked to narrow itself, per the guard's own error hint.
- Every guard rejection quotes the offending SQL fragment and states the fix, so a client model can repair its own SQL in one retry without a human in the loop.

---

## ADR-0043 — OAuth: Client ID Metadata Documents via global_fetch_strictly_public

**Status:** Accepted (2026-09-27; extends ADR-0035's OAuth authorization server)

**Context.** ADR-0035 specified dynamic client registration (DCR) as the way Claude and ChatGPT add unicorn as a connector. MCP's 2025-11-25 authorization update also supports Client ID Metadata Documents (CIMD): a client can use an `https://` URL as its own `client_id`, and the authorization server fetches that URL for the client's metadata instead of requiring a `/register` round trip. `@cloudflare/workers-oauth-provider` supports this behind an opt-in flag, but fetching an attacker- or client-supplied URL from inside the Worker is exactly the shape of a server-side-request-forgery risk (a `client_id` pointed at `http://169.254.169.254/...` or a private RFC 1918 address).

**Decision.** CIMD is enabled (`clientIdMetadataDocumentEnabled: true` in `createOAuthProvider`, `src/oauth-server.ts`), gated on the Worker-level `global_fetch_strictly_public` compatibility flag (`wrangler.jsonc`), which Cloudflare enforces at the fetch layer: every outbound `fetch()` from this Worker must resolve to a public address, never a private or loopback one, for any request the Worker makes — not just the CIMD metadata fetch. That makes it double as a baseline SSRF guard for every Tier-1 declarative manifest plugin's fetch (ADR-0017), which was otherwise one attacker-authored manifest URL away from probing internal addresses from Cloudflare's network.

**Consequences.**
- A client can add unicorn with an `https://` `client_id` and no registration step, alongside DCR (still on, capped at `MAX_REGISTERED_CLIENTS = 20`) and the static `MCP_TOKEN` bearer.
- The SSRF guard is Worker-wide and unconditional, not opt-in per plugin — a future manifest author gets it for free and cannot turn it off from a manifest.
- `compatibility_date` and this flag together are now load-bearing for both OAuth and plugin security; bumping the compatibility date in a future upgrade must not silently drop `global_fetch_strictly_public` from `compatibility_flags`.

---

## ADR-0044 — Injected clock: digest and upcoming bind `now`, never `julianday('now')`

**Status:** Accepted (2026-09-27; a testing/determinism convention, not a product decision)

**Context.** SQLite's `julianday('now')` reads the real wall clock inside the query itself, which makes any query using it untestable with a fixed date and non-reproducible across retries within the same logical cycle (two calls a millisecond apart can disagree on "now").

**Decision.** Every query that needs "now" — the daily digest's 7-day due-soon window (`src/digest.ts`'s `loadDigestSections`) and the door's `upcoming` tool (`src/mcp/door-repository.ts`) — takes `now: Date` as an explicit parameter from the caller (`deps.now ? deps.now() : new Date()` in `door.ts`; `runDailyDigest`'s caller in `runtime/cycle.ts`) and binds it into the SQL (`julianday(?)` against the bound ISO string), never calling SQLite's own `julianday('now')`.

**Consequences.**
- Every clock-dependent query is deterministic and unit-testable with a fixed `now`, and every call within one cycle agrees on what "now" means.
- `DoorDeps.now` and the digest's `now` parameter are the one seam to fake in a test; there is no second, hidden clock inside the SQL to also account for.
- Production behaviour is unchanged — `deps.now ?? (() => new Date())` still reads the real clock when no override is supplied.

## ADR-0045 — `add_source` and `suggest_links` dropped; the user's local date is the unit of time

**Status:** Accepted (2026-09-27; supersedes the `add_source` clause of ADR-0035 and the `suggest_links` clause of ADR-0036)

**Context.** ADR-0035 listed an `add_source` admin tool and ADR-0036 a `suggest_links` tool for fuzzy course-link candidates. Neither was built. Two other mechanisms shipped that already cover them: the `/settings` source form (ADR-0038, ADR-0039), and harness-side triage through `label_items` (ADR-0036). Separately, the end-to-end check found two places that used the UTC date where the user means their local one.

**Decision.**
- Drop `add_source`. Sources are onboarded in `/settings` or with `npm run setup`. A tool that accepts credentials over MCP would widen the surface for no gain.
- Drop `suggest_links`. When the resolver can't place an item, it comes back `unlabeled`, and the `triage` playbook has the user's model file it with `label_items` (`labeled_by = client`). That model already sees titles and bodies, so a server-side fuzzy candidate list would only re-derive what it knows. `link_items` stays on `/mcp/admin` for confirmed cross-source course relations.
- Any user-facing day or week is computed in `settings.timezone`, never taken from the UTC date. This covers the digest's due times (`formatDue` in `src/digest.ts`) and the `weekly-plan` ISO week (`isoWeekOf` in `src/mcp/door.ts`). A Melbourne-midnight deadline is 13:00Z the previous day, and a Monday-morning run is still Sunday in UTC.

**Consequences.**
- The admin surface stays small, and the course resolver never guesses. Where a fuzzy match might have helped, the item is left unlabelled, and triage makes it visible.
- A new clock-dependent feature must take both `now` (ADR-0044) and the timezone.

---

## ADR-0046 — A hosted, multi-tenant unicorn alongside self-deploy

**Status:** Accepted (2026-11-06; amends ADR-0001, which stays the default for anyone who wants it), then **amended by ADR-0056**: PostgreSQL with row-level security replaces the SQLite file per tenant, envelope encryption replaces keys derived from `UNICORN_SECRET`, and a job queue replaces the in-process scheduler.

**Context.** ADR-0001 chose a single-user self-deploy template so that no one but the student ever holds their tokens. The cost has shown up where it matters most: setup. A student has to clone the repository, run `npm run setup`, own a Cloudflare account and paste secrets through wrangler before they can see what unicorn does at all. Deployment friction is the first thing that stops people, and there is no way to try it. Meanwhile everything a hosted instance needs already exists in the code: the Worker's handlers are plain `fetch(request, env, ctx)` functions, every store sits behind a D1 interface, the test suite already runs that interface on `node:sqlite`, and the OAuth provider runs under Node.

**Decision.** Ship a second deployment mode: a Node server (`server/`, bundled to `dist/server.mjs`, Docker image) that an operator runs on their own machine and that serves many students.

- **Same code, different shell.** The server does not fork the Worker. It builds a per-tenant `Env` and calls the Worker's own `handleDoor` and `defaultFetch` (`src/index.ts`) and `runCycle` (`src/runtime/cycle.ts`). Every feature lands in both modes at once.
- **One SQLite file per tenant**, migrated from the same `migrations/`. Isolation is structural rather than a `tenant_id` column, because ADR-0035's user-defined SQL tools run arbitrary SELECTs over the `v_*` views. A row filter that one query forgets would leak another student's data; a separate file cannot.
- **Accounts are email and password** (scrypt), with sessions in a control database (`control.sqlite`). Sign-up is `open`, `invite` (code) or `closed`. The tenant id is also the OAuth grant user id.
- **One OAuth authorization server for the instance.** A connector's pop-up lands on `/authorize`; the user signs in there, approves, and the grant is issued to their tenant. That is the whole connect flow: paste the URL in Claude, sign in once. A personal access token (`uni_<tenant>_<mac>`, derived from `UNICORN_SECRET`, rotatable) covers clients without OAuth. CIMD is off, because Node has no `global_fetch_strictly_public` (ADR-0043), so clients use DCR.
- **Per-tenant secrets are derived, never stored.** Each tenant's "admin token" is `HMAC(UNICORN_SECRET, tenant)`, so ADR-0039's encrypted source credentials work unchanged, with a key unique to each student.
- **Scheduler**: one in-process loop runs each tenant's cycle hourly, a few at a time.
- **Moodle**: `npm run moodle:push -- --hosted <url> --token <pat>` posts a fresh session after a local Okta login. Pasting the cookie also works.
- **Honesty over legalese.** The landing page states plainly who runs the instance, that it comes as is, that unicorn is read-only on sources, and that self-hosting is the alternative. Students who don't want a third party to hold their tokens self-deploy; that path is unchanged.

**Consequences.**
- The admin MCP (`/mcp/admin`) is not offered on the hosted server: it has no per-tenant bearer yet and is an operator surface.
- The operator holds encrypted credentials for many students. Rotating `UNICORN_SECRET` makes every stored source credential undecryptable (ADR-0039) and changes every personal access token. `docs/HOSTED.md` says so.
- `docs/ARCHITECTURE.md` §12's "no hosted multi-tenant service" now reads as "not the only mode".

---

## ADR-0047 — Memory v2: a Hermes-style bounded memory and a written soul

**Status:** Accepted (2026-11-06; extends ADR-0024 and ADR-0034's corrections-only memory)

**Context.** The door had one memory tool, `remember`, which appended verbatim corrections that only `run_playbook` ever read back. The agent could not see what it had saved, could not keep a profile of the student, and started each session as a stranger. The server `instructions` were five lines. Hermes Agent shows the shape that works for a client-side agent: a few small, bounded stores (`MEMORY.md`, `USER.md`) frozen into the system prompt at session start, edited through one tool by substring (`add` / `patch` / `remove`), with a persona file (`SOUL.md`) that says how to behave.

**Decision.**
- **Four stores** on the existing `agent_notes` table (`src/agent-memory.ts`): `user` (who the student is; 1,400 chars), `notes` (the agent's working notes and follow-ups; 2,200), `term` (this term's units; 1,000; written only by unicorn) and `corrections` (verbatim rules from `remember`; 1,400). The limits add up to ADR-0024's 4k-token cap even for CJK text, so a full read always fits.
- **Door tools**: `get_memory` (live view with usage) and `memory({target, operations[]})`. Operations apply atomically in order and retry on the store's optimistic-concurrency check. An over-limit batch is rejected with consolidation guidance, never silently trimmed. Entries that read like instructions, or that carry invisible or bidi Unicode, are refused, because memory goes back into the prompt and forum posts are untrusted.
- **Instructions = `prompts/SOUL.md` + a frozen memory snapshot.** SOUL.md, compiled to `src/soul.generated.ts` by `npm run playbooks:build`, is the system prompt. Its structure follows Claude Code's: identity and tone, a session-start protocol, a memory protocol (when to save, what never to save), a tool-selection table, live sources vs memory, and hard rules (read-only, untrusted item bodies, academic integrity). The door is built per request, so the snapshot is current whenever a client initializes.
- **Nudges, not nagging.** Every successful door result carries one `Memory:` line just above its `Next:` line. It asks for onboarding when the profile is empty, consolidation above 80%, and otherwise a save if the turn taught something durable.
- **The kernel writes TERM.** Each cycle derives the current units from course-identity facets (`src/term.ts`). When the set changes, it rewrites TERM and files a `term` brief. The first time is the cold start, and that brief tells the agent to run `onboard`.
- **Playbooks**: `onboard` (cold start: summarise the term, ask at most four questions, save), `catch-up` (after time away) and `exam-prep` (one unit's exam facts and a revision plan), joining the existing four.

**Consequences.** Memory is still fully auditable and editable; the panel's Memory page edits it directly. `remember` is unchanged for existing clients. The door has 16 fixed tools.

---

## ADR-0048 — The panel and a transparent activity log

**Status:** Accepted (2026-11-06; amends ARCHITECTURE §12's "no dashboard")

**Context.** "No dashboard" (ADR-0026) was a rule against rebuilding, in a web page, what the agent reads. It never meant the student should be unable to see what unicorn does. With agents calling unicorn from several apps, and a hosted mode where a third party runs the server, students need to see who asked what, when, and what unicorn fetched in return.

**Decision.**
- **`activity_log`** (migration 0017) stores one row per door tool call: tool, client name from the OAuth grant (or User-Agent), auth path, arguments, result count, duration, and error code. It also stores one row per source sync and memory events such as a newly detected term. Long free text is stored only as its length, credentials never reach the table, and rows are pruned after 30 days. User-defined SQL tools cannot see it. The door records calls by wrapping `registerTool` on the server instance, so no tool, including user-defined ones, can skip it.
- **The panel** (`src/panel.ts`), next to `/settings`, has four pages:
  - **Overview:** a setup checklist, units this term, what is due this week, agent calls, the profile, and recent activity.
  - **Activity:** filterable, paginated, with every argument expandable.
  - **Memory:** edit each store, with conflict detection against agent writes.
  - **Connect:** per-client steps, the token fallback, and revoking connected apps.
  It is server-rendered like `/settings`, behind Basic auth on a Worker and a session when hosted. The Worker's `/` now lands on `/panel`.

**Consequences.** The panel reads data; it does not reason or write to sources. The weekend test still applies: anything that interprets data belongs to the agent.

---

## ADR-0049 — Memory changes are logged, reviewable and undoable

**Status:** Accepted (2026-11-18; amends ADR-0047 and ADR-0048)

**Context.** Agents wrote memory, but nothing showed the student what changed or who changed it. The panel's Memory page was one raw textarea per store, with a character meter that told nobody anything useful. Memory is what makes every session in every app know the student, so a wrong entry is costly and has to be easy to spot and reverse.

**Decision.**
- Every write to `user`, `notes` or `corrections` (the `memory` and `remember` tools, and the panel) logs one `memory` row in `activity_log` with the actor and the entries it added and removed. These two lists are kept whole, not reduced to their length, because the panel replays them.
- The Memory page lists entries one by one. Clicking an entry edits it in place; each store has an add field. A Changes feed beside it shows each logged change as a diff, with Undo. Undoing an edit patches the entry back where it was.
- A NOTES entry that opens with a date over 21 days old is flagged in the session snapshot, in the tool-result nudge and on the page, so stale follow-ups get checked or removed.
- `get_memory` tells the agent to call it at the start of every conversation unless the snapshot is already in its instructions. Some clients drop MCP `instructions`.
- The character meter is gone. The limits still apply and still come back to the agent in tool results.

**Consequences.** Memory text now sits in `activity_log` for up to 30 days. That's the same text the panel already shows, and it's pruned with the rest of the log. Undo is only as good as the log: a change older than 30 days can't be undone from the feed, though its entries can still be edited directly.

---

## ADR-0050 — "Continue with email" through Cloudflare Access, beside the admin token

**Status:** Accepted (2026-11-18)

**Context.** Self-deployers sign in with `ADMIN_TOKEN`, a random string they saw once during setup. Cloudflare Access gives every Cloudflare account email one-time codes for free, but setting it up by hand is a dozen dashboard steps, and putting it on the whole Worker breaks `/mcp` and the OAuth endpoints, which client apps reach without a browser.

**Decision.**
- The sign-in page offers two ways in: "Continue with email" and the admin token. Both end in the same session cookie, so every other page keeps one sign-in check.
- The Access application covers only `/login/access`. A request that arrives there with a valid `Cf-Access-Jwt-Assertion` (RS256 against the team's published keys, matching audience and issuer, not expired) gets the session cookie and goes on to `next`. The header means nothing on any other path.
- Onboarding turns it on: a checklist step links to a card on the Deployment page that takes an email and a Cloudflare API token made from a prefilled link (Access apps and Access account settings, edit; Account Settings, read, so the token can see its account). The Worker uses the token once to find or create the Zero Trust organization, make sure the one-time PIN login exists, and create or update the "unicorn" application with a policy that lets in that one email. The token is not stored.
- The team domain, audience tag and email live in the `settings` table under `access_login`. None of them is a secret.
- Sign out goes through `/cdn-cgi/access/logout` when email sign-in is on, so the next "Continue with email" asks for a code again.

**Consequences.** `ADMIN_TOKEN` stays the fallback and still derives the key that encrypts pasted credentials, so it must not be rotated just because nobody types it any more. Creating a Zero Trust organization through the API is untested on a fresh account; when Cloudflare refuses, the card tells the owner to open the Zero Trust dashboard once and try again.

---

## ADR-0051 — A correction in the panel reaches the agent

**Status:** Accepted (2026-11-20; amends ADR-0049)

**Context.** ADR-0049 made memory changes undoable, but an undo only restored the entries. The next session read the same forum post and wrote the same wrong fact back, so the user undid it again. Briefs and labels had the same gap from the other side: an agent marks a brief read once it has shown it, and the Briefs page never listed read briefs (`list()` defaults to unread only), so a brief the user never saw was gone. A post an agent filed under the wrong assignment stayed there, with no way to move it from the panel.

**Decision.**
- Undoing an agent's memory change logs the undo with `rejected: true`. The session snapshot and `get_memory` list recent rejections ("an agent added X; the user took it out"), and `memory` and `remember` refuse to add an entry the user took out. Undoing the undo withdraws the rejection. Rejections live in `activity_log`, so they last its 30 days.
- After a panel edit, tool results tell the agent for 24 hours to re-read memory if its snapshot predates the edit. The snapshot header carries the time, not just the date, so the agent can compare.
- `memory` takes an optional `reason`, shown beside the change in the panel.
- The Briefs page lists read briefs with when they were read and a Mark unread button. The export includes them too.
- A unit page has a group picker on each item. The move is saved as `labeled_by = 'client'`, which the structure pass and the triage playbook (it only files unlabelled items) both leave alone.

**Consequences.** A user label isn't distinguishable from an agent label; telling them apart would need `'user'` in the `labeled_by` CHECK constraint, which SQLite can only change by rebuilding `items`. An agent that relabels an already-labelled item on its own can still overwrite a user's move. The re-add guard matches whole entries only: an agent that rephrases a rejected entry gets past it, and the rejection text in its instructions is what stops it.

---

# Amendments — 2026-12-02

ADR-0052 and ADR-0053 were drafted on 2026-10-27 and 2026-11-09 as ADR-0046 and ADR-0047, and the Operation-catalog decision as ADR-0029; all three were renumbered after ADR-0046–0051 landed with the hosted, memory and panel work.

## ADR-0052 — Campus credentials: a local broker mints them, the Worker only receives

**Status:** Accepted (2026-10-27; withdraws ADR-0003's opt-in full-auto layer and settles its open push question; amends ADR-0039), then **superseded by ADR-0053** before any seam was built. The Worker signs in itself; the broker, `okta login --stop-at` and `PUT /credentials/:source` are not built. Kept for history: its OnTrack analysis still holds.

**Context.** OnTrack is the source no keep-alive can save. Doubtfire's refresh token is a server-side record with a fixed expiry, one week by upstream default and at Monash. `POST /api/auth/access-token` mints access tokens from it but never rotates or extends it ([doubtfire-api `c91418e`](https://github.com/doubtfire-lms/doubtfire-api/blob/c91418e128e97df1fb61d0f774715475b757d8f4/app/api/authentication_api.rb)). Anything that holds only the access and refresh tokens therefore dies seven days after the sign-in that issued them, however often it uses them, and only a fresh Okta sign-in with MFA issues another. There is nothing to measure here: the refresh cookie's `Expires` is copied from that server record. This is why OnTrack has no unicorn plugin and no hosted MCP; ADR-0034 counts it among the remote MCP servers, but it was deferred on exactly this problem. Moodle is easier because its session is idle-based and the hourly cycle keeps it warm (ADR-0003). Its re-push is still manual, though, and `npm run moodle:push` writes `MOODLE_SESSION` with `wrangler secret put`, which deploys a new Worker version per push and, as an env secret, shadows anything stored later (ADR-0039).

Two ways to remove the weekly human step were weighed.

- **Okta in the cloud**, ADR-0003's opt-in layer: password and TOTP secret as Worker secrets, re-login through Browser Run, whose free plan allows ten minutes a day. Rejected. Both factors in one Cloudflare secret store put the whole Monash identity (mail, Moodle, OnTrack, enrolment) behind one account, which is MFA in name only. `okta-auth` is Python Playwright and would need a TypeScript twin. A fresh datacenter browser on every login is what Okta risk policy flags, and a headless login that breaks when Okta changes its widget fails with nobody watching. moodle-cli's remote sign-in through Browser Run is a different thing: a human types the credentials and nothing is stored.
- **A local broker.** The root credential stays on the laptop, in the keyring where `okta-auth` already keeps it. A scheduled job mints app credentials there and pushes only those: short-lived, scoped to one app, revocable on their own. moodle-cli already ships this shape for its own Worker (`moodle mcp renewal`, `PUT /session` behind a dedicated sync token).

**Decision.** The local broker, behind three seams, each owned by the tool that understands it.

1. **`okta login <url> --stop-at <regex> --json`** (okta-auth). Signs in as today, then aborts the first top-level navigation whose URL matches `<regex>` before the page loads, and prints `{"success": true, "stopped_at": "<url>"}`. Nothing is written to the session store. Exit 3 when a human must act (missing or rejected credentials, no TOTP factor, the URL never matched); exit 1 for anything worth retrying. okta-auth learns no app semantics. OnTrack needs the stop because Doubtfire's SAML callback redirects to `/sign_in?authToken=<one-time>&username=<user>`, and the SPA would spend that token on `POST /api/auth` the moment it loaded, with "Remember me" unticked in a fresh browser, so no refresh cookie.
2. **`<cli> auth login --okta`** and **`<cli> auth export --json`** (ontrack-cli first). `auth login --okta` runs seam 1 with `--stop-at '/sign_in\?authToken='`, sends `POST /api/auth {username, auth_token, remember: true}` itself, and saves the result through the existing cache path, refusing a different account. `auth export` reads the cache, makes no network request, and prints the **credential envelope**:

   ```json
   {
     "source": "ontrack",
     "base_url": "https://ontrack.example.edu",
     "account": "abcd0001",
     "expires_at": "2026-11-03T02:10:00.000Z",
     "fields": { "username": "abcd0001", "refresh_token": "…" }
   }
   ```

   `account` and `expires_at` are `null` when the app does not say (Moodle). The envelope keeps the CLIs' snake_case because it is their output contract. Both commands exit 3 when a human must sign in, which is cli-kit's `auth` code. Export never renews and login never prints a secret, so running the two by hand shows exactly what the broker sees.
3. **`PUT /credentials/:source`** (unicorn). The body is the envelope, verbatim. A new `CREDENTIAL_SYNC_TOKEN` Worker secret authorizes this route and nothing else; `npm run setup` generates it next to `ADMIN_TOKEN` and `MCP_TOKEN`. The broker never holds `ADMIN_TOKEN`, which since ADR-0039 is also key material. The Worker, in order:
   - answers `404 unknown_source` for a source with no plugin, and `422 envelope_mismatch` when `source` differs from the path or `base_url` from the configured one;
   - answers `409 shadowed_by_secret` when an env secret for that source is set, instead of storing a value the resolver would ignore;
   - answers `409 account_changed` when `account` differs from the stored credential's (when both are known); switching accounts goes through `/settings`;
   - tests the credential upstream and stores nothing on `422 credential_rejected` or `502 upstream_unreachable`, so a dead credential never replaces a live one;
   - stores `{ baseUrl: base_url, ...fields }` encrypted as ADR-0039 does, `account` and `expires_at` in new plaintext columns (a new migration), and returns `{"source", "expires_at", "updated_at"}`.

   There are no revision numbers. moodle-cli needs `expectedRevision` because its Worker rewrites the session itself (a keep-alive that rotates the cookie, mobile-token renewal, remote sign-in). unicorn's Worker never writes a source credential, and `/settings` is a manual writer, so the broker is the only automatic one.

The broker itself is `scripts/sync-credentials.mjs`, installed by `npm run credentials:install` as a launchd agent that runs at load and every six hours; launchd folds runs missed during sleep into one on wake. For each configured source it runs export, and when `expires_at` is under 48 hours away or export exits 3, runs `auth login --okta` and exports again, then PUTs the envelope. An exit 3 from `auth login --okta`, or a `409` or `422` from the Worker, posts a macOS notification naming what to do by hand; a `502`, a network error or any other exit is logged and retried on the next run. It reads `CREDENTIAL_SYNC_TOKEN` from the login Keychain. With a seven-day refresh token and a 48-hour threshold, that is one Okta sign-in about every five days, a person's cadence.

The scheduled sources start with OnTrack, together with its ingest plugin. Moodle's `moodle:push` keeps reading `okta cookies`, builds the envelope itself, and switches its transport from `wrangler secret put` to `PUT /credentials/moodle`. Moodle joins the schedule only if pushed sessions are seen dying under the hourly keep-alive, and if Monash's Moodle has the mobile app service on, moodle-cli's mobile-token renewal is the better fix to adopt first.

ADR-0034 removed the notifier, so the remote side of failure is pull-only: `/settings` and the door's `status` / `get_sync_status` show the credential's `expires_at`, and the harness sees "OnTrack credential expires in 20 h" when the user next asks. The broker's local notification covers the case where the laptop is on but a human is needed.

**Consequences.**
- The Okta password and TOTP secret never leave the user's machine. What reaches Cloudflare is at most a seven-day OnTrack refresh token and a Moodle session cookie, each scoped to one app and validated before it is stored.
- The new failure mode is the laptop: closed for more than about five days, OnTrack lapses, and opening it is the fix because the next run catches up. An always-on machine such as a home server removes even that without changing any seam.
- The remaining MFA collapse is local and predates this ADR: okta-auth already keeps both factors in one keyring.
- Work lands in order (seam 1, seam 2, the endpoint with the `moodle:push` migration, then the OnTrack plugin with the broker schedule), and each step is usable on its own.
- A hosted ontrack MCP, if built, accepts the same envelope at its own `PUT /credentials/ontrack`; the broker gains a second sink, not a second job.
- A deploy that already has `MOODLE_SESSION` set must delete it once (`wrangler secret delete MOODLE_SESSION`) before pushes take effect, and the `409` says so.
- ADR-0003's full-auto layer is withdrawn, not deferred. Its open question of where the push lives is answered: the schedule and transport live in this repo, and app logic lives in each CLI.

**Reversal condition.** Cloud-side login is reconsidered only if Monash issues a credential that Okta does not gate: a longer `DF_REFRESH_TOKEN_EXPIRY_SECONDS`, rotating refresh tokens, or a Moodle mobile-app token that unicorn can use the way moodle-cli's Worker does. Each of these would delete broker work rather than move secrets.

---

## ADR-0053 — Sign-in runs in the Worker: identity providers behind one seam, Okta first

**Status:** Accepted (2026-11-09; supersedes ADR-0052; reinstates and replaces ADR-0003's full-auto layer)

**Context.** ADR-0052 kept the Okta password and TOTP secret on the laptop and had a local broker push app credentials. Its cost is the laptop itself: closed for about five days, OnTrack lapses, and every Okta school needs a machine of the user's awake on a schedule. That contradicts what unicorn is (ADR-0001, ADR-0025): one Worker on a free account that keeps working while the user does not. ADR-0052 rejected cloud sign-in for four reasons. Two are gone:

- *`okta-auth` is Python Playwright.* `okta-auth` is now a TypeScript library that signs in to Okta Identity Engine with plain HTTP and runs unchanged in Workers (fetch and WebCrypto only, no dependencies).
- *Browser Run's ten free minutes a day.* No browser is involved.

Two remain and are accepted, not refuted:

- *Both factors in one store.* True, and equally true of the laptop keyring ADR-0052 relied on. What changes is which account guards both factors: the Cloudflare account instead of the laptop login. With a passkey or hardware key on the Cloudflare account, that login is the second factor in practice. Without one, the Monash identity is single-factor. The user owns this choice; setup states it.
- *Datacenter sign-ins and Okta risk policy.* Unmeasured. Mitigated by keeping Okta's device token (`DT`) across sign-ins, so Okta sees one recurring device rather than a new one per sign-in. Settled by one manual sign-in from a deployed Worker before onboarding defaults to it; tests never touch a real Okta org.

The third ADR-0052 worry, a headless sign-in breaking with nobody watching, is a reporting problem, handled below.

Many Monash services sit behind the same Okta account (Moodle and OnTrack today), and other schools put Duo, Shibboleth or Entra ID in front instead. Sign-in therefore cannot live inside the Moodle plugin, and a Plugin (ADR-0018: ingestion only) is the wrong kind of thing to own it.

**Decision.** A new seam beside plugins, in `src/auth/`, with three parts.

1. **Identity provider.** One school login, independent of any app:

   ```ts
   interface IdentityProvider {
     readonly id: string; // "okta"
     signIn(entryUrl: string): Promise<SignedIn>; // cookies for the app host + where the SAML post landed
   }
   ```

   Every provider maps its failures to three kinds, and the rest of the Worker sees only these: `rejected` (credentials or one-time code refused; `credentials_rejected`, `passcode_rejected`), `unsupported` (a factor or step it cannot answer; `mfa_unsupported`, `unexpected_step`), `transient` (`network`, `http_5xx`, `handoff_failed`). Okta is the only provider built. Duo, Shibboleth and Entra ID are each one more file when a real user needs one; push-only MFA cannot be automated by any of them.

2. **App sign-in.** Per source, how a `SignedIn` becomes that source's stored credential fields, the same fields `/settings` and `moodle:push` write today (ADR-0039):
   - **Moodle:** entry `<baseUrl>/login/index.php`; fields `{ session }` from the `MoodleSession` cookie. The keep-alive (ADR-0003) is unchanged; sign-in only runs when `/my/` no longer answers signed in.
   - **OnTrack:** entry from `GET /api/auth/method` (`redirect_to`, an IdP-initiated Okta app URL); the landing URL carries `authToken` and `username`, exchanged with `POST /api/auth {remember: true}` for a refresh token; fields `{ username, refresh_token }` with `expires_at`. Re-signed when under 48 hours from expiry (ADR-0052's analysis of the fixed seven-day token).
   - A school preset names its provider and apps: `monash = { identity: "okta", apps: ["moodle", "ontrack"] }`.

3. **Sign-in policy**, owned by the cycle, not by plugins:
   - **When:** a source's credential is missing, signed out, or near expiry, and identity credentials are configured. Env secrets keep precedence (ADR-0039): a set `MOODLE_SESSION` shadows anything the Worker mints, and `/settings` says so.
   - **Own invocation:** sign-in runs in its own alarm step ahead of the sync that needs it, so its 10–15 subrequests never compete with ingestion for the per-invocation budget (ADR-0025).
   - **One Okta session per step:** apps signed in in the same step reuse the Okta session instead of answering MFA again. A second TOTP sign-in inside the same 30-second window would reuse the code and be refused as `passcode_rejected`.
   - **Never retry `rejected` or `unsupported`.** The identity is blocked under a fingerprint, `SHA-256(username, password, totpSecret)`; changing any of the three in Secrets or `/settings` changes the fingerprint and lifts the block. No retry can lock the account, and no unblock button exists.
   - **`transient`** retries on the next hourly cycle only. A daily cap of six sign-ins per identity stops a loop where a fresh session is immediately signed out again.
   - **Reporting is pull-only** (ADR-0032, ADR-0034): `/settings` and `get_sync_status` show last sign-in, next expiry and any block; a block also writes one brief (`signin:<identity>:<fingerprint prefix>`) so the user's harness surfaces it once.

Identity credentials are `OKTA_USERNAME`, `OKTA_PASSWORD` and `OKTA_TOTP_SECRET`: env secrets from `npm run setup`, or encrypted in D1 from `/settings` under ADR-0039, env first. The TOTP authenticator must be Google Authenticator (or any standard TOTP app) with the base32 secret saved at enrollment; Okta Verify push cannot be answered. The device token and the block state live in a new `identity_state` table, the device token encrypted like a source credential.

`okta-auth` gains what OnTrack needs, each with a scripted case in its fake Okta: starting at an Okta app URL (IdP-initiated SAML), returning the URL the SAML post landed on, and accepting and returning the Okta session so a step can sign in to several apps with one MFA answer.

**Consequences.**
- No machine of the user's is involved after setup. OnTrack becomes buildable as a Worker plugin; Moodle stops needing re-pushes.
- The Monash identity is as safe as the Cloudflare account. Setup tells the user to put a passkey or hardware key on it before storing Okta credentials, and says plainly what storing them means.
- `ADMIN_TOKEN` rotation (ADR-0039) also makes D1-stored Okta credentials undecryptable; the identity then reports as needing re-entry like any source.
- `moodle:push` and the `/settings` session paste remain for users who will not store Okta credentials in Cloudflare. ADR-0052's broker, `okta login --stop-at` and `PUT /credentials/:source` are not built. ontrack-cli's `auth login --okta` stays useful to CLI users on its own.
- Work lands in order: the `okta-auth` additions; `src/auth/` with Okta and the policy; Moodle on it; the OnTrack plugin.

**Reversal condition.** Return to pushed credentials if Okta at Monash challenges or blocks Worker sign-ins, if Monash makes push the only allowed factor, or if a Cloudflare account compromise becomes a real rather than theoretical threat for the deployment. Each of these leaves the seam in place: the provider changes, the apps and the policy do not.

---

## ADR-0054 — One Operation catalog from the source cores; the CLI becomes a face

**Status:** Accepted (2026-11-29; renumbered from a draft ADR-0029 on 2026-12-02). Supersedes ADR-0002; amends ADR-0005, ADR-0026 and ADR-0027. Builds on ADR-0034 (no model in unicorn) and ADR-0053 (sign-in in the Worker).

**Context.** Personal agents that run on a laptop or a VPS work through a shell and skills more reliably than through a remote MCP endpoint with a bearer token. The goal is for unicorn to replace moodle-cli, edstem-cli and ontrack as the student's daily tool: one install, one sign-in, every source. Units differ in which sources they use (Ed with Moodle, Ed with OnTrack, …), so the tool cannot assume a fixed set.

The sibling CLIs are now TypeScript and publish fetch-only clients as `moodle-cli/core` and `edstem-cli/core`. Their complete action sets already exist as catalogs inside the CLI layers (moodle-cli's `intentContracts` plus `createIntentService`, edstem-cli's MCP tool catalog), which render each CLI's commands, MCP tools and SKILL.md. The Worker meanwhile reimplements a subset (ADR-0002) and therefore misses grades and exact submission state.

Rejected:
- **Forwarding to the sibling CLI binaries** (`unicorn moodle …` spawning `moodle`). Still two programs underneath, with no cross-source verbs, so nothing is gained over installing the CLIs.
- **A unicorn-owned verb layer over the bare clients.** It covers the common verbs and leaves the long tail behind, so the sibling CLIs stay necessary.
- **Running source Operations in the Worker on the CLI's behalf.** File transfer would pass through the Worker, every call would take two hops, and any machine that runs the CLI can hold its own credentials anyway.

**Decision.**

1. **Source cores export Operations.** Each sibling package's `/core` exports its client plus its Operation catalog: name, description, input and output schemas, whether the Operation mutates, whether it needs a local filesystem, and a handler bound to a client. The sibling CLIs render themselves from the same export. unicorn depends on these packages at pinned versions and reimplements nothing.
2. **One registry.** unicorn composes the source catalogs with its own kernel Operations (items, changes, relations, memory). MCP tools, CLI commands and the generated SKILL.md are all rendered from this registry.
3. **Where an Operation runs.** A source Operation runs in-process on the host that holds the credentials: the CLI on a laptop or a VPS, or the Worker during ingestion. A kernel Operation needs D1 and always runs in the Worker; the CLI reaches it over `/mcp`. The CLI never routes a source Operation through the Worker. Operations that read or write local files (`submit`, `download`) exist only on CLI hosts.
4. **Two CLI layers.** Unit-first verbs (`unicorn`, `due`, `find`, `grades`, `news`, `submit`, `download`, `unicorn UNIT`) span every source and route each call to the source that owns its target. Per-source namespaces (`unicorn moodle …`, `unicorn ed …`, `unicorn ontrack …`) are generated from the source catalogs and expose every Operation. When a target matches in two sources, the call returns candidates instead of guessing.
5. **Units are derived, not configured.** A Unit is the set of current-term source courses that share a unit code. Which sources a Unit uses follows from enrolment; the only global setting is which sources have credentials. Exceptions (a shared Ed course, a code mismatch, a source course to hide) are recorded as confirmed relations in the Worker. This replaces ADR-0005's agent-proposed matching for the cases a code match settles.
6. **Distribution.** unicorn ships as a published npm package with a `unicorn` binary. `unicorn setup` deploys the Worker from the installed package, carrying its migrations and Wrangler template, so deployment no longer needs a clone. ADR-0027's reason for not publishing (no second deployer) no longer holds. ADR-0026's ban on a daily-driver CLI is lifted: the CLI is a face over the same registry, not a second implementation.

**Consequences.**

- Work starts upstream: moodle-cli, edstem-cli and ontrack must export their catalogs and handlers from `/core`; ontrack has no `/core` export yet.
- Sign-in flows (browser cookie import, Okta, CDP login) live in the sibling CLI layers today. They must move into exports too, or unicorn cannot replace the CLIs.
- Credentials exist on each host that runs Operations, and each host signs in on its own. `unicorn auth` signs in on the CLI host and never pushes to the Worker. A self-deployed Worker gets source credentials in three ways, as moodle-cli's Worker already does: it signs in through an identity provider itself (ADR-0053, opt-in, since the Okta password and TOTP secret become Worker secrets); the student signs in in a remote browser in their own Cloudflare account (Browser Run Live View), from which the Worker reads the cookies without seeing what was typed; or the student pastes a long-lived token (Ed, Canvas) into `/settings`. Because the Worker drives the remote browser, it can stop OnTrack at `/sign_in?authToken=` and exchange the one-time token itself with `remember: true`, which is what ADR-0052 needed `okta login --stop-at` for. The Worker still only reports whether a secret exists (ADR-0022). ADR-0052's `PUT /credentials/:source` stays unbuilt.
- A new upstream Operation reaches every unicorn face with a dependency bump. Upgrades stay explicit because Operation schemas sit on the MCP and skill contract.
- The Worker's campus plugins ingest through the cores, which brings grades and submission state into the facet model.
- Unit-code matching assumes institutional codes such as `FIT2004`; sources without them fall back to explicit relations.
- The sibling CLIs remain usable on their own; unicorn users no longer need them.

---

## ADR-0055 — Notifications are back, as rules: one message per sync, five channels, no model

**Status:** Accepted (2026-12-02; amends ADR-0034, which retired the notifier of ADR-0010/0032; numbered after ADR-0052..0054 from the architecture docs PR)

**Context.** ADR-0034 deleted the notifier and outbox together with the model layer, because every message they carried was model-written and the model was the least reliable part. That left unicorn with nothing that reaches the student between agent sessions: a deadline moved on Tuesday is seen when they next open Claude. The reason for removal was the author of the messages, not the delivery. Everything needed to decide what is news already exists without a model: ADR-0036's typed events (`deadline.changed`, `grade.changed`, `notice.posted`, `item.added`) and the upcoming-deadline query.

**Decision.**
- **Rules, not a model.** After each cycle's sync and labelling, `src/notify/rules.ts` turns the changes since a cursor into lines: new deadline (an `item.added` with a future due date), moved deadline (before → after), grade released or changed (including a Moodle grade row that first appears already marked), staff post, a source that starts failing (the transition only), and reminders before an unsubmitted deadline at user-chosen lead times (72 h, 48 h, 24 h, 3 h; once per threshold per due time, so a moved deadline starts its reminders over). A source's first sync is an import and announces nothing. Each switch is on the panel.
- **One message per cycle.** All lines from one cycle become one message, so a bulk edit is one buzz. A single line is its own title.
- **Outbox.** `notification_outbox` holds one row per message per channel; the row id is a hash of the cursor range and content, so a cycle that reruns enqueues nothing. Enqueue, reminder marks and the cursor commit in one D1 batch. Delivery claims rows with a compare-and-swap lease, retries at 5, 15, 60 and 240 minutes, then parks the row as failed. Quiet hours (user timezone) hold delivery, not composition.
- **Channels**, configured per deployment (and so per tenant on the hosted server) in `/panel/notifications`, secrets AES-GCM encrypted as in ADR-0039: Web Push to the browser, ntfy, Telegram bot, Discord webhook, and email through Resend. All plain text, so ingested titles can't become markup or mentions.
- **Web Push without a dependency.** VAPID (RFC 8292) and aes128gcm payload encryption (RFC 8291) are written against WebCrypto in `src/notify/webpush.ts`, so the same code runs in a Worker and in Node. The VAPID key pair is generated on first visit and never rotated, because browsers bind subscriptions to it. The service worker is served publicly at `/unicorn-sw.js` and scoped to `/panel/`; the Notifications page alone widens the CSP to `connect-src 'self'; worker-src 'self'`.
- **The hosted server is shared**, so a URL a student types must not reach the operator's network: channel URLs must be https on a public hostname, the Discord URL must be a Discord webhook, and a push subscription's endpoint must be one of the browsers' push services (FCM, Mozilla, WNS, Apple).
- Telegram stays a delivery channel only; ADR-0032's retirement of the conversation loop stands.

**Consequences.**
- unicorn can reach a student without their agent open, and no model ever writes what it says.
- Reminders fire within the hour after their mark, because the cycle is hourly.
- An ntfy topic is a bearer secret on the public ntfy.sh server; the panel suggests a random one and refuses short ones.
- iOS delivers Web Push only to a panel added to the Home Screen; the page says so.

---

## ADR-0056 — Hosted mode on self-hosted PostgreSQL: row-level security, envelope encryption, an outbound proxy

**Status:** Accepted (2026-12-02; amends ADR-0046's storage, key and scheduler decisions; ADR-0046's single-shell rule, accounts, OAuth flow and honesty rules stand). One question is left open at the end. The hosted server stays experimental and closed to the public until the audit in the last consequence passes.

**Context.** ADR-0046 gives every tenant a SQLite file and derives every tenant key from one `UNICORN_SECRET`. Both were the fastest way to a working hosted server, and both stop scaling at the same point. One machine holds every file, so the server cannot run a second process without a shared database. One secret derives every key, and `server/main.ts` warns it can never be rotated, so one leak exposes every student and there is no recovery short of every student re-entering every credential. The operator also wants the hosted database on PostgreSQL, run on their own server rather than a managed service such as Supabase.

Hosted mode has no Cloudflare runtime around it. ADR-0043's `global_fetch_strictly_public` is what stops a self-deployed Worker's fetches from reaching private addresses, and Node has no equivalent. No code in `server/` or `src/plugins/` refuses private addresses, so a tenant who can add a custom Tier-1 source can probably make the server fetch an address on the operator's network. This has not been tested.

**Decision.**

1. **One database, shared tables, row-level security.** Every tenant table gets a `tenant_id` column and `FORCE ROW LEVEL SECURITY`, with a policy of `tenant_id = current_setting('app.tenant_id')::text`. The application connects as a role that owns no table, so it cannot bypass the policy. Each request and each cycle runs in a transaction that starts with `SET LOCAL app.tenant_id`; a query that runs without it matches no rows. ADR-0046 rejected a `tenant_id` column because a row filter that one query forgets leaks another student's data. That holds for a filter the application adds and not for a policy the database enforces on every statement, including user-defined SQL. Accounts, sessions and OAuth clients live in a separate `control` schema reached through a separate role. A schema or a database per tenant was rejected: every migration runs once per tenant, and a connection pool cannot share connections across them.
2. **Two kinds of process.** Web processes serve `/mcp`, `/panel`, `/settings` and OAuth and keep no state, so they scale out. Sync workers run each tenant's hourly cycle from a job queue in PostgreSQL (pg-boss, or a table read with `FOR UPDATE SKIP LOCKED`), so there is no second datastore. The single in-process scheduler of ADR-0046 goes.
3. **Every outbound request from a sync worker goes through an egress proxy** that refuses loopback, RFC 1918, link-local and cloud-metadata addresses after DNS resolution. The rule sits in the network path, not in each `fetch`, which is how the Worker gets the same guarantee from its runtime flag. CIMD stays off until web processes go through the same proxy.
4. **Envelope encryption.** A master key encrypts one data key per tenant, and the wrapped data keys sit in the `control` schema. The master key never sits on the database host: preferably a cloud KMS, at minimum an environment variable on separately deployed application hosts. Source credentials and OAuth refresh tokens are encrypted per field with AES-256-GCM, with `tenant_id` and the source name as additional authenticated data, so a ciphertext copied onto another tenant's row fails to decrypt. Access tokens and personal access tokens are random and stored only as hashes, replacing ADR-0046's HMAC-derived tokens. Rotating the master key rewraps the data keys and touches no ciphertext. Deleting an account deletes its data key, which makes that tenant's rows in old backups unreadable. An operator who must read a tenant's data does so through a separate break-glass role whose every session is logged.
5. **One query layer for both modes.** The repositories move to Kysely, which has a D1 dialect for the Worker and a PostgreSQL dialect for hosted mode, so a feature still lands in both modes at once. They move one repository at a time behind the existing interfaces. SQLite-only SQL (`julianday`, FTS5 and the rest) gets a PostgreSQL form; FTS5 becomes a generated `tsvector` column with a GIN index. Hosted migrations are a second, PostgreSQL migration set that the D1 set's tests check for the same schema.
6. **The operator runs PostgreSQL themselves**, so the deployment carries what a managed service would: continuous WAL archiving to object storage off the host (pgBackRest or WAL-G), with encrypted backups and a restore drill each month; no public port 5432, `scram-sha-256` and TLS on every connection; PgBouncer in transaction mode, which `SET LOCAL` is compatible with; disk encryption, monitoring and minor-version upgrades. `deploy/docker-compose.yml` gains postgres, pgbouncer, the backup job and the egress proxy.

7. **No user-defined SQL tools on hosted v1** (decided 2026-12-02). Agents write them in SQLite SQL and the `unicorn-tools` library has no PostgreSQL edition. They come back once row-level security and the read-only role have run in production, under a read-only role with `statement_timeout`, with the tokenizer guard kept as a second layer. Self-deployed Workers keep them.

**Open.**
- **Remote-browser sign-in on hosted.** Browser Run is a Cloudflare binding that a Node server cannot call. Either the operator deploys a sign-in-only Worker to their own Cloudflare account that hands back the encrypted cookie, or hosted v1 accepts pasted tokens only. Either way, hosted does not store Okta passwords or TOTP secrets: ADR-0053's Worker sign-in stays a self-deploy feature.

**Consequences.**
- A tenant's data is no longer a file the operator can hand over or delete on its own; export and deletion become queries, and deletion also destroys the tenant's data key.
- `UNICORN_SECRET` no longer derives keys. Existing hosted test instances re-encrypt their credentials once during the move; there are no production tenants to migrate.
- The self-deployed Worker is unchanged apart from the Kysely move.
- Before the hosted server opens to the public: a written threat model, an external review, a tenant-isolation test suite in which every cross-tenant read and write fails, and one rehearsed master-key rotation.

---

## ADR-0057 — Memory v3: atomic entries, scored retrieval, memory that knows when its source changed

**Status:** Accepted (2026-12-08; supersedes ADR-0047's storage and its all-in-context read; ADR-0047's stores, soul, nudges and the ADR-0049/0051 undo and rejection loop stand)

**Context.** ADR-0047 stored each memory store as one note and addressed entries by substring. That had three costs. An agent could not point at an entry, so a patch needed a quote that was unique, and the panel's undo replayed text. Everything was read into every session, so memory had a hard 4k-token ceiling and NOTES had to be consolidated before it was useful. And memory went stale silently: a note that says "A3 is due Friday" stayed true in memory after Moodle moved the deadline. Current agent memory systems each solve one of these. Claude's memory and ChatGPT's saved memories keep one fact per item. Letta (MemGPT) splits a small pinned core from an archive that is searched. Park et al.'s Generative Agents rank memories by relevance, recency and importance. mem0 decides on every write whether a new fact adds to, updates or duplicates an old one. Zep keeps when a fact held. unicorn can do one thing none of them can, because it also holds the data the memory is about: notice when a fact's source changed.

**Decision.**

1. **One row per fact** (`memory_items`, migration 0019) with a stable id (`m_` and eight hex digits), its store, the unit it concerns (detected from the text when not given), importance 1–5, an optional expiry, an optional `evidence` reference to a synced item (`source:item_id`, the form every door tool prints), author (user, agent or unicorn), client, last use and use count. Deletes are soft. Every add, edit, delete and restore appends a `memory_history` row with before and after, author, client and reason. Writers that rebuild a whole store (TERM, `remember`) are diffed against the live rows, so an unchanged entry keeps its id. The migration splits the ADR-0047 notes into rows and leaves `agent_notes` in place as the rollback copy.
2. **Two tiers.** USER PROFILE, CORRECTIONS and TERM are small, character-capped as before, and pinned in full in every session. NOTES is capped at 200 entries instead of 2,200 characters. The session snapshot takes the best notes that fit 2,200 characters (superseded by amendment item 10: every note up to 6,000 tokens), ranked by focus (the entry's unit has something due in the next seven days) + recency + importance, says how many it left out, and holds back follow-ups past their expiry as a list to confirm.
3. **`memory_search`** ranks entries by relevance + recency + importance, each normalised to 0–1 and summed with equal weight, as Generative Agents does. Relevance is SQLite FTS5 bm25 over a trigram index, because Chinese has no word breaks; a Chinese phrase is expanded to its trigrams, and terms shorter than three characters fall back to substring matching. Recency halves every 14 days since the entry was last written or surfaced. Being surfaced by a search refreshes recency, so what the agent keeps using stays near the top. Scores are returned in parts, and the panel shows the same breakdown.
4. **`memory` operations by id.** `patch {id, content?, course?, importance?, expires?, evidence?}`, `remove {id}` and `confirm {id}`; `old_text` still works. After an add, the result lists existing entries in the same store whose relevance to the new one is at least 0.6, and the agent decides whether to merge. That is mem0's write-time decision, made by the client's own model rather than a second one inside unicorn: ADR-0034 (no model in unicorn) stands. A cheap classification model such as Gemini Decision 1 was considered for this step and for scoring importance, and was rejected because it adds a key and a vendor for a judgment the connected agent already makes better.
5. **Evidence makes memory track the data.** An entry with evidence is marked MAY BE STALE when its item has a change after the entry was last written that can make it wrong: `deadline.changed`, `grade.changed`, `content.changed`, `state.changed` or `item.archived`. The mark is computed on read from the never-pruned change log, so there is no second copy to keep in sync. Agents see it in the snapshot, `get_memory` and search, and resolve it by patching or confirming the entry; the panel shows it with a "Still true" button.
6. **A `consolidate` playbook** (sleep-time consolidation, after Letta): the prefetched data has every editable entry with its metadata, stale entries, expired follow-ups and clusters of look-alike entries; the procedure merges, retires and re-rates in one `memory` call per store, so the user can undo the tidy-up at once.

**Consequences.**
- Memory has no fixed size ceiling for notes, and the context it costs stays bounded.
- The panel's Memory page lists entries with their id, unit, importance, expiry, use count and author, a per-entry history, and a search box that ranks like agents do.
- The activity log's memory rows carry the ids they touched; the undo stays text-based and works on rows written before this change.
- Hosted mode needs a PostgreSQL form of the trigram index (`pg_trgm`) when ADR-0056's query layer lands.

**Amendment (2026-12-09): what v5 actually ships.** Decisions 1, 3 and 4 changed while the module was rebuilt; this records the design as it is, and the rules that came out of reviewing it.

1. **Schema changes go in a new migration.** Migration 0019 had been edited in place after it was applied to the production and demo databases; wrangler tracks migrations by file name, so those databases would never have received the change. 0019 is restored to the shipped text. 0020 adds `tags_json`, `content_verified_at`, `valid_from`, `valid_to` and `superseded_by` to `memory_items` (backfilled), a `memory_evidence` table for many references per entry (backfilled from `evidence`), and `supersede` in `memory_history`'s allowed operations. 0021 drops the FTS index and the embeddings table, which nothing reads. A test applies the shipped 0019, writes data, then applies 0020 and 0021. An applied migration is never edited again.
2. **Relevance is scored in the Worker, not by FTS5.** A user has at most a few hundred entries, so search loads the store and scores every entry: English words (stopwords removed, light stemming) plus Chinese, Japanese and Korean bigrams and trigrams, weighted by an IDF computed over the user's own entries. The final score is 0.72 relevance + 0.14 recency + 0.14 importance; with a query, an entry with no lexical match is not returned. Equal weights let a fresh important note outrank an exact old match, which was the wrong trade. FTS5 was dropped because nothing read it any more and it would have needed a PostgreSQL twin for hosted mode.
3. **The agent translates, unicorn does not.** `memory_search` takes `queries`, up to four other phrasings, and an entry keeps its best score across them. SOUL.md tells the agent to pass the English keywords for a Chinese question and the reverse. Writers can also attach `tags`. `src/cross-lingual.ts` keeps a small glossary of campus concepts (exam, extension, group, and so on) so the user's words alone still work; it must not grow patterns written to pass a particular test case. Embeddings were considered and rejected: they need a model or a vendor (ADR-0034), and the connected agent already does this better.
4. **Retrieval is measured on cases nobody tuned against.** `evals/cases/memory.ts` has held-out cases that are never used to adjust the scorer or the glossary. On them, the user's words alone reach Hit@5 81% (Hit@1 31%), and with the agent's phrasings every case is found at rank 1. `npm run eval:memory` fails below Hit@5 0.75 on the words alone and 0.9 with phrasings; `npm run bench:memory` reports both next to the tuned cases, whose scores are an upper bound.
5. **Superseding keeps the old fact.** `memory` gains `supersede {id, content}`, which replaces an entry with a new one, and `merge {id, drop_ids, content?}`, which folds other entries into one and keeps the union of their evidence and tags. The replaced rows get `valid_to` and `superseded_by` instead of being deleted, so "what did I believe before" stays answerable, as in Zep.
6. **Staleness compares against `content_verified_at`.** It moves only when the content is written or confirmed, so changing an entry's importance no longer clears MAY BE STALE, and an archive followed by a restore of the source item no longer raises it.
7. **Whole-store rewrites keep ids only for the same fact.** A rewritten entry keeps an old id when its text is identical, or when the two share at least half their words; anything else is a new entry, so history and evidence never follow an unrelated fact. When `remember` fills CORRECTIONS, the oldest rules move to NOTES at importance 5 and the reply says so, instead of being dropped.
8. **The date and the way to memory sit at the top of the instructions.** Clients cut long server instructions (Claude Code keeps 2,048 characters), so the instructions open with the user's local date and time zone and say how to get memory if the snapshot near the end was cut: `get_memory({snapshot:true})` returns that same frozen snapshot, headed by the exact local time. The Claude Code plugin's SessionStart hook calls it and adds the snapshot to the session itself. What changes within a day, the minute the session started and the unread brief count, is the last line, so the rest stays identical across a day's sessions for prompt caching (the reason #13 had taken the clock out).
9. **No generic save reminder on tool results.** #13 removed the per-call "save it now" line, and the memory-write ablation in #16 (C0 vs C1, 192 runs) found no recall difference without it. Only nudges that ask for an action stay: an empty profile, a store near its cap, stale notes, a panel edit.
10. **Notes go into the snapshot whole, not ranked into 2,200 characters.** A read-path A/B (Claude Code headless with Haiku 4.5 against this door, 187 notes, 16 questions whose answers sit only in memory, 3 runs each) answered 73% with the 2,200-character snapshot, 85% with 8,800 and 98% with every note, and the last was also the cheapest and fastest ($0.0079 and 6.1 s a question against $0.0125 and 10.3 s): agents told "N more not shown: memory_search finds them" searched in only 20 of 48 runs. NOTES now has two separate numbers: capacity (200 entries) and `snapshotTokens` (6,000 estimated tokens). Every live note goes in while they fit, which a term of notes does (about 4,800 tokens). Past the budget, importance-5 notes come first, then follow-ups whose expiry is still ahead, then focus and importance; only dated entries (an expiry or a leading date) lose weight with age, so a standing preference is not pushed out by last week's trivia. `course()` lists every note about the unit, up to 25, and does so even when the unit has no synced data, because agents that asked about a unit and saw nothing there answered "nothing known" (a group's meeting time went unanswered 3 times in 3). Claude Code caps each hook's `additionalContext` at 10,000 characters and replaces a longer one with a file path, so the plugin runs `session-memory.mjs` as three SessionStart hooks that each carry one part of the snapshot.
11. **Review fixes (amended 2026-12-10).** Panel undo works on ids from `memory_history`: a deleted entry comes back as itself (id, importance, expiry, evidence, tags, and any habit linked to it), and an edit is reverted field by field. A change that leaves the words alone (importance, unit, expiry, a confirm) is logged with `meta` lines and is undoable. The feedback window agents read counts only rows for the four stores, so habit and action rows cannot push a panel edit out of it. A reworded entry keeps its id only when its numbers match ("Assignment 1" is not "Assignment 2"). An expiry date ends on the student's calendar day. `save()` and `commit()` carry a version guard inside the batch, so two writers cannot both win. A full CORRECTIONS moves its oldest rule to NOTES before dropping it and fails loudly if NOTES cannot take it. The Claude Code prefetch hook sends a message only when it names a unit code, as a `passive` search whose words are not logged and which does not count as a use.

---

## ADR-0058 — Habits: memory learnt from what the student does, kept only with their yes

**Status:** Accepted (2026-12-09)

**Context.** Memory so far holds what the student or their agent wrote down. The student also teaches unicorn by acting: they hide the same kind of fake deadline every week, mark quizzes done that the LMS never sees, tick their plan off on the same evening. Each of those is a fact an agent should know, and nobody writes it down. ADR-0034 rules out a model inside unicorn, and a habit guessed wrong and saved silently is worse than none.

**Decision.**

1. **Panel actions are logged where activity already is.** `activity_log` (ADR-0048) gains kind `action` for what the student does in the panel (a deadline marked done, hidden or restored, with the item's title, unit and kind). Plan ticks were already logged as `memory`/`plan` rows. Rows with `via = 'panel'` are kept 180 days instead of 30, so a habit that recurs every few weeks still adds up. No second event table: one log, one retention rule, still out of reach of user SQL tools.
2. **Two ways to notice a habit, neither a model.** Counting rules in `src/memory-candidates.ts` run after each deadline mark and at the end of each sync: three or more deadlines in one unit with the same title pattern (numbers and unit codes folded) whose latest mark is "hidden" or "done", and a weekday and time of day that holds at least 40% of the last 60 days' plan ticks (at least eight). Anything subtler is the connected agent's job: the `learn-habits` playbook prefetches the last 60 days of panel actions, the suggestions already made and live memory, and the agent proposes with `memory({propose: true})`. `memory` gets a flag rather than a new tool, so its routing guidance stays in one place.
3. **A suggestion is not memory.** Proposals go to `memory_candidates` (migration 0022), never to `memory_items`, so search, the snapshot, consolidation and staleness never see an unconfirmed guess. The student keeps or rejects each one in the panel (Memory, and on Deadlines for deadline habits). Keeping it writes it through `writeMemory` with its evidence, so it gets an id, history, undo and MAY BE STALE like any entry. A rejected suggestion stays as a row and is never offered again, by unicorn or by an agent.
4. **A kept deadline habit acts, and stops when its entry goes.** A hidden-series habit leaves future lookalikes out of the deadline lists; a handed-in-elsewhere habit counts a lookalike as done once its date passes. Both apply only while the memory entry they wrote is live, so deleting it in the panel turns the habit off. A mark on the item itself always wins.

5. **The student's word on a deadline holds for every reader (amended 2026-12-10).** Marks and kept habits were applied only in the panel, so an agent or a reminder still called a hidden item due. `studentDeadlines` in `src/deadline-marks.ts` is now the one function the panel, the door's `upcoming` and the notifier use; `upcoming` says how many items it left out and not to remind about them. Hidden is never gone: the Deadlines page lists every hidden item with who hid it ("you" or a habit) and the way back. A handed-in-elsewhere habit no longer counts marks on items the LMS already shows as finished, and its sentence says which items it means. A "Not true" can be taken back (`decision=reopen`), and deleting a kept habit's entry lets the same pattern be suggested again.
6. **An agent's proposal is checked when it is made.** `memory({propose:true})` screens the text and validates evidence references before the suggestion reaches the inbox, so the student is never shown one that fails on "Keep it".

**Consequences.**
- The demo seeds three hidden attendance check-ins and an agent-proposed habit, so the inbox has something to show.
- The counting rules are deliberately few and conservative; new ones belong here only when they are cheap, local and explainable in one sentence with a count.
- Hosted mode needs `memory_candidates` in its PostgreSQL schema when ADR-0056's query layer lands.

---

## ADR-0059 — Versions: one product version, internal versions for subsystems

**Status:** Accepted (2026-12-10).

**Context.** `package.json` said `0.0.0`, so the only way to tell two deployments apart was a commit SHA, and the sign-in page footer could show nothing better. The CLI is about to be published as `@tuuhub/unicorn`. Separate versions for the Worker, the panel and the CLI were considered and rejected: the npm package carries the Worker source that `unicorn setup` deploys, and the panel is built into that Worker, so they always ship together and three numbers would only add bookkeeping. What does move on its own is the design of some subsystems, memory above all. Its generations were named inconsistently: ADR-0057's title says "Memory v3", migration 0020 says v4, `src/memory.ts` says v5, and the review fixes were called 5.1.

**Decision.**

1. **One product version**, `package.json` `"version"`, semver, starting at `0.1.0`. npm publishes it, the `v<version>` tag names it, and the Worker, the Node server and the panel report it (imported from `package.json` at build time in `src/version.ts`).
2. **Internal versions** in `src/version.ts` for subsystems whose design changes on its own schedule. They are never published or tagged, and move in the PR that changes the design. Two exist:
   - `MEMORY_VERSION`, major.minor. Major when the memory data model or the agent contract changes, minor for behaviour within it. The lineage, so the old names have one meaning: 1 = the agent notes before ADR-0047; 2 = ADR-0047 bounded stores and soul; 3 = ADR-0057 atomic entries and scored retrieval (migration 0019); 4 = bi-temporal, multi-evidence entries with search tags (0020); 5 = search scored in the Worker with the cross-lingual bridge (0021, ADR-0057 amended); 5.1 = the review fixes (ADR-0057 amendment 11) and habit candidates (ADR-0058, migration 0022). The current design is `5.1`.
   - `SCHEMA_VERSION`, the newest migration number. A test keeps it equal to `migrations/`.
3. **One place to read them.** `GET /health` returns `version`, `memory`, `schema` and, when the Worker has a `version_metadata` binding, `build` (the Cloudflare deployment id). The sign-in footer shows `v<version>` with the build on hover. When the CLI ships, `unicorn status` will compare the deployed Worker with the version the installed CLI would deploy and say to run `unicorn setup` when the Worker or its schema is older.
4. **Releases**: bump with `npm version`, write `.github/release-notes/<version>.md`, merge, then dispatch the Tag release workflow, which tags `v<version>` and starts the release (npm + GitHub release). That workflow arrives with the CLI; procedure in `docs/RELEASING.md`.

**Consequences.**
- A bug report can name a version instead of a SHA, and the CLI will be able to tell a student their Worker is out of date.
- A PR that changes memory behaviour has to decide whether it bumps `MEMORY_VERSION`; release notes name any internal version that moved.
- `/health` now discloses the version. It carries no personal data, and the code is open source, so the version only says which public code runs; the sign-in page already exposed the build.

---

## ADR-0060 — The student's agent configures unicorn: one settings registry, plan then confirm

**Status:** Accepted (2026-12-11). Narrows ADR-0022 for agents; extends ADR-0030's door.

**Context.** unicorn is meant to be run from the student's own agent, yet every setting (time zone, which sources sync, which mail Gmail reads, notification rules, the Overview board) could only be changed by clicking through the panel. The settings also live in several places: `settings` rows `app`, `notifications` and `overview_board`, plus Gmail's manifest switch. The CLI's `/mcp/admin` tools (PR #24) cover four of them with the ADMIN_TOKEN, which a client agent never holds.

**Decision.**

1. **One registry** (`src/agent-settings.ts`). A section owns a group of settings: how to read it, which fields an agent may change and how each is checked, and how to save it to the same store the panel writes. The built-in sections are `general` (timezone, gradeScale, syncEnabled, retentionDays), `sources` (each source's `enabled`), `gmail` (domains, allowlist), `notifications` (the five rules, remindHours, quietHours) and `overview` (the widget board). A new setting is a new section or field, not a new tool.
2. **Two door tools.** `get_settings({section?})` returns the values and, for each editable field, its type and meaning. `update_settings({changes, confirm?})` takes `{section: {field: value}}`. Unknown sections or fields, read-only fields and bad values are refused with the field named.
3. **Plan, then confirm**, as the CLI's write gate does. Without `confirm` nothing is saved: the result is each change as old → new, warnings (sync stops, retention deletes history, no notification channel yet, a source with no sign-in) and a token. The token is a hash of the plan itself, so it needs no storage and goes stale by itself: if anything moved between the two calls, the second call saves nothing and returns the plan as it is now. A saved change returns the `changes` argument that undoes it. The tool tells the agent to show the plan and wait for the student's yes; the door's activity log already records every call and its caller.
4. **Credentials stay out (ADR-0022).** Source sign-ins and tokens, notification channel secrets, the sign-in page's options and connected apps are never read or written through an agent. The registry shows them as status at most (`connected`, a channel `configured`) and points to the panel. An agent never asks the student to paste a secret into a chat.

**Consequences.**
- The student can say "use Shanghai time, pause Canvas, stop grade notifications, put the plan first" to any connected agent.
- The door has 19 tools. Two more was preferred over one tool with a mode, so read-only calls stay auto-approvable in clients.
- Hosted mode gets the same tools through `handleDoor`, per tenant.
- The Overview's own settings are sections too (`src/agent-settings-panel.ts`): `term` (week 1, teaching weeks, breaks, SWOT and exam weeks), `timetable` (a calendar `link`, fetched and checked when the plan is made; the link carries a private token, so it is never read back, only its host and a four-character fingerprint) and `widgets` (each widget's options, defaults kept in step with the panel by a test). The Notes pad is not a setting; ADR-0061 turns it into the shared notebook.
- To do: the CLI's `/mcp/admin` `get_settings` / `update_settings` should be rebuilt on this registry so both faces share one set of checks.

---

## ADR-0061 — A notebook the student and their agents share, and messages left for the agent

**Status:** Accepted (2026-12-11). Replaces the Notes widget's single private scratchpad.

**Context.** The Overview's Notes widget held one scratchpad that agents never saw. Lucian wants notes to work like a notebook (many notes, sticky notes, drafts), readable and writable by the student's agent, and a way to leave the agent a message. He also asked whether unicorn can call the agent by itself. It cannot through MCP: since the 2026-07-28 revision the protocol is stateless and a server may ask the client something only while answering one of its requests, so there is no channel to start a conversation. Most students use unicorn from claude.ai, chatgpt.com and similar apps, whose code sandboxes are recycled, so nothing can live on the agent's side either.

**Decision.**

1. **The notebook** is a table (`notebook`, migration 0023): many notes, each with a title, a body (up to 20,000 characters), pinned, the author (`you` or the agent's name) and timestamps; notes are archived, not lost, and deleted only by the student. The first read turns the old scratchpad into the first note.
2. **A message for the agent** is a note marked `forAgent`. It is open until an agent replies; the reply sits under the note on the panel, and "Ask again" reopens it.
3. **The agent learns about messages without being told to look.** Every new door session's instructions list the open ones (up to five, then a count), and `get_briefs` repeats the count for clients that cut the instructions short. State lives only in unicorn, so a fresh chat or a recycled sandbox starts with everything.
4. **Two door tools.** `notebook` reads (list, search, one note). `write_note` writes: `add` a note of its own, `append` to any note (signed with its name and date), `reply` to a message, `edit` and `archive` only notes it wrote, `pin`/`unpin`. An agent never rewrites or removes what the student wrote.
5. **The panel** gets a Notes page (list with search and All / For your agent / Archived, an editor that saves as you type, the reply under the note) and a Notes widget for quick capture: one line, Enter to save, a "For my agent" switch, the latest four notes. The sidebar's Notes item counts messages waiting for the agent.

**Not yet.** Waking the agent when a message is left: ADR-0063.

**Consequences.**
- The door has 21 tools.
- Notes are no longer private from agents. The widget no longer says "Only you see these"; a note is shown to any agent the student connected.
- A CLI in a recycled sandbox is not the path for these apps; the MCP connector is, because it lives in the student's account, not in the sandbox.

## ADR-0062 — Memory onboarding: import what the student's other AI knows, checked line by line

**Status:** Accepted (2026-12-11).

**Context.** A student who connects unicorn starts with an empty memory, so every session begins as if it had never met them. The onboard playbook asked four questions, which takes their time and leaves out what they already told other assistants. ChatGPT, Claude and Gemini each keep a memory of the user, and Anthropic's own importer shows a way to move it: a prompt the user runs in the old assistant, then the reply pasted into the new one. A pasted model reply is untrusted free text: it can be malformed or cut off, it can carry facts the student would not want in every app (health, money, ID numbers, secrets), guesses written as facts, stale follow-ups, things memory already holds, and text addressed to an AI.

**Decision.**

1. **Two prompts, one format.** `src/memory-import.ts` writes the prompts the panel hands out: ten questions answered from the other assistant's memory (quick, and the one the panel hands out), or everything it remembers that a study assistant can use (thorough). Both name the units unicorn syncs and today's date, forbid guessing, list what to leave out, and ask for one JSON code block in `unicorn-memory/1`: `{format, source, complete, entries: [{kind, text, course, date, expires, confidence}]}`. `kind` is one of profile, goal, preference (USER PROFILE), rule (CORRECTIONS, in the user's words), instructions (the user's own custom instructions, word for word; see 7), course, staff, project, followup (NOTES). `confidence` separates what the user said from what the assistant concluded; `complete: false` asks for the rest in another reply.
2. **Reading is defensive, never all-or-nothing.** The parser takes the reply as pasted: the code block that carries the format, bare JSON, the slips models make (curly quotes, comments, trailing commas, raw newlines in strings), JSON Lines, entries grouped by kind, and the dated line format of Anthropic's export prompt. A reply cut off mid-array yields its complete entries and says so. Every entry is checked on its own, so one bad entry is reported, not fatal. When nothing can be read, the panel gives a repair prompt that names the problem, for the student to send back to the same chat.
3. **Lint decides what is ticked.** Blocked, never stored and never echoed back: secrets and keys, ID numbers, hidden Unicode, text that reads like an instruction to a model (the memory screen) or that would switch off an assistant's judgement ("always agree", personas; the class Anthropic's importer drops), and empty answers. Left unticked with the reason on the row: sensitive personal details, contact details, links, guesses (`inferred`), anything past its `expires` or dated more than eight months back, an entry memory already has, and one close to an existing entry in the same store (likely an update or a contradiction). Repeats inside one reply are merged. Units are filled in from the text.
4. **Staged, not written.** Entries that pass wait in `memory_candidates` as kind `import` (ADR-0058's table; no migration), with their metadata and lint result in `rule_json`. They have their own review card on the Memory page, apart from habits. The student ticks, edits or moves each entry between You, Rules and Notes, then presses one button ("Keep 7, skip 2"). Keeping goes through `writeMemory` with the unit and expiry, so every entry has an id, history and undo, and a rule keeps the day it was said. When You or Rules is full, the entry goes to Notes instead of failing, and the toast says so. A skipped entry comes back if the same reply is imported again; a kept one does not.
5. **Teaching staff are memory.** A student most often needs to reach a unit's chief examiner, lecturer, tutor or teaching team, so `staff` is its own kind: one note per person or team address, with role, unit and work contact. A university email on a staff entry is not flagged as a contact detail (a phone number or address still is), and the entry is tagged in English and Chinese (teaching staff, chief examiner, tutor, 老师, 联系…) so a search for either finds it. Ed already shows who teaches: posts by course staff (Ed roles admin, tutor, staff) become offered staff entries, deduplicated and re-offered only for new people. Moodle, as unicorn syncs it, has no staff contacts, so emails and the chief examiner come from the other assistant or the student.
6. **Right after setup.** The Overview shows a three-step card while the student's profile is empty or imports wait: one button opens the prompt in the student's assistant (ChatGPT by default; Claude, Gemini and "Copy prompt" sit in its menu, and the last choice is remembered; every way also copies the prompt, since only ChatGPT fills its box from a link), then paste the reply, then check it on the Memory page. "Not now" hides it on that browser. The review groups entries by subject (Instructions, You, Rules, each unit, Teaching staff, Follow-ups), each one line with a keep-all box; groups with something to check open, the rest stay folded. A row is a box and the sentence; the destination is changed from its edit pencil. The Memory page lists memory the same way (after Claude's memory page): one line per subject with its first entry, count and last change, opened in place to show and edit its entries; topics with an entry to check start open.
7. **The student's own instructions.** Memory holds facts; how the student wants every agent to work with them is one block of text, like ChatGPT's custom instructions or Claude's personal preferences. It is stored in `settings` (key `agent_instructions`, at most 3,000 characters, screened for hidden Unicode and override attempts) and put word for word into the system prompt, after unicorn's own rules and before the memory snapshot, as "# The user's instructions"; `get_memory({snapshot:true})` carries it too, so the Claude Code session hook does. The Memory page edits it as the first topic; an imported `instructions` entry is appended to it on keep (never twice), not written to memory. Imported instructions skip the fact-only lint (duplicates, length, the directive block becomes a warning) but keep the secret, ID, hidden-character and injection blocks.
8. **Agents use the same path.** A connected agent calls `import_memory` with structured entries (the MCP schema enforces the shape; the same checks and lint run). The onboard playbook now answers the ten questions from the agent's own memory first, asks the student only for the gaps, and sends everything through `import_memory`, so the student checks it in the panel too. Nothing reaches memory without their keep.

**Consequences.**
- `MEMORY_VERSION` 5.2.
- No model runs in unicorn (ADR-0034): parsing and lint are rules, and their limits are the student's review. Lint is a net, not a guarantee; the review is what makes the import safe.
- Hosted mode inherits this with `memory_candidates` (ADR-0058's note).

## ADR-0063 — Waking the student's agent when they leave it a message

**Status:** Accepted (2026-12-11). Builds on ADR-0061.

**Context.** A message left in the notebook waits until the student next opens a chat, because an MCP server cannot start one (ADR-0061). Lucian asked for both directions now: unicorn should start the agent when the student leaves a message, and the student should hear when the agent answers. It has to work beyond Claude Code, and for apps whose sandboxes are recycled.

**Decision.**

1. **Hooks.** A hook is what unicorn calls to start an agent run. Two kinds, nothing app-specific beyond them:
   - *Claude Code routine*: the routine's API trigger (`POST https://api.anthropic.com/v1/claude_code/routines/trig_…/fire`, its own bearer token, `{"text": …}`). The text names the note and says how to answer (`notebook({id})`, then `write_note({action:"reply", id})`); Claude Code hands it to the run as untrusted payload, so the panel gives the student a routine prompt that says to act on it. The response's session URL is kept and shown under the note. A routine is never retried: the endpoint has no idempotency and each fire starts a session.
   - *Webhook*: any public HTTPS URL. A JSON POST (`type`, `id`, `timestamp`, `data.note`, `data.reply`, `data.mcpUrl`, `data.text`) signed the Standard Webhooks way (`webhook-id`, `webhook-timestamp`, `webhook-signature: v1,…` with a `whsec_` secret unicorn generates and shows once), plus an optional Authorization header. n8n, Zapier, Make, a GitHub Action or a script starts whatever agent the student uses. Network errors, 429 and 5xx are retried twice with the same `webhook-id`. A receiver may answer `{"link": "https://…"}` to have the run linked under the note.
2. **Credentials stay on the panel.** Hooks are set up on Connect (step 4) only. URLs, tokens and signing secrets are encrypted with the key notification channels use (ADR-0022); the panel sees a name, the host or routine id, and the last outcome. No agent tool reads or writes hooks, and the public demo refuses them. Up to five.
3. **When a message wakes the agent.** Once it is written: when a note is created as a message (the Overview widget), when the student leaves a message they wrote on the Notes page (or presses "Wake now"), and on "Ask again". Autosaves never wake anyone, so the agent never gets half a sentence. A message is woken once; a failed wake can be tried again, and asking again is a new question. The outcome (`woke_at`, `wake_status`, `wake_link` on `notebook`, migration 0024) is shown under the note.
4. **The other direction goes through notification channels.** When an agent replies to a message, leaves a note, or adds to one of the student's notes, unicorn queues a message on every configured channel (ADR-0055's outbox) and delivers it at once, outside quiet hours. A new preference, "Notes from your agent" (`agentNote`, on by default), turns it off, on the panel and through `update_settings`.

**Consequences.**
- claude.ai, chatgpt.com and other hosted apps still can't be started from outside; their students hear about replies on their phone and see open messages when they next open a chat. A Claude Code routine or a webhook covers the rest.
- A routine run costs the student a run of their plan; the routine limits (30 fires an hour per routine) apply, and a 429 is shown under the note.
- The panel's notification switches now send the keys the server reads (`deadlineChanged`, `grade`, `notice`); before, saving them from the React panel turned those three off.
