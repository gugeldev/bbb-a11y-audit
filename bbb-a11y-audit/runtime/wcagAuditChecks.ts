import { Page as PlaywrightPage } from '@playwright/test';

import { Box, errorMessage, pressEscape, settle } from './wcagAuditRecorder';

/**
 * Custom checks of the runtime layer: what axe-core cannot see because it needs the page to be
 * resized, restyled, typed into or walked with the keyboard. Each check returns raw data; the agent
 * decides whether it is a finding. Code inside `page.evaluate` runs in the browser and must not use
 * anything from this module.
 */

const REFLOW_WIDTH = 320;
const MAX_REFLOW_OFFENDERS = 15;
const MAX_CLIPPED = 25;
const TOOLTIP_DELAY_MS = 700;

// WCAG 1.4.12 minimum spacing the content must survive.
const TEXT_SPACING_CSS = `* { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; }
      p { margin-bottom: 2em !important; }`;

// ARIA attributes that expose name, role and state (4.1.2), compared before and after an action.
const STATE_ATTRIBUTES = [
  'aria-pressed',
  'aria-expanded',
  'aria-checked',
  'aria-selected',
  'aria-current',
  'aria-disabled',
  'aria-label',
  'aria-haspopup',
  'role',
  'title',
];
const SELECTION_ATTRIBUTES = ['role', 'aria-checked', 'aria-selected', 'aria-current', 'aria-label'];
const TOOLTIP_SELECTORS = ['[role="tooltip"]', '[data-tippy-root]', '.MuiTooltip-popper'];

/**
 * Runs a check that opens something from `trigger`. On failure, closes whatever is open with Escape
 * (so the next check starts clean) and returns the error in place of the result.
 */
async function fromTrigger<T extends object>(page: PlaywrightPage, trigger: string, run: () => Promise<T>) {
  try {
    return await run();
  } catch (err) {
    await pressEscape(page);
    return { trigger, error: errorMessage(err) };
  }
}

/** 1.4.10 Reflow: at 320 CSS px wide nothing should need horizontal scrolling. */
export async function checkReflow(page: PlaywrightPage) {
  const original = page.viewportSize();
  await page.setViewportSize({ width: REFLOW_WIDTH, height: 800 });
  await settle(page, 2);
  const result = await page.evaluate((maxOffenders) => {
    const overflowing = Array.from(document.querySelectorAll<HTMLElement>('body *')).filter((el) => {
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.right > window.innerWidth + 1 && getComputedStyle(el).visibility !== 'hidden';
    });
    // Only the outermost element of each overflowing subtree: its children overflow because of it.
    const offenders = overflowing
      .filter((el) => !overflowing.some((other) => other !== el && other.contains(el)))
      .slice(0, maxOffenders)
      .map((el) => ({
        tag: el.tagName.toLowerCase(),
        id: el.id || undefined,
        dataTest: el.getAttribute('data-test') || el.getAttribute('data-testid') || undefined,
        className: typeof el.className === 'string' ? el.className.slice(0, 120) : undefined,
        right: Math.round(el.getBoundingClientRect().right),
      }));
    return {
      viewportWidth: window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      offenders,
    };
  }, MAX_REFLOW_OFFENDERS);
  if (original) await page.setViewportSize(original);
  await settle(page);
  return {
    ...result,
    horizontalScroll: result.scrollWidth > result.viewportWidth + 1,
  };
}

/** Elements that clip their own text: overflow hidden or clip, and content larger than the box. */
function findClippedText(page: PlaywrightPage) {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>('body *'))
      .filter((el) => {
        const style = getComputedStyle(el);
        const clips = ['hidden', 'clip'].includes(style.overflowX) || ['hidden', 'clip'].includes(style.overflowY);
        const hasText = Array.from(el.childNodes).some(
          (node) => node.nodeType === Node.TEXT_NODE && (node.textContent || '').trim().length > 0,
        );
        const overflows = el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1;
        return clips && hasText && el.offsetParent !== null && overflows;
      })
      .map((el) => {
        const r = el.getBoundingClientRect();
        return {
          tag: el.tagName.toLowerCase(),
          dataTest: el.closest('[data-test]')?.getAttribute('data-test') || undefined,
          className: typeof el.className === 'string' ? el.className.slice(0, 120) : undefined,
          text: (el.textContent || '').trim().slice(0, 80),
          box: {
            x: Math.round(r.left),
            y: Math.round(r.top),
            w: Math.round(r.width),
            h: Math.round(r.height),
          },
        };
      }),
  );
}

/** 1.4.12 Text Spacing: apply the WCAG spacing and list text that becomes clipped because of it. */
export async function checkTextSpacing(page: PlaywrightPage) {
  const before = await findClippedText(page);
  const spacing = await page.addStyleTag({ content: TEXT_SPACING_CSS });
  await settle(page);
  const after = await findClippedText(page);
  await spacing.evaluate((node) => (node as HTMLElement).remove());
  await settle(page);

  const identity = (item: { tag: string; className?: string; text: string }) =>
    `${item.tag}|${item.className}|${item.text}`;
  const clippedBefore = new Set(before.map(identity));
  return {
    newlyClipped: after.filter((item) => !clippedBefore.has(identity(item))).slice(0, MAX_CLIPPED),
  };
}

/** State attributes of the element at `selector`, or of whatever now sits where it was (buttons often swap). */
async function stateAt(page: PlaywrightPage, selector: string, fallback?: Box | null) {
  return page.evaluate(
    ({ sel, attributes, box }) => {
      let el = document.querySelector(sel) as HTMLElement | null;
      if (!el && box) {
        const hit = document.elementFromPoint(box.x + box.w / 2, box.y + box.h / 2);
        el = (hit?.closest('button,[role],a,input') as HTMLElement | null) || null;
      }
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const state: Record<string, string | null> = {
        tag: el.tagName.toLowerCase(),
        dataTest: el.getAttribute('data-test') || el.getAttribute('data-testid'),
        text: (el.textContent || '').trim().slice(0, 60),
        box: JSON.stringify({
          x: Math.round(r.left),
          y: Math.round(r.top),
          w: Math.round(r.width),
          h: Math.round(r.height),
        }),
      };
      attributes.forEach((attribute) => {
        state[attribute] = el!.getAttribute(attribute);
      });
      return state;
    },
    { sel: selector, attributes: STATE_ATTRIBUTES, box: fallback || null },
  );
}

