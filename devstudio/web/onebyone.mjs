// Copyright (c) 2026 Ambivo, Inc. Licensed under the Ambivo Developer Kit License. See LICENSE.
// Runs fn after every earlier call with the same key has finished, so a count that is read and then
// written back is not read twice. One process only; Dev Studio runs as one.
const tails = new Map();

export function oneByOne(key, fn) {
  const next = (tails.get(key) || Promise.resolve()).catch(() => {}).then(fn);
  tails.set(key, next);
  next.catch(() => {}).then(() => { if (tails.get(key) === next) tails.delete(key); });
  return next;
}
