// Copyright (c) 2026 Ambivo, Inc. Licensed under the Ambivo Developer Kit License. See LICENSE.
// An app's end date. A project record carries:
//
//   expiresOn   'YYYY-MM-DD', or null (the default): the app works through the end of that day, UTC.
//   expiryCore  what Ambivo was told (PUT app_registration/<app_id>/expiry), once anything was sent:
//               { appId, value: the date Ambivo last confirmed (or null),
//                 mayHold: a date Ambivo may hold (confirmed, or sent with no answer),
//                 appKey, problem: null | { kind, message }, at }
//   expiryPending  true while the builder's own choice has not reached Ambivo. Only then does Dev Studio
//               write to Ambivo. Otherwise it reads the date back (GET app_registration/list) and shows it,
//               so an imported app, or a date changed in Ambivo, is never overwritten.
//
// Ambivo stops an installed app after its date. Dev Studio keeps the date out of the app's own files, stops
// its own share link, and makes no new share link, deploy link or marketplace listing after the date.
import { coreCall } from './appjobs.mjs';

export const PRESETS = { '3m': 3, '6m': 6, '1y': 12, '2y': 24 };
const MAX_YEARS = 10;
// Ambivo's app ID shape (the route /app_registration/{app_id}).
const APP_ID_RE = /^[a-z][a-z0-9.]{4,154}$/;

export const todayUTC = (now = Date.now()) => new Date(now).toISOString().slice(0, 10);

/** A real calendar date written YYYY-MM-DD (2027-02-30 is not one). */
function isDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const t = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(t) && todayUTC(t) === value;
}

/** `ymd` plus whole months. A day the target month does not have becomes its last day. */
export function addMonths(ymd, months) {
  const [y, m, d] = ymd.split('-').map(Number);
  const last = new Date(Date.UTC(y, m - 1 + months + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + months, Math.min(d, last))).toISOString().slice(0, 10);
}

/** What the builder chose ('never', a preset or a date), as { value: date|null } or { error }. */
export function resolveExpiry(choice, now = Date.now()) {
  if (choice === undefined || choice === null || choice === '' || choice === 'never') return { value: null };
  const today = todayUTC(now);
  if (typeof choice === 'string' && Object.hasOwn(PRESETS, choice)) return { value: addMonths(today, PRESETS[choice]) };
  if (!isDate(choice)) return { error: 'Pick a real date for the app to expire.' };
  if (choice < today) return { error: 'Pick today or a later date.' };
  if (choice > addMonths(today, MAX_YEARS * 12)) return { error: `Pick a date within ${MAX_YEARS} years.` };
  return { value: choice };
}

/** The dates each choice gives today, for the page. */
export function expiryOptions(now = Date.now()) {
  const today = todayUTC(now);
  return { today, max: addMonths(today, MAX_YEARS * 12), presets: Object.fromEntries(Object.entries(PRESETS).map(([k, n]) => [k, addMonths(today, n)])) };
}

export const isExpired = (project, now = Date.now()) => !!project?.expiresOn && todayUTC(now) > project.expiresOn;

/** 2027-03-20 -> "20 March 2027". */
export const sayDate = (ymd) => new Date(`${ymd}T00:00:00Z`).toLocaleDateString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' });

const UNAVAILABLE = 'Expiry dates are not available yet.';
function problemText(problem) {
  if (!problem) return '';
  if (problem.kind === 'unavailable') return UNAVAILABLE;
  if (problem.kind === 'unreadable') return 'Ambivo sent a date that Dev Studio cannot read. Save your date again.';
  if (problem.kind === 'moved') return 'Ambivo has another date for this app ID. Save your date again.';
  if (problem.kind === 'past') return 'The date has passed, so Ambivo cannot take it.';
  if (problem.kind === 'signin') return 'Sign in to your Ambivo sandbox, then save the date again.';
  if (problem.kind === 'unregistered') return 'The app is not registered with Ambivo yet. Dev Studio sends the date at review.';
  return `Ambivo did not take the change: ${problem.message}`;
}