/**
 * 4.1.2 states: activate a toggle or a menu trigger and report which ARIA attributes changed.
 * A toggle that changes visually but not in ARIA fails 4.1.2.
 */
export async function checkStateChange(page: PlaywrightPage, trigger: string, restore: 'click' | 'escape') {
  return fromTrigger(page, trigger, async () => {
    const before = await stateAt(page, trigger);
    if (!before) throw new Error('trigger not found');
    const box = before.box ? (JSON.parse(before.box) as Box) : null;
    await page.locator(trigger).first().click();
    await settle(page);
    const after = await stateAt(page, trigger, box);
    const changedAttributes = STATE_ATTRIBUTES.filter((a) => (before[a] ?? null) !== (after?.[a] ?? null));

    if (restore === 'escape') await page.keyboard.press('Escape');
    else if (after?.dataTest) await page.locator(`[data-test="${after.dataTest}"]`).first().click();
    else await page.locator(trigger).first().click();
    await settle(page);
    return {
      trigger,
      before,
      after,
      changedAttributes,
      swappedElement: before.dataTest !== after?.dataTest,
    };
  });
}

/** Items matching `itemSelector` with how each exposes being the current choice. */
function readMenuItems(page: PlaywrightPage, itemSelector: string) {
  return page.evaluate(
    ({ sel, attributes }) =>
      Array.from(document.querySelectorAll(sel)).map((el) => {
        const item: Record<string, string | null> = {
          id: el.id || null,
          text: (el.textContent || '').trim().slice(0, 60),
        };
        attributes.forEach((attribute) => {
          item[attribute] = el.getAttribute(attribute);
        });
        // Text a screen reader also gets: aria-describedby targets and visually hidden spans.
        item.describedBy = (el.getAttribute('aria-describedby') || '')
          .split(/\s+/)
          .filter(Boolean)
          .map((id) => document.getElementById(id)?.textContent?.trim() || `(missing id ${id})`)
          .join(' | ');
        return item;
      }),
    { sel: itemSelector, attributes: SELECTION_ATTRIBUTES },
  );
}

/**
 * 4.1.2 selection: open a menu, pick a different item, reopen it and report how the current choice
 * is exposed (aria-checked / aria-selected / aria-current / role) before and after.
 */
export async function checkMenuSelection(page: PlaywrightPage, trigger: string, itemSelector: string) {
  return fromTrigger(page, trigger, async () => {
    await page.locator(trigger).first().click();
    await settle(page);
    const before = await readMenuItems(page, itemSelector);
    const items = page.locator(itemSelector);
    if ((await items.count()) < 2) throw new Error(`fewer than two items match ${itemSelector}`);
    const target = items.nth(1);
    const picked = ((await target.textContent()) || '').trim().slice(0, 60);
    await target.click();
    await settle(page, 2);
    await page.keyboard.press('Escape');
    await page.locator(trigger).first().click();
    await settle(page);
    const after = await readMenuItems(page, itemSelector);
    await page.keyboard.press('Escape');
    return { trigger, picked, before, after };
  });
}

function describeFocused(page: PlaywrightPage) {
  return page.evaluate(() => {
    const active = document.activeElement;
    if (!active || active === document.body) return 'body';
    const dataTest = active.getAttribute('data-test') || active.getAttribute('data-testid');
    return `${active.tagName.toLowerCase()}${active.id ? `#${active.id}` : ''}${dataTest ? `[data-test=${dataTest}]` : ''}`;
  });
}

/**
 * 2.4.3 Focus Order: open a menu or modal from its trigger with the keyboard, close it with Escape,
 * and report where focus went. Focus should come back to the trigger.
 */
export async function checkFocusReturn(page: PlaywrightPage, trigger: string) {
  return fromTrigger(page, trigger, async () => {
    const triggerElement = page.locator(trigger).first();
    await triggerElement.focus();
    const triggerFocusable = await triggerElement.evaluate((el) => el === document.activeElement);
    await page.keyboard.press('Enter');
    await settle(page);
    const focusAfterOpen = await describeFocused(page);
    await page.keyboard.press('Escape');
    await settle(page);
    const returnedToTrigger = await triggerElement.evaluate(
      (el) => el === document.activeElement || el.contains(document.activeElement),
    );
    return {
      trigger,
      triggerFocusable,
      focusAfterOpen,
      returnedToTrigger,
      focusAfterClose: await describeFocused(page),
    };
  });
}

/**
 * 1.4.13 Content on Hover or Focus: for each trigger, check that its tooltip appears on hover and on
 * keyboard focus, that Escape dismisses it without moving the pointer, and that it stays while the
 * pointer moves onto it. Tooltips already on screen before the hover (persistent hints) are ignored.
 */
