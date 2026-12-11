---
name: panel-design
description: Design or review a screen of the unicorn panel (web/) from the student's side. Use before changing any panel page or component, and to audit one against the six principles and the ink-on-white design language.
---

# unicorn panel design

The panel is where a student checks what unicorn and their agents know and did. They open it between classes, glance, act on one thing and leave. Design every screen for that visit: a tired reader, one pass, no manual.

This skill holds what is specific to unicorn. The general craft lives in the `better-*` skills; load the owning one when a question is about its domain:

| Question | Skill |
| --- | --- |
| Names, focus, keyboard, hit areas | `better-accessibility` |
| Grouping, alignment, disclosure | `better-layout` |
| Labels, errors, empty states, tone | `better-writing` |
| Type scale, numbers, truncation | `better-typography` |
| Semantic colour, contrast | `better-colors` |
| Radius, depth, icons, motion | `better-ui`, `apple-design`, `emil-design-eng` |
| A full review of one screen | `better-interface` |

## Work screen by screen, as the student

For each screen, before touching code, answer in writing:

1. **Why is the student here?** One sentence. "Did anything move since yesterday?" "Is my agent remembering the right things?"
2. **What do they do next?** The one action the screen exists for. It is the most visible control on the page.
3. **What would they misread?** Read every label, number and icon as someone who has never seen unicorn's code. A tool name, a store name, an unlabelled number or an icon whose meaning you only know from the source is a finding.

Then audit against the six principles below and fix the highest-impact findings first. Screenshot before and after (recipe at the end).

## The six principles, made concrete

### 1. Self-explanatory UI

The screen says what it is and what each thing does, in the student's words.

- Never show internals: tool names (`run_playbook`), store names (`CORRECTIONS`), env names (`MCP_TOKEN`), protocol words ("Door", "OAuth", "MCP endpoint") or milliseconds. Translate them ("Claude ran a playbook", "Rules", "Access token", "Server address"). Keep the raw value one step away, behind a Details toggle or a `title`, for debugging.
- Every number carries its unit or noun: "avg 80%", "3 due in 30 days", "17 entries". A bare `80%` or a column called `Changed · 7d` fails.
- Copy written for agents (playbook `description:` lines start "Use when…") never reaches the panel. Write a student-facing line instead (`PLAYBOOK_COPY` in `src/panel-api.ts`).

### 2. Signifiers

Anything clickable looks clickable before hover.

- A control has a shape (button, segmented control, filled field) or sits where controls always sit (row end, page header). Plain muted text is not a control. A question like "Still true?" needs buttons that answer it.
- Every icon has a name: `aria-label` plus a `<title>` tooltip on SVGs (`StatusRing`, `EventGlyph`), `title` on icon-only buttons.
- A whole-row click target also exposes a real link or button inside it, so the keyboard reaches it (`<tr onClick>` alone fails).
- A copy-prompt chip says where the prompt goes ("Ask your agent this in Claude or ChatGPT, or copy it").
- A row that opens something ends in a chevron (Units). A row whose menu is the page's main action keeps the menu in view, dimmed until the row has the pointer (`data-reveal="dim"` on Deadlines); hover-only (`data-reveal=""`) is for rare corrections.

### 3. Recognition rather than recall

Show the options; never make the student remember a name, a code or a place.

- Filters and destinations are visible segments or menus, not typed syntax.
- When the page counts something that needs attention ("2 to check"), the count is a button that takes them to it.
- Show who did it with the client's logo and name (`ClientBadge`), not an id.
- Prefer a choice of methods shown one at a time (Okta or session cookie) over every form at once.

### 4. Visibility of system status

The student always knows whether the data is fresh and whether their action took.

- Freshness is on every page: the sidebar's sync line ("Synced 21h ago", amber when hourly sync is off or the data is older than 6 hours, red when a source failed). Its tooltip names the cause; it links to Settings, where it is fixed.
- Every mutation is optimistic with a toast and Undo where it can be undone. Switches that only apply after Save say so ("You have unsaved changes", button reads "Saved" when clean).
- Failures are visible without filtering: a failed agent call reads "…, and it failed" in red, a failed sync stays on its own line, and the summary offers "Show them".
- Memory shows staleness where the fact is: what changed in the source, when, and two answers ("Still true", "Update").

