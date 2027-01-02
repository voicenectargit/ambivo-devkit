// Copyright (c) 2026 Ambivo, Inc. Licensed under the Ambivo Developer Kit License. See LICENSE.
// The fixed About page every app made with Dev Studio or the dev kit carries, and its Ambivo certificate.
//
// The starter ships the About page in src/ambivo-about/ ("locked files"). They must stay byte for byte
// Ambivo's copy: ABOUT_LOCK lists the accepted SHA-256 of each (bytes with CRLF turned into LF, the same
// rule as Ambivo's POST /app_certificate). The app must also show the page: provideAmbivoAbout() in
// app.config.ts, the link on the sign-in page, and the link or menu entry on a signed-in page.
//
// Dev Studio checks this on its own server before Share, Download, Push and Deploy, so a partner cannot
// skip it by changing the project's own ambivo:check. Deploy also needs a current certificate: the one in
// src/install/ambivo-certificate.json, for this app_key and app_version, valid at Ambivo, with the same
// SHA-256. Ambivo refuses to install an app's custom objects in a client's company without it anyway.
//
// Keep ABOUT_LOCK the same as plugins/ambivo-devkit/scripts/ambivo-check.mjs, mcp/src/certify.mjs and
// CANONICAL_ABOUT in Ambivo's service/app_certificate.py (test/about.test.mjs checks the first two
// against the starter's files).
import { createHash } from 'node:crypto';

export const ABOUT_LOCK = {
  'src/ambivo-about/about.page.ts': ['e7ab6a1067f731ac22e675c5decdab90eb6ea97ce91537ac41e08cfd22b0d1a6'],
  'src/ambivo-about/about.ts': ['7d850408b4e4ac5703ef52dad47160d7eb3402767eba1b4fd99535cded14c331'],
};
export const CERTIFICATE_FILE = 'src/install/ambivo-certificate.json';
export const CERT_ID_RE = /^AMB-[0-9A-Z]{4}-[0-9A-Z]{4}$/;
const SHA_RE = /^[0-9a-f]{64}$/;

export const sha256Text = (text) => createHash('sha256').update(String(text).replace(/\r\n/g, '\n'), 'utf8').digest('hex');

// The same scan as plugins/ambivo-devkit/scripts/ambivo-source.mjs (Dev Studio's image has no plugins).
// A "/" after one of these starts a regular expression, not a division.
const BEFORE_REGEX = /(?:^|[(,=:[!&|?{};+\-*%<>~^}]|\b(?:return|typeof|case|in|of|delete|void|throw|new|yield|await))\s*$/;

/**
 * [{start, end, type}] of the comments ('comment') and string literals ('string') in a file.
 * kind: 'code' (TypeScript, JavaScript), 'html' (also svg), 'css' or 'scss'.
 */
function spans(text, kind = 'code') {
  const out = [];
  const add = (start, end, type) => out.push({ start, end, type });
  if (kind === 'html') {
    for (const m of text.matchAll(/<!--[\s\S]*?(?:-->|$)/g)) add(m.index, m.index + m[0].length, 'comment');
    return out;
  }
  const templates = [];   // open braces inside each ${ } of a template literal
  let i = 0, code = '';
  const template = (from) => {
    let j = from;
    for (; j < text.length; j++) {
      if (text[j] === '\\') j++;
      else if (text[j] === '`') { add(from, j, 'string'); return j + 1; }
      else if (text[j] === '$' && text[j + 1] === '{') { add(from, j, 'string'); templates.push(0); return j + 2; }
    }
    add(from, text.length, 'string');
    return text.length;
  };
  while (i < text.length) {
    const c = text[i], d = text[i + 1];
    if (c === '/' && d === '*') {
      const e = text.indexOf('*/', i + 2);
      const end = e < 0 ? text.length : e + 2;
      add(i, end, 'comment'); i = end; code += ' ';
    } else if (c === '/' && d === '/' && kind !== 'css' && !(kind === 'scss' && /[(:]\s*$/.test(code))) {
      const e = text.indexOf('\n', i);
      const end = e < 0 ? text.length : e;
      add(i, end, 'comment'); i = end;
    } else if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < text.length && text[j] !== c && text[j] !== '\n') j += text[j] === '\\' ? 2 : 1;
      add(i + 1, Math.min(j, text.length), 'string'); i = j + 1; code = 'x';
    } else if (c === '`' && kind === 'code') {
      i = template(i + 1); code = templates.length ? '(' : 'x';
    } else if (c === '/' && kind === 'code' && BEFORE_REGEX.test(code) && !/(\+\+|--)\s*$/.test(code)) {
      let j = i + 1, set = false;
      for (; j < text.length && text[j] !== '\n'; j++) {
        if (text[j] === '\\') j++;
        else if (text[j] === '[') set = true;
        else if (text[j] === ']') set = false;
        else if (text[j] === '/' && !set) break;
      }
      if (text[j] === '/') { add(i + 1, j, 'string'); i = j + 1; code = 'x'; } else { code += c; i++; }
    } else {
      if (templates.length && c === '{') templates[templates.length - 1]++;
      if (templates.length && c === '}') {
        if (templates[templates.length - 1] === 0) { templates.pop(); i = template(i + 1); code = templates.length ? '(' : 'x'; continue; }
        templates[templates.length - 1]--;
      }
      code = (code + c).slice(-40); i++;
    }
  }
  return out;
}

