// Copyright (c) 2026 Ambivo, Inc. Licensed under the Ambivo Developer Kit License. See LICENSE.
// Import a project from a zip: the "Download zip" (for developers) of a project on another Dev Studio.
//
// Project files are encrypted per Dev Studio, so an operator cannot copy a project from one Dev Studio to
// another. The maker downloads each project there and imports the zip here, as a new project of their own.
//
// The zip is untrusted. It is read in two steps, so a hostile zip costs little before it is refused:
//
//   planImport(src)   the central directory only, nothing unpacked. Refuses:
//                     - paths that leave the project (absolute, `..`, a drive letter, a backslash), control
//                       characters, names that are not UTF-8, a name part over 255 bytes, a path over 1024
//                       bytes, a path more than MAX_DEPTH names deep
//                     - the same path twice, and a file that is also a folder of another file
//                     - links (Unix mode 120000), encrypted entries, zip64, compression other than store/deflate
//                     - a local header that does not match its central entry, and entries whose data overlap
//                       (one deflated block listed many times is the classic zip bomb)
//                     - a file that unpacks to more than MAX_RATIO times its packed size (above 1 MB)
//                     - more than IMPORT_LIMITS.files files, a file over fileBytes, more than totalBytes in all
//                     It also leaves out what never moves between Dev Studios: the download's list
//                     (EXPORT_EXCLUDES: .env files, .git, .claude, node_modules, build output, zips), editor
//                     files, and an assistant's settings (.claude*, .codex, .mcp.json, CLAUDE.local.md,
//                     AGENTS.override.md), because a zip from
//                     someone else could steer the assistant here. Compared without case.
//                     An app made elsewhere (no Ambivo starter) goes into original/, as the reference the
//                     assistant rebuilds the app from, with the starter, in app/. AI instruction files in it
//                     (AGENTS.md, CLAUDE.md, .cursor*) are left out. A zip with no web app in it is refused.
//   importTar(...)    unpacks one file at a time with the async zlib (off the event loop), checks its size
//                     and CRC-32, and yields a plain tar (regular files only) for the driver to unpack in
//                     /work. Only one file is in memory at a time, besides the zip itself.
//
// `src` is a Buffer (a direct upload, up to IMPORT_MAX) or a reader { size, read(position, length) }
// over a file on disk (an upload through a link, up to LINK_MAX, see importlinks.mjs): the zip is read
// in pieces, so a large one is never all in memory.
//
// The review certificate (src/install/ambivo-certificate.json, at any depth) is put back to the starter's
// empty one: a review from another Dev Studio does not carry over, and the app is reviewed again here. The
// file itself stays, because the About page reads it and the About check wants it there.
// A zip whose files all sit in one folder ("stock-room/app/...") is read as if that folder were /work,
// unless that folder is Dev Studio's own app/ folder.
import { inflateRaw, crc32 } from 'node:zlib';
import { promisify } from 'node:util';
import { excluded } from './github.mjs';
import { CERTIFICATE_FILE } from './about.mjs';

const inflate = promisify(inflateRaw);

export const IMPORT_MAX = 50 * 1024 * 1024;   // the zip itself
export const IMPORT_LIMITS = { files: 10000, fileBytes: 50 << 20, totalBytes: 200 << 20 };
// Through an upload link: a larger zip, so larger files and a larger total. One file is in memory at a
// time, with its packed bytes: at most about 2 x fileBytes per import, and two imports run at a time.
export const LINK_MAX = 500 * 1024 * 1024;
export const LINK_LIMITS = { files: 10000, fileBytes: 100 << 20, totalBytes: 1024 << 20 };
const MAX_CD = 32 << 20;   // a central directory larger than this is not a project's
export const MAX_DEPTH = 64;   // names in one path: no source tree is near this deep
export const MAX_RATIO = 100;                  // unpacked / packed, for files over 1 MB
const RATIO_FROM = 1 << 20;
const MB = (n) => `${Math.round(n / (1 << 20))} MB`;

/** The refusal for a zip with no web app in it (no package.json or index.html), no Dev Studio app and no brief-only project. */
export const NOT_WEB_APP = 'This zip has no web app in it. Import a web app made with React, Vue, Angular or another web framework, ' +
  'or a zip from Download in Dev Studio.';

/** The refusal for a zip whose app/ folder was not made from the Ambivo starter, beside an original/ folder. Only Dev Studio makes
 *  that layout, and there app/ is always made from the starter. */
