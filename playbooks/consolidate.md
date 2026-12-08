---
id: consolidate
title: Consolidate memory
description: Use when NOTES has grown past about 40 entries, when the user asks to tidy up memory, or at the start of a new term. Merges duplicates, retires finished follow-ups and units that ended, re-checks entries marked MAY BE STALE, and re-rates importance, so retrieval keeps surfacing what matters.
trigger: on-demand
output: memory edits and a one-paragraph brief
arguments: []
---
Goal: leave memory smaller and truer than you found it, without losing anything the user would miss.

Door tools required: `memory`, `memory_search`, `course`, `write_brief`.

1. The prefetched data holds every live entry with its id, unit, importance, expiry, evidence and
   last use (`entries`), the units this term (`term`), entries whose evidence changed (`stale`),
   follow-ups past their date (`expired`), and groups of entries that look alike (`clusters`).
2. **Stale first.** For each entry in `stale`, look at what changed (`course({code})` or the item
   itself). Patch the entry to the new truth, `confirm` it if it still holds, or remove it.
3. **Expired follow-ups.** Remove the ones that are clearly over. If you cannot tell, keep the
   entry and ask the user in one line at the end.
4. **Duplicates.** For each cluster, keep the clearest entry, patch it to carry anything the others
   add, and remove the others in the same `memory` call.
5. **Ended units.** Entries about a unit that is not in `term` are history. Remove them unless they
   say something about the user that outlasts the unit (a preference, a strength); move those to
   `user` with their unit named.
6. **Importance.** Re-rate entries whose importance no longer fits: 5 only for what must never be
   forgotten (exam rules, accessibility needs), 1–2 for trivia. Entries that were never used in a
   month and rate 1–2 can go.
7. Make all edits for one store in one `memory` call with a short `reason` ("consolidate"), so
   the user can undo the whole tidy-up in the panel at once.
8. File a short brief: `write_brief({kind:"memory", subject:<today>, title:"Memory tidied",
   body:<counts: merged, retired, confirmed, re-rated; and any question for the user>})`.
