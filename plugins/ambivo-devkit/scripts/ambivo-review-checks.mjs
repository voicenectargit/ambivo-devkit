#!/usr/bin/env node
// Copyright (c) 2026 Ambivo, Inc. Licensed under the Ambivo Developer Kit License. See LICENSE.
// The fixed checks of an app review: no AI, nothing from the app is run.
//
//   node ambivo-review-checks.mjs <app dir>      prints {"checks": [...], "findings": [...]} as JSON
//
// Dev Studio runs this from Ambivo's own read-only copy of the dev kit (/opt/ambivo-devkit), in a fresh
// container holding a frozen copy of the submitted app. The build runs afterwards, separately, and only
// when the "packages" check passed. Checks:
//   rules       ambivo-check.mjs (Ambivo's coding rules, the About page, the install step, app jobs)
//   secrets     keys, tokens and passwords written into the code
//   packages    every dependency is one the starter has, or on review/allowed-packages.json
//   hosts       every outside address the code names is Ambivo's, or declared in src/install/app-jobs.json
//   routes      every Ambivo API route the code names is in Ambivo's API description, and not retired
//   patterns    eval, code built from strings, hidden code, tokens in browser storage, mining libraries
//   files       nothing executable, no archives, no huge files; lists images for the content review
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative, dirname, extname, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { allowedPackages, expectedPackages, samePackages } from './ambivo-allowed.mjs';
import { spans, blank, kindOf } from './ambivo-source.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const KIT = join(HERE, '..');
const root = process.argv[2];
if (!root || !existsSync(root)) { console.error('usage: ambivo-review-checks.mjs <app dir>'); process.exit(2); }

const checks = [];
const findings = [];
const check = (id, name, status, detail = '') => checks.push({ id, name, status, detail });
const find = (severity, category, title, file = '', line = null, detail = '') =>
  findings.push({ severity, category, title, file, line, detail, source: 'check' });

// The same folders the code fingerprint leaves out (devstudio/web/fingerprint.mjs EXCLUDED_DIRS).
const SKIP_DIRS = new Set(['node_modules', 'dist', '.angular', '.git', '.ambivo', 'coverage', '.claude', '.idea', '.vscode']);
function walk(dir, acc = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const p = join(dir, name);
    const st = statSync(p);
    st.isDirectory() ? walk(p, acc) : acc.push({ path: relative(root, p), size: st.size });
  }
  return acc;
}
const files = walk(root);
const TEXT = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|html|htm|scss|sass|less|css|json|md|txt|yaml|yml|svg|xml|webmanifest|map)$|(^|\/)\.[a-z]*rc$/i;
const CODE_RE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|html|htm)$/i;
const SPEC_RE = /\.spec(\.[cm]?[jt]sx?)?$/i;
const STYLE_RE = /\.(scss|sass|less|css)$/i;
/** Why a path the build reads is outside what the review sees, or ''. Installed packages are Ambivo's own. */
function unseen(p) {
  const n = posix.normalize(String(p).replace(/\\/g, '/'));
  if (posix.isAbsolute(n) || n === '..' || n.startsWith('../')) return 'outside the app';
  if (n.startsWith('node_modules/')) return '';
  return n.split('/').some((s) => SKIP_DIRS.has(s)) ? 'in a folder the review leaves out' : '';
}
// Every text file is read, wherever it is: code outside src/ (public/, a script angular.json loads) counts too.
// A code file over 1 MB cannot be reviewed by a person or the agent, so it fails "files" below.
const texts = files.filter((f) => TEXT.test(f.path) && f.size <= 5 << 20)
  .map((f) => {
    const text = readFileSync(join(root, f.path), 'utf8');
    const starts = [0];
    for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
    return { ...f, text, starts };
  });