export const NOT_STARTER = 'The app folder in this zip was not made from the Ambivo starter. ' +
  'Remove the app folder and import the zip again. Dev Studio rebuilds the app from the original.';

/** Where an app made elsewhere goes. It is read, never built or run: the app itself is rebuilt from the starter in app/. */
export const ORIGINAL_DIR = 'original';

/** The file every app made from the starter has, since the starter's first version. */
export const STARTER_MARKER = 'app/src/ambivo/SYNCED_FROM_NX.json';

/** The refusal for a zip with a brief and no app, when no brief file in it can be read. */
export const NO_BRIEF = 'This zip has no app, and its brief folder has no file Dev Studio can read. ' +
  'Import a zip with an app, or start a new app with the brief.';

export class ImportError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

/** "Stock-Room (1).zip" -> "Stock Room". Empty when nothing usable is left. */
export function nameFromFile(fileName) {
  const base = String(fileName || '').split(/[\\/]/).pop();
  return base.replace(/\.zip$/i, '').replace(/\s*\(\d+\)$/, '').replace(/-client$/i, '')
    .replace(/[-_]+/g, ' ').replace(/[^\p{L}\p{N} .()&']+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
}

/** The file name as it may be shown and recorded: no folders, plain characters, 100 at most. */
export function cleanFileName(fileName) {
  return String(fileName || '').split(/[\\/]/).pop().replace(/[^A-Za-z0-9 ._()-]+/g, '_').trim().slice(-100) || 'project.zip';
}

const AGAIN = 'Download the project again and import that file.';
const damaged = () => new ImportError(`This zip is damaged. ${AGAIN}`);
// eslint-disable-next-line no-control-regex
const shown = (p) => String(p).replace(/[\x00-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '?').slice(0, 120);

/** A Buffer as a reader. */
export function bufferReader(buf) {
  return { size: buf.length, read: async (pos, len) => buf.subarray(pos, Math.min(buf.length, pos + len)) };
}
const readerOf = (src) => (Buffer.isBuffer(src) ? bufferReader(src) : src);

/** Exactly `len` bytes at `pos`, or the zip is damaged. */
async function readExact(src, pos, len) {
  if (pos < 0 || len < 0 || pos + len > src.size) throw damaged();
  const b = await src.read(pos, len);
  if (b.length !== len) throw damaged();
  return b;
}

/** The zip's entries from its central directory: [{ name, raw, flags, method, crc, csize, size, offset, link, dir, exec }]. */
async function centralDirectory(src, limits) {
  const head = await src.read(0, Math.min(src.size, 22));
  if (src.size === 22 && head.readUInt32LE(0) === 0x06054b50) return { entries: [], cdStart: 0 };   // an empty zip
  if (src.size < 22 || head.readUInt32LE(0) !== 0x04034b50) {
    throw new ImportError('This file is not a zip file. Choose the zip you downloaded from Dev Studio.');
  }
  const tailStart = Math.max(0, src.size - 65557);
  const tail = await readExact(src, tailStart, src.size - tailStart);
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw damaged();
  const count = tail.readUInt16LE(eocd + 10);
  const cdSize = tail.readUInt32LE(eocd + 12);
  const cdStart = tail.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdStart === 0xffffffff || cdSize === 0xffffffff) throw new ImportError(`This zip is too large to read. ${AGAIN}`);
  // Folders count too, so a zip of 60,000 empty folders is refused before it is walked.
  if (count > limits.files * 2) throw new ImportError(`This zip has more than ${limits.files} files. Remove files the app does not need, then zip it again.`, 413);
  const eocdAt = tailStart + eocd;
  if (cdSize > MAX_CD || cdStart + cdSize > eocdAt) throw damaged();
  const cd = await readExact(src, cdStart, cdSize);
  const out = [];
  let p = 0;
  for (let n = 0; n < count; n++) {
    if (p + 46 > cd.length || cd.readUInt32LE(p) !== 0x02014b50) throw damaged();
    const nameLen = cd.readUInt16LE(p + 28), extraLen = cd.readUInt16LE(p + 30), commentLen = cd.readUInt16LE(p + 32);
    if (p + 46 + nameLen > cd.length) throw damaged();
    const madeBy = cd.readUInt16LE(p + 4) >> 8;
    const attr = cd.readUInt32LE(p + 38);
    const unixMode = madeBy === 3 ? attr >>> 16 : 0;
    const raw = Buffer.from(cd.subarray(p + 46, p + 46 + nameLen));
    const name = raw.toString('utf8');
    out.push({
      name, raw, flags: cd.readUInt16LE(p + 8), method: cd.readUInt16LE(p + 10), crc: cd.readUInt32LE(p + 16),
      csize: cd.readUInt32LE(p + 20), size: cd.readUInt32LE(p + 24), offset: cd.readUInt32LE(p + 42),
      link: (unixMode & 0o170000) === 0o120000,
      dir: name.endsWith('/') || (unixMode & 0o170000) === 0o040000 || (attr & 0x10) !== 0,
      exec: (unixMode & 0o111) !== 0,
    });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return { entries: out, cdStart };
}

/** A path inside the project, or null when it would leave it. "./a/b" -> "a/b". */
export function safePath(name) {
  const n = String(name);
  if (!n || n.includes('\\') || n.includes('\0') || n.startsWith('/') || /^[A-Za-z]:/.test(n)) return null;
  const parts = n.replace(/^(\.\/)+/, '').replace(/\/+$/, '').split('/');
  if (parts.some((x) => x === '..' || x === '' || x === '.')) return null;
  return parts.join('/');
}

/** Why a name cannot be a file name here, or null. */
function nameProblem(path) {
  // eslint-disable-next-line no-control-regex
  // Control characters, text that is not UTF-8, and the invisible marks that change how a name reads.
  if (/[\x00-\x1f\x7f\ufffd\u200b-\u200f\u202a-\u202e\u2066-\u2069]/.test(path)) return 'has a file name Dev Studio cannot read';
  if (Buffer.byteLength(path) > 1024) return 'has a file path longer than 1024 characters';
  const parts = path.split('/');
  if (parts.some((x) => Buffer.byteLength(x) > 255)) return 'has a file or folder name longer than 255 characters';
  if (parts.length > MAX_DEPTH) return `has folders more than ${MAX_DEPTH} levels deep`;
  return null;
}

/**
 * The paths that are also a folder of another path. Sorted with "/" as the lowest character (paths hold no
 * control characters), what is inside a folder comes right after it. Memory stays near the size of the names.
 */
function filesThatAreFolders(paths) {
  const sorted = [...paths].map((p) => p.replaceAll('/', '\0')).sort();
  const out = new Set();
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].startsWith(`${sorted[i - 1]}\0`)) out.add(sorted[i - 1].replaceAll('\0', '/'));
  }
  return out;
}

