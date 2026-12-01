import { Page as PlaywrightPage } from '@playwright/test';

/**
 * Browser zoom (WCAG 1.4.4, also 1.4.10 and 2.4.11) for the runtime layer.
 *
 * Ctrl + zoom shrinks the CSS viewport and raises devicePixelRatio by the same factor, so a W×H
 * window at 200% is a (W/2)×(H/2) viewport with deviceScaleFactor 2 (CSS `zoom` and the CDP page
 * scale factor are not equivalent: the client lays out for the full width). For each size the
 * scenario measures every interactive element of the main regions (actions bar, nav bar, sidebar
 * navigation, presentation toolbar, whiteboard toolbar, panels): how much of it is visible (viewport
 * and clipping ancestors), what covers it, whether something scrolls to it, whether Tab reaches it
 * and how much is visible once focused, plus the height left for the user list and clipped text.
 *
 * Knobs: A11Y_ZOOM_SIZES="1280x720@200,1366x768@200,..." (default: the five laptop sizes at 200% and
 * 1280x720 and 1366x768 at 150%), A11Y_ZOOM_TAB_STOPS (default 120).
 */

export interface ZoomSize {
  id: string;
  window: string;
  zoom: number;
  viewport: { width: number; height: number };
  dsf: number;
}

const DEFAULT_SIZES = [
  '1280x720@200',
  '1366x768@200',
  '1440x900@200',
  '1536x864@200',
  '1920x1080@200',
  '1280x720@150',
  '1366x768@150',
];

export function zoomSizes(): ZoomSize[] {
  const list = (process.env.A11Y_ZOOM_SIZES || DEFAULT_SIZES.join(','))
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return list.map((id) => {
    const m = /^(\d+)x(\d+)@(\d+)$/.exec(id);
    if (!m) throw new Error(`A11Y_ZOOM_SIZES: "${id}" is not WIDTHxHEIGHT@PERCENT`);
    const [w, h, zoom] = [Number(m[1]), Number(m[2]), Number(m[3])];
    const factor = zoom / 100;
    return {
      id,
      window: `${w}x${h}`,
      zoom,
      viewport: { width: Math.round(w / factor), height: Math.round(h / factor) },
      dsf: factor,
    };
  });
}

const TAB_STOPS = Number(process.env.A11Y_ZOOM_TAB_STOPS) || 120;

export const ZOOM_REGIONS: Record<string, string> = {
  navBar: '#Navbar',
  actionsBar: '#ActionsBar',
  sidebarNavigation: '[data-test="navigationSidebarContainer"]',
  presentationToolbar: '#presentationToolbarWrapper',
  whiteboardToolbar: '.tlui-layout',
  panelMain: '[data-test="sidebarContentMain"]',
  panelAuxiliary: '[data-test="sidebarContentAuxiliary"]',
};

