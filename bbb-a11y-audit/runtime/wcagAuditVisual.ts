import { BrowserContext, Page as PlaywrightPage } from '@playwright/test';

import { errorMessage, ExtraContext } from './wcagAuditRecorder';

/**
 * Low-vision checks of the runtime layer (WCAG 1.4.1, 1.4.3, 1.4.11, 1.4.12, 1.4.13, 2.4.7, 2.4.11),
 * run on every audited state through `AuditRecorder.stateExtras` (see `visualExtras`).
 *
 * axe decides contrast only for plain text over a plain background and leaves the rest
 * "incomplete"; these checks compute it themselves from computed styles, compositing every layer
 * behind the text (`elementsFromPoint`), for text, placeholders, icons, borders and switch tracks,
 * at rest and while hovered. Focus indicators are measured from pixels: each Tab stop is
 * screenshotted focused and unfocused (tooltips hidden) and compared. Everything is raw data for
 * the agent: candidates to confirm, never findings by themselves.
 *
 * Cost knobs (environment variables, per state unless said otherwise):
 *   A11Y_VISUAL_BUDGET_MS   time for all visual checks of one state (default 30000), split as
 *                           contrast 28%, text spacing 7%, focus walk 45%, tooltips the rest
 *   A11Y_MAX_FOCUS_STOPS    Tab/Arrow stops walked (default 45)
 *   A11Y_MAX_HOVERS         interactive elements hovered for hover contrast (default 20)
 *   A11Y_MAX_TOOLTIPS       tooltip triggers tested for 1.4.13 (default 2; 10 per scenario)
 *   A11Y_TOOLTIP_PERSIST_MS how long a tooltip must stay with the pointer still (default 3000)
 */

const envNumber = (name: string, fallback: number) => {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
};

export const VISUAL_LIMITS = {
  budgetMs: envNumber('A11Y_VISUAL_BUDGET_MS', 30000),
  maxFocusStops: envNumber('A11Y_MAX_FOCUS_STOPS', 45),
  maxHovers: envNumber('A11Y_MAX_HOVERS', 20),
  maxTooltips: envNumber('A11Y_MAX_TOOLTIPS', 2),
  maxTooltipsPerScenario: envNumber('A11Y_MAX_TOOLTIPS_SCENARIO', 10),
  tooltipPersistMs: envNumber('A11Y_TOOLTIP_PERSIST_MS', 3000),
};
const MAX_LISTED = 40;
// A focus indicator that changes fewer pixels than this is "no visible change".
const MIN_CHANGED_PIXELS = 8;
const TAB_WAIT_MS = 120;
const SENTINEL_WAIT_MS = 120;

// ---------------------------------------------------------------------------------------------
// Page-side library (plain JS, injected once per document)
// ---------------------------------------------------------------------------------------------

