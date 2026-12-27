// Copyright (c) 2026 Ambivo, Inc. Licensed under the Ambivo Developer Kit License. See LICENSE.
// Signing in with a code sent to a work email. For Ambivo's own install: a person on the access list by
// email needs no GitHub account and no Ambivo password.
//
//   start(email, address) -> { cid } | { status, error }   sends a 6-digit code when the email may sign in
//   check(cid, code)      -> { email } | { status, error, restart? }
//
// The answer never says whether an email has access: an email without it gets the same reply, the same
// cookie and the same "wrong code" tries, and no mail. The code is sent without being waited for.
// Limits: 3 codes per email an hour and 10 a day; 10 requests per caller address an hour; 200 mails an
// hour in all; 5 tries per code and 15 wrong codes per email a day. Codes and counters are in memory, as in apply.mjs. A code is kept as a
// SHA-256 only.
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { counter } from './apply.mjs';
import { emailDomain } from './partnersource.mjs';

export const CODE_MS = 15 * 60_000;
const TRIES = 5;
const PER_EMAIL_HOUR = 3;
const PER_EMAIL_DAY = 10;
const PER_ADDRESS_HOUR = 10;
const ALL_HOUR = 200;
const WRONG_PER_EMAIL_DAY = 15;   // across codes, as in apply.mjs
const HOUR = 3600_000;
const DAY = 24 * HOUR;
const EMAIL = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[^\s@<>()",;:]+$/;
const sha = (s) => createHash('sha256').update(String(s)).digest();
const TOO_WRONG = 'Too many wrong codes were entered for this email today. Try again tomorrow.';
const RUN_OUT = { status: 400, error: 'Your code has run out. Ask for a new one.', restart: true };

/**
 * @param send    async ({ to, subject, text }) => any; throws on failure
 * @param allowed async (email) => boolean: may this email sign in now?
 */
export function createEmailCode({ send, allowed, log = console.log, now = () => Date.now() }) {
  const codes = new Map();   // cid -> { email, hash, exp, tries }
  const byEmail = counter(now), byAddress = counter(now), sent = counter(now), wrong = counter(now);

  async function start(value, address) {
    const email = String(value ?? '').trim().toLowerCase();
    if (email.length > 100 || !EMAIL.test(email) || !emailDomain(email)) return { status: 400, error: 'Enter an email address like name@company.com.' };
    if (byAddress.count(address, HOUR) >= PER_ADDRESS_HOUR) return { status: 429, error: 'Too many codes were asked for. Try again in an hour.' };
    if (byEmail.count(email, DAY) >= PER_EMAIL_DAY) return { status: 429, error: 'Too many codes were sent to this email today. Try again tomorrow.' };
    if (byEmail.count(email, HOUR) >= PER_EMAIL_HOUR) return { status: 429, error: 'Too many codes were sent to this email. Try again in an hour.' };
    if (wrong.count(email, DAY) >= WRONG_PER_EMAIL_DAY) return { status: 429, error: TOO_WRONG };
    byAddress.add(address); byEmail.add(email);
    const may = await allowed(email);
    if (may && sent.count('*', HOUR) >= ALL_HOUR) return { status: 429, error: 'Dev Studio is busy. Try again in an hour.' };
    const t = now();
    for (const [k, c] of codes) if (c.exp <= t) codes.delete(k);
    const cid = randomBytes(18).toString('base64url');
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    // Without access the kept hash is of random bytes, so no code matches it.
    codes.set(cid, { email, hash: may ? sha(`${cid}:${code}`) : randomBytes(32), exp: t + CODE_MS, tries: 0 });
    if (may) {
      sent.add('*');
      Promise.resolve()
        .then(() => send({ to: email, subject: `Your Dev Studio code: ${code}`,
          text: `Your Dev Studio code is ${code}.\n\nEnter it in Dev Studio within 15 minutes.\n\nIf you did not ask for this code, you can ignore this email.\n` }))
        .catch((err) => log(`sign-in code: sending to ${email}: ${err.message}`));
    } else log(`sign-in code: not sent, no access: ${email}`);
    return { cid };
  }

  function check(cid, value) {
    const c = cid ? codes.get(cid) : null;
    if (!c || c.exp <= now()) return RUN_OUT;
    const entered = String(value ?? '').replace(/\s+/g, '');
    if (/^\d{6}$/.test(entered) && timingSafeEqual(sha(`${cid}:${entered}`), c.hash)) { codes.delete(cid); return { email: c.email }; }
    c.tries++;
    wrong.add(c.email);
    if (wrong.count(c.email, DAY) >= WRONG_PER_EMAIL_DAY) { codes.delete(cid); return { status: 429, error: TOO_WRONG, restart: true }; }
    if (c.tries >= TRIES) { codes.delete(cid); return { status: 400, error: 'That code was wrong 5 times. Ask for a new one.', restart: true }; }
    return { status: 400, error: `That code is wrong. You have ${TRIES - c.tries} tries left.` };
  }

  return { start, check };
}