export async function checkHoverFocus(page: PlaywrightPage, triggers: string[]) {
  const newTooltips = page.locator(TOOLTIP_SELECTORS.map((s) => `${s}:not([data-a11y-pre]):visible`).join(', '));
  const markTooltipsOnScreen = () =>
    page.evaluate((selectors) => {
      document.querySelectorAll('[data-a11y-pre]').forEach((el) => el.removeAttribute('data-a11y-pre'));
      document.querySelectorAll(selectors.join(',')).forEach((el) => el.setAttribute('data-a11y-pre', '1'));
    }, TOOLTIP_SELECTORS);
  const tooltipShown = async () => (await newTooltips.count()) > 0;
  const waitTooltipGone = async (timeoutMs: number) => {
    const deadline = Date.now() + timeoutMs;
    while ((await tooltipShown()) && Date.now() < deadline) await page.waitForTimeout(100);
    return !(await tooltipShown());
  };
  const reset = async () => {
    await page.mouse.move(1, 1);
    await page.keyboard.press('Escape');
    await waitTooltipGone(1500);
    await page.waitForTimeout(300);
    await markTooltipsOnScreen();
  };

  const results: Array<Record<string, unknown>> = [];
  for (const trigger of triggers) {
    const result: Record<string, unknown> = { trigger };
    try {
      const triggerElement = page.locator(trigger).first();
      if (!(await triggerElement.isVisible())) throw new Error('trigger not visible');

      await reset();
      await triggerElement.hover();
      await page.waitForTimeout(TOOLTIP_DELAY_MS);
      result.appearsOnHover = await tooltipShown();
      if (result.appearsOnHover) {
        result.text = ((await newTooltips.first().textContent()) || '').trim().slice(0, 80);
        await page.keyboard.press('Escape');
        result.dismissibleWithEscape = await waitTooltipGone(1000);

        await reset();
        await triggerElement.hover();
        await page.waitForTimeout(TOOLTIP_DELAY_MS);
        const tooltip = await newTooltips.first().boundingBox();
        if (tooltip) {
          await page.mouse.move(tooltip.x + tooltip.width / 2, tooltip.y + tooltip.height / 2, { steps: 8 });
          await page.waitForTimeout(500);
          result.hoverable = await tooltipShown();
        }
      }

      await reset();
      await triggerElement.focus();
      await page.waitForTimeout(TOOLTIP_DELAY_MS);
      result.appearsOnFocus = await tooltipShown();
    } catch (err) {
      result.error = errorMessage(err);
    }
    results.push(result);
  }
  await page.mouse.move(1, 1);
  await page.keyboard.press('Escape');
  return results;
}

/** Describes the focused element: name, box, and the candidate problems of 2.4.7 and 2.4.11. */
function describeFocusStop(page: PlaywrightPage) {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body) return { tag: 'body' } as Record<string, unknown>;
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    const onTop = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    const visible = rect.width > 0 && rect.height > 0;
    const labelledBy = el.getAttribute('aria-labelledby');
    const name =
      el.getAttribute('aria-label') ||
      (labelledBy && document.getElementById(labelledBy)?.textContent) ||
      el.textContent ||
      el.getAttribute('title') ||
      (el as HTMLInputElement).placeholder ||
      '';
    return {
      tag: el.tagName.toLowerCase(),
      role: el.getAttribute('role') || undefined,
      name: name.trim().slice(0, 60),
      dataTest: el.getAttribute('data-test') || el.getAttribute('data-testid') || undefined,
      id: el.id || undefined,
      visible,
      box: {
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        w: Math.round(rect.width),
        h: Math.round(rect.height),
      },
      // Candidate only: focus may still show through background, border or a child.
      noOutlineOrShadow: (style.outlineStyle === 'none' || style.outlineWidth === '0px') && style.boxShadow === 'none',
      obscured: visible && !!onTop && onTop !== el && !el.contains(onTop) && !onTop.contains(el),
      signature: `${el.tagName}|${el.id}|${el.getAttribute('data-test')}|${Math.round(rect.left)},${Math.round(rect.top)}`,
    } as Record<string, unknown>;
  });
}

/**
 * 2.1.1 / 2.1.2 / 2.4.3 / 2.4.7 / 2.4.11: walk the page with Tab and describe every focus stop.
 * Stops when focus comes back to the first stop (a full cycle) or stays on the same element for
 * three presses in a row (a possible keyboard trap).
 */
export async function checkKeyboard(page: PlaywrightPage, maxStops = 80) {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const stops: Array<Record<string, unknown>> = [];
  let possibleTrap = false;

  for (let i = 0; i < maxStops; i++) {
    await page.keyboard.press('Tab');
    await page.waitForTimeout(120);
    const stop = await describeFocusStop(page);
    const lastTwo = stops.slice(-2);
    if (lastTwo.length === 2 && lastTwo.every((s) => s.signature && s.signature === stop.signature)) {
      possibleTrap = true;
      stops.push(stop);
      break;
    }
    if (stops.length > 3 && stop.signature && stop.signature === stops[0].signature) break;
    stops.push(stop);
  }
  return { stopCount: stops.length, possibleTrap, stops };
}

// Roles whose children are moved between with arrow keys, so Tab reaching one child is enough.
const COMPOSITE_ROLES = ['tablist', 'radiogroup', 'listbox', 'menu', 'menubar', 'grid', 'tree', 'treegrid', 'toolbar'];
const MAX_UNREACHED = 25;

const INTERACTIVE_SELECTOR = [
  'button',
  'a[href]',
  'input:not([type="hidden"])',
  'select',
  'textarea',
  '[contenteditable="true"]',
  '[tabindex]:not([tabindex="-1"])',
  ...[
    'button',
    'link',
    'checkbox',
    'switch',
    'radio',
    'tab',
    'menuitem',
    'menuitemcheckbox',
    'menuitemradio',
    'option',
    'slider',
    'combobox',
    'textbox',
    'spinbutton',
  ].map((role) => `[role="${role}"]`),
].join(',');

/**
 * Marks every control already on the page before a state opens, so `checkStateKeyboard` can tell
 * which controls the state added. Run it before the state's `enter` (AuditRecorder.stateCheck.prepare).
 */