// A file byte for byte the same as Ambivo's own starter copy (tools, config) is Ambivo's code, not the partner's.
// An app made with an earlier starter still has that starter's copy of the connected services file. These are
// the SHA-256 of Ambivo's earlier copies of it. Add the old one here when the file changes.
const EARLIER_COPIES = {
  'src/app/core/connections/connections.service.ts': [
    'a2aeab96886e5669d252db98d83b45a56d2fb05d0d74915bd8735fcf87a13ce1',
    '0eedd88e3c377c3b4f112cdd1b29df26b9efa63051664448a46d507da156ae22',
    'ba80dcc34ba34aa298f90e2cf9be80e7273d38754f8df367980e2fbebdba2bfe',
    '5c3290b3c46ab5d5eca20c2336bb3b03f4241cb1ac6cb253c22a46099778e53d',
    'c8e7e3b39971114e8ffeedfb20231134e2a90e6c614afc50cb942732d2a93ed1',
    '17a1bdb68cad989eb4dedb79cca9b869d66e4d2dd4c1f881aab078b33c66c1fe',
    '39962a9fed79148c3b5048f9e010d1c03e1daeba850cd5b5c3fdaf40321e6f95',
  ],
  // The starter's tools, as earlier kits copied them into apps.
  'tools/ambivo-check.mjs': [
    '159a761159f228830340dfb87f85f0bde30c81ba7c3e227e5886d1bddd3416f2',
    '4bbdccdd10d1f91f071a33b65ef7eeb4fe7d5beda3354de55bb0f74cb05fa137',
    '5204b3d6627db9a7a6bce6db09fe9e96cce2f875b2f025f687a5376e4be4678c',
    '67ccc6d0f5817fb0797ca0275af0e53b47fca9349a1ed299557964c81b6a1c14',
    'efa38c82bc49b93b232e15474033b49f848b12075cb3b67a39d274d6091c8963',
    '4918850b6e9891a98260318f78d972422fa3ebc85abfe269cb4d305893e18e83',
    '2703d15a5a2bdf18bbf89fe63c4c247d6add76cdccdad859ede791ea1b6bbf54',
    'ab61d0ba01e26c2a4cf71072fb3350ab4092792a7ccdb2fe042561d251c3687c',
    '2d20b342ed42d6657ad9235e4941ad8d83dab3c9774920726a184ef73e3115b8',
    '2f064a146f493d3b7816cbd4e7cdb4e26c74d7fac96d8a6e8fdd10b2ba324790',
    'a8c86ed2de9ecfdc938c9fda7700f4821fc8ee3ad8e9e36613cf21e18d8068cc',
    '0474f214c88ab9ec801aa337b19e38eb8e5f453cf9b15db2ffddae0bee4e7a42',
    'cadfd3912dddffa6740172bd92182aed74f043d097036b6f7c8ebf589fea8176',
  ],
  'tools/ambivo-screenshot.mjs': [
    'e123e095d0428603e39de3a959685d83ec8a97c971a64bdba45a073c0b7bf377',
    'c0825f8d0fe220a9faad2f716194a51eb40fc3b38574c077d465b6ccc70fcf90',
    '41771552c4e7f744a26d4a0a7a982cb57e4a22de95587ed2a5e2cd9f621fd9bf',
    '004530c08694bb0ebd3d8c0f4f68da9f4622cf0680ee9905cd51f1eb46ed537f',
    'ae5ab6e297f8364d81d2b1ec903b9c07e745603b3ce364fe649b103fea5762b9',
    'e0bae9e651852ea101324df9cf543206ac1bfde7472847dfd852543b6b7ced35',
    '4706dfe1c15d1c95548f60223ec0a5a159e1b4accbebaea60590473f4b4b4564',
  ],
};
const fromStarter = (f) => {
  if (EARLIER_COPIES[f.path]?.includes(createHash('sha256').update(f.text).digest('hex'))) return true;
  const ours = join(KIT, 'starter', f.path);
  try { return existsSync(ours) && readFileSync(ours, 'utf8') === f.text; } catch { return false; }
};
const partnerTexts = texts.filter((f) => !fromStarter(f));
const code = partnerTexts.filter((f) => CODE_RE.test(f.path));
function lineOf(f, index) {
  let lo = 0, hi = f.starts.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (f.starts[mid] <= index) lo = mid; else hi = mid - 1; }
  return lo + 1;
}
function eachMatch(list, re, fn) {
  for (const f of list) for (const m of f.text.matchAll(re)) fn(f, m, lineOf(f, m.index));
}

// ---- rules: Ambivo's own check script, from Ambivo's copy -----------------------------------------
{
  const r = spawnSync(process.execPath, [join(KIT, 'scripts', 'ambivo-check.mjs'), root], { encoding: 'utf8', timeout: 120000 });
  const errs = [];
  for (const l of String(r.stdout).split('\n')) {
    const m = /^(ERROR|WARNING) (\S+?):(\d+) \[([a-z-]+)\] (.*)$/.exec(l);
    if (!m) continue;
    if (m[1] === 'ERROR') errs.push(m);
    find(m[1] === 'ERROR' ? (m[4] === 'about-page' ? 'critical' : 'high') : 'low', m[4] === 'about-page' ? 'about-page' : 'standards',
      m[5].slice(0, 280), m[2], Number(m[3]));
  }
  if (r.status === null) check('rules', "Ambivo's coding rules (ambivo:check)", 'fail', 'The check did not finish in 2 minutes.');
  else if (r.status !== 0 && !errs.length) check('rules', "Ambivo's coding rules (ambivo:check)", 'fail', String(r.stderr || r.stdout).trim().slice(0, 500));
  else check('rules', "Ambivo's coding rules (ambivo:check)", errs.length ? 'fail' : 'pass', errs.length ? `${errs.length} error(s)` : '');
}

