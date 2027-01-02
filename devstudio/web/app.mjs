// Copyright (c) 2026 Ambivo, Inc. Licensed under the Ambivo Developer Kit License. See LICENSE.
// Dev Studio: a browser page in front of headless Claude Code, one container per project.
// createApp() builds the request handler from its parts (settings, container driver, key store,
// GitHub client), so tests can swap any of them for a fake. server.mjs wires the real ones.
import { readFileSync, mkdirSync, existsSync, writeFileSync, unlinkSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sign, verify, parseCookies, cookie, hostName } from './session.mjs';
import { oneByOne } from './onebyone.mjs';
import { parseTar, findSecrets, createGitHub } from './github.mjs';
import { PREVIEW_PORT, EXPORT_EXCLUDES } from './drivers/docker.mjs';
import { zipFiles, clientFiles } from './zipfile.mjs';
import { createFileProjects } from './projects.mjs';
import { createShares, ShareError } from './share.mjs';
import { openaiKeyProblem, codexArgv, codexContext, codexEvent, codexNewAppPrompt, stepTokens } from './codex.mjs';
import { createKeyStore } from './keystore.mjs';
import { createLocalObjects } from './objects.mjs';
import { checkBrief, docxText, BriefError, BRIEF_DIR, BRIEF_MAX } from './brief.mjs';
import { planImport, importTar, unpackEntry, finalContent, nameFromFile, cleanFileName, ImportError, NO_BRIEF, IMPORT_MAX, IMPORT_LIMITS, LINK_MAX, LINK_LIMITS } from './importzip.mjs';
import { createImportLinks, fileReader, diskFree, LinkError, SWEEP_EVERY_MS } from './importlinks.mjs';

/**
 * What one person may bring in by import: apps they own, unpacked bytes over all their imported apps, and
 * free disk space Dev Studio keeps for everyone else. New apps made here are not limited by this.
 */
export const IMPORT_QUOTA = { projects: 50, bytes: 5 * 1024 ** 3, reserveBytes: 2 * 1024 ** 3 };
import { dataModelView, objectsSummaryFromText, OBJECTS_FILE, MODEL_DOC } from './datamodel.mjs';
import { createAccess, parseNames, names, isEmailUid } from './access.mjs';
import { createPartnerSource } from './partnersource.mjs';
import { createApply } from './apply.mjs';
import { createSes } from './notify.mjs';
import { createEmailCode, CODE_MS as EMAIL_CODE_MS } from './emailcode.mjs';
import { parsePhases, PhasesError, newPhases, mergePhases, importedPhases, findPhase, cannotStart, phasesView, openingPrompt, phase0Prompt, portPhase0Prompt,
  PHASE0, PHASES_FILE, PHASE_DOCS, PHASE_ID, handoffFile } from './phases.mjs';
import { startSignIn, finishSignIn, signOut as ambivoSignOut, DEFAULT_API as AMBIVO_DEFAULT_API } from './ambivo-signin.mjs';
import { createDeploy } from './deploy.mjs';
import { createMarket, BROWSE, withMarketFooter, isPartnerCluster } from './market.mjs';
import { aboutProblems, certificateProblem, projectReader, CERTIFICATE_FILE } from './about.mjs';
import { createReviews, createRemoteReviews, hiddenFiles, reviewTarKey } from './review.mjs';
import { createKeyRelay, RELAY_ROUTE, scrub } from './keyrelay.mjs';
import { fingerprint } from './fingerprint.mjs';
import { JOBS_FILE, JOB_ID, JobsError, cleanJobsDoc, coreCall, jobsForCore, objectsForJobs, secretProblem, jobPresets } from './appjobs.mjs';
import { createExpiry, resolveExpiry, expiryOptions, expiryView, expiredText, isExpired } from './expiry.mjs';
import { setInstallable, installableState } from './installable.mjs';

/** Exit codes that mean a run hit its container's memory cap (see the error emitted when a run ends). */
const OUT_OF_MEMORY_CODES = new Set([134, 137]);
/** The page shows this under a memory error: building on your own computer has no shared memory cap. */
const BUILD_LOCALLY_HELP = {
  text: 'Large apps build faster on your own computer, with all its memory. Use the free Docker image.',
  link: 'How to start with Docker',
  href: 'https://www.ambivo.com/documentation/guides/dev-studio#docker',
};

const HERE = dirname(fileURLToPath(import.meta.url));
// Claude Code model aliases a partner may pick per app. '' is Claude Code's default.
export const MODELS = ['', 'sonnet', 'opus'];
const DEFAULT_PLUGIN = '/opt/ambivo-devkit';
const LOCAL_USER = Object.freeze({ id: 'local', login: 'local' });
const ID = '[a-f0-9]{12}';

// The plugin is written for a terminal. In Dev Studio the partner has only the web page and its buttons.
/**
 * What the assistant is told on a partner cluster's Dev Studio: the partner's own API and domain.
 * Empty on Ambivo's own (no DEVSTUDIO_APPS_DOMAIN).
 */
export function clusterContext(config) {
  const domain = String(config?.appsDomain || '').trim();
  if (!domain) return [];
  const api = String(config.ambivoApi || '').trim();
  return [
    `This Dev Studio belongs to a partner cluster. Its Ambivo API is ${api}.`,
    `The partner's apps, sign-in and sandbox companies are on ${domain}, for example https://crm.${domain} and https://auth.${domain}.`,
    'Never put ingress.ambivo.com, crm.ambivo.com or any other ambivo.com app or API host in code, config or links.',
    "Read the API address from the app's runtime config. For a production build, use the API above.",
    'API documentation still comes from apidocs.ambivo.com.',
  ];
}

export function devStudioContext(serverMode, config = null) {
  return [
    'You are running inside Ambivo Dev Studio. The partner talks to you through a web page and has no terminal.',
    'Never ask them to run a command. Run commands yourself when they are needed.',
    'To try the app, they click Preview at the top of the page. It runs the app from /work/app and opens it in a new tab.',
    'They sign in there with their sandbox account. Do not start your own dev server on port 4200; Preview uses it.',
    'Dev Studio starts Preview when a phase starts, if the app is installed. It answers on http://localhost:4200, so take your',
    'screenshots there. If nothing answers, say in your reply that you did not check the screens.',
    ...(serverMode ? ['If the Ambivo tools say there is no sign-in or it has ended, ask the partner to click "Sign in to your Ambivo sandbox" on the left of the page, then send their next message.'] : []),
    serverMode
      ? 'To take the code, they click Download zip or Push to GitHub. Do not run /ambivo-bundle or push to GitHub yourself.'
      : 'To take the code, they click Download zip. Do not offer /ambivo-bundle or a GitHub push from here.',
    'A large app is built in phases (the ambivo-phased-build rules). The page lists the phases from docs/PHASES.md with their status and cost,',
    'and has the buttons Start phase, Approve phase and Reopen. Each phase is a new conversation with you.',
    'Only the partner approves a phase, with the Approve phase button. Never say a phase is approved, and never start the next phase yourself.',
    'When a phase is done, end your reply by asking the partner to check it and click Approve phase.',
    'A client brief the partner uploaded is in /work/brief.',
    ...clusterContext(config),
  ].join(' ');
}

/** What kind of Claude credential this is, from its prefix only (the value is never logged). */
export function keyKind(key) {
  const k = String(key || '').trim();
  if (k.startsWith('sk-ant-oat')) return 'subscription';   // `claude setup-token`: Claude Pro/Max/Team
  if (k.startsWith('sk-ant-admin')) return 'admin';
  if (k.startsWith('sk-ant-api')) return 'api';
  return k.startsWith('sk-ant-') ? 'api' : 'unknown';
}

/**
 * Check the credential before saving it, so a wrong one fails now instead of after minutes of retries.
 * A subscription token cannot be checked this way (it is not an API key); Claude Code checks it on first use.
 */
export async function keyProblem(key, fetchImpl = fetch, log = console.log) {
  const kind = keyKind(key);
  if (kind === 'unknown') return 'Paste an Anthropic API key (sk-ant-api…) or a Claude subscription token (sk-ant-oat…).';
  if (kind === 'admin') return 'That is an Anthropic Admin key. It cannot run Claude. Use an API key from console.anthropic.com instead.';
  if (kind === 'subscription') return null;
  try {
    const r = await fetchImpl('https://api.anthropic.com/v1/models?limit=1', {
      headers: { 'x-api-key': String(key).trim(), 'anthropic-version': '2023-06-01' },
      signal: AbortSignal.timeout(10000),
    });
    if (r.ok) return null;
    let type = '';
    try { type = (await r.json())?.error?.type || ''; } catch {}
    log(`key check: HTTP ${r.status} ${type} (api key, prefix only)`);
    if (r.status === 401) return 'Anthropic does not recognise that API key. It may have been deleted, or copied with a missing character.';
    if (r.status === 403) return 'Anthropic accepted the key but will not let it run models. Check the key\'s workspace in console.anthropic.com.';
    return null; // other answers (rate limit, outage): let the run report it
  } catch {
    return null;
  }
}

/** Summarise one stream-json line from `claude -p` into a page event, or null to skip. */
export function toEvent(msg) {
  if (msg.type === 'system' && msg.subtype === 'init') return { kind: 'status', text: 'Working…', session: msg.session_id };
  if (msg.type === 'assistant') {
    const parts = msg.message?.content ?? [];
    const text = parts.filter((c) => c.type === 'text').map((c) => c.text).join('\n').trim();
    const tools = parts.filter((c) => c.type === 'tool_use').map((c) => {
      const i = c.input ?? {};
      const what = i.file_path || i.command || i.path || i.pattern || i.query || '';
      // mcp__plugin_ambivo-devkit_ambivo__whoami -> whoami
      const name = String(c.name).replace(/^mcp__.*?__/, '');
      return `${name}${what ? `: ${String(what).slice(0, 140)}` : ''}`;
    });
    if (text) return { kind: 'assistant', text };
    if (tools.length) return { kind: 'tool', text: tools.join('\n') };
    return null;
  }
  if (msg.type === 'result') {
    return {
      kind: 'done', session: msg.session_id, error: msg.is_error || undefined,
      cost: typeof msg.total_cost_usd === 'number' ? msg.total_cost_usd : undefined,
      text: /budget/i.test(String(msg.subtype || '')) ? 'Stopped at the spending limit. Raise the limit to carry on.'
        : msg.is_error ? (msg.result || 'The run stopped with an error.') : undefined,
    };
  }
  return null;
}

/**
 * PROTOTYPE convenience (laptop mode only): with no token typed in, use the session the developer
 * created on this computer with `ambivo-mcp.mjs login`. Read at request time, kept only in memory.
 */
function localAmbivoSession() {
  try {
    const f = join(process.env.XDG_CONFIG_HOME || join(process.env.HOME, '.config'), 'ambivo-devkit', 'session.json');
    const s = JSON.parse(readFileSync(f, 'utf8'));
    return s.token && (!s.expiresAt || s.expiresAt > Date.now() / 1000) ? s : undefined;
  } catch {
    return undefined;
  }
}

const LOGIN_COMMAND = `node ${join(HERE, '..', '..', 'plugins', 'ambivo-devkit', 'mcp', 'ambivo-mcp.mjs')} login`;

/**
 * Local driver only: has the maker signed in to Claude Code in this container (`claude`, then /login),
 * or set a key in its environment? Then a run needs no key saved in Dev Studio. Read at request time.
 */
function claudeSignedInHere() {
  if (process.env.ANTHROPIC_API_KEY || process.env.CLAUDE_CODE_OAUTH_TOKEN) return true;
  return existsSync(join(process.env.CLAUDE_CONFIG_DIR || join(process.env.HOME || '', '.claude'), '.credentials.json'));
}

/** Laptop mode answers only its own page: a localhost Host (no DNS rebinding), and an Origin, if sent, of that same host. */
export function localRequestAllowed(req) {
  const host = String(req.headers.host || '').toLowerCase();
  const name = host.replace(/:\d+$/, '');
  if (!['localhost', '127.0.0.1', '[::1]'].includes(name)) return false;
  const origin = req.headers.origin;
  return origin === undefined || String(origin).toLowerCase() === `http://${host}`;
}
/**
 * Laptop mode: the secret in Dev Studio's link (http://localhost:4300/?token=...), kept in the data folder so a
 * restart keeps the same link. Inside the dev container, Docker hands every request from outside over from its
 * own address, so the Host check alone cannot tell this computer from another one on the network, or from
 * another container. A request on this machine's own loopback (an IDE's port forwarding, a terminal in the
 * container) needs no secret.
 */
export function loadAccessToken(dir) {
  const file = join(dir, 'access-token');
  try { const t = readFileSync(file, 'utf8').trim(); if (/^[a-f0-9]{48}$/.test(t)) return t; } catch { /* first start */ }
  mkdirSync(dir, { recursive: true });
  const t = randomBytes(24).toString('hex');
  writeFileSync(file, t, { mode: 0o600 });
  return t;
}
const ACCESS_COOKIE = 'ds_access';
const isLoopback = (addr) => /^(127\.|::1$|::ffff:127\.)/.test(String(addr || ''));
function sameSecret(a, b) {
  const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || ''));
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
}

const esc = (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/** Only the scripts written in the page itself may run: nothing the page later inserts. */
export function scriptPolicy(html) {
  const hashes = [...String(html).matchAll(/<script>([\s\S]*?)<\/script>/g)]
    .map((m) => `'sha256-${createHash('sha256').update(m[1].replace(/\r\n/g, '\n')).digest('base64')}'`);
  return `script-src ${hashes.join(' ') || "'none'"}; object-src 'none'; base-uri 'none'`;
}

function sendPage(res, headers, html) {
  const text = String(html);
  res.writeHead(200, { ...headers, 'Content-Security-Policy': scriptPolicy(text) });
  return res.end(text);
}

function json(res, code, body, headers = {}) {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
}

function page(res, code, title, html, headers = {}) {
  res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title>
<body style="font:16px/1.5 system-ui,sans-serif;margin:32px auto;padding:0 16px;max-width:720px;color:#0f172a;background:#f8fafc"><style>a{color:#0f172a}</style>${html}</body>`);
}

async function readBody(req, max = 100000) {
  let raw = '';
  for await (const c of req) { raw += c; if (raw.length > max) throw new BriefError('The request is too large. A brief file can be up to 10 MB.', 413); }
  return raw ? JSON.parse(raw) : {};
}

/**
 * A raw upload (a brief, an imported zip), refused past `max` bytes. The rest is not kept: Node reads it
 * away after the answer, so the browser sees the refusal instead of a broken connection.
 */
function readRaw(req, max, tooLarge = 'The file is larger than 10 MB. Send a smaller copy, for example without pictures.') {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let n = 0;
    const done = () => { req.off('data', onData); req.off('end', onEnd); req.off('error', onError); };
    const onData = (c) => {
      n += c.length;
      if (n > max) {
        done();
        // Read the rest away, up to as much again; past that the sender gets a closed connection.
        req.on('data', (d) => { n += d.length; if (n > 2 * max) req.destroy(); });
        return reject(new BriefError(tooLarge, 413));
      }
      chunks.push(c);
    };
    const onEnd = () => { done(); resolve(Buffer.concat(chunks)); };
    const onError = (err) => { done(); reject(err); };
    req.on('data', onData); req.on('end', onEnd); req.on('error', onError);
  });
}

