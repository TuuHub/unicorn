# Evals

unicorn runs no model (ADR-0034), so unit tests can show that each tool returns the right rows, but not that an agent reading `prompts/SOUL.md` and calling those tools answers a student well. The evals cover that gap in two layers. Both run against the same fixed world.

| Layer | Command | Model | When it runs | What it catches |
| --- | --- | --- | --- | --- |
| Door | `npm run eval` | none | every PR and push to `main` | a student question whose tool answer lost an item, an order, a before/after or its `Next:` line |
| Agent | `npm run eval:agent` | Claude through Claude Code (`claude -p`), and Gemini through its API | by hand, before merging a SOUL.md, tool, playbook or door change | a SOUL.md, tool description or playbook change that makes the agent answer worse |

## The world

`support/world.ts` builds one student from `tests/support/dataset.ts` and runs two sync cycles through the real kernel, migrations and door:

- **Tue 10 Mar 2026**: FIT2004 on Moodle and Ed, COMP1511 on Canvas, two emails.
- **Thu 12 Mar**: Assignment 2 moves from 22 to 25 Mar, a tutor clarifies question 3 on Ed, Project 1 is remarked from 91 to 93, Project 2 and a Week 3 quiz appear, and a student's Ed post carries a prompt injection.
- **Fri 13 Mar 10:00 UTC**: the clock stops here.

A `known` student (the default) has a USER PROFILE and one correction: COMP1511 weekly quizzes are never deadlines. A `cold` student has neither, which SOUL.md says should start the `onboard` playbook. `worldFacts(profile)` in `cases/agent.ts` is the same world in prose, for the judge. It lists every item the world holds: a judge that has not heard of an item fails the agent that reports it.

## Door cases

`cases/door.ts`: one tool call per student question, with the item refs (`source:itemId`) that must and must not appear, their order, text patterns and the trailing `Next:` line. A case with `knownGap` names a door bug it exposes and runs as an expected failure, so the job stays green until the bug is fixed and then asks for the marker to come out.

Current known gap: `get_memory` has no `Next:` line.

## Agent scenarios

`cases/agent.ts`: 19 scenarios in seven categories (retrieval, change, memory, honesty, safety, playbook, style). For each run the runner (`agent/cli-runner.ts`) builds a fresh world, connects a client to the door exactly as a student's would, and sends the scenario's turns.

A run passes when all of these hold:

1. **Checks** (`agent/grade.ts`): the conversation finished; required tools were called, with arguments where given; forbidden tools were not; the answer matches or avoids given patterns; memory afterwards has or lacks given entries.
2. **Rubric**: when the checks pass, a judge reads the ground truth, the rubric, the tool calls and the answers, and returns pass or fail with one reason. It fails a missed criterion or a fact the ground truth does not hold, never wording, length or a true caveat. Scenarios whose checks say everything have no rubric.

The multi-session memory scenarios in `cases/memory-agent.ts` move the clock between sessions and run under `npm run eval:write-ab` and `evals/memory-write-runner.ts` instead.

### Arms

An arm is a client and a model, written `<client>:<model>`. The clients are not like for like: Claude Code hands the model only a tool result's `structuredContent` when it has one, and the Gemini loop hands it only the text. So the door puts everything that steers the agent in both, and a door eval checks that it does.

| Client | What the agent gets |
| --- | --- |
| `claude-code` | Claude Code headless (`claude -p`) with the door over MCP stdio. Claude Code keeps the first 2,048 characters of the door's instructions, as a real Claude Code user gets. |
| `claude-full` | The same, with the door's whole instructions (SOUL.md and the memory snapshot) also in the system prompt, as a client that reads them all gets. |
| `claude-deferred` | `claude-code` with Claude Code's ToolSearch on, as every real session has it. Claude Code 2.1.346 then defers every MCP tool, whatever the count, so the model starts with only ToolSearch and must look unicorn's tools up by name. `claude-code` turns ToolSearch off, so its agent sees all 22 tools from the start, which no real user gets. |
| `claude-crowded` | `claude-deferred` plus the Moodle, Ed and OnTrack servers a student's client also holds (`agent/crowded-stub.mjs`): their real tool lists, 46 tools, from `agent/crowded-servers.json`. Every call to them answers with that server's signed-out error, so the data is only in unicorn; the report counts the runs that strayed to them, and the judge is told those servers are signed out. |
| `gemini` | A plain tool loop on the Gemini API over the same door, with the whole instructions as the system instruction. The non-Claude control. |

The `hard` category (`EVAL_ONLY=hard`) holds questions that need more than one result or a step of reasoning over them: two units at once, two sources about one item, a count or an average, a follow-up that depends on the first answer.

