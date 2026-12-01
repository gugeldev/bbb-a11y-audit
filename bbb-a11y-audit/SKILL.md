---
name: bbb-a11y-audit
description: Audit the BigBlueButton HTML5 client against WCAG 2.2 level A and AA (EN 301 549 clause 9), one topic at a time (a guideline, a principle or a criterion) or the whole client, and produce an HTML report organized by principle, guideline and criterion, where every criterion ends failing, passing or not applicable, with evidence, annotated screenshots, fixes and priorities. Combines a static scan, an axe-core/Playwright run against a live meeting and a guided code review, and compares with the previous run of the same topic. Use when the user asks for an accessibility or WCAG audit, to audit a guideline or criterion, for an a11y report, or to check a component or a branch for accessibility regressions.
---

# Accessibility audit (WCAG 2.2 AA)

Produce an honest list of accessibility problems for the chosen topic that can be turned into small tasks and fixed within the phase. The audit is **read-only**: do not change application code while auditing, even for obvious fixes. Fixing is a separate request.

Skill directory: the folder that contains this SKILL.md (below: `$SKILL`; in this repository usually `.claude/skills/bbb-a11y-audit`). References, read when the step needs them:

- `references/criteria.md`: the 55 criteria, which layer can evaluate each, BBB hotspots, coverage rules
- `references/rubric.md`: impact, effort, this phase or backlog, grouping, stable keys, the `findings.input.json` schema
- `references/static-patterns.md`: static tools, how to triage each pattern, eslint and axe mappings
- `references/bbb-map.md`: flows, code locations, shared components, how to run the runtime layer
- `references/manual-checks.md`: screen reader scripts
- `runtime/`: the runtime layer, installed into the BigBlueButton Playwright suite on first use: `wcagAudit.spec.ts` (the scenarios), `wcagAuditRecorder.ts` (axe, screenshots, one JSON per scenario), `wcagAuditChecks.ts` (keyboard, reflow, text spacing, tooltips, focus return, ARIA states), `wcagAuditAnnouncements.ts` (records what reaches live regions), `wcagAuditVisual.ts` (low vision on every state: own contrast computation at rest and on hover, focus indicator and focus obscured per Tab stop, text spacing with and without, tooltips, pinch zoom), `wcagAuditZoom.ts` (browser zoom matrix), `wcagAuditContent.ts` ("sala cheia": the chat, audio and toast content prepared before auditing) and `wcagAuditInventory.ts` (what each state rendered, for the screen coverage)
- `scripts/inventory.mjs`: every screen the client can open (modals, panels, menus, popovers, persistent toasts, tabs, full screens), read from the source; `build-report.mjs` matches it against the run and lists the screens no state opened

## 1. Scope and mode

The normal way to work is **one topic at a time**: pick a guideline, audit everything in it, fix what was found, audit it again until it is done, then move to the next one. A full audit is the occasional overview used to choose the next topic.

| Invocation | Mode | Scope |
| --- | --- | --- |
| `/bbb-a11y-audit diretriz 2.1` (or `guideline`; several: `diretriz 2.1 2.4`; a whole principle: `principio 2`) | `guideline` | every criterion of the topic, across the whole client and every flow, decided completely. Everything else is left out of the run and of the report. |
| `/bbb-a11y-audit criterio 2.4.7` (or `criterion`) | `criterion` | one or more criteria, same depth |
| `/bbb-a11y-audit` or `full` | `full` | all 55 criteria (overview / map) |
| `/bbb-a11y-audit <path>` | `path` | that folder or file, all criteria |
| `/bbb-a11y-audit diff [base]` | `diff` | files changed vs `git merge-base HEAD <base>` (default base: the repo main branch, `v4.1.x-develop`) under `bigbluebutton-html5/` |
| add `--no-runtime` | | skip the runtime layer |
| add `--server <url> --secret <secret>` | | run the runtime layer against another BigBlueButton test server instead of the one in `bigbluebutton-tests/playwright/.env` (`<url>` like `https://host/bigbluebutton/`) |

If the request is ambiguous, pick the closest mode and say which one you used. Do not ask.

Create the run directory at the repo root: `a11y-reports/<YYYY-MM-DD_HHMM>[_<topic>]/raw/`, e.g. `2026-11-20_1430_d2.1` or `2026-11-20_1500_full`. It must start with the date and time: the report compares against older runs **of the same topic**, meaning the same criteria however they were asked (`principio 4` and `diretriz 4.1` are the same topic), or, the first time, against the latest full run restricted to the topic. The audit must leave no trace in the repository: if `git check-ignore -q a11y-reports/` fails, add `a11y-reports/` to `.git/info/exclude` (local to this clone, never to `.gitignore`).