export async function markStateBaseline(page: PlaywrightPage) {
  await page
    .evaluate((selector) => {
      const deepAll = (root: ParentNode, sel: string): Element[] => {
        const found = Array.from(root.querySelectorAll(sel));
        const own = (root as Element).shadowRoot;
        if (own) found.push(...deepAll(own, sel));
        root.querySelectorAll('*').forEach((node) => {
          if (node.shadowRoot) found.push(...deepAll(node.shadowRoot, sel));
        });
        return found;
      };
      deepAll(document, '[data-a11y-base]').forEach((el) => el.removeAttribute('data-a11y-base'));
      document.documentElement.setAttribute('data-a11y-baseline', '');
      // Only what is visible counts as already there: menus stay mounted (hidden) while closed.
      const shown = (el: Element) => {
        const r = el.getBoundingClientRect();
        const st = getComputedStyle(el);
        return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none';
      };
      deepAll(document, selector)
        .filter(shown)
        .forEach((el) => el.setAttribute('data-a11y-base', ''));
    }, INTERACTIVE_SELECTOR)
    .catch(() => undefined);
}

/**
 * Marks the container of the state that is on top (an open dialog, menu, listbox or popover) and
 * indexes what can be operated inside it. Returns null when nothing is open on top of the page:
 * main screens get the full-page walk of `checkKeyboard` instead.
 */
function markStateContainer(page: PlaywrightPage, compositeRoles: string[]) {
  return page.evaluate(
    ([composite, interactiveSelector]) => {
      document.querySelectorAll('[data-a11y-k]').forEach((el) => el.removeAttribute('data-a11y-k'));
      document.querySelectorAll('[data-a11y-container]').forEach((el) => el.removeAttribute('data-a11y-container'));
      const visible = (el: Element) => {
        const r = el.getBoundingClientRect();
        const s = getComputedStyle(el);
        return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
      };
      const candidates = Array.from(
        document.querySelectorAll(
          'dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"], [role="menu"], [role="listbox"], .MuiPopover-paper, .MuiMenu-paper',
        ),
      ).filter((el) => visible(el) && el.getAttribute('aria-hidden') !== 'true');
      // Controls the state added (not marked by markStateBaseline): modals, menus, popovers and side
      // panels without a dialog or menu role are found this way.
      // Open shadow roots (e.g. the emoji picker) are searched too.
      const deepAll = (root: ParentNode, selector: string): Element[] => {
        const found = Array.from(root.querySelectorAll(selector));
        const own = (root as Element).shadowRoot;
        if (own) found.push(...deepAll(own, selector));
        root.querySelectorAll('*').forEach((el) => {
          if (el.shadowRoot) found.push(...deepAll(el.shadowRoot, selector));
        });
        return found;
      };
      deepAll(document, '[data-a11y-k]').forEach((el) => el.removeAttribute('data-a11y-k'));
      const baselineTaken = document.documentElement.hasAttribute('data-a11y-baseline');
      const added = baselineTaken
        ? deepAll(document, interactiveSelector).filter(
            (el) => !el.hasAttribute('data-a11y-base') && visible(el) && !el.closest('[aria-hidden="true"]'),
          )
        : [];
      let container: Element | null = null;
      let source = 'role';
      // A role container that holds what the state added, else the last one (portals append to body).
      const hostOf = (el: Element) => ((el.getRootNode() as ShadowRoot).host as Element | undefined) || null;
      // contains() that also crosses shadow roots
      const holds = (outer: Element, inner: Element) => {
        for (let el: Element | null = inner; el; el = el.parentElement || hostOf(el)) if (el === outer) return true;
        return false;
      };
      const withAdded = candidates.filter((el) => added.some((a) => holds(el, a)));
      if (withAdded.length) container = withAdded[withAdded.length - 1];
      else if (added.length) {
        // Deepest element that contains everything the state added.
        const holdsAll = (el: Element) => added.every((a) => holds(el, a));
        let common: Element | null = added[0].parentElement || hostOf(added[0]);
        while (common && !holdsAll(common)) common = common.parentElement || hostOf(common);
        container = common;
        source = 'added-content';
      } else if (candidates.length) {
        // Nothing new appeared (a menu kept mounted, a modal already open): the dialog/menu on top.
        container = candidates[candidates.length - 1];
      } else {
        // A side panel that was already open before the state (poll results, private chat…).
        const panels = Array.from(
          document.querySelectorAll('[data-test="sidebarContentMain"], [data-test="sidebarContentAuxiliary"]'),
        ).filter(visible);
        if (panels.length) {
          container = panels[panels.length - 1];
          source = 'panel';
        }
      }
      if (!container) return null;
      container.setAttribute('data-a11y-container', '');
      const describe = (el: Element) => {
        const r = el.getBoundingClientRect();
        const labelledBy = el.getAttribute('aria-labelledby');
        const name =
          el.getAttribute('aria-label') ||
          (labelledBy && document.getElementById(labelledBy)?.textContent) ||
          (el as HTMLElement).innerText ||
          el.getAttribute('title') ||
          (el as HTMLInputElement).placeholder ||
          '';
        return {
          tag: el.tagName.toLowerCase(),
          role: el.getAttribute('role') || undefined,
          name: name.trim().replace(/\s+/g, ' ').slice(0, 60),
          dataTest: el.getAttribute('data-test') || el.getAttribute('data-testid') || undefined,
          box: {
            x: Math.round(r.left),
            y: Math.round(r.top),
            w: Math.round(r.width),
            h: Math.round(r.height),
          },
        };
      };
      // interactiveSelector comes from INTERACTIVE_SELECTOR (passed in: evaluate cannot see module scope).
      const items = deepAll(container, interactiveSelector).filter(
        (el) =>
          visible(el) &&
          !(el as HTMLButtonElement).disabled &&
          el.getAttribute('aria-disabled') !== 'true' &&
          !el.closest('[aria-hidden="true"], [inert]') &&
          // a native input wrapped by a role element (MUI switch) is one control, keep the input only
          !(el.getAttribute('role') && el.querySelector('input, button, select, textarea')),
      );
      items.forEach((el, i) => el.setAttribute('data-a11y-k', String(i)));
      const groupOf = (el: Element) => {
        const group = el.parentElement?.closest(composite.map((role) => `[role="${role}"]`).join(','));
        return group && container.contains(group) && group !== container ? group : null;
      };
      const groups = new Map<Element, number>();
      const itemGroups = items.map((el) => {
        const group = groupOf(el);
        if (!group) return -1;
        if (!groups.has(group)) groups.set(group, groups.size);
        return groups.get(group) as number;
      });
      // Regions with content hidden behind a scrollbar: reachable only if focus can get inside them.
      const scrollables = Array.from(container.querySelectorAll('*'))
        .concat(container)
        .filter((el) => {
          const s = getComputedStyle(el);
          const y = /(auto|scroll)/.test(s.overflowY) && el.scrollHeight > el.clientHeight + 4;
          const x = /(auto|scroll)/.test(s.overflowX) && el.scrollWidth > el.clientWidth + 4;
          return visible(el) && (x || y);
        })
        .map((el) => ({
          ...describe(el),
          focusable: (el as HTMLElement).tabIndex >= 0,
          itemIndexes: items.flatMap((item, i) => (el.contains(item) ? [i] : [])),
        }));
      const role = container.getAttribute('role') || container.tagName.toLowerCase();
      return {
        source,
        added: added.length,
        container: {
          ...describe(container),
          modal: container.getAttribute('aria-modal') === 'true' || container.tagName === 'DIALOG',
        },
        kind: role === 'menu' || role === 'listbox' ? 'arrows' : 'tab',
        items: items.map(describe),
        itemGroups,
        scrollables,
      };
    },
    [compositeRoles, INTERACTIVE_SELECTOR] as const,
  );
}

