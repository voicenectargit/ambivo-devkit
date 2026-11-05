// Copyright (c) 2026 Ambivo, Inc. Licensed under the Ambivo Developer Kit License. See LICENSE.
// Marketplace: a partner publishes a reviewed version of an app; any admin on this Ambivo cluster installs it.
//
// The partner's side (POST /api/projects/<id>/market): "Publish to marketplace". The version must be the one
// Ambivo reviewed and certified (the same checks as a Deploy link). Dev Studio keeps its own copy of that
// reviewed code for the version, then sends the listing to Ambivo (POST /marketplace/listing) with the
// partner's Ambivo session. Ambivo's superadmin approves or rejects it there. GET shows the listing's status
// (GET /marketplace/listings?mine=1).
//
// The admin's side (public, reusable): /market/install/<listing_id>. The admin signs in to Ambivo (email,
// password, emailed code), and the Deploy checks run on the company: an admin of it, on Pro, not a partner
// sandbox. Dev Studio then reads the listing with the admin's session and installs only the APPROVED version,
// from its own copy (bundle_ref). After the install step succeeds it tells Ambivo (POST /marketplace/install)
// and signs the admin out. The same page installs a newer approved version over an older one (Update).
//
// The app list (/market) and the company's installed apps (/market/installed) are public pages too. The admin
// signs in there the same way (admin, not a sandbox; Pro is checked only at install). Install from the list
// carries that sign-in over to the install page, which then runs its own checks.
//
// One link serves many admins, so the signed-in step belongs to the browser: a random visit id in a cookie
// (HttpOnly, SameSite=Strict). Only a hash of it names the stored session.
//
// State (stateObjects):
//   market/<projectId>/<version>.tar    the reviewed code for that version (a copy of reviews/code/<sha>.tar)
//   market/<projectId>/<version>.json   { projectId, appKey, appVersion, codeSha256, objects, jobs, secrets,
//                                         publisherTenantId, ownerLogin, created }
//   ratelimit/market-sign-in/<hash of email>.json
// bundle_ref sent to Ambivo is "<projectId>/<version>". With DEVSTUDIO_S3_BUCKET these live in S3, otherwise
// under DEVSTUDIO_DATA, the same place as the reviewed copies Deploy installs from.
// Keystores (encrypted, the Deploy ones under their own ids): the admin's session between sign-in and
// install, and the emailed-code step. Removed after the install, on cancel, or when a check fails.
import { createHash, randomBytes } from 'node:crypto';
import { startSignIn, finishSignIn, signOut as ambivoSignOut, jwtTenant } from './ambivo-signin.mjs';
import { jobsFromFile, secretProblem, coreCall } from './appjobs.mjs';
import { objectsFromInstallFile, reachesOutside } from './deploy.mjs';
import { parseTar } from './github.mjs';
import { fingerprint } from './fingerprint.mjs';
import { reviewTarKey } from './review.mjs';

export const MARKET_SESSION_MS = 30 * 60 * 1000;
const CODE_MS = 10 * 60 * 1000;
const TRY_LIMIT = 5;
const TRY_WINDOW_MS = 10 * 60 * 1000;
const INSTALL_DIR = '/work/app/src/install';

export const LISTING_ID_RE = /^[A-Za-z0-9_-]{6,64}$/;
export const VISIT_RE = /^[A-Za-z0-9_-]{43}$/;
export const APP_KEY_RE = /^[a-z][a-z0-9_]{1,39}$/;
// Semver without build metadata: the version is part of a storage key.
export const VERSION_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]{1,40})?$/;
export const BUNDLE_RE = /^([0-9a-f]{12})\/((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z.-]{1,40})?)$/;

const sha = (s) => createHash('sha256').update(String(s)).digest('hex');
const tarKey = (pid, v) => `market/${pid}/${v}.tar`;
const metaKey = (pid, v) => `market/${pid}/${v}.json`;
const triesKey = (email) => `ratelimit/market-sign-in/${sha(String(email).toLowerCase())}.json`;
/** The keystore id for one browser's visit to one listing (keystore ids are at most 64 characters). */
export const visitKey = (visit, listingId) => `mk_${sha(`${visit}:${listingId}`).slice(0, 61)}`;

