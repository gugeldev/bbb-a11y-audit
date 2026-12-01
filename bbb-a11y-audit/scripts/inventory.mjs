#!/usr/bin/env node
/**
 * Lists every surface of the BigBlueButton client that can be opened (modals, sidebar panels,
 * menus, popovers, persistent toasts, tabs inside dialogs, full-screen states), read statically
 * from bigbluebutton-html5/imports/ui/components. No dependencies.
 *
 *   node inventory.mjs [repo-root] [--out <file>] [--run <run-dir>]
 *
 * Without --out it prints the inventory JSON. With --run it also matches the inventory against the
 * run's raw/runtime/*.json and prints the coverage ("Telas não auditadas"); build-report.mjs does
 * the same and writes raw/inventory.json. Repo root defaults to the git top level of the cwd.
 */
import { execSync } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { inventoryCoverage, scanInventory } from './lib/inventory.mjs';

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args.splice(i, 2)[1] : null;
};
const out = flag('--out');
const run = flag('--run');
const root = resolve(
  args[0] ||
    execSync('git rev-parse --show-toplevel', { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim(),
);

const inventory = scanInventory(root);
if (out) writeFileSync(out, `${JSON.stringify(inventory, null, 2)}\n`);
else if (!run) process.stdout.write(`${JSON.stringify(inventory, null, 2)}\n`);
console.error(
  `inventory: ${inventory.total} surfaces (${Object.entries(inventory.counts)
    .map(([k, n]) => `${k} ${n}`)
    .join(', ')})`,
);

if (run) {
  const dir = join(resolve(run), 'raw', 'runtime');
  const scenarios = readdirSync(dir)
    .filter((n) => n.endsWith('.json'))
    .map((n) => JSON.parse(readFileSync(join(dir, n), 'utf8')))
    .filter((s) => Array.isArray(s.states));
  const coverage = inventoryCoverage(inventory, scenarios);
  console.error(
    `covered: ${coverage.covered}/${coverage.total} (${coverage.percent}%), unmapped states: ${coverage.unmapped.length}`,
  );
  process.stdout.write(`${JSON.stringify(coverage, null, 2)}\n`);
}
