#!/usr/bin/env node
// Copyright (c) 2026 Ambivo, Inc. Licensed under the Ambivo Developer Kit License. See LICENSE.
// Take a screenshot of a page of the running app, so the assistant can look at what it built.
//
//   node ambivo-screenshot.mjs /samples                 desktop width (1280), saved under .ambivo/screens/
//   node ambivo-screenshot.mjs /samples --phone         phone width (390)
//   node ambivo-screenshot.mjs /samples --out a.png --wait 3000 --url http://localhost:4200
//   node ambivo-screenshot.mjs /samples --phase intake  saved under .ambivo/screens/intake/ for the phase's handoff
//
// The app must be running (`npm start`, or Dev Studio's preview) on --url. Pages behind sign-in: with
// AMBIVO_TOKEN set (the sandbox session), the page is signed in through the starter's development-only
// hook `__ambivoDevSignIn`, then the route is opened inside the app. The session lives in memory only, so
// a reload would sign out again. Uses Chromium's DevTools protocol; no npm packages.
//
// After saving, the page is checked for what a build does not show.
//   "Faults found": certain problems (sideways scroll on a phone, a script error, a failed request, a blank
//     page). Exit code 2. The screenshot is saved either way.
//   "Look at these": guesses that may be correct screens. Exit code 0.
//   "Not checked": the screen asked for was not reached or was still loading. Exit code 0.
// Mark a part that scrolls sideways on purpose with the attribute data-ambivo-scroll-ok.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fail = (message) => { console.error(message); process.exit(1); };
// The sandbox session is only ever given to an app running on this computer.
const onThisComputer = (url) => {
  try {
    const h = new URL(url).hostname;
    return h === 'localhost' || h.endsWith('.localhost') || h === '[::1]' || /^127(\.\d{1,3}){3}$/.test(h) || h === '0.0.0.0';
  } catch { return false; }
};

// Runs in the page. `faults` are certain, `notes` are for a person to judge.
const PAGE_CHECK = (phone) => {
  const faults = [], notes = [];
  const root = document.documentElement;
  const shown = (el) => el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && el.getBoundingClientRect().width > 1;
  const label = (el) => el.tagName.toLowerCase() + (typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\s+/)[0] : '');
  const allowed = (el) => el.closest('[data-ambivo-scroll-ok], pre, mat-chip-listbox, mat-chip-set, mat-tab-header');
  const app = document.querySelector('app-root') || document.body;
  if (!app.innerText.trim() && !app.querySelector('img, svg, canvas, input')) faults.push('The page is blank.');
  if (phone) {
    // clientWidth, because on a phone innerWidth grows to fit whatever is too wide.
    const wide = root.scrollWidth - root.clientWidth;
    if (wide > 1) faults.push(`The page scrolls sideways by ${wide}px.`);
    for (const el of document.querySelectorAll('body *')) {
      if (!shown(el) || allowed(el)) continue;
      const style = getComputedStyle(el);
      const extra = el.scrollWidth - el.clientWidth;
      if (extra > 4 && /auto|scroll/.test(style.overflowX)) faults.push(`${label(el)} scrolls sideways by ${extra}px. Fit it to the screen.`);
      // Cut off with no way to reach it. An ellipsis is a choice, so text that asks for one is left alone.
      else if (extra > 4 && /hidden|clip/.test(style.overflowX) && style.textOverflow !== 'ellipsis' &&
        [...el.querySelectorAll('td, th, button, input, p, li')].some((c) => shown(c) && c.getBoundingClientRect().right > el.getBoundingClientRect().right + 4)) {
        faults.push(`${label(el)} cuts off ${extra}px on the right.`);
      }
    }
  }
  const text = [document.body.innerText, ...[...document.querySelectorAll('input, textarea')].filter(shown).map((e) => e.value)].join('\n');
  for (const [word, re] of [['undefined', /(^|[:\s$])undefined([\s,.]|$)/i], ['null', /(^|[:$]\s*)null$/i], ['NaN', /\bNaN\b/], ['[object Object]', /\[object Object\]/i], ['Invalid Date', /Invalid Date/i]]) {
    const line = text.split(/[\n\t]/).find((l) => re.test(l.trim()));
    if (line) notes.push(`"${word}" shows on screen: ${line.trim().slice(0, 100)}`);
  }
  for (const table of document.querySelectorAll('table, [role=table], [role=grid]')) {
    const cellsOf = (r) => [...r.querySelectorAll(':scope > td, :scope > th, :scope > [role=cell], :scope > [role=gridcell], :scope > [role=columnheader]')];
    const all = [...table.querySelectorAll('tr, [role=row]')].filter(shown);
    const head = all.find((r) => !r.querySelector('td, [role=cell], [role=gridcell]'));
    const rows = all.filter((r) => r !== head).map(cellsOf);
    if (rows.length < 2) continue;
    rows[0].forEach((_, i) => {
      const column = rows.map((c) => c[i]).filter((c) => c && shown(c));
      const blank = (c) => /^(|-|\u2013|\u2014|unknown|n\/a)$/i.test(c.innerText.trim()) && !c.querySelector('*:not(span, div)');
      const name = head && cellsOf(head)[i]?.innerText.trim();
      if (column.length > 1 && column.every(blank)) notes.push(`The column "${name || i + 1}" is empty in all ${column.length} rows.`);
    });
  }
  for (const el of document.querySelectorAll('[role=alert], mat-error, mat-snack-bar-container')) {
    if (shown(el) && el.innerText.trim()) notes.push(`A message shows: ${el.innerText.trim().slice(0, 150)}`);
  }
  return { faults: [...new Set(faults)], notes: [...new Set(notes)] };
};
const args = process.argv.slice(2);
const opt = (name, dflt) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : dflt; };
const route = args.find((a, i) => !a.startsWith('--') && !['--out', '--wait', '--url', '--phase'].includes(args[i - 1])) || '/';
const phone = args.includes('--phone');
const base = (opt('--url', 'http://localhost:4200')).replace(/\/$/, '');
const waitMs = Number(opt('--wait', 2500));
const width = phone ? 390 : 1280, height = phone ? 844 : 900;
// Screenshots go in the app's folder (the one with package.json): here, or ./app (Dev Studio runs in /work).
const appDir = existsSync('package.json') ? '.' : existsSync(join('app', 'package.json')) ? 'app' : '.';
const phase = opt('--phase', '');
if (phase && !/^[a-z][a-z0-9-]{0,39}$/.test(phase)) fail('--phase takes a phase id from docs/PHASES.md, such as intake.');
const shotName = `${route.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '') || 'home'}${phone ? '-phone' : ''}.png`;
const out = opt('--out', join(appDir, '.ambivo', 'screens', ...(phase ? [phase] : []), shotName));