const LIB = String.raw`
(() => {
if (window.__a11yVis) return;
const cv = document.createElement('canvas'); cv.width = 1; cv.height = 1;
const cx = cv.getContext('2d', { willReadFrequently: true });
function parse(c) {
  if (!c || c === 'transparent' || c === 'none') return [0,0,0,0];
  const m = c.match(/^rgba?\(([^)]+)\)$/);
  if (m) { const p = m[1].split(/[ ,\/]+/).filter(Boolean).map(Number); return [p[0],p[1],p[2],p.length>3?p[3]:1]; }
  cx.clearRect(0,0,1,1); cx.fillStyle = '#000'; cx.fillStyle = c; cx.fillRect(0,0,1,1);
  const d = cx.getImageData(0,0,1,1).data; return [d[0],d[1],d[2],d[3]/255];
}
function over(top, bot) { const a = top[3] + bot[3]*(1-top[3]); if (a === 0) return [0,0,0,0];
  return [0,1,2].map(i => (top[i]*top[3] + bot[i]*bot[3]*(1-top[3]))/a).concat([a]); }
function lum(c) { const f = v => { v/=255; return v <= 0.04045 ? v/12.92 : Math.pow((v+0.055)/1.055, 2.4); };
  return 0.2126*f(c[0]) + 0.7152*f(c[1]) + 0.0722*f(c[2]); }
function ratio(a, b) { const l1 = lum(a), l2 = lum(b); return (Math.max(l1,l2)+0.05)/(Math.min(l1,l2)+0.05); }
const r2 = (n) => Math.round(n*100)/100;
function hex(c) { return '#' + c.slice(0,3).map(v => Math.round(v).toString(16).padStart(2,'0')).join(''); }
function box(r) { return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }; }
function visible(el) {
  if (!el || !el.getClientRects || !el.getClientRects().length) return false;
  const s = getComputedStyle(el); if (s.visibility === 'hidden' || s.display === 'none') return false;
  const r = el.getBoundingClientRect(); if (r.width < 2 || r.height < 2) return false;
  if (r.bottom < 0 || r.right < 0 || r.top > innerHeight || r.left > innerWidth) return false;
  return true;
}
function opac(el) { let o = 1; for (let e = el; e && e.nodeType === 1; e = e.parentElement) o *= parseFloat(getComputedStyle(e).opacity); return o; }
function desc(el) {
  if (!el || el.nodeType !== 1) return { sel: '', dataTest: null };
  const dt = el.closest('[data-test],[data-testid]');
  const parts = []; let e = el;
  for (let i = 0; i < 3 && e && e.nodeType === 1; i++, e = e.parentElement) {
    let s = e.tagName.toLowerCase(); if (e.id && !/^(tippy|:r)/.test(e.id)) s += '#' + e.id;
    const cl = [...e.classList].filter(c => !/^sc-|^[a-zA-Z]{5,7}$/.test(c)).slice(0,2); if (cl.length) s += '.' + cl.join('.');
    parts.unshift(s);
  }
  return { sel: parts.join(' > '), dataTest: dt ? (dt.getAttribute('data-test') || dt.getAttribute('data-testid')) : null,
    role: el.getAttribute('role') || undefined };
}
function nameOf(el) {
  return (el.getAttribute('aria-label') || el.innerText || el.value || el.getAttribute('title') || el.getAttribute('placeholder') || '').trim().replace(/\s+/g, ' ').slice(0, 60);
}
// Background under (x, y) behind el: every layer from el downwards, composited over white.
function bgAt(el, x, y) {
  const stack = document.elementsFromPoint(x, y);
  const i = stack.indexOf(el);
  let layers;
  if (i < 0) { layers = []; for (let e = el; e; e = e.parentElement) layers.push(e);
    layers = layers.concat(stack.filter(s => !layers.includes(s) && !el.contains(s))); }
  else layers = stack.slice(i);
  let complex = null; const cols = [];
  for (const e of layers) {
    const s = getComputedStyle(e); const tag = e.tagName.toLowerCase();
    if (e !== el && ['img','video','canvas','iframe'].includes(tag)) { complex = complex || tag; break; }
    if (s.backgroundImage && s.backgroundImage !== 'none' && !/^url\(.*svg/.test(s.backgroundImage)) complex = complex || 'background-image';
    const c = parse(s.backgroundColor);
    if (c[3] > 0) { cols.push([c[0],c[1],c[2],c[3]*parseFloat(s.opacity)]); if (c[3] >= 1 && parseFloat(s.opacity) >= 1) break; }
  }
  let bg = [255,255,255,1];
  for (let k = cols.length - 1; k >= 0; k--) bg = over(cols[k], bg);
  return { bg, complex };
}
function textRect(node) { const r = document.createRange(); r.selectNodeContents(node); return [...r.getClientRects()].find(x => x.width > 0 && x.height > 0) || null; }
function isLarge(s) { const px = parseFloat(s.fontSize); const w = parseInt(s.fontWeight) || 400; return px >= 24 || (px >= 18.66 && w >= 700); }
// Content that is not the client's own UI text: the whiteboard drawing, videos, the notes editor body.
function skipZone(el) { return el.closest('.tl-shapes, .tl-canvas, .tl-html-layer, video, .bn-editor .ProseMirror p, [data-a11y-ignore]'); }
// Whether the element on top of el hides it: some part of it, below their common ancestor, has a
// background or text. A transparent click target laid over a row does not hide the row's text.
function opaque(t, el) {
  for (let e = t; e && e.nodeType === 1 && !e.contains(el); e = e.parentElement) {
    const s = getComputedStyle(e);
    if (parse(s.backgroundColor)[3] >= 0.5 || (s.backgroundImage && s.backgroundImage !== 'none')) return true;
    if ([...e.childNodes].some(n => n.nodeType === 3 && n.nodeValue.trim())) return true;
  }
  return false;
}
// False when something else (a modal overlay, a toast) is drawn over the center of el.
function onTop(el) {
  const r = el.getBoundingClientRect();
  const x = Math.min(Math.max(r.left + r.width/2, 0), innerWidth-1), y = Math.min(Math.max(r.top + r.height/2, 0), innerHeight-1);
  const t = document.elementFromPoint(x, y);
  return !t || t === el || el.contains(t) || t.contains(el) || (el.labels && [...el.labels].some(l => l.contains(t)));
}
function disabledOf(el) { return !!el.closest('[disabled],[aria-disabled="true"]'); }
function textItems(root) {
  root = root || document.body;
  const out = []; const seen = new Set();
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let n; while ((n = w.nextNode())) {
    if (!n.nodeValue.trim()) continue; const el = n.parentElement; if (!el || seen.has(el)) continue; seen.add(el);
    if (!visible(el) || skipZone(el) || el.closest('.sr-only,[class*="sr-only"]')) continue;
    const tr = textRect(n); if (!tr) continue;
    const x = Math.min(Math.max(tr.left + tr.width/2, 0), innerWidth-1), y = Math.min(Math.max(tr.top + tr.height/2, 0), innerHeight-1);
    const top = document.elementFromPoint(x, y);
    if (top && top !== el && !el.contains(top) && !top.contains(el) && opaque(top, el)) continue; // covered by something else
    const s = getComputedStyle(el); const o = opac(el); if (o < 0.05) continue;
    const fg0 = parse(s.color); const { bg, complex } = bgAt(el, x, y);
    const fg = over([fg0[0],fg0[1],fg0[2],fg0[3]*o], bg);
    const ratioV = ratio(fg, bg); const need = isLarge(s) ? 3 : 4.5;
    out.push({ text: n.nodeValue.trim().slice(0,50), ratio: r2(ratioV), need, fg: hex(fg), bg: hex(bg), fontSize: s.fontSize, fontWeight: s.fontWeight,
      complex, disabled: disabledOf(el), box: box(tr), ...desc(el) });
  }
  for (const el of root.querySelectorAll('input[placeholder], textarea[placeholder]')) {
    if (!visible(el) || el.value) continue;
    const s = getComputedStyle(el, '::placeholder'); const r0 = el.getBoundingClientRect();
    const { bg } = bgAt(el, r0.left + 6, r0.top + r0.height/2);
    const fg = over(parse(s.color), bg);
    out.push({ placeholder: true, text: el.placeholder.slice(0,50), ratio: r2(ratio(fg, bg)), need: 4.5, fg: hex(fg), bg: hex(bg),
      fontSize: getComputedStyle(el).fontSize, disabled: el.disabled, box: box(r0), ...desc(el) });
  }
  return out;
}
function textContrast(root) {
  const items = textItems(root);
  return { checked: items.length, failing: items.filter(t => t.ratio < t.need && !t.complex),
    undecided: items.filter(t => t.complex).map(t => ({ text: t.text, complex: t.complex, dataTest: t.dataTest, sel: t.sel })) };
}
// The color an icon is drawn with (font icon: color; svg: fill or stroke).
function iconColor(ic) {
  const s = getComputedStyle(ic);
  if (ic.tagName.toLowerCase() !== 'svg') return parse(s.color);
  const fill = parse(s.fill); if (s.fill && s.fill !== 'none' && fill[3] > 0) return fill;
  const shape = ic.querySelector('path,circle,rect,polygon,line');
  if (shape) { const ss = getComputedStyle(shape); const f = parse(ss.fill); if (ss.fill !== 'none' && f[3] > 0) return f; const st = parse(ss.stroke); if (st[3] > 0) return st; }
  return parse(s.color);
}
// Switches and checkboxes are drawn by CSS on hidden inputs: their contrast is measured from pixels
// (Node side). This marks the visible part of each and returns its box.
function switchTargets(root) {
  root = root || document.body; const out = [];
  document.querySelectorAll('[data-a11y-vis-sw]').forEach(el => el.removeAttribute('data-a11y-vis-sw'));
  const seen = new Set();
  for (const el0 of root.querySelectorAll('[role=switch], input[type=checkbox], input[type=radio]')) {
    const el = el0.closest('.MuiSwitch-root, .react-toggle, .MuiCheckbox-root, .MuiRadio-root') || (el0.matches('[role=switch]') ? el0 : null) || el0;
    if (seen.has(el)) continue; seen.add(el);
    if (!visible(el) || skipZone(el) || !onTop(el)) continue;
    const r = el.getBoundingClientRect(); if (r.width < 6 || r.height < 6) continue;
    el.setAttribute('data-a11y-vis-sw', String(out.length));
    const label = el0.closest('label') || (el0.id && document.querySelector('label[for="' + el0.id + '"]')) || el0;
    out.push({ i: out.length, name: nameOf(label) || nameOf(el0), checked: !!(el0.checked || el0.getAttribute('aria-checked') === 'true'),
      disabled: disabledOf(el0), box: box(r), ...desc(el0) });
    if (out.length >= 15) break;
  }
  return out;
}
// 1.4.5: controls named by a short word but drawn only as an image (no text): letters in an svg/mask.
function imagesOfText(root) {
  root = root || document.body; const out = [];
  for (const el of root.querySelectorAll('button, [role=button], [role=radio], [role=option], label')) {
    if (!visible(el) || skipZone(el) || (el.innerText || '').trim()) continue;
    const name = (el.getAttribute('aria-label') || el.getAttribute('title') || '').trim();
    if (!/^[A-Za-z]{1,3}$/.test(name)) continue;
    const drawn = [...el.querySelectorAll('*')].concat([el]).find(x => x.tagName.toLowerCase() === 'svg' || x.tagName.toLowerCase() === 'img'
      || (getComputedStyle(x).webkitMaskImage || getComputedStyle(x).maskImage || 'none') !== 'none');
    if (drawn) out.push({ name, drawnWith: drawn.tagName.toLowerCase() === 'img' ? 'img' : drawn.tagName.toLowerCase() === 'svg' ? 'svg' : 'mask-image', ...desc(el), box: box(el.getBoundingClientRect()) });
    if (out.length >= 20) break;
  }
  return out;
}
// 1.4.11: boundaries of fields and the icons that identify icon-only controls (switches: see above).
function nonText(root) {
  root = root || document.body; const out = []; let checked = 0;
  const fields = 'input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=range]), textarea, select, [role=combobox], [contenteditable=true]';
  for (const el of root.querySelectorAll(fields)) {
    if (!visible(el) || skipZone(el) || !onTop(el)) continue; checked++;
    const s = getComputedStyle(el); const r = el.getBoundingClientRect();
    const inner = bgAt(el, r.left + r.width/2, r.top + r.height/2).bg;
    const outer = bgAt(el.parentElement || el, r.left - 3 < 0 ? r.left + 1 : r.left - 3, r.top + r.height/2).bg;
    let border = 0;
    for (const k of ['Top','Right','Bottom','Left']) { const w = parseFloat(s['border'+k+'Width']); const c = parse(s['border'+k+'Color']);
      if (w > 0 && c[3] > 0) { const bc = over(c, outer); border = Math.max(border, ratio(bc, outer), ratio(bc, inner)); } }
    const best = Math.max(border, ratio(inner, outer));
    if (best < 3) out.push({ kind: 'field-boundary', ratio: r2(best), border: r2(border), fill: r2(ratio(inner, outer)), borderColor: hex(parse(s.borderBottomColor)),
      inner: hex(inner), outer: hex(outer), disabled: disabledOf(el), name: nameOf(el), box: box(r), ...desc(el) });
  }
  const controls = root.querySelectorAll('button, [role=button], a[href], [role=menuitem], [role=tab]');
  for (const ctl of controls) {
    if (!visible(ctl) || skipZone(ctl) || !onTop(ctl)) continue;
    if ((ctl.innerText || '').trim().length > 1) continue; // only controls identified by the icon alone
    const ic = [...ctl.querySelectorAll('i, svg')].find(visible); if (!ic) continue; checked++;
    const rr = ic.getBoundingClientRect(); const color = iconColor(ic);
    const { bg, complex } = bgAt(ctl, rr.left + 1, rr.top + 1);
    const fg = over([color[0],color[1],color[2],color[3]*opac(ic)], bg);
    const rv = ratio(fg, bg);
    if (rv < 3 && !complex) out.push({ kind: 'icon', ratio: r2(rv), fg: hex(fg), bg: hex(bg), disabled: disabledOf(ctl), name: nameOf(ctl), box: box(rr), ...desc(ctl) });
  }
  return { checked, failing: out };
}
// 1.4.1: links inside running text told apart only by color.
function linksInText(root) {
  root = root || document.body; const out = [];
  for (const a of root.querySelectorAll('a[href]')) {
    if (!visible(a) || skipZone(a)) continue;
    const p = a.parentElement; if (!p) continue;
    const others = [...p.childNodes].some(n => n !== a && ((n.nodeType === 3 && n.nodeValue.trim()) || (n.nodeType === 1 && !n.contains(a) && (n.innerText || '').trim())));
    if (!others) continue;
    const sa = getComputedStyle(a), sp = getComputedStyle(p);
    const r = a.getBoundingClientRect(); const { bg } = bgAt(a, r.left + 2, r.top + r.height/2);
    const ca = over(parse(sa.color), bg), cp = over(parse(sp.color), bg);
    const underline = /underline/.test(sa.textDecorationLine) || (sa.borderBottomStyle !== 'none' && parseFloat(sa.borderBottomWidth) > 0);
    const weightDiff = Math.abs((parseInt(sa.fontWeight) || 400) - (parseInt(sp.fontWeight) || 400)) >= 300;
    out.push({ text: (a.innerText || '').trim().slice(0, 50), linkVsText: r2(ratio(ca, cp)), linkVsBg: r2(ratio(ca, bg)), textVsBg: r2(ratio(cp, bg)),
      link: hex(ca), text_: hex(cp), bg: hex(bg), underline, weightDiff, candidate: !underline && !weightDiff && ratio(ca, cp) < 3, box: box(r), ...desc(a) });
  }
  return out;
}
// Text whose box is smaller than its content and hides the rest (overflow hidden/clip).
function clipped(root) {
  root = root || document.body; const out = [];
  for (const el of root.querySelectorAll('*')) {
    if (!visible(el) || skipZone(el)) continue; const s = getComputedStyle(el);
    if (!/(hidden|clip)/.test(s.overflow + s.overflowX + s.overflowY)) continue;
    const t = (el.innerText || '').trim(); if (!t) continue;
    const cw = el.scrollWidth > el.clientWidth + 1 && /(hidden|clip)/.test(s.overflowX);
    const ch = el.scrollHeight > el.clientHeight + 2 && /(hidden|clip)/.test(s.overflowY);
    if (!cw && !ch) continue;
    const holder = el.closest('[aria-label],[title]');
    out.push({ ...desc(el), text: t.slice(0,60), ellipsis: s.textOverflow === 'ellipsis', horiz: cw, vert: ch,
      fullTextElsewhere: !!holder && (holder.getAttribute('aria-label') || holder.getAttribute('title') || '').includes(t.slice(0, 20)),
      sw: el.scrollWidth, cw: el.clientWidth, sh: el.scrollHeight, ch: el.clientHeight, box: box(el.getBoundingClientRect()) });
    if (out.length > 80) break;
  }
  return out;
}
const SPACING_CSS = '* { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; } p { margin-bottom: 2em !important; }';
function spacing(on) { let st = document.getElementById('a11y-vis-spacing');
  if (on && !st) { st = document.createElement('style'); st.id = 'a11y-vis-spacing'; st.textContent = SPACING_CSS; document.head.appendChild(st); }
  if (!on && st) st.remove(); }
function hideTips(on) { let st = document.getElementById('a11y-vis-notips');
  if (on && !st) { st = document.createElement('style'); st.id = 'a11y-vis-notips'; st.textContent = '[data-tippy-root], .tippy-box, [role=tooltip], .MuiTooltip-popper { visibility: hidden !important; }'; document.head.appendChild(st); }
  if (!on && st) st.remove(); }
// The dialog, menu or popover on top, if any: checks look inside it first.
// BBB's drop-up panels (media area) have no role: matched by id.
const LAYER_SEL = '[role=dialog],[role=alertdialog],.ReactModal__Content,[role=menu],[role=listbox],[data-radix-popper-content-wrapper],.MuiPopover-paper,.MuiPaper-root[class*="Popover"],[id$="DropUp"]';
function topLayer() {
  const c = [...document.querySelectorAll(LAYER_SEL)].filter(visible).filter(el => !el.closest('.tl-container'));
  if (!c.length) return null;
  // The innermost one: a menu list inside its popover paper, a dialog's own role=dialog node.
  const inner = c.filter(el => !c.some(other => other !== el && el.contains(other)));
  return inner[inner.length - 1];
}
function overlayKind(t) {
  if (t.closest('.Toastify, [data-test="toastContainer"]')) return 'toast';
  if (t.closest('[role=alert]')) return 'alert';
  if (t.closest('[role=dialog],[role=alertdialog],.ReactModal__Content')) return 'dialog';
  if (t.closest('[role=menu],[role=listbox],[role=tooltip],[data-tippy-root]')) return 'popup';
  return 'other';
}
// 2.4.11: how much of el is hidden behind other content (5x5 grid) or outside the viewport.
function obscured(el) {
  const r = el.getBoundingClientRect(); let total = 0, hidden = 0, outside = 0; const by = new Map();
  for (const fx of [0.1, 0.3, 0.5, 0.7, 0.9]) for (const fy of [0.1, 0.3, 0.5, 0.7, 0.9]) {
    const x = r.left + r.width*fx, y = r.top + r.height*fy; total++;
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) { outside++; continue; }
    const t = document.elementFromPoint(x, y);
    if (!t || t === el || el.contains(t) || t.contains(el)) continue;
    if (el.labels && [...el.labels].some(l => l.contains(t))) continue;
    if (getComputedStyle(t).pointerEvents === 'none') continue;
    hidden++; const d = desc(t); const k = (d.dataTest ? '[data-test=' + d.dataTest + '] ' : '') + d.sel;
    if (!by.has(k)) by.set(k, { by: k, kind: overlayKind(t), text: (t.innerText || '').trim().slice(0, 50) });
  }
  return { coveredPct: Math.round(100*hidden/total), outsidePct: Math.round(100*outside/total), by: [...by.values()].slice(0, 3) };
}
function focusInfo(scopeSel) {
  let el = document.activeElement; while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
  if (!el || el === document.body || el === document.documentElement) return { body: true };
  if (scopeSel) { const sc = document.querySelector(scopeSel); if (sc && !sc.contains(el)) return { outside: true, name: nameOf(el), ...desc(el) }; }
  const r = el.getBoundingClientRect(); const s = getComputedStyle(el); const d = desc(el);
  return { sig: d.sel + '|' + (d.dataTest || '') + '|' + nameOf(el) + '|' + Math.round(r.x) + ',' + Math.round(r.y),
    name: nameOf(el), tag: el.tagName.toLowerCase(), ...d, box: { x: r.x, y: r.y, w: r.width, h: r.height },
    outline: s.outlineStyle + ' ' + s.outlineWidth + ' ' + s.outlineColor, boxShadow: s.boxShadow.slice(0, 80),
    focusVisible: el.matches(':focus-visible'), ariaDisabled: el.getAttribute('aria-disabled') === 'true', obscured: obscured(el) };
}
function isDark() { return !!document.querySelector('style.darkreader') || document.documentElement.getAttribute('data-darkreader-scheme') === 'dark'; }
window.__a11yVis = { parse, ratio, hex, visible, desc, nameOf, bgAt, textItems, textContrast, nonText, linksInText, clipped, spacing, hideTips, switchTargets, imagesOfText,
  topLayer, obscured, focusInfo, isDark, LAYER_SEL };
})();
`;