/** Where focus is now, relative to the marked container. */
function focusInContainer(page: PlaywrightPage) {
  return page.evaluate(() => {
    // Follow focus into open shadow roots (the active element of the page is only the shadow host).
    let el = document.activeElement as HTMLElement | null;
    while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement as HTMLElement;
    const container = document.querySelector('[data-a11y-container]');
    if (!el || el === document.body) return { where: 'body' as const, k: -1, signature: 'body' };
    const hostOf = (node: Element) => ((node.getRootNode() as ShadowRoot).host as Element | undefined) || null;
    let k = -1;
    let inside = false;
    for (let up: Element | null = el; up; up = up.parentElement || hostOf(up)) {
      if (k < 0 && up.hasAttribute('data-a11y-k')) k = Number(up.getAttribute('data-a11y-k'));
      if (up === container) inside = true;
    }
    const r = el.getBoundingClientRect();
    let where: 'gone' | 'inside' | 'outside' = 'gone';
    if (container) where = inside ? 'inside' : 'outside';
    return {
      where,
      k,
      name: (el.getAttribute('aria-label') || el.innerText || el.getAttribute('title') || '').trim().slice(0, 60),
      role: el.getAttribute('role') || el.tagName.toLowerCase(),
      dataTest: el.getAttribute('data-test') || undefined,
      signature: `${el.tagName}|${el.id}|${el.getAttribute('data-test')}|${Math.round(r.left)},${Math.round(r.top)}`,
    };
  });
}

/**
 * 2.1.1 / 2.1.2 / 2.4.3 for the state just opened: a dialog, menu, listbox or popover. Walks the
 * container on top with Tab (with ArrowDown for menus and listboxes) and lists, as candidates, the
 * controls and scrollable regions inside it that the keyboard never reached, whether focus left a
 * modal, and possible traps. A control inside a composite widget (tabs, radio group, toolbar…)
 * counts as reached when another control of the same widget was, since arrow keys move inside it.
 * Returns `{ container: null }` when nothing is open on top of the page.
 */