const BROWSERS = ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'];
const browser = process.env.CHROMIUM || BROWSERS.find((b) => existsSync(b));
if (!browser) fail('No Chromium found. Set CHROMIUM to the browser to use.');

// The app answers?
try { await fetch(base, { signal: AbortSignal.timeout(5000) }); }
catch { fail(`The app is not running at ${base}. Start it first (npm start, in the background), then try again.`); }

const port = 9300 + Math.floor(Math.random() * 500);
const profile = mkdtempSync(join(tmpdir(), 'ambivo-shot-'));
const proxy = process.env.HTTPS_PROXY || process.env.https_proxy || '';
const chrome = spawn(browser, [
  '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--hide-scrollbars',
  '--no-first-run', '--no-default-browser-check', `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`,
  // The app on localhost is reached directly; everything else (fonts, the API) through the egress proxy.
  ...(proxy ? [`--proxy-server=${proxy}`, '--proxy-bypass-list=localhost;127.0.0.1;[::1]'] : []),
  `--window-size=${width},${height}`, 'about:blank',
], { stdio: 'ignore' });
// Chromium may still be writing its profile as it dies; a leftover temp folder is not an error.
const stop = () => { try { chrome.kill('SIGKILL'); } catch { /* gone */ } try { rmSync(profile, { recursive: true, force: true, maxRetries: 3 }); } catch { /* left in tmp */ } };
process.on('exit', stop);

let target;
for (let i = 0; i < 50 && !target; i++) {
  await sleep(200);
  try { target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === 'page'); } catch { /* starting */ }
}
if (!target) fail('Chromium did not start.');

const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('could not reach Chromium')); });
let seq = 0;
const waiting = new Map();
// Errors the page logs and requests that fail, collected while the screen loads.
const faults = [];
const pending = new Map();
let lastTraffic = Date.now();
const onEvent = (d) => {
  const p = d.params;
  if (d.method === 'Runtime.exceptionThrown') faults.push(`Script error: ${(p.exceptionDetails.exception?.description || p.exceptionDetails.text).split('\n')[0].slice(0, 200)}`);
  if (d.method === 'Runtime.consoleAPICalled' && p.type === 'error') faults.push(`Console error: ${p.args.map((a) => a.value ?? a.description ?? '').join(' ').split('\n')[0].slice(0, 200)}`);
  if (d.method === 'Network.requestWillBeSent') { pending.set(p.requestId, p.request.url); lastTraffic = Date.now(); }
  if (d.method === 'Network.loadingFinished') { pending.delete(p.requestId); lastTraffic = Date.now(); }
  if (d.method === 'Network.loadingFailed') {
    const url = pending.get(p.requestId);
    pending.delete(p.requestId);
    lastTraffic = Date.now();
    if (url && !p.canceled) faults.push(`Request failed (${p.errorText}): ${new URL(url).pathname}`);
  }
  if (d.method === 'Network.responseReceived' && p.response.status >= 400) {
    const u = new URL(p.response.url);
    if (u.pathname !== '/favicon.ico') faults.push(`Request failed with ${p.response.status}: ${u.pathname}`);
  }
  // A dialog stops the page until it is closed.
  if (d.method === 'Page.javascriptDialogOpening') {
    faults.push(`The page opens a browser dialog: ${p.message.slice(0, 100)}`);
    cdp('Page.handleJavaScriptDialog', { accept: false }).catch(() => {});
  }
};
ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && waiting.has(d.id)) { waiting.get(d.id)(d); waiting.delete(d.id); } else if (d.method) onEvent(d); };
const cdp = (method, params = {}) => new Promise((res, rej) => {
  const id = ++seq;
  waiting.set(id, (d) => (d.error ? rej(new Error(`${method}: ${d.error.message}`)) : res(d.result)));
  ws.send(JSON.stringify({ id, method, params }));
});
const run = async (expression) => {
  const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
};

