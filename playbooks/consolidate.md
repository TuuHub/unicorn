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

1. The prefetched data holds a `summary`, live `entries`, this term's units (`term`), entries whose
   evidence changed (`stale`), follow-ups past their date (`expired`), look-alike groups
   (`clusters` + `clusterDetails`), entries for ended units (`endedUnits`), and old low-importance
   unused entries (`unusedLowImportance`).
2. **Stale first.** For each entry in `stale`, check what changed (`course({code})` or the item
   itself). Use `supersede` when a fact changed meaningfully (preserves bi-temporal history),
   `patch` for minor fixes, `confirm` if it still holds, or `remove` if obsolete.
3. **Expired follow-ups.** Remove the ones that are clearly over. If you cannot tell, keep the
   entry and ask the user in one line at the end.
4. **Duplicates.** For each cluster in `clusterDetails`, use a `merge` operation (`{action:"merge",
   id, drop_ids, content}`) inside `memory` to fold the duplicates into one clean entry in a single
   atomic step (preserving evidence/tags).
5. **Ended units.** Entries in `endedUnits` are history. Remove them unless they say something
   about the user that outlasts the unit (a preference, a strength); move those to `user`.
6. **Importance & tags.** Re-rate entries whose importance no longer fits: 5 only for what must
   never be forgotten (exam rules, accessibility needs — pinned in every snapshot), 1–2 for trivia.
   Entries in `unusedLowImportance` can go. Add bilingual `tags` where helpful for cross-lingual
   recall.
7. Make all edits for one store in one `memory` call (up to 100 operations) with `reason:
   "consolidate"`, so the user can undo the whole tidy-up in the panel at once.
8. File a short brief: `write_brief({kind:"memory", subject:<today>, title:"Memory tidied",
   body:<counts: merged, superseded, retired, confirmed, re-rated; and any question for the user>,
   idempotencyKey:"consolidate-<today>"})`.