export async function checkStateKeyboard(page: PlaywrightPage, maxStops = 60) {
  const marked = await markStateContainer(page, COMPOSITE_ROLES);
  if (!marked) return { container: null };
  const key = marked.kind === 'arrows' ? 'ArrowDown' : 'Tab';
  const limit = Math.min(maxStops, marked.items.length * 2 + 4);
  const reached = new Set<number>();
  const stops: Array<Awaited<ReturnType<typeof focusInContainer>>> = [];
  let possibleTrap = false;
  let leftContainer: Awaited<ReturnType<typeof focusInContainer>> | null = null;

  // Where the state put focus when it opened (2.4.3 evidence), then walk from its first control so
  // controls placed before the initial focus are not missed.
  const initialFocus = await focusInContainer(page);
  const startedAtFirst = await page
    .evaluate((arrows) => {
      const container = document.querySelector('[data-a11y-container]');
      const deepAll = (root: ParentNode, sel: string): Element[] => {
        const found = Array.from(root.querySelectorAll(sel));
        const own = (root as Element).shadowRoot;
        if (own) found.push(...deepAll(own, sel));
        root.querySelectorAll('*').forEach((node) => {
          if (node.shadowRoot) found.push(...deepAll(node.shadowRoot, sel));
        });
        return found;
      };
      const first = (container ? (deepAll(container, '[data-a11y-k]') as HTMLElement[]) : []).find((el) =>
        arrows ? true : el.tabIndex >= 0,
      );
      if (!first) return false;
      first.focus();
      return document.activeElement === first;
    }, marked.kind === 'arrows')
    .catch(() => false);
  const start = await focusInContainer(page);
  if (start.where === 'inside') {
    stops.push(start);
    if (start.k >= 0) reached.add(start.k);
  }
  for (let i = 0; i < limit; i++) {
    await page.keyboard.press(key);
    await page.waitForTimeout(120);
    const stop = await focusInContainer(page);
    if (stop.where === 'gone') break;
    // Leaving a non-modal popover with Tab is allowed; leaving a modal dialog is not (2.4.3).
    if (stop.where === 'outside') {
      leftContainer = stop;
      break;
    }
    // Focus on <body> (between the page and the browser UI) is only recorded if nothing better is.
    if (stop.where === 'body') leftContainer = leftContainer || stop;
    else {
      const lastTwo = stops.slice(-2);
      if (lastTwo.length === 2 && lastTwo.every((s) => s.signature === stop.signature)) {
        // Menus may stop on the last item instead of wrapping: that is not a trap.
        possibleTrap = key === 'Tab';
        break;
      }
      if (stops.length > 1 && stop.signature === stops[0].signature) break;
      stops.push(stop);
      if (stop.k >= 0) reached.add(stop.k);
    }
  }

  const reachedGroups = new Set([...reached].map((k) => marked.itemGroups[k]).filter((g) => g >= 0));
  const isReached = (k: number) =>
    reached.has(k) || (marked.itemGroups[k] >= 0 && reachedGroups.has(marked.itemGroups[k]));
  const unreached = marked.items.flatMap((item, k) => (isReached(k) ? [] : [item])).slice(0, MAX_UNREACHED);
  const scrollableUnreachable = marked.scrollables
    .filter((region) => !region.focusable && !region.itemIndexes.some(isReached))
    .map(({ itemIndexes, ...region }) => ({
      ...region,
      controlsInside: itemIndexes.length,
    }));

  await page
    .evaluate(() => {
      const deepAll = (root: ParentNode, sel: string): Element[] => {
        const found = Array.from(root.querySelectorAll(sel));
        const own = (root as Element).shadowRoot;
        if (own) found.push(...deepAll(own, sel));
        root.querySelectorAll('*').forEach((node) => {
          if (node.shadowRoot) found.push(...deepAll(node.shadowRoot, sel));
        });
        return found;
      };
      deepAll(document, '[data-a11y-k],[data-a11y-container],[data-a11y-base]').forEach((el) => {
        el.removeAttribute('data-a11y-k');
        el.removeAttribute('data-a11y-container');
        el.removeAttribute('data-a11y-base');
      });
      document.documentElement.removeAttribute('data-a11y-baseline');
    })
    .catch(() => undefined);
  return {
    container: marked.container,
    // 'role': a dialog/menu/listbox/popover; 'added-content': the controls the state added (no such role);
    // 'panel': an already open side panel
    source: marked.source,
    key,
    initialFocus:
      initialFocus.where === 'inside'
        ? {
            name: initialFocus.name,
            role: initialFocus.role,
            dataTest: initialFocus.dataTest,
          }
        : initialFocus.where,
    startedAtFirst,
    controls: marked.items.length,
    reachedCount: marked.items.length - marked.items.filter((_, k) => !isReached(k)).length,
    stops: stops.map(({ name, role, dataTest }) => ({ name, role, dataTest })),
    unreached,
    scrollableUnreachable,
    leftContainer: leftContainer && {
      where: leftContainer.where,
      name: 'name' in leftContainer ? leftContainer.name : undefined,
    },
    leftModal: !!leftContainer && leftContainer.where === 'outside' && marked.container.modal,
    possibleTrap,
  };
}

// ---------------------------------------------------------------------------------------------
// What a screen reader says (1.3.1, 1.3.2, 2.4.3, 2.4.6, 2.5.3, 4.1.2)
//
// axe and the keyboard walk check that names, roles and focus exist. They do not check what is
// actually spoken: in which order, whether the name matches what is on screen, whether the
// description belongs to the control, whether several controls say the same thing. Every problem
// found by hand after the first phase-1 audit was one of these (chat actions read before the
// message, "Unpin app" read before the app name, a tooltip read as another button's description,
// "Locked" hidden by the list item's aria-label). This check collects candidates for them; the
// agent confirms each one in the code.
// ---------------------------------------------------------------------------------------------

const SPOKEN_CONTROL_ROLES = new Set([
  'button',
  'link',
  'checkbox',
  'switch',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'tab',
  'option',
  'radio',
  'combobox',
  'textbox',
  'slider',
  'spinbutton',
  'treeitem',
]);
const SPOKEN_CONTAINER_ROLES = new Set([
  'list',
  'listbox',
  'grid',
  'table',
  'tree',
  'menu',
  'menubar',
  'tablist',
  'toolbar',
  'group',
  'region',
  'dialog',
  'alertdialog',
  'navigation',
  'complementary',
  'main',
  'form',
  'radiogroup',
]);
// Items whose content and actions are read together (a chat message, a participant, an app tile).
const SPOKEN_ITEM_SELECTOR = [
  '[role="listitem"]',
  'li',
  '[role="option"]',
  '[role="row"]',
  '[role="gridcell"]',
  '[role="article"]',
  'article',
  '[role="treeitem"]',
  '[data-a11y-audit-item]',
].join(',');
const MAX_SPOKEN_ITEMS_REVEALED = 12;
const MAX_SPOKEN_CANDIDATES = 20;
const REVEAL_WAIT_MS = 250;

interface AxNodeLite {
  nodeId: string;
  ignored?: boolean;
  role?: { value?: string };
  name?: { value?: string };
  description?: { value?: string };
  parentId?: string;
  childIds?: string[];
  backendDOMNodeId?: number;
}

/**
 * Marks repeated items that have no list semantics (e.g. app tiles rendered as plain divs): two or
 * more siblings built by the same component (same class list) that each hold a control and text.
 * Runs in the browser.
 */
function markRepeatedItems() {
  document.querySelectorAll('[data-a11y-audit-item]').forEach((el) => el.removeAttribute('data-a11y-audit-item'));
  const interactive =
    'button, a[href], input, select, textarea, [role="button"], [role="link"], [tabindex]:not([tabindex="-1"])';
  let marked = 0;
  document.querySelectorAll('body *').forEach((parent) => {
    const children = Array.from(parent.children).filter((c) => c.getAttribute('class'));
    if (children.length < 2) return;
    const byClass = new Map<string, Element[]>();
    children.forEach((c) => {
      const key = `${c.tagName}|${c.getAttribute('class')}`;
      byClass.set(key, [...(byClass.get(key) || []), c]);
    });
    byClass.forEach((group) => {
      if (group.length < 2) return;
      group.forEach((c) => {
        if (c.querySelector(interactive) && (c.textContent || '').trim().length > 1) {
          c.setAttribute('data-a11y-audit-item', '');
          marked += 1;
        }
      });
    });
  });
  return marked;
}