await cdp('Page.enable');
await cdp('Runtime.enable');
await cdp('Network.enable');
await cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: phone });
await cdp('Page.navigate', { url: `${base}/` });
await sleep(waitMs);

let signedIn = false;
// Where the page ended up counts, so a redirect away from this computer gets no session.
const local = process.env.AMBIVO_TOKEN ? onThisComputer(base) && onThisComputer(await run('location.href')) : false;
if (process.env.AMBIVO_TOKEN && !local) {
  console.error('Not signed in: AMBIVO_TOKEN is only used for an app running on this computer (localhost).');
} else if (process.env.AMBIVO_TOKEN) {
  const hasHook = await run('typeof globalThis.__ambivoDevSignIn === "function"');
  if (hasHook) {
    try { await run(`globalThis.__ambivoDevSignIn(${JSON.stringify(process.env.AMBIVO_TOKEN)})`); signedIn = true; }
    catch (err) { console.error(`Signing in did not work: ${err.message}`); }
  } else {
    console.error('This app has no development sign-in hook (__ambivoDevSignIn), so pages behind sign-in show the sign-in page. ' +
      'The ambivo-angular-app skill, "Checking your screens", has the few lines to add.');
  }
}
// Refused requests from before sign-in belong to the first page. Script errors are kept: they break every screen.
if (route !== '/') faults.splice(0, faults.length, ...faults.filter((f) => !f.startsWith('Request failed')));
// Open the route inside the app: Angular's router follows popstate. A reload would lose the session.
await run(`history.pushState({}, '', ${JSON.stringify(route)}); dispatchEvent(new PopStateEvent('popstate', { state: {} })); true`);
await sleep(waitMs);
// Then until the network has been quiet for a second and no spinner shows, for 15 seconds more at most.
const busy = async () => Date.now() - lastTraffic < 1000 ||
  run("[...document.querySelectorAll('mat-spinner, mat-progress-spinner, mat-progress-bar[mode=indeterminate]')].some((e) => e.checkVisibility())");
let loading = true;
for (let i = 0; i < 60 && (loading = await busy()); i++) await sleep(250);

const landed = await run('location.pathname + location.search');
const shot = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true,
  clip: { x: 0, y: 0, width, height: Math.min(4000, await run('Math.max(document.documentElement.scrollHeight, innerHeight)')), scale: 1 } });
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, Buffer.from(shot.data, 'base64'));
console.log(`Saved ${out} (${width} wide${signedIn ? ', signed in' : ''}). Page: ${landed}${landed !== route ? ` (asked for ${route})` : ''}`);
const seen = await run(`(${PAGE_CHECK})(${phone})`);
const certain = [...seen.faults, ...new Set(faults)];
const notes = seen.notes;
const path = (r) => new URL(r, base).pathname.replace(/\/$/, '') || '/';
let unchecked = loading ? 'The screen was still loading. Take it again with a longer --wait.' : '';
if (path(landed) !== path(route)) {
  if (path(landed) === '/sign-in') {
    unchecked = signedIn || process.env.AMBIVO_TOKEN
      ? `The app went to sign-in instead of ${route}. The sandbox session may have ended.`
      : `Not signed in, so ${route} was not checked. Set AMBIVO_TOKEN and take it again.`;
  } else notes.unshift(`The app opened ${landed} when asked for ${route}.`);
}
const list = (title, items) => items.length && console.log(`${title} (${items.length}):\n${items.map((p) => `- ${p}`).join('\n')}`);
list('Faults found', certain);
list('Look at these', notes);
if (unchecked) console.log(`Not checked: ${unchecked}`);
else if (!certain.length) console.log('No faults found by the automatic checks.');
ws.close();
process.exit(certain.length ? 2 : 0);