/** Injects the page-side library (idempotent; navigation clears it, so every check calls this). */
export async function ensureVisualLib(page: PlaywrightPage) {
  await page.evaluate(LIB);
}

/** Marks the top dialog/menu/popover (if any) and returns a selector for it, or null for the whole page. */
async function markTopLayer(page: PlaywrightPage) {
  return page.evaluate(() => {
    document.querySelectorAll('[data-a11y-vis-scope]').forEach((el) => el.removeAttribute('data-a11y-vis-scope'));
    const vis = (window as any).__a11yVis;
    const layer = vis.topLayer() as HTMLElement | null;
    if (!layer) return null;
    layer.setAttribute('data-a11y-vis-scope', '1');
    return {
      selector: '[data-a11y-vis-scope="1"]',
      role: layer.getAttribute('role') || (layer.classList.contains('ReactModal__Content') ? 'dialog' : 'popover'),
      name: (layer.getAttribute('aria-label') || '').slice(0, 60),
    };
  });
}

// ---------------------------------------------------------------------------------------------
// Per-scenario session: deadlines per state and what was already measured
// ---------------------------------------------------------------------------------------------

/**
 * Shared by the visual extras of one scenario: the per-state time budget (only the visual checks'
 * own time counts, split in slices so the focus walk cannot starve the tooltips) and caches across
 * states, so the main screen is not re-measured in every state.
 */