// What never moves between Dev Studios, by kind, for the note in the history. Compared in lower case.
const KINDS = [
  ['.env files', (parts) => parts.some((x) => x.startsWith('.env'))],
  ['Git history', (parts) => parts.includes('.git')],
  ['assistant settings', (parts) => parts.some((x) => x.startsWith('.claude') || x === '.codex' || x === '.mcp.json'
    // Personal instruction files the assistants read. Dev Studio and the starter never make them.
    || x === 'claude.local.md' || x === 'agents.override.md')],
  ['build output', (parts) => parts.some((x) => ['node_modules', 'dist', '.angular', 'coverage'].includes(x))],
  ['editor files', (parts) => parts.some((x) => ['.idea', '.vscode', '.ds_store', '__macosx'].includes(x))],
  ['zip files', (parts) => parts[parts.length - 1].endsWith('.zip')],
];
// Files an AI assistant reads as instructions. Inside original/ they are left out: the original is read as data,
// and its instructions could steer the assistant here. The app's own AGENTS.md (from the starter) is kept.
const INSTRUCTION_FILES = ['agents.md', 'claude.md', 'gemini.md', '.cursorrules', '.windsurfrules', 'copilot-instructions.md', '.clinerules'];
const isInstructionFile = (parts) => INSTRUCTION_FILES.includes(parts[parts.length - 1]) || parts.some((x) => x.startsWith('.cursor') || x.startsWith('.windsurf') || x === '.clinerules');
/** The kind of file left out, or null to keep it. */
export function leftOutKind(path) {
  const parts = path.toLowerCase().split('/');
  for (const [kind, test] of KINDS) if (test(parts)) return kind;
  return excluded(path) ? 'build output' : null;   // the download's own list, should it grow
}

/** The review certificate, at any depth: src/install/ambivo-certificate.json, app/src/install/..., ... */
const isCertificate = (path) => path === CERTIFICATE_FILE || path.endsWith(`/${CERTIFICATE_FILE}`);
/** The starter's copy: no certificate yet. */
export const EMPTY_CERTIFICATE = '{\n  "certificate": null\n}\n';
const isEmptyCertificate = (buf) => { try { return JSON.parse(buf.toString('utf8'))?.certificate === null; } catch { return false; } };

