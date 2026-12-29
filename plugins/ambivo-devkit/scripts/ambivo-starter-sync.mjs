#!/usr/bin/env node
// Copyright (c) 2026 Ambivo, Inc. Licensed under the Ambivo Developer Kit License. See LICENSE.
// Bring an app's packages up to this dev kit's starter, so Ambivo's review accepts them.
//
//   node ambivo-starter-sync.mjs <app dir>      prints {"changed": bool, "extras": [...], "reason": "..."} as JSON
//
// The review's "packages" check (ambivo-review-checks.mjs) wants every package at the starter's version and
// package-lock.json exactly the starter's, plus the entries of any package on Ambivo's approved list. An app made with an older starter fails it. Dev Studio runs this
// when an app is imported; a developer can run it any time.
//
// When every package the app lists is one the starter has or Ambivo has approved, package.json gets the starter's dependencies and
// devDependencies (everything else in it stays: name, scripts, other fields) and package-lock.json becomes the
// starter's. When the app lists a package the starter does not have, nothing changes: the starter's lock
// cannot install it, so a person has to decide. The extra packages are named in "extras".
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { allowedPackages, expectedPackages } from './ambivo-allowed.mjs';

const KIT = join(dirname(fileURLToPath(import.meta.url)), '..');
const say = (o) => { process.stdout.write(JSON.stringify(o)); process.exit(0); };

export function syncPackages(appPkg, starterPkg, starterLock, allowed = {}) {
  const deps = { ...(appPkg.dependencies || {}), ...(appPkg.devDependencies || {}), ...(appPkg.optionalDependencies || {}) };
  const known = { ...(starterPkg.dependencies || {}), ...(starterPkg.devDependencies || {}) };
  // A package on Ambivo's list, at the pinned version, stays and brings its own lock entries.
  const kept = Object.fromEntries(Object.entries(allowed).filter(([n, pin]) => deps[n] === pin.version).map(([n, pin]) => [n, pin.version]));
  const extras = Object.keys(deps).filter((d) => !(d in known) && !(d in kept)).sort();
  if (extras.length) return { changed: false, extras };
  const pkg = { ...appPkg, dependencies: { ...(starterPkg.dependencies || {}), ...kept }, devDependencies: { ...(starterPkg.devDependencies || {}) } };
  delete pkg.optionalDependencies;
  // The lock's own name and version are the app's; the review compares only the packages in it.
  const lock = JSON.parse(JSON.stringify(starterLock));
  if (Object.keys(kept).length) {
    const root = lock.packages?.[''];
    lock.packages = { '': root, ...expectedPackages(starterLock, kept, allowed) };
    if (root) root.dependencies = { ...pkg.dependencies };
  }
  for (const k of ['name', 'version']) {
    if (appPkg[k] === undefined) continue;
    lock[k] = appPkg[k];
    if (lock.packages?.['']) lock.packages[''][k] = appPkg[k];
  }
  return { changed: true, extras: [], pkg, lock };
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const root = process.argv[2];
  if (!root || !existsSync(root)) { console.error('usage: ambivo-starter-sync.mjs <app dir>'); process.exit(2); }
  const read = (p) => { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; } };
  const appPkg = read(join(root, 'package.json'));
  if (!appPkg) say({ changed: false, extras: [], reason: 'package.json is missing or not valid JSON' });
  const starterPkg = read(join(KIT, 'starter', 'package.json'));
  const starterLock = read(join(KIT, 'starter', 'package-lock.json'));
  if (!starterPkg || !starterLock) say({ changed: false, extras: [], reason: 'the dev kit has no starter package files' });
  const r = syncPackages(appPkg, starterPkg, starterLock, allowedPackages());
  if (!r.changed) say({ changed: false, extras: r.extras });
  // Only a real change is written: the same content in another layout stays as it is.
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const files = [];
  if (!same(appPkg, r.pkg)) { writeFileSync(join(root, 'package.json'), JSON.stringify(r.pkg, null, 2) + '\n'); files.push('package.json'); }
  if (!same(read(join(root, 'package-lock.json')), r.lock)) { writeFileSync(join(root, 'package-lock.json'), JSON.stringify(r.lock, null, 2) + '\n'); files.push('package-lock.json'); }
  say({ changed: files.length > 0, files, extras: [] });
}
