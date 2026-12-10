---
name: panel-design
description: Design or review a screen of the unicorn panel (web/) from the student's side. Use before changing any panel page or component, and to audit one against the six principles and the glass design language.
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

Glass over aurora (see "The material system" below). The material is the decoration; nothing else on the page competes with the content.

- Every block has a visible container: a page's content sits on one sheet of glass, each Overview widget is its own pane. Nothing floats loose on the wash except the page header.
- Inside a sheet, a section is a heading, a hairline and its content. Do not nest a pane in a sheet or a card in a pane; group with space first, hairlines second.
- Lists step out by their hover padding (negative inline margin) so text aligns with the headings above.
- One quiet meta line per row, parts joined with "·". Monospace only for codes and commands, never for prose or relative times.
- Repetitive rows fold: a run of hourly syncs is one line ("Synced Ed and Moodle · 12 times since 12:31 am").
- Colour means state (danger, warning, success) and nothing else. The iridescent hues live in the wash behind the glass, the brand mark, the current page's icon, focus rings and progress fills. Never as a fill behind text.
- One filled (ink) button per view, for the action the screen exists for. Everything else is a lit tile (`ui.btnSecondary`) or a ghost.

### 6. Progressive disclosure

Show the decision first; keep detail one step away, with a visible cue.

- Long feeds show the recent few and a "Show N older" button.
- Technical detail (tool names, timings) sits behind a Details toggle.
- Setup is numbered steps for the app the student picked, not every app at once. Secrets are hidden until "Show".
- Destructive actions take a second click on the same button ("Click again to disconnect").

## The material system

The page is a cool neutral base with a fixed, soft wash of indigo, sky and violet (`colors.aurora`) and a film of grain. Everything the student reads sits on glass. There are four materials, and each has one job:

| Material | Token | Where | How |
| --- | --- | --- | --- |
| Rail | `colors.rail` | The floating sidebar | `Shell` |
| Sheet | `colors.sheet` | One per page, holds the page's content | `PageFrame` (default) |
| Pane | `colors.pane` | An Overview widget, or a block that stands alone on the wash | `ui.pane`, with `PageFrame bare` |
| Float | `colors.float` | Menus, dialogs, toasts, the drag chip | `ui.float` |

- Glass is a translucent fill, `colors.sheen` over it, a backdrop blur (`fx.blurRail`, `fx.blurPane`, `fx.blurFloat`), a lit top edge (`inset 0 1px 0 colors.edge`) and a soft drop (`colors.shadowPane` or `colors.shadowFloat`). Use the primitive; do not rebuild it from parts.
- Neutrals inside glass are ink at low alpha (`control`, `controlHover`, `surface2`, `surface3`, `border`, `separator`), so a hover or a hairline tints what is behind it. Never paint an opaque grey or a warm off-white on glass.
- No yellow and no beige. The base is `#eff1f6` in light and `#090a0f` in dark; a new neutral keeps that cool hue.
- Radii are concentric: pane and sheet `radii.xl` (18), blocks inside them `radii.lg` or `radii.md`, controls `radii.sm`, chips inside controls `radii.xs`.
- A colour lives in two files, `tokens.stylex.ts` (follows the system theme) and `themes.ts` (the Appearance setting). Change both; they must hold the same values.
- Text on glass still has to pass contrast: `fg`, `fg2` and `muted` are for text, `faint` is for decoration only.

### Overview and Customize

- A widget's heading is the name it has in Customize and in "Hidden widgets" (`WIDGETS` in `src/panel-board.ts`). One name per widget, everywhere.
- "Customize" is a labelled button in the page header. In Customize each pane grows a bar: its name is the drag handle (grip icon, grab cursor), then Narrow / Wide / Full, Move earlier / later for the keyboard, and Hide. A line above the board says what to do and holds Reset, Cancel and Save layout.
- While a widget is dragged, the pane it will land on is outlined and a chip with the widget's name follows the pointer. Nothing is saved until "Save layout".

## Built on the memory design (ADR-0057, ADR-0058)

Memory is atomic: one fact per entry, with an importance, an optional unit, expiry, evidence and history. The panel files entries the way a student looks for them:

| Topic | Store underneath | Shown as |
| --- | --- | --- |
| You | USER PROFILE | Who you are, your goals, how you like to work |
| Rules | CORRECTIONS | Standing instructions your agent always follows |
| Units | NOTES with a unit, headed by TERM lines | What your agent knows about each unit |
| Notes | NOTES without a unit | Follow-ups and decisions |

- Counts on the page agree with each other. TERM lines are unit headings, not entries.
- An entry's evidence going stale is shown on the entry with "Still true" (`confirm`) and "Update" (opens the editor).
- Who changed what lives in the Changes column with Undo; the entry row stays one line of facts.
- Habits (ADR-0058) arrive as suggestions with "Keep it" and "Not true". Nothing becomes memory without the student's yes, and the panel says so.
- Every panel action is recorded (`activity_log` kind `action`, via `panel`) and shows in Activity under "You".

## Stack rules

- StyleX and Base UI only. No Tailwind, no coss. Constants used inside `stylex.create` must come from `.stylex.ts` files. No `\p{…}` regex in web code (the babel step rejects it).
- Tokens: `web/src/styles/tokens.stylex.ts` (`colors`, `radii`, `fx`, `fonts`). Shared styles: `web/src/styles/primitives.ts` (`ui.*`) and `web/src/styles/widget.ts` (an Overview widget's header). Use them before inventing a value.
- Shared pieces: `PageFrame`, `SegmentedControl`, `Menu`, `AskChip`, `ClientBadge`/`ClientLogo`, `StatusRing`, `EventGlyph`, `Suggestions`.

## Verify

1. `npx tsc --noEmit -p web` and `npm test`.
2. `npm run web:build`, restart `wrangler dev -c wrangler.demo.jsonc`, then screenshot each changed page in light and dark at 1440 wide, and at 390 wide. The wash is fixed to the viewport, so size the viewport to the page height instead of taking a full-page capture.
3. Look at each screenshot as the student: answer the three questions again. A finding you could not check is "not verified", never "fine".