/** Visible text the user sees, and order problems, inside one item. Runs in the browser. */
function scanItemsInPage({ itemSelector, onlyMarked }: { itemSelector: string; onlyMarked: boolean }) {
  const isHidden = (el: Element) => {
    if (el.closest('[aria-hidden="true"]')) return true;
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return true;
    const rect = (el as HTMLElement).getBoundingClientRect();
    return rect.width === 0 && rect.height === 0;
  };
  const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) || [];
  const describe = (el: Element) => {
    const rect = el.getBoundingClientRect();
    return {
      tag: el.tagName.toLowerCase(),
      role: el.getAttribute('role') || undefined,
      dataTest: el.getAttribute('data-test') || el.getAttribute('data-testid') || undefined,
      className:
        (el.getAttribute('class') || '')
          .split(/\s+/)
          .filter((c) => c.startsWith('bbb-'))
          .join(' ') || undefined,
      box: { x: Math.round(rect.left), y: Math.round(rect.top), w: Math.round(rect.width), h: Math.round(rect.height) },
    };
  };
  const nameOf = (el: Element) => {
    const labelledBy = el.getAttribute('aria-labelledby');
    if (labelledBy) {
      return labelledBy
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent || '')
        .join(' ')
        .trim();
    }
    return (el.getAttribute('aria-label') || '').trim();
  };
  const interactive =
    'button, a[href], input, select, textarea, [role="button"], [role="link"], [role="menuitem"], [role="switch"], [role="checkbox"], [tabindex]:not([tabindex="-1"])';
  // Inside a control within the item. Ancestors outside the item (a focusable list wrapper) and the
  // item itself do not count, or every text node of an item in a tabindex="0" list is skipped.
  const insideControl = (el: Element, item: Element) => {
    for (let e: Element | null = el; e && e !== item; e = e.parentElement) {
      if (e.matches(interactive)) return true;
    }
    return false;
  };

  const items = Array.from(document.querySelectorAll(itemSelector)).filter(
    (el) => (!onlyMarked || el.hasAttribute('data-a11y-audit-revealed')) && !isHidden(el),
  );
  const orderBeforeContent: unknown[] = [];
  const hiddenVisibleText: unknown[] = [];

  items.forEach((item) => {
    // 1.3.2 / 2.4.3: an overlaid control (absolute or fixed) that comes before the item's text in
    // the DOM is read and focused before the content it acts on, though on screen it sits on top.
    // Overlaid if the control or one of its ancestors up to the item is taken out of the flow.
    const isOverlaid = (control: Element) => {
      for (let el: Element | null = control; el && el !== item; el = el.parentElement) {
        const position = getComputedStyle(el).position;
        if (position === 'absolute' || position === 'fixed') return true;
      }
      return false;
    };
    const walker = document.createTreeWalker(item, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    let firstControl: Element | null = null;
    let firstText: string | null = null;
    let controlBeforeText = false;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.nodeType === Node.TEXT_NODE) {
        const parent = node.parentElement;
        if (!parent || isHidden(parent)) continue;
        // Text inside a control normally is not the item's content, except when an overlaid control
        // comes first and the content is itself a control (an app tile: pin button, then the open
        // button holding the app name).
        const inControl = insideControl(parent, item);
        const inOtherControl = inControl && firstControl && !firstControl.contains(parent) && isOverlaid(firstControl);
        if (inControl && !inOtherControl) continue;
        if ((node.textContent || '').trim().length > 1) {
          firstText = (node.textContent || '').trim().slice(0, 60);
          break;
        }
      } else if (!firstControl && (node as Element).matches(interactive) && !isHidden(node as Element)) {
        firstControl = node as Element;
        controlBeforeText = true;
      }
    }
    if (controlBeforeText && firstControl && firstText) {
      const overlaid = isOverlaid(firstControl);
      orderBeforeContent.push({
        item: describe(item),
        control: {
          ...describe(firstControl),
          name: (nameOf(firstControl) || firstControl.textContent || '').trim().slice(0, 60),
        },
        firstText,
        overlaid,
      });
    }

    // 1.3.1 / 2.5.3: an aria-label (or aria-labelledby) replaces the item's content, and visible
    // words on screen are not in it (e.g. "Locked", "Presenter" under a participant's name).
    const name = nameOf(item);
    if (name) {
      const visible: string[] = [];
      const textWalker = document.createTreeWalker(item, NodeFilter.SHOW_TEXT);
      for (let node = textWalker.nextNode(); node; node = textWalker.nextNode()) {
        const parent = node.parentElement;
        if (parent && !isHidden(parent) && !insideControl(parent, item)) visible.push(node.textContent || '');
      }
      const nameWords = new Set(words(name));
      const missing = Array.from(new Set(words(visible.join(' ')).filter((w) => !nameWords.has(w))));
      if (missing.length) {
        hiddenVisibleText.push({ item: describe(item), name: name.slice(0, 80), missing: missing.slice(0, 10) });
      }
    }
  });

  // 4.1.2: references to ids that do not exist or exist more than once (a describedby pointing at
  // the wrong tooltip), and descriptions that only repeat the name.
  const idCount = new Map<string, number>();
  document.querySelectorAll('[id]').forEach((el) => idCount.set(el.id, (idCount.get(el.id) || 0) + 1));
  const brokenReferences: unknown[] = [];
  document.querySelectorAll('[aria-describedby], [aria-labelledby], [aria-controls]').forEach((el) => {
    if (isHidden(el)) return;
    ['aria-describedby', 'aria-labelledby', 'aria-controls'].forEach((attr) => {
      (el.getAttribute(attr) || '')
        .split(/\s+/)
        .filter(Boolean)
        .forEach((id) => {
          const count = idCount.get(id) || 0;
          // aria-controls may point at something not rendered yet (a closed menu): only duplicates.
          if (count > 1 || (count === 0 && attr !== 'aria-controls')) {
            brokenReferences.push({ element: { ...describe(el), name: nameOf(el).slice(0, 60) }, attr, id, count });
          }
        });
    });
  });

  // 2.4.1 / 1.3.1: regions with no name are not landmarks; usually a missing aria-labelledby.
  const unnamedRegions = Array.from(document.querySelectorAll('[role="region"], section'))
    .filter((el) => !isHidden(el) && !nameOf(el) && !el.getAttribute('title'))
    .map((el) => describe(el));

  return { itemsScanned: items.length, orderBeforeContent, hiddenVisibleText, brokenReferences, unnamedRegions };
}

