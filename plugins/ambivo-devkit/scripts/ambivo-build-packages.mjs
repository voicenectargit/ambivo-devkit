#!/usr/bin/env node
// Copyright (c) 2026 Ambivo, Inc. Licensed under the Ambivo Developer Kit License. See LICENSE.
// The package files a review builds with.
//
//   node ambivo-build-packages.mjs <app dir>
//
// Writes the starter's package.json and package-lock.json over the app's, so nothing in the app's own files
// decides what is installed. A package on Ambivo's approved list, at the approved version, is added from
// Ambivo's own pin (review/allowed-lock.json).
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { allowedPackages } from './ambivo-allowed.mjs';
import { syncPackages } from './ambivo-starter-sync.mjs';

const KIT = join(dirname(fileURLToPath(import.meta.url)), '..');
const root = process.argv[2];
if (!root) { console.error('usage: ambivo-build-packages.mjs <app dir>'); process.exit(2); }

const read = (p) => JSON.parse(readFileSync(p, 'utf8'));
const app = read(join(root, 'package.json'));
const starter = read(join(KIT, 'starter', 'package.json'));
const lock = read(join(KIT, 'starter', 'package-lock.json'));
const deps = { ...(app.dependencies || {}), ...(app.devDependencies || {}) };
const allowed = allowedPackages();
const approved = Object.fromEntries(Object.entries(allowed).filter(([n, pin]) => deps[n] === pin.version).map(([n, pin]) => [n, pin.version]));

let out = { pkg: null, lock: null };
if (Object.keys(approved).length) {
  out = syncPackages({ ...starter, dependencies: { ...starter.dependencies, ...approved } }, starter, lock, allowed);
  if (!out.changed) { console.error(`Cannot add: ${out.extras.join(', ')}`); process.exit(1); }
}
writeFileSync(join(root, 'package.json'), out.pkg ? JSON.stringify(out.pkg, null, 2) + '\n' : readFileSync(join(KIT, 'starter', 'package.json')));
writeFileSync(join(root, 'package-lock.json'), out.lock ? JSON.stringify(out.lock, null, 2) + '\n' : readFileSync(join(KIT, 'starter', 'package-lock.json')));