export class VisualSession {
  private stateKey = '';

  private used = 0;

  private checkStart = 0;

  private checkLimit = 0;

  readonly focusSeen = new Set<string>();

  readonly hoverSeen = new Set<string>();

  readonly tooltipSeen = new Set<string>();

  readonly contrastSeen = new Set<string>();

  readonly clippedSeen = new Set<string>();

  tooltipsTested = 0;

  /** Starts a check: it may use `fraction` of the state budget, never more than what is left. */
  begin(ctx: ExtraContext | undefined, fraction: number) {
    const key = ctx ? `${ctx.scenarioId}|${ctx.stateId}` : String(Math.random());
    if (key !== this.stateKey) {
      this.stateKey = key;
      this.used = 0;
    }
    this.checkStart = Date.now();
    this.checkLimit = Math.min(VISUAL_LIMITS.budgetMs - this.used, VISUAL_LIMITS.budgetMs * fraction);
  }

  end() {
    this.used += Date.now() - this.checkStart;
  }

  timeLeft() {
    return this.checkLimit - (Date.now() - this.checkStart);
  }
}

/** Keeps only items not reported earlier in the scenario; returns them and how many repeated. */
function onlyNew<T>(items: T[], seen: Set<string>, key: (item: T) => string) {
  const fresh: T[] = [];
  let repeated = 0;
  for (const item of items) {
    const k = key(item);
    if (seen.has(k)) repeated += 1;
    else {
      seen.add(k);
      fresh.push(item);
    }
  }
  return { fresh: fresh.slice(0, MAX_LISTED), repeated, more: Math.max(0, fresh.length - MAX_LISTED) };
}

// ---------------------------------------------------------------------------------------------
// 1.4.3, 1.4.11, 1.4.1: contrast at rest and while hovered
// ---------------------------------------------------------------------------------------------

type Rec = Record<string, any>;

/**
 * Switch tracks and checkboxes from pixels: the strongest contrast between any pixel of the control
 * and the color right around it (the ring just outside its box). Below 3:1 nothing of the control
 * stands out from its background (1.4.11). Each control is measured once per scenario and theme.
 */