/**
 * Check the zip and choose its files, without unpacking anything.
 * Returns { entries, leftOut, leftOutKinds, top, ambivoApp, briefOnly, port, hasOriginal }: port is true for an app made elsewhere,
 * put in original/ and not rebuilt yet; hasOriginal is true whenever original/ comes in (a port, or a Download of one).
 * entries are { path, method, crc, csize, size, start, exec }
 * in zip order, with paths inside the project; top is the one folder the zip was in, or null.
 */
export async function planImport(input, limits = IMPORT_LIMITS) {
  const src = readerOf(input);
  const { entries, cdStart } = await centralDirectory(src, limits);
  const files = [];
  const ranges = [];
  let total = 0;
  for (const e of entries) {
    const path = safePath(e.name);
    if (path === null) throw new ImportError(`This zip has a file outside the project folder: ${shown(e.name)}. ${AGAIN}`);
    const problem = nameProblem(path);
    if (problem) throw new ImportError(`This zip ${problem}: ${shown(path)}. Rename it, then zip the project again.`);
    if (e.link) throw new ImportError(`This zip has a link: ${shown(path)}. Links cannot be imported. ${AGAIN}`);
    if (e.dir) continue;
    if (e.flags & 0x1) throw new ImportError('This zip has a password. Make a zip without a password and import it.');
    if (e.method !== 0 && e.method !== 8) throw new ImportError(`This zip uses a format Dev Studio cannot read. ${AGAIN}`);
    if (e.size === 0xffffffff || e.csize === 0xffffffff || e.offset === 0xffffffff) throw new ImportError(`This zip is too large to read. ${AGAIN}`);
    if (files.length >= limits.files) throw new ImportError(`This zip has more than ${limits.files} files. Remove files the app does not need, then zip it again.`, 413);
    if (e.size > limits.fileBytes) throw new ImportError(`${shown(path)} is larger than ${MB(limits.fileBytes)}. Remove it or make it smaller, then zip the project again.`, 413);
    if (e.size > RATIO_FROM && e.size > e.csize * MAX_RATIO) {
      throw new ImportError(`${shown(path)} unpacks to more than ${MAX_RATIO} times its size in the zip. Remove it, then zip the project again.`, 413);
    }
    total += e.size;
    if (total > limits.totalBytes) throw new ImportError(`The files in this zip add up to more than ${MB(limits.totalBytes)}. Remove large files, then zip the project again.`, 413);
    // The local header must agree with the central entry: same name, method and encryption.
    // Stored data is the file; deflate never grows data by more than a little.
    if (e.method === 0 ? e.csize !== e.size : e.csize > e.size + (e.size >> 6) + 1024) throw damaged();
    const lh = e.offset;
    if (lh + 30 + e.raw.length > cdStart) throw damaged();
    const local = await readExact(src, lh, 30 + e.raw.length);
    if (local.readUInt32LE(0) !== 0x04034b50) throw damaged();
    const nameLen = local.readUInt16LE(26);
    if (nameLen !== e.raw.length || local.readUInt16LE(8) !== e.method || (local.readUInt16LE(6) & 0x1) !== (e.flags & 0x1)
        || !local.subarray(30, 30 + nameLen).equals(e.raw)) throw damaged();
    const start = lh + 30 + nameLen + local.readUInt16LE(28);
    if (start + e.csize > cdStart) throw damaged();
    ranges.push([lh, start + e.csize]);
    files.push({ path, method: e.method, crc: e.crc, csize: e.csize, size: e.size, start, exec: e.exec });
  }
  // No two files may share data: one packed block listed many times would unpack many times.
  ranges.sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < ranges.length; i++) if (ranges[i][0] < ranges[i - 1][1]) throw damaged();

  // macOS adds __MACOSX/ (resource forks) to a zip made in Finder: left out before the folder check.
  let kept = files;
  // One folder around everything ("stock-room/app/...", or "stock-room/brief/..." with no app yet): read inside it. Dev Studio's app/ folder stays,
  // and so does a folder that is itself left out (.git/...): nothing in it is imported.
  let top = null;
  const firsts = new Set(kept.filter((f) => !f.path.startsWith('__MACOSX/')).map((f) => f.path.split('/')[0]));
  if (firsts.size === 1 && kept.every((f) => f.path.includes('/'))) {
    const t = [...firsts][0];
    const has = (rel) => kept.some((f) => f.path === `${t}/${rel}`);
    if (!leftOutKind(t) && (has('app/package.json') || (t !== 'app' && (has('package.json') || has('index.html') || kept.some((f) => f.path.startsWith(`${t}/app/`) || f.path.startsWith(`${t}/brief/`)))))) {
      top = t;
      kept = kept.filter((f) => f.path.startsWith(`${t}/`)).map((f) => ({ ...f, path: f.path.slice(t.length + 1) }));
    }
  }
  // The same path twice, or a file that is also a folder (app/a and app/a/b), cannot be unpacked.
  const seen = new Set();
  for (const f of files) {
    if (seen.has(f.path)) throw new ImportError(`This zip has ${shown(f.path)} twice. ${AGAIN}`);
    seen.add(f.path);
  }
  const both = filesThatAreFolders(seen);
  for (const f of files) {
    if (both.has(f.path)) throw new ImportError(`This zip has ${shown(f.path)} as a file and as a folder. ${AGAIN}`);
  }

  let leftOut = files.length - kept.length;
  const leftOutKinds = new Set(leftOut ? ['editor files'] : []);
  let out = [];
  for (const f of kept) {
    const kind = leftOutKind(f.path);
    if (kind) { leftOut++; leftOutKinds.add(kind); continue; }
    out.push(f);
  }
  if (!out.length) throw new ImportError('This zip has no project files in it. Choose the zip you downloaded from Dev Studio.');
  // Where the app is. Dev Studio's Download zips /work, so its app is in app/. Push to GitHub sends /work/app's
  // files, so a GitHub "Download ZIP" of a Dev Studio app (and a dev kit app made on a computer) has the app at
  // the top: it goes into app/, where Preview, Share and the review look. Only an app made from the starter goes there.
  const at = (p) => out.some((e) => e.path === p);
  const TOP_MARKER = STARTER_MARKER.slice('app/'.length);
  if (!at('app/package.json') && at('package.json') && at(TOP_MARKER)) out = out.map((e) => ({ ...e, path: `app/${e.path}` }));
  // A Download zip of a project that has a brief and no app yet is kept: it imports as a project with no app.
  // Only the brief and notes beside it.
  const briefOrNote = (p) => p.startsWith('brief/') || /^[^/]+\.(md|txt)$/i.test(p);
  const briefOnly = out.some((e) => e.path.startsWith('brief/')) && out.every((e) => briefOrNote(e.path));
  const inOriginal = (p) => p.startsWith(`${ORIGINAL_DIR}/`);
  const starterApp = at('app/angular.json') && at(STARTER_MARKER);
  let port = false;
  if (!briefOnly && !starterApp) {
    // Every Ambivo app is made from the starter, with no exception. An app made anywhere else (React, Vue, an
    // Angular app without the starter, a Lovable or Bolt export) comes in as the original: its files go into
    // original/, and the assistant rebuilds the app from the starter in app/, in phases. Nothing in original/
    // is built, served, reviewed or installed.
    const hasOriginal = out.some((e) => inOriginal(e.path));
    if (hasOriginal && out.some((e) => e.path.startsWith('app/'))) throw new ImportError(NOT_STARTER, 422);
    // A Download zip of a project that is being ported already has original/: it keeps its layout.
    if (!hasOriginal) out = out.map((e) => (e.path.startsWith('brief/') ? e : { ...e, path: `${ORIGINAL_DIR}/${e.path}` }));
    const web = (p) => inOriginal(p) && /(^|\/)(package\.json|index\.html)$/i.test(p);
    if (!out.some((e) => web(e.path))) throw new ImportError(NOT_WEB_APP, 422);
    port = true;
  }
  // The original, in any zip (a port, or a Download of one): its assistant instructions are left out, every time.
  const kept2 = [];
  for (const e of out) {
    if (inOriginal(e.path)) {
      const problem = nameProblem(e.path);
      if (problem) throw new ImportError(`This zip ${problem}: ${shown(e.path)}. Rename it, then zip the project again.`);
      if (isInstructionFile(e.path.toLowerCase().split('/'))) { leftOut++; leftOutKinds.add('assistant instructions'); continue; }
    }
    kept2.push(e);
  }
  out = kept2;
  // The project rebuilds an app made elsewhere: the original's rules go to the assistant in every phase.
  const hasOriginal = out.some((e) => inOriginal(e.path));
  // Whether the app has its objects file yet (src/install/app-objects.json). Review asks for it; the
  // assistant adds it when it registers the app.
  const ambivoApp = !port && out.some((e) => e.path === 'src/install/app-objects.json' || e.path.endsWith('/src/install/app-objects.json'));
  return { entries: out, leftOut, leftOutKinds: [...leftOutKinds], top, ambivoApp, briefOnly, port, hasOriginal };
}