/**
 * Reads the accessibility tree Chromium computes (names and descriptions as a screen reader gets
 * them) and finds controls that say the same thing inside the same container, and descriptions
 * that repeat the name.
 */
async function spokenFromTree(page: PlaywrightPage) {
  const cdp = await page.context().newCDPSession(page);
  try {
    const { nodes } = (await cdp.send('Accessibility.getFullAXTree')) as { nodes: AxNodeLite[] };
    const byId = new Map(nodes.map((n) => [n.nodeId, n]));
    const containerOf = (node: AxNodeLite) => {
      for (
        let p = node.parentId ? byId.get(node.parentId) : undefined;
        p;
        p = p.parentId ? byId.get(p.parentId) : undefined
      ) {
        if (SPOKEN_CONTAINER_ROLES.has(p.role?.value || '')) return p;
      }
      return undefined;
    };
    const groups = new Map<string, { container: string; role: string; name: string; count: number }>();
    const repeatedDescriptions: unknown[] = [];
    nodes.forEach((node) => {
      const role = node.role?.value || '';
      const name = (node.name?.value || '').trim();
      if (node.ignored || !SPOKEN_CONTROL_ROLES.has(role) || !name) return;
      const container = containerOf(node);
      const containerLabel = container
        ? `${container.role?.value} "${(container.name?.value || '').slice(0, 40)}"`
        : 'page';
      const key = `${container?.nodeId || 'page'}|${role}|${name.toLowerCase()}`;
      const group = groups.get(key) || { container: containerLabel, role, name: name.slice(0, 60), count: 0 };
      group.count += 1;
      groups.set(key, group);
      const description = (node.description?.value || '').trim();
      if (description && description.toLowerCase().includes(name.toLowerCase())) {
        repeatedDescriptions.push({
          role,
          name: name.slice(0, 60),
          description: description.slice(0, 80),
          container: containerLabel,
        });
      }
    });
    const duplicateNames = Array.from(groups.values())
      .filter((g) => g.count > 1)
      .sort((a, b) => b.count - a.count);
    return {
      duplicateNames: duplicateNames.slice(0, MAX_SPOKEN_CANDIDATES),
      repeatedDescriptions: repeatedDescriptions.slice(0, MAX_SPOKEN_CANDIDATES),
    };
  } finally {
    await cdp.detach().catch(() => undefined);
  }
}

/**
 * Per state: what a screen reader would say. Before scanning, hovers and focuses the first items of
 * every list so controls that only render on hover or focus (a chat message's action bar) exist.
 * Candidates only; each one is confirmed in the code before it becomes a finding.
 */
export async function checkSpoken(page: PlaywrightPage) {
  const result: Record<string, unknown> = {};
  result.repeatedItemsMarked = await page.evaluate(markRepeatedItems).catch(() => 0);
  // Reveal: hover each item, scan it while its hover-only controls exist, then move on.
  const revealed: Array<Record<string, unknown>> = [];
  const items = page.locator(SPOKEN_ITEM_SELECTOR);
  const count = Math.min(await items.count().catch(() => 0), 60);
  let hovered = 0;
  for (let i = 0; i < count && hovered < MAX_SPOKEN_ITEMS_REVEALED; i += 1) {
    const item = items.nth(i);
    if (!(await item.isVisible().catch(() => false))) continue;
    try {
      await item.hover({ timeout: 1000 });
      await page.waitForTimeout(REVEAL_WAIT_MS);
      await item.evaluate((el) => el.setAttribute('data-a11y-audit-revealed', ''));
      const scan = await page
        .evaluate(scanItemsInPage, { itemSelector: SPOKEN_ITEM_SELECTOR, onlyMarked: true })
        .catch(() => null);
      await item.evaluate((el) => el.removeAttribute('data-a11y-audit-revealed')).catch(() => undefined);
      hovered += 1;
      if (scan && scan.orderBeforeContent.length) {
        revealed.push({ index: i, orderBeforeContent: scan.orderBeforeContent });
      }
    } catch {
      // not hoverable (covered, detached): skip
    }
  }
  await page.mouse.move(1, 1).catch(() => undefined);
  result.revealedOnHover = { hovered, withOrderProblems: revealed };
  // Whole page at rest.
  const atRest = await page
    .evaluate(scanItemsInPage, { itemSelector: SPOKEN_ITEM_SELECTOR, onlyMarked: false })
    .catch((err) => ({ error: String(err).slice(0, 200) }));
  Object.assign(result, { atRest });
  Object.assign(result, await spokenFromTree(page).catch((err) => ({ treeError: String(err).slice(0, 200) })));
  await page
    .evaluate(() =>
      document.querySelectorAll('[data-a11y-audit-item]').forEach((el) => el.removeAttribute('data-a11y-audit-item')),
    )
    .catch(() => undefined);
  return result;
}
