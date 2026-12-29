// Copyright (c) 2026 Ambivo, Inc. Licensed under the Ambivo Developer Kit License. See LICENSE.
// The packages an app may add to the starter's, and the package-lock.json that goes with them.
// review/allowed-packages.json names them; review/allowed-lock.json pins each one's version and lock entries.
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const REVIEW = join(dirname(fileURLToPath(import.meta.url)), '..', 'review');
const read = (name) => JSON.parse(readFileSync(join(REVIEW, name), 'utf8'));

/** { name: { version, lock } } for the listed packages that have a pin. A missing file allows nothing. */
export function allowedPackages() {
  try {
    const pins = read('allowed-lock.json');
    return Object.fromEntries(read('allowed-packages.json').packages.filter((n) => pins[n]).map((n) => [n, pins[n]]));
  } catch {
    return {};
  }
}

/** The starter lock's packages, plus the entries of each allowed package the app lists. */
export function expectedPackages(starterLock, deps, allowed = allowedPackages()) {
  const out = { ...(starterLock.packages || {}) };
  for (const [name, pin] of Object.entries(allowed)) if (name in deps) Object.assign(out, pin.lock);
  delete out[''];
  return out;
}

/** The same lock entries, whatever order they are written in. */
export function samePackages(a, b) {
  const stable = (v) => (v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, stable(v[k])]))
    : v);
  const only = (l) => Object.fromEntries(Object.entries(l || {}).filter(([k]) => k !== ''));
  return JSON.stringify(stable(only(a))) === JSON.stringify(stable(only(b)));
}