### 5. Aesthetic and minimalist design

Ink on white (see "The visual system" below). Nothing on the page competes with the content.

- Every block has a visible container: a page's content sits on one white panel, each Overview widget is a grey frame holding a white inset. Only the page header sits loose on the page.
- Inside a panel, a section is a heading, a hairline and its content. Do not nest a frame in a panel or a card in an inset; group with space first, hairlines second.
- Lists step out by their hover padding (negative inline margin) so text aligns with the headings above.
- One quiet meta line per row, parts joined with "·". Monospace only for codes and commands, never for prose or relative times.
- Repetitive rows fold: a run of hourly syncs is one line ("Synced Ed and Moodle · 12 times since 12:31 am").
- Colour means state (danger, warning, success, new) and nothing else. No gradients, no tinted backgrounds, no accent hue: the accent is ink.
- One filled (ink) button per view, for the action the screen exists for. Everything else is a grey chip (`ui.btnSecondary`) or a ghost.

### 6. Progressive disclosure

Show the decision first; keep detail one step away, with a visible cue.

- Long feeds show the recent few and a "Show N older" button.
- Technical detail (tool names, timings) sits behind a Details toggle.
- Setup is numbered steps for the app the student picked, not every app at once. Secrets are hidden until "Show".
- Destructive actions take a second click on the same button ("Click again to disconnect").

## The visual system

Lucian's reference is canvasui.dev: pure neutrals, tight type, soft shadows, grey frames around white insets. He rejected warm paper ("too yellow") and a blue-violet gradient wash ("AI slop, not restrained"). Do not bring either back.

### Colour

One neutral ramp with no hue. White page and `#0a0a0a` ink in light; `#0a0a0a` page and `#fafafa` ink in dark. Greys for what is secondary (`fg2`, `muted`; `faint` is decoration only and fails contrast as text). Neutrals inside a surface are ink at low alpha (`control`, `controlHover`, `surface2`, `surface3`, `border`, `separator`). A colour lives in two files, `tokens.stylex.ts` (follows the system theme) and `themes.ts` (the Appearance setting); change both.

### Surfaces

| Surface | Token | Where | How |
| --- | --- | --- | --- |
| Panel | `colors.rail`, `colors.sheet` | The floating sidebar; one sheet per page for its content | `Shell`, `PageFrame` |
| Frame | `colors.frame` | An Overview widget: a grey tray with the title on it | `ui.frame`, with `PageFrame bare` |
| Inset | `colors.inset` | The white sheet inside a frame that holds the content | `ui.inset`, `widget.body` |
| Float | `colors.float` | Menus, dialogs, toasts, the drag chip | `ui.float` |

A panel is the page colour lifted by `colors.shadowPane`; it has no border of its own. Depth is shadow and the frame/inset pair, never a tinted fill.

### Shape

Radii are concentric: frame and panel `radii.xl` (18), inset `radii.lg` (12, the frame minus its 6px gap), controls `radii.md` (10: buttons, fields, nav items, segmented groups), segments and small buttons `radii.sm` (8), chips inside controls `radii.xs` (6).

### Page width

Every page starts at the same leading edge. `PageFrame` centres one 1280px column; a reading-width page (`wide={false}`) is a 984px column inside it, aligned to the start, so the title does not move sideways between pages.

### Type

Instrument Sans (self-hosted from `@fontsource-variable/instrument-sans`; Lucian found Geist plain) at three weights only: 400 for text, 500 for emphasis and controls, 600 for titles. Whole-pixel sizes only: 12 (meta), 13 (controls, secondary rows), 14 (body, nav, row titles), 15 (section titles), 28 (page title). Anything 15px or larger gets tight tracking: `-0.02em` at 15, `-0.04em` at 28. Body sits at `-0.006em`. Do not introduce in-between weights (450, 560) or half-pixel sizes.

### Overview and Customize

