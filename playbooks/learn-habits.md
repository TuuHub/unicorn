---
id: learn-habits
title: Learn habits
description: Use when a brief or the user asks you to learn from how they work, or every week or two. Reads what the user did in the panel (deadlines they hid or marked done, plan tasks they ticked and when, suggestions they accepted or turned down), finds habits that repeat, and proposes each one for the user to accept. Nothing reaches memory without their yes.
trigger: on-demand; suggested weekly
output: proposals in the user's suggestions inbox
arguments: []
---
Goal: notice what the user keeps doing, say it as one plain sentence, and let them decide whether it is true.

Door tools required: `memory` (with `propose: true`), `memory_search`.

1. The prefetched data holds `actions` (the user's own panel actions for the last 60 days, oldest
   first, each with what they acted on), `suggestions` (every habit already proposed, with its
   status), `entries` (live USER PROFILE, CORRECTIONS and NOTES), and `timeZone`.
2. Look for things that repeat at least three times and have no counter-example: the same kind of
   item hidden or marked done, work always done at the same time of day or week, plans started
   late or early relative to the due date, one unit always handled first. unicorn already counts
   the simplest ones (hidden lookalike deadlines, items handed in outside the LMS, the time plan
   tasks get ticked); those appear in `suggestions` and need nothing from you.
3. Drop anything already in `entries`, and anything whose sentence matches a `suggestions` row of
   any status. A rejected suggestion means the user said it is not true: do not rephrase it and try
   again.
4. Write each habit as one sentence in the user's own terms, with the count that backs it, e.g.
   "Starts assignment plans about four days before the due date (5 of the last 6)." Put who they are
   and how they work in `user`, standing rules about what to show or skip in `corrections`, and
   anything tied to one unit in `notes` with its `course`.
5. Propose them, one `memory` call per target: `memory({target, propose: true, operations: [{action:
   "add", content, evidences: [<up to 8 "source:item_id" refs from the actions>]}]})`. Never write a
   habit with `memory` without `propose`.
6. Tell the user in one line how many you proposed and that they can answer them on the Memory page.
   If nothing repeats clearly enough, say so and propose nothing.
