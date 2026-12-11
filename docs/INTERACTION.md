# unicorn Interaction Design

unicorn exposes one Operation registry and one memory kernel across four surfaces: a local-first CLI, a generated agent `SKILL.md`, a remote MCP Door with interactive widgets, and the Pearl & Ink web panel. Each face matches the environment where the student or agent works, while preserving a single set of safety rules.

![Execution locality and cross-face flows](diagrams/execution-locality.svg)

## 1. Interaction invariants

Five rules govern every surface:

1. **Locality over proxying.** Live source Operations run in-process on the local CLI host against Moodle, Ed Discussion, and OnTrack. Memory Operations run in the cloud host holding SQLite/D1. File uploads and downloads never cross the cloud boundary.
2. **Explicit ambiguity, never guessing.** When a target phrase matches two Units, two assignments, or two sources, unicorn returns structured `candidates` (`ambiguous: true`) and asks the caller to pick or narrow. Unplaced items return `unlabeled: true` with no guessed bucket.
3. **Staged mutations.** Cloud surfaces (`/mcp`, widgets, `/panel`) never write to upstream campus platforms; they mutate unicorn's own state (`briefs`, `plans`, `agent_notes`, `bucket` labels) only. Upstream writes (`submit`, `ed threads send`, `ed slides submit`) exist on the local CLI behind `--dry-run` previews and explicit `--yes` or `--final` confirmation.
4. **Human sovereignty over agent memory.** Every agent tool call and memory mutation appears in a 30-day audit log. Undoing an agent's memory entry marks it `rejected: true` so no future session can re-add it.
5. **Dual output by context.** Every CLI command prints readable tables on a TTY and compact JSON on pipes. Every MCP widget ships complete text fallback alongside its `ui://` resource.

## 2. Face 1: The unified `unicorn` CLI

The `unicorn` binary (npm package `@tuuhub/unicorn`, not built yet; see ARCHITECTURE §9) replaces separate Moodle, Ed Discussion, and OnTrack CLIs with a two-layer command surface built on the shared `@bunizao/cli-kit` contract.

### Layer 1: Unit-first cross-source verbs

Students think in Units (`UNIT`). Layer 1 routes each verb to whichever source owns that Unit's target, derived from enrolment with zero manual configuration.

| Command | Locality | Behavior |
| --- | --- | --- |
| `unicorn` | Local (+ Cloud if linked) | Dashboard overview of active Units, upcoming deadlines, and unread briefs |
| `unicorn units` | Local / Cloud | Derived current-term Units with the sources each Unit spans |
| `unicorn UNIT` | Local | Unified view of one Unit across its enrolled sources (tasks, forum activity, grades) |
| `unicorn due [UNIT] [--days 14]` | Local / Cloud | Upcoming and overdue deadlines across Moodle, OnTrack, and Canvas |
| `unicorn find "QUERY" [UNIT]` | Local / Cloud | Search slides, tasks, threads, and indexed items across sources |
| `unicorn grades [UNIT]` | Local | Gradebooks and marks across enrolled sources |
| `unicorn news [UNIT]` | Local | Announcements and recent staff posts across LMS and Ed |
| `unicorn submit "UNIT TASK" FILE... [--final]` | Local only | Preview (`--dry-run` default) then upload local files to the owning source; `--final` submits for grading and cannot be undone |
| `unicorn download "UNIT TASK" --to DIR` | Local only | Fetch slides, attachments, or task sheets to a local directory |
| `unicorn changes [--since WHEN]` | Cloud (`/mcp`) | Chronological typed change feed (`deadline.changed`, `grade.changed`, `notice.posted`) |
| `unicorn briefs` / `unicorn plan` / `unicorn memory` | Cloud (`/mcp`) | Read or acknowledge briefs, inspect shared plans, view or update bounded memory |
| `unicorn auth` | Local only | Sign in on this machine (browser cookies, Okta, Ed token). The cloud signs in on its own (Worker Okta sign-in, remote browser, or a token pasted into `/settings`) |
| `unicorn setup` | Local -> Cloud | Deploy or upgrade the personal Cloudflare Worker straight from the npm package |

If `"UNIT TASK"` exists in both Moodle and OnTrack, Layer 1 refuses to guess and returns `candidates` naming each source so the caller can narrow by source namespace or ID.

### Layer 2: Auto-generated per-source namespaces