- A widget's heading is the name it has in Customize and in "Hidden widgets" (`WIDGETS` in `src/panel-board.ts`). One name per widget, everywhere.
- "Customize" is a labelled button in the page header. In Customize each frame grows a bar: its name is the drag handle (grip icon, grab cursor), then Compact / Narrow / Wide / Full (4, 5, 7 and 12 of 12 columns), Move earlier / later for the keyboard, and Hide. A line above the board says what to do and holds Reset, Cancel and Save layout. The widget under the bar is the real one, live and inert, so a size change shows its result at once; never clip, fade or mock a widget in Customize.
- Every widget is designed for each width it can get, not stretched. `web/src/lib/widget-fit.tsx` measures the widget's own width (so a phone or tablet column counts too) into a tier: `xs` under 400px, `s` under 560, `m` under 860, `l` from 860. Read it with `useFit()` (or `<FitSwitch>` in page.tsx). The pattern: `xs` stacks a row's details under its title, `s` is the plain list, `m` puts a second view beside the first (a strip, a second day, milestones), `l` changes the view to use the width (a week of columns, a column per unit, a day line). Measure with `offsetWidth`: a resized widget animates with a transform, which `getBoundingClientRect` would read.
- While a widget is dragged, the frame it will land on is outlined and a chip with the widget's name follows the pointer. Nothing is saved until "Save layout".
- The glance widgets (Clock, Semester week, Focus) are Compact and sit three to a row; Classes sits beside Calendar, Notes beside Units. Their shared styles live in `web/src/styles/glance.ts`.
- Semester week shows the whole semester as one bar: teaching weeks as segments, breaks and SWOT vac as dots, exams as outlined segments. Each value (week 1, teaching weeks, up to two breaks of one or two weeks, SWOT vac, exams) is the student's when they set it, otherwise worked out: from the imported timetable (`src/timetable.ts`, weeks with weekday classes; gaps are breaks), then from the Monday most of this term's Moodle units start on. The form only saves what the student changed, says where the rest came from, and "Use automatic dates" forgets all of it.
- Classes reads the imported timetable: an Allocate+ "Subscribe to your timetable" link (webcal or https, refetched twice a day by the cycle) or an .ics file. The link holds a private token: the server stores it and the panel only ever sees its host. Classes reads a day the way a student lives it: the time free between two classes, the walk when the next room is in another building and the gap is short, and on today a "Now" marker, on the class in progress (with the time left) or between two classes (with how long is free). Focus is a 25/50-minute timer kept in localStorage. Clock shows this device's time large (react-clock draws the dial, tinted in globals.css; no hand-drawn SVG) and the study zone's time under it when they differ.
- Widget options live behind a settings button in the widget's header (`WidgetSettings.tsx`: a Base UI popover of segmented choices and switches) and are saved per widget in `settings.overview_widgets.prefs` through `usePrefs`, so they follow the student between devices. Only values that differ from the defaults are stored. Notes is the shared notebook (ADR-0061): the widget captures a note in one line (Enter saves, "For my agent" leaves it as a message) and lists the latest few (a row is the heading plus "Waiting" or who replied and how long ago, never the note's text); the Notes page edits, searches and archives them and shows an agent's reply under the note. Agents read notes, so nothing on the page promises they are private. With a hook on Connect (step 4, ADR-0063), leaving a message wakes the agent; the line under the note says so before, and after says what happened, with a link to the run.
- A line that tells the student nothing is removed, not styled: no "updated 20 minutes ago", "None yet today", "Edited 2 hours ago", the device's zone when it is the study zone, or where the dates came from. Where it still matters (the timetable's source), it goes in the ⋯ menu.

## Drag and drop

Every drag in the panel goes through `web/src/lib/pointer-drag.ts` (Pointer Events, no library). Safari is the browser to design for: it cancels a pointer drag on any text selection, native HTML5 drag, iOS callout or page pan.

- A mouse lifts after a 4px pull, so a click is still a click. A finger lifts after a short hold, so a swipe still scrolls; while lifted the page does not pan and scrolls by itself near the top and bottom edge.
- Every drag has a way to do the same thing without dragging. A plan card opens its status menu on click or tap (and through its ⋯ button); a widget has Move earlier / later.
- The thing being dragged leaves a hole of its own size, and the column or frame under the pointer is outlined with a slot where it will land. Escape puts it back.

### Sign-in

The sign-in page (`layout: "door"` in `src/ui.ts`) is one frame with one subject. Lucian threw out every busier version ("a pile of components, no engineering beauty, no restraint"), so before adding anything here, take something away.