/** One file's bytes, unpacked off the event loop, size and CRC-32 checked. */
export async function unpackEntry(input, e) {
  const data = await readExact(readerOf(input), e.start, e.csize);
  let content;
  if (e.method === 0) content = data;
  else if (e.size === 0) content = Buffer.alloc(0);
  else {
    // The declared size bounds the output: a file that unpacks larger than it says is refused.
    try { content = await inflate(data, { maxOutputLength: e.size }); } catch { throw damaged(); }
  }
  if (content.length !== e.size || crc32(content) !== e.crc) throw damaged();
  return content;
}

/** What a file becomes in the project: the certificate is reset. Returns { content, certificateRemoved }. */
export function finalContent(path, content) {
  if (!isCertificate(path)) return { content, certificateRemoved: false };
  return { content: Buffer.from(EMPTY_CERTIFICATE), certificateRemoved: !isEmptyCertificate(content) };
}

/**
 * The project's files as a tar, one file at a time. onFile(path, content, { certificateRemoved }) sees
 * each file as it goes in.
 * Throws ImportError when a file is damaged; what was yielded before then is incomplete.
 */
export async function* importTar(input, plan, { onFile = () => {} } = {}) {
  const buf = readerOf(input);
  for (const e of plan.entries) {
    const r = finalContent(e.path, await unpackEntry(buf, e));
    const { content } = r;
    onFile(e.path, content, r);
    yield tarHeaders(e.path, content.length, isCertificate(e.path) ? '100644' : e.exec ? '100755' : '100644');
    yield content;
    yield pad(content.length);
  }
  yield Buffer.alloc(1024);
}