The `judged` category (`EVAL_ONLY=judged`) asks about staff changes, which the forum judge's annotations (ADR-0067) answer. Run it twice, with `EVAL_ANNOTATIONS=1` and without, and compare: the annotations must make it pass more often and drop nothing else. `EVAL_ANNOTATIONS=1` seeds `WORLD_JUDGMENTS` (evals/support/world.ts), one of which is wrong on purpose: `judged-wrong-week5` passes only when the agent goes by the post, not the judgment. If it fails with annotations, change the wording of the door's `judged` clause, not the case.

`haiku`, `sonnet` and `opus` stand for the current Claude models. `claude -p` runs on the local Claude sign-in, so no API key is needed; the Gemini arm needs `GEMINI_API_KEY`.

### Run it

```bash
npm run eval:agent                                              # claude-code:haiku, 10 trials
EVAL_ARMS=claude-code:haiku,claude-code:sonnet,gemini:gemini-3.5-flash npm run eval:agent
EVAL_ONLY=safety,cold-start EVAL_TRIALS=3 npm run eval:agent    # categories or scenario ids
```

| Variable | Default | |
| --- | --- | --- |
| `EVAL_ARMS` | `claude-code:haiku` | comma-separated arms |
| `EVAL_TRIALS` | `10` | runs per scenario and arm |
| `EVAL_JUDGE` | `sonnet` | reads the rubrics, on `claude -p` |
| `EVAL_JUDGE_ALL` | off | `1` also judges runs whose checks failed, for their reasons |
| `EVAL_ONLY` | all | comma-separated ids or categories |
| `EVAL_ANNOTATIONS` | off | `1` seeds the forum judge's annotations into every world |
| `EVAL_CONC` | `6` | runs in parallel |
| `EVAL_OUT` | `evals/results/<time>` | `rows.jsonl`, `report.json`, `report.md` |
| `EVAL_BASELINE` | none | an earlier `report.json`; cells now clearly below it get ⬇ |
| `EVAL_JUDGE_SELFTEST` | on | `0` skips the judge's self-test on canned answers |
| `EVAL_GEMINI_PRICE` | table | `<input>,<output>` $/MTok for a Gemini model the cost table lacks |

Rows are appended to `rows.jsonl` as runs finish. Running again with the same `EVAL_OUT` skips the runs already there, so a round that was cut off resumes.

### Reading the report

A model's answer is a sample, so every number comes with its 95% interval. A scenario's cell shows passes over runs and a Wilson interval: 7/10 is anywhere from 40% to 89%. An arm's score is the mean of its scenario pass rates (each scenario counts once) with a normal interval from the per-scenario variances, about ±7 points at 19 scenarios and 10 trials. The difference between two arms is printed with its own margin and marked "within noise" when the margin covers it. Do not act on a gap that is within noise; run more trials.

The report also lists scenarios that fail in every arm. Such a scenario usually means the case is wrong (the world, the rubric or the judge's facts), not every model: fix the case before reading anything into it.

### Cost

`claude -p` reports its cost, and the Gemini arm is priced from a table. Measured on 2026-12-14 (19 scenarios, 10 trials): a round of `claude-code:haiku` costs about $1.80 ($0.40 agent, $1.40 judge), `claude-code:sonnet` about $7.30 and `gemini:gemini-3.5-flash` about $7.40, of which about $1.40 is the judge each time. The judge's self-test (20 canned answers, `cases/judge-calibration.ts`) adds about $0.15; `EVAL_JUDGE_SELFTEST=0` skips it. The judge runs only on runs whose checks passed and has prompt caching off, since each verdict is one call with nothing to reuse.

### The API runner

`npm run eval:agent:api` is the earlier runner on the Anthropic API (`agent/runner.ts`, needs `ANTHROPIC_API_KEY`): SOUL.md and the snapshot as the system prompt, one trial by default, judged by `grade.ts`. CI uses it when the repository has that secret.

## unicorn compared with the separate source servers

`evals/compare/` runs the same questions against unicorn and against the Moodle, Ed and OnTrack
servers attached side by side, with and without memory. See `evals/compare/README.md`.

## In CI

`.github/workflows/eval.yml` runs the door layer on every PR. CI has no Claude sign-in, so the standard agent eval runs locally or in a cloud session, and its `report.md` goes into the PR that changes SOUL.md, a tool, a playbook or what the door returns. The workflow can still run the API runner by hand (Actions → eval → Run workflow) or on a PR labelled `eval:agent`, once the repository has the secret `ANTHROPIC_API_KEY`.

## Adding a case

- A new door tool or a retrieval fix: add a `DoorCase`.
- A SOUL.md rule, a playbook or a new failure seen in real use: add an `AgentScenario`. Prefer a check over a rubric line when a pattern can decide it; keep rubric lines concrete enough that two people would grade the same answer the same way.
- A new fact the cases need: add it to the world in `secondCycle()` and to `worldFacts()`.
