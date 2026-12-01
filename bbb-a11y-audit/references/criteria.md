# WCAG 2.2 A/AA checklist for BigBlueButton

55 criteria. **How** says which layer can decide it:
`S` static scan / eslint, `R` runtime (axe or a custom check in `wcagAudit.spec.ts`), `V` the agent reading code, screenshots and runtime data, `H` only a person can decide (judging media content).

Always classify axe results by their `wcag…` tag; the axe names in this table are hints, not the mapping.

## Coverage rule

The goal is that every guideline can be closed completely. Every criterion in scope ends in exactly one status (`coverage` in findings.input.json, one entry per criterion that is not failing):

| Status | Use when | Required fields |
| --- | --- | --- |
| `fail` | derived from findings; do not write it | — |
| `pass` | the criterion was checked across the scope and nothing fails | `method`, `how` |
| `na` | the condition of the criterion does not exist in the scope (no prerecorded media, no authentication) | `method`, `how` (why it does not apply) |
| `human` | **only** criteria marked `H` whose decision needs a person (quality of captions or audio description that exists) | `how`, `check` (the `flow` name of the manual check with the script) |
| `not-covered` | a decidable criterion this run could not decide (a state did not open, a layer did not run) | `how` (what is missing and how to get it) |
| `skip` | outside the requested scope (`criterio`, `diretriz`, `diff`, `path` modes) | — |

`method` is `tool` (axe, a custom check or the static scan decided it), `agent` (you decided it by reading code, screenshots or runtime data) or `human`. `how` is one plain sentence in the report language, e.g. "axe color-contrast em 57 telas, tema claro e escuro" or "li os handlers de teclado de user-list e chat; nenhum atalho de uma tecla".

**No proof, no pass.** `pass` needs evidence that the thing the criterion is about was actually seen: every view mode (grid and list, tabs, themes), every state that only renders on hover or focus, and what a screen reader actually gets. A proxy is not evidence: a keyboard walk in the right order does not show the reading order inside items, and an element having a name does not show the name says which item it belongs to. When only a proxy was checked, the status is `not-covered`, with what is missing.

**Never** mark a criterion `human` or `not-covered` because reading the code would take time: if `S`, `R` or `V` can decide it, decide it (in `full` mode, prioritize core flows but still decide every criterion for the whole client; in `diretriz` mode, go through every flow). Screen-reader confirmation of announcements is recommended (`manualChecks`) but does not block `pass`/`fail` of 4.1.3: decide it from the `announcements` data and the code.

Format: `"coverage": { "1.4.3": { "status": "pass", "method": "tool", "how": "…" }, "1.2.2": { "status": "human", "how": "…", "check": "Legendas do vídeo externo" } }`.

The EN 301 549 clause for each is `9.` + the number (1.1.1 → 9.1.1.1).

## 1 Perceivable

