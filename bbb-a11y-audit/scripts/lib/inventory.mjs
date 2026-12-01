/**
 * Screen inventory: every surface of the BigBlueButton client that can be opened, read statically
 * from bigbluebutton-html5/imports/ui/components, and the match between that inventory and the
 * states a runtime run audited ("Telas não auditadas" in the report).
 *
 * A surface has `id`, `kind` (modal, panel, menu, popover, toast, tab, screen), `file`, `line`,
 * `triggerHint` (data-test of the control that opens it, when the scan can see it) and `evidence`:
 * data-test values rendered only while the surface is open. A state covers a surface when it was
 * tagged with its id (`StateOptions.inventory`), when one of its evidence values was rendered in the
 * state (`extras.surfaces.dataTests`), when its trigger was the control with an open popup
 * (`extras.surfaces.openers`, for menus whose items have no data-test) or, for tabs, when that tab was
 * the selected one. It is a
 * heuristic gap list, not a proof: a surface whose file declares no data-test can only be covered by
 * a tag, and is listed as not audited until a state is tagged with it.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

const COMPONENTS = 'bigbluebutton-html5/imports/ui/components';
const SOURCE = /\.(jsx|tsx|js|ts)$/;
const NOT_UI =
  /(^|\/)(styles|service|queries|mutations|enums|types|utils?|constants|hooks?|adapter|context)\.(jsx?|tsx?)$|\.d\.ts$/;
const MODAL_TAG =
  /<(ModalSimple|ModalFullscreen|BBBModal|GenericContentModal|ConfirmationModal|ModalConfirmation|UnsavedChangesModal|ReactModal|Styled\.[A-Za-z]*Modal[A-Za-z]*|Styled\.Dialog)\b/g;
const MENU_TAG = /<BBBMenu\b/g;
const POPOVER_TAG =
  /<(Popover|Styled\.[A-Za-z]*Popover[A-Za-z]*|EmojiPicker|ReactionsPicker|Styled\.[A-Za-z]*EmojiPicker[A-Za-z]*)\b/g;
const TOAST_PERSISTENT = /autoClose:\s*false|autoClose=\{false\}/g;
// data-test="x", data-test={'x'}, 'data-test': 'x', data-testid=..., confirmButtonDataTest="x", dataTest: 'x'
const DATA_TEST =
  /(?:data-test(?:id)?|[A-Za-z]*[Dd]ataTest(?:id)?)['"]?\s*(?:=|:)\s*\{?\s*(['"`])([A-Za-z0-9_-]+)(\$\{)?[^'"`]*\1?/g;
// Full-screen states: shown instead of the meeting.
const SCREENS = {
  'error-screen': 'Tela de erro',
  'meeting-ended': 'Reunião encerrada / removido da sala',
  'join-handler/guest-wait': 'Sala de espera do convidado',
  'breakout-join-confirmation': 'Convite para a sala de grupo',
  app: 'Sala principal',
};

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (SOURCE.test(name)) out.push(path);
  }
  return out;
}

const lineOf = (text, index) => text.slice(0, index).split('\n').length;

/** data-test values in `text` (from `from` to `to` lines, 1-based, inclusive); `x${` gives the prefix `x*`. */
function dataTestsIn(text, from = 1, to = Infinity) {
  const lines = text
    .split('\n')
    .slice(from - 1, to === Infinity ? undefined : to)
    .join('\n');
  const found = new Set();
  for (const m of lines.matchAll(DATA_TEST)) found.add(m[3] ? `${m[2]}*` : m[2]);
  return [...found];
}

/** Lines [from, to] of the JSX element that starts at `index`: up to its closing tag, or up to the
 *  `/>` at the opening line's indentation for self-closing elements (at most 150 lines). */
function blockLines(text, index) {
  const start = lineOf(text, index);
  const lines = text.split('\n');
  const tag = /<([A-Za-z.]+)/.exec(text.slice(index))[1].replace('.', '\\.');
  const indent = /^\s*/.exec(lines[start - 1])[0].length;
  const open = new RegExp(`<${tag}\\b`, 'g');
  const close = new RegExp(`</${tag}>`, 'g');
  let depth = 0;
  for (let i = start - 1; i < Math.min(lines.length, start + 150); i += 1) {
    depth += (lines[i].match(open) || []).length - (lines[i].match(close) || []).length;
    if (i > start - 1 && depth <= 0) return [start, i + 1];
    const selfClose = /^\s*\/>/.test(lines[i]) && /^\s*/.exec(lines[i])[0].length === indent;
    if (depth === 1 && selfClose) return [start, i + 1];
  }
  return [start, Math.min(lines.length, start + 60)];
}