/** Compare two semver strings. Pre-releases sort before their release. */
export function compareVersions(a, b) {
  const pa = String(a).split('-'), pb = String(b).split('-');
  const na = pa[0].split('.').map(Number), nb = pb[0].split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((na[i] || 0) !== (nb[i] || 0)) return (na[i] || 0) < (nb[i] || 0) ? -1 : 1;
  if (pa[1] === pb[1]) return 0;
  if (!pa[1]) return 1;
  if (!pb[1]) return -1;
  return pa[1] < pb[1] ? -1 : 1;
}

/** coreCall, with a plain answer when this Ambivo server has no marketplace routes yet (a 404 with no body). */
async function marketCall(s, method, path, body) {
  const r = await coreCall(s, method, path, body);
  return r.code === 'NO_APP_JOBS' ? { ...r, code: 'NO_MARKETPLACE', error: 'This Ambivo server has no marketplace yet.' } : r;
}

const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
// Wire shapes: M2 answers {"listings": [...]}, M6 answers {"installs": [...]}.
const listOf = (body) => (Array.isArray(body?.listings) ? body.listings : []);
const installsOf = (body) => (Array.isArray(body?.installs) ? body.installs : []);
/** The scope of the app list pages' sign-in. A listing id can never contain ':'. */
export const BROWSE = ':browse';

/**
 * @param deps.app  getProject(id), ownerId(project), ambivoSession(uid), prepare(id), sh(id, cmd), isBusy(id),
 *                  aboutRefusal(id), certificateRefusal(id, {appKey, appVersion}), runReviewed(sha, short, argv, env, {key}),
 *                  update(id, fn), emit(id, event), publicUrl
 */