Every upstream Operation exported by `moodle-cli/core`, `edstem-cli/core`, and `ontrack/core` mounts under its own namespace:

- `unicorn moodle ...` (e.g., `unicorn moodle attempt ID`, `unicorn moodle forums search "QUERY" --unit UNIT`, `unicorn moodle calendar --days 14`)
- `unicorn ed ...` (e.g., `unicorn ed threads read UNIT#42`, `unicorn ed lessons show ID`, `unicorn ed slides submit ID`, `unicorn ed threads export UNIT --dest DIR`)
- `unicorn ontrack ...` (e.g., task sheets, portfolio status, tutor feedback, submission workflows)

Layer 2 renders straight from the upstream Operation catalogs, keeping every long-tail action reachable without wrapper lag.

### Machine contract, flags, and exit codes

All commands follow one deterministic terminal contract:

- **Format negotiation:** TTY outputs aligned box tables; piped stdout emits compact JSON. Override with `--json`, `--yaml`, `--table`, `--pretty`, `--fields a,b`, or `--output FILE`.
- **Mutation guards:** Every Operation with `mutates: true` supports `--dry-run` to inspect the exact write plan before applying it with interactive confirmation or `--yes`. Irreversible actions such as final assignment submission require `--final`.
- **Machine discovery:** `unicorn commands --json` emits the authoritative command tree, argument schemas, enum values, locality tags, and mutation markers.
- **Exit codes:** `0` success, `1` network or unexpected error, `2` usage or validation error, `3` authentication failure, `4` target not found, `5` upstream service failure, `130` user cancellation. Errors render once on stderr and never print cookies, tokens, or `sesskey` values.

## 3. Face 2: Terminal coding agents (`SKILL.md`)

Laptop and VPS agents (Claude Code, Codex, Cursor) operate through a local shell with higher reliability than remote bearer-token MCP setups, and they already hold access to the student's working files.

- **Single-source generation.** `unicorn skills generate` renders `SKILL.md` straight from the Operation registry: intent-to-command lookup tables, output rules, mutation safety constraints, and ambiguity handling.
- **Zero-hop file workflows.** When you tell a coding agent "submit `report.pdf` to Unit A Assignment 2", the agent runs `unicorn submit "UNIT A2" report.pdf --dry-run`, shows you the preview and file limits, waits for your approval, and executes the upload straight from your filesystem.
- **Seamless cloud handoff.** When the same agent needs cross-session history ("what changed in Unit A since Monday?"), it runs `unicorn changes --since Monday`, which calls `/mcp` behind the scenes and returns compact JSON.

## 4. Face 3: Remote MCP Door, playbooks, and interactive widgets

Web, desktop, and mobile AI clients (claude.ai, Claude Desktop, Claude Mobile, ChatGPT, Cowork, Cursor) connect to `POST /mcp` over OAuth 2.1 (DCR or CIMD) or bearer token.

### Session-start protocol (`SOUL.md` + frozen snapshot)

Each new MCP session opens briefed with your context and rules:

1. **`initialize`:** The server returns `prompts/SOUL.md` (role, tone, session-start checklist, memory rules, live-vs-memory routing, untrusted-body defense) followed by a timestamped snapshot of all four memory stores (`user`, `notes`, `term`, `corrections`) plus any recent Sticky Undo rejections.
2. **Brief intake:** `SOUL.md` directs the client to call `get_briefs` at session start (and `get_memory` if a client drops MCP `instructions`). On a cold start, the kernel's `term` brief instructs the agent to run the `onboard` playbook: it answers ten questions from its own memory of the user, summarises active Units, asks at most four questions for the gaps, and sends everything through `import_memory` for the student to check on the panel's Memory page (ADR-0062).
3. **Guided tool results:** Every successful tool result ends with two structured footer lines:
   - `Memory:` prompts the agent to onboard an empty profile, consolidate a store above 80% capacity, review `notes` entries older than 21 days, or reload `get_memory` after a panel edit within the last 24 hours.
   - `Next:` names concrete follow-up tool calls (such as `course({ code })` or `run_playbook({ name: "weekly-plan" })`).
4. **Uniform error shape:** Tool errors return both readable text (`Error (code): message\nNext: hint`) and `structuredContent: { error: { code, message, hint } }` so widgets and models recover without human intervention.

### Door tools (16 fixed + up to 20 user SQL tools)