/** Resolves an import specifier ('/imports/…' or relative) to a file. */
function resolveModule(repoRoot, fromDir, spec) {
  const abs = spec.startsWith('/imports/')
    ? resolve(repoRoot, 'bigbluebutton-html5', `.${spec}`)
    : resolve(fromDir, spec);
  for (const candidate of [
    abs,
    ...['.tsx', '.jsx', '.ts', '.js'].map((x) => abs + x),
    ...['tsx', 'jsx', 'ts', 'js'].map((x) => join(abs, `component.${x}`)),
    ...['tsx', 'jsx', 'ts', 'js'].map((x) => join(abs, `index.${x}`)),
  ]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

function triggerOf(text, from, to) {
  const block = text
    .split('\n')
    .slice(from - 1, to)
    .join('\n');
  const t = /trigger=\{?\s*\(?\s*<[\s\S]{0,600}?(?:data-test(?:id)?|dataTest)=\{?['"]([A-Za-z0-9_-]+)/.exec(block);
  return t ? t[1] : null;
}

const LOCALE = 'bigbluebutton-html5/public/locales/en.json';

/**
 * English names a dialog can get from its own props (title, contentLabel, modalTitle and similar,
 * read through the file's intlMessages): the runtime sees them as the dialog's accessible name.
 */
function dialogNames(text, from, to, locale) {
  const block = text
    .split('\n')
    .slice(from - 1, to)
    .join('\n');
  const ids = Object.fromEntries([...text.matchAll(/(\w+):\s*\{\s*id:\s*'([^']+)'/g)].map((m) => [m[1], m[2]]));
  const names = new Set();
  for (const m of block.matchAll(
    /(?:title|[A-Za-z]*Title|contentLabel)=\{\s*intl\.formatMessage\(\s*intlMessages\.(\w+)/g,
  )) {
    const str = locale[ids[m[1]]];
    if (str) names.add(str.replace(/\{[^}]*\}/g, '').trim());
  }
  return [...names].filter((n) => n.length >= 3);
}

/** Scans the client source; `repoRoot` is the bigbluebutton checkout. */
export function scanInventory(repoRoot) {
  const base = resolve(repoRoot, COMPONENTS);
  if (!existsSync(base)) throw new Error(`no ${COMPONENTS} under ${repoRoot}`);
  const localePath = resolve(repoRoot, LOCALE);
  const locale = existsSync(localePath) ? JSON.parse(readFileSync(localePath, 'utf8')) : {};
  const files = walk(base);
  const rel = (path) => relative(repoRoot, path);
  const entries = [];
  const add = (entry) => {
    let id = entry.id;
    for (let n = 2; entries.some((e) => e.id === id); n += 1) id = `${entry.id}#${n}`;
    entries.push({ ...entry, id });
  };
  const idFor = (kind, file) =>
    `${kind}:${relative(base, file)
      .replace(/\/(component|container)\.(jsx|tsx|js|ts)$/, '')
      .replace(/\.(jsx|tsx|js|ts)$/, '')}`;

  for (const file of files) {
    if (NOT_UI.test(file)) continue;
    const text = readFileSync(file, 'utf8');
    const inModalImpl = /common\/modal\//.test(file);
    if (!inModalImpl) {
      for (const m of text.matchAll(MODAL_TAG)) {
        const [from, to] = blockLines(text, m.index);
        add({
          id: idFor('modal', file),
          kind: 'modal',
          component: m[1],
          file: rel(file),
          line: from,
          evidence: dataTestsIn(text, from, to),
          names: dialogNames(text, from, to, locale),
        });
      }
    }
    if (!/common\/menu\//.test(file)) {
      for (const m of text.matchAll(MENU_TAG)) {
        const [from, to] = blockLines(text, m.index);
        const trigger = triggerOf(text, from, to);
        // Menu items are usually declared in an `actions` array above the JSX: the whole file's
        // dataTest values minus the trigger's.
        const evidence = dataTestsIn(text).filter((v) => v !== trigger);
        add({ id: idFor('menu', file), kind: 'menu', file: rel(file), line: from, triggerHint: trigger, evidence });
      }
    }
    for (const m of text.matchAll(POPOVER_TAG)) {
      if (/^import/m.test(text.split('\n')[lineOf(text, m.index) - 1])) continue;
      const [from, to] = blockLines(text, m.index);
      add({
        id: idFor('popover', file),
        kind: 'popover',
        component: m[1],
        file: rel(file),
        line: from,
        evidence: dataTestsIn(text, from, to),
      });
    }
    for (const m of text.matchAll(TOAST_PERSISTENT)) {
      const line = lineOf(text, m.index);
      add({
        id: idFor('toast', file),
        kind: 'toast',
        file: rel(file),
        line,
        evidence: dataTestsIn(text, Math.max(1, line - 40), line + 30),
      });
    }
    // Tabs inside dialogs: one entry per tab with a data-test.
    if (/TabList|TabSelector|role="tab"|<Tab\b|Styled\.\w*Tab\b/.test(text)) {
      for (const value of dataTestsIn(text).filter((v) => /tab/i.test(v) && !v.endsWith('*'))) {
        const index = text.indexOf(value);
        add({
          id: `tab:${value}`,
          kind: 'tab',
          file: rel(file),
          line: lineOf(text, index),
          evidence: [value],
          tabDataTest: value,
        });
      }
    }
  }

  // Sidebar panels: PANELS enum, rendered by sidebar-content.
  const enumsFile = join(base, 'layout', 'enums.js');
  const sidebarFile = ['component.tsx', 'component.jsx'].map((n) => join(base, 'sidebar-content', n)).find(existsSync);
  if (existsSync(enumsFile) && sidebarFile) {
    const enums = readFileSync(enumsFile, 'utf8');
    const block = /export const PANELS = \{([\s\S]*?)\};/.exec(enums);
    const sidebar = readFileSync(sidebarFile, 'utf8');
    const imports = Object.fromEntries(
      [...sidebar.matchAll(/^import\s+(\w+)\s+from\s+'([^']+)'/gm)].map((m) => [m[1], m[2]]),
    );
    for (const m of block ? block[1].matchAll(/(\w+):\s*'([^']+)'/g) : []) {
      const [, key, value] = m;
      if (key === 'NONE') continue;
      // The component rendered for this panel: the nearest imported component (not a wrapper)
      // around the first comparison with the enum value.
      const at = sidebar.search(new RegExp(`PANELS\\.${key}\\b`));
      let comp = null;
      if (at >= 0) {
        const offset = Math.min(300, at);
        const windowText = sidebar.slice(at - offset, at + 300);
        const near = [...windowText.matchAll(/<(\w+)/g)]
          .map((m) => ({ name: m[1], index: m.index, distance: Math.abs(m.index - offset) }))
          .filter((c) => imports[c.name] && !/ErrorBoundary|Fallback|Resizable|^Styled$/.test(c.name))
          .sort((x, y) => x.distance - y.distance);
        // A comparison inside an element's props (isVisible={… === PANELS.X}) belongs to that element.
        const enclosing = near.find(
          (c) => c.index < offset && !/<\/|\/>|\n\s*>/.test(windowText.slice(c.index, offset)),
        );
        comp = (enclosing || near[0])?.name || null;
      }
      let file = sidebarFile;
      let line = at >= 0 ? lineOf(sidebar, at) : 1;
      let evidence = [];
      const resolved = comp && resolveModule(repoRoot, dirname(sidebarFile), imports[comp]);
      if (resolved) {
        const panelFiles = walk(dirname(resolved)).filter((f) => !NOT_UI.test(f));
        evidence = [...new Set(panelFiles.flatMap((f) => dataTestsIn(readFileSync(f, 'utf8'))))];
        file = resolved;
        line = 1;
      } else {
        // Panels rendered elsewhere: the first file that compares against the enum value.
        const user = files.find(
          (f) =>
            !NOT_UI.test(f) &&
            !/layout\/|sidebar-content\/|document-title/.test(f) &&
            new RegExp(`PANELS\\.${key}\\b`).test(readFileSync(f, 'utf8')),
        );
        if (user) {
          file = user;
          const t = readFileSync(user, 'utf8');
          line = lineOf(t, t.search(new RegExp(`PANELS\\.${key}\\b`)));
        }
      }
      add({ id: `panel:${value}`, kind: 'panel', file: rel(file), line, panel: value, evidence });
    }
  }

  for (const [dir, name] of Object.entries(SCREENS)) {
    const abs = join(base, dir);
    if (!existsSync(abs)) continue;
    const own = readdirSync(abs)
      .map((n) => join(abs, n))
      .filter((f) => SOURCE.test(f) && !NOT_UI.test(f));
    const main = own.find((f) => /component\.(tsx|jsx)$/.test(f)) || own[0];
    if (!main) continue;
    add({
      id: `screen:${dir}`,
      kind: 'screen',
      name,
      file: rel(main),
      line: 1,
      evidence:
        dir === 'app' ? ['__meeting__'] : [...new Set(own.flatMap((f) => dataTestsIn(readFileSync(f, 'utf8'))))],
    });
  }

  // Evidence shared by many surfaces says nothing about which one was open: keep a value only when
  // at most 3 surfaces declare it.
  const owners = new Map();
  for (const e of entries) for (const v of e.evidence) owners.set(v, (owners.get(v) || 0) + 1);
  for (const e of entries) e.evidence = e.evidence.filter((v) => owners.get(v) <= 3);

  const counts = {};
  for (const e of entries) counts[e.kind] = (counts[e.kind] || 0) + 1;
  return { generatedAt: new Date().toISOString(), root: COMPONENTS, counts, total: entries.length, entries };
}

const matches = (value, rendered) =>
  value.endsWith('*') ? rendered.some((r) => r.startsWith(value.slice(0, -1))) : rendered.includes(value);

/**
 * Which inventory entries the run's states covered. Returns the coverage per entry, the share
 * covered, and the states that opened a dialog or menu matching no entry ("unmapped").
 */
export function inventoryCoverage(inventory, scenarios) {
  const covered = new Map();
  const unmapped = [];
  // Values rendered in most states (header, actions bar, the triggers on them) say nothing about
  // which surface is open: they do not count as evidence.
  const okStates = scenarios.flatMap((s) => (s.states || []).filter((st) => st.ok));
  const frequency = new Map();
  for (const st of okStates)
    for (const v of new Set(st.extras?.surfaces?.dataTests || Object.keys(st.elements || {})))
      frequency.set(v, (frequency.get(v) || 0) + 1);
  const ubiquitous = new Set(
    [...frequency].filter(([, n]) => okStates.length >= 10 && n / okStates.length > 0.6).map(([v]) => v),
  );
  for (const scenario of scenarios) {
    for (const state of scenario.states || []) {
      if (!state.ok) continue;
      const key = `${scenario.id}/${state.id}`;
      const surfaces = state.extras?.surfaces;
      const rendered = surfaces?.dataTests || Object.keys(state.elements || {});
      const tabs = surfaces?.selectedTabs || [];
      const hits = [];
      for (const entry of inventory.entries) {
        const tagged = (state.inventory || []).includes(entry.id);
        const tabHit = entry.kind === 'tab' && tabs.includes(entry.tabDataTest);
        const openerHit = !!entry.triggerHint && (surfaces?.openers || []).includes(entry.triggerHint);
        // A dialog whose accessible name starts with one of the names its source gives it.
        const nameHit = (entry.names || []).some((n) =>
          (surfaces?.layers || []).some((l) => l.name && l.name.toLowerCase().startsWith(n.toLowerCase())),
        );
        const meeting =
          entry.evidence.includes('__meeting__') &&
          rendered.some((v) => /ActionsBar|actionsBar|mediaAreaButton/.test(v));
        // Panels declare many values, some shared with other screens: they need two hits.
        const needed = entry.kind === 'panel' && entry.evidence.length >= 4 ? 2 : 1;
        const evidenceHit =
          entry.kind !== 'tab' &&
          entry.evidence.filter((v) => v !== '__meeting__' && !ubiquitous.has(v) && matches(v, rendered)).length >=
            needed;
        if (tagged || tabHit || openerHit || nameHit || meeting || evidenceHit) {
          hits.push(entry.id);
          if (!covered.has(entry.id)) covered.set(entry.id, []);
          if (covered.get(entry.id).length < 5) covered.get(entry.id).push(key);
        }
      }
      // A dialog or menu on screen whose surface the inventory could not name.
      const layers = surfaces?.layers || [];
      const layerHit = hits.some((id) => /^(modal|menu|popover|tab):/.test(id));
      if (layers.length && !layerHit) unmapped.push({ state: key, layers: layers.slice(0, 3) });
    }
  }
  const entries = inventory.entries.map((e) => ({ ...e, coveredBy: covered.get(e.id) || [] }));
  const coveredCount = entries.filter((e) => e.coveredBy.length).length;
  return {
    total: entries.length,
    covered: coveredCount,
    percent: entries.length ? Math.round((coveredCount / entries.length) * 100) : 0,
    notAudited: entries
      .filter((e) => !e.coveredBy.length)
      .map(({ id, kind, file, line, triggerHint, evidence, names }) => ({
        id,
        kind,
        file,
        line,
        triggerHint: triggerHint || null,
        noEvidence: !evidence.length && !(names || []).length && !triggerHint,
      })),
    coveredEntries: entries
      .filter((e) => e.coveredBy.length)
      .map(({ id, kind, coveredBy }) => ({ id, kind, coveredBy })),
    unmapped,
  };
}
