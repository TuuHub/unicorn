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
| F | B plus a `changes` tool: raw snapshots of each source through its own core, daily at 09:00 and on every call, diffed by stable id and content hash, and a short skill text. No unicorn |
| G | unicorn reduced to its senses (`now`, `changes`, `dossier`, `file`) on the same fixture databases as C, plus the client's own notes as in B and a short goal-oriented skill text |

Same model, same client loop and the same base prompt in every arm. unicorn has no OnTrack
plugin, so scenarios that need OnTrack are tagged and every family score is also given without them.

## Families

`scenarios.ts` holds 28 scenarios in nine families: lookup, join, history, forum-change, memory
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
COMPARE_DRIVER=gemini-api COMPARE_TRIALS=1 COMPARE_ONLY=l-due-date npm run eval:compare   # a smoke run
```

Env: `COMPARE_DRIVER` (agy or gemini-api), `COMPARE_MODEL`, `COMPARE_JUDGE`, `COMPARE_ARMS`,
`COMPARE_ONLY` (ids or families), `COMPARE_TRIALS` (default 20 for join, history, forum-change and
both memory families, 10 for the rest), `COMPARE_CONC`, `COMPARE_PRICE` ("in,out" $/MTok when the
model is not in the table), `COMPARE_OUT`. Rows go to `rows.jsonl` as they finish and a cut-off
round resumes from it; `node evals/compare/run.mjs runner --report` redraws `report.md`.

Per run the rows record the outcome, tool calls, input and output tokens, wall time and list-price
cost, for the graded session and for all sessions.