const blank = (text, kind, type) => {
  const chars = text.split('');
  for (const s of spans(text, kind)) if (s.type === type) for (let i = s.start; i < s.end; i++) if (chars[i] !== '\n') chars[i] = ' ';
  return chars.join('');
};
// Code only: comments and imports do not count as showing the page.
const code = (text, path = '') => blank(String(text ?? ''), /\.html?$/i.test(path) ? 'html' : 'code', 'comment')
  .replace(/<!--[\s\S]*?-->/g, '')
  .replace(/^[ \t]*import\s[^;'"]*?from\s*['"][^'"\n]*['"];?/gm, '')
  .replace(/^[ \t]*import\s.*$/gm, '');
// Names that must be used in code: words inside strings do not count.
const names = (text) => blank(code(text), 'code', 'string');

/**
 * What is wrong with the app's About page, as sentences for the partner. Empty when all is well.
 * @param read      async (relPath) => file text, or null when there is no such file
 * @param listApp   async () => relative paths of the .ts and .html files under src/app
 */
export async function aboutProblems(read, listApp) {
  const out = [];
  for (const [path, hashes] of Object.entries(ABOUT_LOCK)) {
    const text = await read(path);
    if (text === null) out.push(`${path} is missing. Put back the dev kit's copy.`);
    else if (!hashes.includes(sha256Text(text))) out.push(`${path} was changed. Put back the dev kit's copy; the About page must stay as Ambivo wrote it.`);
  }
  const cert = await read(CERTIFICATE_FILE);
  if (cert === null) out.push(`${CERTIFICATE_FILE} is missing. Put back the starter's copy, or submit the app for Ambivo's review.`);
  else if (certificateFrom(cert) === undefined) {
    out.push(isJson(cert) ? `${CERTIFICATE_FILE} holds things Ambivo did not write. Put back the starter's copy, then submit the app again.`
      : `${CERTIFICATE_FILE} is not valid JSON.`);
  }
  if (!/provideAmbivoAbout\(\)/.test(names(await read('src/app/app.config.ts')))) {
    out.push('src/app/app.config.ts must call provideAmbivoAbout() in its providers.');
  }
  const files = await listApp();
  const raw = await Promise.all(files.map(async (f) => [f, await read(f)]));
  const texts = raw.map(([f, t]) => [f, code(t, f)]);
  if (!texts.some(([f, t]) => f.startsWith('src/app/sign-in/') && t.includes('<ambivo-about-link'))) {
    out.push('The sign-in page must show <ambivo-about-link /> (src/app/sign-in/sign-in-layout.component.ts).');
  }
  const inNav = raw.some(([f, t]) => !f.startsWith('src/app/sign-in/') && f.endsWith('.ts') && /\bABOUT_NAV_ITEM\b/.test(names(t)));
  if (!inNav && !texts.some(([f, t]) => !f.startsWith('src/app/sign-in/') && t.includes('<ambivo-about-link'))) {
    out.push('Signed-in pages must reach the About page: ABOUT_NAV_ITEM in the left menu (src/app/shell/nav.ts), or <ambivo-about-link /> on a page.');
  }
  return out;
}

const CERT_KEYS = ['cert_id', 'sha256', 'app_id', 'app_key', 'app_name', 'app_version', 'made_by', 'support_email',
  'issued_at', 'key_id', 'signature', 'statement'];
const isJson = (text) => { try { JSON.parse(text); return true; } catch { return false; } };
const ordered = (v) => (v && typeof v === 'object' && !Array.isArray(v)
  ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, ordered(v[k])])) : Array.isArray(v) ? v.map(ordered) : v);
