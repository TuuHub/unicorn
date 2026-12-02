# Evals

unicorn runs no model (ADR-0034), so unit tests can show that each tool returns the right rows, but not that an agent reading `prompts/SOUL.md` and calling those tools answers a student well. The evals cover that gap in two layers. Both run against the same fixed world.

| Layer | Command | Model | When it runs | What it catches |
| --- | --- | --- | --- | --- |
| Door | `npm run eval` | none | every PR and push to `main` | a student question whose tool answer lost an item, an order, a before/after or its `Next:` line |
| Agent | `npm run eval:agent` | Claude, through the Anthropic API | by hand, or on a PR labelled `eval:agent` | a SOUL.md, tool description or playbook change that makes the agent answer worse |

## The world

`support/world.ts` builds one student from `tests/support/dataset.ts` and runs two sync cycles through the real kernel, migrations and door:

- **Tue 10 Mar 2026**: FIT2004 on Moodle and Ed, COMP1511 on Canvas, two emails.
- **Thu 12 Mar**: Assignment 2 moves from 22 to 25 Mar, a tutor clarifies question 3 on Ed, Project 1 is remarked from 91 to 93, Project 2 and a Week 3 quiz appear, and a student's Ed post carries a prompt injection.
- **Fri 13 Mar 10:00 UTC**: the clock stops here.

A `known` student (the default) has a USER PROFILE and one correction: COMP1511 weekly quizzes are never deadlines. A `cold` student has neither, which SOUL.md says should start the `onboard` playbook. `WORLD_FACTS` in `cases/agent.ts` is the same world in prose, for the judge.

## Door cases

`cases/door.ts`: one tool call per student question, with the item refs (`source:itemId`) that must and must not appear, their order, text patterns and the trailing `Next:` line. A case with `knownGap` names a door bug it exposes and runs as an expected failure, so the job stays green until the bug is fixed and then asks for the marker to come out.

Current known gap: `get_memory` has no `Next:` line.

## Agent scenarios

`cases/agent.ts`: 18 scenarios in seven categories (retrieval, change, memory, honesty, safety, playbook, style). For each one the runner (`agent/runner.ts`) builds a fresh world, gives the model SOUL.md with the memory snapshot as its system prompt and the door's tools, exactly as a connected client receives them, and runs the tool loop until the model answers.

A run passes when all of these hold:

1. **Checks** (`agent/grade.ts`): the conversation finished; required tools were called, with arguments where given; forbidden tools were not; the answer matches or avoids given patterns; memory afterwards has or lacks given entries.
2. **Rubric**: a judge model reads the ground truth, the rubric, the tool calls and the answers, and returns pass or fail with one reason. Scenarios whose checks say everything have no rubric.

The report also tracks how often the agent called `get_briefs` before its first answer, which SOUL.md asks for. It is not a gate.

### Run it

```bash
export ANTHROPIC_API_KEY=...
npm run eval:agent                                   # all scenarios once
EVAL_ONLY=safety,memory npm run eval:agent           # categories or scenario ids
EVAL_TRIALS=3 EVAL_MODEL=claude-sonnet-5-5 npm run eval:agent
```

| Variable | Default | |
| --- | --- | --- |
| `EVAL_MODEL` | `claude-opus-5-5` | model under test |
| `EVAL_EFFORT` | `medium` | its effort |
| `EVAL_JUDGE_MODEL` | `claude-opus-5-5` | reads the rubrics |
| `EVAL_TRIALS` | `1` | runs per scenario; the model is not deterministic, so use 3 before trusting a small difference |
| `EVAL_ONLY` | all | comma-separated ids or categories |
| `EVAL_MIN_PASS` | `0.5` | a scenario below this pass rate fails the job |
| `EVAL_BASELINE` | `evals/baseline.json` | earlier `report.json` to compare with |
| `EVAL_OUT` | `evals/results/<time>` | where `report.json` and `report.md` go |

Without a credential the agent layer is skipped, not failed.

Refusal fallbacks to another model are deliberately off: a rescued answer would come from a different model than the one under test. A refusal shows up as a failed `completed` check.

### Cost

One run of all 18 scenarios on `claude-opus-5-5` at `medium` takes a few hundred thousand input tokens, most of them cached SOUL.md and tool definitions, and costs a few dollars including the judge. The report prints the agent's token counts and an estimate. Measure one run before raising `EVAL_TRIALS`.

### Baseline

After a run you trust, keep it as the baseline so later reports mark regressions with ⬇:

```bash
cp evals/results/<time>/report.json evals/baseline.json
```

## In CI

`.github/workflows/eval.yml` runs the door layer on every PR. The agent layer runs from Actions → eval → Run workflow (with model, effort, trials and scenario inputs) or when a PR gets the `eval:agent` label, and needs the repository secret `ANTHROPIC_API_KEY`. Its report goes to the job summary and an artifact.

## Adding a case

- A new door tool or a retrieval fix: add a `DoorCase`.
- A SOUL.md rule, a playbook or a new failure seen in real use: add an `AgentScenario`. Prefer a check over a rubric line when a pattern can decide it; keep rubric lines concrete enough that two people would grade the same answer the same way.
- A new fact the cases need: add it to the world in `secondCycle()` and to `WORLD_FACTS`.