| SC | Lvl | How | What to check in BBB |
| --- | --- | --- | --- |
| 1.1.1 Non-text Content | A | S R V | Icon-only buttons (`Styled.Button` with `icon` and `hideLabel`) need a label; avatars, reaction emojis, whiteboard images, presentation slides (slide text alternative), decorative SVG hidden with `aria-hidden`. axe: `image-alt`, `button-name`, `svg-img-alt`, `role-img-alt`. |
| 1.2.1 Audio-only and Video-only (Prerecorded) | A | V H | Only if the scope plays prerecorded media (external video, recordings). The HTML5 client itself usually `na`. Decide `na` by checking the scope (V). If such media is present, whether its alternatives exist is `V`; judging their quality is `H`. |
| 1.2.2 Captions (Prerecorded) | A | V H | Same as 1.2.1. External video player: can it show captions the source has? |
| 1.2.3 Audio Description or Media Alternative | A | V H | Same as 1.2.1. |
| 1.2.4 Captions (Live) | AA | R V H | Live captions feature (`audio/audio-graphql/audio-captions`): available, can be turned on by any user, synchronized. That the feature exists and is operable is `R`/`V`; caption accuracy and delay are `H`. |
| 1.2.5 Audio Description (Prerecorded) | AA | V H | Same as 1.2.1. |
| 1.3.1 Info and Relationships | A | S R V | Headings in panels, lists rendered as lists (user list, chat, app tiles), form labels, tables (breakout assignment). axe: `list`, `listitem`, `label`, `heading-order`, `aria-required-children`. Runtime `spoken.atRest.hiddenVisibleText`: an item whose `aria-label` replaces visible words ("Locked", "Presenter" under a participant name); `spoken.repeatedItemsMarked` > 0 means repeated items without list semantics exist. |
| 1.3.2 Meaningful Sequence | A | R V | DOM order vs visual order: the layout manager (absolute positioning of sidebar, media, webcams) and, inside each item, overlaid controls rendered before the content they act on (chat message action bar, app tile pin button). Runtime `states[].extras.spoken.atRest.orderBeforeContent` and `revealedOnHover.withOrderProblems` (items hovered so hover-only bars exist); `overlaid: true` is the strong candidate. It fails only when the order changes the meaning: the control does not say which item it acts on and is read before that item's name, so it gets tied to the wrong item (app tile pin "Unpin app" read before the app name). Actions inside an item that already identify it, read after the item's name and before its text (chat message toolbar), keep the meaning: not a failure; mention as a usability improvement in `summary`, never as a 1.3.2 finding. Keyboard walk order alone does not pass it. |
| 1.3.3 Sensory Characteristics | A | V | Instructions in locale strings (`public/locales/en.json`) that rely on color, shape or position ("click the green button"). |
| 1.3.4 Orientation | AA | R V | No orientation lock (`screen.orientation.lock`, CSS forcing landscape). Evidence: `mobile/meeting-portrait` and `mobile/meeting-landscape` both audited (`ok`), plus no lock in the code. |
| 1.3.5 Identify Input Purpose | AA | S V | Fields about the user (name in guest lobby, join forms): `autocomplete="name"`, `email`. |
| 1.4.1 Use of Color | A | V R | Status shown only by color: talking indicator, mute state, presenter/moderator markers, poll errors, connection status. axe: `link-in-text-block`. Links in text: `extras.contrast.linkCandidates` (technique G183: link vs surrounding text ≥ 3:1 **and** a non-color cue on hover and focus, else F73). The chat needs a message with a link: `full-room/chat` (`checks.content` step `chat-link`); deciding from one link elsewhere (an underlined one) is not evidence for the chat. Talking/muted markers: `full-room/user-list` with step `talking`. |
| 1.4.2 Audio Control | A | S V | Autoplaying audio (notification sounds are short; check anything over 3 s). |
| 1.4.3 Contrast (Minimum) | AA | R | axe `color-contrast` **and** `extras.contrast` of every state: `failingText` (own computation, composited backgrounds; decides what axe leaves `incomplete`), `hoverFailing` (hovered, including menu items: the dark-theme highlight failed only on hover/focus), `undecidedText` (text over images/video: look). Pass needs: light **and** dark (`theme`), the content states of `full-room` (edited/deleted/offline labels, reply, link, talking indicator, raised hand, toasts) and every inventory screen opened or justified. No proof, no pass: a screen axe marked `incomplete` and `extras.contrast` did not measure is `not-covered`. |
| 1.4.4 Resize Text | AA | S R V | `meta viewport` zoom blocking (`client/main.html`, runtime `mobile` `checks.pinchZoom`: a real pinch, with a control page), fixed px heights clipping text at 200%. Scenario `zoom`: `extras.zoom` at 200% in 1280×720, 1366×768, 1440×900, 1536×864 and 1920×1080 (150% as reference), with the chat open, panels closed, user list open and webcam on: a control with `pctVisible` < 100 that neither scrolls into view nor reaches 100% on Tab (`pctAfterFocus`) is lost at 200%; a user list with a few px of height (`userList.height`) too. `text-200` is text-only zoom. Pass needs every size measured. |
| 1.4.5 Images of Text | AA | V | Text baked into images or SVG icons used as words. Check the whiteboard style panel (state `moderator/whiteboard-styles`; S/M/L/XL sizes are SVG letters served from `public/svgs/tldraw/`; the font buttons are exempt, showing the font is essential) and any `img`/`svg` inside buttons whose name is a word. Runtime lead: `extras.contrast.imagesOfTextCandidates` (controls with no text, a 1–3 letter name and an svg/img/mask drawing): confirm by opening the image. |
| 1.4.10 Reflow | AA | R | Custom check `reflow` (320 px) and scenario `zoom` states `reflow-320` and `reflow-h256` (`extras.zoom`: a lost control inside a container that scrolls in one direction, or that Tab brings into view, is allowed; a page that scrolls in both directions is not). A bar cut at 640 px (200% zoom) with nothing scrolling is 1.4.4, not 1.4.10. |
| 1.4.11 Non-text Contrast | AA | R | `extras.contrast.failingNonText` of every state (field boundaries, switch tracks off and on, icon-only controls) and `hoverFailing[].icons`, in light and dark; focus indicators: `extras.focusVisible.weakChange` (the change between focused and unfocused below 3:1). The older `nonTextContrast` check is a main-screen subset. Already known: 4.0 borders fail (see the comment in `accessibility/nonTextContrast.spec.ts`). |
| 1.4.12 Text Spacing | AA | R | `extras.textSpacing.onlyWithSpacing` of every state (dialogs, menus, panels, tabs): clipped only with the spacing applied. Text already clipped without spacing is not 1.4.12. The older `textSpacing` check covers the main screen only: never pass on it alone. |
| 1.4.13 Content on Hover or Focus | AA | R V | Tooltips (`common/tooltip`, tippy): dismissible with Esc, hoverable, persistent. Runtime `hoverFocus` (main screen) and `extras.tooltips` (icon-only controls of each state, capped): `dismissedByEscape`, `hoverable`, `persistent`, `appearsOnFocus`. Also popovers shown on hover (chat message toolbar): does Escape close them? |