async function measureSwitches(page: PlaywrightPage, targets: Rec[], dark: boolean, session: VisualSession) {
  const out: Rec[] = [];
  const vp = page.viewportSize();
  if (!vp) return out;
  for (const t of targets) {
    const key = `switch|${dark}|${t.dataTest}|${t.name}|${t.checked}`;
    if (session.contrastSeen.has(key) || session.timeLeft() < 2500) continue;
    session.contrastSeen.add(key);
    const pad = 3;
    const clip = {
      x: Math.max(0, t.box.x - pad),
      y: Math.max(0, t.box.y - pad),
      width: Math.min(vp.width, t.box.x + t.box.w + pad) - Math.max(0, t.box.x - pad),
      height: Math.min(vp.height, t.box.y + t.box.h + pad) - Math.max(0, t.box.y - pad),
    };
    if (clip.width < 8 || clip.height < 8) continue;
    const png = (await page.screenshot({ clip }).catch(() => null))?.toString('base64');
    if (!png) continue;
    const res = await page.evaluate(
      async ({ src, inset }) => {
        const img = await new Promise<HTMLImageElement>((ok, ko) => {
          const i = new Image();
          i.onload = () => ok(i);
          i.onerror = ko;
          i.src = `data:image/png;base64,${src}`;
        });
        const c = document.createElement('canvas');
        c.width = img.width;
        c.height = img.height;
        const x = c.getContext('2d', { willReadFrequently: true })!;
        x.drawImage(img, 0, 0);
        const d = x.getImageData(0, 0, c.width, c.height).data;
        const scale = img.width / (img.width > 0 ? img.width : 1);
        const p = Math.round(inset * scale) || 1;
        const vis = (window as any).__a11yVis;
        const ring: number[][] = [];
        const inner: number[][] = [];
        for (let yy = 0; yy < c.height; yy += 1)
          for (let xx = 0; xx < c.width; xx += 1) {
            const k = (yy * c.width + xx) * 4;
            const px = [d[k], d[k + 1], d[k + 2], 1];
            const edge = xx < p || yy < p || xx >= c.width - p || yy >= c.height - p;
            (edge ? ring : inner).push(px);
          }
        // The background: the most common color of the ring.
        const counts = new Map<string, number>();
        ring.forEach((px) => counts.set(px.join(','), (counts.get(px.join(',')) || 0) + 1));
        const bg = [...counts.entries()]
          .sort((a, b) => b[1] - a[1])[0][0]
          .split(',')
          .map(Number);
        let max = 1;
        inner.forEach((px) => {
          const r = vis.ratio(px, bg);
          if (r > max) max = r;
        });
        return { ratio: Math.round(max * 100) / 100, outer: vis.hex(bg) };
      },
      { src: png, inset: pad },
    );
    out.push({
      kind: 'switch',
      ...res,
      name: t.name,
      checked: t.checked,
      disabled: t.disabled,
      dataTest: t.dataTest,
      sel: t.sel,
      box: t.box,
    });
  }
  return out;
}

const HOVER_TARGETS =
  'button, a[href], [role="button"], [role="tab"], [role="menuitem"], [role="option"], [role="switch"], [data-test="chatMessageItem"], [data-test="userListItem"], [data-test="userListItemCurrent"]';

/**
 * Contrast of every visible text, placeholder, field boundary, switch and icon-only control,
 * composited over whatever is behind it, plus links in running text (1.4.1). Then hovers up to
 * A11Y_MAX_HOVERS interactive elements of the top layer (or the page) and measures them hovered.
 * Items already reported earlier in the scenario are counted in `repeated`, not listed again.
 */
export async function checkContrast(page: PlaywrightPage, session: VisualSession) {
  await ensureVisualLib(page);
  const layer = await markTopLayer(page);
  const rest = await page.evaluate(() => {
    const vis = (window as any).__a11yVis;
    return {
      dark: vis.isDark(),
      text: vis.textContrast(document.body),
      nonText: vis.nonText(document.body),
      links: vis.linksInText(document.body),
      switches: vis.switchTargets(document.body),
      imagesOfText: vis.imagesOfText(document.body),
    };
  });
  const switches = await measureSwitches(page, rest.switches as Rec[], rest.dark, session);
  const textKey = (t: Rec) => `${t.text}|${t.fg}|${t.bg}|${t.dataTest}|${t.placeholder ? 'ph' : ''}`;
  const text = onlyNew(rest.text.failing as Rec[], session.contrastSeen, textKey);
  const nonText = onlyNew(
    [...(rest.nonText.failing as Rec[]), ...switches.filter((sw) => sw.ratio < 3)],
    session.contrastSeen,
    (n) => `${n.kind}|${n.dataTest}|${n.name}|${n.ratio}`,
  );
  const links = onlyNew(
    (rest.links as Rec[]).filter((l) => l.candidate || l.linkVsBg < 4.5),
    session.contrastSeen,
    (l) => `link|${l.link}|${l.text_}|${l.bg}`,
  );

  // Hover pass.
  const hover: Rec[] = [];
  let hovered = 0;
  let hoverSkipped = '';
  const scope = layer?.selector || 'body';
  const handles = await page.locator(`${scope} :is(${HOVER_TARGETS})`).all();
  for (const handle of handles) {
    if (hovered >= VISUAL_LIMITS.maxHovers) {
      hoverSkipped = `limit of ${VISUAL_LIMITS.maxHovers} hovers`;
      break;
    }
    if (session.timeLeft() < 1500) {
      hoverSkipped = 'state time budget used up';
      break;
    }
    const sig = await handle
      .evaluate((el) => {
        const vis = (window as any).__a11yVis;
        if (!vis.visible(el) || el.closest('[aria-hidden="true"]')) return null;
        const d = vis.desc(el);
        return `${vis.isDark()}|${d.sel}|${d.dataTest}|${vis.nameOf(el)}`;
      })
      .catch(() => null);
    if (!sig || session.hoverSeen.has(sig)) continue;
    session.hoverSeen.add(sig);
    hovered += 1;
    try {
      await handle.hover({ timeout: 1500 });
      await page.waitForTimeout(200);
      const res = await handle.evaluate((el) => {
        const vis = (window as any).__a11yVis;
        const texts = vis.textItems(el).filter((t: Rec) => !t.complex && t.ratio < t.need);
        const icons = vis.nonText(el).failing.filter((n: Rec) => n.kind === 'icon');
        // Hover backgrounds often come from a pseudo-element or the parent: measure the item itself too.
        return { name: vis.nameOf(el), ...vis.desc(el), texts, icons };
      });
      if (res.texts.length || res.icons.length) hover.push(res);
    } catch (err) {
      hover.push({ error: errorMessage(err, { max: 120 }) });
    }
  }
  await page.mouse.move(1, 1).catch(() => undefined);
  return {
    theme: rest.dark ? 'dark' : 'light',
    scope: layer,
    checkedText: rest.text.checked,
    failingText: text.fresh,
    undecidedText: (rest.text.undecided as Rec[]).slice(0, 10),
    checkedNonText: rest.nonText.checked + switches.length,
    imagesOfTextCandidates: (rest.imagesOfText as Rec[]).slice(0, 20),
    failingNonText: nonText.fresh,
    linkCandidates: links.fresh,
    repeated: text.repeated + nonText.repeated + links.repeated,
    hovered,
    hoverFailing: hover.slice(0, MAX_LISTED),
    ...(hoverSkipped ? { hoverStopped: hoverSkipped } : {}),
  };
}