| Group | Tools | Purpose |
| --- | --- | --- |
| Briefs | `get_briefs`, `ack_briefs`, `write_brief` | Read durable digests and routine reports; idempotent writes via `idempotencyKey` |
| World views | `changes_since`, `upcoming`, `course`, `life`, `search_items` | Monotonic change cursor, timezone-local deadlines, cross-source Unit buckets, non-course life buckets, FTS5 search |
| Shared plans | `get_plan`, `save_plan` | Cross-device weekly and assignment checklists |
| Sovereign memory | `get_memory`, `memory`, `remember` | Atomic substring edits (`add`, `patch`, `remove`) with injection screening, rejection guards, and optional `reason` |
| Playbooks & filing | `run_playbook`, `label_items`, `status` | Tool-only playbook delivery, harness triage bucket assignment, per-source sync health |
| Settings | `get_settings`, `update_settings` | Read every setting with what it accepts; change them plan-then-confirm (ADR-0060). Never credentials |
| Notebook | `notebook`, `write_note` | Notes the student and agents share; messages the student leaves for the agent, listed at session start and answered with a reply (ADR-0061). A message can also start a run through a Claude Code routine or a signed webhook, and replies reach the student on their notification channels (ADR-0063) |
| Custom queries | Up to 20 user-defined SQL tools | Read-only queries over `v_items`, `v_upcoming`, `v_changes`, `v_courses`, `v_buckets`, defined via `/mcp/admin` |

### Seven playbooks

Playbooks register as MCP prompts (`prompts/list`, appearing as `/weekly-plan` slash commands in Claude Code) and return the same markdown plus preloaded data via `run_playbook(name)` for tool-only clients such as ChatGPT. Each procedure requires door tools only and treats live source access as optional enrichment:

| Playbook | Trigger / Schedule | Output written back |
| --- | --- | --- |
| `onboard` | Cold start (`term` brief) | Fills memory from the agent's own memory and at most four questions, staged for the student's review (`import_memory`, ADR-0062) |
| `catch-up` | Return after time away | Summarises missed changes and prioritises immediate tasks |
| `weekly-plan` | Weekly routine or on demand | Saves dated seven-day checklist via `save_plan` |
| `decompose-assignment` | Assessment enters three-week window | Breaks assignment into 3 to 7 tasks and saves plan |
| `exam-prep` | Exam window or on demand | Collects unit exam facts and writes a revision plan |
| `forum-brief` | Scheduled routine or on demand | Distills staff notices and edited threads into a brief via `write_brief` |
| `triage` | Hourly or daily routine | Files unlabelled mail and free-text items via `label_items`; leaves ambiguous items untouched |

### Six interactive MCP Apps widgets (`ui://unicorn/*`)

Capable hosts (Claude web/desktop/mobile, ChatGPT) render six static HTML widget resources while always receiving complete plain-text fallback:

| Widget | Attached tool | Permitted state mutations |
| --- | --- | --- |
| Brief card | `get_briefs` | `ack_briefs` |
| Course view (buckets and expandable threads) | `course` | None |
| Changes feed (grouped Unit -> bucket) | `changes_since` | None |
| Plan checklist | `get_plan` | `save_plan` |
| Deadline timeline | `upcoming`, `search_items` | None |
| Connection status | `status` | None |

Widgets participate in a **capability-gated model-collaboration loop** (`src/widgets/bridge.js`):

- **Follow-up handoff (`ui/message` / `window.openai.sendFollowUpMessage`):** Buttons such as "Discuss this" or "Break this down" inject a user-role follow-up message into the host chat when the host declares `message` support.
- **Advisory context sync (`ui/update-model-context`):** After a local widget action succeeds (such as ticking a checklist item via `save_plan`), the widget posts a one-line factual summary to the model without blocking or surfacing errors if unsupported.
- **Zero dead buttons:** Capability discovery runs during `ui/initialize`; hosts lacking a capability hide the corresponding control.

## 5. Face 4: The Pearl & Ink Web Panel (`/panel`, `/settings`)

The panel is a quiet, server-rendered inspection and override surface styled in **Pearl & Ink** (`#f2f2f5` pearl / `#08080b` night, ink as primary accent, hairline 1px rings, system UI fonts, CSP `default-src 'none'`). Color appears only when a state signal is active: red for overdue or broken, amber for due within 48 hours or stale, opal for changed, green for submitted or healthy. If nothing requires attention, the page stays greyscale.

