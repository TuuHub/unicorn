---
id: catch-up
title: Catch up
description: Use when the user has been away (sick, travelling, busy with another unit) and asks what they missed, or says "catch me up". Summarises every change since a date across all units, ranks what needs action, and proposes a recovery plan.
trigger: on-demand
output: brief and, if accepted, a weekly plan
arguments:
  - name: since
    description: Optional ISO date the user was away from (e.g. "2026-10-28"). Omit to start from the last catch-up or the last 14 days.
    required: false
---
Goal: turn a pile of missed changes into "here is what matters, in order, and a plan to get back on track".

Door tools required: `changes_since`, `upcoming`, `course`, `memory({})`, `memory`, `briefs({action:"write"})`,
`plan`. Source MCPs, if mounted, are optional enrichment for reading a missed announcement in full.

1. Use the prefetched `events` (changes since `since`), `overdue`, and `upcoming` items directly instead of
   re-calling `changes_since` or `upcoming`. Only page further if `hasMore` is true — call
   `changes_since({ cursor: nextCursor, limit: 300, since })` whenever `since` is an ISO timestamp (omit
   `since` if it starts with `"cursor "`) so the date filter is preserved across pages — or if running
   standalone or the user gave a different date than `since`.
2. Bucket every event into exactly one of:
   - **Act now** — a deadline missed or within 72 hours, a grade that needs a response, a staff notice that
     changes an assessment (new due date, new requirement, extension policy).
   - **Read soon** — staff answers on threads in an assessment bucket the user has work in, new lecture
     material for an upcoming assessment.
   - **Background** — everything else (student questions, minor edits, life items).
3. Keep the answer short enough to read in one glance, about 150 words. **Act now**: at most five lines,
   one per item: what changed, the unit, the deadline in the user's timezone and weekday, and the link.
   **Read soon**: one line per unit. **Background**: one line of counts per unit, never the items.
   If a card already shows the items (the client rendered `changes_since` or `upcoming` as a widget),
   do not list them again: say what matters in them.
4. If anything is overdue, say so plainly first, and suggest the concrete next step (ask for special
   consideration, email the unit's staff) — never draft a fake reason for them.
5. Offer a recovery plan for the next 7 days in one sentence; do not draft it until the user says yes.
   If accepted, save it with `plan({kind:"weekly", subject:<ISO week>, content:...})` using `- [ ]`
   lines, respecting CORRECTIONS (e.g. no-Sunday rules).
6. File the summary: `briefs({action:"write", kind:"catch-up", subject:<since>, title:"While you were away",
   body:..., idempotencyKey:"catch-up-<since>-<nextCursor>"})`, and end the body with `cursor: <nextCursor>`.
   Do this quietly: no need to tell the user, and never list stale notes or ISO-week details in the reply.
7. Only if the user committed to a follow-up, add one dated entry to `notes` with `memory` naming it.