In `guideline` and `criterion` modes set `meta.guidelines` / `meta.criteria` in findings.input.json (a principle is a guideline entry of one digit: `principio 2` is `"guidelines": ["2"]`), and in every layer look only at what can inform the topic (each step below says how). Criteria outside the topic are left out automatically.

## How a phase is audited (orchestration)

What worked for the low-vision phase: for each phase (a guideline or a set of criteria), the orchestrator runs **two independent reviews** of the same topic and then **a merge**.

- Review 1 and review 2 are separate runs of this skill, in separate run directories, by separate agents. Review 2 **may reuse the raw data** of review 1 (`raw/runtime/`, screenshots, static scans) to save server time, but **not its conclusions**: it does not read review 1's `findings.input.json`, `findings.json` or report before writing its own (for consistency rule 1 it starts from the run before review 1, and build-report must not compare it with review 1: write it where review 1 is not its previous sibling, or say in `meta.summary` that the comparison is with the other review).
- The merge reads both, re-measures on the server every point where they disagree (a finding only one of them has, the same problem under different criteria, different numbers), and writes the final run, with each finding saying which review found it.

## Consistency rules (read before auditing)

Two runs on the same code must reach the same result, and every finding must be real. So:

1. **Start from the previous run.** Before looking for anything new, open the `findings.json` of the latest run of this topic (or the latest full run). Re-check every previous finding and every `discarded` entry against the current code: still present → keep its `key` (or set its `id`); gone → it is not a finding, and say in `meta.summary` why it is gone (code changed, or it was wrong). If the commit is the same as that run's (`meta.commit`) and a finding seems gone, assume you missed it and look again before dropping it.
2. **Answer the checklist, then explore.** If `references/checklists.json` has items for a criterion in scope, answer every item with `pass`, `fail` or `na` and evidence (`coverage[c].checklist`). The checklist is the floor, not the ceiling: then look for anything else that can fail that criterion in BBB and write what you looked for in `coverage[c].explored`. Recurring things you find outside the checklist are worth proposing as new checklist items in the final message.
3. **Prove every finding.** Static and review findings carry `quote`, the exact code at `location.line`; `build-report.mjs` rejects findings whose file, line or quote does not exist. Runtime findings point at the rule and screen they came from (`shots`). No proof, no finding.
4. **No padding.** One finding is one fix; merge duplicates; do not split a problem to make the list longer, and do not report style preferences or best practices that do not fail a criterion. When in doubt, check again; if it is still unclear, write a screen-reader script instead of a finding.

## 2. Static layer

```bash
node $SKILL/scripts/static-scan.mjs [--guidelines=2.1] <scope paths…> > <run>/raw/static.json
$SKILL/scripts/eslint-a11y.sh <run>/raw/eslint.json <scope paths…>
```

