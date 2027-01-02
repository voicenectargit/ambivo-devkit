// Copyright (c) 2026 Ambivo, Inc. Licensed under the Ambivo Developer Kit License. See LICENSE.
// Deploy: install a built app's custom objects into a client's Ambivo company.
//
// The partner makes a one-time link (POST /api/projects/<id>/deploy) and sends it to the client's
// company admin. The admin opens it, signs in to Ambivo with their own account and emailed code, sees
// the custom objects the app will create or update, and clicks Install. Dev Studio runs the app's
// install step (install.mjs) once in the app's container with that admin's session, then ends the
// session at Ambivo and keeps nothing of it. The partner never sees the password or the session.
//
// Before installing, three things are checked about the company the admin signed in to:
//   - the person is an admin of that company (only an admin may create custom objects);
//   - the company counts as Pro (GET /user/tenant/plan is_pro: Pro or Enterprise, billed outside
//     Ambivo, or comped), the same rule Ambivo enforces on partner apps;
//   - it is not a partner sandbox (a sandbox is where the partner builds, not a client).
//
// The link installs the version Ambivo reviewed and certified: the frozen copy the review kept
// (reviews/code/<code fingerprint>.tar), whose fingerprint the certificate signs. Install runs it in a NEW
// container from Ambivo's image, never the partner's own container, so nothing the partner left running can
// read the admin's session or change the step. Later edits cannot change what the admin approved. Links last
// 7 days and install once. Only a hash of the link's secret is stored.
//
// An app with scheduled jobs (src/install/app-jobs.json) shows them too, with the secrets its jobs
// send (an outside service's API key, say). The admin types each value on the page; Install sends it to
// Ambivo with their session (PUT /app_job/secret) before the install step runs. Dev Studio never stores it.
//
// State (stateObjects):
//   deploylinks/<sha256 of secret>.json   { projectId, ownerId, ownerLogin, appName, appVersion,
//                                           objects:[{id,name}], codeSha256, created, exp, status, ... }
//   ratelimit/deploy-sign-in/<hash>.json  sign-in tries for one link
// Keystores (encrypted): the admin's session between sign-in and install, and the emailed-code step,
// both keyed by the link hash and removed after the install or on cancel.
import { createHash, randomBytes } from 'node:crypto';
import { oneByOne } from './onebyone.mjs';
import { startSignIn, finishSignIn, signOut as ambivoSignOut } from './ambivo-signin.mjs';
import { jobsFromFile, secretProblem, coreCall } from './appjobs.mjs';
import { isExpired, expiredText, notTakenText } from './expiry.mjs';

export const DEPLOY_LINK_MS = 7 * 24 * 3600 * 1000;
export const DEPLOY_SESSION_MS = 30 * 60 * 1000;   // how long a signed-in admin has to click Install
const CODE_MS = 10 * 60 * 1000;
const TRY_LIMIT = 5;
const TRY_WINDOW_MS = 10 * 60 * 1000;
const INSTALL_DIR = '/work/app/src/install';

export const SECRET_RE = /^[A-Za-z0-9_-]{43}$/;
export const hashOf = (secret) => createHash('sha256').update(String(secret)).digest('hex');
/** Installing for longer than this means the server stopped part way, so the link opens again. */
const STALE_INSTALL_MS = 30 * 60 * 1000;
const linkKey = (hash) => `deploylinks/${hash}.json`;
const triesKey = (hash) => `ratelimit/deploy-sign-in/${hash}.json`;

/** The object list and version from an app-objects.json text, for the admin's preview. */
/** The connected services app-objects.json declares. Core checks the names and signs the same list. */
const servicesOf = (cfg) => (Array.isArray(cfg?.services) ? [...new Set(cfg.services.filter((s) => typeof s === 'string'))].sort() : []);

/** Records the admin's approval of the services an app's certificate lists, before the install step runs.
 *  `certificate` is the app's certificate file. Returns null, or what to tell the admin. An Ambivo server
 *  without the route signs no services and asks for none. */