// ---------------------------------------------------------------------------------------------
// 2.4.7, 1.4.11, 2.4.11: focus indicator and focus obscured, per Tab stop
// ---------------------------------------------------------------------------------------------

/** Changed pixels between two PNGs of the same region, and the strongest contrast of the change. */
async function diffPng(page: PlaywrightPage, a: string, b: string) {
  return page.evaluate(
    async ({ a: pa, b: pb }) => {
      const load = (src: string) =>
        new Promise<HTMLImageElement>((res, rej) => {
          const i = new Image();
          i.onload = () => res(i);
          i.onerror = rej;
          i.src = `data:image/png;base64,${src}`;
        });
      const [ia, ib] = await Promise.all([load(pa), load(pb)]);
      const w = Math.min(ia.width, ib.width);
      const h = Math.min(ia.height, ib.height);
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const x = c.getContext('2d', { willReadFrequently: true })!;
      x.drawImage(ia, 0, 0);
      const da = x.getImageData(0, 0, w, h).data;
      x.clearRect(0, 0, w, h);
      x.drawImage(ib, 0, 0);
      const db = x.getImageData(0, 0, w, h).data;
      const vis = (window as any).__a11yVis;
      let changed = 0;
      let strong3 = 0;
      let max = 1;
      for (let i = 0; i < da.length; i += 4) {
        const d = Math.abs(da[i] - db[i]) + Math.abs(da[i + 1] - db[i + 1]) + Math.abs(da[i + 2] - db[i + 2]);
        if (d < 30) continue;
        changed += 1;
        const r = vis.ratio([da[i], da[i + 1], da[i + 2], 1], [db[i], db[i + 1], db[i + 2], 1]);
        if (r > max) max = r;
        if (r >= 3) strong3 += 1;
      }
      return { changed, strong3, maxRatio: Math.round(max * 100) / 100 };
    },
    { a, b },
  );
}

/**
 * Walks the top dialog/menu (Tab; ArrowDown in menus and listboxes) or the whole page (Tab) and,
 * for every stop not measured before in this scenario, screenshots it focused and unfocused (focus
 * moved to an invisible sentinel, tooltips hidden) and compares the pixels: `changed` pixels and
 * `maxRatio`, the strongest contrast between the two states (2.4.7 needs a visible change; 1.4.11
 * wants the indicator at 3:1). Each stop also gets `obscured` (2.4.11): the share of the focused
 * element covered by other content (5x5 points, naming the toast/alert/dialog on top) or outside
 * the viewport. `aria-disabled` controls that still take focus are listed.
 */