## 2 Operable

| SC | Lvl | How | What to check in BBB |
| --- | --- | --- | --- |
| 2.1.1 Keyboard | A | S R V | Every control reachable and operable by keyboard: custom dropdowns, whiteboard toolbar, video tiles menu, reactions, drag-only features. eslint: `click-events-have-key-events`, `interactive-supports-focus`, `no-static-element-interactions`. Runtime `keyboard` walks (main screens) and `states[].keyboard` (inside every dialog, menu and popover the run opened: `unreached`, `scrollableUnreachable`), including the `small-window` scenario where lists scroll. Freehand drawing is the documented exception. Flows the run never opened need the review (read their key handlers) until decided. |
| 2.1.2 No Keyboard Trap | A | R V | Runtime `keyboard.possibleTrap` and `states[].keyboard.possibleTrap`; modals must close with Esc; focus traps in whiteboard and shared notes editors must have a way out. |
| 2.1.4 Character Key Shortcuts | A | S V | Single-key shortcuts (no modifier). BBB shortcuts use Alt+Shift (accesskey), which is fine. Check whiteboard (tldraw) single-letter tool shortcuts: can they be turned off or are they only active when the canvas has focus? Static pattern `single-key-shortcut` lists keydown handlers comparing `key` to a single character. |
| 2.2.1 Timing Adjustable | A | V | Session or inactivity timeouts (activity check modal), auto-dismissing notifications/toasts with actions in them. |
| 2.2.2 Pause, Stop, Hide | A | V | Animations over 5 s (emoji rain, raise-hand animation), auto-updating content. Respect `prefers-reduced-motion`. |
| 2.3.1 Three Flashes or Below Threshold | A | V | Flashing alerts or animations. Usually `pass` after review. |
| 2.4.1 Bypass Blocks | A | R V | Skip link or landmarks (`main`, `nav`, `aside`). axe: `bypass`, `region`, `landmark-*`. |
| 2.4.2 Page Titled | A | R | `document.title` per view. Covered by `accessibility/document-title.spec.ts`. |
| 2.4.3 Focus Order | A | S R V | tabindex > 0, focus moved into modals and returned to the trigger on close, order matches layout. Runtime `focusReturn` shows where focus lands after closing each menu or modal; `states[].keyboard.initialFocus` shows where focus goes when each one opens, and `leftModal` flags Tab leaving a modal dialog; `states[].focusAround.afterLeave` shows where focus lands after every state closes (`lost: true` = focus dropped to the page). `spoken…orderBeforeContent` with a focusable control means Tab reaches the action before the content it acts on. |
| 2.4.4 Link Purpose (In Context) | A | R V | Links in chat and notes are user content (out of scope); app links need meaningful text. axe: `link-name`. |
| 2.4.5 Multiple Ways | AA | V | Applies to sets of pages. The meeting client is a single application view: usually `na`, explain why. |
| 2.4.6 Headings and Labels | AA | R V | Panel headings and field labels describe the content (i18n strings). Runtime `spoken.duplicateNames`: controls with the same name and role in the same container ("Unpin app" × 3): a candidate when the name does not say which item it belongs to and the item's name is not read right before it (check `orderBeforeContent` for the same item). |
| 2.4.7 Focus Visible | AA | S R | `extras.focusVisible` of every state: each Tab stop (ArrowDown in menus) screenshotted focused and unfocused with tooltips hidden. `noVisibleChange` (0 px changed) fails 2.4.7; `weakChange` is a candidate (also 1.4.11); `ariaDisabledFocusable` controls still in the Tab order need a visible focus too (2.4.7 has no exception for inactive controls). Static `outline: none` and `keyboard.stops[].noOutlineOrShadow` are only leads. Pass needs light **and** dark and every inventory screen opened or justified. |
| 2.4.11 Focus Not Obscured (Minimum) | AA | R V | `extras.focusVisible.obscured` of every state: share of the focused control covered (5×5 points) and by what (`kind`: toast, alert, dialog, popup). Fails only when entirely hidden (`coveredPct` 100, or `outsidePct` 100 with nothing scrolling it in); partly covered is 2.4.12 (AAA), note only. `full-room` keeps the muted alert and a persistent toast on screen on purpose; `zoom` adds `occludedBy`. |
| 2.5.1 Pointer Gestures | A | V | Pinch zoom or multi-finger gestures in presentation/whiteboard without button alternatives. |
| 2.5.2 Pointer Cancellation | A | S V | Actions on `onMouseDown`/`onPointerDown`/`onTouchStart` instead of click. |
| 2.5.3 Label in Name | A | S R V | `aria-label` vs visible text (the i18n label vs `aria-label` on the same Button). axe: `label-content-name-mismatch`. Runtime `spoken.atRest.hiddenVisibleText` also lists names that drop visible words. |
| 2.5.4 Motion Actuation | A | V | Device motion APIs. Usually `na`. |
| 2.5.7 Dragging Movements | AA | V | Drag-only: whiteboard shapes, breakout room assignment, webcam reordering, floating window resize, presentation slide navigation. |
| 2.5.8 Target Size (Minimum) | AA | R | axe `target-size` (24×24 or spacing). |