With a topic, pass `--guidelines` to the scan (it keeps only the topic's patterns) and triage only the eslint messages whose rule maps to the topic (`references/static-patterns.md`).

Then triage every candidate as described in `references/static-patterns.md`: open the code, decide, group by root cause. Rejected candidates go to `discarded` with a reason. If a previous run exists, read its `findings.json` `discarded` list and reuse decisions for unchanged code instead of re-reading it.

## 3. Runtime layer

First make sure the runtime files are installed, following "Setting up the runtime layer" in `references/bbb-map.md`: every file in `$SKILL/runtime/` must be in the BigBlueButton Playwright suite, and `@axe-core/playwright` in its dependencies. Copying them and installing the package is setup, not a code change to the application; do it when missing or outdated and mention it in the final message.

With `--server`/`--secret`, pass them as `BBB_URL` and `BBB_SECRET` environment variables on the Playwright command (they take precedence over `.env`; never write them into `.env`). The report records the audited server and its client build (`meta.server`); if that build is not the local checkout's commit, say in `meta.summary` that runtime findings come from that server's version and their file and line references point at the local code, which may differ.

Then check whether it can run (`bigbluebutton-tests/playwright/.env`, or `--server`/`--secret`, gives non-empty `BBB_URL` and `BBB_SECRET`, `node_modules` exists, a Chromium is installed). If anything is missing, skip the layer, record `"ran": false` with a short `reason`, and tell the user in the final message exactly what to set up. Do not try to install a BigBlueButton server or edit `.env`.

When it can run, follow "Running the runtime layer" in `references/bbb-map.md` with `A11Y_AUDIT_DIR=<abs run dir>/raw/runtime`, plus `A11Y_GUIDELINES=<topic>` in topic modes (e.g. `2.1`): the spec then skips the checks and scenarios that cannot inform the topic and runs axe only with the topic's rules. Full run: about 15 minutes on a remote server; a topic is usually faster. Allow 30 minutes. It runs eleven scenarios (moderator tour, moderator + attendee interactions, breakout rooms, guest lobby, pre-flight setup screen, connection lost, error screen, pt-BR, dark theme, small window, mobile) and writes one JSON per scenario plus a screenshot of every state. Then:

- Map each axe violation to its criterion via the `wcag…` tag. Group by rule and root cause across states and scenarios (the same rule in many states is usually one finding). Trace selectors to source files.
- Treat `incomplete` and the custom checks (`keyboard.noOutlineOrShadow`, `keyboard.obscured`, `reflow.offenders`, `textSpacing.newlyClipped`, `nonTextContrast`) as candidates: confirm before reporting. Rejected ones go to `discarded`.
- For 2.1.1, 2.1.2 and 2.4.3, go through `states[].keyboard` of **every** state (not only the full-page walks in `checks`): `unreached`, `scrollableUnreachable`, `leftModal` and `possibleTrap` are candidates for each dialog, menu and popover the run opened, including every tab of tabbed dialogs and the `small-window` scenario. Confirm each in the code before reporting; group the same root cause across states.
- Read `states[].extras.spoken` of **every** state for what a screen reader actually gets (1.3.1, 1.3.2, 2.4.3, 2.4.6, 2.5.3, 4.1.2): `orderBeforeContent` and `revealedOnHover` (overlaid actions read before the item's content; items are hovered first so hover-only bars exist), `duplicateNames` (same name and role in one container), `hiddenVisibleText` (an `aria-label` dropping visible words), `brokenReferences` and `repeatedDescriptions` (description from the wrong element or repeating the name), `unnamedRegions`. All are candidates: confirm each in the code and group by component. The candidates and how to decide them are in `references/criteria.md` (rows 1.3.1, 1.3.2, 2.4.3, 2.4.6, 2.5.3 and "Deciding 4.1 from tool output").
- Read `announcements` (what reached live regions, per actor and moment) for 4.1.3 and 4.1.2: a moment with no announcement where one is expected (someone left, a poll started) is a candidate; `regionCreatedWithMessage: true` means the region was inserted with its text and may not be read.
- Before turning a 4.1 candidate into a finding, apply "Deciding 4.1 from tool output" in `references/criteria.md`: several axe rules and announcement patterns look like failures and are not.
- Look at the screenshots of states with findings (`raw/runtime/shots/`), and attach `shots` to findings (see `references/rubric.md`) so the report shows where each problem is.
- Read the low-vision extras of **every** state (`references/criteria.md` says which criterion each one decides; all are candidates to confirm, never findings by themselves):
  - `extras.contrast`: own contrast computation from computed styles, compositing every layer behind the text (decides what axe leaves `incomplete`): `failingText` (text and placeholders below 4.5:1 or 3:1 for large text), `failingNonText` (field boundaries, switch tracks, icon-only controls below 3:1), `linkCandidates` (1.4.1: links in running text with less than 3:1 to the text and no underline), `hoverFailing` (the same, measured while hovered), `undecidedText` (text over images or video: decide by looking), `imagesOfTextCandidates` (1.4.5: controls drawn as letters), `theme` (`light`/`dark`). Switches and checkboxes are measured from pixels. Items already listed earlier in the scenario are counted in `repeated`.
  - `extras.focusVisible`: every Tab stop (ArrowDown in menus) screenshotted focused and unfocused: `noVisibleChange` (2.4.7), `weakChange` (change below 3:1, 1.4.11/2.4.7), `obscured` (2.4.11: share covered and by which toast, alert or dialog), `ariaDisabledFocusable` (disabled-looking controls that still take focus: they need a visible focus too), `measuredStops` (every stop measured, as `[name, data-test, changed pixels, max ratio, % covered]`: the evidence for a pass).
  - `extras.textSpacing.onlyWithSpacing`: text clipped only once the 1.4.12 spacing is applied (text already cut without it is not 1.4.12).
  - `extras.tooltips.failing`: tooltips not dismissed by Escape, not hoverable or not persistent (1.4.13).
  - Scenario `zoom` (`extras.zoom` per window size and state): controls lost at 200% (`pctVisible`, `occludedBy`, `reachableByScroll`, `reachedByTab`, `pctAfterFocus`), the user list height, clipped text; also 320 px, 256 px tall and text-only 200%. Mobile: `checks.pinchZoom`.
  - `checks.content` (scenario `full-room`): which content states were prepared (chat message kinds, someone talking, raised hand, reaction, muted alert, persistent toast) and which were not possible here. A step that was not possible is a gap for `meta.notCovered`, not a pass.
- A state with `ok: false` or a check with an error means it was not audited. List it under `meta.notCovered`; do not mark its criteria `pass` because of it. `checks.serverBlocker` means the server configuration blocked a flow (for example a breakout join refused with "Checksums do not match"): say so in `meta.notCovered` and in the final message as a server problem to fix, not a client finding.
- **Screens not audited.** Before deciding coverage, run `node $SKILL/scripts/inventory.mjs --run <run>` (`build-report.mjs` repeats it into the report as "Telas não auditadas" and prints the share of screens opened). For every screen in `notAudited` that can matter for the topic, either cover it (add a state to the spec, or tag an existing state with `inventory: ['<id>']` when the automatic match cannot see it, and rerun that scenario) or write in `meta.notCovered` why it is not needed or not possible (feature off on this server, needs hardware). `unmapped` lists states whose dialog or menu matched no inventory entry: check them too.

In `diff` and `path` modes, keep only runtime findings that trace back into the scope.

## 4. Guided review

For criteria marked `V` in `references/criteria.md` that are in scope, read the code of the relevant flows from `references/bbb-map.md` until each criterion is decided. In `full` mode start with the core flows; in `guideline` and `criterion` modes go through every flow in `bbb-map.md` for the criteria in scope. List in `meta.reviewedFlows` what you read. Every review finding needs file and line evidence; when you could not confirm behavior without running it, use `"confidence": "likely"` and say what to confirm.

Do not report what you cannot point to. If something can only be confirmed by a person, write a script (`references/manual-checks.md`); if it can be confirmed by reading more code or the runtime data, do that instead.

## 5. Classify, cover, script

- Classify each finding with `references/rubric.md` (impact, effort, shared, external, key).
- Keep ids stable across runs (consistency rule 1): reuse the previous `key`, or set `id` explicitly, for every problem that is still there.
- Fill `coverage` for every in-scope criterion that is not failing (and add `method`/`how` to failing ones too), following the coverage rule in `references/criteria.md`: `pass` or `na` with `method` and `how`, `human` only for what truly needs a person (with its script), `not-covered` only when this run could not decide it (with what is missing). The goal is that a guideline can be closed with nothing left open; `build-report.mjs` refuses missing entries.
- Write `manualChecks` only for what automation cannot answer: one for every `human` criterion. If you want a real screen reader to confirm something the runtime already decided, add it with `"optional": true`; never write a script for something the runtime data or the code can decide (state changes, announcements, countdowns, device selection are all recorded).
- Fill `meta.summary`, `meta.reviewedFlows` and `meta.notCovered`: they make the "O que foi testado" tab, which tells the reader exactly what was and was not checked.

## 6. Build the report

Write `<run>/raw/findings.input.json` (schema in `references/rubric.md`), then:

```bash
node $SKILL/scripts/build-report.mjs <run>
```

It validates the input (fix and rerun if it complains), assigns stable IDs, puts each finding in this phase or backlog, adds the EN 301 549 clause, checks that every file, line and quote exists, checks that every checklist item is answered, records the comparison with the previous run in `findings.json` (for the next run; the report does not show it) and writes `<run>/findings.json` and `<run>/report.html`. Open the report for the user (`xdg-open` on Linux, `open` on macOS).

## 7. Tell the user

Keep the chat message short; the report holds the detail:

- verdict, which criteria pass and which fail, how many findings are for this phase and how many went to backlog (with why)
- per guideline: done, how many criteria fail, or what is still open (`human`, `not-covered`)
- which layers ran, which were skipped and why, which meeting states or flows were not covered
- the blocker and high-impact findings as one line each (title, criterion, file)
- proposed new checklist items, if exploration found recurring problems outside the checklist
- the report path

Offer to turn findings into tasks, grouped by guideline (one phase per guideline, one task per finding, plus one task per `human` criterion). Do not open issues or PRs unless asked.

**Security:** if a finding could be exploited (for example an authentication bypass found while checking 3.3.8), leave it out of the report and tell the user privately to follow the repository security policy (private advisory, no public issue or PR).