export async function approveServices(core, certificate) {
  let certId;
  try { certId = JSON.parse(certificate)?.certificate?.cert_id; } catch { /* no certificate */ }
  if (!certId) return 'This version has no certificate. Ask the app\'s maker for a new one.';
  const r = await coreCall(core, 'POST', 'app_consent', { cert_id: certId });
  return r.ok || r.code === 'NO_APP_JOBS' ? null : `The connections were not approved: ${r.error}`;
}

export function objectsFromInstallFile(text) {
  let cfg;
  try { cfg = JSON.parse(text); } catch { return null; }
  const objs = Array.isArray(cfg?.objects) ? cfg.objects : null;
  if (!objs?.length) return null;
  return {
    appVersion: typeof cfg.app_version === 'string' ? cfg.app_version : '',
    objects: objs.filter((o) => o && typeof o.collection_id === 'string')
      .map((o) => ({ id: o.collection_id, name: typeof o.name === 'string' && o.name ? o.name : o.collection_id })),
    ...(servicesOf(cfg).length ? { services: servicesOf(cfg) } : {}),
  };
}

/** True when install.mjs reaches outside its own folder, so a copy of the folder would not run. */
export const reachesOutside = (source) => /(['"`])\.\.\//.test(String(source));

/**
 * @param deps.app  what Dev Studio lends: getProject(id), runIn(id, argv, env), prepare(id), sh(id, cmd),
 *                  isBusy(id), setBusy(id, on), update(id, fn), emit(id, event), publicUrl,
 *                  aboutRefusal(id), certificateRefusal(id, {appKey, appVersion}): [status, body] or null,
 *                  expiryGate(id, {appId, fresh}): null, or why the app may not go to a client (expiry.mjs)
 */
export function createDeploy({ stateObjects, sessions, pending, config, fetchImpl = fetch, log = console.log, app }) {
  const readJson = async (key) => {
    const o = await stateObjects.get(key);
    if (!o) return null;
    try { return { rec: JSON.parse(o.body.toString('utf8')), etag: o.etag }; } catch { return null; }
  };
  const putJson = (key, rec, opts = {}) => stateObjects.put(key, JSON.stringify(rec), { contentType: 'application/json', ...opts });

  // ---- the partner's side ---------------------------------------------------------------------

  // What a client's admin reads. The builder's reasons stay with the builder.
  const ended = (on) => [410, { error: expiredText(on, 'Ask the partner who sent this link.'), expired: true }];
  const notReady = [409, { error: 'This app cannot be installed yet. Ask the partner who sent this link.' }];
  const appIdIn = (text) => { try { return String(JSON.parse(text).app_id || ''); } catch { return ''; } };
  const appKeyIn = (text) => { try { return String(JSON.parse(text).app_key || ''); } catch { return ''; } };

  /** Make a link for this project. Answers [status, body]. */
  async function mint(project, user) {
    const id = project.id;
    const expired = (on) => [409, { error: expiredText(on, 'Change or remove the date, then make a link.'), expired: true }];
    if (isExpired(project)) return expired(project.expiresOn);
    if (app.isBusy(id)) return [409, { error: 'The assistant is working. Make the link when it finishes, so it installs the finished app.' }];
    await app.prepare(id);
    let cfgText, installSrc;
    try {
      cfgText = (await app.sh(id, `cat ${INSTALL_DIR}/app-objects.json`)).stdout;
      installSrc = (await app.sh(id, `cat ${INSTALL_DIR}/install.mjs`)).stdout;
    } catch {
      return [409, { error: 'This app has no install step yet (src/install/install.mjs and app-objects.json). Ask the assistant to add it, then make the link.' }];
    }
    const parsed = objectsFromInstallFile(cfgText);
    if (!parsed) return [409, { error: 'The app\'s src/install/app-objects.json lists no custom objects. Ask the assistant to fix it, then make the link.' }];
    // Scheduled jobs are optional; a jobs file that cannot be read stops the link.
    let jobsText = null;
    try { jobsText = (await app.sh(id, `cat ${INSTALL_DIR}/app-jobs.json`)).stdout; } catch { /* no jobs */ }
    const jobs = jobsText === null ? null : jobsFromFile(jobsText);
    if (jobsText !== null && (!jobs || !/^[a-z][a-z0-9]{1,23}$/.test(jobs.appKey))) {
      return [409, { error: 'The app\'s src/install/app-jobs.json cannot be read. Ask the assistant to fix it, then make the link.' }];
    }
    // The fixed About page, and a current Ambivo certificate for this app_key and version (about.mjs).
    // Ambivo refuses to install the app's custom objects in a client's company without the certificate.
    const aboutRefused = await app.aboutRefusal(id);
    if (aboutRefused) return aboutRefused;
    let appKey = '';
    try { appKey = String(JSON.parse(cfgText).app_key || ''); } catch { /* checked above */ }
    const cert = await app.certificateRefusal(id, { appKey, appVersion: parsed.appVersion });
    if (!cert?.ok) return cert;
    // Everything the link shows and installs comes from the reviewed copy, the bytes the certificate signs.
    const files = await app.reviewedFiles(cert.codeSha256);
    if (!files) return [409, { error: 'The reviewed copy of this version is missing on Dev Studio. Submit the app for review again.' }];
    const at = (rel) => files.find((f) => f.path === rel)?.content.toString('utf8') ?? null;
    const frozenCfg = at('src/install/app-objects.json'), frozenSrc = at('src/install/install.mjs'), frozenJobs = at('src/install/app-jobs.json');
    const frozen = frozenCfg && frozenSrc && objectsFromInstallFile(frozenCfg);
    if (!frozen) return [409, { error: 'The reviewed version has no install step. Ask the assistant to add it, then submit a new version.' }];
    const frozenJobsParsed = frozenJobs === null ? null : jobsFromFile(frozenJobs);
    if (reachesOutside(frozenSrc)) {
      return [409, { error: 'The install step uses files outside src/install, so it cannot be sent as a link. Ask the assistant to keep everything it needs in src/install.' }];
    }
    // An app with an end date gets a link only when Ambivo has that date.
    const blocked = await app.expiryGate(id, { appId: appIdIn(frozenCfg), appKey: appKeyIn(frozenCfg) });
    if (blocked?.why === 'expired') return expired(blocked.expiresOn);
    if (blocked) return [409, { error: `The deploy link was not made. ${notTakenText(blocked, 'make the link again')}`, expiry: true }];
    const secret = randomBytes(32).toString('base64url');
    const hash = hashOf(secret);
    const short = hash.slice(0, 16);
    const now = Date.now();
    const rec = {
      projectId: id, ownerId: String(user.id), ownerLogin: user.login || '', appName: project.name,
      appId: appIdIn(frozenCfg), appVersion: frozen.appVersion, objects: frozen.objects, codeSha256: cert.codeSha256, certificate: cert.certificate, ...(frozen.services ? { services: frozen.services } : {}), created: now, exp: now + DEPLOY_LINK_MS, status: 'open',
      ...(frozenJobsParsed ? { appKey: frozenJobsParsed.appKey, jobs: frozenJobsParsed.jobs, secrets: frozenJobsParsed.secrets } : {}),
    };
    await putJson(linkKey(hash), rec, { ifNoneMatch: '*' });
    await app.update(id, (p) => {
      const links = (p.deployLinks ?? []).filter((l) => l.hash !== hash);
      links.push({ hash, short, created: now, exp: rec.exp, appVersion: rec.appVersion, status: 'open', by: user.login || '' });
      p.deployLinks = links.slice(-20);
    });
    log(`project ${id}: deploy link ${short} made by ${user.login} (app ${rec.appVersion || 'no version'}, ${rec.objects.length} objects)`);
    app.emit(id, { kind: 'note', text: `Deploy link made for version ${rec.appVersion || '(no version)'}. It works once, for 7 days.` });
    return [201, { url: `${app.publicUrl}/deploy/${secret}`, exp: rec.exp, appVersion: rec.appVersion, objects: rec.objects,
      jobs: rec.jobs ?? [], secrets: rec.secrets ?? [] }];
  }

  /** Stop a link that has not been used. */
  async function revoke(project, short) {
    const l = (project.deployLinks ?? []).find((x) => x.short === short);
    if (!l) return [404, { error: 'No such link.' }];
    const got = await readJson(linkKey(l.hash));
    if (got && got.rec.status === 'open') {
      try { await putJson(linkKey(l.hash), { ...got.rec, status: 'revoked' }, { ifMatch: got.etag }); }
      catch { return [409, { error: 'The link is being used right now. Try again in a minute.' }]; }
      await forgetSession(l.hash);
    }
    await app.update(project.id, (p) => {
      for (const x of p.deployLinks ?? []) if (x.short === short && x.status === 'open') x.status = 'revoked';
    });
    return [200, { revoked: short }];
  }

  /** What the Deploy dialog shows: open links (no secrets) and past deployments. */
  function status(project) {
    const now = Date.now();
    return {
      links: (project.deployLinks ?? []).map((l) => ({ short: l.short, created: l.created, exp: l.exp, appVersion: l.appVersion,
        status: l.status === 'open' && l.exp <= now ? 'expired' : l.status, by: l.by })).reverse(),
      deployments: [...(project.deployments ?? [])].reverse(),
    };
  }

  // ---- the admin's side (no Dev Studio sign-in; the link is the key) --------------------------

  async function openLink(secret) {
    if (!SECRET_RE.test(String(secret))) return { error: [404, { error: 'This link does not work. Ask for a new one.' }] };
    const hash = hashOf(secret);
    const got = await readJson(linkKey(hash));
    if (!got) return { error: [404, { error: 'This link does not work. Ask for a new one.' }] };
    const { rec } = got;
    if (rec.status === 'done') return { error: [410, { error: 'This link was used. The app is installed.', used: true }] };
    if (rec.status === 'revoked') return { error: [410, { error: 'This link was stopped. Ask for a new one.' }] };
    if (rec.exp <= Date.now()) return { error: [410, { error: 'This link has ended. Ask for a new one.' }] };
    const project = await app.getProject(rec.projectId);
    if (isExpired(project)) { await forgetSession(hash); return { error: ended(project.expiresOn) }; }
    return { hash, ...got, expiresOn: project?.expiresOn || null };
  }

  // `visit` is a random value in the admin's own browser. Whoever else holds the link does not have it,
  // so they cannot see or use the session that admin signed in with.
  async function info(secret, visit) {
    const l = await openLink(secret);
    if (l.error) return l.error;
    const s = await sessionInfo(l.hash, visit);
    return [200, { appName: l.rec.appName, appVersion: l.rec.appVersion, objects: l.rec.objects, partner: l.rec.ownerLogin,
      jobs: l.rec.jobs ?? [], secrets: l.rec.secrets ?? [], services: l.rec.services ?? [],
      exp: l.rec.exp, status: l.rec.status, expiresOn: l.expiresOn, ...(s ? { signedIn: s } : {}) }];
  }

  const tryOnce = (hash) => oneByOne(triesKey(hash), () => countTry(hash));
  async function countTry(hash) {
    const now = Date.now();
    const got = await readJson(triesKey(hash));
    const recent = (Array.isArray(got?.rec?.tries) ? got.rec.tries : []).filter((t) => typeof t === 'number' && now - t < TRY_WINDOW_MS);
    if (recent.length >= TRY_LIMIT) return Math.ceil((recent[0] + TRY_WINDOW_MS - now) / 60000);
    recent.push(now);
    await putJson(triesKey(hash), { tries: recent });
    return 0;
  }

  async function signIn(secret, body, visit) {
    const l = await openLink(secret);
    if (l.error) return l.error;
    const email = String(body.email ?? '').trim();
    const password = typeof body.password === 'string' ? body.password : '';
    if (!email || !password) return [400, { error: 'Enter your Ambivo email and password.' }];
    if (email.length > 100 || password.length > 128 || !/^[^@\s]+@[^@\s]+$/.test(email)) return [400, { error: 'Check the email and password.' }];
    const wait = await tryOnce(l.hash);
    if (wait) return [429, { error: `Too many sign-in tries. Wait ${wait} minutes, then try again.` }];
    await pending.remove(l.hash);
    let step;
    try {
      step = await startSignIn({ apiUrl: config.ambivoApi, email, password, deviceId: `devstudio-deploy-${l.hash.slice(0, 16)}`, os: 'web', fetchImpl });
    } catch (err) { return failure(err); }
    if (step.challenge) {
      await pending.save(l.hash, JSON.stringify({ challenge: step.challenge, email, visit: hashOf(visit) }), { exp: Date.now() + CODE_MS });
      return [200, { needCode: true, destination: step.challenge.destination }];
    }
    return keep(l, step.session, visit);
  }

  async function verify(secret, body, visit) {
    const l = await openLink(secret);
    if (l.error) return l.error;
    const meta = await pending.info(l.hash);
    if (!meta || !(meta.exp > Date.now())) { await pending.remove(l.hash); return [400, { error: 'Sign in again to get a new code.', restart: true }]; }
    let p;
    try { p = JSON.parse(await pending.get(l.hash)); } catch { await pending.remove(l.hash); return [400, { error: 'Sign in again to get a new code.', restart: true }]; }
    if (p.visit !== hashOf(visit)) return [400, { error: 'Sign in again to get a new code.', restart: true }];
    const code = String(body.code ?? '').replace(/\s+/g, '');
    if (!/^\d{4,8}$/.test(code)) return [400, { error: 'Enter the code from the email. It has 6 digits.' }];
    let step;
    try {
      step = await finishSignIn({ apiUrl: config.ambivoApi, challenge: p.challenge, code, email: p.email, fetchImpl });
    } catch (err) {
      if (err.code !== 'INVALID_MFA_CODE') await pending.remove(l.hash);
      const [st, out] = failure(err);
      return [st, err.code === 'INVALID_MFA_CODE' ? out : { ...out, restart: true }];
    }
    await pending.remove(l.hash);
    return keep(l, step.session, visit);
  }

  function failure(err) {
    if (err.code === 'UNREACHABLE') return [502, { error: err.message }];
    if (err.status === 429 || err.code === 'RATE_LIMIT_EXCEEDED') return [429, { error: err.message }];
    return [400, { error: err.message || 'Sign-in did not finish. Try again.' }];
  }

  const end = (s) => ambivoSignOut({ apiUrl: s.apiUrl, token: s.token, connectionId: s.connectionId, fetchImpl }).catch(() => {});

  /** The three checks. A session that fails one is ended at Ambivo at once and never stored. */
  async function keep(l, session, visit) {
    const company = session.tenantName || 'This company';
    if (session.sandbox) {
      await end(session);
      return [403, { error: `${company} is a partner sandbox. Sign in to the client's own company to install the app there.` }];
    }
    if (!session.isTenantAdmin) {
      await end(session);
      return [403, { error: `Only an admin of ${company} can install the app. Ask your company's admin to open this link.` }];
    }
    let isPro = false;
    try {
      const r = await fetchImpl(new URL('user/tenant/plan', session.apiUrl), { headers: { Authorization: `Bearer ${session.token}` } });
      const body = await r.json().catch(() => ({}));
      isPro = r.ok && body?.result === 1 && body.is_pro === true;
    } catch (err) {
      log(`deploy ${l.hash.slice(0, 16)}: plan check failed: ${err.message}`);
      await end(session);
      return [502, { error: 'Ambivo could not be reached to check the plan. Try again in a few minutes.' }];
    }
    if (!isPro) {
      await end(session);
      return [403, { error: `${company} is not on the Pro plan. Apps from development partners can be installed only in a company on Pro.`, notPro: true }];
    }
    const until = Math.min(Date.now() + DEPLOY_SESSION_MS, session.expiresAt * 1000, l.rec.exp);
    await forgetSession(l.hash);   // an earlier sign-in on this link ends at Ambivo
    await sessions.save(l.hash,
      JSON.stringify({ token: session.token, apiUrl: session.apiUrl, connectionId: session.connectionId, tenantId: session.tenantId, visit: hashOf(visit) }),
      { email: session.email, tenantName: session.tenantName, until });
    log(`deploy ${l.hash.slice(0, 16)}: ${session.email} of ${session.tenantName} signed in and passed the checks`);
    return [200, { ready: true, company: session.tenantName, email: session.email, until }];
  }

  /** The stored session when this browser signed it in, else null. */
  async function sessionOf(hash, visit) {
    if (!visit || !(await sessions.info(hash))) return null;
    try { const s = JSON.parse(await sessions.get(hash)); return s.visit === hashOf(visit) ? s : null; }
    catch (err) { log(`deploy ${hash.slice(0, 16)}: reading the session: ${err.message}`); return null; }
  }

  async function sessionInfo(hash, visit) {
    const meta = await sessions.info(hash);
    if (!meta) return null;
    if (!(meta.until > Date.now())) { await forgetSession(hash); return null; }
    if (!(await sessionOf(hash, visit))) return null;
    return { email: meta.email, company: meta.tenantName, until: meta.until };
  }

  async function forgetSession(hash) {
    await pending.remove(hash).catch(() => {});
    if (!(await sessions.info(hash))) return;
    try { const s = JSON.parse(await sessions.get(hash)); if (s?.token) await end(s); } catch { /* gone */ }
    await sessions.remove(hash);
  }

  async function cancel(secret, visit) {
    if (!SECRET_RE.test(String(secret))) return [404, { error: 'This link does not work.' }];
    const hash = hashOf(secret);
    if (await sessionOf(hash, visit)) await forgetSession(hash);
    return [200, { signedOut: true }];
  }

  /** Run the frozen install step once with the admin's session, then end the session. */
  async function install(secret, body = {}, visit) {
    const l = await openLink(secret);
    if (l.error) return l.error;
    // Each secret the jobs need, typed by the admin. Checked before anything runs; held only for this request.
    const needed = Array.isArray(l.rec.secrets) ? l.rec.secrets : [];
    const given = body?.secrets && typeof body.secrets === 'object' ? body.secrets : {};
    for (const s of needed) {
      const problem = secretProblem(s.name, given[s.name], s.host);
      if (problem) return [400, { error: problem === `Enter the value for ${s.name}.` ? `Enter the ${s.label || s.name}.` : problem }];
    }
    const stale = l.rec.status === 'installing' && Date.now() - (l.rec.started || 0) > STALE_INSTALL_MS;
    if (l.rec.status !== 'open' && !stale) return [409, { error: 'The app is being installed right now. Wait for it to finish.' }];
    const meta = await sessions.info(l.hash);
    if (!meta || !(meta.until > Date.now())) return [401, { error: 'Sign in again to install.', restart: true }];
    const s = await sessionOf(l.hash, visit);
    if (!s) return [401, { error: 'Sign in again to install.', restart: true }];
    const id = l.rec.projectId;
    if (!(await app.getProject(id))) return [410, { error: 'This app was deleted in Dev Studio. Ask the partner for a new link.' }];
    if (app.isBusy(id)) return [409, { error: 'The partner is changing the app right now. Try again in a few minutes.' }];
    // The date may have changed since the link was made.
    const blocked = await app.expiryGate(id, { appId: l.rec.appId, fresh: false });
    if (blocked) return blocked.why === 'expired' ? ended(blocked.expiresOn) : notReady;
    // Claim the link, so a second click or a second tab cannot install twice.
    try { await putJson(linkKey(l.hash), { ...l.rec, status: 'installing', started: Date.now() }, { ifMatch: l.etag }); }
    catch { return [409, { error: 'The app is being installed right now. Wait for it to finish.' }]; }
    app.setBusy(id, true);
    let r;
    try {
      await app.prepare(id);
      // Always the API the admin signed in to. install.mjs falls back to Ambivo's own address when this is
      // unset, which on a partner cluster sent the admin's token to Ambivo instead of the cluster's Core.
      const env = { AMBIVO_TOKEN: s.token, AMBIVO_API_URL: s.apiUrl || config.ambivoApi };
      // The secrets first, so the jobs the install step adds can run at once. A refusal stops the install.
      let refused = null;
      if (l.rec.services?.length) {
        const problem = await approveServices({ fetchImpl, apiUrl: s.apiUrl || config.ambivoApi, token: s.token }, l.rec.certificate);
        if (problem) refused = `Error: ${problem}`;
      }
      for (const sec of refused ? [] : needed) {
        const c = await coreCall({ fetchImpl, apiUrl: s.apiUrl || config.ambivoApi, token: s.token }, 'PUT',
          `app_job/secret/${encodeURIComponent(l.rec.appKey)}/${encodeURIComponent(sec.name)}`, { value: given[sec.name], host: sec.host });
        if (!c.ok) { refused = `Error: The ${sec.label || sec.name} was not saved: ${c.error}`; break; }
      }
      r = refused ? { code: 1, out: '', err: refused }
        : !l.rec.codeSha256
          ? { code: 1, out: '', err: 'Error: This link was made before installs ran from the reviewed copy. Ask the partner for a new link.' }
          : await app.runReviewed(l.rec.codeSha256, l.hash.slice(0, 16), ['node', '/work/app/src/install/install.mjs', '--tenant', String(s.tenantId || '')], env,
            { certificate: l.rec.certificate });
    } catch (err) {
      // Dev Studio's own failure. The record below reopens the link.
      log(`project ${id}: deploy ${l.hash.slice(0, 16)} could not run: ${err.message}`);
      r = { code: 1, out: '', err: 'Error: Dev Studio could not run the install step. Try again in a few minutes.' };
    } finally {
      app.setBusy(id, false);
      await forgetSession(l.hash);
    }
    const ok = r.code === 0;
    const line = (String(r.err || '').split('\n').map((x) => x.trim()).find((x) => /error/i.test(x)) || '').replace(/^Error:\s*/, '');
    const now = Date.now();
    const entry = { at: now, company: meta.tenantName || '', tenantId: String(s.tenantId || ''), by: meta.email || '',
      appVersion: l.rec.appVersion, ok, link: l.hash.slice(0, 16), ...(ok ? {} : { error: line.slice(0, 300) }) };
    // A failed run leaves the link open, so the admin can fix the cause and try again.
    const latest = await readJson(linkKey(l.hash));
    await putJson(linkKey(l.hash), { ...(latest?.rec ?? l.rec), status: ok ? 'done' : 'open', last: entry });
    await app.update(id, (p) => {
      p.deployments = [...(p.deployments ?? []), entry].slice(-50);
      for (const x of p.deployLinks ?? []) if (x.hash === l.hash) { x.status = ok ? 'done' : 'open'; x.company = entry.company; }
    });
    log(`project ${id}: deploy ${l.hash.slice(0, 16)} to ${entry.company} (${entry.tenantId}) by ${entry.by}: ${ok ? 'installed' : `failed: ${line}`}`);
    app.emit(id, { kind: 'note', text: ok
      ? `Installed version ${entry.appVersion || '(no version)'} in ${entry.company}, by its admin ${entry.by}.`
      : `The install in ${entry.company} did not finish: ${line || 'the install step stopped with an error.'}` });
    if (!ok) return [500, { error: line ? `The install did not finish: ${line}` : 'The install did not finish. The partner can see what happened in Dev Studio.' }];
    return [200, { installed: true, company: entry.company, appVersion: entry.appVersion, output: String(r.out || '').slice(-4000) }];
  }

  /** The app is being deleted: its deploy links stop working and their records are deleted. */
  async function forgetApp(project) {
    let removed = 0;
    for (const l of project.deployLinks ?? []) {
      try { await stateObjects.delete(linkKey(l.hash)); removed += 1; } catch (err) { log(`project ${project.id}: deleting deploy link ${l.short}: ${err.message}`); }
      await forgetSession(l.hash).catch(() => {});
    }
    return removed;
  }

  return { mint, revoke, status, info, signIn, verify, install, cancel, forgetApp };
}