const same = (a, b) => JSON.stringify(ordered(a)) === JSON.stringify(ordered(b));

/** True when every value in the certificate file is the one Ambivo holds for it. */
function asIssued(file, cert) {
  const st = cert.statement || {};
  return Object.entries(file).every(([k, v]) => {
    if (k === 'cert_id' || k === 'sha256') return true;   // Ambivo answered for these two
    if (k === 'statement') return same(v, st);
    if (k === 'key_id' || k === 'signature') return same(v, cert[k]);
    // Checked against the app's own app-objects.json, which the fingerprint covers.
    if (k === 'app_key' || k === 'app_version') return true;
    return v === (st[k] ?? '');
  });
}

/** The certificate in the file: an object, null when the file holds none, undefined when unreadable. */
export function certificateFrom(text) {
  let doc;
  try { doc = JSON.parse(text); } catch { return undefined; }
  if (!doc || typeof doc !== 'object' || !('certificate' in doc) || Object.keys(doc).length !== 1) return undefined;
  const c = doc.certificate;
  if (c === null) return null;
  if (!c || !CERT_ID_RE.test(String(c.cert_id)) || !SHA_RE.test(String(c.sha256))) return undefined;
  // The file is outside the code fingerprint, so it holds only what Ambivo writes there.
  if (Object.keys(c).some((k) => !CERT_KEYS.includes(k))) return undefined;
  return c;
}

/**
 * For Deploy: the certificate must be for this app_key and version, and valid at Ambivo with the same SHA-256.
 * @param coreGet async (path) => {ok, body} from Ambivo's public GET (no sign-in needed)
 * Returns a sentence, or null when the certificate is current.
 */
export async function certificateProblem(read, { appKey, appVersion, codeSha256 = null }, coreGet) {
  const c = certificateFrom(await read(CERTIFICATE_FILE) ?? 'null');
  if (!c) return 'The app has no Ambivo certificate. Submit the app for Ambivo\'s review (the Review button). An approved version gets one.';
  if (c.app_key !== appKey || c.app_version !== appVersion) {
    return `The certificate is for ${c.app_key} ${c.app_version}, and the app is ${appKey} ${appVersion || '(no version)'}. `
      + 'Submit this version for Ambivo\'s review, then make the link.';
  }
  let r;
  try { r = await coreGet(`app_certificate/${c.cert_id}?sha256=${c.sha256}`); } catch { r = null; }
  if (!r?.ok) return 'Ambivo could not be reached to check the certificate. Try again in a few minutes.';
  const cert = r.body?.certificate;
  if (cert?.status !== 'valid') return `Ambivo revoked certificate ${c.cert_id}. Submit the app for Ambivo's review again.`;
  if (r.body.sha256_matches !== true) return `The certificate file does not match Ambivo's record of ${c.cert_id}. Submit the app for Ambivo's review again.`;
  // The code must be exactly what Ambivo reviewed: its fingerprint now, against the one the certificate signs.
  const st = cert.statement || {};
  if (!asIssued(c, cert)) return `The certificate file was changed after Ambivo wrote it (certificate ${c.cert_id}). Submit the app for review again.`;
  if (!st.review_id || !st.code_sha256) return `Certificate ${c.cert_id} was not issued after a review. Submit the app for Ambivo's review.`;
  if (codeSha256 !== null && st.code_sha256 !== codeSha256) {
    return `The app changed after Ambivo reviewed it (certificate ${c.cert_id}). Raise app_version and submit it for review again.`;
  }
  return null;
}

/** read() and listApp() for a project, through Dev Studio's container driver. */
export function projectReader(sh, root = '/work/app') {
  const q = (p) => `'${String(p).replace(/'/g, `'\\''`)}'`;
  return {
    read: (rel) => sh(`cat ${q(`${root}/${rel}`)}`).then((o) => o.stdout, () => null),
    listApp: () => sh(`cd ${q(root)} && find src/app -type f \\( -name '*.ts' -o -name '*.html' \\) 2>/dev/null | head -2000`)
      .then((o) => o.stdout.split('\n').map((l) => l.trim()).filter(Boolean), () => []),
  };
}