- **Frame.** A top bar (the unicorn mark and name on the left; Docs and GitHub with icons on the right) and a status line at the bottom (a live dot from the public `/health` and "Self-hosted" or the host's line on the left; the running build and its date in small mono on the right, from `CF_VERSION_METADATA` via `src/build-info.ts`). Both sit on the page's 28px margin. Nothing else is set straight on the page: no eyebrow, no captions, no MCP endpoint, no licence line, no background pattern.
- **Card.** The form is a white card (radius 18, hairline ring, one soft shadow) on neutral paper `#f6f6f6` (dark: `#131313` on `#0a0a0a`): 26/30 heading "Sign in to Unicorn" (the name is capitalised in prose; the wordmark stays lowercase), 14/21 sub, 13 label, 40px input and button.
- **Subject.** `src/horn.ts` draws on one fixed canvas behind everything, on a 10px character grid, by one rule: brightness picks the glyph. The horn is drawn that way in ink only. Its tip is a flashlight (Lucian's idea, and the part he kept asking for), and the light is drawn the same way in the horn's spectrum, with a slow outward drift. That light is the only colour on the page. It follows the pointer; with none it rests on the card and sways like a lighthouse; a click flares it; a drag spins the horn. Because the canvas is behind the card, the light passes behind it and can never cover the form; the card's edge catches it (`--lit`, `--lit-x`, `--lit-y`, `--lit-c`). The few words on the page itself keep a small margin clear of it.
- Rejected along the way, do not bring back: a black art panel, ASCII rain, a decoding headline, a mask or halftone over the form's text, a laser line, a contour-map or dot-grid background, hidden sentences and a big ASCII wordmark in the beam, a multi-row footer.
- On a phone the horn stacks above the card and the link labels collapse to icons. Reduced motion gets one still frame.

## Built on the memory design (ADR-0057, ADR-0058)

Memory is atomic: one fact per entry, with an importance, an optional unit, expiry, evidence and history. The panel files entries the way a student looks for them:

| Topic | Store underneath | Shown as |
| --- | --- | --- |
| Instructions | `settings.agent_instructions` (not memory) | The student's own custom instructions, put word for word into the system prompt |
| Profile | USER PROFILE | Who you are, your goals, how you like to work |
| Rules | CORRECTIONS | Standing instructions your agent always follows |
| One line per unit | NOTES with a unit, headed by TERM lines | What your agent knows about each unit |
| Teaching staff | NOTES tagged "teaching staff" | Who teaches each unit and how to reach them |
| Follow-ups | NOTES without a unit | Follow-ups and decisions |

- The Memory page is a list of these topics, one line each (name, first entry, count and last change, chevron), opened in place, after Claude's memory page. No topic filter bar. A topic with an entry to check starts open.

- Counts on the page agree with each other. TERM lines are unit headings, not entries.
- An entry's evidence going stale is shown on the entry with "Still true" (`confirm`) and "Update" (opens the editor).
- Who changed what lives in the Changes column with Undo; the entry row stays one line of facts.
- Habits (ADR-0058) arrive as suggestions with "Keep it" and "Not true". Nothing becomes memory without the student's yes, and the panel says so.
- Every panel action is recorded (`activity_log` kind `action`, via `panel`) and shows in Activity under "You".

## Stack rules

- StyleX and Base UI only. No Tailwind, no coss. Constants used inside `stylex.create` must come from `.stylex.ts` files. No `\p{…}` regex in web code (the babel step rejects it).
- Tokens: `web/src/styles/tokens.stylex.ts` (`colors`, `radii`, `fx`, `fonts`). Shared styles: `web/src/styles/primitives.ts` (`ui.*`) and `web/src/styles/widget.ts` (an Overview widget's header). Use them before inventing a value.
- Shared pieces: `PageFrame`, `SegmentedControl` (pass `fill` when it sits in a column that stretches it, so the segments share the width instead of leaving an empty tail), `Menu`, `AskChip`, `ClientBadge`/`ClientLogo`, `StatusRing`, `EventGlyph`, `Suggestions`.

## Verify

1. `npx tsc --noEmit -p web` and `npm test`.
2. `npm run web:build`, restart `wrangler dev -c wrangler.demo.jsonc`, then screenshot each changed page in light and dark at 1440 wide, and at 390 wide.
3. Look at each screenshot as the student: answer the three questions again. A finding you could not check is "not verified", never "fine".