/** Runs in the page: every interactive element of each region, with what is visible of it. */
function measureInPage(regions: Record<string, string>) {
  const INTERACTIVE =
    'button, a[href], input:not([type="hidden"]), textarea, select, [role="button"], [role="tab"], [role="menuitem"], [role="switch"], [role="checkbox"], [role="combobox"], [contenteditable="true"], [tabindex]:not([tabindex="-1"])';
  const vw = document.documentElement.clientWidth;
  const vh = document.documentElement.clientHeight;
  const w = window as any;
  let counter = Number(w.zmCounter || 0);
  const idOf = (el: Element) => {
    if (!el.getAttribute('data-zm')) el.setAttribute('data-zm', String((counter += 1)));
    w.zmCounter = counter;
    return el.getAttribute('data-zm')!;
  };
  const isRendered = (el: Element) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0;
  };
  const labelOf = (el: Element) => {
    const a =
      el.getAttribute('aria-label') ||
      el.getAttribute('title') ||
      el.getAttribute('data-test') ||
      el.getAttribute('placeholder');
    return (a || (el.textContent || '').trim()).replace(/\s+/g, ' ').slice(0, 60) || el.tagName.toLowerCase();
  };
  const area = (r: { left: number; right: number; top: number; bottom: number }) =>
    Math.max(0, r.right - r.left) * Math.max(0, r.bottom - r.top);
  const nodeName = (el: Element) =>
    el.id
      ? `#${el.id}`
      : el.getAttribute('data-test')
        ? `[data-test=${el.getAttribute('data-test')}]`
        : `${el.tagName.toLowerCase()}`;
  const pageScrolls =
    getComputedStyle(document.documentElement).overflow !== 'hidden' &&
    getComputedStyle(document.body).overflow !== 'hidden' &&
    (document.scrollingElement!.scrollWidth > vw + 1 || document.scrollingElement!.scrollHeight > vh + 1);

  const measureEl = (el: Element) => {
    const r = el.getBoundingClientRect();
    const full = area(r);
    const inVp = {
      left: Math.max(r.left, 0),
      top: Math.max(r.top, 0),
      right: Math.min(r.right, vw),
      bottom: Math.min(r.bottom, vh),
    };
    const clip = { ...inVp };
    const clippedBy: string[] = [];
    let scrollable = false;
    for (let a = el.parentElement; a && a !== document.documentElement; a = a.parentElement) {
      const cs = getComputedStyle(a);
      const clipsX = cs.overflowX !== 'visible';
      const clipsY = cs.overflowY !== 'visible';
      if (!clipsX && !clipsY) continue;
      const ar = a.getBoundingClientRect();
      const before = area(clip);
      if (clipsX) {
        clip.left = Math.max(clip.left, ar.left);
        clip.right = Math.min(clip.right, ar.right);
      }
      if (clipsY) {
        clip.top = Math.max(clip.top, ar.top);
        clip.bottom = Math.min(clip.bottom, ar.bottom);
      }
      if (
        (/auto|scroll/.test(cs.overflowX) && a.scrollWidth > a.clientWidth + 1) ||
        (/auto|scroll/.test(cs.overflowY) && a.scrollHeight > a.clientHeight + 1)
      )
        scrollable = true;
      if (area(clip) < before - 0.5) clippedBy.push(`${nodeName(a)} (${cs.overflowX}/${cs.overflowY})`);
    }
    const pct = full ? Math.round((area(clip) / full) * 100) : 0;
    let occludedBy: string | null = null;
    if (pct > 0) {
      const top = document.elementFromPoint((clip.left + clip.right) / 2, (clip.top + clip.bottom) / 2);
      if (top && top !== el && !el.contains(top) && !top.contains(el))
        occludedBy = `${labelOf(top)} <${top.tagName.toLowerCase()}>`;
    }
    return {
      zm: idOf(el),
      label: labelOf(el),
      rect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) },
      pctInViewport: full ? Math.round((area(inVp) / full) * 100) : 0,
      pctVisible: pct,
      occludedBy,
      clippedBy: clippedBy.slice(0, 2),
      reachableByScroll: scrollable || pageScrolls,
      ariaHidden: !!el.closest('[aria-hidden="true"]'),
    };
  };

  const regionsOut: Record<string, any> = {};
  const seen = new Set<Element>();
  for (const [name, sel] of Object.entries(regions)) {
    const roots = Array.from(document.querySelectorAll(sel)).filter(isRendered);
    if (!roots.length) {
      regionsOut[name] = { present: false };
      continue;
    }
    const r0 = roots[0].getBoundingClientRect();
    const items = roots
      .flatMap((root) => Array.from(root.querySelectorAll(INTERACTIVE)))
      .filter(
        (el) =>
          !seen.has(el) &&
          isRendered(el) &&
          !el.parentElement?.closest(INTERACTIVE.replace(/, \[tabindex\][^,]*$/, '')),
      )
      .map((el) => {
        seen.add(el);
        return measureEl(el);
      });
    regionsOut[name] = {
      present: true,
      rect: { x: Math.round(r0.left), y: Math.round(r0.top), w: Math.round(r0.width), h: Math.round(r0.height) },
      items,
    };
  }
  // The user list: how much height is left for the participants themselves.
  const list = document.querySelector('[data-test="userListPanel"] #scroll-box, [data-test="userListContent"]');
  const firstItem = document.querySelector('[data-test="userListItemCurrent"], [data-test="userListItem"]');
  const userList =
    list && isRendered(list)
      ? {
          height: Math.round(list.getBoundingClientRect().height),
          firstItemVisiblePct: firstItem ? measureEl(firstItem).pctVisible : null,
        }
      : null;
  const clippedText: any[] = [];
  const allRegions = Object.values(regions).join(',');
  for (const el of Array.from(document.querySelectorAll(`${allRegions} *`))) {
    if (clippedText.length >= 30) break;
    if (!isRendered(el)) continue;
    const own = Array.from(el.childNodes)
      .filter((n) => n.nodeType === 3)
      .map((n) => n.textContent)
      .join('')
      .trim();
    if (!own) continue;
    const cs = getComputedStyle(el);
    if (cs.overflowX === 'visible' && cs.overflowY === 'visible' && cs.textOverflow !== 'ellipsis') continue;
    if (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1) {
      const holder = el.closest('[aria-label],[title]');
      const label = holder ? holder.getAttribute('aria-label') || holder.getAttribute('title') || '' : '';
      clippedText.push({ text: own.slice(0, 80), availableElsewhere: label.includes(own.slice(0, 20)) });
    }
  }
  return {
    viewport: { width: vw, height: vh, dpr: devicePixelRatio },
    pageScrolls,
    regions: regionsOut,
    userList,
    clippedText,
  };
}