The panel reads data and accepts direct human corrections; open-ended reasoning remains in the user's AI agent. Empty states that an agent should populate (such as a blank weekly plan or empty profile) display an **Ask chip**: clicking opens a prefilled prompt in Claude or ChatGPT or copies it to the clipboard.

### Panel page map

| Route | Section | What the student can inspect or correct |
| --- | --- | --- |
| `/panel` | Campus | Today's date, next deadline, linked counts, due this week, latest changes, unread briefs, connected AI client logos with 7-day call chart, Units, profile, activity preview; customizable widget board with smooth view transitions |
| `/panel/changes` | Campus | Full newest-first change ledger filtered by event type and Unit, showing `before -> after` diffs for moved deadlines, grades, and states |
| `/panel/due` | Campus | Overdue items first, grouped by week (14, 30, or 60 days) per Unit, plus `.ics` calendar export |
| `/panel/units`, `/panel/units/<code>` | Campus | Unit cards; unit detail groups items by assignment bucket with inline Ed thread reading, grades with scale bands, deadlines, and a **group picker** to move misfiled items (`labeled_by = 'client'`, preserved across future syncs and triage runs) |
| `/panel/briefs` | Campus | Unread and read briefs rendered from Markdown, with timestamps and **Mark read / Mark unread** toggles |
| `/panel/plans` | Campus | Weekly plans (with week navigation) and assignment plans; ticking an item checks that the line still matches what the student saw (stale-line guard) |
| `/panel/search` | Campus | Full-text FTS5 index query over titles and bodies |
| `/panel/activity` | Agents | Filterable, paginated 30-day audit log of every MCP tool call (client logo, arguments, duration, error) and every source sync |
| `/panel/memory` | Agents | Entry-by-entry inline editing (`Cmd+Enter` save, `Esc` cancel) across `user`, `notes`, `term`, and `corrections`, paired with a live diff feed and **Sticky Undo** |
| `/panel/playbooks` | Agents | Playbook descriptions, Ask chips, schedule status, and last generated brief |
| `/panel/connect` | Setup | Client-specific OAuth and token instructions (Claude, Claude Code, ChatGPT, Codex, Cursor, Gemini, Copilot, VS Code, Windsurf, Zed, Cline, Perplexity, Raycast), connected app revocation, and `/mcp/admin` command (self-hosted only) |
| `/settings` | Setup | Source catalog (Ed, Moodle with conditional Okta flow, OnTrack, Canvas, Gmail OAuth, custom Tier-1 manifests), per-card connection test results with traffic-light dots, timezone, retention |
| `/panel/deployment` or `/panel/account` | Setup | Self-hosted: D1 and scheduler health with Start button, secret presence flags, Cloudflare Access email sign-in setup, upgrade and export commands. Hosted: sign-out, PAT rotation, operator custody notice, JSON export, account deletion |
| `/panel/export` | Setup | Complete JSON download of memory, plans, briefs (read and unread), and recent activity |

## 6. Cross-face closed loops

The four faces reinforce one another without duplicating business logic:

1. **Local action -> cloud memory -> mobile visibility.** You run `unicorn submit "UNIT A2" report.pdf --final` on your laptop. The upload hits Moodle straight from your device with zero Worker hop. On the next hourly tick, the cloud plugin pulls Moodle via `moodle-cli/core`, emits a `state.changed` event (`draft -> submitted`), and updates the Unit bucket. Open Claude on your phone, and the deadline card shows submitted.
2. **Agent mistake -> Panel Sticky Undo -> future session block.** ChatGPT misreads an archived forum thread and saves "UNIT quizzes are worth 20%" via `memory`. You spot the entry in `/panel/memory`'s Changes feed and click **Undo**. unicorn removes the line, records `rejected: true` in `activity_log`, and starts a 24-hour stale-snapshot nudge. Next morning, Claude initializes with the rejection listed in its instructions; if a session tries to re-add that text via `memory` or `remember`, the write screen rejects it.
3. **Panel regrouping -> persistent structure.** An uncategorised Ed thread lands in `course/UNIT/general`. You open `/panel/units/UNIT` and move it to `course/UNIT/assignment-2`. unicorn saves `labeled_by = 'client'`. Both deterministic ingest labeling and the scheduled `triage` playbook respect existing client labels, so the thread stays where you placed it.
