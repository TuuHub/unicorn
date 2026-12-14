---
id: dream
title: Dream
description: Use when a unicorn wake says it is time to dream, or the user asks you to tidy up and prepare things while they are away. Runs the housekeeping jobs unicorn picked for this run (tidy memory, catch up on changes, forum brief, plans for assignments and exams, the weekly plan, zoom out, habits) with nobody watching, then files one brief saying what changed.
trigger: woken by unicorn at the student's dream level; on-demand
output: whatever each job writes, plus one dream brief
arguments: []
---
Goal: the student wakes up to memory that is smaller and truer, briefs that are ready, and one short note saying what you did. Do only the jobs listed, and only what each one needs.

Door tools required: `run_playbook`, `briefs({action:"write"})`, and the tools each job's playbook names.

1. The prefetched data holds `dream`: the run's `id`, the `level`, and `jobs` in priority order (each with `name`, an optional `course`, and `why` unicorn picked it). If `dream` is missing there is nothing to do: say so and stop. Do not invent jobs.
2. In a run unicorn woke you for, nobody is watching. Never stop to ask the user anything; when a job's procedure says to ask, write the question into the dream brief instead. Never send anything outside unicorn.
3. For each job, in order: call `run_playbook({name:<job name>, course:<job course, if any>})` and follow the procedure it returns, using its prefetched data instead of fetching again. Keep each job to what its procedure asks; the student chose a level by how many tokens it may use.
4. **consolidate** in a dream makes only changes that are clearly safe: merge entries that say the same thing, confirm stale entries whose source still says the same, remove follow-ups that are clearly over. Leave anything you are unsure about as a question in the brief.
5. **catch-up** in a dream files its brief and stops: no recovery plan, and a memory note only for a new commitment the student made.
6. If a job fails or its data is empty, note it in one line and go on to the next. If the run is getting long, start no new job; the rest can wait for the next run.
7. Finish with `briefs({action:"write", kind:"dream", subject:<today>, title:"While you were away", body:<one line per job: what changed, with counts; then any questions for the student>, idempotencyKey:<dream id>})`. The idempotency key must be the run's `id` exactly: it is how unicorn knows the run finished.

When run interactively: tell the user in two or three lines what each job did, and read out any question.
