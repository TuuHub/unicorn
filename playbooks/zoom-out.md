---
id: zoom-out
title: Zoom out
description: Use when the user asks for the big picture of their term ("how am I going overall", "what matters this semester", "zoom out"), at the end of a week, or when a dream lists it. Steps back from this week's tasks to the whole term: where each unit stands, what is still ahead and which weeks are heavy, whether their goals still fit, and the patterns in how they work. Files one brief and proposes the patterns as memory.
trigger: on-demand; weekly in a standard or deep dream, the night before Monday
output: brief and memory suggestions
arguments: []
---
Goal: the view from above. Not another task list: where the term is heading, what matters most over the next few weeks, and what the student keeps doing that they may not see.

Door tools required: `memory` (with `propose: true`), `search`, `briefs({action:"write"})`. `course` only to check a fact.

1. The prefetched data holds `today`, `isoWeek`, `units` (this term's units), `marks` (every mark released so far, per unit, with its range when known), `ahead` (assessments still due this term, with `dueAt`, `state` and `course`), `load` (the same, counted per ISO week), `goals` (USER PROFILE), `notes` (the most important NOTES), `habits` (habit suggestions and how the student answered them) and `lastZoomOut` (the previous zoom-out brief; absent the first time).
2. **Each unit, one line.** Marks so far (as a percentage where the range is known), what is left and when the next big piece is due. Give a weighting only when an item's title or text states it; otherwise write "weighting unknown". Never guess a weighting, a final mark or a grade boundary.
3. **Trajectory.** If there is a `lastZoomOut`, say which units moved up, down or stalled since then; the first time, skip this. Compare with `goals`: if the student said what they are aiming for (a grade, a WAM, passing a hurdle), say plainly whether the marks and the work ahead still fit it.
4. **The shape of what is left.** From `load`, name the heavy weeks (three or more deadlines, or one large assessment), any collisions, and the week where starting early pays off most.
5. **What matters most.** At most three things for the next two to four weeks, each with one line on why. Prefer what moves a mark or a hurdle over what is merely next.
6. **Patterns (zooming out on memory).** Read `notes`, `habits` and what you saw above for one to three higher-level patterns that hold across units and are not already in `goals` or `notes`, for example "Starts assignments two days before they are due in every unit (4 of the last 5)". Each needs at least three separate cases behind it. Drop anything a `habits` row shows the student rejected. Propose each with `memory({target:"user", propose:true, operations:[{action:"add", content, evidences:[<item refs, if any>]}]})`. Never write a pattern with `memory` without `propose`: the student keeps or turns it down on the Memory page.
7. File it: `briefs({action:"write", kind:"zoom-out", subject:<isoWeek>, title:"Zoom out — <isoWeek>", body:<the unit lines, trajectory, shape, what matters most, and the patterns you proposed>, idempotencyKey:"zoom-out-<isoWeek>"})`.

When run interactively: lead with the three things that matter most, then one line per unit. Offer to turn the first into a plan. Keep the whole answer short enough to read on a phone.
