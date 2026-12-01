import { Page as PlaywrightPage } from '@playwright/test';

/**
 * Screen coverage side of the runtime layer. `scripts/inventory.mjs` lists, from the client's
 * source, every surface that can be opened (modals, panels, menus, persistent toasts, tabs, full
 * screens). For every audited state the runtime records here what was actually rendered, so
 * `build-report.mjs` can say which surfaces the run never opened ("Telas não auditadas").
 *
 * What is recorded (states[].extras.surfaces):
 *   dataTests     every data-test/data-testid rendered with a box (on or off screen, not hidden)
 *   layers        dialogs, menus, listboxes and popovers on screen: role, name, data-test
 *   selectedTabs  data-test (or label) of selected tabs
 *   toasts        text of the toasts on screen
 *   openers       data-test of the controls whose popup is open (aria-expanded="true")
 * A state can also be tagged by hand with inventory ids (`StateOptions.inventory`).
 */

const MAX_DATA_TESTS = 2500;

export async function describeSurfaces(page: PlaywrightPage) {
  return page.evaluate((max) => {
    const rendered = (el: Element) => {
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) return false;
      const s = getComputedStyle(el);
      return s.visibility !== 'hidden' && s.display !== 'none';
    };
    const dataTests = new Set<string>();
    for (const el of Array.from(document.querySelectorAll('[data-test],[data-testid]'))) {
      if (dataTests.size >= max) break;
      const v = el.getAttribute('data-test') || el.getAttribute('data-testid');
      if (v && !dataTests.has(v) && rendered(el)) dataTests.add(v);
    }
    const nameOf = (el: Element) => {
      const labelled = el.getAttribute('aria-labelledby');
      const byId = labelled
        ? labelled
            .split(/\s+/)
            .map((id) => document.getElementById(id)?.textContent || '')
            .join(' ')
        : '';
      return (el.getAttribute('aria-label') || byId || '').trim().slice(0, 80);
    };
    const layers = Array.from(
      document.querySelectorAll(
        '[role="dialog"],[role="alertdialog"],.ReactModal__Content,[role="menu"],[role="listbox"],.MuiPopover-paper,[data-radix-popper-content-wrapper]',
      ),
    )
      .filter(rendered)
      .map((el) => ({
        role: el.getAttribute('role') || (el.classList.contains('ReactModal__Content') ? 'dialog' : 'popover'),
        name: nameOf(el),
        dataTest:
          el.getAttribute('data-test') ||
          el.getAttribute('data-testid') ||
          el.querySelector('[data-test]')?.getAttribute('data-test') ||
          null,
      }));
    const selectedTabs = Array.from(document.querySelectorAll('[role="tab"][aria-selected="true"]'))
      .filter(rendered)
      .map(
        (el) =>
          el.getAttribute('data-test') || el.getAttribute('data-testid') || (el.textContent || '').trim().slice(0, 40),
      );
    const toasts = Array.from(document.querySelectorAll('.Toastify__toast'))
      .filter(rendered)
      .map((el) => (el.textContent || '').trim().slice(0, 80));
    // The controls whose popup is open (aria-expanded): menus without data-test on their items are
    // matched to the inventory by the data-test of their trigger.
    const openers = Array.from(document.querySelectorAll('[aria-expanded="true"]'))
      .map((el) => el.getAttribute('data-test') || el.getAttribute('data-testid'))
      .filter(Boolean);
    return { dataTests: Array.from(dataTests), layers, selectedTabs, toasts, openers };
  }, MAX_DATA_TESTS);
}

/** The surfaces extra: runs on every audited state, whatever the topic. */
export function surfacesExtra() {
  return { key: 'surfaces', topics: [] as string[], run: (page: PlaywrightPage) => describeSurfaces(page) };
}