export async function checkFocusIndicators(page: PlaywrightPage, session: VisualSession) {
  await ensureVisualLib(page);
  const layer = await markTopLayer(page);
  const scope = layer?.selector || null;
  const arrowKeys = !!layer && /menu|listbox/.test(layer.role || '');
  const key = arrowKeys ? 'ArrowDown' : 'Tab';
  await page.mouse.move(1, 1).catch(() => undefined);
  await page.evaluate(() => (window as any).__a11yVis.hideTips(true));
  if (scope) {
    // Start on the first control of the layer (it may already have focus).
    await page.evaluate((s) => {
      const root = document.querySelector(s) as HTMLElement | null;
      if (!root || root.contains(document.activeElement)) return;
      const first = root.querySelector<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select, textarea, [role="menuitem"], [role="option"], [tabindex]:not([tabindex="-1"])',
      );
      first?.focus();
    }, scope);
  }
  // With no layer, start in the side panel when one is open (the state usually opened it), so its
  // controls are reached within the stop limit; the walk wraps around to the rest of the page.
  const startedInPanel = scope
    ? false
    : await page.evaluate(() => {
        (document.activeElement as HTMLElement | null)?.blur();
        const vis = (window as any).__a11yVis;
        const panel = document.querySelector('[data-test="sidebarContentMain"]');
        if (!panel || !vis.visible(panel)) return false;
        const first = Array.from(
          panel.querySelectorAll<HTMLElement>(
            'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
          ),
        ).find((el) => vis.visible(el) && !(el as HTMLButtonElement).disabled);
        first?.focus();
        return !!first && document.activeElement === first;
      });

  const listed: Rec[] = [];
  const measuredStops: Array<[string, string | null, number | null, number | null, number]> = [];
  const ariaDisabled: Rec[] = [];
  const seen = new Set<string>();
  let stops = 0;
  let measured = 0;
  let skippedSeen = 0;
  let notMeasured = 0;
  let bodyInARow = 0;
  let stoppedBy = 'end of the walk';
  for (let i = 0; i < VISUAL_LIMITS.maxFocusStops; i += 1) {
    if (session.timeLeft() < 800) {
      stoppedBy = 'state time budget used up';
      break;
    }
    // In a layer, the first stop is where focus already is; afterwards (and on the page) press the key.
    if (i > 0 || (!scope && !startedInPanel)) await page.keyboard.press(key);
    await page.waitForTimeout(TAB_WAIT_MS);
    const info = (await page.evaluate((s) => (window as any).__a11yVis.focusInfo(s), scope)) as Rec;
    if (info.body) {
      bodyInARow += 1;
      if (bodyInARow > 1) {
        stoppedBy = 'focus stayed on the page body';
        break;
      }
      continue;
    }
    bodyInARow = 0;
    if (info.outside) {
      stoppedBy = `focus left the ${layer?.role || 'layer'} (${info.name || info.sel})`;
      break;
    }
    if (seen.has(info.sig)) {
      stoppedBy = 'walk came back to a stop already visited';
      break;
    }
    seen.add(info.sig);
    stops += 1;
    if (info.ariaDisabled)
      ariaDisabled.push({ name: info.name, dataTest: info.dataTest, sel: info.sel, box: info.box });
    const cacheKey = `${await page.evaluate(() => (window as any).__a11yVis.isDark())}|${info.sig}`;
    const obscuredHere = info.obscured.coveredPct > 0 || info.obscured.outsidePct > 0;
    if (session.focusSeen.has(cacheKey) && !obscuredHere) {
      skippedSeen += 1;
      continue;
    }
    // Short on time: keep walking for 2.4.11 (cheap) but stop comparing pixels.
    if (session.timeLeft() < 3500) {
      notMeasured += 1;
      if (obscuredHere)
        listed.push({
          name: info.name,
          role: info.role,
          dataTest: info.dataTest,
          sel: info.sel,
          box: {
            x: Math.round(info.box.x),
            y: Math.round(info.box.y),
            w: Math.round(info.box.w),
            h: Math.round(info.box.h),
          },
          indicator: null,
          noVisibleChange: false,
          obscured: info.obscured,
        });
      continue;
    }
    session.focusSeen.add(cacheKey);
    const vp = page.viewportSize();
    const b = info.box;
    const pad = 8;
    if (!vp || b.w < 1 || b.h < 1) continue;
    const clip = {
      x: Math.max(0, b.x - pad),
      y: Math.max(0, b.y - pad),
      width: Math.min(vp.width, b.x + b.w + pad) - Math.max(0, b.x - pad),
      height: Math.min(vp.height, b.y + b.h + pad) - Math.max(0, b.y - pad),
    };
    let indicator: Rec | null = null;
    if (clip.width > 2 && clip.height > 2) {
      const focused = (await page.screenshot({ clip }).catch(() => null))?.toString('base64');
      const sentinelHeld = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement;
        (window as any).__a11yVisLast = el;
        const s = document.createElement('button');
        s.id = 'a11y-vis-sentinel';
        s.setAttribute('aria-hidden', 'true');
        s.style.cssText = 'position:fixed;left:-9999px;top:-9999px;width:1px;height:1px;opacity:0';
        // Inside the same dialog or menu (its focus trap would pull focus back) but outside the
        // element's own wrappers (so :focus-within styles go away too).
        const host =
          el.closest('.ReactModal__Content, [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]') ||
          document.body;
        host.appendChild(s);
        s.focus({ preventScroll: true });
        return document.activeElement === s;
      });
      await page.waitForTimeout(SENTINEL_WAIT_MS);
      const unfocused = (await page.screenshot({ clip }).catch(() => null))?.toString('base64');
      await page.evaluate(() => {
        document.getElementById('a11y-vis-sentinel')?.remove();
        (window as any).__a11yVisLast?.focus({ preventScroll: true });
      });
      await page.waitForTimeout(60);
      if (focused && unfocused) indicator = { ...(await diffPng(page, focused, unfocused)), sentinelHeld };
    }
    measured += 1;
    measuredStops.push([
      String(info.name).slice(0, 30),
      info.dataTest,
      indicator ? indicator.changed : null,
      indicator ? indicator.maxRatio : null,
      info.obscured.coveredPct,
    ]);
    const weak = !!indicator && (indicator.changed < MIN_CHANGED_PIXELS || indicator.maxRatio < 3);
    if (weak || obscuredHere) {
      listed.push({
        name: info.name,
        role: info.role,
        dataTest: info.dataTest,
        sel: info.sel,
        box: { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.w), h: Math.round(b.h) },
        ariaDisabled: info.ariaDisabled || undefined,
        focusVisible: info.focusVisible,
        outline: info.outline,
        boxShadow: info.boxShadow,
        indicator,
        noVisibleChange: !!indicator && indicator.changed < MIN_CHANGED_PIXELS,
        obscured: obscuredHere ? info.obscured : undefined,
      });
    }
  }
  await page.evaluate(() => (window as any).__a11yVis.hideTips(false)).catch(() => undefined);
  if (key === 'Tab' && !scope) await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  return {
    scope: layer,
    key,
    stops,
    measured,
    skippedSeen,
    notMeasured,
    stoppedBy,
    noVisibleChange: listed.filter((s) => s.noVisibleChange).slice(0, MAX_LISTED),
    weakChange: listed
      .filter((s) => !s.noVisibleChange && s.indicator && s.indicator.maxRatio < 3)
      .slice(0, MAX_LISTED),
    obscured: listed.filter((s) => s.obscured).slice(0, MAX_LISTED),
    ariaDisabledFocusable: ariaDisabled.slice(0, MAX_LISTED),
    // Every stop measured here, as [name, data-test, changed pixels, max ratio, % covered]: the
    // evidence for a pass, not only for the failures above.
    measuredStops: measuredStops.slice(0, 60),
    startedInPanel,
  };
}

// ---------------------------------------------------------------------------------------------
// 1.4.12: text spacing, compared with and without the override
// ---------------------------------------------------------------------------------------------

/**
 * Clipped text in the top layer (or the page) before and after the WCAG 1.4.12 spacing. Only what
 * is clipped with spacing and was not clipped without it is listed (`onlyWithSpacing`); text already
 * cut without spacing is not a 1.4.12 problem (it is counted in `clippedAtRest`).
 */
export async function checkTextSpacingCompare(page: PlaywrightPage, session: VisualSession) {
  await ensureVisualLib(page);
  const layer = await markTopLayer(page);
  const run = () =>
    page.evaluate((s) => {
      const vis = (window as any).__a11yVis;
      return vis.clipped((s && document.querySelector(s)) || document.body);
    }, layer?.selector || null);
  const rest = (await run()) as Rec[];
  await page.evaluate(() => (window as any).__a11yVis.spacing(true));
  await page.waitForTimeout(400);
  let spaced: Rec[] = [];
  try {
    spaced = (await run()) as Rec[];
  } finally {
    await page.evaluate(() => (window as any).__a11yVis.spacing(false));
  }
  const key = (x: Rec) => `${x.sel}|${x.dataTest}|${x.text}`;
  const restKeys = new Set(rest.map(key));
  const newly = onlyNew(
    spaced.filter((x) => !restKeys.has(key(x))),
    session.clippedSeen,
    key,
  );
  return { scope: layer, clippedAtRest: rest.length, onlyWithSpacing: newly.fresh, repeated: newly.repeated };
}

// ---------------------------------------------------------------------------------------------
// 1.4.13: tooltips and popovers shown on hover or focus
// ---------------------------------------------------------------------------------------------

const TOOLTIP = '[role="tooltip"]:visible, .tippy-box:visible, .MuiTooltip-popper:visible';

/**
 * Hovers icon-only controls of the top layer (or the page) not tried before in this scenario, up
 * to A11Y_MAX_TOOLTIPS per state, and for each tooltip that appears records: dismissed by Escape
 * without moving the pointer, still there when the pointer moves onto it (hoverable), still there
 * after A11Y_TOOLTIP_PERSIST_MS (persistent), and whether it also appears on keyboard focus.
 */