## 3 Understandable

| SC | Lvl | How | What to check in BBB |
| --- | --- | --- | --- |
| 3.1.1 Language of Page | A | R V | `<html lang>` follows the chosen locale (`imports/startup/client/intlAdapter.tsx`). axe: `html-has-lang`, `html-lang-valid`. |
| 3.1.2 Language of Parts | AA | V | Locale selector items carry `lang` (`common/locales-dropdown`). User content is out of scope. |
| 3.2.1 On Focus | A | V | Nothing opens or navigates when an element just receives focus. |
| 3.2.2 On Input | A | V | Selects/toggles that apply settings immediately and move focus or change view without warning (settings modal, layout selector). |
| 3.2.3 Consistent Navigation | AA | V | Applies to sets of pages; within the client, sidebar navigation order stays the same. Often `na` with explanation. |
| 3.2.4 Consistent Identification | AA | V | Same function, same name and icon everywhere (e.g. "Leave audio" vs "Disconnect"). |
| 3.2.6 Consistent Help | A | V | Help links (if configured) in the same place. Usually `na`. |
| 3.3.1 Error Identification | A | V | Form errors in text, tied to the field (poll creation, breakout creation, presentation upload, guest lobby). |
| 3.3.2 Labels or Instructions | A | S R V | Inputs have visible labels or instructions (not placeholder only). Note: axe's `label` rule is tagged `wcag412` (missing accessible name → 4.1.2); report it under 3.3.2 only when the visible label or instruction is missing too. |
| 3.3.3 Error Suggestion | AA | V | Errors say how to fix (file type/size on upload, empty poll options). |
| 3.3.4 Error Prevention (Legal, Financial, Data) | AA | V | Destructive actions confirm or can be undone: end meeting, remove user, delete presentation, clear whiteboard. |
| 3.3.7 Redundant Entry | A | V | Multi-step flows re-asking data (breakout creation, poll). Usually `pass` or `na`. |
| 3.3.8 Accessible Authentication (Minimum) | AA | S V | Join is by URL; check guest lobby and any password/access-code input: paste allowed, autocomplete allowed. |