/** What the page shows about a project's date. */
export function expiryView(project, now = Date.now()) {
  const on = project?.expiresOn || null;
  const core = project?.expiryCore;
  const expired = isExpired(project, now);
  if (!on) {
    const old = core?.mayHold || null;
    return { expiresOn: null, expired: false, inForce: !old,
      text: old ? `Ambivo may still stop this app after ${sayDate(old)}. Save again to remove that date. ${problemText(core.problem)}`.trim() : '' };
  }
  const inForce = core?.value === on && core?.mayHold === on;
  const lead = expired ? `This app expired after ${sayDate(on)}.` : `This app works until the end of ${sayDate(on)}, UTC.`;
  const state = inForce ? 'Ambivo has this date.'
    // Too late to send: Ambivo takes today or later only.
    : expired ? 'Ambivo does not have this date. Installed copies may keep working.'
    : `The date is not in force in Ambivo yet. ${core?.problem ? problemText(core.problem) : 'Dev Studio sends it when you submit the app for review.'}`;
  const other = !inForce && core?.value && core.value !== on ? ` Ambivo has ${sayDate(core.value)} now.` : '';
  return { expiresOn: on, expired, inForce, text: `${lead} ${state}${other}` };
}

/** The refusal for an expired app, ending with what to do. */
export const expiredText = (on, then) => `This app expired after ${sayDate(on)}. ${then}`;

/** Why a gate refused. `again`: what the builder does after signing in. */
export function notTakenText(blocked, again) {
  // Ambivo may well have the date: only the sandbox sign-in ended.
  if (blocked.problem.kind === 'signin') return `Sign in to your Ambivo sandbox, then ${again}.`;
  return `${blocked.expiresOn ? 'Ambivo does not have the expiry date.' : 'Ambivo still has an old expiry date.'} ${problemText(blocked.problem)}`;
}

/**
 * @param deps.getProject(id)        the record, fresh
 * @param deps.update(id, fn)
 * @param deps.readAppIds(id, start)  { appId, appKey } from the project's app-objects.json ('' when not known).
 *                                    `start` may start a stopped project to read it.
 * @param deps.changed(id)            a date read from Ambivo replaced the project's date
 * @param deps.timeoutMs              how long one call to Ambivo may take. Without a limit, a server that never
 *                                    answers would hold up a deploy link for an app with no date
 * @param deps.session(id, p)        { apiUrl, token } of the builder's Ambivo sandbox, or null
 * @param deps.note(id, text)        a line in the project's history
 */