// ---- secrets ---------------------------------------------------------------------------------------
{
  const SECRET = [
    [/AKIA[0-9A-Z]{16}/g, 'AWS access key'], [/-----BEGIN [A-Z ]*PRIVATE KEY-----/g, 'private key'],
    [/sk-ant-[A-Za-z0-9_-]{20,}/g, 'Anthropic key'], [/\bsk-[A-Za-z0-9]{32,}/g, 'OpenAI-style key'],
    [/gh[pousr]_[A-Za-z0-9]{30,}/g, 'GitHub token'], [/xox[abpr]-[A-Za-z0-9-]{10,}/g, 'Slack token'],
    [/AIza[0-9A-Za-z_-]{35}/g, 'Google API key'], [/amb_sk_[A-Za-z0-9_]{20,}/g, 'Ambivo service key'],
    [/mongodb(\+srv)?:\/\/[^\s/:@'"]+:[^\s/@'"]+@/g, 'database address with a password'],
    [/eyJ[A-Za-z0-9_-]{20,}\.eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}/g, 'session token (JWT)'],
    [/\b(?:api[_-]?key|secret|password|passwd|token)\b["']?\s*[:=]\s*["'][^"'\s]{12,}["']/gi, 'value named like a secret'],
  ];
  let n = 0;
  for (const [re, what] of SECRET) eachMatch(texts, re, (f, m, line) => {
    if (what === 'value named like a secret') {
      // A placeholder (SUPPLIER_API_KEY, the name of a job secret) or a test or a document is not a secret.
      if (/\.(spec\.ts|md)$/.test(f.path) || /["']([A-Z][A-Z0-9_]{2,}|<[^>]*>|x{6,}|\*{6,})["']\s*$/.test(m[0])) return;
    }
    n++; find('critical', 'security', `A ${what} is written into the code`, f.path, line);
  });
  check('secrets', 'No keys, tokens or passwords in the code', n ? 'fail' : 'pass', n ? `${n} found` : '');
}

// ---- packages --------------------------------------------------------------------------------------
{
  const pkgPath = join(root, 'package.json');
  let ok = true;
  if (!existsSync(pkgPath)) { check('packages', 'Only known packages', 'fail', 'package.json is missing.'); ok = false; }
  else {
    let pkg;
    try { pkg = JSON.parse(readFileSync(pkgPath, 'utf8')); } catch { pkg = null; }
    if (!pkg) { check('packages', 'Only known packages', 'fail', 'package.json is not valid JSON.'); ok = false; }
    else {
      const starter = JSON.parse(readFileSync(join(KIT, 'starter', 'package.json'), 'utf8'));
      const known = new Set([...Object.keys(starter.dependencies || {}), ...Object.keys(starter.devDependencies || {})]);
      const allowed = allowedPackages();
      for (const p of Object.keys(allowed)) known.add(p);
      const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}), ...(pkg.optionalDependencies || {}) };
      const unknown = Object.keys(deps).filter((d) => !known.has(d));
      // A version that is not a registry version can fetch code from anywhere (git, a URL, a file).
      const odd = Object.entries(deps).filter(([, v]) => !/^[~^]?\d+\.\d+\.\d+([-+][0-9A-Za-z.-]+)?$/.test(String(v)));
      // The same versions as the starter, and the same lock: a different lock can point a known name anywhere.
      const starterDeps = { ...(starter.dependencies || {}), ...(starter.devDependencies || {}) };
      for (const [d, v] of Object.entries(deps)) {
        if (starterDeps[d] && starterDeps[d] !== v) odd.push([d, `${v} (the starter has ${starterDeps[d]})`]);
      }
      for (const [d, pin] of Object.entries(allowed)) {
        if (d in deps && deps[d] !== pin.version) odd.push([d, `${deps[d]} (Ambivo allows ${pin.version})`]);
      }
      const scripts = Object.keys(pkg.scripts || {}).filter((s) => /^(pre|post)?install$|^prepare$/.test(s));
      try {
        const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
        const ours = JSON.parse(readFileSync(join(KIT, 'starter', 'package-lock.json'), 'utf8'));
        if (!samePackages(lock.packages, expectedPackages(ours, deps, allowed))) scripts.push('package-lock.json is not the starter\'s');
      } catch { scripts.push('package-lock.json is missing or not valid JSON'); }
      // Ways to make npm or the build run other code: overrides, workspaces, a project .npmrc, and
      // builders in angular.json that are not Angular's own.
      for (const k of ['overrides', 'resolutions', 'workspaces', 'bundledDependencies', 'bundleDependencies', 'config']) {
        if (pkg[k] !== undefined) { scripts.push(`"${k}" in package.json`); }
      }
      for (const f of files.filter((x) => /(^|\/)\.(npmrc|yarnrc|yarnrc\.yml|pnpmfile\.cjs)$/.test(x.path))) scripts.push(f.path);
      // Settings files the build tools run as code.
      for (const f of files.filter((x) => /(^|\/)(\.postcssrc[^/]*|postcss\.config\.[^/]*|tailwind\.config\.[^/]*|\.babelrc[^/]*|babel\.config\.[^/]*)$/i.test(x.path))) scripts.push(f.path);
      // Every path the build is pointed at must be one the review sees.
      const strings = (v) => (typeof v === 'string' ? [v] : Array.isArray(v) ? v.flatMap(strings)
        : v && typeof v === 'object' ? ['input', 'replace', 'with', 'replaceWith', 'src', 'includePaths'].flatMap((k) => strings(v[k])) : []);
      const PATH_OPTIONS = ['browser', 'main', 'index', 'tsConfig', 'webWorkerTsConfig', 'serviceWorker', 'ngswConfigPath',
        'polyfills', 'assets', 'styles', 'scripts', 'fileReplacements', 'stylePreprocessorOptions'];
      try {
        const ng = JSON.parse(readFileSync(join(root, 'angular.json'), 'utf8'));
        for (const proj of Object.values(ng.projects || {})) {
          for (const p of [proj?.root, proj?.sourceRoot]) {
            if (p && unseen(p)) scripts.push(`angular.json uses ${String(p).slice(0, 80)}, ${unseen(p)}`);
          }
          for (const [t, target] of Object.entries(proj?.architect || proj?.targets || {})) {
            const b = String(target?.builder || '');
            if (!/^@angular\/(build|build-angular):[a-z0-9-]+$/.test(b)) scripts.push(`angular.json target ${t} uses builder "${b.slice(0, 80)}"`);
            for (const opt of [target?.options, ...Object.values(target?.configurations || {})]) {
              for (const k of ['plugins', 'indexHtmlTransformer', 'customWebpackConfig', 'ssr', 'server', 'prerender', 'appShell']) {
                if (opt && opt[k] !== undefined && opt[k] !== false) scripts.push(`angular.json ${t} sets "${k}"`);
              }
              for (const k of PATH_OPTIONS) {
                const globs = k === 'assets' && Array.isArray(opt?.[k]) ? opt[k].filter((a) => a?.glob).map((a) => posix.join(String(a.input || '.'), String(a.glob))) : [];
                for (const p of [...strings(opt?.[k]), ...globs]) {
                  if (unseen(p)) scripts.push(`angular.json ${t} uses ${p.slice(0, 80)}, ${unseen(p)}`);
                  if (t === 'build' && SPEC_RE.test(p)) scripts.push(`angular.json ${t} builds the test file ${p.slice(0, 80)}`);
                  if (k === 'tsConfig' && !/^tsconfig[^/]*\.json$/.test(posix.basename(p))) scripts.push(`angular.json ${t} uses ${p.slice(0, 80)}, which is not a tsconfig file`);
                }
              }
              // Every file the build is pointed at must be in the reviewed copy.
              for (const fr of opt?.fileReplacements || []) for (const f of [fr?.replace, fr?.with]) if (f && !existsSync(join(root, f))) scripts.push(`angular.json ${t} uses ${f}, which is not in the app`);
            }
          }
        }
      } catch { scripts.push('angular.json is missing or not valid JSON'); }
      // tsconfig paths: one target each, and it must be in the reviewed copy (a fallback list could reach a
      // file the review never saw).
      for (const f of files.filter((x) => /(^|\/)tsconfig[^/]*\.json$/.test(x.path))) {
        let tc;
        // Read as TypeScript reads it: comments and trailing commas allowed. One that cannot be read is refused.
        try { tc = JSON.parse(blank(readFileSync(join(root, f.path), 'utf8')).replace(/,(\s*[}\]])/g, '$1')); } catch {
          scripts.push(`${f.path} cannot be read`); continue;
        }
        const options = tc?.compilerOptions || {};
        for (const e of [tc?.extends ?? []].flat()) {
          const to = posix.join(posix.dirname(f.path), String(e));
          const file = [to, `${to}.json`].find((p) => /^tsconfig[^/]*\.json$/.test(posix.basename(p)) && existsSync(join(root, p)));
          if (!String(e).startsWith('.') || unseen(to) || !file) scripts.push(`${f.path} extends ${String(e).slice(0, 80)}, which is not a tsconfig file in the app`);
        }
        const base = posix.join(posix.dirname(f.path), String(options.baseUrl || '.'));
        for (const [k, targets] of Object.entries(options.paths || {})) {
          if (!Array.isArray(targets) || targets.length !== 1) { scripts.push(`${f.path} paths "${k}" must name one place`); continue; }
          const t = posix.join(base, String(targets[0]).replace(/\*.*$/, ''));
          if (unseen(t) || !existsSync(join(root, t))) scripts.push(`${f.path} paths "${k}" points at ${targets[0]}, which is not in the app`);
          else if (SPEC_RE.test(String(targets[0]))) scripts.push(`${f.path} paths "${k}" points at a test file`);
        }
        const plugins = options.plugins ?? [];
        if (!Array.isArray(plugins)) scripts.push(`${f.path} has a "plugins" setting that cannot be read`);
        else for (const p of plugins) scripts.push(`${f.path} loads a compiler plugin ${String(p?.name || p?.transform || '').slice(0, 60)}`);
      }
      for (const d of unknown) find('high', 'packages', `Package ${d} is not one Ambivo has approved`, 'package.json');
      for (const [d, v] of odd) find('high', 'packages', `Package ${d} comes from "${String(v).slice(0, 80)}", not a fixed registry version`, 'package.json');
      for (const s of scripts) find('high', 'packages', /^(pre|post)?install$|^prepare$/.test(s)
        ? `package.json runs a "${s}" script on install` : `Can run code during install or build: ${s}`, 'package.json');
      ok = !unknown.length && !odd.length && !scripts.length;
      check('packages', 'Only known packages, at fixed versions, with no install scripts', ok ? 'pass' : 'fail',
        ok ? '' : [unknown.length && `unknown: ${unknown.join(', ')}`, odd.length && `not fixed: ${odd.map(([d]) => d).join(', ')}`,
          scripts.length && `can run code: ${scripts.join(', ')}`].filter(Boolean).join('; ').slice(0, 1500));
    }
  }
}