async function readAll(stream, max) {
  const chunks = [];
  let n = 0;
  for await (const c of stream) {
    n += c.length;
    if (n > max) throw new Error(`The project is larger than ${max >> 20} MB without node_modules.`);
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

/** Sign-in tries allowed per GitHub user in the window below. */
/** The framework an imported app was made with, from its package.json, or ''. Never throws. */
export function frameworkOf(content) {
  let pkg;
  try { pkg = JSON.parse(Buffer.from(content).toString('utf8')); } catch { return ''; }
  const deps = { ...(pkg?.dependencies || {}), ...(pkg?.devDependencies || {}) };
  for (const [dep, name] of [['next', 'Next.js'], ['nuxt', 'Nuxt'], ['@angular/core', 'Angular'], ['react', 'React'], ['vue', 'Vue'], ['svelte', 'Svelte'], ['solid-js', 'Solid']]) {
    if (Object.hasOwn(deps, dep)) return name;
  }
  return '';
}

/** The note after importing an app made elsewhere. */
export function portNote(framework) {
  return `This app was made ${framework ? `with ${framework}` : 'outside Ambivo'}. Every Ambivo app is made from the Ambivo starter, so Dev Studio rebuilds it from the starter, in phases. ` +
    'The original is in the folder original. The assistant reads it, and never runs it. Send a message to start phase 0, for example: Port this app.';
}

/** The note after an import's starter sync (plugins/ambivo-devkit/scripts/ambivo-starter-sync.mjs), or ''. */
export function starterSyncNote(out) {
  if (out?.changed && out.files?.length) {
    return `This app was made with an older starter. Dev Studio updated ${out.files.join(' and ')} to the current starter's packages. Ambivo's review accepts only those.`;
  }
  if (out?.extras?.length) {
    const n = out.extras.length;
    return `This app uses ${n === 1 ? 'a package' : `${n} packages`} the starter does not have: ${out.extras.slice(0, 10).join(', ')}. Ambivo's review will not approve the app until ${n === 1 ? 'it is' : 'they are'} removed.`;
  }
  return '';
}

export const AMBIVO_SIGN_IN_LIMIT = 5;
export const AMBIVO_SIGN_IN_WINDOW_MS = 10 * 60 * 1000;
const AMBIVO_CODE_MS = 10 * 60 * 1000;     // how long Dev Studio waits for the emailed code
/** Object key of a user's recent Ambivo sign-in tries: { tries: [ms, ...] }. */
export const ambivoTriesKey = (uid) => `ratelimit/ambivo-sign-in/${uid}.json`;
/** Object key of the recent tries to sign in to Dev Studio with this email. A hash: no email in a key. */
export const ambivoEntryTriesKey = (email) => `ratelimit/ambivo-entry/${createHash('sha256').update(String(email).trim().toLowerCase()).digest('hex')}.json`;
/** How often an open event stream gets a comment line, so a load balancer never sees it idle (60 s). */
export const KEEPALIVE_MS = 25_000;
/** The longest a one-off command in a project (the sandbox teardown) may run before it is given up. */
export const RUN_IN_TIMEOUT_MS = 15 * 60_000;
export const AMBIVO_ENDED = 'Your Ambivo sandbox sign-in has ended. Sign in again.';

/**
 * @param ambivoSessions  server mode: a key store (folder 'ambivo', purpose 'ambivo-session') for each
 *                        partner's Ambivo sandbox session. null turns the Ambivo sign-in routes off.
 * @param projectStore    where projects and their histories are saved (projects.mjs). Default: the
 *                        projects.json file in DEVSTUDIO_DATA, as before.
 * @param files           saves and restores each project's volumes (projectfiles.mjs), or null when
 *                        they live only on this host
 * @param shares          share links (share.mjs). Default: built files in config.shares on this host.
 * @param openaiKeys      each user's OpenAI key for Codex projects (a key store, purpose 'openai-key').
 *                        Default: local files under DEVSTUDIO_DATA/openai.
 * @param githubTokens    server mode: a key store (folder 'github', purpose 'github-token') holding each
 *                        session's GitHub user token, by session id. Default: local files.
 * @param ambivoPending   server mode: a key store (folder 'ambivo-pending', purpose 'ambivo-pending')
 *                        holding the emailed-code step of an Ambivo sign-in, by GitHub user id.
 * @param objects         the object store (objects.mjs or s3.mjs) for plain state: the Ambivo sign-in
 *                        rate limit, and share builds. Default: the key store's own store.
 * @param access          who may sign in (access.mjs). Default: built here, from partnerSource when there is one.
 * @param partnerSource   the Partner Program source (partnersource.mjs). Default: built and started here
 *                        when config.partnerProg.on and `access` is not given.
 * @param keepAliveMs     how often an open event stream gets a comment line (KEEPALIVE_MS)
 */
export function createApp({ config, driver, keys, github = null, ambivoSessions = null, projectStore = null, files = null, shares = null, openaiKeys = null, githubTokens = null, ambivoPending = null, deploySessions = null, deployPending = null, objects = null, access: accessIn = null, mailer = null, partnerSource: partnerSourceIn = null, fetchImpl = fetch, log = console.log, previewPoll = { tries: 90, ms: 2000 }, importMax = IMPORT_MAX, importQuota = IMPORT_QUOTA, diskFreeFn = diskFree, keepAliveMs = KEEPALIVE_MS, runInTimeoutMs = RUN_IN_TIMEOUT_MS, coreTimeoutMs = undefined, keyRelay = null, relayFetch = fetch }) {
  // The Partner Program source (config.partnerProg.on): who may sign in beyond the floor comes from there.
  const partnerSource = partnerSourceIn ?? (!accessIn && config.partnerProg?.on
    ? createPartnerSource({ config, fetchImpl, objects: objects || keys?.store || createLocalObjects(config.data), lookup: github ? (name) => github.lookup(name) : null, log })
    : null);
  partnerSource?.start();
  const access = accessIn ?? createAccess({ objects: null, dataDir: config.data, lookup: github ? (name, token) => github.lookup(name, token) : null, source: partnerSource });
  // DEVSTUDIO_ADMINS is "login:id"; with the id, a renamed account keeps the right and the freed name gets nothing.
  const admins = parseNames(config.admins || []);
  const isAdmin = (user) => !!user?.login && admins.some((a) => names(a, { id: user.id, login: user.login }));
  // Ambivo accounts that may sign in (access.decideAmbivo), checked again on every request (stillAllowed).
  const ambivoRules = { emails: config.allowedEmails || [], domains: config.allowedEmailDomains || [], private: !!config.private };
  // Sign in with GitHub: the GitHub App is set up and, on a private install, GitHub accounts are listed.
  // Without it an Ambivo-signed-in person can still connect GitHub to push, when the App is set up.
  const githubSignIn = !!github && (!config.private || (config.allowed || []).length > 0);
  const isAmbivoUser = (user) => isEmailUid(user?.id);
  // A code emailed to a work address (emailcode.mjs): Ambivo's own install, with the access email set up.
  const nc = config.partnerProg?.notify;
  const sendMail = mailer ?? (nc?.on ? createSes({ region: nc.region, endpoint: nc.sesEndpoint, fetchImpl }).send : null);
  const emailCode = config.serverMode && !config.private && sendMail
    ? createEmailCode({ send: (m) => sendMail({ from: nc?.from, replyTo: nc?.replyTo, configurationSet: nc?.configurationSet, ...m }),
      allowed: async (email) => (await access.decideEmail(email, ambivoRules)).ok, log }) : null;
  // People not on the list ask for access (apply.mjs). Only in server mode, with the Partner Program.
  // Without a GitHub account too, when a sign-in code can be emailed once they are approved.
  const apply = config.serverMode && partnerSource && config.partnerProg?.apply?.on
    ? createApply({ config, source: partnerSource, fetchImpl, log, byEmail: !!emailCode }) : null;
  // Who to ask about access. A private install is run by the partner, not by Ambivo.
  const askContact = config.private ? 'Ask the person who runs this Dev Studio.' : 'Ask your Ambivo contact.';
  const { serverMode } = config;
  const PLUGIN = config.plugin || DEFAULT_PLUGIN;
  // Local driver: the maker's own Claude Code sign-in in the container stands in for a saved Claude key.
  const ownLogin = () => driver.kind === 'local' && claudeSignedInHere();

  // ---- the key relay (keyrelay.mjs): a saved key never enters a project's container ---------------
  // relayFetch is the relay's own fetch to the model APIs; tests pass a fake. In server mode web is
  // reached only through Caddy, which sets X-Forwarded-For to the address it saw.
  const relay = keyRelay ?? createKeyRelay({ fetchImpl: relayFetch, log, trustForwardedFor: serverMode, maxMs: config.keyRelayMaxMs || undefined,
    runUsd: config.keyRelayRunUsd || undefined });
  /**
   * Where a project's container reaches the relay. Server mode: the public URL, through the egress
   * proxy (squid allows this host). The local driver: this same computer. A laptop with Docker: the
   * host, as host.docker.internal (the driver maps it on Linux). DEVSTUDIO_KEY_RELAY_URL overrides all.
   */
  const relayOrigin = () => config.keyRelayUrl || (serverMode ? config.publicUrl
    : driver.kind === 'local' ? `http://127.0.0.1:${config.port}` : `http://host.docker.internal:${config.port}`);
  const relayBase = (id) => `${relayOrigin()}/key-relay/${id}`;
  // Laptop with Docker: containers that reached the relay since they started. Checked once per start.
  const relayReached = new Set();
  /** Laptop with Docker: can the project's container reach the relay? Any HTTP answer counts. No secret is sent. */
  function relayReachable(id) {
    const target = `${relayOrigin()}/key-relay/ping`;
    const js = `fetch(${JSON.stringify(target)},{signal:AbortSignal.timeout(5000)}).then(()=>process.exit(0),()=>process.exit(1))`;
    return driver.sh(id, `node -e '${js.replace(/'/g, `'\\''`)}'`).then(() => true, () => false);
  }

  // ---- the dev container's checks (local driver, in the image only) ------------------------------
  // What ambivo-start saved at start, then the full check (the Claude sign-in tried for real) in the
  // background, and again on "Check again". Until a full check passes, no new app or message runs.
  let setup = null;
  let setupRun = null;
  if (driver.kind === 'local' && config.checks) {
    try { setup = JSON.parse(readFileSync(join(config.data, 'startup.json'), 'utf8')); } catch { /* not saved yet */ }
  }
  function checkSetup() {
    if (driver.kind !== 'local' || !config.checks) return Promise.resolve(null);
    setupRun ??= new Promise((resolve) => {
      execFile(process.execPath, [config.checks, '--auth', '--json'], { timeout: 150_000, maxBuffer: 1 << 20 }, (err, stdout) => {
        try { setup = JSON.parse(stdout); } catch { log(`checks: ${err?.message || 'no answer'}`); }
        setupRun = null;
        resolve(setup);
      });
    });
    return setupRun;
  }
  checkSetup();
  /** Refuse work only on a full check that failed: a check still running, or none at all, refuses nothing. */
  const notReady = () => (setup?.auth && !setup.ready
    ? 'Dev Studio is not ready yet. See Status on the left, fix what it lists, then click Check again.' : null);
  mkdirSync(config.data, { recursive: true });

  // Project records are saved (no secrets). Claude keys are in the key store, per user.
  const store = projectStore || createFileProjects({ dataDir: config.data });
  const openai = openaiKeys || createKeyStore({ dataDir: config.data, folder: 'openai', purpose: 'openai-key' });
  const share = shares || createShares({ dir: config.shares, driver, fetchImpl, apiUrl: config.ambivoApi, apiOrigin: config.apiOrigin, log, objects });
  const projects = store.cache;   // id -> record + events, as loaded on this server
  const ambivoTokens = new Map(); // project id -> Ambivo token typed in for it (memory only)
  // Server mode only. Kept in the object store, so a restart or another server keeps them.
  //   ghTokens       session id -> { token, exp }: the GitHub user token, encrypted
  //   pendingStore   GitHub user id -> { challenge, email }, meta { exp }: waiting for the emailed code
  //   stateObjects   ratelimit/ambivo-sign-in/<uid>.json: recent Ambivo sign-in tries
  const ghTokens = !serverMode ? null : (githubTokens || createKeyStore({ dataDir: config.data, folder: 'github', purpose: 'github-token' }));
  const pendingStore = !serverMode ? null : (ambivoPending || createKeyStore({ dataDir: config.data, folder: 'ambivo-pending', purpose: 'ambivo-pending' }));
  const stateObjects = objects || keys?.store || createLocalObjects(config.data);
  const listeners = new Map();    // id -> Set(res)
  const busy = new Set();
  // Messages sent while the assistant works: id -> [text]. Sent together when the run ends. In memory only.
  const queued = new Map();
  const QUEUE_MAX = 5;
  const previewOk = new Map();    // id -> time the preview last answered
  const PREVIEW_FRESH_MS = 15000;

  function emit(id, event) {
    if (!projects[id]) return;
    // In a phased project each event belongs to the phase active when it happened, so the page can group them.
    const phase = projects[id].phases?.active;
    if (phase && event.phase === undefined) event = { ...event, phase };
    store.append(id, { ts: Date.now(), ...event });
    for (const res of listeners.get(id) ?? []) res.write(`data: ${JSON.stringify(event)}\n\n`);
  }

  /** Save a record change. Failures are logged; the page keeps working from memory. */
  function update(id, fn) {
    return store.update(id, fn).catch((err) => log(`project ${id}: saving: ${err.message}`));
  }

  /** The record (or phase entry) that holds a conversation's session, thread and token count. */
  /** The message for the assistant: the partner's text, or for a port whose phase 0 has not run yet, phase 0 of the port with it. */
  function portPrompt(rec, text) {
    if (!rec?.port || rec.port.started || rec.phases?.active !== PHASE0.id) return text;
    return portPhase0Prompt({ text, framework: rec.port.framework, briefs: rec.brief ?? [], codex: isCodex(rec) });
  }

  function convOf(rec, phaseId, side = null) {
    if (!rec) return null;
    // A side conversation (the user guide) keeps its own session and cost, apart from the phases.
    if (side) return (rec[side] ||= {});
    return phaseId ? findPhase(rec.phases, phaseId) : rec;
  }

  /** A text file in the project's container, or null when it is not there. */
  async function readText(id, path) {
    const b = await driver.readFile(id, path).catch(() => null);
    return b ? b.toString('utf8') : null;
  }

  /**
   * Keep the object count on the project record fresh, for its card in the list. Reads the one small file
   * in the container; the caller runs it only when the container is already up (after a turn, or a data
   * model read), never starting a stopped project just for this. Never throws.
   */
  async function refreshObjectsSummary(id) {
    try {
      const summary = objectsSummaryFromText(await readText(id, OBJECTS_FILE));
      await update(id, (p) => { if (summary) p.objectsSummary = summary; else delete p.objectsSummary; });
    }
    catch (err) { log(`project ${id}: objects summary: ${err.message}`); }
  }

  /** Is this phase finished, as far as files show? { done, error } */
  async function phaseDone(id, phaseId) {
    if (phaseId === PHASE0.id) {
      const text = await readText(id, PHASES_FILE);
      if (text === null) return { done: false, error: null };
      let parsed;
      try { parsed = parsePhases(text); } catch (err) { if (err instanceof PhasesError) return { done: false, error: err.message }; throw err; }
      for (const f of PHASE_DOCS) {
        if ((await readText(id, `/work/app/${f}`)) === null) return { done: false, error: null, parsed };
      }
      return { done: true, error: null, parsed };
    }
    const note = await readText(id, handoffFile(phaseId));
    return { done: !!note?.trim() };
  }

  /**
   * After a message: read docs/PHASES.md and the phase's handoff note, and save what changed.
   * A project not built in phases becomes one when its first conversation wrote a valid docs/PHASES.md
   * (the assistant judged the app large): that conversation becomes phase 0.
   */
  // The end-user guide, written by the assistant with the ambivo-user-guide skill.
  const GUIDE_DIR = '/work/app/docs/user-guide';
  const GUIDE_PROMPT = 'Write the user guide for this app with the ambivo-user-guide skill from the ambivo-devkit plugin. ' +
    'Replace docs/user-guide/ if it is there. Follow the writing rules in the skill for every sentence.';
  const GUIDE_PROMPT_CODEX = 'Write the user guide for this app as the section "The user guide" in /work/app/AGENTS.md says. ' +
    'Replace docs/user-guide/ if it is there. Follow its writing rules for every sentence.';

  // Screenshots the assistant takes of a phase's screens (plugin scripts/ambivo-screenshot.mjs --phase <id>).
  const shotsDir = (phaseId) => `/work/app/.ambivo/screens/${phaseId}`;
  const SHOT_NAME = /^[a-z0-9][a-z0-9._-]{0,80}\.png$/i;
  async function listShots(id, phaseId) {
    if (!PHASE_ID.test(phaseId)) return [];
    const out = await driver.sh(id, `ls -1 '${shotsDir(phaseId)}' 2>/dev/null || true`).then((o) => o.stdout, () => '');
    return String(out).split('\n').map((x) => x.trim()).filter((x) => SHOT_NAME.test(x)).sort().slice(0, 200);
  }

  /** The plan in an imported zip, with the phases built before the import marked approved. */
  async function adoptImportedPlan(id, names) {
    const text = await readText(id, PHASES_FILE);
    if (text === null) return;
    let parsed;
    try { parsed = parsePhases(text); } catch (err) { if (!(err instanceof PhasesError)) throw err; return syncPhases(id, null); }
    const note = (pid) => names.has(`app/docs/phases/${pid}.md`);
    const state = importedPhases(parsed, note);
    await update(id, (rec) => { if (!rec.phases) { rec.phases = state; rec.phasesError = null; } });
    const done = state.list.filter((p) => p.status === 'approved').length;
    log(`project ${id}: imported plan, ${done} of ${state.list.length} phases already built`);
    emit(id, { kind: 'phases', phase: null });
  }

  async function syncPhases(id, phaseId) {
    const p = projects[id];
    if (!p) return;
    if (!p.phases) {
      const text = await readText(id, PHASES_FILE);
      if (text === null) return;
      let parsed;
      try { parsed = parsePhases(text); } catch (err) { if (!(err instanceof PhasesError)) throw err; return; }
      await update(id, (rec) => { if (!rec.phases) { rec.phases = mergePhases(newPhases('waiting', rec), parsed); rec.phasesError = null; } });
      emit(id, { kind: 'phases', phase: PHASE0.id });
      return;
    }
    const text = await readText(id, PHASES_FILE);
    let parsed = null, error = null;
    if (text !== null) {
      try { parsed = parsePhases(text); } catch (err) { if (!(err instanceof PhasesError)) throw err; error = err.message; }
    }
    const done = phaseId ? await phaseDone(id, phaseId) : { done: false };
    const shots = phaseId ? (await listShots(id, phaseId)).length : 0;
    await update(id, (rec) => {
      if (!rec.phases) return;
      if (parsed) mergePhases(rec.phases, parsed);
      rec.phasesError = error;
      const ph = phaseId && findPhase(rec.phases, phaseId);
      if (ph) ph.shots = shots;
      if (ph && ph.status === 'working' && done.done) ph.status = 'waiting';
    });
    emit(id, { kind: 'phases' });
  }

  /**
   * Before anything runs in a project's container: on a server that has never had the project (or
   * lost its volume), bring back its files and Claude session from storage first.
   */
  // ---- idle containers ----------------------------------------------------------------------------
  // A project's container runs the assistant and its preview. Left running, every project ever
  // opened holds memory. One idle past config.idleMinutes is saved and stopped; prepare() starts it
  // again on the next message, preview, share, push or download.
  const lastActive = new Map(); // id -> ms
  const touch = (id) => lastActive.set(id, Date.now());

  async function stopIdle(now = Date.now()) {
    const limit = (config.idleMinutes || 0) * 60_000;
    if (!limit || !driver.isRunning || !driver.stop) return [];
    const stopped = [];
    for (const id of Object.keys(projects)) {
      if (busy.has(id)) { touch(id); continue; }
      // First sight after a restart: start the clock instead of stopping at once.
      if (!lastActive.has(id)) { touch(id); continue; }
      if (now - lastActive.get(id) < limit) continue;
      if (!(await driver.isRunning(id))) continue;
      try {
        if (files) await files.save(id);
        await driver.stop(id);
        previewOk?.delete?.(id);
        stopped.push(id);
        log(`project ${id}: idle ${Math.round((now - lastActive.get(id)) / 60_000)} min, files saved, container stopped`);
      } catch (err) {
        log(`project ${id}: could not stop the idle container: ${err.message}`);
      }
    }
    return stopped;
  }

  // One at a time for a project: a phase's Preview and its assistant both start the container.
  const preparing = new Map();
  function prepare(id) {
    if (!preparing.has(id)) preparing.set(id, prepareNow(id).finally(() => preparing.delete(id)));
    return preparing.get(id);
  }

  async function prepareNow(id) {
    if (files) {
      const r = await files.restore(id);
      if (r === 'restored') emit(id, { kind: 'status', text: 'Your saved files are back.' });
    }
    touch(id);
    return driver.ensureRunning(id, config.image);
  }

  // ---- who is asking ------------------------------------------------------------------------
  const publicOrigin = serverMode ? new URL(config.publicUrl).origin : null;
  const cookieBase = { secure: !!config.secureCookies };
  const accessToken = serverMode ? null : (config.accessToken || loadAccessToken(config.data));
  // __Host-: the browser takes it only from this exact host, over HTTPS, with no Domain. Partner code on
  // p-<id> and s-<id> can set cookies for the parent domain, and a planted ds_session ran the victim's
  // requests as the planter. Plain http (tests on a laptop) cannot use the prefix.
  const SESSION = cookieBase.secure ? '__Host-ds_session' : 'ds_session';
  const OAUTH_COOKIE = hostName('ds_oauth', cookieBase.secure);

  // Sessions ended with Sign out: sid -> when the cookie would end by itself anyway.
  const SIGNED_OUT_KEY = 'sessions/signed-out.json';
  const signedOut = new Map();
  let signedOutRead = null;
  const readSignedOut = () => (signedOutRead ||= (async () => {
    const o = serverMode ? await stateObjects.get(SIGNED_OUT_KEY) : null;
    if (o) for (const [sid, until] of Object.entries(JSON.parse(o.body.toString('utf8')))) if (until > Date.now()) signedOut.set(sid, until);
  })().catch((err) => { signedOutRead = null; log(`signed-out sessions: ${err.message}`); }));
  async function signOut(sid) {
    await readSignedOut();
    for (const [k, until] of signedOut) if (until <= Date.now()) signedOut.delete(k);
    signedOut.set(sid, Date.now() + config.sessionMaxDays * 86400 * 1000);
    await oneByOne(SIGNED_OUT_KEY, () => stateObjects.put(SIGNED_OUT_KEY, JSON.stringify(Object.fromEntries(signedOut)), { contentType: 'application/json' }))
      .catch((err) => log(`signed-out sessions: ${err.message}`));
  }

  function currentUser(req) {
    if (!serverMode) return LOCAL_USER;
    const s = verify(parseCookies(req.headers.cookie)[SESSION], config.sessionSecret, { scope: 'app' });
    return s && !signedOut.has(s.sid) ? { id: String(s.uid), login: s.login, sid: s.sid, exp: s.exp, iat: s.iat, signed: s } : null;
  }

  /**
   * A session in use stays signed in: past half its life, a request renews both cookies for another
   * sessionHours, up to sessionMaxDays after the GitHub sign-in. After that, signing in again is needed.
   */
  function renewSession(res, user) {
    if (!serverMode || !user?.exp || !user.signed) return;
    const ttl = config.sessionHours * 3600 * 1000, now = Date.now();
    if (user.exp - now > ttl / 2) return;
    const iat = user.iat ?? user.exp - ttl;
    const cap = iat + config.sessionMaxDays * 86400 * 1000;
    const exp = Math.min(now + ttl, cap);
    if (exp <= user.exp) return;
    const app = sign({ ...user.signed, exp, iat }, config.sessionSecret);
    const { uid, login, via, gid, gname } = user.signed;
    const prev = sign({ uid, login, via, gid, gname, exp, iat, scope: 'preview' }, config.sessionSecret);
    const age = Math.floor((exp - now) / 1000);
    res.setHeader('Set-Cookie', [
      cookie(SESSION, app, { ...cookieBase, maxAge: age }),
      cookie('ds_preview', prev, { ...cookieBase, maxAge: age, domain: config.previewDomain }),
    ]);
  }

  /** Owner check. Laptop mode: projects made before ownership belong to the one local user. */
  function owns(user, p) {
    if (!user || !p) return false;
    if (!p.owner) return !serverMode;
    return String(p.owner.id) === String(user.id);
  }
  const ownerId = (p) => (p.owner ? String(p.owner.id) : LOCAL_USER.id);
  // Each project has one assistant: Claude Code (the default, and every project made before Codex) or Codex.
  const isCodex = (p) => p?.assistant === 'codex';
  const keyStoreFor = (p) => (isCodex(p) ? openai : keys);
  const keyed = async (p) => (await keyStoreFor(p).has(ownerId(p))) || (!isCodex(p) && ownLogin());
  const KEY_NAME = { claude: 'Claude key', openai: 'OpenAI key' };
  const providerOf = (p) => (isCodex(p) ? 'openai' : 'claude');
  const keyName = (p) => KEY_NAME[providerOf(p)];

  /** Check a key with its provider, then save it encrypted. Returns the problem to show, or null. */
  async function saveKey(user, provider, key) {
    const problem = provider === 'openai' ? await openaiKeyProblem(key, fetchImpl, log) : await keyProblem(key, fetchImpl, log);
    if (problem) return problem;
    // A run already going keeps no stale key: its token ends, and the next message gets the new key.
    relay.revokeUser(user.id, provider === 'openai' ? 'openai' : 'anthropic');
    await (provider === 'openai' ? openai : keys).save(user.id, String(key).trim());
    return null;
  }
  const keyFrom = (provider, body) => (provider === 'openai' ? body.openaiKey : body.anthropicKey);

  // ---- one turn: the partner's message to the assistant in the project's container -------------
  /** The partner's sandbox session for a run in this project's container: env vars, 'ended', or null. */
  async function ambivoEnv(id, p) {
    const token = ambivoTokens.get(id) || (!serverMode ? localAmbivoSession()?.token : undefined);
    if (token) return { AMBIVO_TOKEN: token };
    if (!serverMode || !ambivoSessions) return null;
    // Decrypted here only, for this one exec.
    const s = await ambivoSession(ownerId(p));
    if (s === 'ended') return 'ended';
    if (!s) return null;
    return { AMBIVO_TOKEN: s.token, ...(s.apiUrl && s.apiUrl !== AMBIVO_DEFAULT_API ? { AMBIVO_API_URL: s.apiUrl } : {}) };
  }

  /** The builder's Ambivo sandbox session for a call to Core (coreCall), or null. */
  async function coreSession(id, p) {
    const amb = await ambivoEnv(id, p);
    if (!amb || amb === 'ended') return null;
    const apiUrl = amb.AMBIVO_API_URL || (!serverMode ? localAmbivoSession()?.apiUrl : null) || config.ambivoApi;
    return { fetchImpl, apiUrl, token: amb.AMBIVO_TOKEN };
  }

  // ---- the app's end date (expiry.mjs) ------------------------------------------------------
  const freshProject = (pid) => store.get(pid, { refresh: !busy.has(pid) });
  const expiry = createExpiry({
    getProject: freshProject, update, session: coreSession, fetchImpl, log,
    note: (pid, text) => emit(pid, { kind: 'note', text }),
    changed: (pid) => endShare(projects[pid]), timeoutMs: coreTimeoutMs,
    readAppIds: async (pid, start) => {
      if (start) await prepare(pid);
      try {
        const o = JSON.parse(await readText(pid, OBJECTS_FILE));
        return { appId: String(o?.app_id || ''), appKey: String(o?.app_key || '') };
      } catch { return {}; }
    },
  });
  /** A project record as the page gets it: its end date and what Ambivo knows of it. */
  const withExpiry = (p) => ({ ...p, expiresOn: p.expiresOn ?? null, expiry: expiryView(p) });

  /** Run a command in the project's container and collect what it prints. */
  /** Runs a command in the project's container. Always settles: on exit, on a spawn error, or at the time limit. */
  function runIn(id, argv, env = {}, { timeoutMs = runInTimeoutMs } = {}) {
    return new Promise((resolveRun) => {
      const child = driver.exec(id, argv, { env, workdir: '/work', interactive: false });
      let out = '', err = '', done = false;
      const finish = (code) => { if (done) return; done = true; clearTimeout(timer); resolveRun({ code, out, err }); };
      const timer = setTimeout(() => { err += `\nError: no answer within ${Math.round(timeoutMs / 60000)} minutes.`; try { child.kill?.(); } catch { /* gone */ } finish(124); }, timeoutMs);
      timer.unref?.();
      child.stdout.on('data', (c) => { out += c; });
      child.stderr?.on('data', (c) => { err += c; });
      child.on('error', (e) => { err += `\nError: ${e.message}`; finish(1); });
      child.on('close', (code) => finish(code));
      child.stdin?.end?.();
    });
  }

  async function turn(id, prompt, { side = null } = {}) {
    // Busy before the first await: a removal or another run checking busy in between must see it.
    busy.add(id);
    const p = projects[id];
    const codex = isCodex(p);
    // The conversation this message belongs to: the active phase's, or the project's own (not phased),
    // or a side conversation such as the user guide.
    const phaseId = side ? null : p.phases?.active || null;
    let apiKey;
    try { apiKey = await keyStoreFor(p).get(ownerId(p)); }
    catch (err) { log(`key store: ${err.message}`); }
    if (!apiKey && !(!codex && ownLogin())) {
      busy.delete(id);
      emit(id, { kind: 'error', text: `Enter your ${keyName(p)} to continue.` });
      emit(id, { kind: 'idle' });
      return;
    }
    try {
      const r = await prepare(id);
      if (r.state !== 'running') relayReached.delete(id);
      if (r.state === 'started') emit(id, { kind: 'status', text: 'The project had stopped. Started it again.' });
      // After a Dev Studio release the assistant gets the new skills. Only here, at the start of a message:
      // nothing runs in the container yet, and busy keeps everything else from starting.
      if (r.state !== 'recreated' && driver.isCurrent && !(await driver.isCurrent(id, config.image))) {
        await driver.recreate(id, config.image);
        previewOk.delete(id);
        relayReached.delete(id);
        log(`project ${id}: moved to the current runner image`);
        emit(id, { kind: 'status', text: 'Dev Studio was updated. The assistant now has the latest guidance. Your files and conversation are kept.' });
      }
      if (r.state === 'recreated') {
        emit(id, { kind: 'status', text: r.sessionKept ? 'The project was set up again. Your files and conversation are kept.'
          : 'The project was set up again. Your files are kept, but the assistant starts a new conversation.' });
        if (!r.sessionKept) {
          await update(id, (rec) => {
            for (const c of [rec, ...(rec.phases?.list ?? [])]) { delete c.session; delete c.codexThread; delete c.codexUsage; }
          });
        }
      }
    } catch (err) {
      busy.delete(id);
      emit(id, { kind: 'error', text: `Could not start the project: ${err.message}` });
      emit(id, { kind: 'idle' });
      return;
    }
    // The container never gets the saved key: a token for this one run, which Dev Studio's key relay swaps
    // for the key on the way to the model API (keyrelay.mjs). It travels in the docker CLI's environment
    // for this one exec, never in argv. No saved key (local driver): Claude Code uses the maker's own
    // sign-in in the container, as before, and no relay is involved.
    let relayed = null, relayCap;
    const env = {};
    if (apiKey) {
      // Docker: check once per container start that the container reaches the relay. On a server that
      // is the egress proxy allowing this install's own host (an older proxy without it, or a host on a
      // private address, fails here); on a laptop, Docker reaching the host.
      if ((serverMode || driver.kind === 'docker') && !relayReached.has(id)) {
        if (!(await relayReachable(id))) {
          busy.delete(id);
          log(`project ${id}: the container cannot reach the key relay at ${relayOrigin()}. On a server, allow that host in the egress proxy (DEVSTUDIO_PROXY_EXTRA_HOSTS); on a Linux laptop, see the README.`);
          emit(id, { kind: 'error', text: serverMode
            ? `The project cannot reach Dev Studio, so the assistant cannot use your key. ${askContact}`
            : 'The project cannot reach Dev Studio, so the assistant cannot use your key. '
              + 'On Linux, start Dev Studio with DEVSTUDIO_HOST=0.0.0.0. The Dev Studio README has the steps.' });
          emit(id, { kind: 'idle' });
          return;
        }
        relayReached.add(id);
      }
    }
    const amb = await ambivoEnv(id, p);
    if (amb === 'ended') emit(id, { kind: 'status', text: AMBIVO_ENDED });
    else if (amb) Object.assign(env, amb);
    const conv = convOf(projects[id], phaseId, side) || {};
    let session = conv.session, thread = conv.codexThread, usage = conv.codexUsage;
    let argv, workdir = '/work';
    if (codex) {
      // Codex reads AGENTS.md from its working folder: the app's, once the app exists.
      if (await driver.sh(id, 'test -f /work/app/AGENTS.md').then(() => true, () => false)) workdir = '/work/app';
      env.CLAUDE_PLUGIN_ROOT = PLUGIN;   // AGENTS.md and the skills write script paths with it
      argv = codexArgv({ thread, instructions: codexContext(devStudioContext(serverMode, config)), relayUrl: apiKey ? `${relayBase(id)}/v1` : '' });
    } else {
      argv = ['claude', '-p', '--output-format', 'stream-json', '--verbose',
        '--plugin-dir', PLUGIN, '--dangerously-skip-permissions', '--append-system-prompt', devStudioContext(serverMode, config)];
      // On a server the container cannot reach api.anthropic.com (only the relay), so WebFetch skips its
      // domain lookup there; the egress proxy's allow-list is the check that counts.
      if (serverMode) argv.push('--settings', JSON.stringify({ skipWebFetchPreflight: true }));
      // In a container, no settings file is read: the project's .claude/settings.json and the session
      // volume's ~/.claude/settings.json are both writable from inside, and their hooks run before the
      // first model call and their env can point Claude Code elsewhere. The plugin's own hooks still run.
      if (driver.kind !== 'local') argv.push('--setting-sources', '');
      if (session) argv.push('--resume', session);
      const lim = projects[id]?.limits || {};
      if (lim.model) argv.push('--model', lim.model);
      if (lim.phaseBudget > 0) {
        // The limit covers a phase (or, in an app without phases, each message). Claude Code stops itself there.
        // What the relay measured counts too: a run whose own count was cut short still spent it.
        const ph = phaseId ? findPhase(projects[id].phases, phaseId) : null;
        const spent = ph ? Math.max(ph.cost ?? 0, ph.relayCost ?? 0) : 0;
        const left = lim.phaseBudget - spent;
        if (left < 0.05) {
          busy.delete(id);
          emit(id, { kind: 'error', text: `This phase has used $${spent.toFixed(2)} of its $${lim.phaseBudget.toFixed(2)} limit. Raise the limit to carry on.`, limit: true });
          emit(id, { kind: 'idle' });
          return;
        }
        argv.push('--max-budget-usd', left.toFixed(2));
        // The relay stops the run a little past it, whatever runs in the container (its price is an estimate).
        relayCap = left * 1.1 + 0.05;
      }
    }
    // The token is made last, right before the run starts, so no early return above can leave one behind.
    if (apiKey) {
      // What the relay measures goes into the record as relayCost, beside the cost the assistant reports.
      const onSpend = (usd) => update(id, (rec) => {
        rec.relayCost = (rec.relayCost ?? 0) + usd;
        const ph = phaseId && findPhase(rec.phases, phaseId);
        if (ph) ph.relayCost = (ph.relayCost ?? 0) + usd;
        if (side) { const c = convOf(rec, null, side); c.relayCost = (c.relayCost ?? 0) + usd; }
      });
      relayed = relay.issue({ projectId: id, userId: ownerId(p), provider: codex ? 'openai' : 'anthropic', key: apiKey, capUsd: relayCap, onSpend });
      if (codex) env.OPENAI_API_KEY = relayed.token;
      else {
        // Only one Claude credential is set; the others are empty, so nothing else in the environment
        // (the local driver passes on its own) is used instead.
        const sub = keyKind(apiKey) === 'subscription';
        Object.assign(env, { ANTHROPIC_API_KEY: sub ? '' : relayed.token, CLAUDE_CODE_OAUTH_TOKEN: sub ? relayed.token : '',
          ANTHROPIC_AUTH_TOKEN: '', ANTHROPIC_BASE_URL: relayBase(id) });
      }
    }
    // What the run prints goes to the page and the project's history: never the token or the key.
    const secrets = relayed ? [relayed.token, String(apiKey).trim()] : [];
    const clean = (ev) => {
      if (!secrets.length) return ev;
      const text = JSON.stringify(ev);
      return secrets.some((x) => text.includes(x)) ? JSON.parse(scrub(text, secrets)) : ev;
    };
    let child;
    try { child = driver.exec(id, argv, { env, workdir }); }
    catch (err) { relayed?.revoke(); throw err; }
    // The token lives only while this run does: revoked when it ends, or when it could not start.
    child.on('error', () => relayed?.revoke());
    child.stdin.end(prompt);
    let buf = '';
    let sawError = false;   // the run reported an error (a result with is_error, or an error event)
    child.stdout.on('data', (chunk) => {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        const ev = codex ? codexEvent(msg) : toEvent(msg);
        if (!ev) continue;
        if (ev.kind === 'error' || (ev.kind === 'done' && ev.error)) sawError = true;
        // Sessions, threads and cost go to the conversation (phase) this message runs in; cost and tokens
        // also add to the project's total.
        if (ev.session && ev.session !== session) {
          const s = session = ev.session;
          update(id, (rec) => { const c = convOf(rec, phaseId, side); if (c) c.session = s; });
        }
        if (typeof ev.cost === 'number') {
          const cost = ev.cost;
          update(id, (rec) => {
            rec.cost = (rec.cost ?? 0) + cost;
            const ph = phaseId && findPhase(rec.phases, phaseId);
            if (ph) ph.cost = (ph.cost ?? 0) + cost;
            if (side) { const c = convOf(rec, null, side); c.cost = (c.cost ?? 0) + cost; }
          });
        }
        if (ev.thread) {
          const t = ev.thread;
          delete ev.thread;
          if (t !== thread) { thread = t; update(id, (rec) => { const c = convOf(rec, phaseId, side); if (c) c.codexThread = t; }); }
        }
        if (ev.usage) {
          // Codex reports tokens, not dollars. The usage is the thread's total so far; the step is the difference.
          const { step, saved } = stepTokens(usage, thread, ev.usage);
          usage = saved;
          update(id, (rec) => {
            const c = convOf(rec, phaseId, side);
            if (c) c.codexUsage = saved;
            rec.tokens = (rec.tokens ?? 0) + step;
            const ph = phaseId && findPhase(rec.phases, phaseId);
            if (ph) ph.tokens = (ph.tokens ?? 0) + step;
          });
          ev.tokens = step;
          delete ev.usage;
        }
        emit(id, clean(ev));
      }
    });
    let errText = '';
    child.stderr.on('data', (c) => { errText += c; });
    child.on('close', async (code) => {
      // A port's phase 0 has started once a run of it ends without an error. Until then, the next message
      // goes with the port prompt again (a first run can fail on a bad key, after the session began).
      if (code === 0 && !sawError && phaseId === PHASE0.id && projects[id]?.port && !projects[id].port.started) {
        await update(id, (rec) => { if (rec.port) rec.port.started = true; });
      }
      relayed?.revoke();
      if (secrets.length) errText = scrub(errText, secrets);
      if (code !== 0) {
        const who = codex ? 'Codex' : 'Claude Code';
        // 134: Claude Code (Bun) aborts when it cannot get memory; 137: the kernel's OOM killer. Dev Studio
        // never kills a run itself, so both mean the project hit its container's memory cap.
        emit(id, OUT_OF_MEMORY_CODES.has(code)
          ? { kind: 'error', text: `${who} stopped because this app ran out of memory on Dev Studio's shared server. Send your message again to try once more.`, help: BUILD_LOCALLY_HELP }
          : { kind: 'error', text: `${who} stopped (exit ${code}). ${errText.slice(-400)}` });
      }
      // Read the phase plan and this phase's handoff note before the page is told the message ended.
      try { await syncPhases(id, phaseId); } catch (err) { log(`project ${id}: phases: ${err.message}`); }
      // The turn may have changed the app's objects; refresh the count the card shows (container still up).
      await refreshObjectsSummary(id);
      busy.delete(id);
      touch(id);
      const waiting = queued.get(id);
      queued.delete(id);
      if (waiting?.length && projects[id] && !(projects[id].phases && !projects[id].phases.active)) {
        // Messages sent while it worked: one more run with all of them, in the order they came.
        emit(id, { kind: 'status', text: waiting.length === 1 ? 'Sending your waiting message.' : `Sending your ${waiting.length} waiting messages.` });
        store.flush(id).catch((err) => log(`project ${id}: saving history: ${err.message}`));
        turn(id, portPrompt(projects[id], waiting.join('\n\n')));
        return;
      }
      emit(id, { kind: 'idle' });
      // End of a message: save the history now, and the files, so another server could take over.
      store.flush(id).catch((err) => log(`project ${id}: saving history: ${err.message}`));
      if (files && projects[id]) files.save(id).catch((err) => log(`project ${id}: saving files: ${err.message}`));
    });
  }

  // ---- Ambivo sandbox sign-in (server mode) ----------------------------------------------------
  // The partner signs in with their SANDBOX account's email and password. The password goes to Ambivo
  // in one request and is never kept or logged. Only a session for a partner sandbox tenant is kept:
  // the login response carries the tenant (user.tenant_dict), and a sandbox has meta.partner_sandbox.

  /** The partner's Ambivo session, decrypted: { token, apiUrl, expiresAt }, 'ended', or null. */
  async function ambivoSession(uid) {
    const info = await ambivoSessions.info(uid);
    if (!info) return null;
    if (!(info.until > Date.now())) return 'ended';
    let rec;
    try { rec = JSON.parse(await ambivoSessions.get(uid)); }
    catch (err) { log(`ambivo session store: ${err.message}`); return null; }
    if (!rec?.token || !(rec.expiresAt * 1000 > Date.now())) return 'ended';
    return rec;
  }

  /** What the page shows. Decrypts nothing. */
  async function ambivoStatus(uid) {
    const info = await ambivoSessions?.info(uid);
    if (!info) return { signedIn: false };
    if (!(info.until > Date.now())) return { signedIn: false, ended: true, email: info.email, message: AMBIVO_ENDED };
    return { signedIn: true, email: info.email, tenantName: info.tenantName, until: info.until };
  }

  /**
   * 0 when this user may try again now (the try is recorded), else the minutes to wait.
   * The tries are one object per user. Read, change, write, with no condition: two tries at the same
   * moment on two servers can count as one. That is fine for a limit of a few tries in ten minutes.
   */
  const ambivoTry = (uid, key = ambivoTriesKey(uid)) => oneByOne(key, () => countTry(key));
  async function countTry(key) {
    const now = Date.now();
    const o = await stateObjects.get(key);
    let saved = [];
    try { saved = o ? JSON.parse(o.body.toString('utf8')).tries ?? [] : []; } catch { saved = []; }
    const recent = (Array.isArray(saved) ? saved : []).filter((t) => typeof t === 'number' && now - t < AMBIVO_SIGN_IN_WINDOW_MS);
    if (recent.length >= AMBIVO_SIGN_IN_LIMIT) return Math.ceil((recent[0] + AMBIVO_SIGN_IN_WINDOW_MS - now) / 60000);
    recent.push(now);
    await stateObjects.put(key, JSON.stringify({ tries: recent }), { contentType: 'application/json' });
    return 0;
  }

  /** The emailed-code step waiting for this user, or null. An expired one is deleted. */
  async function pendingGet(uid) {
    const meta = await pendingStore.info(uid);
    if (!meta) return null;
    if (!(meta.exp > Date.now())) { await pendingStore.remove(uid); return null; }
    try { return { ...JSON.parse(await pendingStore.get(uid)), exp: meta.exp }; }
    catch (err) { log(`ambivo pending store: ${err.message}`); return null; }
  }

  /**
   * Keep a finished sign-in, or refuse it when the account is outside a partner sandbox.
   * A private install keeps any company's session: its people work in their own company, on their own cluster.
   */
  async function ambivoKeep(user, session) {
    if (!session.sandbox && !config.private) {
      // A real company's session is ended at Ambivo straight away and never stored.
      await ambivoSignOut({ apiUrl: session.apiUrl, token: session.token, connectionId: session.connectionId, fetchImpl });
      log(`ambivo sign-in refused (not a partner sandbox): ${user.login}`);
      return [403, { error: 'Dev Studio works with sandbox accounts only. Sign in with your sandbox email, like name+sandbox@yourcompany.com.', notSandbox: true }];
    }
    const until = session.expiresAt * 1000;
    await ambivoSessions.save(user.id,
      JSON.stringify({ token: session.token, apiUrl: session.apiUrl, expiresAt: session.expiresAt, connectionId: session.connectionId, tenantId: session.tenantId }),
      { email: session.email, tenantName: session.tenantName, until });
    log(session.sandbox ? `ambivo sign-in: ${user.login} to sandbox ${session.sandbox.partnerKey}` : `ambivo sign-in: ${user.login} to company ${session.tenantId}`);
    return [200, { signedIn: true, email: session.email, tenantName: session.tenantName, until }];
  }

  function ambivoFailure(user, err) {
    log(`ambivo sign-in failed: ${user.login} ${err.code || err.message}`);
    if (err.code === 'UNREACHABLE') return [502, { error: err.message }];
    if (err.status === 429 || err.code === 'RATE_LIMIT_EXCEEDED') return [429, { error: err.message }];
    return [400, { error: err.message || 'Sign-in did not finish. Try again.' }];
  }

  async function ambivoSignIn(user, body) {
    const email = String(body.email ?? '').trim();
    const password = typeof body.password === 'string' ? body.password : '';
    if (!email || !password) return [400, { error: 'Enter your sandbox email and password.' }];
    if (email.length > 100 || password.length > 128 || !/^[^@\s]+@[^@\s]+$/.test(email)) return [400, { error: 'Check the email and password.' }];
    const wait = await ambivoTry(user.id);
    if (wait) return [429, { error: `Too many sign-in tries. Wait ${wait} minutes, then try again.` }];
    await pendingStore.remove(user.id);
    let step;
    try {
      const tenantId = /^[A-Za-z0-9_-]{1,64}$/.test(String(body.tenantId ?? '')) ? String(body.tenantId) : undefined;
      step = await startSignIn({ apiUrl: config.ambivoApi, email, password, tenantId, pickCompany: true, deviceId: `devstudio-${user.id}`, os: 'web', fetchImpl });
    } catch (err) { return ambivoFailure(user, err); }
    // The email has an account in more than one company: the dialog lists them and signs in again with one.
    if (step.pickCompany) return [200, { pickCompany: true, companies: step.pickCompany.companies }];
    if (step.challenge) {
      const exp = Date.now() + AMBIVO_CODE_MS;
      await pendingStore.save(user.id, JSON.stringify({ challenge: step.challenge, email }), { exp });
      return [200, { needCode: true, destination: step.challenge.destination }];
    }
    return ambivoKeep(user, step.session);
  }

  async function ambivoVerify(user, body) {
    const pending = await pendingGet(user.id);
    if (!pending || pending.exp <= Date.now()) {
      await pendingStore.remove(user.id);
      return [400, { error: 'Sign in again to get a new code.', restart: true }];
    }
    const code = String(body.code ?? '').replace(/\s+/g, '');
    if (!/^\d{4,8}$/.test(code)) return [400, { error: 'Enter the code from the email. It has 6 digits.' }];
    let step;
    try {
      step = await finishSignIn({ apiUrl: config.ambivoApi, challenge: pending.challenge, code, email: pending.email, fetchImpl });
    } catch (err) {
      // A wrong code can be typed again (Ambivo counts the tries). Anything else needs a new sign-in.
      if (err.code !== 'INVALID_MFA_CODE') await pendingStore.remove(user.id);
      const [status, out] = ambivoFailure(user, err);
      return [status, err.code === 'INVALID_MFA_CODE' ? out : { ...out, restart: true }];
    }
    await pendingStore.remove(user.id);
    return ambivoKeep(user, step.session);
  }

  async function ambivoForget(user) {
    await pendingStore.remove(user.id);
    if (!(await ambivoSessions.info(user.id))) return false;
    // End it at Ambivo too, so the token stops working everywhere. Best effort.
    try {
      const rec = JSON.parse(await ambivoSessions.get(user.id));
      if (rec?.token) await ambivoSignOut({ apiUrl: rec.apiUrl, token: rec.token, connectionId: rec.connectionId, fetchImpl });
    } catch (err) { log(`ambivo sign-out: ${err.message}`); }
    await ambivoSessions.remove(user.id);
    log(`ambivo signed out: ${user.login}`);
    return true;
  }

  // ---- signing in to Dev Studio with an Ambivo account (server mode) ----------------------------
  // Email and password, then the emailed code when Ambivo asks for one (ambivo-signin.mjs). The password
  // goes to Ambivo in one request and is never kept or logged. Who may come in: access.decideAmbivo.
  // The code step waits in pendingStore under "entry-<random id>"; the id rides in a signed cookie.
  const ENTRY_COOKIE = hostName('ds_ambivo_entry', cookieBase.secure);
  const entryCookie = (pid) => cookie(ENTRY_COOKIE, pid ? sign({ pid, exp: Date.now() + AMBIVO_CODE_MS, scope: 'ambivo-entry' }, config.sessionSecret) : '',
    { ...cookieBase, maxAge: pid ? AMBIVO_CODE_MS / 1000 : 0 });
  const entryKey = (pid) => `entry-${pid}`;
  const ENTRY_CODE_TRIES = 5;   // wrong codes allowed for one emailed code

  /** The two cookies a sign-in sets: the app session and the preview cookie. */
  function sessionCookies({ uid, login, via, gid, gname }, sid) {
    const ttl = config.sessionHours * 3600;
    const iat = Date.now(), exp = iat + ttl * 1000;
    const app = sign({ sid, uid, login, via, gid, gname, exp, iat, scope: 'app' }, config.sessionSecret);
    const prev = sign({ uid, login, via, gid, gname, exp, iat, scope: 'preview' }, config.sessionSecret);
    return [
      cookie(SESSION, app, { ...cookieBase, maxAge: ttl }),
      cookie('ds_preview', prev, { ...cookieBase, maxAge: ttl, domain: config.previewDomain }),
    ];
  }

  /** A finished Ambivo sign-in: let the person in, or refuse. Returns [status, body, cookies]. */
  async function entryFinish(session) {
    const end = () => ambivoSignOut({ apiUrl: session.apiUrl, token: session.token, connectionId: session.connectionId, fetchImpl });
    const decision = await access.decideAmbivo({ userid: session.userid, email: session.email }, ambivoRules);
    if (!decision.ok) {
      await end();
      log(`sign-in refused (ambivo): ${session.email}${decision.paused ? ' (paused)' : ''}`);
      const why = decision.paused ? 'Your access to Dev Studio is paused.'
        : config.private ? 'This account cannot use this Dev Studio. Ask the person who runs it to add your email.'
          : 'This account cannot use Dev Studio yet. Ask your Ambivo contact to add your email.';
      return [403, { error: why, ...(decision.paused ? { paused: true } : {}) }, [entryCookie(null)]];
    }
    const user = { id: decision.gid, login: session.email };
    // The same session also serves the assistant's Ambivo tools, so the person signs in once.
    // ambivoKeep decides: a private install keeps it. Ambivo's own install keeps it only for a partner
    // sandbox; any other company's account still comes in to Dev Studio, but its Ambivo token is ended
    // at Ambivo straight away and nothing is stored. It signs in to its sandbox later, as before.
    if (ambivoSessions) {
      try { await ambivoKeep(user, session); }
      catch (err) { log(`ambivo session store: ${err.message}`); await end(); }
    } else await end();
    const sid = randomBytes(16).toString('base64url');
    log(`signed in (ambivo): ${session.email}`);
    return [200, { ok: true }, [...sessionCookies({ uid: user.id, login: user.login, via: decision.via, gid: decision.gid, gname: decision.gname }, sid), entryCookie(null)]];
  }

  async function entryStart(body) {
    const email = String(body.email ?? '').trim();
    const password = typeof body.password === 'string' ? body.password : '';
    if (!email || !password) return [400, { error: 'Enter your email and password.' }];
    if (email.length > 100 || password.length > 128 || !/^[^@\s]+@[^@\s]+$/.test(email)) return [400, { error: 'Check the email and password.' }];
    const wait = await ambivoTry(null, ambivoEntryTriesKey(email));
    if (wait) return [429, { error: `Too many sign-in tries. Wait ${wait} minutes, then try again.` }];
    let step;
    try {
      step = await startSignIn({ apiUrl: config.ambivoApi, email, password, deviceId: 'devstudio-entry', os: 'web', fetchImpl });
    } catch (err) { return ambivoFailure({ login: email }, err); }
    if (step.challenge) {
      const pid = randomBytes(18).toString('base64url');
      await pendingStore.save(entryKey(pid), JSON.stringify({ challenge: step.challenge, email }), { exp: Date.now() + AMBIVO_CODE_MS });
      return [200, { needCode: true, destination: step.challenge.destination }, [entryCookie(pid)]];
    }
    return entryFinish(step.session);
  }

  async function entryCode(req, body) {
    const c = verify(parseCookies(req.headers.cookie)[ENTRY_COOKIE], config.sessionSecret, { scope: 'ambivo-entry' });
    const pid = typeof c?.pid === 'string' && /^[A-Za-z0-9_-]{24}$/.test(c.pid) ? c.pid : null;
    const pending = pid ? await pendingGet(entryKey(pid)) : null;
    if (!pending) return [400, { error: 'Sign in again to get a new code.', restart: true }, [entryCookie(null)]];
    const code = String(body.code ?? '').replace(/\s+/g, '');
    if (!/^\d{4,8}$/.test(code)) return [400, { error: 'Enter the code from the email. It has 6 digits.' }];
    let step;
    try {
      step = await finishSignIn({ apiUrl: config.ambivoApi, challenge: pending.challenge, code, email: pending.email, fetchImpl });
    } catch (err) {
      // A wrong code can be typed again, up to ENTRY_CODE_TRIES times here (Ambivo counts them too).
      // Anything else, or one wrong code too many, needs a new sign-in.
      const tries = (Number.isInteger(pending.tries) ? pending.tries : 0) + 1;
      const again = err.code === 'INVALID_MFA_CODE' && tries < ENTRY_CODE_TRIES;
      if (again) await pendingStore.save(entryKey(pid), JSON.stringify({ challenge: pending.challenge, email: pending.email, tries }), { exp: pending.exp });
      else await pendingStore.remove(entryKey(pid));
      const [status, out] = ambivoFailure({ login: pending.email }, err);
      if (again) return [status, out];
      if (err.code === 'INVALID_MFA_CODE') return [400, { error: 'That code was wrong too many times. Sign in again to get a new code.', restart: true }, [entryCookie(null)]];
      return [status, { ...out, restart: true }, [entryCookie(null)]];
    }
    await pendingStore.remove(entryKey(pid));
    return entryFinish(step.session);
  }

  // ---- signing in with a code sent to a work email (server mode, emailcode.mjs) ------------------
  const MAIL_COOKIE = hostName('ds_email_entry', cookieBase.secure);
  const mailCookie = (cid) => cookie(MAIL_COOKIE, cid ? sign({ cid, exp: Date.now() + EMAIL_CODE_MS, scope: 'email-entry' }, config.sessionSecret) : '',
    { ...cookieBase, maxAge: cid ? EMAIL_CODE_MS / 1000 : 0 });

  async function mailStart(req, body) {
    const r = await emailCode.start(body.email, callerOf(req));
    return r.cid ? [200, { needCode: true }, [mailCookie(r.cid)]] : [r.status, { error: r.error }];
  }

  async function mailCode(req, body) {
    const c = verify(parseCookies(req.headers.cookie)[MAIL_COOKIE], config.sessionSecret, { scope: 'email-entry' });
    const r = emailCode.check(c?.cid, body.code);
    if (!r.email) return [r.status, { error: r.error, ...(r.restart ? { restart: true } : {}) }, r.restart ? [mailCookie(null)] : []];
    // Checked again now: access can be paused while the code waits.
    const decision = await access.decideEmail(r.email, ambivoRules);
    if (!decision.ok) {
      log(`sign-in refused (email code): ${r.email}${decision.paused ? ' (paused)' : ''}`);
      return [403, { error: decision.paused ? 'Your access to Dev Studio is paused.' : 'This email cannot use Dev Studio. Ask your Ambivo contact to add it.', restart: true }, [mailCookie(null)]];
    }
    log(`signed in (email code): ${r.email}`);
    const sid = randomBytes(16).toString('base64url');
    return [200, { ok: true }, [...sessionCookies({ uid: decision.gid, login: r.email, via: decision.via, gid: decision.gid, gname: decision.gname }, sid), mailCookie(null)]];
  }

  // ---- password tries per caller address ---------------------------------------------------------
  // Server mode is reached only through Caddy: the last X-Forwarded-For entry is the address it saw.
  const callerOf = (req) => String(req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean).at(-1) || req.socket?.remoteAddress || '';
  const PASSWORD_TRIES_PER_ADDRESS = 30, PASSWORD_WINDOW_MS = 10 * 60 * 1000;
  const passwordTries = new Map();
  /** 0 when this address may send a password now (the try is counted), else the minutes to wait. */
  function addressWait(req) {
    const now = Date.now(), from = callerOf(req);
    const recent = (passwordTries.get(from) || []).filter((t) => now - t < PASSWORD_WINDOW_MS);
    if (recent.length >= PASSWORD_TRIES_PER_ADDRESS) return Math.ceil((recent[0] + PASSWORD_WINDOW_MS - now) / 60000);
    recent.push(now);
    passwordTries.set(from, recent);
    if (passwordTries.size > 10_000) passwordTries.delete(passwordTries.keys().next().value);
    return 0;
  }
  const PASSWORD_ROUTE = /^\/(?:auth\/ambivo\/start|market\/api\/sign-in|market\/[^/]+\/sign-in|deploy\/[^/]+\/sign-in)$/;

  // ---- preview ------------------------------------------------------------------------------
  function previewUrl(id, target) {
    if (!serverMode) return `http://localhost:${target.split(':').pop()}`;
    const u = new URL(config.publicUrl);
    return `${u.protocol}//p-${id}.${config.previewDomain}${u.port ? `:${u.port}` : ''}`;
  }

  const previewing = new Set();
  async function startPreview(id) {
    if (previewing.has(id)) return { error: 'The preview is still starting. Try again in a moment.' };
    previewing.add(id);
    try {
      await prepare(id);
      let target = await driver.previewTarget(id);
      if (!target) {
        // Made before previews: it needs the port, and that means a new container.
        if (busy.has(id)) return { error: 'The assistant is working. Try the preview again when it finishes.' };
        await driver.recreate(id, config.image);
        target = await driver.previewTarget(id);
      }
      if (!(await driver.previewReady(id))) {
        try { await driver.sh(id, 'test -f /work/app/package.json'); }
        catch { return { error: 'There is no app to preview yet.' }; }
        await driver.sh(id,
          `{ [ -d node_modules ] || npm install --no-audit --no-fund; } > /tmp/preview.log 2>&1 && ` +
          `exec npx ng serve --host 0.0.0.0 --port ${PREVIEW_PORT} >> /tmp/preview.log 2>&1`, { detach: true, workdir: '/work/app' });
        for (let i = 0; i < previewPoll.tries && !(await driver.previewReady(id)); i++) await new Promise((r) => setTimeout(r, previewPoll.ms));
        if (!(await driver.previewReady(id))) {
          const out = await driver.sh(id, 'tail -n 15 /tmp/preview.log').then((o) => o.stdout, () => '');
          return { error: 'The app did not start. Ask the assistant to fix it, and share this:', log: out };
        }
      }
      previewOk.set(id, Date.now());
      return { url: previewUrl(id, target) };
    } finally {
      previewing.delete(id);
    }
  }

  /** Caddy forward_auth: may this visitor see this preview host, and where is it? */
  async function previewCheck(req, res) {
    const fwd = String(req.headers['x-forwarded-host'] || '').toLowerCase().replace(/:\d+$/, '');
    const dom = config.previewDomain.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const m = fwd.match(new RegExp(`^p-(${ID})\\.${dom}$`));
    if (!m) return page(res, 404, 'Not found', '<h2>There is no preview here.</h2>');
    const cookies = parseCookies(req.headers.cookie);
    const s = verify(cookies.ds_preview, config.sessionSecret, { scope: 'preview' });
    if (!s) {
      return page(res, 401, 'Sign in', `<h2>Sign in to see this preview</h2><p><a href="${esc(config.publicUrl)}/">Sign in to Dev Studio</a>, then open the preview again from Dev Studio.</p>`);
    }
    if (!(await access.stillAllowed(s, config.allowed, ambivoRules))) {
      relay.revokeUser(String(s.uid));
      return page(res, 403, 'Paused', `<h2>Your access to Dev Studio is paused</h2><p>${esc(askContact)}</p>`);
    }
    const id = m[1];
    // Caddy asks on every request the preview makes: answer from memory when the project is known.
    const p = await store.get(id, { refresh: false });
    if (!p) return page(res, 404, 'Not found', '<h2>There is no preview here.</h2>');
    if (!owns({ id: String(s.uid) }, p)) return page(res, 403, 'Not yours', '<h2>This preview belongs to another account.</h2>');
    const fresh = Date.now() - (previewOk.get(id) ?? 0) < PREVIEW_FRESH_MS;
    if (!fresh) {
      if (!(await driver.previewReady(id).catch(() => false))) {
        previewOk.delete(id);
        // The app's /api calls go from Caddy to the Ambivo API and never reach the container, so a
        // tab left open on a stopped project can still sign in.
        const uri = String(req.headers['x-forwarded-uri'] || '');
        if (uri === '/api' || uri.startsWith('/api/')) {
          res.writeHead(200, { 'Cache-Control': 'no-store' });
          return res.end();
        }
        // Anything else starts the preview again (an idle project's container was stopped), and the
        // page reloads itself until it is up.
        // Every request of a starting page lands here; only the first one starts it, the rest are not news.
        if (!previewing.has(id)) startPreview(id).then((r) => r.error && log(`project ${id}: preview restart: ${r.error}`),
          (err) => log(`project ${id}: preview restart: ${err.message}`));
        return page(res, 503, 'Starting', `<h2>The preview is starting</h2><p>This page reloads by itself. It can take a minute.</p><p>If it does not start, open it again from <a href="${esc(config.publicUrl)}">Dev Studio</a>.</p>`, { Refresh: '5' });
      }
      previewOk.set(id, Date.now());
    }
    const target = await driver.previewTarget(id);
    touch(id);
    res.writeHead(200, { 'X-Preview-Upstream': target, 'Cache-Control': 'no-store' });
    return res.end();
  }

  // ---- sign-in (server mode) ----------------------------------------------------------------
  const redirectUri = () => `${config.publicUrl}/auth/callback`;

  /**
   * /auth/login: sign in with GitHub. /auth/login?link=1: a person already signed in (with an Ambivo
   * account) connects GitHub to push; the callback then saves the token for their session and changes nothing else.
   */
  async function login(req, res, url) {
    const link = url.searchParams.get('link') === '1';
    if (!github) return page(res, 404, 'Not found', '<h2>GitHub is off on this Dev Studio.</h2>');
    let u = null;
    if (link) {
      u = currentUser(req);
      if (!u || !(await access.stillAllowed(u.signed, config.allowed, ambivoRules))) {
        return page(res, 401, 'Sign in', `<h2>Sign in to Dev Studio first</h2><p><a href="/">Sign in</a>, then connect GitHub.</p>`);
      }
    } else if (!githubSignIn) return page(res, 404, 'Not found', '<h2>Sign in with GitHub is off on this Dev Studio.</h2><p><a href="/">Sign in with your email</a>.</p>');
    const state = randomBytes(16).toString('base64url');
    const st = sign({ state, exp: Date.now() + 10 * 60 * 1000, scope: 'oauth', ...(u ? { link: u.sid } : {}) }, config.sessionSecret);
    res.writeHead(302, {
      Location: github.authorizeUrl(state, redirectUri()),
      'Set-Cookie': cookie(OAUTH_COOKIE, st, { ...cookieBase, maxAge: 600 }),
      'Cache-Control': 'no-store',
    });
    res.end();
  }

  async function callback(req, res, url) {
    const st = verify(parseCookies(req.headers.cookie)[OAUTH_COOKIE], config.sessionSecret, { scope: 'oauth' });
    const clearState = cookie(OAUTH_COOKIE, '', { ...cookieBase, maxAge: 0 });
    if (!st || !url.searchParams.get('state') || st.state !== url.searchParams.get('state') || !url.searchParams.get('code')) {
      return page(res, 400, 'Sign-in failed', `<h2>Sign-in did not finish</h2><p><a href="/auth/login">Try again</a>.</p>`, { 'Set-Cookie': clearState });
    }
    let who, tok;
    try {
      tok = await github.exchangeCode(url.searchParams.get('code'), redirectUri());
      if (!st.link) who = await github.whoami(tok.token);
    } catch (err) {
      log(`sign-in: ${err.message}`);
      return page(res, 502, 'Sign-in failed', `<h2>GitHub sign-in did not work</h2><p><a href="/auth/login">Try again</a>.</p>`, { 'Set-Cookie': clearState });
    }
    if (st.link) {
      // Connecting GitHub: only for the session that asked. The session and its access stay as they are;
      // the GitHub account is not checked against the access list, it only pushes.
      const u = currentUser(req);
      if (!u || u.sid !== st.link) {
        return page(res, 400, 'GitHub not connected', '<h2>GitHub was not connected</h2><p><a href="/">Open Dev Studio</a> and try again.</p>', { 'Set-Cookie': clearState });
      }
      const ttl = config.sessionHours * 3600;
      const tokenExp = Date.now() + Math.min(ttl, tok.expiresIn || ttl) * 1000;
      try { await ghTokens.save(u.sid, JSON.stringify({ token: tok.token, exp: tokenExp }), { exp: tokenExp }); }
      catch (err) {
        log(`github token store: ${err.message}`);
        return page(res, 502, 'GitHub not connected', '<h2>GitHub was not connected</h2><p><a href="/">Open Dev Studio</a> and try again.</p>', { 'Set-Cookie': clearState });
      }
      log(`github connected: ${u.login}`);
      res.writeHead(302, { Location: '/', 'Cache-Control': 'no-store', 'Set-Cookie': clearState });
      return res.end();
    }
    const decision = await access.decide(who, config.allowed);
    if (!decision.ok) {
      log(`sign-in refused: ${who.login}${decision.paused ? ' (paused)' : ''}`);
      if (apply && !decision.paused) {
        res.writeHead(303, { Location: '/apply', 'Cache-Control': 'no-store', 'Set-Cookie': [clearState, apply.startCookie(who)] });
        return res.end();
      }
      const why = decision.paused ? 'Your access to Dev Studio is paused. Ask your Ambivo contact.' : 'Ask your Ambivo contact to add your account or your organisation.';
      return page(res, 403, 'Not allowed', `<h2>Your GitHub account cannot use Dev Studio yet</h2><p>You signed in as ${esc(who.login)}. ${esc(why)}</p>`, { 'Set-Cookie': clearState });
    }
    const sid = randomBytes(16).toString('base64url');
    const ttl = config.sessionHours * 3600;
    const tokenExp = Date.now() + Math.min(ttl, tok.expiresIn || ttl) * 1000;
    // Without it the partner is still signed in; a push then asks them to sign in again.
    try { await ghTokens.save(sid, JSON.stringify({ token: tok.token, exp: tokenExp }), { exp: tokenExp }); }
    catch (err) { log(`github token store: ${err.message}`); }
    // `via` = what let them in (an Access entry, or the floor list), checked again on every request.
    // gid/gname: the account (the user, or one of their orgs) that matched; it must still match later.
    // The preview cookie reaches p-<id>.<domain>. It opens previews only; it cannot call the API.
    log(`signed in: ${who.login}`);
    res.writeHead(302, {
      Location: '/', 'Cache-Control': 'no-store',
      'Set-Cookie': [...sessionCookies({ uid: who.id, login: who.login, via: decision.via, gid: decision.gid, gname: decision.gname }, sid), clearState],
    });
    res.end();
  }

  async function logout(req, res) {
    const u = currentUser(req);
    if (u?.sid) {
      await signOut(u.sid);
      await ghTokens.remove(u.sid).catch((err) => log(`github token store: ${err.message}`));
    }
    res.writeHead(200, {
      'Content-Type': 'application/json', 'Cache-Control': 'no-store',
      'Set-Cookie': [
        cookie(SESSION, '', { ...cookieBase, maxAge: 0 }),
        cookie('ds_preview', '', { ...cookieBase, maxAge: 0, domain: config.previewDomain }),
      ],
    });
    res.end(JSON.stringify({ ok: true }));
  }

  // ---- GitHub push --------------------------------------------------------------------------
  /** The session's GitHub user token, or null. Read from the store each time; an expired one is deleted. */
  async function userToken(user) {
    if (!user?.sid || !ghTokens) return null;
    const meta = await ghTokens.info(user.sid);
    if (!meta) return null;
    if (!(meta.exp > Date.now())) { await ghTokens.remove(user.sid); return null; }
    let t;
    try { t = JSON.parse(await ghTokens.get(user.sid)); }
    catch (err) { log(`github token store: ${err.message}`); return null; }
    if (!t?.token || !(t.exp > Date.now())) return null;
    return t.token;
  }

  // ---- GitHub on the maker's computer ------------------------------------------------------------
  // The dev container's own GitHub sign-in (ambivo-start github, kept by gh): Dev Studio pushes with the
  // maker's token, to repositories they may push to. Hosted Dev Studio uses its GitHub App instead.
  const GITHUB_SIGN_IN = 'docker run -it --rm -v ambivo-devkit-home:/home/node/.claude sgosain/ambivo-devkit github';
  const localGitHub = driver.kind === 'local'
    ? createGitHub({ api: 'https://api.github.com', web: 'https://github.com', browserWeb: 'https://github.com' }, fetchImpl) : null;
  const ghCache = { at: 0, token: null };
  /** The maker's GitHub token from gh, or null. Read at most every 30 seconds. */
  function ghToken() {
    if (!localGitHub) return Promise.resolve(null);
    if (Date.now() - ghCache.at < 30_000) return Promise.resolve(ghCache.token);
    return new Promise((resolve) => {
      execFile(config.ghCommand || 'gh', ['auth', 'token', '--hostname', 'github.com'], { timeout: 10_000 }, (err, stdout) => {
        ghCache.at = Date.now();
        ghCache.token = !err && String(stdout).trim() ? String(stdout).trim() : null;
        resolve(ghCache.token);
      });
    });
  }
  const canPush = async () => !!(serverMode && github) || !!(await ghToken());

  /** No GitHub token for this session. Someone who signed in with GitHub signs in again; anyone else connects GitHub. */
  const noGitHubToken = (user) => (isAmbivoUser(user)
    ? { error: 'Connect GitHub to push.', connectGitHub: true }
    : { error: 'Sign in again to push to GitHub.', signIn: true });

  async function push(p, user, fullName) {
    let token, repo, local = false;
    if (serverMode) {
      token = await userToken(user);
      if (!token) return [401, noGitHubToken(user)];
      const repos = await github.listRepos(token);
      repo = repos.find((r) => r.fullName.toLowerCase() === String(fullName || '').toLowerCase());
      if (!repo) return [400, { error: 'Dev Studio cannot reach that repository. Install the Dev Studio app on it first.' }];
    } else {
      token = await ghToken();
      if (!token) return [401, { error: `Sign in to GitHub first. Run this in a terminal on your computer: ${GITHUB_SIGN_IN}` }];
      const repos = await localGitHub.listUserRepos(token);
      repo = repos.find((r) => r.fullName.toLowerCase() === String(fullName || '').toLowerCase());
      if (!repo) return [400, { error: 'Your GitHub account cannot push to that repository.' }];
      local = true;
    }
    await prepare(p.id);
    const child = driver.exportTar(p.id);
    let errText = '';
    child.stderr?.on('data', (c) => { errText += c; });
    const tar = await readAll(child.stdout, 60 << 20);
    const files = parseTar(tar);
    if (!files.length) return [409, { error: 'There are no files to push yet.' + (errText ? ` ${errText.slice(-200)}` : '') }];
    const hits = findSecrets(files);
    if (hits.length) {
      return [409, { error: 'Some files look like they hold a secret, such as a key or a password. Ask the assistant to remove it, then push again.', files: hits.slice(0, 20) }];
    }
    const pushToken = local ? token : await github.installationToken(repo.installationId, repo.id);
    const stamp = new Date().toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
    const slug = p.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'app';
    const out = await (local ? localGitHub : github).pushFiles(pushToken, repo.fullName, files, {
      branch: `devstudio/${slug}-${stamp}`, message: `Ambivo app: ${p.name} (from Dev Studio)`,
    });
    log(`pushed ${p.id} to ${repo.fullName} ${out.branch} (${files.length} files)`);
    emit(p.id, { kind: 'status', text: `Pushed ${files.length} files to GitHub: ${out.url}` });
    return [200, { ...out, files: files.length }];
  }

  // ---- share link ---------------------------------------------------------------------------
  // A production build of the app, public: anyone with the link opens it and signs in with their own
  // Ambivo account. Dev Studio's sign-in is not needed and its cookies never reach the Ambivo API.
  function shareUrl(id) {
    if (!serverMode) return `http://s-${id}.localhost:${config.port}/`;
    const u = new URL(config.publicUrl);
    return `${u.protocol}//s-${id}.${config.previewDomain}${u.port ? `:${u.port}` : ''}/`;
  }

  /**
   * What the page shows about a project's link. `missing`: shared, but this host has no files for it.
   * A missing one is put back from the object store first, when a copy is there.
   */
  async function shareState(p) {
    // An expired link is never put back, even when turning it off failed.
    if (p.share?.on && isExpired(p)) { await endShare(p); return { on: false, at: projects[p.id]?.share?.at }; }
    if (!p.share?.on) return p.share ? { on: false, at: p.share.at } : { on: false };
    if (!share.exists(p.id)) await share.restore(p.id).catch((err) => log(`share ${p.id}: restoring: ${err.message}`));
    return { ...p.share, url: shareUrl(p.id), ...(share.exists(p.id) ? {} : { missing: true }) };
  }

  /**
   * On start: put back every share link that is on but has no files on this host, from its copy in
   * the object store. One at a time. Returns how many came back; failures are logged.
   */
  async function restoreShares() {
    let n = 0;
    for (const p of await store.listAll()) {
      if (p?.share?.on && isExpired(p)) {
        // Its saved copy goes too, so no later start puts the link back.
        try { await store.get(p.id); await endShare(p); }
        catch (err) { log(`share ${p.id}: reading the expired app: ${err.message}`); }
        continue;
      }
      if (!p?.share?.on || share.exists(p.id)) continue;
      try { if ((await share.restore(p.id)) === 'restored') n++; }
      catch (err) { log(`share ${p.id}: restoring: ${err.message}`); }
    }
    return n;
  }

  const sharing = new Set();
  const shareExpired = (p) => [409, { error: expiredText(p.expiresOn, 'Change or remove the date, then share it.'), expired: true }];
  async function makeShare(id) {
    if (isExpired(projects[id])) return shareExpired(projects[id]);
    if (sharing.has(id)) return [409, { error: 'The app is already being built for sharing. Wait for it to finish.' }];
    sharing.add(id);
    try {
      await prepare(id);
      emit(id, { kind: 'note', text: 'Building the app for sharing…' });
      const built = await share.build(id);
      // The date can pass, or change, while the app builds.
      const now = await freshProject(id);
      if (!now) return [404, { error: 'No such project' }];
      if (isExpired(now)) return shareExpired(now);
      share.publish(id, built);
      // A copy in the object store, so a restart or another server can put the link back.
      await share.save(id, built).catch((err) => log(`share ${id}: saving the build: ${err.message}`));
      const at = Date.now();
      await update(id, (rec) => { rec.share = { on: true, at }; });
      const url = shareUrl(id);
      emit(id, { kind: 'note', text: `Shared. Anyone with the link can open the app: ${url}` });
      return [200, { on: true, at, url, files: built.length }];
    } catch (err) {
      if (!(err instanceof ShareError)) throw err;
      emit(id, { kind: 'error', text: err.message });
      return [409, { error: err.message, ...(err.log ? { log: err.log } : {}) }];
    } finally {
      sharing.delete(id);
    }
  }

  async function stopShare(id, note = 'The share link is off.') {
    await share.remove(id);
    const at = Date.now();
    await update(id, (rec) => { rec.share = { on: false, at }; });
    emit(id, { kind: 'note', text: note });
    return { on: false, at };
  }

  /**
   * Turn off the share link of an app whose expiry date has passed. True when it was turned off. A failure
   * is logged and tried again at the next sweep, so it never fails the request that noticed it.
   */
  async function endShare(p) {
    if (!p?.share?.on || !isExpired(p)) return false;
    try { await stopShare(p.id, expiredText(p.expiresOn, 'The share link is off.')); }
    catch (err) { log(`share ${p.id}: turning off an expired link: ${err.message}`); return false; }
    log(`share ${p.id}: off, the app expired after ${p.expiresOn}`);
    return true;
  }

  /**
   * Caddy serves share files from this host's disk and never asks web, so an expired app's link stops only
   * when its files go. server.mjs runs this every minute, over the shares on this host. A date passes only
   * when the UTC day changes, so each share's record is read once an hour (and again after a failure). Each
   * hour and not each day, because a date that has already passed can arrive from Ambivo through another server.
   */
  const checkedIn = new Map();   // id -> the UTC hour its share was last found in order
  async function expireShares(now = Date.now()) {
    const hour = new Date(now).toISOString().slice(0, 13);
    let n = 0;
    for (const id of share.ids()) {
      if (checkedIn.get(id) === hour) continue;
      try {
        const p = await freshProject(id);
        if (p && isExpired(p)) {
          // Off already means another server turned it off, and this one still has the files.
          if (!p.share?.on) await share.remove(id);
          else if (await endShare(p)) n++;
        } else checkedIn.set(id, hour);
      } catch (err) { log(`share ${id}: turning off an expired link: ${err.message}`); }
    }
    return n;
  }

  // ---- the client's brief -------------------------------------------------------------------
  /**
   * Put a checked brief file in the project's container (/work/brief), with a text copy for DOCX (made
   * here) and PDF (pdftotext in the container, best effort). Returns the entry for the record.
   */
  async function storeBrief(id, info, buf) {
    const at = Date.now();
    let text = null;
    if (info.type === 'docx') {
      const t = docxText(buf);   // a damaged file throws BriefError before anything is written
      await driver.writeFile(id, `${BRIEF_DIR}/${info.name}`, buf);
      await driver.writeFile(id, `${BRIEF_DIR}/${info.name}.txt`, Buffer.from(t));
      text = `${info.name}.txt`;
    } else {
      await driver.writeFile(id, `${BRIEF_DIR}/${info.name}`, buf);
      if (info.type === 'pdf') {
        try {
          await driver.sh(id, `pdftotext -layout '${BRIEF_DIR}/${info.name}' '${BRIEF_DIR}/${info.name}.txt'`);
          text = `${info.name}.txt`;
        } catch (err) { log(`project ${id}: pdftotext: ${String(err.message).slice(0, 200)}`); }
      }
    }
    return { name: info.name, type: info.type, size: info.size, at, ...(text ? { text } : {}) };
  }

  async function addBrief(id, rawName, buf) {
    const info = checkBrief(rawName, buf, projects[id]?.brief ?? []);
    await prepare(id);
    const entry = await storeBrief(id, info, buf);
    await update(id, (rec) => { rec.brief = [...(rec.brief ?? []).filter((b) => b.name !== entry.name), entry]; });
    emit(id, { kind: 'note', text: `Brief saved: ${entry.name} (${Math.max(1, Math.round(entry.size / 1024))} KB). The assistant reads it from /work/brief.` });
    emit(id, { kind: 'phases' });
    if (files) files.save(id).catch((err) => log(`project ${id}: saving files: ${err.message}`));
    return entry;
  }

  // ---- importing a project from a zip ------------------------------------------------------
  const CERTIFICATE_NOTE = 'The review certificate in the zip was removed. Submit the app for review here.';
  // Upload links (importlinks.mjs): server mode with the S3 state bucket only.
  const importLinks = serverMode && objects?.presignPut
    ? createImportLinks({ objects, tmpDir: join(config.data, 'tmp', 'imports'), log }) : null;
  if (importLinks) {
    importLinks.sweep().catch((err) => log(`import sweep: ${err.message}`));
    setInterval(() => importLinks.sweep().catch((err) => log(`import sweep: ${err.message}`)), SWEEP_EVERY_MS).unref();
  }
  // At most IMPORTS_AT_ONCE imports run on this server, and one per person: each holds its zip (up to
  // importMax) in memory while it unpacks, one file at a time.
  const IMPORTS_AT_ONCE = 2;
  const importsBy = new Set();   // user ids with an import running

  /** Put the files in the new project's /work: a tar streamed to the driver, one file at a time. */
  async function unpack(id, buf, plan, onFile) {
    if (!driver.unpackTar) {
      for (const e of plan.entries) {
        const r = finalContent(e.path, await unpackEntry(buf, e));
        onFile(e.path, r.content, r);
        await driver.writeFile(id, `/work/${e.path}`, r.content);
      }
      return;
    }
    const child = driver.unpackTar(id);
    let err = '';
    child.stderr?.on('data', (c) => { err = (err + c).slice(-300); });
    let exited = false;
    const closed = new Promise((resolve, reject) => {
      child.on('error', (e) => { exited = true; reject(e); });
      child.on('close', (code) => { exited = true; return code === 0 ? resolve() : reject(new Error(`unpacking: exit ${code} ${err}`.trim())); });
    });
    closed.catch(() => {});   // read below; a refusal of the zip may come first
    child.stdin.on('error', () => {});   // tar exiting early shows as its exit code
    try {
      for await (const chunk of importTar(buf, plan, { onFile })) {
        if (exited) break;   // tar stopped: its exit code says why
        if (!child.stdin.write(chunk)) {
          // Wait for tar to take more (only one file is in memory at a time), or for it to stop.
          await Promise.race([new Promise((r) => child.stdin.once('drain', r)), closed.then(() => {}, () => {})]);
        }
      }
      child.stdin.end();
    } catch (e) {
      child.stdin.destroy?.();
      throw e;
    }
    await closed;
  }

  /** A brief file that came in the zip (brief/<name>) as a record entry, or null when it would not pass as an upload. */
  function importedBrief(name, content, have, at) {
    try {
      const info = checkBrief(name, content, have);
      if (info.name !== name) return null;
      return { name, type: info.type, size: info.size, at };
    } catch { return null; }
  }

  /** "2 files were left out: .env files and Git history." */
  function leftOutNote(n, kinds) {
    const list = kinds.length > 1 ? `${kinds.slice(0, -1).join(', ')} and ${kinds[kinds.length - 1]}` : kinds[0];
    return `${n} ${n === 1 ? 'file was' : 'files were'} left out: ${list}.`;
  }

  /** Before any import: Dev Studio ready, the assistant allowed here, and the person's key for it saved
   *  (the zip cannot carry one). The new-app form's checks. Returns [status, body] to refuse, or null. */
  async function importRefusal(user, assistant) {
    if (notReady()) return [409, { error: notReady(), notReady: true }];
    if (assistant === 'codex' && driver.kind === 'local') return [400, { error: 'Codex works in the hosted Dev Studio only. Choose Claude Code.' }];
    const provider = assistant === 'codex' ? 'openai' : 'claude';
    if (!(await (provider === 'openai' ? openai : keys).has(user.id)) && !(provider === 'claude' && ownLogin())) {
      return [400, { error: `Enter your ${KEY_NAME[provider]}.`, needKey: true, provider }];
    }
    const mine = (await store.list(user.id)).filter((p) => owns(user, p));
    if (mine.length >= importQuota.projects) {
      return [409, { error: `You have ${mine.length} ${mine.length === 1 ? 'app' : 'apps'}. Delete an app you no longer need, then import the file again.` }];
    }
    return null;
  }

  /** Room for `need` more bytes: this person's imported total, and the disk. Returns [status, body] or null. */
  async function roomRefusal(user, need, download = 0) {
    const mine = (await store.list(user.id)).filter((p) => owns(user, p));
    const used = mine.reduce((n, p) => n + (Number(p.imported?.bytes) || 0), 0);
    if (used + need > importQuota.bytes) {
      const gb = (x) => `${Math.round((x / 1024 ** 3) * 10) / 10} GB`;
      return [413, { error: `Your imported apps can hold ${gb(importQuota.bytes)} in all. You have ${gb(used)}, and this file needs ${gb(need)}. Delete an imported app you no longer need, then import the file again.` }];
    }
    let free = Infinity;
    try { free = await diskFreeFn(join(config.data)); } catch (err) { log(`import: free space: ${err.message}`); }
    if (free < need + download + importQuota.reserveBytes) {
      log(`import: refused for disk space (${Math.round(free / 1048576)} MB free, ${Math.round((need + download) / 1048576)} MB needed)`);
      return [507, { error: `Dev Studio is short of disk space. Import the file again later. If it fails again, ${askContact.charAt(0).toLowerCase()}${askContact.slice(1)}` }];
    }
    return null;
  }
  const busyRefusal = (user) => (importsBy.has(user.id)
    ? [429, { error: 'Your other import is still running. Wait for it to finish, then import this file.' }]
    : importsBy.size >= IMPORTS_AT_ONCE ? [429, { error: 'Dev Studio is busy with other imports. Wait one minute, then import the file again.' }] : null);
  /** Run fn in one of the import slots (one per person, IMPORTS_AT_ONCE per server). */
  async function inImportSlot(user, fn) {
    const busyNow = busyRefusal(user);
    if (busyNow) return busyNow;
    importsBy.add(user.id);
    try { return await fn(); } finally { importsBy.delete(user.id); }
  }
  // Control characters and the invisible marks that change how text reads are dropped from a name.
  // eslint-disable-next-line no-control-regex
  const plainName = (s) => String(s || '').replace(/[\x00-\x1f\x7f​-‏‪-‮⁦-⁩]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
  const tooLargeText = (max) => `This file is larger than ${Math.round(max / (1 << 20))} MB. Remove large files such as videos from the project, then download it again.`;
  const assistantOf = (v) => (v === 'codex' ? 'codex' : 'claude');

  /**
   * POST /api/projects/import: a new project, owned by `user`, from a zip sent as the request body
   * (up to importMax). Answers [status, body].
   */
  async function importProject(req, url, user) {
    const assistant = assistantOf(url.searchParams.get('assistant'));
    const refused = await importRefusal(user, assistant);
    if (refused) return refused;
    const tooLarge = tooLargeText(importMax);
    if (Number(req.headers['content-length'] || 0) > importMax) return [413, { error: tooLarge, ...(importLinks ? { useLink: true } : {}) }];
    return inImportSlot(user, async () => {
      const fileName = cleanFileName(url.searchParams.get('file'));
      const buf = await readRaw(req, importMax, tooLarge);
      if (!buf.length) return [400, { error: 'Choose the zip file to import.' }];
      return importFrom(user, { src: buf, bytes: buf.length, fileName, typedName: url.searchParams.get('name'), assistant, limits: IMPORT_LIMITS });
    });
  }

  /** POST /api/projects/import/link: an upload link for a zip over importMax. Answers [status, body]. */
  async function importLink(req, user) {
    if (!importLinks) return [404, { error: 'Upload links work in the hosted Dev Studio only. Choose a file up to 50 MB.' }];
    let body;
    try { body = await readBody(req, 10000); } catch { return [400, { error: 'Choose the zip file to import.' }]; }
    const assistant = assistantOf(body.assistant);
    const refused = await importRefusal(user, assistant);
    if (refused) return refused;
    const size = Number(body.size);
    if (!Number.isInteger(size) || size <= 0) return [400, { error: 'Choose the zip file to import.' }];
    if (size > LINK_MAX) return [413, { error: tooLargeText(LINK_MAX) }];
    const busyNow = busyRefusal(user);
    if (busyNow) return busyNow;
    const noRoom = await roomRefusal(user, size, size);   // an unpacked app is at least about its zip's size
    if (noRoom) return noRoom;
    try {
      const out = await importLinks.issue({ uid: user.id, file: cleanFileName(body.file), size, name: plainName(body.name), assistant });
      log(`import link ${out.ticket.slice(0, 13)}: made for user ${user.id} (${Math.round(size / (1 << 20))} MB)`);
      return [200, out];
    } catch (err) {
      if (err instanceof LinkError) return [err.status, { error: err.message, ...err.extra }];
      log(`import link: making a link: ${err.message}`);
      return [502, { error: 'Dev Studio could not make an upload link. Wait one minute, then import the file again.' }];
    }
  }

  /** POST /api/projects/import/link/<ticket>: import the zip uploaded through that link. Answers [status, body]. */
  async function importLinked(user, ticket) {
    if (!importLinks) return [404, { error: 'Not found' }];
    return inImportSlot(user, async () => {
      let claimed;
      // The person's checks run before the ticket is taken: a refusal (no key, too many apps, no room)
      // leaves the upload in place, so the person can fix it and press Import again within the hour.
      const check = async (rec) => (await importRefusal(user, rec.assistant)) || (await roomRefusal(user, 0, rec.size));
      try { claimed = await importLinks.claim(user.id, ticket, check); } catch (err) {
        if (err instanceof LinkError) return [err.status, { error: err.message, ...err.extra }];
        log(`import link ${String(ticket).slice(0, 13)}: claim: ${err.message}`);
        return [502, { error: 'Dev Studio could not read the uploaded file. Wait one minute, then press Import again.' }];
      }
      if (claimed.refused) return claimed.refused;
      const { rec, versionId } = claimed;
      let file = null, reader = null;
      try {
        file = await importLinks.download(ticket, rec.size, versionId);
        reader = await fileReader(file);
        return await importFrom(user, { src: reader, bytes: rec.size, fileName: rec.file, typedName: rec.name, assistant: rec.assistant, limits: LINK_LIMITS });
      } catch (err) {
        if (err instanceof LinkError) return [err.status, { error: err.message, ...err.extra }];
        if (err instanceof ImportError) throw err;
        log(`import link ${ticket.slice(0, 13)}: ${err.message}`);
        return [502, { error: 'Dev Studio could not read the uploaded file. Import the file again.' }];
      } finally {
        await reader?.close().catch(() => {});
        if (file) { try { unlinkSync(file); } catch { /* gone */ } }
        await importLinks.remove(ticket);   // success or failure: every version of the upload goes
      }
    });
  }

  /** Run the dev kit's starter sync in a new project. Answers the note for the person, or ''. */
  async function starterSync(id) {
    const script = '/opt/ambivo-devkit/scripts/ambivo-starter-sync.mjs';
    let out;
    try {
      out = JSON.parse(String((await driver.sh(id, `[ -f '${script}' ] && [ -f /work/app/package.json ] && node '${script}' /work/app || true`,
        { workdir: '/work' })).stdout || '').trim() || 'null');
    } catch (err) { log(`import ${id}: starter sync: ${err.message}`); return ''; }
    if (!out) return '';
    log(`import ${id}: starter sync: ${out.changed ? `updated ${(out.files || []).join(', ')}` : out.extras?.length ? `extra packages ${out.extras.join(', ')}` : 'nothing to change'}`);
    return starterSyncNote(out);
  }

  /** The import itself, from a Buffer or a file reader that passed the person's checks. Answers [status, body]. */
  async function importFrom(user, { src, bytes, fileName, typedName, assistant, limits }) {
    const plan = await planImport(src, limits);   // ImportError: a sentence for the page. Nothing is made yet.
    const unpacked = plan.entries.reduce((n, e) => n + e.size, 0);
    const noRoom = await roomRefusal(user, unpacked);
    if (noRoom) return noRoom;
    const name = plainName(typedName) || nameFromFile(fileName) || 'Imported app';
    const newId = randomBytes(6).toString('hex');
    const at = Date.now();
    let certificateRemoved = false;
    const briefs = [];
    let framework = '';
    const onFile = (path, content, r) => {
      if (r.certificateRemoved) certificateRemoved = true;
      if (plan.hasOriginal && !framework && /^original\/(?:[^/]+\/)?package\.json$/.test(path)) framework = frameworkOf(content);
      const m = /^brief\/([^/]+)$/.exec(path);
      if (!m || briefs.length >= 10) return;
      const b = importedBrief(m[1], content, briefs, at);
      if (b) briefs.push(b);
    };
    // The files go in first, and the project is listed only once they are there: a message cannot start
    // in a half-unpacked project.
    try {
      await driver.create(newId, config.image, { name });
      await unpack(newId, src, plan, onFile);
      // A brief-only zip whose brief files were all refused would make an empty project.
      if (plan.briefOnly && !briefs.length) throw new ImportError(NO_BRIEF, 422);
    } catch (err) {
      await driver.remove(newId).catch((e) => log(`import ${newId}: removing the half-made project: ${e.message}`));
      if (err instanceof ImportError) throw err;
      log(`import ${newId}: ${err.message}`);
      return [500, { error: `Dev Studio could not set up the project. Import the file again. If it fails again, ${askContact.charAt(0).toLowerCase()}${askContact.slice(1)}` }];
    }
    // An app made with an older starter: its packages are brought up to this dev kit's starter, or the review
    // refuses them (ambivo-starter-sync.mjs). Never fails the import.
    const starterNote = plan.briefOnly || plan.port ? '' : await starterSync(newId);
    // brief/<name>.pdf.txt is the text copy Dev Studio made of brief/<name>.pdf: it goes with that entry.
    const names = new Set(plan.entries.map((e) => e.path));
    const brief = briefs.filter((b) => !(b.type === 'txt' && /\.(pdf|docx)\.txt$/i.test(b.name) && names.has(`brief/${b.name.slice(0, -4)}`)))
      .map((b) => (b.type !== 'txt' && names.has(`brief/${b.name}.txt`) ? { ...b, text: `${b.name}.txt` } : b));
    const count = plan.entries.length;
    await store.create({ id: newId, name, created: at, owner: { id: user.id, login: user.login }, ...(assistant === 'codex' ? { assistant } : {}),
      expiresOn: null,
      imported: { file: fileName, files: count, bytes: unpacked, leftOut: plan.leftOut, certificateRemoved, ambivoApp: plan.ambivoApp, at }, ...(brief.length ? { brief } : {}),
      // An app made elsewhere: rebuilt from the starter in phases. Phase 0 starts with the partner's first message.
      // A Download of a port keeps the original and its rules; its plan comes from docs/PHASES.md as usual.
      ...(plan.hasOriginal ? { port: { framework, started: !plan.port } } : {}), ...(plan.port ? { phases: newPhases('working') } : {}) });
    // The file name and count only: never the files' contents.
    emit(newId, { kind: 'note', imported: { file: fileName, files: count }, text: `Imported from ${fileName}: ${count} ${count === 1 ? 'file' : 'files'}.` });
    if (plan.leftOut) emit(newId, { kind: 'note', text: leftOutNote(plan.leftOut, plan.leftOutKinds) });
    if (certificateRemoved) emit(newId, { kind: 'note', text: CERTIFICATE_NOTE });
    if (starterNote) emit(newId, { kind: 'note', text: starterNote });
    if (plan.port) emit(newId, { kind: 'note', text: portNote(framework) });
    log(`project ${newId}: imported ${count} files from a zip (${Math.round(bytes / 1024)} KB), ${plan.leftOut} left out${plan.briefOnly ? ', a brief and no app' : ''}${plan.port ? `, an app made elsewhere (${framework || 'framework not known'}) to port` : plan.hasOriginal ? ', with the original of a port' : ''}`);
    // A plan (docs/PHASES.md) in the zip makes this a project built in phases. Phases whose handoff note
    // came with it are already built, so they come in approved (importedPhases).
    try { await adoptImportedPlan(newId, names); } catch (err) { log(`project ${newId}: phases: ${err.message}`); }
    // A downloaded app may already have an expiry date in Ambivo: show it from the start.
    await expiry.refresh(newId).catch((err) => log(`project ${newId}: reading the expiry date: ${err.message}`));
    // Saved to storage now, so the import is there after a restart or on another server.
    if (files) await files.save(newId).catch((err) => log(`project ${newId}: saving files: ${err.message}`));
    return [201, { id: newId, name, files: count, leftOut: plan.leftOut, certificateRemoved, ambivoApp: plan.ambivoApp, ...(plan.port ? { port: true } : {}) }];
  }

  // ---- phases -------------------------------------------------------------------------------
  /** Where app reviews are decided, for the admin link. null: a partner cluster whose domain is not known. */
  function reviewsLink() {
    if (!isPartnerCluster(config)) return { url: config.partnerProg?.apply?.reviewUrl || 'https://devpartner.ambivo.com', text: 'App reviews are in the Partner Program app' };
    // The cluster's domain: its apps domain, or else its API's host without the first label (api.<domain>).
    let domain = String(config.appsDomain || '').trim().replace(/^\.+|\.+$/g, '');
    if (!domain) { try { domain = new URL(config.ambivoApi).hostname.split('.').slice(1).join('.'); } catch { domain = ''; } }
    return domain.includes('.') ? { url: `https://tenant-admin.${domain}`, text: 'App reviews are in Tenant Admin' } : null;
  }
  const phasesOut = (p) => ({ ...phasesView(p.phases, p.phasesError), brief: p.brief ?? [] });

  async function startPhase(p, phaseId) {
    const why = cannotStart(p.phases, phaseId);
    if (why) return [409, { error: why }];
    const at = Date.now();
    await update(p.id, (rec) => {
      const ph = findPhase(rec.phases, phaseId);
      ph.status = 'working'; ph.started = at;
      delete ph.session; delete ph.codexThread; delete ph.codexUsage;
      rec.phases.active = phaseId;
    });
    const fresh = projects[p.id];
    const ph = findPhase(fresh.phases, phaseId);
    emit(p.id, { kind: 'user', text: `Start phase: ${ph.title}` });
    turn(p.id, openingPrompt(fresh.phases, phaseId, { codex: isCodex(fresh), port: !!fresh.port }));
    previewForPhase(p.id);
    return [202, phasesOut(projects[p.id])];
  }

  /**
   * The assistant looks at its screens through Preview, so a phase starts it. Only for an app that is already
   * installed: npm install here would run beside the assistant's own. A laptop runs one preview at a time, so
   * it is left alone there. Never holds up or fails the phase.
   */
  async function previewForPhase(id) {
    if (driver.kind === 'local') return;
    try {
      await prepare(id);
      await driver.sh(id, 'test -d /work/app/node_modules');
    } catch { return; } // no app yet
    const r = await startPreview(id).catch((err) => ({ error: err.message }));
    if (r.error) log(`project ${id}: preview for a phase: ${r.error}`);
  }

  async function approvePhase(p, phaseId) {
    const ph = findPhase(p.phases, phaseId);
    if (!ph || p.phases.active !== phaseId) return [409, { error: 'Only the phase in progress can be approved.' }];
    await prepare(p.id); // the files are read in the container, which may have been stopped while idle
    const done = await phaseDone(p.id, phaseId);
    if (!done.done) {
      return [409, { error: phaseId === PHASE0.id
        ? (done.error || 'The assistant has not written docs/APP_BRIEF.md, docs/DATA_MODEL.md and docs/PHASES.md yet. Ask it to finish phase 0.')
        : `The assistant has not written the handoff note docs/phases/${phaseId}.md yet. Ask it to finish the phase.` }];
    }
    await update(p.id, (rec) => {
      if (done.parsed) mergePhases(rec.phases, done.parsed);
      rec.phasesError = null;
      const x = findPhase(rec.phases, phaseId);
      x.status = 'approved'; x.approved = Date.now();
      rec.phases.active = null;
    });
    emit(p.id, { kind: 'note', text: `Phase approved: ${ph.title}.`, phase: phaseId });
    emit(p.id, { kind: 'phases', phase: phaseId });
    if (files) files.save(p.id).catch((err) => log(`project ${p.id}: saving files: ${err.message}`));
    return [200, phasesOut(projects[p.id])];
  }

  async function reopenPhase(p, phaseId) {
    const ph = findPhase(p.phases, phaseId);
    if (!ph || ph.dropped) return [404, { error: 'There is no such phase in the plan.' }];
    if (ph.status !== 'approved') return [409, { error: 'Only an approved phase can be reopened.' }];
    if (p.phases.active) return [409, { error: `Finish the phase "${findPhase(p.phases, p.phases.active)?.title}" first: approve it, then reopen this one.` }];
    await update(p.id, (rec) => {
      const x = findPhase(rec.phases, phaseId);
      x.status = 'working'; delete x.approved;
      rec.phases.active = phaseId;
    });
    emit(p.id, { kind: 'note', text: `Phase reopened: ${ph.title}. Your next message continues its conversation.` });
    emit(p.id, { kind: 'phases' });
    return [200, phasesOut(projects[p.id])];
  }

  // ---- jobs: the app's scheduled jobs (appjobs.mjs) -----------------------------------------------
  /**
   * The Jobs dialog. GET: the project's app-jobs.json and the app's objects, and the jobs as they run in
   * the maker's sandbox. PUT: save the file. POST ?action=install|enable|run|secret|runs|try|dbtest: Core's
   * /app_job routes, as the maker, in their sandbox only. Answers [status, body].
   */
  async function jobsRoute(id, p, req, url) {
    const action = url.searchParams.get('action') || '';
    const signInText = serverMode
      ? 'Sign in to your Ambivo sandbox first, with the button on the left.'
      : `Sign in to Ambivo on this computer first. Run this in a terminal: ${config.loginCommand || LOGIN_COMMAND}`;
    const session = () => coreSession(id, p);
    const fail = (r) => [r.status, { error: r.error, code: r.code || undefined, ...(r.signIn ? { ambivoSignIn: true } : {}) }];
    await prepare(id);
    const objectsText = await readText(id, OBJECTS_FILE);
    const { appKey, objects } = objectsText ? objectsForJobs(objectsText) : { appKey: '', objects: [] };

    if (req.method === 'GET' && !action) {
      const text = await readText(id, JOBS_FILE);
      let doc = null, fileError = null;
      if (text !== null) { try { doc = JSON.parse(text); } catch (err) { fileError = `src/install/app-jobs.json is not valid JSON: ${err.message}`; } }
      const out = { appKey, objects, presets: jobPresets(objects), doc, fileError, hasObjects: objectsText !== null, live: null, liveError: null, signIn: false };
      const s = await session();
      if (!s) return [200, { ...out, signIn: true, liveError: signInText }];
      if (!appKey) return [200, out];
      const match = encodeURIComponent(JSON.stringify({ app_key: appKey }));
      const [jobs, runs, secrets] = await Promise.all([
        coreCall(s, 'GET', `app_job/list?page_size=50&match_filter_dict=${match}`),
        coreCall(s, 'GET', 'app_job/run/list?page_size=100'),
        coreCall(s, 'GET', `app_job/secret/list?app_key=${encodeURIComponent(appKey)}`),
      ]);
      if (!jobs.ok) return [200, { ...out, liveError: jobs.error, signIn: !!jobs.signIn }];
      out.live = {
        jobs: jobs.body.data_list || [],
        // Runs of this app's jobs only, newest first.
        runs: runs.ok ? (runs.body.data_list || []).filter((r) => r.app_key === appKey).slice(0, 50) : [],
        secrets: secrets.ok ? (secrets.body.data_list || []).map((x) => ({ name: x.name, host: x.host, updated_at: x.updated_at })) : [],
      };
      return [200, out];
    }
    if (req.method === 'PUT' && !action) {
      if (busy.has(id)) return [409, { error: 'The assistant is working. Save the jobs when it finishes.' }];
      if (objectsText === null) return [409, { error: 'The app has no custom objects yet (src/install/app-objects.json). Jobs work on the app\'s own objects. Ask the assistant to add them first.' }];
      let text;
      try { text = cleanJobsDoc((await readBody(req, 300000)).doc, appKey); }
      catch (err) { if (err instanceof JobsError) return [err.status, { error: err.message }]; throw err; }
      await driver.writeFile(id, JOBS_FILE, Buffer.from(text));
      log(`project ${id}: jobs file saved from the Jobs dialog`);
      emit(id, { kind: 'note', text: 'Jobs saved in src/install/app-jobs.json.' });
      // The rules check, from the plugin (the app's own copy may be older). Only the install folder's lines.
      const r = await runIn(id, ['node', `${PLUGIN}/scripts/ambivo-check.mjs`, '/work/app'], {}, { timeoutMs: 60000 });
      const lines = `${r.out}\n${r.err}`.split('\n').filter((l) => /src\/install\//.test(l)).map((l) => l.replace(/^ERROR /, '')).slice(0, 40);
      return [200, { saved: true, problems: lines }];
    }
    if (req.method !== 'POST') return [405, { error: 'Not allowed' }];
    const body = await readBody(req);
    const s = await session();
    if (!s) return [409, { error: signInText, ambivoSignIn: true }];
    if (action === 'install') {
      // The same call install.mjs makes after the objects: the whole list, into the sandbox.
      if (!appKey) return [409, { error: 'The app has no custom objects yet (src/install/app-objects.json).' }];
      let doc;
      try { doc = JSON.parse(await readText(id, JOBS_FILE) ?? 'null'); } catch { doc = null; }
      if (!doc || !Array.isArray(doc.jobs)) return [409, { error: 'There is no valid src/install/app-jobs.json to send.' }];
      const r = await coreCall(s, 'PUT', `app_job/app/${encodeURIComponent(appKey)}`, { jobs: jobsForCore(doc) });
      if (!r.ok) return fail(r);
      log(`project ${id}: ${(r.body.data_list || []).length} jobs sent to the sandbox`);
      return [200, { jobs: r.body.data_list || [], signingSecrets: r.body.signing_secrets || {} }];
    }
    if (action === 'secret') {
      const name = String(body.name || ''), host = String(body.host || '').trim().toLowerCase();
      const problem = secretProblem(name, body.value, host);
      if (problem) return [400, { error: problem }];
      if (!appKey) return [409, { error: 'The app has no custom objects yet (src/install/app-objects.json).' }];
      // The value goes to Ambivo only. It is never logged or kept here.
      const r = await coreCall(s, 'PUT', `app_job/secret/${encodeURIComponent(appKey)}/${encodeURIComponent(name)}`, { value: body.value, host });
      if (!r.ok) return fail(r);
      log(`project ${id}: sandbox secret ${name} set for ${host}`);
      return [200, { set: name, host }];
    }
    if (action === 'try') {
      // Core calls the address once from the sandbox, with the sandbox's keys, and says what came back.
      if (!appKey) return [409, { error: 'The app has no custom objects yet (src/install/app-objects.json).' }];
      const config = body.config && typeof body.config === 'object' ? body.config : {};
      const r = await coreCall(s, 'POST', `app_job/try/${encodeURIComponent(appKey)}`, { config });
      if (!r.ok) {
        const name = /: (\S+)\.$/.exec(r.error || '')?.[1];
        if (r.code === 'APP_JOB_SECRET_MISSING') return [409, { error: `Save the job, then enter the value of ${name || 'the key'} under Keys the jobs send. Then try again.`, code: r.code }];
        if (r.code === 'APP_JOB_SECRET_WRONG_HOST') return [409, { error: `${r.error} Save the key again for this address, then try again.`, code: r.code }];
        return fail(r);
      }
      let host = ''; try { host = new URL(String(config.url)).host; } catch { /* not logged */ }
      log(`project ${id}: tried a call to ${host} -> ${r.body.data?.http_status}`);
      return [200, { result: r.body.data || {} }];
    }
    if (action === 'dbtest' || action === 'dbtest-result') {
      // Ambivo's job worker connects to the database, the same way a run does. Dev Studio never connects.
      if (!appKey) return [409, { error: 'The app has no custom objects yet (src/install/app-objects.json).' }];
      const app = encodeURIComponent(appKey);
      const r = action === 'dbtest'
        ? await coreCall(s, 'POST', `app_job/dbtest/${app}`, { config: body.config && typeof body.config === 'object' ? body.config : {} })
        : await coreCall(s, 'GET', `app_job/dbtest/${app}?test_id=${encodeURIComponent(String(body.testId || ''))}`);
      if (!r.ok) return fail(r);
      return [200, action === 'dbtest' ? { testId: r.body.test_id } : { result: r.body.data || {} }];
    }
    const job = String(url.searchParams.get('job') || '');
    if (!JOB_ID.test(job)) return [404, { error: 'No such job.' }];
    let r;
    if (action === 'enable') r = await coreCall(s, 'PATCH', `app_job/${job}`, { enabled: body.enabled === true });
    else if (action === 'run') r = await coreCall(s, 'POST', `app_job/${job}/run`, {});
    else if (action === 'runs') r = await coreCall(s, 'GET', `app_job/run/list?page_size=20&match_filter_dict=${encodeURIComponent(JSON.stringify({ job_id: job }))}`);
    else return [404, { error: 'Not found' }];
    if (!r.ok) return fail(r);
    return [200, action === 'runs' ? { runs: r.body.data_list || [] } : { ok: true, job: r.body.app_job || null }];
  }

  // ---- the fixed About page and its certificate (about.mjs) --------------------------------------
  // Checked here, on Dev Studio's side, before anything leaves it: Share, Download for a client, Push, Deploy.
  async function aboutRefusal(id, what) {
    const r = projectReader((cmd) => driver.sh(id, cmd, { workdir: '/work' }));
    const problems = await aboutProblems(r.read, r.listApp);
    if (!problems.length) return null;
    log(`project ${id}: ${what} refused, About page: ${problems.join(' | ')}`);
    return [409, { error: `${what} is stopped until the app's About page is put right. Ask the assistant to fix it: ${problems.join(' ')}`,
      about: problems }];
  }
  async function coreGet(path) {
    const r = await fetchImpl(new URL(path, config.ambivoApi), { headers: { Accept: 'application/json' } });
    const body = await r.json().catch(() => null);
    return { ok: r.ok && body?.result === 1, body };
  }
  async function certificateRefusal(id, app) {
    const r = projectReader((cmd) => driver.sh(id, cmd, { workdir: '/work' }));
    // Files the fingerprint cannot see would make "the same code" mean less: refused here as at submit.
    const odd = await hiddenFiles((cmd) => driver.sh(id, cmd, { workdir: '/work' }));
    if (odd) return [409, { error: odd, certificate: true }];
    // The fingerprint is computed here, from the files, the same way the review computed it.
    let codeSha256;
    try { codeSha256 = fingerprint(parseTar(await readAll(driver.exportTar(id).stdout, 60 << 20))); }
    catch (err) { return [409, { error: `The app's files could not be read: ${err.message}`, certificate: true }]; }
    // Keep the certificate file exactly as the check read it. The reviewed copy leaves it out (the
    // fingerprint cannot cover the file that signs it), so an install writes this text back in.
    let certificate = null;
    const read = async (rel) => { const t = await r.read(rel); if (rel === CERTIFICATE_FILE) certificate = t; return t; };
    const problem = await certificateProblem(read, { ...app, codeSha256 }, coreGet);
    if (problem) log(`project ${id}: deploy link refused, certificate: ${problem}`);
    return problem ? [409, { error: problem, certificate: true }] : { ok: true, codeSha256, certificate };
  }

  /** The app is being deleted: its review copies (reviews/code/<sha>.tar), unless another app has the same code. */
  async function forgetReviewCopies(project, more = []) {
    const shas = new Set([...(project.reviews ?? []).map((r) => r.code_sha256), ...more]
      .filter((x) => /^[0-9a-f]{64}$/.test(String(x))));
    if (!shas.size) return 0;
    let others = [];
    try { others = (await store.listAll()).filter((x) => x.id !== project.id); }
    catch (err) { log(`project ${project.id}: listing apps to keep shared review copies: ${err.message}`); return 0; }
    for (const o of others) {
      for (const r of o.reviews ?? []) shas.delete(r.code_sha256);
      for (const l of o.deployLinks ?? []) shas.delete(l.codeSha256);
    }
    let removed = 0;
    for (const sha of shas) {
      try { await stateObjects.delete(reviewTarKey(sha)); removed += 1; } catch (err) { log(`project ${project.id}: deleting review copy ${sha.slice(0, 12)}: ${err.message}`); }
    }
    return removed;
  }

  /** The files of a reviewed version, from the frozen copy the review kept (reviews/code/<sha>.tar). */
  async function reviewedFiles(codeSha256) {
    const obj = await stateObjects.get(reviewTarKey(codeSha256));
    if (!obj) return null;
    const files = parseTar(obj.body);
    return fingerprint(files) === codeSha256 ? files : null;
  }

  /**
   * Run a reviewed version's install step for a client: in a NEW container from Ambivo's image holding only
   * that frozen copy, never the partner's own container (where a process they started could read the client
   * admin's session). The container is removed afterwards.
   */
  async function runReviewed(codeSha256, short, argv, env, { key = reviewTarKey(codeSha256), certificate = null } = {}) {
    const obj = await stateObjects.get(key);
    if (!obj) return { code: 1, out: '', err: 'Error: The reviewed copy of this version is missing. Submit the app for review again.' };
    // install.mjs sends the app's certificate from src/install/ambivo-certificate.json, and Core refuses
    // an install without it. The reviewed copy has no such file, so it is written in from the link or listing.
    if (!certificate) return { code: 1, out: '', err: 'Error: This link or listing has no certificate. Make a new deploy link, or publish the version again.' };
    const cid = `deploy-${short}`;
    await driver.remove(cid).catch(() => {});
    try {
      // Its own npm cache, removed with it: a client's install shares nothing with reviews or other deploys.
      await driver.create(cid, config.image);
      const untar = await new Promise((resolve) => {
        const c = driver.exec(cid, ['sh', '-c', 'mkdir -p /work/app && tar -xf - -C /work/app'], { workdir: '/work', interactive: true });
        let err = '';
        c.stderr?.on('data', (x) => { err += x; });
        c.on('error', (e) => resolve({ code: 1, err: e.message }));
        c.on('close', (code) => resolve({ code, err }));
        c.stdin.end(obj.body);
      });
      if (untar.code !== 0) return { code: 1, out: '', err: `Error: The app could not be unpacked: ${String(untar.err).slice(-300)}` };
      const wrote = await new Promise((resolve) => {
        const c = driver.exec(cid, ['sh', '-c', `cat > /work/app/${CERTIFICATE_FILE}`], { workdir: '/work', interactive: true });
        c.on('error', () => resolve(1));
        c.on('close', (code) => resolve(code));
        c.stdin.end(certificate);
      });
      if (wrote !== 0) return { code: 1, out: '', err: 'Error: The certificate could not be written for the install. Try again.' };
      return await runIn(cid, argv, env);
    } finally {
      await driver.remove(cid).catch((e) => log(`deploy ${short}: removing its container: ${e.message}`));
    }
  }

  // ---- app review: submit, the runner, staff decisions (review.mjs) ---------------------------------
  // The project's container has this release's dev kit. A container moves to a new runner image only when the
  // next message starts, and an older kit's checks could refuse what the review now accepts.
  const kitCurrent = async (pid) => !driver.isCurrent || driver.isCurrent(pid, config.image).catch(() => false);
  const reviews = serverMode ? createReviews({
    config, driver, stateObjects, fetchImpl, log,
    app: {
      isBusy: (pid) => busy.has(pid), ambivoSession, update, emit,
      getProject: (pid) => store.get(pid), writeFile: (pid, path, text) => driver.writeFile(pid, path, text),
      exportTar: (pid) => driver.exportTar(pid),
      sh: (pid, cmd) => driver.sh(pid, cmd, { workdir: '/work' }),
      kitCurrent,
    },
  }) : createRemoteReviews({
    // The Docker Dev Studio: the hosted one reviews, with the maker's own Ambivo sandbox session.
    config, fetchImpl, log,
    app: {
      isBusy: (pid) => busy.has(pid), update, emit, session: () => localAmbivoSession(),
      writeFile: (pid, path, text) => driver.writeFile(pid, path, text),
      exportTar: (pid) => driver.exportTar(pid),
      sh: (pid, cmd) => driver.sh(pid, cmd, { workdir: '/work' }),
      kitCurrent,
    },
  });
  // Queued reviews run one at a time; a restart picks up what was queued.
  if (reviews?.enabled) {
    const t = setInterval(() => reviews.tick().catch((err) => log(`reviews: ${err.message}`)), 60000);
    t.unref?.();
  }
  // Support cases (codereader.mjs): Ambivo's own hosted Dev Studio only.
  // Loaded only when configured: the public dev kit leaves codereader.mjs out (tools/publish_public.py).
  if (serverMode && config.supportRepoToken) {
    import('./codereader.mjs').then(({ createCodeReader }) => {
      const reader = createCodeReader({ config, driver, fetchImpl, log, step: reviews.step, grant: reviews.grant, core: reviews.post });
      if (reader.enabled) setInterval(() => reader.tick().catch((err) => log(`support cases: ${err.message}`)), 120000).unref?.();
    }).catch((err) => log(`support cases: the code reader did not load: ${err.message}`));
  }

  // ---- deploy: a one-time link for a client's admin (deploy.mjs) ---------------------------------
  const deploy = serverMode && deploySessions && deployPending ? createDeploy({
    stateObjects, sessions: deploySessions, pending: deployPending, config, fetchImpl, log,
    app: {
      getProject: (pid) => store.get(pid, { refresh: true }),
      runIn, prepare,
      sh: (pid, cmd) => driver.sh(pid, cmd, { workdir: '/work' }),
      isBusy: (pid) => busy.has(pid),
      aboutRefusal: (pid) => aboutRefusal(pid, 'The deploy link'),
      certificateRefusal, reviewedFiles, runReviewed, expiryGate: expiry.gate,
      setBusy: (pid, on) => { if (on) busy.add(pid); else { busy.delete(pid); touch(pid); } },
      update, emit, publicUrl: publicOrigin,
    },
  }) : null;
  const DEPLOY_ROUTE = /^\/deploy\/([A-Za-z0-9_-]{43})(?:\/(info|sign-in|verify|install|cancel))?$/;

  // ---- marketplace: publish a reviewed version; any admin on this cluster installs it (market.mjs) ----
  const market = serverMode && deploySessions && deployPending ? createMarket({
    stateObjects, sessions: deploySessions, pending: deployPending, config, fetchImpl, log,
    app: {
      getProject: (pid) => store.get(pid, { refresh: true }), ownerId, ambivoSession: (uid) => (ambivoSessions ? ambivoSession(uid) : null),
      prepare, sh: (pid, cmd) => driver.sh(pid, cmd, { workdir: '/work' }), isBusy: (pid) => busy.has(pid),
      aboutRefusal: (pid) => aboutRefusal(pid, 'Publishing'), certificateRefusal, runReviewed, expiryGate: expiry.gate,
      update, emit, publicUrl: publicOrigin,
    },
  }) : null;
  const MARKET_ROUTE = /^\/market\/install\/([A-Za-z0-9_-]{6,64})(?:\/(info|sign-in|verify|install|cancel))?$/;
  // The marketplace pages' shared footer: the data center from the region, and on a partner cluster "About this server".
  const marketFooterOpts = { region: config.dataRegion, partnerCluster: isPartnerCluster(config), legalLinks: config.legalLinks };
  // One browser's visit to the install page. __Host-: only this exact host may set it.
  const MARKET_COOKIE = cookieBase.secure ? '__Host-ds_market' : 'ds_market';
  const DEPLOY_COOKIE = hostName('ds_deploy', cookieBase.secure);

  // ---- requests -----------------------------------------------------------------------------
  const ROUTE = new RegExp(`^/api/projects(?:/(${ID}))?(?:/(events|messages|download|keys|preview|push|share|brief|phases|datamodel|settings|expiry|installable|guide|teardown|deploy|jobs|review|market))?(?:/([a-z][a-z0-9-]{0,39})/(start|approve|reopen|screens))?$`);

  async function handler(req, res) {
    // Parsed on its own: `//[` is not a URL, and a throw out here would stop the whole server.
    let url;
    try {
      url = new URL(req.url, 'http://x');
    } catch {
      res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' });
      return res.end('Bad request.');
    }
    try {
      // A project's model calls through the key relay. First, in every mode: the token in the request is the
      // only key (no cookies, no sign-in), and a container reaches this host under a name the laptop checks
      // below would refuse (host.docker.internal).
      if (url.pathname.startsWith('/key-relay/')) {
        const km = url.pathname.match(RELAY_ROUTE);
        if (km) return await relay.handle(req, res, km[1], km[2], url.search.slice(1));
        return json(res, url.pathname === '/key-relay/ping' ? 200 : 404, url.pathname === '/key-relay/ping' ? { ok: true } : { error: 'Not found' });
      }
      // Laptop mode: a share link is http://s-<id>.localhost:<port>/ (browsers send *.localhost here).
      if (!serverMode) {
        const sh = String(req.headers.host || '').toLowerCase().match(new RegExp(`^s-(${ID})\\.localhost(?::\\d+)?$`));
        if (sh) {
          const shared = projects[sh[1]] ?? await store.get(sh[1]);
          await endShare(shared);
          return await share.serve(req, res, sh[1], url, { on: !!projects[sh[1]]?.share?.on });
        }
      }
      // Laptop mode has no sign-in, and a run can do anything in the project: refuse other sites and rebound hosts.
      if (!serverMode && !localRequestAllowed(req)) return json(res, 403, { error: 'Open Dev Studio at http://localhost.' });
      // ...and anything that does not come from this machine's own loopback needs the secret in Dev Studio's link.
      // With the Docker driver, project containers reach this computer's loopback too (Docker Desktop's
      // host.docker.internal arrives as 127.0.0.1, with any Host header they like), so there loopback is
      // not trusted: only the key relay above takes no secret.
      if (!serverMode && !(driver.kind !== 'docker' && isLoopback(req.socket?.remoteAddress))) {
        const given = url.searchParams.get('token');
        if (req.method === 'GET' && given !== null && sameSecret(given, accessToken)) {
          url.searchParams.delete('token');
          res.writeHead(302, {
            Location: url.pathname + url.search, 'Cache-Control': 'no-store',
            'Set-Cookie': cookie(ACCESS_COOKIE, accessToken, { secure: false, sameSite: 'Lax', maxAge: 365 * 24 * 3600 }),
          });
          return res.end();
        }
        if (!sameSecret(parseCookies(req.headers.cookie)[ACCESS_COOKIE], accessToken)) {
          const where = driver.kind === 'docker'
            ? `<p>It is in the terminal where you started Dev Studio: the line that starts with http://localhost:${esc(config.port)}/?token=</p>`
            : '<p>To see the link, run this in a terminal on your computer:</p><pre>docker logs ambivo-devkit</pre><p>Open the line that starts with http://localhost:4300/?token=</p>';
          if (url.pathname.startsWith('/api/')) return json(res, 401, { error: driver.kind === 'docker' ? 'Open Dev Studio with the link it printed when it started.' : 'Open Dev Studio with its link. Run docker logs ambivo-devkit to see it.' });
          return page(res, 401, 'Open Dev Studio with its link',
            '<h2>Open Dev Studio with its link</h2><p>The first time, open Dev Studio with the link it printed when it started. '
            + `Your browser remembers it after that.</p>${where}`);
        }
      }
      if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
        // no-store: the page changes often, and a cached copy hides fixes.
        return sendPage(res, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY' }, readFileSync(join(HERE, 'public', 'index.html')));
      }
      if (url.pathname === '/healthz') return json(res, 200, { ok: true });

      if (serverMode) {
        await readSignedOut();
        // Changes must come from the Dev Studio page itself (no cross-site form posts). Two routes take no
        // cookies and carry their own key instead, so a cross-site post gains nothing there: the review agent's
        // relay (/review-llm/<one-time token>) and uploads from the Docker Dev Studio and the dev kit
        // (/api/review-upload, with the partner's Ambivo session).
        const tokenRoute = /^\/review-llm\/[A-Za-z0-9_-]{32}\/v1\//.test(url.pathname) || url.pathname === '/api/review-upload';
        if (!['GET', 'HEAD'].includes(req.method) && req.headers.origin !== publicOrigin && !tokenRoute) {
          return json(res, 403, { error: 'This request did not come from the Dev Studio page.' });
        }
        if (apply && await apply.handle(req, res, url)) return;
        if (req.method === 'GET' && url.pathname === '/auth/login') return await login(req, res, url);
        if (req.method === 'GET' && url.pathname === '/auth/callback') {
          if (!github) return page(res, 404, 'Not found', '<h2>GitHub is off on this Dev Studio.</h2>');
          return await callback(req, res, url);
        }
        // Sign in with an Ambivo account: no session needed. Same-origin only, as every POST here.
        if (req.method === 'POST' && (url.pathname === '/auth/ambivo/start' || url.pathname === '/auth/ambivo/code')) {
          let body;
          try { body = await readBody(req, 10000); } catch { return json(res, 400, { error: 'Enter your email and password.' }); }
          const wait = url.pathname === '/auth/ambivo/start' ? addressWait(req) : 0;
          if (wait) return json(res, 429, { error: `Too many sign-in tries. Wait ${wait} minutes, then try again.` });
          const [code, out, set = []] = url.pathname === '/auth/ambivo/start' ? await entryStart(body || {}) : await entryCode(req, body || {});
          return json(res, code, out, set.length ? { 'Set-Cookie': set } : {});
        }
        if (emailCode && req.method === 'POST' && (url.pathname === '/auth/email/start' || url.pathname === '/auth/email/code')) {
          let body;
          try { body = await readBody(req, 2000); } catch { return json(res, 400, { error: 'Enter your work email.' }); }
          const [code, out, set = []] = url.pathname === '/auth/email/start' ? await mailStart(req, body || {}) : await mailCode(req, body || {});
          return json(res, code, out, set.length ? { 'Set-Cookie': set } : {});
        }
        if (req.method === 'POST' && url.pathname === '/auth/logout') return await logout(req, res);
        if (req.method === 'GET' && url.pathname === '/auth/preview-check') return await previewCheck(req, res);
      }
      if (serverMode && req.method === 'POST' && PASSWORD_ROUTE.test(url.pathname)) {
        const wait = addressWait(req);
        if (wait) return json(res, 429, { error: `Too many sign-in tries. Wait ${wait} minutes, then try again.` });
      }
      // A client admin's deploy page and its calls. No Dev Studio sign-in: the link is the key.
      const dm = deploy && url.pathname.match(DEPLOY_ROUTE);
      if (dm) {
        const [, secret, act] = dm;
        if (!act && req.method === 'GET') {
          return sendPage(res, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY',
            'Referrer-Policy': 'no-referrer' }, readFileSync(join(HERE, 'public', 'deploy.html')));
        }
        let out;
        const given = parseCookies(req.headers.cookie)[DEPLOY_COOKIE] || '';
        const visit = /^[A-Za-z0-9_-]{43}$/.test(given) ? given : randomBytes(32).toString('base64url');
        if (act === 'info' && req.method === 'GET') out = await deploy.info(secret, visit);
        else if (act === 'sign-in' && req.method === 'POST') out = await deploy.signIn(secret, await readBody(req), visit);
        else if (act === 'verify' && req.method === 'POST') out = await deploy.verify(secret, await readBody(req), visit);
        else if (act === 'install' && req.method === 'POST') out = await deploy.install(secret, await readBody(req), visit);
        else if (act === 'cancel' && req.method === 'POST') out = await deploy.cancel(secret, visit);
        else out = [405, { error: 'Not allowed' }];
        res.setHeader('Referrer-Policy', 'no-referrer');
        if (act === 'sign-in' && visit !== given) res.setHeader('Set-Cookie', cookie(DEPLOY_COOKIE, visit, { secure: cookieBase.secure, sameSite: 'Strict', maxAge: 3600 }));
        return json(res, out[0], out[1]);
      }
      // The marketplace install page: reusable, for any admin on this cluster. No Dev Studio sign-in.
      // The app list and the company's installed apps: same sign-in, scope BROWSE.
      if (market && /^\/market(?:\/installed)?\/?$/.test(url.pathname) && req.method === 'GET') {
        const visit = parseCookies(req.headers.cookie)[MARKET_COOKIE] || '';
        // Signed out on the installed page: go to the list page's sign-in, which comes back here.
        if (url.pathname.startsWith('/market/installed') && !(await market.browseSignedIn(visit))) {
          res.writeHead(302, { Location: '/market?then=installed', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
          return res.end();
        }
        return sendPage(res, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY',
          'Referrer-Policy': 'no-referrer' }, withMarketFooter(readFileSync(join(HERE, 'public', 'market-list.html'), 'utf8'), marketFooterOpts));
      }
      const ma = market && url.pathname.match(/^\/market\/api\/(info|sign-in|verify|cancel|apps|installed)$/);
      if (ma) {
        const visit = parseCookies(req.headers.cookie)[MARKET_COOKIE] || '';
        const act = ma[1];
        let out;
        try {
          if (act === 'info' && req.method === 'GET') out = await market.browseInfo(visit);
          else if (act === 'apps' && req.method === 'GET') out = await market.apps(visit, url.searchParams);
          else if (act === 'installed' && req.method === 'GET') out = await market.installed(visit);
          else if (act === 'sign-in' && req.method === 'POST') out = await market.signIn(BROWSE, visit, await readBody(req, 10000));
          else if (act === 'verify' && req.method === 'POST') out = await market.verify(BROWSE, visit, await readBody(req, 10000));
          else if (act === 'cancel' && req.method === 'POST') out = await market.cancel(BROWSE, visit);
          else out = [405, { error: 'Not allowed' }];
        } catch (err) {
          if (err instanceof SyntaxError) out = [400, { error: 'The request could not be read. Reload the page and try again.' }];
          else throw err;
        }
        const headers = { 'Referrer-Policy': 'no-referrer' };
        if (out[2] && out[2] !== visit) {
          headers['Set-Cookie'] = cookie(MARKET_COOKIE, out[2], { secure: cookieBase.secure, sameSite: 'Strict', maxAge: 3600 });
        }
        return json(res, out[0], out[1], headers);
      }
      const mm = market && url.pathname.match(MARKET_ROUTE);
      if (mm) {
        const [, listingId, act] = mm;
        if (!act && req.method === 'GET') {
          return sendPage(res, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY',
            'Referrer-Policy': 'no-referrer' }, withMarketFooter(readFileSync(join(HERE, 'public', 'market.html'), 'utf8'), marketFooterOpts));
        }
        const visit = parseCookies(req.headers.cookie)[MARKET_COOKIE] || '';
        let out;
        try {
          if (act === 'info' && req.method === 'GET') out = await market.info(listingId, visit);
          else if (act === 'sign-in' && req.method === 'POST') out = await market.signIn(listingId, visit, await readBody(req, 10000));
          else if (act === 'verify' && req.method === 'POST') out = await market.verify(listingId, visit, await readBody(req, 10000));
          else if (act === 'install' && req.method === 'POST') out = await market.install(listingId, visit, await readBody(req, 50000));
          else if (act === 'cancel' && req.method === 'POST') out = await market.cancel(listingId, visit);
          else out = [405, { error: 'Not allowed' }];
        } catch (err) {
          if (err instanceof SyntaxError) out = [400, { error: 'The request could not be read. Reload the page and try again.' }];
          else throw err;
        }
        const headers = { 'Referrer-Policy': 'no-referrer' };
        if (out[2] && out[2] !== visit) {
          headers['Set-Cookie'] = cookie(MARKET_COOKIE, out[2], { secure: cookieBase.secure, sameSite: 'Strict', maxAge: 3600 });
        }
        return json(res, out[0], out[1], headers);
      }
      // The check page an app's About page links to. Public: anyone holding the app may check it.
      const vm = url.pathname.match(/^\/verify\/(AMB-[0-9A-Z]{4}-[0-9A-Z]{4})(\.json)?$/);
      if (vm && req.method === 'GET') {
        if (!vm[2]) {
          return sendPage(res, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY',
            'Referrer-Policy': 'no-referrer' }, readFileSync(join(HERE, 'public', 'verify.html')));
        }
        const sha = String(url.searchParams.get('sha256') || '');
        let r;
        try { r = await coreGet(`app_certificate/${vm[1]}${/^[0-9a-f]{64}$/i.test(sha) ? `?sha256=${sha}` : ''}`); }
        catch { return json(res, 502, { error: 'Ambivo could not be reached. Try again in a few minutes.' }); }
        if (!r.ok) {
          const notFound = r.body?.error_code === 'APP_CERTIFICATE_NOT_FOUND';
          return json(res, notFound ? 404 : 502, notFound ? { notFound: true } : { error: 'Ambivo could not check this certificate. Try again in a few minutes.' });
        }
        const { certificate, signature_valid, sha256_matches } = r.body;
        return json(res, 200, { certificate, signature_valid, sha256_matches });
      }
      // The review agent's model calls (review.mjs relay): the one-time token in the path is the only key.
      const lm = url.pathname.match(/^\/review-llm\/([A-Za-z0-9_-]{32})(\/v1\/[a-z_/]+)$/);
      if (lm && serverMode && reviews?.relay) return await reviews.relay(req, res, lm[1], lm[2]);
      // The Docker Dev Studio and the dev kit submit here with the partner's own Ambivo session (no cookies).
      const um = url.pathname.match(/^\/api\/review-upload(?:\/([0-9a-f]{24}))?$/);
      if (um && serverMode && reviews?.upload) {
        const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
        let out;
        if (!um[1] && req.method === 'POST') out = await reviews.upload(token, req, { project: url.searchParams.get('project') || '' });
        else if (um[1] && req.method === 'GET') out = await reviews.uploaded(token, um[1]);
        else if (um[1] && req.method === 'POST' && url.searchParams.get('action') === 'withdraw') {
          let body = {};
          try { body = await readBody(req, 10000); } catch { body = {}; }
          out = await reviews.uploadedWithdraw(token, um[1], body?.reason);
        } else out = [405, { error: 'Not allowed' }];
        return json(res, out[0], out[1]);
      }
      if (!url.pathname.startsWith('/api/')) {
        // A browser sent to a page that does not exist (a stray link, a GitHub redirect with a typo)
        // goes to the start page. Programs and /auth/* still get a plain 404.
        if (req.method === 'GET' && !url.pathname.startsWith('/auth/') && String(req.headers.accept || '').includes('text/html')) {
          res.writeHead(302, { Location: '/', 'Cache-Control': 'no-store' });
          return res.end();
        }
        return json(res, 404, { error: 'Not found' });
      }

      const user = currentUser(req);
      if (!user) {
        // /api/me also says which ways in this Dev Studio offers. signIn stays truthy for the page's check.
        const me = req.method === 'GET' && url.pathname === '/api/me'
          ? { signedIn: false, server: true, trialNotice: !!config.trialNotice, signIn: { github: githubSignIn, ambivo: true, ...(emailCode ? { code: true } : {}) } } : { signIn: true };
        return json(res, 401, { error: 'Sign in to continue.', sessionEnded: true, ...me, ...(apply ? { canApply: true } : {}) });
      }
      if (serverMode && !(await access.stillAllowed(user.signed, config.allowed, ambivoRules))) {
        relay.revokeUser(user.id);
        return json(res, 401, { error: `Your access to Dev Studio is paused. ${askContact}`, signIn: true, sessionEnded: true, paused: true });
      }
      renewSession(res, user);

      if (req.method === 'GET' && url.pathname === '/api/me') {
        return json(res, 200, {
          mode: serverMode ? 'server' : 'laptop', login: serverMode ? user.login : null, admin: serverMode && isAdmin(user),
          private: !!config.private,
          // Where app reviews are decided: a partner cluster's superadmin in its Tenant Admin, Ambivo's staff
          // in the Partner Program app.
          reviews: reviewsLink(),
          trialNotice: serverMode && !!config.trialNotice,
          local: driver.kind === 'local', projectsRoot: driver.kind === 'local' ? driver.root : undefined,
          claudeSignedIn: ownLogin(),
          importLinks: !!importLinks,
          ...(driver.kind === 'local' && config.checks ? { setup: { ...(setup || {}), checking: !!setupRun } } : {}),
          keyed: await keys.has(user.id), openaiKeyed: await openai.has(user.id), canPush: await canPush(), installUrl: github?.installUrl || null,
          ...(serverMode && ambivoSessions ? { ambivo: await ambivoStatus(user.id) } : {}),
        });
      }
      if (url.pathname === '/api/status') {
        if (driver.kind !== 'local' || !config.checks) return json(res, 404, { error: 'Not found' });
        if (req.method === 'POST') await checkSetup();
        else if (req.method !== 'GET') return json(res, 405, { error: 'Not allowed' });
        return json(res, 200, { ...(setup || {}), checking: !!setupRun });
      }
      if (req.method === 'GET' && url.pathname === '/api/expiry-options') return json(res, 200, expiryOptions());
      if (url.pathname === '/api/ambivo' || url.pathname.startsWith('/api/ambivo/')) {
        if (!serverMode || !ambivoSessions) return json(res, 404, { error: 'Not found' });
        if (req.method === 'POST' && url.pathname === '/api/ambivo/sign-in') {
          const [code, out] = await ambivoSignIn(user, await readBody(req));
          return json(res, code, out);
        }
        if (req.method === 'POST' && url.pathname === '/api/ambivo/verify') {
          const [code, out] = await ambivoVerify(user, await readBody(req));
          return json(res, code, out);
        }
        if (req.method === 'DELETE' && url.pathname === '/api/ambivo') return json(res, 200, { signedOut: await ambivoForget(user) });
        if (req.method === 'GET' && url.pathname === '/api/ambivo') return json(res, 200, await ambivoStatus(user.id));
        return json(res, 405, { error: 'Not allowed' });
      }
      if (url.pathname === '/api/key') {
        // One key per provider: Claude (default) or OpenAI (?provider=openai, or "provider" in the body).
        if (req.method === 'POST') {
          const body = await readBody(req);
          const provider = (body.provider || url.searchParams.get('provider')) === 'openai' ? 'openai' : 'claude';
          const problem = await saveKey(user, provider, keyFrom(provider, body));
          if (problem) return json(res, 400, { error: problem });
          return json(res, 200, { ok: true, provider });
        }
        if (req.method === 'DELETE') {
          const provider = url.searchParams.get('provider') === 'openai' ? 'openai' : 'claude';
          // A deleted key stops working at once, also for a run that is still going.
          relay.revokeUser(user.id, provider === 'openai' ? 'openai' : 'anthropic');
          return json(res, 200, { deleted: await (provider === 'openai' ? openai : keys).remove(user.id), provider });
        }
        return json(res, 405, { error: 'Not allowed' });
      }
      if (req.method === 'GET' && url.pathname === '/api/ambivo-sign-in') {
        if (serverMode) return json(res, 200, { signedIn: false, server: true });
        const s = localAmbivoSession();
        return json(res, 200, s
          ? { signedIn: true, email: s.email, until: s.expiresAt ? s.expiresAt * 1000 : undefined, command: config.loginCommand || LOGIN_COMMAND }
          : { signedIn: false, command: config.loginCommand || LOGIN_COMMAND });
      }
      if (req.method === 'GET' && url.pathname === '/api/github/repos' && localGitHub) {
        const token = await ghToken();
        if (!token) return json(res, 401, { error: `Sign in to GitHub first. Run this in a terminal on your computer: ${GITHUB_SIGN_IN}` });
        return json(res, 200, { repos: await localGitHub.listUserRepos(token), installUrl: null, local: true });
      }
      if (req.method === 'GET' && url.pathname === '/api/github/repos') {
        if (serverMode && !github) return json(res, 404, { error: 'Pushing to GitHub is off on this Dev Studio.', pushOff: true });
        if (!serverMode) return json(res, 404, { error: 'Not found' });
        const token = await userToken(user);
        if (!token) return json(res, 401, noGitHubToken(user));
        return json(res, 200, { repos: await github.listRepos(token), installUrl: github.installUrl });
      }

      if (url.pathname === '/api/projects/import' || url.pathname.startsWith('/api/projects/import/')) {
        if (req.method !== 'POST') return json(res, 405, { error: 'Not allowed' });
        const lm2 = url.pathname.match(/^\/api\/projects\/import\/link(?:\/([0-9a-f-]{1,60}))?$/);
        if (url.pathname !== '/api/projects/import' && !lm2) return json(res, 404, { error: 'Not found' });
        const [code, out] = !lm2 ? await importProject(req, url, user) : lm2[1] ? await importLinked(user, lm2[1]) : await importLink(req, user);
        return json(res, code, out);
      }
      const m = url.pathname.match(ROUTE);
      if (!m) return json(res, 404, { error: 'Not found' });
      const [, id, sub, phaseId, phaseAction] = m;
      if (phaseId && sub !== 'phases') return json(res, 404, { error: 'Not found' });

      if (!id && req.method === 'GET') {
        // Every project listed is the user's own (or, in laptop mode, the one user's), so one key check per provider covers them.
        const mine = (await store.list(user.id)).filter((p) => owns(user, p));
        const has = {
          claude: mine.some((p) => !isCodex(p)) && ((await keys.has(user.id)) || ownLogin()),
          openai: mine.some(isCodex) && await openai.has(user.id),
        };
        return json(res, 200, mine.map(({ events, ...p }) => ({ ...withExpiry(p), busy: busy.has(p.id), keyed: owns(user, p) && has[providerOf(p)] })));
      }
      if (!id && req.method === 'POST') {
        // Room for a 10 MB brief file, sent as base64 in the JSON body.
        const body = await readBody(req, Math.ceil(BRIEF_MAX * 4 / 3) + 200000);
        const name = String(body.name || '').trim().slice(0, 60);
        const description = String(body.description || '').trim().slice(0, 4000);
        // A brief file can stand in for the description.
        let brief = null;
        if (body.brief) {
          const buf = Buffer.from(String(body.brief.data || ''), 'base64');
          brief = { info: checkBrief(body.brief.name, buf), buf };
        }
        if (!name || (!description && !brief)) return json(res, 400, { error: 'Give the app a name and describe what it should do.' });
        const assistant = body.assistant === 'codex' ? 'codex' : 'claude';
        if (assistant === 'codex' && driver.kind === 'local') return json(res, 400, { error: 'Codex works in the hosted Dev Studio only. Choose Claude Code.' });
        const ends = resolveExpiry(body.expires);
        if (ends.error) return json(res, 400, { error: ends.error });
        if (notReady()) return json(res, 409, { error: notReady(), notReady: true });
        const provider = assistant === 'codex' ? 'openai' : 'claude';
        if (keyFrom(provider, body)) {
          const problem = await saveKey(user, provider, keyFrom(provider, body));
          if (problem) return json(res, 400, { error: problem });
        } else if (!(await (provider === 'openai' ? openai : keys).has(user.id)) && !(provider === 'claude' && ownLogin())) {
          return json(res, 400, { error: `Enter your ${KEY_NAME[provider]}.`, needKey: true, provider });
        }
        const newId = randomBytes(6).toString('hex');
        // With a brief file the app is built in phases, and this first conversation is phase 0.
        await store.create({ id: newId, name, created: Date.now(), owner: { id: user.id, login: user.login }, ...(assistant === 'codex' ? { assistant } : {}),
          expiresOn: ends.value, expiryPending: !!ends.value,
          ...(brief ? { phases: newPhases('working') } : {}) });
        // A token typed in for a project is laptop-only. On the server the stored, sandbox-checked
        // session is the only way in, so a page cannot hand the assistant another company's token.
        if (body.ambivoToken && !serverMode) ambivoTokens.set(newId, String(body.ambivoToken));
        emit(newId, { kind: 'user', text: description || `Build the app in the brief: ${brief.info.name}` });
        emit(newId, { kind: 'status', text: 'Setting up the project…' });
        (async () => {
          await driver.create(newId, config.image, { name });
          let briefs = [];
          if (brief) {
            const entry = await storeBrief(newId, brief.info, brief.buf);
            await update(newId, (rec) => { rec.brief = [entry]; });
            emit(newId, { kind: 'note', text: `Brief saved: ${entry.name} (${Math.max(1, Math.round(entry.size / 1024))} KB).` });
            emit(newId, { kind: 'phases' }); // the page drew the panel before the brief was stored
            briefs = [entry];
          }
          const codex = assistant === 'codex';
          await turn(newId, brief ? phase0Prompt({ description, briefs, codex })
            : codex ? codexNewAppPrompt(description)
            : 'Start a new app with the ambivo-new-app skill from the ambivo-devkit plugin. ' +
            'You are talking to a partner through a web page, not a terminal: ask your questions in plain words, ' +
            'a few at a time, then stop and wait for the answers. Create the project in /work/app.\n\n' +
            `The partner's description:\n${description}`);
        })().catch((err) => { emit(newId, { kind: 'error', text: `Could not start the project: ${err.message}` }); emit(newId, { kind: 'idle' }); });
        return json(res, 201, { id: newId });
      }
      // Read fresh, so a project changed on another server shows its latest state. While this server
      // runs the project's message, its memory is the latest, and only the record is checked.
      const p = id && await store.get(id, { refresh: !busy.has(id) });
      // Someone else's project answers exactly like a missing one.
      if (!p || !owns(user, p)) return json(res, 404, { error: 'No such project' });

      if (!sub && req.method === 'GET') {
        const { phases, phasesError, ...rest } = p;
        return json(res, 200, { ...withExpiry(rest), assistant: isCodex(p) ? 'codex' : 'claude', busy: busy.has(id), keyed: await keyed(p), share: await shareState(p), phases: phasesOut(p) });
      }
      if (sub === 'share' && driver.kind === 'local') return json(res, 404, { error: 'Share links work in the hosted Dev Studio only.' });
      if (sub === 'share' && req.method === 'POST') {
        if (busy.has(id)) return json(res, 409, { error: 'The assistant is working. Share the app when it finishes.' });
        await prepare(id);
        const refused = await aboutRefusal(id, 'Sharing');
        if (refused) return json(res, ...refused);
        const [code, out] = await makeShare(id);
        return json(res, code, out);
      }
      if (sub === 'share' && req.method === 'DELETE') return json(res, 200, await stopShare(id));
      if (sub === 'deploy') {
        if (!deploy) return json(res, 404, { error: 'Deploy works in the hosted Dev Studio only.' });
        if (req.method === 'GET') return json(res, 200, deploy.status(p));
        if (req.method === 'POST') { const [code, out] = await deploy.mint(p, user); return json(res, code, out); }
        if (req.method === 'DELETE') { const [code, out] = await deploy.revoke(p, String(url.searchParams.get('link') || '')); return json(res, code, out); }
        return json(res, 405, { error: 'Not allowed' });
      }
      if (sub === 'market') {
        if (!market) return json(res, 404, { error: 'Publishing to the marketplace works in the hosted Dev Studio only.' });
        if (req.method === 'GET') { const [code, out] = await market.status(p); return json(res, code, out); }
        if (req.method === 'POST') {
          let body;
          try { body = await readBody(req, 20000); } catch { return json(res, 400, { error: 'The text is too long. Make the description shorter.' }); }
          const [code, out] = await market.publish(p, user, body || {});
          return json(res, code, out);
        }
        return json(res, 405, { error: 'Not allowed' });
      }
      if (sub === 'jobs') { const [code, out] = await jobsRoute(id, p, req, url); return json(res, code, out); }
      if (sub === 'review') {
        if (req.method === 'GET') { const [code, out] = await reviews.forProject(p); return json(res, code, out); }
        if (req.method === 'POST' && url.searchParams.get('withdraw')) {
          if (!reviews.withdraw) return json(res, 404, { error: 'Withdraw this review in the Dev Studio that submitted it.' });
          let body = {};
          try { body = await readBody(req, 10000); } catch { body = {}; }
          const [code, out] = await reviews.withdraw(p, user, url.searchParams.get('withdraw'), body?.reason);
          return json(res, code, out);
        }
        if (req.method === 'POST') {
          await prepare(id);
          const refused = await aboutRefusal(id, 'Submitting for review');
          if (refused) return json(res, ...refused);
          // Sent again with every submission. A failure shows on the project and does not stop the review.
          if (p.expiresOn || p.expiryCore) await expiry.sync(id);
          const [code, out] = await reviews.submit(p, user);
          return json(res, code, out);
        }
        return json(res, 405, { error: 'Not allowed' });
      }
      if (sub === 'teardown' && (req.method === 'GET' || req.method === 'POST')) {
        // What the app made in the partner's Ambivo sandbox: listed (GET), or removed (POST). It runs the
        // devkit's teardown in the project's container, as the partner, in their sandbox only.
        const post = req.method === 'POST';
        const body = post ? await readBody(req) : {};
        let fingerprint = null;
        if (post) {
          // busy: an assistant turn, or another removal of this project, is running.
          if (busy.has(id)) return json(res, 409, { error: 'The assistant is working, or a removal is running. Try again when it finishes.' });
          if (typeof body.confirm !== 'string' || body.confirm.trim().toLowerCase() !== String(p.name).trim().toLowerCase()) {
            return json(res, 400, { error: `Type the app's name, ${p.name}, to confirm.` });
          }
          // The fingerprint of the list the partner saw. The teardown removes only that list, or nothing.
          fingerprint = typeof body.fingerprint === 'string' && /^[a-f0-9]{64}$/.test(body.fingerprint) ? body.fingerprint : null;
          if (!fingerprint) return json(res, 400, { error: 'Look at the list of what goes before deleting.' });
          busy.add(id);
        }
        try {
          await prepare(id);
          const amb = await ambivoEnv(id, p);
          if (!amb || amb === 'ended') return json(res, 409, { error: 'Sign in to your Ambivo sandbox first. The teardown runs as you, in your sandbox only.', ambivoSignIn: true });
          // --expect: the teardown looks again and refuses (PLAN_CHANGED) when the list is not the one shown.
          const argv = ['node', `${PLUGIN}/mcp/ambivo-mcp.mjs`, 'teardown', '/work/app', ...(post ? ['--yes', `--expect=${fingerprint}`] : [])];
          const r = await runIn(id, argv, amb);
          let out = null;
          try { out = JSON.parse(r.out); } catch { /* an error, below */ }
          if (r.code !== 0 || !out) {
            if (/\[PLAN_CHANGED\]/.test(String(r.err))) return json(res, 409, { error: 'The list changed. Look at it again before deleting.', planChanged: true });
            // The CLI prints "Error: <message>", or "<message> [CODE]" for an Ambivo refusal.
            const line = String(r.err).split('\n').map((x) => x.trim()).find(Boolean) || '';
            const why = ((line.match(/Error: (.+)/) || [])[1] || line).replace(/\s*\[[A-Z0-9_]+\]$/, '') || 'The teardown did not run.';
            return json(res, 409, { error: why });
          }
          if (post) {
            const deleted = Array.isArray(out.deleted) ? out.deleted : [], failed = Array.isArray(out.failed) ? out.failed : [];
            const problems = Array.isArray(out.lookup_problems) ? out.lookup_problems.length : 0;
            const objs = deleted.filter((d) => d.entity === 'custom_object').length, recs = deleted.length - objs;
            log(`project ${id}: sandbox teardown: ${objs} objects, ${recs} records, ${failed.length} failed, ${problems} lookup problems`);
            const kept = out.kept?.length ? ` ${out.kept.length} were kept. The list says why.` : '';
            emit(id, { kind: 'note', text: `Removed from your sandbox: ${objs} custom objects with their records and files, and ${recs} other records.${kept}` +
              `${failed.length ? ` ${failed.length} could not be removed.` : ''}${problems ? ` ${problems} lookups failed, so some records were not checked.` : ''}` });
          }
          return json(res, 200, out);
        } finally {
          if (post) {
            busy.delete(id);
            touch(id);
            // Messages sent during a removal are not run: the page deletes the app next, and a run would
            // be paid for and then cut off. Say so, so nobody waits for an answer.
            const waiting = queued.get(id);
            queued.delete(id);
            if (waiting?.length) emit(id, { kind: 'note', text: `${waiting.length === 1 ? 'The message' : `The ${waiting.length} messages`} sent during the removal ${waiting.length === 1 ? 'was' : 'were'} not sent to the assistant.` });
            emit(id, { kind: 'idle' });
          }
        }
      }
      if (sub === 'guide' && req.method === 'POST') {
        if (busy.has(id)) return json(res, 409, { error: 'The assistant is working. Write the guide when it finishes.' });
        busy.add(id);
        let handed = false;
        try {
        if (!(await keyed(p))) return json(res, 428, { error: `Enter your ${keyName(p)} to continue.`, needKey: true, provider: providerOf(p) });
        await prepare(id);
        if (!(await driver.sh(id, 'test -f /work/app/package.json').then(() => true, () => false))) {
          return json(res, 409, { error: 'There is no app yet. Build it first, then write its guide.' });
        }
        // Each guide is written from scratch, in its own conversation.
        await update(id, (rec) => { rec.guide = { cost: rec.guide?.cost ?? 0 }; });
        emit(id, { kind: 'user', text: 'Write the user guide.' });
        turn(id, isCodex(p) ? GUIDE_PROMPT_CODEX : GUIDE_PROMPT, { side: 'guide' });
        handed = true;   // turn() releases it when the run ends
        return json(res, 202, { ok: true });
        } finally { if (!handed) busy.delete(id); }
      }
      if (sub === 'guide' && req.method === 'GET') {
        await prepare(id);
        const image = url.searchParams.get('image');
        if (image !== null) {
          if (!SHOT_NAME.test(image)) return json(res, 404, { error: 'There is no such picture.' });
          const png = await driver.readFile(id, `${GUIDE_DIR}/images/${image}`).catch(() => null);
          if (!png) return json(res, 404, { error: 'There is no such picture.' });
          res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'private, max-age=60', 'X-Content-Type-Options': 'nosniff' });
          return res.end(png);
        }
        const text = await readText(id, `${GUIDE_DIR}/USER_GUIDE.md`);
        const out = await driver.sh(id, `ls -1 '${GUIDE_DIR}/images' 2>/dev/null || true`).then((o) => o.stdout, () => '');
        const images = String(out).split('\n').map((x) => x.trim()).filter((x) => SHOT_NAME.test(x)).sort();
        return json(res, 200, { text, images, cost: p.guide?.cost ?? 0 });
      }
      if (sub === 'settings' && req.method === 'PUT') {
        const body = await readBody(req);
        const budget = body.phaseBudget === null || body.phaseBudget === '' || body.phaseBudget === undefined ? null : Number(body.phaseBudget);
        if (budget !== null && !(Number.isFinite(budget) && budget >= 1 && budget <= 1000)) return json(res, 400, { error: 'Enter a limit from $1 to $1000, or leave it empty for no limit.' });
        const model = String(body.model ?? '');
        if (!MODELS.includes(model)) return json(res, 400, { error: 'Choose one of the listed models.' });
        await update(id, (rec) => { rec.limits = { phaseBudget: budget, model }; });
        return json(res, 200, { limits: projects[id].limits });
      }
      if (sub === 'installable' && req.method === 'GET') {
        await prepare(id);
        return json(res, 200, await installableState(driver, id));
      }
      if (sub === 'installable' && req.method === 'PUT') {
        let body;
        try { body = await readBody(req, 600_000); } catch { return json(res, 400, { error: 'The app icons are too large.' }); }
        if (typeof body?.on !== 'boolean') return json(res, 400, { error: 'Choose on or off.' });
        if (busy.has(id)) return json(res, 409, { error: 'The assistant is working. Change this when it finishes.' });
        // Held while the files change, so a message sent meanwhile waits instead of editing the same page.
        busy.add(id);
        try {
          await prepare(id);
          const [code, out] = await setInstallable({ driver, id, name: p.name, on: body.on, icons: body.icons });
          // Saved now, like a brief: another server must not restore the files as they were before.
          if (code === 200 && files) files.save(id).catch((err) => log(`project ${id}: saving files: ${err.message}`));
          return json(res, code, out);
        } finally {
          busy.delete(id);
          touch(id);
          const waiting = queued.get(id);
          queued.delete(id);
          if (waiting?.length && !(projects[id].phases && !projects[id].phases.active)) turn(id, portPrompt(projects[id], waiting.join('\n\n')));
          else emit(id, { kind: 'idle' });
        }
      }
      if (sub === 'expiry' && req.method === 'GET') {
        // What Ambivo holds, read into the project. Nothing is written to Ambivo.
        await expiry.refresh(id, { start: url.searchParams.get('start') === '1' }).catch((err) => log(`project ${id}: reading the expiry date: ${err.message}`));
        await endShare(projects[id]);
        const read = projects[id];
        return json(res, 200, { expiresOn: read.expiresOn ?? null, expiry: expiryView(read), share: await shareState(read) });
      }
      if (sub === 'expiry' && req.method === 'PUT') {
        const body = await readBody(req, 1000);
        // A body without the choice must not clear a date.
        if (!body || body.expires === undefined || body.expires === '') return json(res, 400, { error: 'Choose when the app expires.' });
        const ends = resolveExpiry(body.expires);
        if (ends.error) return json(res, 400, { error: ends.error });
        const before = await freshProject(id);
        // "Never" over a project that never had a date is not a removal. Ambivo may hold a date the builder has
        // not seen (an imported app, or Ambivo did not answer when the dialog opened), so it is read instead.
        if (!ends.value && !before.expiresOn && !before.expiryPending && !before.expiryCore?.mayHold) {
          await expiry.refresh(id, { start: true }).catch((err) => log(`project ${id}: reading the expiry date: ${err.message}`));
          await endShare(projects[id]);
        } else {
          await update(id, (rec) => { rec.expiresOn = ends.value; rec.expiryPending = true; if (rec.expiryCore) rec.expiryCore.problem = null; });
          await endShare(projects[id]);
          // Sent now when the app is registered; review, deploy links and publishing send it again.
          await expiry.sync(id);
        }
        const saved = projects[id];
        return json(res, 200, { expiresOn: saved.expiresOn ?? null, expiry: expiryView(saved), share: await shareState(saved) });
      }
      if (sub === 'datamodel' && req.method === 'GET') {
        // The files are read in the container; a project stopped while idle is started first.
        await prepare(id);
        const objectsText = await readText(id, OBJECTS_FILE);
        // Keep the card's object count in step with what the data model view shows.
        const summary = objectsSummaryFromText(objectsText);
        update(id, (rec) => { if (summary) rec.objectsSummary = summary; else delete rec.objectsSummary; });
        return json(res, 200, dataModelView(objectsText, await readText(id, MODEL_DOC)));
      }
      if (sub === 'brief' && req.method === 'GET') return json(res, 200, { files: p.brief ?? [] });
      if (sub === 'brief' && req.method === 'POST') {
        // The file itself is the body; its name is in ?name=.
        if (busy.has(id)) return json(res, 409, { error: 'The assistant is working. Add the file when it finishes.' });
        const entry = await addBrief(id, url.searchParams.get('name'), await readRaw(req, BRIEF_MAX));
        return json(res, 201, { file: entry, files: projects[id].brief });
      }
      if (sub === 'phases' && !phaseId && req.method === 'GET') return json(res, 200, phasesOut(p));
      if (sub === 'phases' && phaseId && phaseAction === 'screens' && req.method === 'GET') {
        // The phase's screenshots, taken by the assistant with ambivo-screenshot.mjs before its handoff note.
        if (!PHASE_ID.test(phaseId)) return json(res, 404, { error: 'There is no such phase in the plan.' });
        await prepare(id);
        const file = url.searchParams.get('file');
        if (file === null) return json(res, 200, { files: await listShots(id, phaseId) });
        if (!SHOT_NAME.test(file)) return json(res, 404, { error: 'There is no such screenshot.' });
        const png = await driver.readFile(id, `${shotsDir(phaseId)}/${file}`).catch(() => null);
        if (!png) return json(res, 404, { error: 'There is no such screenshot.' });
        res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'private, max-age=60', 'X-Content-Type-Options': 'nosniff' });
        return res.end(png);
      }
      // An app imported before Dev Studio carried phase status: mark the phases it brought built.
      // Only while no phase after phase 0 has started, so nothing built here is overwritten.
      if (sub === 'phases' && !phaseId && req.method === 'POST' && url.searchParams.get('from') === 'import') {
        if (!p.imported) return json(res, 409, { error: 'This app was not imported.' });
        if (!p.phases) return json(res, 409, { error: 'This app is not built in phases.' });
        if (busy.has(id)) return json(res, 409, { error: 'The assistant is working. Try again when it finishes.' });
        if (p.phases.list.some((x) => x.id !== PHASE0.id && x.status !== 'not_started')) {
          return json(res, 409, { error: 'A phase has already started here, so the plan stays as it is.' });
        }
        await prepare(id);
        const text = await readText(id, PHASES_FILE);
        let parsed;
        try { parsed = parsePhases(text ?? ''); } catch (err) { if (err instanceof PhasesError) return json(res, 409, { error: err.message }); throw err; }
        const notes = new Set();
        for (const ph of parsed) if ((await readText(id, handoffFile(ph.id))) !== null) notes.add(ph.id);
        const state = importedPhases(parsed, (pid) => notes.has(pid));
        await update(id, (rec) => {
          const p0 = rec.phases.list[0];
          // Phase 0 keeps what was spent in it here.
          for (const k of ['session', 'codexThread', 'codexUsage', 'cost', 'tokens', 'started']) if (p0[k] !== undefined) state.list[0][k] = p0[k];
          rec.phases = state;
          rec.phasesError = null;
        });
        const done = state.list.filter((x) => x.status === 'approved').length;
        log(`project ${id}: imported plan applied, ${done} of ${state.list.length} phases already built`);
        emit(id, { kind: 'phases', phase: null });
        return json(res, 200, phasesOut(projects[id]));
      }
      if (sub === 'phases' && phaseId && req.method === 'POST') {
        if (!p.phases) return json(res, 409, { error: 'This app is not built in phases.' });
        if (busy.has(id)) return json(res, 409, { error: 'The assistant is working. Try again when it finishes.' });
        if (!PHASE_ID.test(phaseId)) return json(res, 404, { error: 'There is no such phase in the plan.' });
        busy.add(id);
        let handed = false;
        try {
          if (phaseAction === 'start' && !(await keyed(p))) return json(res, 428, { error: `Enter your ${keyName(p)} to continue.`, needKey: true, provider: providerOf(p) });
          const [code, out] = phaseAction === 'start' ? await startPhase(p, phaseId)
            : phaseAction === 'approve' ? await approvePhase(p, phaseId) : await reopenPhase(p, phaseId);
          handed = phaseAction === 'start' && code === 202;   // turn() releases it when the run ends
          return json(res, code, out);
        } finally { if (!handed) busy.delete(id); }
      }
      if (sub === 'events' && req.method === 'GET') {
        const history = [...p.events];
        const isKeyed = await keyed(p);
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
        for (const ev of history) res.write(`data: ${JSON.stringify(ev)}\n\n`);
        // End of history: the page sets its controls from the live state, not from replayed events.
        res.write(`data: ${JSON.stringify({ kind: 'sync', busy: busy.has(id), keyed: isKeyed })}\n\n`);
        if (!listeners.has(id)) listeners.set(id, new Set());
        listeners.get(id).add(res);
        // A comment line now and then: the load balancer closes a connection idle for 60 s.
        const ping = setInterval(() => res.write(': ping\n\n'), keepAliveMs);
        ping.unref?.();
        res.on('close', () => clearInterval(ping));
        req.on('close', () => listeners.get(id)?.delete(res));
        return;
      }
      if (sub === 'keys' && req.method === 'POST') {
        const body = await readBody(req);
        const problem = await saveKey(user, providerOf(p), keyFrom(providerOf(p), body));
        if (problem) return json(res, 400, { error: problem });
        if (body.ambivoToken && !serverMode) ambivoTokens.set(id, String(body.ambivoToken));
        return json(res, 200, { ok: true });
      }
      if (sub === 'messages' && req.method === 'POST') {
        if (notReady()) return json(res, 409, { error: notReady(), notReady: true });
        // Ask for the key BEFORE taking the message, so nothing is lost and nothing half-runs.
        if (!(await keyed(p))) return json(res, 428, { error: `Enter your ${keyName(p)} to continue.`, needKey: true, provider: providerOf(p) });
        // A phased app talks inside the phase in progress. Between phases there is no conversation to continue.
        if (p.phases && !p.phases.active) return json(res, 409, { error: 'No phase is in progress. Start the next phase, or reopen one, to talk to the assistant.', noPhase: true });
        const text = String((await readBody(req)).text || '').trim().slice(0, 8000);
        if (!text) return json(res, 400, { error: 'Type a message first.' });
        if (busy.has(id)) {
          // The assistant is working: keep the message and send it when this run ends.
          const q = queued.get(id) || [];
          if (q.length >= QUEUE_MAX) return json(res, 409, { error: `${QUEUE_MAX} messages are already waiting. Wait for the assistant to finish.` });
          q.push(text); queued.set(id, q);
          emit(id, { kind: 'user', text, queued: true });
          emit(id, { kind: 'note', text: 'The assistant is working. Your message goes to it when it finishes.' });
          return json(res, 202, { ok: true, queued: true, waiting: q.length });
        }
        emit(id, { kind: 'user', text });
        turn(id, portPrompt(p, text));
        return json(res, 202, { ok: true });
      }
      if (sub === 'download' && req.method === 'GET') {
        await prepare(id);   // stopped while idle, or on a server that has not run this project yet
        const fileName = p.name.replace(/[^a-z0-9-]+/gi, '-');
        if (url.searchParams.get('for') === 'client') {
          // The developer's own copy is theirs to back up; a copy for a client carries the About page.
          const refused = await aboutRefusal(id, 'The download for a client');
          if (refused) return json(res, ...refused);
          // For a client: the same files without the developer ones (AGENTS.md, tools/, the brief, the dev
          // relay, the dev kit's package.json scripts). Filtered and zipped here; the project is untouched.
          const x = EXPORT_EXCLUDES.map((e) => `--exclude='${e}'`).join(' ');
          const child = driver.exec(id, ['sh', '-c', `cd /work && exec tar --format=pax -cf - ${x} .`], { interactive: false });
          const zip = zipFiles(clientFiles(parseTar(await readAll(child.stdout, 60 << 20))));
          res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': zip.length, 'Content-Disposition': `attachment; filename="${fileName}-client.zip"` });
          return res.end(zip);
        }
        res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="${fileName}.zip"` });
        driver.exportZip(id).stdout.pipe(res);
        return;
      }
      if (sub === 'push' && req.method === 'POST') {
        if (serverMode && !github) return json(res, 404, { error: 'Pushing to GitHub is off on this Dev Studio.', pushOff: true });
        if (!serverMode && !localGitHub) return json(res, 404, { error: 'Not found' });
        if (busy.has(id)) return json(res, 409, { error: 'The assistant is working. Push when it finishes.' });
        await prepare(id);
        const refused = await aboutRefusal(id, 'Pushing to GitHub');
        if (refused) return json(res, ...refused);
        const body = await readBody(req);
        try {
          const [code, out] = await push(p, user, body.repo);
          return json(res, code, out);
        } catch (err) {
          log(`push ${id}: ${err.message}`);
          return json(res, err.status === 409 ? 409 : 502, { error: err.status === 409 ? err.message : `The push did not work. ${err.message}` });
        }
      }
      if (sub === 'preview' && req.method === 'POST') {
        const r = await startPreview(id);
        return json(res, r.url ? 200 : 409, r);
      }
      // The Preview link opens this in a new tab: start the app, then send the tab to it.
      if (sub === 'preview' && req.method === 'GET') {
        const r = await startPreview(id);
        if (r.url) { res.writeHead(302, { Location: r.url, 'Cache-Control': 'no-store' }); return res.end(); }
        return page(res, 200, 'Preview', `<h2>The preview did not start</h2><p>${esc(r.error)}</p>${r.log ? `<pre style="white-space:pre-wrap">${esc(r.log)}</pre>` : ''}
<p>Close this tab and try again, or ask the assistant to fix it.</p>`);
      }
      if (!sub && req.method === 'DELETE') {
        // Removing the container mid-run would cut off a run the partner is paying for.
        if (busy.has(id)) return json(res, 409, { error: 'The assistant is working, or a removal is running. Delete the app when it finishes.' });
        // Its marketplace listing goes first: a refusal (not signed in to Ambivo) keeps the app, to try again.
        let published = [];
        if (market) {
          const [code, out] = await market.forgetApp(p);
          if (code !== 200) return json(res, code, out);
          published = out.codeShas || [];
        }
        const links = deploy ? await deploy.forgetApp(p) : 0;
        const reviewCopies = await forgetReviewCopies(p, published);
        log(`project ${id}: deleted with ${links} deploy link(s) and ${reviewCopies} review copy(ies)`);
        await driver.remove(id);
        await share.remove(id);
        await store.remove(id);
        if (files) await files.remove(id);
        ambivoTokens.delete(id);
        previewOk.delete(id);
        relay.revokeProject(id);
        relayReached.delete(id);
        return json(res, 200, { deleted: id });
      }
      return json(res, 405, { error: 'Not allowed' });
    } catch (err) {
      if ((err instanceof BriefError || err instanceof ImportError) && !res.headersSent) return json(res, err.status, { error: err.message });
      log(`error ${req.method} ${url.pathname.replace(/^\/(deploy|review-llm)\/[^/]+/, '/$1/...')}: ${err.message}`);
      if (res.headersSent) return res.end();
      return json(res, 500, { error: err.message });
    }
  }

  return { handler, projects, store, shares: share, importLinks, busy, previewOk, stopIdle, lastActive, restoreShares, expireShares, partnerSource, accessToken };
}