export function createMarket({ stateObjects, sessions, pending, config, fetchImpl = fetch, log = console.log, app }) {
  const readJson = async (key) => {
    const o = await stateObjects.get(key);
    if (!o) return null;
    try { return JSON.parse(o.body.toString('utf8')); } catch { return null; }
  };
  const putJson = (key, rec, opts = {}) => stateObjects.put(key, JSON.stringify(rec), { contentType: 'application/json', ...opts });
  const installUrl = (listingId) => `${app.publicUrl}/market/install/${encodeURIComponent(listingId)}`;
  const running = new Set();

  /** The partner's Ambivo session for this project, or a refusal. */
  async function partnerSession(project) {
    const s = await app.ambivoSession(app.ownerId(project));
    if (!s || s === 'ended') return { error: [409, { error: 'Sign in to Ambivo in Dev Studio first. Then publish again.', ambivoSignIn: true }] };
    return { s: { fetchImpl, apiUrl: s.apiUrl || config.ambivoApi, token: s.token }, tenantId: String(s.tenantId || jwtTenant(s.token) || '') };
  }

  // ---- the partner's side ---------------------------------------------------------------------

  /** What the Publish dialog shows: this app's listings at Ambivo and the versions published from here. */
  async function status(project) {
    const published = [...(project.marketVersions ?? [])].reverse();
    const ps = await partnerSession(project);
    if (ps.error) return [200, { listings: [], published, signIn: true }];
    const r = await marketCall(ps.s, 'GET', 'marketplace/listings?mine=1');
    if (!r.ok) return [200, { listings: [], published, error: r.signIn ? r.error : `Ambivo did not answer with the listing: ${r.error}` }];
    const listings = listOf(r.body).filter((l) => l && (l.devstudio_project_id === project.id
      || (project.marketListing?.listing_id && l.listing_id === project.marketListing.listing_id)))
      .map((l) => ({ listing_id: l.listing_id, app_key: l.app_key, name: l.name, status: l.status, version: l.version ?? null,
        pending_version: l.pending_version ?? null, reject_reason: l.reject_reason ?? '', submitted_ts: l.submitted_ts ?? null,
        approved_ts: l.approved_ts ?? null, installUrl: installUrl(l.listing_id) }));
    return [200, { listings, published }];
  }

  /** Publish the reviewed version: keep a copy of its code here, then send the listing to Ambivo. */
  async function publish(project, user, body = {}) {
    const id = project.id;
    const name = text(body.name, 80), summary = text(body.summary, 200), description = text(body.description, 5000);
    const version = text(body.version, 60);
    if (!name) return [400, { error: 'Enter a name for the app.' }];
    if (!summary) return [400, { error: 'Enter a one-line summary.' }];
    if (!description) return [400, { error: 'Enter a description.' }];
    if (!VERSION_RE.test(version)) return [400, { error: 'Enter the version as three numbers, like 1.2.0.' }];
    const shots = Array.isArray(body.screenshots) ? body.screenshots.map((u) => text(u, 500)).filter(Boolean) : [];
    if (shots.length > 8) return [400, { error: 'Add up to 8 screenshots.' }];
    for (const u of shots) {
      let ok = false;
      try { ok = new URL(u).protocol === 'https:'; } catch { ok = false; }
      if (!ok) return [400, { error: `Each screenshot must be a link that starts with https://. Check ${u.slice(0, 80)}.` }];
    }
    if (app.isBusy(id)) return [409, { error: 'The assistant is working. Publish when it finishes.' }];
    const ps = await partnerSession(project);
    if (ps.error) return ps.error;

    await app.prepare(id);
    let cfgText;
    try { cfgText = (await app.sh(id, `cat ${INSTALL_DIR}/app-objects.json`)).stdout; }
    catch { return [409, { error: 'This app has no install step yet (src/install/install.mjs and app-objects.json). Ask the assistant to add it.' }]; }
    let cfg = null;
    try { cfg = JSON.parse(cfgText); } catch { cfg = null; }
    const appKey = String(cfg?.app_key || '');
    if (!APP_KEY_RE.test(appKey)) return [409, { error: 'The app needs an app_key in src/install/app-objects.json, in small letters, digits and _. Ask the assistant to add it.' }];
    const appVersion = String(cfg?.app_version || '');
    if (appVersion !== version) {
      return [409, { error: `The app is at version ${appVersion || '(none)'}. Publish that version, or change the version in the app and submit it for review.` }];
    }
    const aboutRefused = await app.aboutRefusal(id);
    if (aboutRefused) return aboutRefused;
    const cert = await app.certificateRefusal(id, { appKey, appVersion });
    if (!cert?.ok) return cert;
    const reviewed = await stateObjects.get(reviewTarKey(cert.codeSha256));
    let files = null;
    try { files = reviewed ? parseTar(reviewed.body) : null; } catch { files = null; }
    if (!files || fingerprint(files) !== cert.codeSha256) return [409, { error: 'The reviewed copy of this version is missing on Dev Studio. Submit the app for review again.' }];
    const at = (rel) => files.find((f) => f.path === rel)?.content.toString('utf8') ?? null;
    const frozenCfg = at('src/install/app-objects.json'), frozenSrc = at('src/install/install.mjs'), frozenJobs = at('src/install/app-jobs.json');
    const frozen = frozenCfg && frozenSrc && objectsFromInstallFile(frozenCfg);
    if (!frozen) return [409, { error: 'The reviewed version has no install step. Ask the assistant to add it, then submit a new version.' }];
    if (reachesOutside(frozenSrc)) return [409, { error: 'The install step uses files outside src/install. Ask the assistant to keep everything it needs in src/install.' }];
    const jobs = frozenJobs === null ? null : jobsFromFile(frozenJobs);
    if (frozenJobs !== null && !jobs) return [409, { error: 'The app\'s src/install/app-jobs.json cannot be read. Ask the assistant to fix it.' }];

    // One version, one set of code. Publishing the same code again only sends the listing again.
    const kept = await readJson(metaKey(id, version));
    if (kept && kept.codeSha256 !== cert.codeSha256) {
      return [409, { error: `Version ${version} was published with other code. Raise the version, submit it for review, then publish.` }];
    }
    if (!kept) {
      await stateObjects.put(tarKey(id, version), reviewed.body, { contentType: 'application/x-tar' });
      await putJson(metaKey(id, version), {
        projectId: id, appKey, appVersion: version, codeSha256: cert.codeSha256, objects: frozen.objects,
        ...(jobs ? { jobsAppKey: jobs.appKey, jobs: jobs.jobs, secrets: jobs.secrets } : {}),
        publisherTenantId: ps.tenantId, ownerLogin: user.login || '', created: Date.now(),
      });
    }
    const bundleRef = `${id}/${version}`;
    const r = await marketCall(ps.s, 'POST', 'marketplace/listing', {
      app_key: appKey, name, summary, description, version, screenshots: shots, devstudio_project_id: id, bundle_ref: bundleRef,
    });
    if (!r.ok) {
      if (r.signIn) return [409, { error: r.error, ambivoSignIn: true }];
      return [r.status === 502 ? 502 : 409, { error: `Ambivo did not take the listing: ${r.error}` }];
    }
    const listing = r.body.listing || {};
    const now = Date.now();
    await app.update(id, (p) => {
      p.marketListing = { listing_id: listing.listing_id, app_key: appKey };
      p.marketVersions = [...(p.marketVersions ?? []).filter((v) => v.version !== version), { version, at: now, by: user.login || '' }].slice(-30);
    });
    log(`project ${id}: published ${appKey} ${version} to the marketplace by ${user.login} (listing ${listing.listing_id})`);
    app.emit(id, { kind: 'note', text: `Version ${version} was sent to Ambivo for approval.` });
    return [201, { listing, installUrl: listing.listing_id ? installUrl(listing.listing_id) : null }];
  }

  // ---- the admin's side (public; the visit cookie holds the signed-in step) --------------------

  /** The approved listing, read with the admin's session, and the copy of its code kept here. */
  async function approvedBundle(s, listingId) {
    const r = await marketCall(s, 'GET', `marketplace/listings?listing_id=${encodeURIComponent(listingId)}`);
    if (!r.ok) return { error: r.status === 502 ? [502, { error: r.error }] : [409, { error: `Ambivo did not answer with the app: ${r.error}` }] };
    const l = listOf(r.body).find((x) => x?.listing_id === listingId);
    // `version` and `bundle_ref` are the approved ones; a newer version waiting for approval is never used.
    if (!l || !l.version || !l.bundle_ref) return { error: [404, { error: 'This app is not approved for install. Ask the app\'s maker.' }] };
    const m = BUNDLE_RE.exec(String(l.bundle_ref));
    const missing = { error: [409, { error: `The files for version ${l.version} are missing on this Dev Studio. Ask the app's maker to publish it again.` }] };
    if (!m || m[2] !== l.version) return missing;
    const meta = await readJson(metaKey(m[1], m[2]));
    if (!meta || meta.appVersion !== l.version || !(await stateObjects.head(tarKey(m[1], m[2])))) return missing;
    // A listing can name only its own company's code.
    if (meta.publisherTenantId && l.publisher_tenant_id && String(meta.publisherTenantId) !== String(l.publisher_tenant_id)) return missing;
    return { listing: l, meta, projectId: m[1], version: m[2] };
  }

  async function tryOnce(email) {
    const now = Date.now();
    const got = await readJson(triesKey(email));
    const recent = (Array.isArray(got?.tries) ? got.tries : []).filter((t) => typeof t === 'number' && now - t < TRY_WINDOW_MS);
    if (recent.length >= TRY_LIMIT) return Math.ceil((recent[0] + TRY_WINDOW_MS - now) / 60000);
    recent.push(now);
    await putJson(triesKey(email), { tries: recent });
    return 0;
  }

  const endSession = (s) => ambivoSignOut({ apiUrl: s.apiUrl, token: s.token, connectionId: s.connectionId, fetchImpl }).catch(() => {});

  function failure(err) {
    if (err.code === 'UNREACHABLE') return [502, { error: err.message }];
    if (err.status === 429 || err.code === 'RATE_LIMIT_EXCEEDED') return [429, { error: err.message }];
    return [400, { error: err.message || 'Sign-in did not finish. Try again.' }];
  }

  const badListing = [404, { error: 'This link does not work. Check it, or open the app from Ambivo again.' }];

  async function sessionInfo(key) {
    const meta = await sessions.info(key);
    if (!meta) return null;
    if (!(meta.until > Date.now())) { await forget(key); return null; }
    return meta;
  }

  async function forget(key) {
    await pending.remove(key).catch(() => {});
    if (!(await sessions.info(key))) return;
    try { const s = JSON.parse(await sessions.get(key)); if (s?.token) await endSession(s); } catch { /* gone */ }
    await sessions.remove(key);
  }

  const shown = (meta) => ({ email: meta.email, company: meta.tenantName, until: meta.until, appName: meta.appName,
    publisher: meta.publisher, appVersion: meta.appVersion, installedVersion: meta.installedVersion ?? null,
    summary: meta.summary || '', objects: meta.objects || [], jobs: meta.jobs || [], secrets: meta.secrets || [] });

  async function info(listingId, visit) {
    if (!LISTING_ID_RE.test(String(listingId))) return badListing;
    if (VISIT_RE.test(String(visit || ''))) {
      const key = visitKey(visit, listingId);
      const meta = await sessionInfo(key);
      if (meta) return [200, { signedIn: shown(meta) }];
      // Signed in on the app list: run this app's checks with that session. A refusal keeps the list's sign-in.
      const b = await browseSession(visit);
      if (b) {
        const out = await keep(listingId, key, { ...b.s, email: b.meta.email, tenantName: b.meta.tenantName, sandbox: null, isTenantAdmin: true },
          { endOnFail: false });
        if (out[0] === 200) return [200, { signedIn: shown(await sessions.info(key)) }];
        return [out[0], { ...out[1], fromList: true }];
      }
    }
    return [200, { signedIn: null }];
  }

  /** The Deploy checks, then the approved listing. A session that fails is ended at Ambivo and never stored. */
  async function keep(listingId, key, session, { endOnFail = true } = {}) {
    const end = endOnFail ? endSession : async () => {};
    const company = session.tenantName || 'This company';
    if (session.sandbox) {
      await end(session);
      return [403, { error: `${company} is a partner sandbox. Sign in to your own company to install the app there.` }];
    }
    if (!session.isTenantAdmin) {
      await end(session);
      return [403, { error: `Only an admin of ${company} can install apps. Ask your company's admin to open this page.` }];
    }
    let isPro = false;
    try {
      const r = await fetchImpl(new URL('user/tenant/plan', session.apiUrl), { headers: { Authorization: `Bearer ${session.token}` } });
      const body = await r.json().catch(() => ({}));
      isPro = r.ok && body?.result === 1 && body.is_pro === true;
    } catch (err) {
      log(`market ${listingId}: plan check failed: ${err.message}`);
      await end(session);
      return [502, { error: 'Ambivo could not be reached to check the plan. Try again in a few minutes.' }];
    }
    if (!isPro) {
      await end(session);
      return [403, { error: `${company} is not on the Pro plan. Apps from development partners can be installed only in a company on Pro.`, notPro: true }];
    }
    const s = { fetchImpl, apiUrl: session.apiUrl, token: session.token };
    const b = await approvedBundle(s, listingId);
    if (b.error) { await end(session); return b.error; }
    // Which version this company has now, if any (GET /marketplace/installed). Only shown; best effort.
    let installedVersion = null;
    const inst = await coreCall(s, 'GET', 'marketplace/installed');
    if (inst.ok) installedVersion = installsOf(inst.body).find((x) => x?.listing_id === listingId)?.version ?? null;
    const until = Math.min(Date.now() + MARKET_SESSION_MS, session.expiresAt * 1000);
    const meta = {
      email: session.email, tenantName: session.tenantName, until,
      appName: b.listing.name || b.meta.appKey, summary: b.listing.summary || '', publisher: b.listing.publisher_company_name || '',
      appVersion: b.version, installedVersion, objects: b.meta.objects || [], jobs: b.meta.jobs || [], secrets: b.meta.secrets || [],
    };
    await sessions.save(key, JSON.stringify({ token: session.token, apiUrl: session.apiUrl, connectionId: session.connectionId, tenantId: session.tenantId }), meta);
    log(`market ${listingId}: ${session.email} of ${session.tenantName} signed in and passed the checks`);
    return [200, { ready: true, ...shown(meta) }];
  }

  /** Returns [status, body, newVisit?]: a new visit id for the browser's cookie when it had none. */
  const scopeOk = (scope) => scope === BROWSE || LISTING_ID_RE.test(String(scope));
  const keepFor = (scope, key, session) => (scope === BROWSE ? keepBrowse(key, session) : keep(scope, key, session));

  async function signIn(listingId, visit, body = {}) {
    if (!scopeOk(listingId)) return badListing;
    const email = String(body.email ?? '').trim();
    const password = typeof body.password === 'string' ? body.password : '';
    if (!email || !password) return [400, { error: 'Enter your Ambivo email and password.' }];
    if (email.length > 100 || password.length > 128 || !/^[^@\s]+@[^@\s]+$/.test(email)) return [400, { error: 'Check the email and password.' }];
    const wait = await tryOnce(email);
    if (wait) return [429, { error: `Too many sign-in tries. Wait ${wait} minutes, then try again.` }];
    const v = VISIT_RE.test(String(visit || '')) ? visit : randomBytes(32).toString('base64url');
    const key = visitKey(v, listingId);
    await forget(key);
    let step;
    try {
      step = await startSignIn({ apiUrl: config.ambivoApi, email, password, deviceId: `devstudio-market-${key.slice(3, 19)}`, os: 'web', fetchImpl });
    } catch (err) { return [...failure(err), v]; }
    if (step.challenge) {
      await pending.save(key, JSON.stringify({ challenge: step.challenge, email }), { exp: Date.now() + CODE_MS });
      return [200, { needCode: true, destination: step.challenge.destination }, v];
    }
    return [...(await keepFor(listingId, key, step.session)), v];
  }

  async function verify(listingId, visit, body = {}) {
    if (!scopeOk(listingId)) return badListing;
    if (!VISIT_RE.test(String(visit || ''))) return [400, { error: 'Sign in again to get a new code.', restart: true }];
    const key = visitKey(visit, listingId);
    const meta = await pending.info(key);
    if (!meta || !(meta.exp > Date.now())) { await pending.remove(key); return [400, { error: 'Sign in again to get a new code.', restart: true }]; }
    let p;
    try { p = JSON.parse(await pending.get(key)); } catch { await pending.remove(key); return [400, { error: 'Sign in again to get a new code.', restart: true }]; }
    const code = String(body.code ?? '').replace(/\s+/g, '');
    if (!/^\d{4,8}$/.test(code)) return [400, { error: 'Enter the code from the email. It has 6 digits.' }];
    let step;
    try {
      step = await finishSignIn({ apiUrl: config.ambivoApi, challenge: p.challenge, code, email: p.email, fetchImpl });
    } catch (err) {
      if (err.code !== 'INVALID_MFA_CODE') await pending.remove(key);
      const [st, out] = failure(err);
      return [st, err.code === 'INVALID_MFA_CODE' ? out : { ...out, restart: true }];
    }
    await pending.remove(key);
    return keepFor(listingId, key, step.session);
  }

  async function cancel(listingId, visit) {
    if (scopeOk(listingId) && VISIT_RE.test(String(visit || ''))) {
      await forget(visitKey(visit, listingId));
      // One Ambivo session may back both the list and an install page: signing out ends both records.
      if (listingId !== BROWSE) await forgetIfSameToken(visit);
    }
    return [200, { signedOut: true }];
  }

  // ---- the app list and the installed apps (signed in with scope BROWSE) ------------------------

  /** Admin of the company, not a sandbox. Pro is checked at install, so any admin may look. */
  async function keepBrowse(key, session) {
    const company = session.tenantName || 'This company';
    if (session.sandbox) {
      await endSession(session);
      return [403, { error: `${company} is a partner sandbox. Sign in to your own company to see its apps.` }];
    }
    if (!session.isTenantAdmin) {
      await endSession(session);
      return [403, { error: `Only an admin of ${company} can see and install apps. Ask your company's admin.` }];
    }
    const until = Math.min(Date.now() + MARKET_SESSION_MS, session.expiresAt * 1000);
    await sessions.save(key, JSON.stringify({ token: session.token, apiUrl: session.apiUrl, connectionId: session.connectionId,
      tenantId: session.tenantId, expiresAt: session.expiresAt }), { email: session.email, tenantName: session.tenantName, until, browse: true });
    log(`market list: ${session.email} of ${session.tenantName} signed in`);
    return [200, { ready: true, email: session.email, company: session.tenantName, until }];
  }

  /** The list's session for this browser: { s, meta } or null. */
  async function browseSession(visit) {
    if (!VISIT_RE.test(String(visit || ''))) return null;
    const key = visitKey(visit, BROWSE);
    const meta = await sessionInfo(key);
    if (!meta) return null;
    try { return { key, meta, s: JSON.parse(await sessions.get(key)) }; } catch { return null; }
  }

  /** After an install page ends a session, drop the list's record when it held the same token. */
  async function forgetIfSameToken(visit, token = null) {
    const b = await browseSession(visit);
    if (b && (!token || b.s.token === token)) await sessions.remove(b.key);
  }

  async function signedInOnly(visit) {
    if (!VISIT_RE.test(String(visit || ''))) return null;
    return browseSession(visit);
  }

  /** A refused read: a session Ambivo ended means signing in again. */
  async function readFailed(b, r) {
    if (r.signIn) { await sessions.remove(b.key); return [401, { error: 'Your sign-in has ended. Sign in again.', restart: true }]; }
    return [r.status === 502 ? 502 : 409, { error: `Ambivo did not answer with the apps: ${r.error}` }];
  }

  async function browseInfo(visit) {
    const b = await signedInOnly(visit);
    return [200, { signedIn: b ? { email: b.meta.email, company: b.meta.tenantName, until: b.meta.until } : null }];
  }

  /** The approved apps of this cluster (M2), each with what this company has (M6). */
  async function apps(visit) {
    const b = await signedInOnly(visit);
    if (!b) return [401, { error: 'Sign in to see the apps.', restart: true }];
    const core = { fetchImpl, apiUrl: b.s.apiUrl || config.ambivoApi, token: b.s.token };
    const r = await marketCall(core, 'GET', 'marketplace/listings');
    if (!r.ok) return readFailed(b, r);
    const i = await marketCall(core, 'GET', 'marketplace/installed');
    if (!i.ok) return readFailed(b, i);
    const have = new Map(installsOf(i.body).filter((x) => x?.listing_id).map((x) => [x.listing_id, x]));
    const out = listOf(r.body).filter((l) => l?.listing_id && l.version).map((l) => {
      const h = have.get(l.listing_id);
      return { listing_id: l.listing_id, name: l.name || l.app_key, publisher: l.publisher_company_name || '', version: l.version,
        summary: l.summary || '', description: l.description || '',
        screenshots: (Array.isArray(l.screenshots) ? l.screenshots : []).filter((u) => /^https:\/\//.test(String(u))).slice(0, 8),
        installedVersion: h?.version ?? null,
        updateAvailable: !!h && (h.update_available === true || (h.version && compareVersions(h.version, l.version) < 0)),
        installUrl: `/market/install/${encodeURIComponent(l.listing_id)}` };
    });
    return [200, { company: b.meta.tenantName, email: b.meta.email, apps: out }];
  }

  /** This company's installed apps (M6), with the version an Update would install. */
  async function installed(visit) {
    const b = await signedInOnly(visit);
    if (!b) return [401, { error: 'Sign in to see the installed apps.', restart: true }];
    const core = { fetchImpl, apiUrl: b.s.apiUrl || config.ambivoApi, token: b.s.token };
    const i = await marketCall(core, 'GET', 'marketplace/installed');
    if (!i.ok) return readFailed(b, i);
    // The newest approved version, for the Update button's words. Best effort.
    const r = await marketCall(core, 'GET', 'marketplace/listings');
    const latest = new Map((r.ok ? listOf(r.body) : []).map((l) => [l.listing_id, l.version]));
    const out = installsOf(i.body).filter(Boolean).map((x) => (x.source === 'detected'
      ? { app_key: x.app_key || '', name: x.name || x.app_key || '', detected: true }
      : { listing_id: x.listing_id, app_key: x.app_key || '', name: x.name || x.app_key || '', publisher: x.publisher_company_name || '',
        version: x.version || '', installedTs: x.installed_ts ?? null, updatedTs: x.updated_ts ?? null,
        installedBy: x.installed_by_name || x.installed_by || '', updateAvailable: x.update_available === true,
        latestVersion: latest.get(x.listing_id) ?? null,
        installUrl: x.listing_id ? `/market/install/${encodeURIComponent(x.listing_id)}` : null }));
    return [200, { company: b.meta.tenantName, email: b.meta.email, installs: out }];
  }

  /** True when this browser is signed in on the list (the /market/installed page needs it). */
  const browseSignedIn = async (visit) => !!(await signedInOnly(visit));

  /** Run the approved version's install step with the admin's session, tell Ambivo, then sign out. */
  async function install(listingId, visit, body = {}) {
    if (!LISTING_ID_RE.test(String(listingId))) return badListing;
    if (!VISIT_RE.test(String(visit || ''))) return [401, { error: 'Sign in again to install.', restart: true }];
    const key = visitKey(visit, listingId);
    const meta = await sessionInfo(key);
    if (!meta) return [401, { error: 'Sign in again to install.', restart: true }];
    const needed = Array.isArray(meta.secrets) ? meta.secrets : [];
    const given = body?.secrets && typeof body.secrets === 'object' ? body.secrets : {};
    for (const sec of needed) {
      const problem = secretProblem(sec.name, given[sec.name], sec.host);
      if (problem) return [400, { error: problem === `Enter the value for ${sec.name}.` ? `Enter the ${sec.label || sec.name}.` : problem }];
    }
    let s;
    try { s = JSON.parse(await sessions.get(key)); } catch { return [401, { error: 'Sign in again to install.', restart: true }]; }
    const lock = `${s.tenantId}:${listingId}`;
    if (running.has(lock)) return [409, { error: 'The app is being installed right now. Wait for it to finish.' }];
    running.add(lock);
    const core = { fetchImpl, apiUrl: s.apiUrl || config.ambivoApi, token: s.token };
    let r, b, recorded = null;
    try {
      // Read the listing again: install only what is approved now, and only the version the admin saw.
      b = await approvedBundle(core, listingId);
      if (b.error) return b.error;
      if (b.version !== meta.appVersion) return [409, { error: `Version ${b.version} was approved since you signed in. Sign in again to install it.`, restart: true }];
      const env = { AMBIVO_TOKEN: s.token, ...(s.apiUrl && s.apiUrl !== config.ambivoApi ? { AMBIVO_API_URL: s.apiUrl } : {}) };
      let refused = null;
      for (const sec of needed) {
        const c = await coreCall(core, 'PUT', `app_job/secret/${encodeURIComponent(b.meta.jobsAppKey || b.meta.appKey)}/${encodeURIComponent(sec.name)}`,
          { value: given[sec.name], host: sec.host });
        if (!c.ok) { refused = `Error: The ${sec.label || sec.name} was not saved: ${c.error}`; break; }
      }
      const short = key.slice(3, 19);
      r = refused ? { code: 1, out: '', err: refused }
        : await app.runReviewed(b.meta.codeSha256, `m${short}`, ['node', '/work/app/src/install/install.mjs', '--tenant', String(s.tenantId || '')], env,
          { key: tarKey(b.projectId, b.version) });
      if (r.code === 0) {
        const m5 = await marketCall(core, 'POST', 'marketplace/install', { listing_id: listingId, version: b.version });
        recorded = m5.ok ? null : m5.error;
      }
    } finally {
      running.delete(lock);
      await forget(key);
      await forgetIfSameToken(visit, s.token);
    }
    const ok = r.code === 0;
    const line = (String(r.err || '').split('\n').map((x) => x.trim()).find((x) => /error/i.test(x)) || '').replace(/^Error:\s*/, '');
    const entry = { at: Date.now(), company: meta.tenantName || '', tenantId: String(s.tenantId || ''), by: meta.email || '',
      appVersion: b.version, listingId, ok, ...(ok ? {} : { error: line.slice(0, 300) }), ...(recorded ? { notRecorded: recorded.slice(0, 300) } : {}) };
    try {
      if (await app.getProject(b.projectId)) await app.update(b.projectId, (p) => { p.marketInstalls = [...(p.marketInstalls ?? []), entry].slice(-100); });
    } catch (err) { log(`market ${listingId}: saving the install history: ${err.message}`); }
    log(`market ${listingId}: install of ${b.version} in ${entry.company} (${entry.tenantId}) by ${entry.by}: ${ok ? 'installed' : `failed: ${line}`}${recorded ? `; not recorded at Ambivo: ${recorded}` : ''}`);
    if (!ok) return [500, { error: line ? `The install did not finish: ${line}` : 'The install did not finish. Try again, or ask the app\'s maker.' }];
    return [200, { installed: true, company: entry.company, appName: meta.appName, appVersion: b.version, output: String(r.out || '').slice(-4000),
      ...(recorded ? { warning: `The app is installed. Ambivo did not save the record of it: ${recorded} Open this page again and install once more to save it.` } : {}) }];
  }

  return { status, publish, info, signIn, verify, install, cancel, browseInfo, apps, installed, browseSignedIn };
}