// ---- outside addresses -----------------------------------------------------------------------------
{
  const AMBIVO = /(^|\.)ambivo\.com$/i;
  const ALWAYS = new Set(['fonts.googleapis.com', 'fonts.gstatic.com', 'localhost', '127.0.0.1', '[::1]', 'www.w3.org', 'angular.dev', 'angular.io',
    // The TypeScript docs: the link Angular's own tsconfig comments carry.
    'www.typescriptlang.org', 'typescriptlang.org']);
  // Names reserved for examples (RFC 2606, RFC 6761): no one can own them, so a hint like name@example.com calls nothing.
  const RESERVED = /(^|\.)(example|test|invalid|localhost)$|(^|\.)example\.(com|net|org)$/i;
  let declared = new Set();
  try {
    const jobs = JSON.parse(readFileSync(join(root, 'src', 'install', 'app-jobs.json'), 'utf8'));
    for (const s of jobs.secrets || []) if (s?.host) declared.add(String(s.host).toLowerCase());
    for (const j of jobs.jobs || []) { try { declared.add(new URL(j.config.url).hostname.toLowerCase()); } catch { /* none */ } }
  } catch { declared = new Set(); }
  const hosts = new Map();
  // A link a person clicks (<a href="https://..."> or <a [href]="'https://...' + x">) opens a page; it sends
  // nothing from the app. Listed for staff, never a failure. location.href = ... is a call, and still fails.
  const LINK = /<a(?:\s[^<>]*?)?\s\[?href\]?\s*=\s*(?:"'|'"|"|')$/i;
  // A file that clicks, dispatches or reads link addresses by code can use a "link" as a call.
  const SCRIPTED = /\.click\s*\(|dispatchEvent\s*\(|\.href\b|dataset|getAttribute\s*\(|nativeElement|querySelector|ViewChild|createElement\s*\(/;
  const links = new Map();
  const appCode = partnerTexts.filter((f) => !/\.spec\.ts$/.test(f.path) && !/\.md$/.test(f.path) && f.path !== 'package-lock.json');
  // Any scheme or a protocol-relative //host; the host is read the way a browser reads it (new URL), so
  // "https://ambivo.com@evil.io" is evil.io.
  // A comment on its own line, or after the end of a statement, is not run, so an address there is not a call.
  const uncommented = (f) => {
    if (!/\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|html|htm|svg|scss|sass|less|css)$|(^|\/)tsconfig[^/]*\.json$/i.test(f.path)) return f.text;
    const chars = f.text.split('');
    for (const s of spans(f.text, kindOf(f.path))) {
      if (s.type !== 'comment') continue;
      const before = f.text.slice(f.text.lastIndexOf('\n', s.start - 1) + 1, s.start);
      if (kindOf(f.path) !== 'html' && !/(^|[;{},])\s*$/.test(before)) continue;
      for (let i = s.start; i < s.end; i++) if (chars[i] !== '\n') chars[i] = ' ';
    }
    return chars.join('');
  };
  // The address as it is at run time: escapes, HTML entities and joined strings undone. Lines stay.
  const printable = (all, n) => (n > 32 && n < 127 ? String.fromCharCode(n) : all);
  const decode = (line) => line
    .replace(/\\u\{([0-9a-f]{1,6})\}|\\u([0-9a-f]{4})|\\x([0-9a-f]{2})|&#x([0-9a-f]{1,6});/gi, (all, a, b, c, d) => printable(all, parseInt(a || b || c || d, 16)))
    .replace(/&#(\d{1,6});/g, (all, n) => printable(all, Number(n)))
    .replace(/&colon;/g, ':').replace(/&sol;/g, '/')
    .replace(/\\\//g, '/')
    .replace(/['"`]\s*\+\s*['"`]/g, '')
    .replace(/\b(https?|wss?|ftp):[\\/]{2,}/gi, '$1://');
  const HOST = /^([a-z0-9_]([a-z0-9_-]*[a-z0-9_])?\.)+[a-z][a-z0-9-]*[a-z0-9]$|^\d+\.\d+\.\d+\.\d+$|^localhost$|^\[[0-9a-f:.]+\]$/;
  for (const f of appCode) {
    const t = uncommented(f).split('\n').map(decode).join('\n');
    const starts = [0];
    for (let i = t.indexOf('\n'); i >= 0; i = t.indexOf('\n', i + 1)) starts.push(i + 1);
    for (const m of t.matchAll(/(?:\b[a-z][a-z0-9+.-]*:)?\/\/[^\s'"`<>()\\]{3,}/gi)) {
      if (/^[a-z]+:\/\/\/?$/i.test(m[0])) continue;
      let h;
      try { h = new URL(m[0].startsWith('//') ? `https:${m[0]}` : m[0]).hostname.toLowerCase().replace(/\.$/, ''); } catch { continue; }
      if (!h || !/[a-z0-9:]/i.test(h) || !/^(https?|wss?|ftp)?:?$/i.test(m[0].split('//')[0]) && !m[0].startsWith('//')) continue;
      const line = lineOf({ starts }, m.index);
      if (!HOST.test(h)) continue;
      if (AMBIVO.test(h) || ALWAYS.has(h) || RESERVED.test(h)) continue;
      const head = t.slice(Math.max(0, m.index - 300), m.index);
      // A namespace name in an SVG file is never fetched.
      if (!SCRIPTED.test(t) && (/\bxmlns(:[\w.-]+)?\s*=\s*["']$/.test(head) || (/\.svg$/i.test(f.path) && /\brdf:(resource|about)\s*=\s*["']$/.test(head)))) continue;
      const into = !SCRIPTED.test(t) && LINK.test(head) ? links : hosts;
      if (!into.has(h)) into.set(h, []);
      into.get(h).push(`${f.path}:${line}`);
    }
  }
  for (const [h, where] of links) {
    if (hosts.has(h)) continue;
    find('info', 'outside-link', `The app links to ${h} (a link a person clicks)`, where[0].split(':')[0], Number(where[0].split(':')[1]),
      where.length > 1 ? `Also at ${where.slice(1, 6).join(', ')}` : '');
  }
  let undeclared = 0;
  // The install folder's addresses are for the scheduled jobs only while the app itself loads nothing from there.
  const loadsInstall = partnerTexts.some((f) => {
    if (f.path.startsWith('src/install/') || SPEC_RE.test(f.path)) return false;
    if (f.path === 'angular.json' || /(^|\/)tsconfig[^/]*\.json$/.test(f.path)) return /src\/install|app-jobs/.test(f.text);
    if (!CODE_RE.test(f.path)) return false;
    const t = blank(f.text, kindOf(f.path));
    return /app-jobs/.test(t) || /(\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*|\bnew\s+URL\(\s*)['"`][^'"`\n]*\binstall\/(?!(app-objects|ambivo-certificate|app-about)\.json)/.test(t);
  });
  for (const [h, where] of hosts) {
    const jobsOnly = declared.has(h) && !loadsInstall && where.every((w) => w.startsWith('src/install/'));
    if (jobsOnly) { find('info', 'outside-address', `${h} is called by the app's scheduled jobs`, where[0].split(':')[0]); continue; }
    undeclared++;
    find('high', 'outside-address', `The app names an outside address: ${h}`, where[0].split(':')[0], Number(where[0].split(':')[1]),
      where.length > 1 ? `Also at ${where.slice(1, 6).join(', ')}` : '');
  }
  check('hosts', 'Calls only Ambivo, or outside services the scheduled jobs declare', undeclared ? 'fail' : 'pass',
    hosts.size ? `outside addresses: ${[...hosts.keys()].join(', ')}` : '');
}

// ---- Ambivo routes ---------------------------------------------------------------------------------
{
  const index = JSON.parse(readFileSync(join(KIT, 'specs', 'index.json'), 'utf8'));
  const ops = [];
  for (const s of index.specs || []) {
    let spec;
    try { spec = JSON.parse(readFileSync(join(KIT, 'specs', `${s.id}.json`), 'utf8')); } catch { continue; }
    for (const [path, item] of Object.entries(spec.paths || {})) {
      const deprecated = Object.values(item || {}).some((op) => op && typeof op === 'object' && op.deprecated);
      const re = new RegExp('^' + path.replace(/^\//, '').replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{[^}]+\}/g, '[^/]+') + '$');
      ops.push({ path, re, deprecated });
    }
  }
  // Route strings the app passes to ApiService: this.api.get('user/x'), api.post(`custom/object/data`, ...).
  let unknown = 0, retired = 0, seen = 0;
  // Both shapes: api.get('user/x') and api.get({ endpoint: 'user/x', ... }).
  const ROUTE_RE = /(?:\bapi\.(?:get|post|put|patch|delete|request)\s*(?:<[^>]*>)?\(\s*|\bendpoint\s*:\s*)(['"`])\/?([a-z_][a-z0-9_/.-]*)/gi;
  // Routes the starter's own code calls (sign-in, session) count as known.
  const starterRoutes = new Set();
  (function scan(dir) {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) scan(p);
      else if (/\.ts$/.test(name)) for (const m of readFileSync(p, 'utf8').matchAll(ROUTE_RE)) starterRoutes.add(m[2].replace(/\/+$/, ''));
    }
  })(join(KIT, 'starter', 'src'));
  eachMatch(code.filter((f) => f.path.startsWith('src/')), /(?:\bapi\.(?:get|post|put|patch|delete|request)\s*(?:<[^>]*>)?\(\s*|\bendpoint\s*:\s*)(['"`])\/?([a-z_][a-z0-9_/.-]*)/gi, (f, m, line) => {
    const route = m[2].replace(/\/+$/, '');
    if (!route || route.includes('${')) return;
    seen++;
    if (starterRoutes.has(route)) return;
    const hit = ops.filter((o) => o.re.test(route));
    if (!hit.length) { unknown++; find('medium', 'api-route', `The app calls ${route}, which is not in Ambivo's API description`, f.path, line); }
    else if (hit.every((o) => o.deprecated)) { retired++; find('medium', 'api-route', `The app calls ${route}, which Ambivo is retiring`, f.path, line); }
  });
  check('routes', 'Calls only documented, current Ambivo routes', unknown || retired ? 'warn' : 'pass', `${seen} route(s) found`);
}

// ---- connected services: what the code uses is what the admin is asked to approve -------------------
{
  const SERVICE_FILE = 'src/app/core/connections/connections.service.ts';
  // [name, calls on ConnectionsService, routes called directly]
  const SERVICES = [
    ['calendar', /\.(?:calendar|addEvent|calendarEvents|freeTimes)\s*\(/, /user\/(?:create_calendar_event|calendar\/)/],
    ['drive', /\.drive\s*\(/, /\b[gm]drive\//],
    ['mailbox', /\.(?:mailbox|sendEmail|recentEmail)\s*\(/, /email\/(?:message|folder)\//],
    ['card_payments', /\.(?:cardPayments|paymentLink)\s*\(/, /user\/payment\/(?:link|checkout)/],
    ['paypal_me', /\.paypalMe\s*\(/, null],
    ['bank', /\.bank\s*\(/, /stripe\/financial-connections\//],
  ];
  let declared = [];
  try {
    const list = JSON.parse(readFileSync(join(root, 'src', 'install', 'app-objects.json'), 'utf8')).services;
    if (Array.isArray(list)) declared = list.map(String);
  } catch { /* no declaration file: nothing is declared */ }
  const used = new Map();
  const own = code.filter((x) => x.path.startsWith('src/') && x.path !== SERVICE_FILE && !x.path.endsWith('.spec.ts'));
  // The service under any other name: renamed, extended, or passed on by another file.
  const names = new Set(['ConnectionsService']);
  for (let pass = 0; pass < 3; pass++) {
    for (const f of own) {
      for (const m of f.text.matchAll(/\b(\w+)\s+as\s+(\w+)|\b(?:const|let|var|type)\s+(\w+)\s*=\s*(\w+)\b|\bclass\s+(\w+)\s+extends\s+(\w+)/g)) {
        const [from, to] = m[1] ? [m[1], m[2]] : m[3] ? [m[4], m[3]] : [m[6], m[5]];
        if (names.has(from)) names.add(to);
      }
    }
  }
  const named = new RegExp(`\\b(${[...names].join('|')})\\b`);
  const passes = new RegExp(`export\\s*(type\\s*)?\\{[^}]*\\b(${[...names].join('|')})\\b|export\\s*\\*\\s*from\\s*['"][^'"]*connections|export\\s+default\\s+(${[...names].join('|')})\\b`);
  const carriers = new Set(own.filter((f) => passes.test(f.text)).map((f) => f.path));
  const imports = (f) => [...f.text.matchAll(/\bfrom\s*['"](\.[^'"\n]*)['"]/g)].some((m) => {
    const to = posix.join(posix.dirname(f.path), m[1]);
    return [to, `${to}.ts`, `${to}/index.ts`].some((p) => carriers.has(p));
  });
  for (const f of own) {
    const usesService = named.test(f.text) || imports(f);
    for (const [name, call, route] of SERVICES) {
      const m = (usesService && call.exec(f.text)) || route?.exec(f.text);
      if (m && !used.has(name)) used.set(name, { file: f.path, line: lineOf(f, m.index) });
    }
  }
  const missing = [...used.keys()].filter((n) => !declared.includes(n));
  const extra = declared.filter((n) => !used.has(n));
  for (const n of missing) {
    find('high', 'services', `The app uses ${n} but does not list it in src/install/app-objects.json`, used.get(n).file, used.get(n).line);
  }
  // A changed copy could reach a service under another name, so a reviewer reads it.
  if (code.some((f) => f.path === SERVICE_FILE)) {
    find('medium', 'services', "The connected services file differs from Ambivo's copy", SERVICE_FILE);
  }
  if (used.size || declared.length) {
    check('services', 'Lists every connected service it uses', missing.length ? 'fail' : extra.length ? 'warn' : 'pass',
      [missing.length && `not listed: ${missing.join(', ')}`, extra.length && `listed and not used: ${extra.join(', ')}`]
        .filter(Boolean).join('; '));
  }
}

// ---- patterns that hide or run code ----------------------------------------------------------------
{
  const PATTERNS = [
    [/\beval\s*\)?\s*\(|\(\s*0\s*,\s*eval\s*\)|\[\s*['"`]ev['"`]\s*\+|['"`]eval['"`]\s*\]/g, 'critical', 'Runs text as code (eval)'],
    [/\b(?:new\s+)?Function\s*\(\s*['"`]/g, 'critical', 'Builds code from text (Function)'],
    [/\bconstructor\s*\[?\s*\(?\s*['"`]?constructor|\.constructor\.constructor\b/g, 'critical', 'Reaches the Function constructor indirectly'],
    [/\bset(?:Timeout|Interval)\s*\(\s*['"`]/g, 'high', 'Runs a string as code (setTimeout or setInterval with text)'],
    [/document\.write\s*\(/g, 'high', 'Writes into the page with document.write'],
    [/bypassSecurityTrust(?:Html|Script|Url|ResourceUrl|Style)\s*\(/g, 'high', "Turns off Angular's protection against injected code"],
    [/\bimport\s*\(\s*['"`]https?:/g, 'critical', 'Loads code from another website at run time'],
    [/<script[^>]+src\s*=\s*['"]https?:\/\/(?![a-z0-9.-]*ambivo\.com)/gi, 'critical', 'Loads a script from another website'],
    [/\b(coinhive|cryptonight|coin-hive|webminer|xmrig|cryptoloot)\b/gi, 'critical', 'Crypto mining code'],
    [/\b(?:localStorage|sessionStorage|indexedDB)\b[^;\n]*\b(?:token|session|jwt|password)\b/gi, 'high', 'Keeps a token or password in browser storage'],
    [/\b(?:atob|Buffer\.from)\s*\(\s*['"][A-Za-z0-9+/=]{200,}['"]/g, 'high', 'Decodes a long hidden string at run time'],
    [/\\x[0-9a-f]{2}(?:\\x[0-9a-f]{2}){40,}/gi, 'high', 'A long run of escaped bytes (hidden text or code)'],
    [/navigator\.(?:geolocation|mediaDevices|clipboard\.read)/g, 'medium', 'Uses location, camera, microphone or the clipboard'],
    [/\bnew\s+(?:WebSocket|EventSource|RTCPeerConnection)\s*\(/g, 'medium', 'Opens a live connection (WebSocket, EventSource or WebRTC)'],
    [/\bnavigator\.sendBeacon\s*\(/g, 'medium', 'Sends data in the background (sendBeacon)'],
  ];
  let bad = 0;
  for (const [re, sev, title] of PATTERNS) eachMatch(code.filter((f) => !/\.spec\.ts$/.test(f.path)), re, (f, m, line) => {
    if (sev === 'critical' || sev === 'high') bad++;
    find(sev, 'pattern', title, f.path, line);
  });
  // Ways around these checks: loading a test file or a folder they skip, or a screen in a file they do not read.
  const hidden = (title, f, at) => { bad++; find('high', 'pattern', title, f.path, lineOf(f, at)); };
  for (const f of partnerTexts.filter((x) => (CODE_RE.test(x.path) || STYLE_RE.test(x.path)) && !/\.spec\.ts$/.test(x.path))) {
    const t = blank(f.text, kindOf(f.path));
    for (const m of t.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*|\bnew\s+URL\(\s*|@(?:use|import|forward)\s+|\burl\(\s*)(['"`])([^'"`\n]+)\1/g)) {
      const to = m[2].split(/[?#]/)[0];
      if (CODE_RE.test(f.path) && SPEC_RE.test(to)) hidden('The app loads a test file, which the checks skip', f, m.index);
      else if (to.startsWith('.') && !to.includes('${') && unseen(posix.join(posix.dirname(f.path), to))) {
        hidden(`The app uses a file the review cannot see: ${to.slice(0, 120)}`, f, m.index);
      }
    }
    if (!/\.[mc]?tsx?$/i.test(f.path)) continue;
    // A component's screen and styles must be files the checks read, named in plain text.
    const bare = blank(f.text, 'code', ['comment', 'string']);
    for (const d of bare.matchAll(/@Component\s*\(/g)) {
      let depth = 1, end = d.index + d[0].length;
      for (; end < bare.length && depth; end++) depth += bare[end] === '(' ? 1 : bare[end] === ')' ? -1 : 0;
      for (const m of bare.slice(d.index, end).matchAll(/\b(templateUrl|styleUrls?)\b/g)) {
        const at = d.index + m.index;
        const text = t.slice(at, end);
        const ok = m[1] === 'templateUrl' ? /^templateUrl\s*:\s*(['"`])[^'"`$\n]*\.html\1/
          : m[1] === 'styleUrl' ? /^styleUrl\s*:\s*(['"`])[^'"`$\n]*\.(s?css|sass|less)\1/
            : /^styleUrls\s*:\s*\[(\s*(['"`])[^'"`$\n]*\.(s?css|sass|less)\2\s*,?)*\s*\]/;
        if (!ok.test(text)) hidden(m[1] === 'templateUrl' ? 'A screen must be a .html file named in plain text' : 'Styles must be .scss or .css files named in plain text', f, at);
      }
    }
  }

  // Minified or one-line files hide what they do.
  for (const f of code) {
    let longest = 0;
    for (let i = 0; i < f.starts.length; i++) longest = Math.max(longest, (f.starts[i + 1] ?? f.text.length + 1) - f.starts[i] - 1);
    if (longest > 2000) { bad++; find('high', 'pattern', 'A line over 2,000 characters long: minified or hidden code', f.path); }
  }
  check('patterns', 'No hidden code, code built from text, or mining', bad ? 'fail' : 'pass', bad ? `${bad} serious` : '');
}

// ---- files -----------------------------------------------------------------------------------------
{
  const EXEC = /\.(exe|dll|so|dylib|bin|sh|bat|cmd|ps1|jar|wasm|apk|ipa|dmg|pkg|deb|rpm)$/i;
  const ARCHIVE = /\.(zip|tar|gz|tgz|7z|rar|bz2|xz)$/i;
  const IMAGE = /\.(png|jpe?g|gif|webp|svg|ico|bmp|avif)$/i;
  let bad = 0;
  for (const f of files) {
    if (EXEC.test(f.path)) { bad++; find('high', 'files', `A program or script file: ${f.path}`, f.path); }
    else if (ARCHIVE.test(f.path)) { bad++; find('high', 'files', `An archive the review cannot read: ${f.path}`, f.path); }
    else if (f.size > 5 << 20) { bad++; find('high', 'files', `A file over 5 MB: ${f.path}`, f.path); }
    else if (CODE_RE.test(f.path) && f.size > 1 << 20) { bad++; find('high', 'files', `A code file over 1 MB cannot be reviewed: ${f.path}`, f.path); }
  }
  const images = files.filter((f) => IMAGE.test(f.path)).map((f) => f.path);
  check('files', 'No programs, archives or huge files', bad ? 'fail' : 'pass',
    `${files.length} files, ${images.length} image(s)${images.length ? ': ' + images.slice(0, 30).join(', ') : ''}`);
}

process.stdout.write(JSON.stringify({ checks, findings }));