/** Real Tab walk: for every element reached, how much of it is visible once it has focus. */
async function tabWalk(page: PlaywrightPage) {
  await page.evaluate(() => {
    const w = window as any;
    w.zmSaved = Array.from(document.querySelectorAll('*'))
      .filter((el) => el.scrollLeft || el.scrollTop)
      .map((el) => [el, el.scrollLeft, el.scrollTop]);
    (document.activeElement as HTMLElement)?.blur?.();
  });
  const visits: Record<string, number> = {};
  let first: string | null = null;
  for (let i = 0; i < TAB_STOPS; i += 1) {
    await page.keyboard.press('Tab');
    const info = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return null;
      const target = (el.closest('[data-zm]') as HTMLElement) || el;
      const r = el.getBoundingClientRect();
      const vw = document.documentElement.clientWidth;
      const vh = document.documentElement.clientHeight;
      const clip = {
        left: Math.max(r.left, 0),
        top: Math.max(r.top, 0),
        right: Math.min(r.right, vw),
        bottom: Math.min(r.bottom, vh),
      };
      for (let a = el.parentElement; a && a !== document.documentElement; a = a.parentElement) {
        const cs = getComputedStyle(a);
        const ar = a.getBoundingClientRect();
        if (cs.overflowX !== 'visible') {
          clip.left = Math.max(clip.left, ar.left);
          clip.right = Math.min(clip.right, ar.right);
        }
        if (cs.overflowY !== 'visible') {
          clip.top = Math.max(clip.top, ar.top);
          clip.bottom = Math.min(clip.bottom, ar.bottom);
        }
      }
      const full = r.width * r.height;
      const vis = Math.max(0, clip.right - clip.left) * Math.max(0, clip.bottom - clip.top);
      return { zm: target.getAttribute('data-zm'), pct: full ? Math.round((vis / full) * 100) : 0 };
    });
    if (!info || !info.zm) continue;
    if (info.zm === first) break;
    if (!first) first = info.zm;
    if (!(info.zm in visits)) visits[info.zm] = info.pct;
  }
  await page.evaluate(() => {
    for (const [el, l, t] of (window as any).zmSaved || []) {
      el.scrollLeft = l;
      el.scrollTop = t;
    }
    (document.activeElement as HTMLElement)?.blur?.();
  });
  return visits;
}

/**
 * The zoom extra: the measurement plus the Tab walk, reduced to what was lost. An element is "lost"
 * when it is not fully visible or something covers it; `reachedByTab`/`pctAfterFocus` say whether the
 * keyboard brings it into view, `reachableByScroll` whether some ancestor (or the page) scrolls.
 */
export async function checkZoom(page: PlaywrightPage) {
  await page.mouse.move(0, 0);
  const m = await page.evaluate(measureInPage, ZOOM_REGIONS);
  const visits = await tabWalk(page);
  const regions: Record<string, unknown> = {};
  let lostCount = 0;
  for (const [name, region] of Object.entries(m.regions as Record<string, any>)) {
    if (!region.present) {
      regions[name] = { present: false };
      continue;
    }
    const lost = (region.items as any[])
      .filter((it) => it.pctVisible < 99 || it.occludedBy)
      .map((it) => ({
        label: it.label,
        rect: it.rect,
        pctVisible: it.pctVisible,
        pctInViewport: it.pctInViewport,
        occludedBy: it.occludedBy || undefined,
        clippedBy: it.clippedBy.length ? it.clippedBy : undefined,
        reachableByScroll: it.reachableByScroll,
        reachedByTab: it.zm in visits,
        pctAfterFocus: it.zm in visits ? visits[it.zm] : null,
        ariaHidden: it.ariaHidden || undefined,
      }));
    lostCount += lost.length;
    regions[name] = { rect: region.rect, items: region.items.length, lost };
  }
  return {
    viewport: m.viewport,
    pageScrolls: m.pageScrolls,
    lostCount,
    regions,
    userList: m.userList,
    clippedTextNotElsewhere: (m.clippedText as any[]).filter((t) => !t.availableElsewhere),
  };
}

/** The zoom extra, for `AuditRecorder.stateExtras` (only states that ask for it run it). */
export function zoomExtra() {
  return { key: 'zoom', topics: ['1.4.4', '1.4.10', '2.4.11'], run: (page: PlaywrightPage) => checkZoom(page) };
}