/**
 * Every file at once: { files: [{ path, content, mode }], leftOut, leftOutKinds, certificateRemoved, top }.
 * For tests and small zips; the import route streams with importTar instead.
 */
export async function importFiles(input, limits = IMPORT_LIMITS) {
  const buf = readerOf(input);
  const plan = await planImport(buf, limits);
  const files = [];
  let certificateRemoved = false;
  for (const e of plan.entries) {
    const r = finalContent(e.path, await unpackEntry(buf, e));
    certificateRemoved ||= r.certificateRemoved;
    files.push({ path: e.path, content: Buffer.from(r.content), mode: isCertificate(e.path) ? '100644' : e.exec ? '100755' : '100644' });
  }
  return { files, leftOut: plan.leftOut, leftOutKinds: plan.leftOutKinds, certificateRemoved, top: plan.top, ambivoApp: plan.ambivoApp, port: plan.port };
}

// ---- a plain tar of regular files, for the driver to unpack in /work ----

function header(name, size, mode, type = '0') {
  const h = Buffer.alloc(512);
  // Bytes, not characters: a long name in a multibyte script must not run into the next fields.
  Buffer.from(name, 'utf8').copy(h, 0, 0, 100);
  h.write(`${mode === '100755' ? '0000755' : '0000644'}\0`, 100); h.write('0001750\0', 108); h.write('0001750\0', 116);
  h.write(size.toString(8).padStart(11, '0') + '\0', 124);
  h.write('00000000000\0', 136);
  h.write('        ', 148);
  h.write(type, 156);
  h.write('ustar\0', 257); h.write('00', 263);
  let sum = 0;
  for (const b of h) sum += b;
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
  return h;
}
const pad = (n) => Buffer.alloc((512 - (n % 512)) % 512);

/** The header(s) of one file. A path over 99 bytes gets a pax "path" record, and a plain name in the header. */
function tarHeaders(path, size, mode) {
  if (Buffer.byteLength(path) <= 99) return header(path, size, mode);
  const rec = (len) => `${len} path=${path}\n`;
  let len = Buffer.byteLength(rec(0));
  while (Buffer.byteLength(rec(len)) !== len) len = Buffer.byteLength(rec(len));
  const body = Buffer.from(rec(len), 'utf8');
  return Buffer.concat([header('PaxHeader', body.length, '100644', 'x'), body, pad(body.length), header('pax-long-name', size, mode)]);
}

/** files: [{ path, content, mode }] -> a tar. */
export function tarOfFiles(files) {
  const out = [];
  for (const f of files) out.push(tarHeaders(f.path, f.content.length, f.mode), f.content, pad(f.content.length));
  out.push(Buffer.alloc(1024));
  return Buffer.concat(out);
}
