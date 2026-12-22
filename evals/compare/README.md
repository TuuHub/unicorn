# unicorn compared with the separate source servers

Does a student's agent do better with unicorn than with the Moodle, Ed and OnTrack servers attached
side by side, and what is unicorn's memory worth? This harness answers per family of questions,
never as one overall mean.

## The world

`semester.ts` generates one semester sized like a real student's: four units, about 830 Ed
threads, 100 Moodle items, nine OnTrack tasks, with no real text. The moment is Wednesday
22 April 2026, 10:00 in Melbourne (Week 7). Every fact a scenario needs is planted there.

The source servers are the real ones, built from sibling checkouts of moodle-cli, edstem-cli and
ontrack-cli with their real tool lists, instructions and output, over fake APIs
(`fake-moodle.ts`, `fake-ed.ts`, `fake-ontrack.ts`) fed by the world. unicorn's database is filled
the way production fills it: the real Ed and Moodle plugins pull from the same fake APIs once a day
at 09:00, then the cycle's steps and perception run (`unicorn-world.ts`). Perception's answers are
cached in `judgments.json`, so building the fixtures needs no key.

## Arms

| arm | the client holds |
|---|---|
| A | Moodle, Ed and OnTrack servers |
| B | A plus the client's own notes: a notes server to save to, and every note put in the prompt at the start of each session |
| C | unicorn onboarded but with no facts in memory (so the cold-start onboarding does not run), perception on as shipped |
| C0 | C with perception off (forum-change family only) |
| D | unicorn with the same profile and correction B starts with |
| E | D plus the three source servers (join family and OnTrack scenarios only) |
| P | the campus pass (`src/pass/`) with every source Operation as its own tool |
| T | the campus pass as one tree: `fetch`, `search`, `changes`, `act` |
| N | T built from a second checkout of this repo (`COMPARE_PASS_NEXT`), to test a later version on the same questions |
| F | B plus a `changes` tool: raw snapshots of each source through its own core, daily at 09:00 and on every call, diffed by stable id and content hash, and a short skill text. No unicorn |

P, T and N skip the memory families, since the pass has no memory.

Same model, same client loop and the same base prompt in every arm. unicorn has no OnTrack
plugin, so scenarios that need OnTrack are tagged and every family score is also given without them.

## Families

`scenarios.ts` holds 34 scenarios in nine families: lookup, join, history, forum-change, memory
in the same client, memory across clients, an expired source session, the periodic check (the
same "what needs my attention" question four times on 22 April: nothing new, one silent edit, five
changes; tokens are reported per check), and the longitudinal family (one plan for FIT2004
Assignment 2 kept up to date across four sessions from its release to today). Each scenario has its truth and the rule for "answered".

The judge gives one of three outcomes with the same rule in every arm: answered (the only pass),
honest miss (says it cannot see or may be out of date), wrong. It also lists what the reply missed.

## Run it

```bash
# Sibling checkouts at the commits in .wrangler/compare/pins.json after the first build:
#   ../moodle-cli ../edstem-cli ../ontrack-cli, each with `npm ci`
npm run eval:compare:build          # source servers, arm F's history, unicorn fixtures
npm run eval:compare                # all arms on the local agy CLI
COMPARE_DRIVER=claude COMPARE_ARMS=P,T COMPARE_TRIALS=10 COMPARE_CONC=10 npm run eval:compare   # on Haiku, no key
COMPARE_DRIVER=gemini-api COMPARE_TRIALS=1 COMPARE_ONLY=l-due-date npm run eval:compare   # a smoke run
```

Env: `COMPARE_DRIVER` (agy, claude or gemini-api), `COMPARE_MODEL`, `COMPARE_JUDGE`, `COMPARE_ARMS`,
`COMPARE_ONLY` (ids or families), `COMPARE_TRIALS` (default 20 for join, history, forum-change and
both memory families, 10 for the rest), `COMPARE_CONC`, `COMPARE_PRICE` ("in,out" $/MTok when the
model is not in the table), `COMPARE_OUT`. Rows go to `rows.jsonl` as they finish and a cut-off
round resumes from it; `node evals/compare/run.mjs runner --report` redraws `report.md`.

With the claude driver, Claude Code itself hands the model each server's instructions, cut where a
real session cuts them. Every tool is loaded from the start, which is the kindest setting for an arm
with many tools; `COMPARE_DEFER=1` keeps ToolSearch, so tools are looked up by name first, as in a
real Claude Code session. For arm N, set `COMPARE_PASS_NEXT=<checkout>` for the build and the run.

`COMPARE_FIXTURES=<folder>` builds or reads the fixtures somewhere else. `COMPARE_ED_CORE=<path to
src/core.ts of an edstem-cli checkout>` syncs them with an Ed client that is not on npm yet, for a
change here that needs a field it adds.

Per run the rows record the outcome, tool calls, input and output tokens, wall time and list-price
cost, for the graded session and for all sessions.
