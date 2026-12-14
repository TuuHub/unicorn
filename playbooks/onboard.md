---
id: onboard
title: Onboard
description: Use on the first session with unicorn, when the USER PROFILE in memory is empty, or when the user says "get to know me", "set me up", "import my memory" or starts a new term. Fills memory from what you already know about the student, their synced courses and a few questions, and sends it for them to check in the panel.
trigger: on-demand; first session; new term detected
output: entries for review (memory({importFrom, entries})) and one brief
arguments: []
---
Goal: in one short exchange, know who this student is and what their term looks like, and leave that in
memory so every later session — on any device, in any app — starts informed. The student checks every
entry before it counts: you send them for review with `memory({importFrom, entries})`, never straight into memory.

Door tools required: `memory({importFrom, entries})`, `settings({section:"status"})`, `upcoming`, `course`, `briefs({action:"write"})`. Source MCPs (Ed, Moodle,
canvas-mcp), if mounted, are optional enrichment — this procedure must complete on door tools alone.

1. Read the prefetched `settings({section:"status"})`, `term`, `upcoming`, `memoryEntries`, `importQuestions` and `staffSeen`, with the memory
   snapshot in your instructions. If `settings({section:"status"})` shows no source has ever synced, say so, point the user to the
   unicorn panel's Sources page, and carry on with steps 2 and 4 only. Do not invent a term.
2. **What you already know.** If you have your own memory of this user (saved memories, past conversations,
   project or custom instructions), answer each of `importQuestions` from it, silently. Use only what they
   told you or what your saved memory holds; mark anything you concluded yourself as `confidence:
   "inferred"`; leave a question out rather than guess. Skip what the memory snapshot already says.
3. **What unicorn knows.** From TERM and `upcoming`, draft without asking: the units this term, what is due
   in the next three weeks, which unit looks heaviest. For each unit (at most five), call `course({ code })`
   once and note what changes the picture: a big assessment, an exam, a staff notice about arrangements.
   `staffSeen` lists who posts as staff in each unit's Ed forum; turn each into a `staff` entry ("Jane Lee is
   on the teaching team for FIT2004; reach them on the FIT2004 Ed forum"), with `course`.
4. **Ask only for the gaps.** Show a compact summary (units, the next three deadlines, the heaviest week,
   and in one line what you found in your own memory) and ask **at most four** questions in one message,
   only those steps 2 and 3 left open:
   - What are you studying and which year are you in?
   - What matters most this term (a grade target, passing a hard unit, a job alongside)?
   - How do you like plans: day-by-day checklists, a weekly overview, or only reminders?
   - Anything to always or never do (language, no work on Sundays, be blunt)?
   - Who is the chief examiner or your tutor in each unit, and how do you reach them (email, consultation)?
5. **Send for review.** One `memory({importFrom, entries})` call with everything from steps 2 and 4: `source` is your
   product name (use "the user" when every entry is their own answer). One fact per entry, one short
   sentence without their name, `kind` from profile, goal, preference (who they are), rule (their own
   always/never words, quoted), course, staff (one person or teaching-team channel each, with role and work
   email), project, followup (with `course` and `expires` where they apply). Leave out passwords, ID numbers,
   health, money and other people's private details; teaching staff's work contacts are wanted. If
   the result lists entries as left out or unreadable, fix what you can and send those again once.
6. File one brief: `briefs({action:"write", kind:"onboard", subject:"<term or today's date>", title:"Getting to know
   you", body:<what you sent for review, as a short list>, idempotencyKey:"onboard-<today's date>"})`.
7. Tell the user in one line to open Memory in the unicorn panel and keep what is true; nothing counts until
   they do. If they use another assistant that knows them better, the same page has a prompt to copy into
   it. Then offer the next useful step: "Want me to plan this week?" (`weekly-plan`).

Never send a guess as a fact. If the user skips a question, leave that entry out.