export async function checkTooltips(page: PlaywrightPage, session: VisualSession) {
  await ensureVisualLib(page);
  if (session.tooltipsTested >= VISUAL_LIMITS.maxTooltipsPerScenario)
    return { skipped: `limit of ${VISUAL_LIMITS.maxTooltipsPerScenario} tooltips per scenario` };
  const layer = await markTopLayer(page);
  const scope = layer?.selector || 'body';
  const candidates = await page.evaluate((s) => {
    const vis = (window as any).__a11yVis;
    const root = document.querySelector(s) || document.body;
    return Array.from(root.querySelectorAll<HTMLElement>('button, [role="button"]'))
      .filter((el) => vis.visible(el) && !el.closest('[aria-hidden="true"]') && (el.innerText || '').trim().length <= 1)
      .slice(0, 40)
      .map((el, i) => {
        el.setAttribute('data-a11y-vis-tip', String(i));
        const d = vis.desc(el);
        return {
          selector: `[data-a11y-vis-tip="${i}"]`,
          sig: `${d.dataTest}|${vis.nameOf(el)}`,
          name: vis.nameOf(el),
          dataTest: d.dataTest,
        };
      });
  }, scope);
  const results: Rec[] = [];
  let tried = 0;
  for (const c of candidates) {
    if (tried >= VISUAL_LIMITS.maxTooltips || session.tooltipsTested >= VISUAL_LIMITS.maxTooltipsPerScenario) break;
    if (session.timeLeft() < VISUAL_LIMITS.tooltipPersistMs + 3000) break;
    if (session.tooltipSeen.has(c.sig)) continue;
    session.tooltipSeen.add(c.sig);
    const trigger = page.locator(c.selector).first();
    const tip = page.locator(TOOLTIP).first();
    const res: Rec = { name: c.name, dataTest: c.dataTest };
    try {
      const b = await trigger.boundingBox();
      if (!b) continue;
      const cx = b.x + b.width / 2;
      const cy = b.y + b.height / 2;
      const away = async () => {
        await page.mouse.move(1, 1);
        await page.waitForTimeout(300);
      };
      await away();
      await page.mouse.move(cx, cy, { steps: 3 });
      res.appearsOnHover = await tip
        .waitFor({ timeout: 1200 })
        .then(() => true)
        .catch(() => false);
      if (!res.appearsOnHover) continue;
      tried += 1;
      session.tooltipsTested += 1;
      res.text = (await tip.innerText().catch(() => '')).slice(0, 80);
      await page.keyboard.press('Escape');
      await page.waitForTimeout(400);
      res.dismissedByEscape = !(await tip.isVisible().catch(() => false));
      await away();
      await page.mouse.move(cx, cy, { steps: 3 });
      await tip.waitFor({ timeout: 1500 }).catch(() => undefined);
      const tb = await tip.boundingBox().catch(() => null);
      if (tb) {
        await page.mouse.move(tb.x + tb.width / 2, tb.y + tb.height / 2, { steps: 8 });
        await page.waitForTimeout(500);
        res.hoverable = await tip.isVisible().catch(() => false);
      }
      await away();
      await page.mouse.move(cx, cy, { steps: 3 });
      await tip.waitFor({ timeout: 1500 }).catch(() => undefined);
      await page.waitForTimeout(VISUAL_LIMITS.tooltipPersistMs);
      res.persistent = await tip.isVisible().catch(() => false);
      await away();
      await page.keyboard.press('Shift');
      await trigger.focus();
      await page.waitForTimeout(500);
      res.appearsOnFocus = await tip.isVisible().catch(() => false);
      if (res.appearsOnFocus) {
        await page.keyboard.press('Escape');
        await page.waitForTimeout(400);
        res.dismissedByEscapeOnFocus = !(await tip.isVisible().catch(() => false));
      }
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      results.push(res);
    } catch (err) {
      results.push({ ...res, error: errorMessage(err, { max: 120 }) });
    }
  }
  await page.mouse.move(1, 1).catch(() => undefined);
  const failing = results.filter(
    (r) => r.dismissedByEscape === false || r.hoverable === false || r.persistent === false,
  );
  return { scope: layer, tested: results.length, failing, passing: results.filter((r) => !failing.includes(r)).length };
}

// ---------------------------------------------------------------------------------------------
// 1.4.4 on phones: pinch zoom
// ---------------------------------------------------------------------------------------------

/**
 * Reads the viewport meta and tries a two-finger pinch (CDP) on the client and, as a control, on a
 * blank page with a zoomable viewport in the same context: when the control zooms and the client
 * does not, the client blocks pinch zoom (1.4.4).
 */
export async function checkPinchZoom(page: PlaywrightPage, context: BrowserContext) {
  const pinch = async (target: PlaywrightPage) => {
    const cdp = await context.newCDPSession(target);
    const before = await target.evaluate(() => window.visualViewport?.scale ?? null);
    await cdp.send('Input.synthesizePinchGesture', {
      x: 150,
      y: 300,
      scaleFactor: 2,
      relativeSpeed: 800,
      gestureSourceType: 'touch',
    });
    await target.waitForTimeout(1200);
    const after = await target.evaluate(() => window.visualViewport?.scale ?? null);
    await cdp.detach().catch(() => undefined);
    return { before, after, zoomed: !!after && !!before && after > before * 1.2 };
  };
  const meta = await page.evaluate(
    () => document.querySelector('meta[name="viewport"]')?.getAttribute('content') || null,
  );
  const client = await pinch(page);
  const controlPage = await context.newPage();
  let control: Rec;
  try {
    await controlPage.setContent(
      '<html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><p>zoom</p></body></html>',
    );
    control = await pinch(controlPage);
  } finally {
    await controlPage.close();
  }
  // Undo the zoom on the client so the next states are not measured zoomed in.
  if (client.zoomed) {
    const cdp = await context.newCDPSession(page);
    await cdp
      .send('Input.synthesizePinchGesture', {
        x: 150,
        y: 300,
        scaleFactor: 0.5,
        relativeSpeed: 800,
        gestureSourceType: 'touch',
      })
      .catch(() => undefined);
    await cdp.detach().catch(() => undefined);
  }
  return {
    viewportMeta: meta,
    blocksZoomInMeta: !!meta && /user-scalable\s*=\s*(no|0)|maximum-scale\s*=\s*1(\.0)?\b/.test(meta),
    client,
    control,
    verdict: !control.zoomed
      ? 'inconclusive: the control page did not zoom either'
      : client.zoomed
        ? 'pinch zoom works'
        : 'pinch zoom blocked',
  };
}

// ---------------------------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------------------------

/**
 * The visual checks as `AuditRecorder.stateExtras` entries sharing one session (per-state budget,
 * caches). Order matters: contrast at rest first (nothing hovered or focused yet), text spacing,
 * then the focus walk and the tooltips, which move the pointer and the focus.
 */
export function visualExtras() {
  const session = new VisualSession();
  const run =
    (check: (page: PlaywrightPage, s: VisualSession) => Promise<unknown>, fraction: number) =>
    async (page: PlaywrightPage, ctx?: ExtraContext) => {
      session.begin(ctx, fraction);
      try {
        if (session.timeLeft() < 1000) return { skipped: 'state time budget used up' };
        return await check(page, session);
      } finally {
        session.end();
      }
    };
  return [
    { key: 'contrast', topics: ['1.4.3', '1.4.11', '1.4.1'], run: run(checkContrast, 0.28) },
    { key: 'textSpacing', topics: ['1.4.12'], run: run(checkTextSpacingCompare, 0.07) },
    { key: 'focusVisible', topics: ['2.4.7', '2.4.11', '1.4.11'], run: run(checkFocusIndicators, 0.45) },
    { key: 'tooltips', topics: ['1.4.13'], run: run(checkTooltips, 1) },
  ];
}