## 4 Robust

| SC | Lvl | How | What to check in BBB |
| --- | --- | --- | --- |
| 4.1.2 Name, Role, Value | A | S R V | Custom controls expose role, name and state (`aria-pressed` on mute/webcam toggles, `aria-expanded` on menus, `aria-checked` on toggles, `aria-selected` on tabs). axe: `button-name`, `aria-*`, `nested-interactive`. |
| 4.1.3 Status Messages | AA | S V | Toasts, chat messages, user join/leave, raise hand, poll results, connection status announced without focus (`screenreader-alert`, live regions mounted before content changes). |

### Deciding 4.1 from tool output

A tool hit is a candidate; it becomes a finding only through its effect on what a screen reader gets, read in `aria/*.yml` (Chromium's accessibility tree). Each case below was checked by hand on BBB 4.1 with VoiceOver and Chrome's tree.

**4.1.2: a failure only when a name, role or state reaches the screen reader wrong or missing.**

- `button-name` and the other missing-name rules: report exactly the nodes that fail. When a set of similar controls is partly named (only the first emoji-mart category tab lacks a name), the finding names that one and says the rest pass; check the siblings in the tree before writing "the tabs".
- `nested-interactive` fails when the tree shows a consequence: the outer element is announced with a meaningless role (`aria-roledescription="interactive"`) or a wrong state (enabled around a disabled button), or the inner control is ignored. A link inside a `role="button"` that the tree still exposes as `link` with a name, and that Tab reaches, is a best practice: leave it out.
- `aria-allowed-attr` (an ARIA attribute the role does not allow, such as `aria-selected` or `aria-posinset` on `<button>`): the browser ignores it and nothing wrong reaches the screen reader. Leave it out.
- `aria-valid-attr-value` counts only through what it breaks. `aria-details` given text instead of an id, so a button loses its name, is a 4.1.2 failure. `aria-controls` pointing to a missing id (tabs without a `tabpanel`) leaves every tab with name, role and state; the tab → panel relationship is 1.3.1, outside guideline 4.1.
- `aria-haspopup` missing on a menu button is a best practice; missing `aria-expanded` is the failure.
- Runtime `spoken.atRest.brokenReferences`: an `aria-describedby`/`aria-labelledby` id that exists twice (tooltip ids colliding) gives the control another element's description or name; that reaches the screen reader wrong and fails. A missing id fails only if the name is lost. `spoken.repeatedDescriptions` (the description repeats the name, e.g. "Mute" + "Mute (⌃⌥M)") is read twice: report with the tooltip as one finding.

**4.1.3: requires status messages to reach the screen reader; it says nothing against announcing too much.**

- A region that announces too often (a countdown inside `aria-live`, ticking every second) passes 4.1.3. Report it as a usability bug only when it is clearly harmful, never as a 4.1.3 failure.
- Two identical alerts collapsed into one announcement ("New message" once for two messages) is fine when the rest is still visible (unread count). Not a finding.
- `regionCreatedWithMessage: true` on a non-alert region is the real failure pattern: the guest lobby message was shown and VoiceOver stayed silent.
- A `role="status"` named only by `aria-label` (a spinner) is exposed; putting the text inside is a best practice.

## Beyond WCAG: EN 301 549 clause 9

These are part of clause 9 but are not WCAG success criteria. Report failures with `"standard": "EN"`.

- **9.6 WCAG conformance requirements**: full pages, complete processes. Note in the summary when a core process (join → audio → leave) has any failing step.
- **9.7 User preferences**: no `forced-color-adjust: none` without need; root font size not in px; respect `prefers-reduced-motion` and `prefers-contrast` where the UI overrides system settings.

The rest of EN 301 549 (clauses 5, 6, 7, 10, 12) is outside this skill.