export function createExpiry({ getProject, update, readAppIds, session, note = () => {}, changed: onChange = async () => {}, fetchImpl = fetch, timeoutMs = 10_000, log = console.log, now = () => Date.now() }) {
  const chains = new Map();   // id -> promise: one exchange per project at a time, so the latest choice wins
  const NONE = { appId: '', appKey: '', value: null, mayHold: null };
  const timed = (url, init) => fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });

  /** A refused or failed call, as a problem the page can put into words. */
  function problemOf(r) {
    if (r.code === 'APP_REGISTRATION_NOT_FOUND') return { kind: 'unregistered' };
    // Any other missing route: this Ambivo server has no expiry dates yet.
    if (r.code === 'NO_APP_JOBS' || r.status === 404 || r.status === 405) return { kind: 'unavailable' };
    if (r.signIn) return { kind: 'signin' };
    return { kind: 'error', message: r.error };
  }

  /** The date Ambivo holds for this app: { value } or { problem }. */
  async function held(s, appId, appKey) {
    const query = appKey ? `page_size=50&match_filter_dict=${encodeURIComponent(JSON.stringify({ app_key: appKey }))}` : 'page_size=200';
    const r = await coreCall({ fetchImpl: timed, apiUrl: s.apiUrl, token: s.token }, 'GET', `app_registration/list?${query}`);
    if (!r.ok) return { problem: problemOf(r) };
    const row = (r.body.data_list || []).find((x) => x?.app_id === appId);
    if (!row) return { problem: { kind: 'unregistered' } };
    // A server without expiry dates lists the app without the field.
    if (!('expires_on' in row)) return { problem: { kind: 'unavailable' } };
    const value = row.expires_on || null;
    // Only a date goes on the project record: every page that lists projects writes it out.
    if (value !== null && !isDate(value)) return { problem: { kind: 'unreadable' } };
    return { value };
  }

  /** Read what Ambivo holds. With `write`, also send the builder's choice when it has not arrived. */
  async function exchange(id, { appId: givenId, appKey: givenKey, write, start }) {
    let p = await getProject(id);
    if (!p) return { ok: false, problem: { kind: 'error', message: 'No such project.' } };
    const prev = p.expiryCore || NONE;
    const save = (core) => update(id, (rec) => { rec.expiryCore = { ...core, at: now() }; });
    // A read on its own leaves no trouble behind on the project.
    const failed = async (problem, core = prev) => { if (write) await save({ ...core, problem }); return { ok: false, problem }; };

    // The app's own file comes before the last one used: the app ID may have changed since. A stopped
    // project cannot be read, so the last one is used then.
    const found = givenId ? {} : await readAppIds(id, start).catch((err) => { log(`project ${id}: reading the app ID: ${err.message}`); return {}; });
    const appId = givenId || found.appId || prev.appId, appKey = givenKey || found.appKey || prev.appKey;
    if (!APP_ID_RE.test(String(appId))) return failed({ kind: 'unregistered' });
    const s = await session(id, p).catch((err) => { log(`project ${id}: Ambivo session: ${err.message}`); return null; });
    if (!s) return failed({ kind: 'signin' });

    const got = await held(s, appId, appKey);
    p = await getProject(id);   // the builder may have saved while Ambivo answered
    if (!p) return { ok: false, problem: { kind: 'error', message: 'No such project.' } };
    const want = p.expiresOn || null;
    // Under another app ID, what Ambivo confirmed says nothing. The project's date goes to the new ID.
    const moved = !!prev.appId && prev.appId !== appId;
    let pending = !!p.expiryPending;
    if (moved && want && !pending && got.value !== want) {
      // The date goes to the new ID only when that ID holds none. The old app ID stays on the record until
      // then, so the change of ID is still seen at the next exchange.
      const free = got.problem ? got.problem.kind === 'unregistered' : got.value === null;
      if (!(write && free)) {
        const value = got.value ?? null;
        const problem = got.problem ? (write ? got.problem : null) : value && { kind: 'moved' };
        await save({ ...prev, value, mayHold: value, problem });
        return got.problem || value ? { ok: false, problem: got.problem || { kind: 'moved' } } : { ok: true };
      }
      await update(id, (rec) => { if (rec.expiresOn === want) rec.expiryPending = true; });
      pending = true;
    }
    let known = moved ? { ...NONE, appId, appKey } : { ...prev, appId, appKey };
    if (!got.problem) {
      known = { appId, appKey, value: got.value, mayHold: got.value };
      if (!pending || got.value === want) {
        let changed = false;
        await update(id, (rec) => {
          // A choice saved just now stays; the next exchange sends it.
          if ((rec.expiresOn || null) !== want || !!rec.expiryPending !== pending) return;
          changed = want !== got.value;
          rec.expiresOn = got.value;
          rec.expiryPending = false;
          rec.expiryCore = { ...known, problem: null, at: now() };
        });
        if (changed) {
          note(id, got.value ? `Ambivo has an expiry date of ${sayDate(got.value)} for this app.` : 'Ambivo has no expiry date for this app.');
          log(`project ${id}: expiry date read from Ambivo: ${got.value || 'none'} (was ${want || 'none'})`);
          await onChange(id);
        }
        return { ok: true };
      }
    }
    // Nothing of the builder's to send, so nothing is written to Ambivo.
    if (!write || !pending) return got.problem ? failed(got.problem, known) : { ok: true };
    // Ambivo takes today or later only.
    if (want && want < todayUTC(now())) return failed({ kind: 'past' }, known);

    // Written down before the call: with no answer, Ambivo may hold this date.
    const sending = { ...known, mayHold: want || known.mayHold };
    if (want) await save({ ...sending, problem: null });
    const r = await coreCall({ fetchImpl: timed, apiUrl: s.apiUrl, token: s.token }, 'PUT',
      `app_registration/${encodeURIComponent(appId)}/expiry`, { expires_on: want });
    if (r.ok) {
      if ((r.body.registration?.expires_on || null) !== want) return failed({ kind: 'error', message: 'It answered with a different date.' }, sending);
      await update(id, (rec) => {
        if ((rec.expiresOn || null) === want) rec.expiryPending = false;
        rec.expiryCore = { appId, appKey, value: want, mayHold: want, problem: null, at: now() };
      });
      log(`project ${id}: expiry date ${want || 'removed'} saved at Ambivo for ${appId}`);
      return { ok: true };
    }
    log(`project ${id}: expiry date not saved at Ambivo (${r.status} ${r.code || ''}): ${r.error}`);
    // A clear refusal changed nothing at Ambivo. No answer, or a server error, may have.
    const refused = r.status < 500 || r.code === 'NO_APP_JOBS';
    return failed(problemOf(r), refused ? known : sending);
  }

  function inTurn(id, opts) {
    const next = (chains.get(id) ?? Promise.resolve()).then(() => exchange(id, opts));
    const tail = next.catch(() => {}).then(() => { if (chains.get(id) === tail) chains.delete(id); });
    chains.set(id, tail);
    return next;
  }

  /** Bring Ambivo and the project together. Answers { ok } or { ok: false, problem }. */
  const sync = (id, { appId, appKey } = {}) => inTurn(id, { appId, appKey, write: true, start: true });
  /** Only read Ambivo's date into the project. `start` may start a stopped project to find its app ID. */
  const refresh = (id, { appId, appKey, start = false } = {}) => inTurn(id, { appId, appKey, write: false, start });

  /**
   * May this app go to a client? null, or why not: { why: 'expired' | 'core', expiresOn, problem }.
   * `fresh`: ask Ambivo now (a new link or listing). Without it, an earlier confirmation is enough, so a
   * client's install does not depend on the builder still being signed in.
   * An app with no date of its own is read from Ambivo, and never refused because the read failed.
   */
  async function gate(id, { appId, appKey, fresh = true } = {}) {
    let p = await getProject(id);
    if (!p) return null;
    const ended = (rec) => ({ why: 'expired', expiresOn: rec.expiresOn });
    if (isExpired(p, now())) return ended(p);
    if (!p.expiresOn && !p.expiryCore?.mayHold && !p.expiryPending) {
      if (!fresh) return null;
      await refresh(id, { appId, appKey, start: true }).catch((err) => log(`project ${id}: reading the expiry date: ${err.message}`));
      p = await getProject(id);
      return p && isExpired(p, now()) ? ended(p) : null;
    }
    const agreed = (rec) => (rec.expiresOn
      ? rec.expiryCore?.value === rec.expiresOn && rec.expiryCore.mayHold === rec.expiresOn && (!appId || rec.expiryCore.appId === appId)
      : !rec.expiryCore?.mayHold);
    if (!fresh && agreed(p)) return null;
    const r = await sync(id, { appId, appKey });
    p = await getProject(id);
    if (!p) return null;
    if (isExpired(p, now())) return ended(p);
    // A removal that could not be sent only matters when Ambivo may hold a date.
    if (agreed(p) && (r.ok || !p.expiresOn)) return null;
    return { why: 'core', expiresOn: p.expiresOn || null, problem: r.problem || { kind: 'error', message: 'The date changed. Try again.' } };
  }

  return { sync, refresh, gate };
}
