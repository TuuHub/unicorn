---
id: weekly-plan
title: Weekly plan
description: Use when the user wants their week planned across every course, or to run the unicorn weekly-plan routine. Builds a 7-day checklist from due dates and course buckets, saves it as a plan, and files it as a brief.
trigger: on-demand; routine Monday 07:30 local time
output: brief
arguments: []
---
Goal: a day-by-day checklist for the next 7 days across every course, saved as a plan and a brief.

Door tools required: `upcoming`, `course`, `life`, `plan`, `briefs({action:"write"})`. Source MCPs (Ed, Moodle,
canvas-mcp, Gmail), if mounted in this session, are optional enrichment only — use them to double-check
a deadline or skim a spec, but this procedure must complete using door tools alone if none are mounted
or a call fails.

Respect every line `run_playbook` returned under `corrections` — they are the user's own verbatim
`memory({rule})` notes and override the defaults below (for example "no work on Sundays").

1. If `run_playbook` already provided prefetched `isoWeek`, `upcoming`, `courses`, and `plan`, use them
   directly instead of re-calling `upcoming` or `plan`. Otherwise call `upcoming({ days: 14 })` once —
   it covers both the next 7 days and the 8-14 day lookahead for multi-day assignments that should start
   this week.
2. For each course code you see, call `course({ code })` for the full bucket view: submission state,
   the staff answers on that assignment's thread, and general-bucket notices. This catches anything
   `upcoming` did not carry, such as a spec change flagged in a thread.
3. Call `course({code:"life"})` once for non-course deadlines (club events, admin dates) that belong in the week.
4. If a source MCP for a course is mounted, you may cross-check its spec or latest staff post there —
   never required, never blocking.
5. Rank everything by due date, then by effort: a report or project outranks a five-minute quiz due the
   same day.
6. Lay out a checklist for each of the next 7 days, dated explicitly (for example "Mon 29 Sep"). Put
   multi-day work on the earlier days, not the day before it is due. Use GitHub task syntax for every
   actionable line, for example `- [ ] FIT3175: draft intro (Assignment 2)`.
   Before you write a day, check `profile` (the USER PROFILE run_playbook returned): on a day they work
   a shift or said they are busy, write "Work — no study" and put no task there, including Saturdays and
   today if today is one. Move that work to the days before. A plan that schedules study on a shift day
   is wrong even when the deadline is tight; say so under "Needs your input" instead.
7. If two deadlines collide on the same day, or an item's state is unknown and nothing you called
   explains it, add it under a "Needs your input" heading and ask at most one clarifying question about
   the single most important ambiguity. Do not let it block the rest of the plan.
8. Save the checklist with `plan({ kind: "weekly", subject: "<ISO week, e.g. 2026-W39>", content:
   "<the full markdown checklist>" })`. Use the prefetched `isoWeek` (or compute it from the date the
   playbook runs).
9. Write `briefs({action:"write", kind: "weekly-plan", subject: "<same ISO week>", title: "Weekly plan — <ISO
   week>", body: "<the checklist markdown>", idempotencyKey: "<same ISO week>" })`. The idempotency key
   is the ISO week, so running this playbook twice in the same week never creates a duplicate — a
   repeated key is a no-op on the server, so make the call regardless of whether you think it is a
   repeat.
10. If nothing is due in the next 14 days and there is nothing to ask about, still call `plan` and
    `briefs({action:"write"})` with a plan that plainly says "Nothing due this week." Do not invent filler, and do not
    skip either call just because the week is quiet — a client reading `plan` needs a real row, not
    silence.

When run interactively: tell the user the ISO week the plan covers, how many items are on it, and read
out the "Needs your input" section if one exists.
