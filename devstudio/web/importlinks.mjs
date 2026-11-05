// Copyright (c) 2026 Ambivo, Inc. Licensed under the Ambivo Developer Kit License. See LICENSE.
// Upload links for Import project: a zip over the direct-upload limit (IMPORT_MAX, 50 MB) goes from the
// browser straight to this Dev Studio's own state bucket, up to LINK_MAX (500 MB). Server mode with S3 only.
//
//   1. POST /api/projects/import/link     Dev Studio checks the person (as for a direct import), writes a
//                                          ticket and answers a presigned PUT for one object, valid 1 hour.
//   2. PUT <link>                          the browser uploads the zip to S3. The link fixes the key, the
//                                          size (Content-Length is signed) and the Content-Type.
//   3. POST /api/projects/import/link/<t>  Dev Studio claims the ticket, copies exactly the version it saw to
//                                          a temp file, imports it through the same checks and streamed tar
//                                          as a direct upload, then deletes every version, success or not.
//
// Objects, all under imports/ (one lifecycle rule and the sweeper cover them):
//   imports/<issued ms>-<32 hex>.zip    the upload. Encrypted by the bucket's own KMS key (default SSE).
//   imports/<issued ms>-<32 hex>.json   the ticket: { uid, file, size, name, assistant, issued }. No contents.
//   imports/<issued ms>-<32 hex>.used   the claim: { server, at, lease }, written with If-None-Match: *, so
//                                        one server imports a ticket at a time. A claim whose lease ran out
//                                        (its server died mid-import) can be taken over with If-Match.
// The 128-bit random part makes keys unguessable; nothing lists imports/ for a person. The issue time in
// the key lets the sweeper judge age without reading anything.
//
// A presigned URL cannot be taken back: until it expires, the holder can PUT the same key again, even
// after the import. So deletion is by version, everywhere (the bucket is versioned): after an import,
// every version and delete marker of the ticket's three keys goes (s3:ListBucketVersions,
// s3:DeleteObjectVersion), and the sweeper does the same for any ticket issued more than SWEEP_AFTER_MS ago
// and not being imported. With the sweeper every SWEEP_EVERY_MS, anything left behind is gone within
// 2 hours of the link being made (see CLEANUP_WITHIN_MS). The bucket's lifecycle rule on imports/ (1 day,
// the shortest S3 allows) is the backstop.
import { randomBytes } from 'node:crypto';
import { createWriteStream, mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { open, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { ConflictError } from './objects.mjs';

export const LINK_SECONDS = 3600;
export const CLAIM_GRACE_MS = 5 * 60 * 1000;     // an upload S3 accepted near the end of the hour may finish after it
export const LEASE_MS = 30 * 60 * 1000;          // how long a claim holds a ticket without its server
export const SWEEP_AFTER_MS = LINK_SECONDS * 1000 + 10 * 60 * 1000;
export const SWEEP_EVERY_MS = 10 * 60 * 1000;
// Worst case: claimed at the last moment (1 h + grace), held by a dead server for the lease, then the next sweep.
export const CLEANUP_WITHIN_MS = LINK_SECONDS * 1000 + CLAIM_GRACE_MS + LEASE_MS + SWEEP_EVERY_MS;
export const LINKS_PER_HOUR = 5;
export const TICKET = /^(\d{13})-([a-f0-9]{32})$/;
const PREFIX = 'imports/';
const keyOf = (ticket, ext) => `${PREFIX}${ticket}.${ext}`;
export const linksTriesKey = (uid) => `ratelimit/import-links/${String(uid).replace(/[^A-Za-z0-9_-]/g, '_')}.json`;

export const EXPIRED = 'The upload link ended after 1 hour. Import the file again.';
const NOT_KNOWN = 'This upload link is not known here. Import the file again.';
const NOT_ARRIVED = 'The file did not arrive. Import the file again.';
const OTHER_SIZE = 'The file that arrived has a different size. Import the file again.';
const IN_PROGRESS = 'This file is being imported now. Wait a few minutes, then look for it in your list of apps.';

export class LinkError extends Error {
  constructor(status, message, extra = {}) { super(message); this.status = status; this.extra = extra; }
}

/** A file on disk as a reader for importzip.mjs: { size, read(position, length), close() }. */
export async function fileReader(path) {
  const fh = await open(path, 'r');
  const { size } = await fh.stat();
  return {
    size,
    async read(pos, len) {
      const b = Buffer.alloc(Math.max(0, Math.min(len, size - pos)));
      if (!b.length) return b;
      const { bytesRead } = await fh.read(b, 0, b.length, pos);
      return b.subarray(0, bytesRead);
    },
    close: () => fh.close(),
  };
}

/** Free bytes on the disk that holds `dir`. */
export async function diskFree(dir) {
  const s = await statfs(dir);
  return s.bavail * s.bsize;
}

export function createImportLinks({ objects, tmpDir, log = console.log, now = () => Date.now() }) {
  mkdirSync(tmpDir, { recursive: true, mode: 0o700 });
  const server = randomBytes(6).toString('hex');   // this server, in its claims

  /** Count a link for this person (in S3, so every server and a restart see it). Throws LinkError at the limit. */
  async function countLink(uid) {
    const key = linksTriesKey(uid);
    for (let attempt = 0; attempt < 3; attempt++) {
      const t = now();
      const o = await objects.get(key);
      let saved = [];
      try { saved = o ? JSON.parse(o.body.toString('utf8')).links ?? [] : []; } catch { saved = []; }
      const recent = (Array.isArray(saved) ? saved : []).filter((x) => typeof x === 'number' && t - x < 3600_000);
      if (recent.length >= LINKS_PER_HOUR) {
        throw new LinkError(429, `You made ${LINKS_PER_HOUR} upload links in the last hour. Wait one hour, then import the file again.`);
      }
      try {
        await objects.put(key, JSON.stringify({ links: [...recent, t] }), { contentType: 'application/json', ...(o?.etag ? { ifMatch: o.etag } : { ifNoneMatch: '*' }) });
        return;
      } catch (err) { if (!(err instanceof ConflictError)) throw err; }   // another server counted one: read again
    }
    throw new LinkError(429, 'Dev Studio is busy with other uploads. Wait one minute, then import the file again.');
  }

  /** A link for one upload. Returns { ticket, upload: { url, method, headers }, expiresAt }. */
  async function issue({ uid, file, size, name, assistant }) {
    await countLink(uid);
    const t = now();
    const ticket = `${t}-${randomBytes(16).toString('hex')}`;
    await objects.put(keyOf(ticket, 'json'), JSON.stringify({ uid: String(uid), file, size, name, assistant, issued: t }),
      { contentType: 'application/json', ifNoneMatch: '*' });
    const link = await objects.presignPut(keyOf(ticket, 'zip'), { expiresSec: LINK_SECONDS, contentLength: size, contentType: 'application/zip', now: new Date(t) });
    return { ticket, upload: { url: link.url, method: 'PUT', headers: link.headers }, expiresAt: link.expiresAt };
  }

  /**
   * Take a ticket for an import. `check(rec)` runs first and may refuse ([status, body]) without using the
   * ticket up: the person can fix it (save a key, delete an app) and press Import again.
   * Returns { rec, versionId } or { refused: [status, body] }. Throws LinkError with a sentence for the page.
   * Someone else's ticket answers like a missing one.
   */
  async function claim(uid, ticket, check = async () => null) {
    const m = TICKET.exec(String(ticket || ''));
    if (!m) throw new LinkError(404, NOT_KNOWN);
    const issued = Number(m[1]);
    const late = now() - issued > LINK_SECONDS * 1000 + CLAIM_GRACE_MS;
    const got = await objects.get(keyOf(ticket, 'json'));
    let rec = null;
    try { rec = got ? JSON.parse(got.body.toString('utf8')) : null; } catch { rec = null; }
    if (!rec || rec.uid !== String(uid)) throw late ? new LinkError(410, EXPIRED, { expired: true }) : new LinkError(404, NOT_KNOWN);
    if (late) { await remove(ticket); throw new LinkError(410, EXPIRED, { expired: true }); }
    const refused = await check(rec);
    if (refused) return { refused };
    const head = await objects.head(keyOf(ticket, 'zip'));
    if (!head) throw new LinkError(409, NOT_ARRIVED);
    if (head.size !== rec.size) { await remove(ticket); throw new LinkError(400, OTHER_SIZE); }
    const lease = JSON.stringify({ server, at: now(), lease: now() + LEASE_MS });
    try {
      await objects.put(keyOf(ticket, 'used'), lease, { contentType: 'application/json', ifNoneMatch: '*' });
    } catch (err) {
      if (!(err instanceof ConflictError)) throw err;
      // Claimed before. A live lease means an import is running; a lapsed one, that its server stopped.
      const cur = await objects.get(keyOf(ticket, 'used'));
      let held = null;
      try { held = cur ? JSON.parse(cur.body.toString('utf8')) : null; } catch { held = null; }
      if (cur && held && Number(held.lease) > now()) throw new LinkError(409, IN_PROGRESS);
      try {
        await objects.put(keyOf(ticket, 'used'), lease, { contentType: 'application/json', ...(cur ? { ifMatch: cur.etag } : { ifNoneMatch: '*' }) });
      } catch (e2) {
        if (e2 instanceof ConflictError) throw new LinkError(409, IN_PROGRESS);
        throw e2;
      }
      log(`import link ${ticket.slice(0, 13)}: took over a lapsed claim`);
    }
    return { rec, versionId: head.versionId };
  }

  /** Copy exactly the claimed version to a temp file (0600), refusing more than `size` bytes. Returns its path. */
  async function download(ticket, size, versionId) {
    const body = await objects.getStream(keyOf(ticket, 'zip'), versionId ? { versionId } : {});
    if (!body) throw new LinkError(409, NOT_ARRIVED);
    const file = join(tmpDir, `${ticket}.zip`);
    let n = 0;
    const cap = new Transform({ transform(c, _e, cb) { n += c.length; cb(n > size ? new LinkError(400, OTHER_SIZE) : null, c); } });
    try {
      await pipeline(body, cap, createWriteStream(file, { mode: 0o600 }));
    } catch (err) { try { unlinkSync(file); } catch {} throw err; }
    if (n !== size) { try { unlinkSync(file); } catch {} throw new LinkError(400, OTHER_SIZE); }
    return file;
  }

  /** Delete every version and delete marker of these keys' objects. Falls back to plain deletes. */
  async function deleteAll(prefix, keys) {
    let versions;
    try { versions = await objects.listVersions(prefix); } catch (err) {
      log(`import cleanup: listing versions under ${prefix.slice(0, 21)}: ${err.message}; deleting without versions`);
      for (const k of keys) { try { await objects.delete(k); } catch (e) { log(`import cleanup: ${e.message}`); } }
      return keys.length;
    }
    let n = 0;
    for (const v of versions) {
      if (keys && !keys.includes(v.key)) continue;
      try { await objects.delete(v.key, { versionId: v.versionId }); n++; } catch (err) { log(`import cleanup: ${err.message}`); }
    }
    return n;
  }

  /** The upload, its ticket and its claim, every version. Never throws. */
  async function remove(ticket) {
    try { await deleteAll(`${PREFIX}${ticket}.`, ['zip', 'json', 'used'].map((x) => keyOf(ticket, x))); }
    catch (err) { log(`import link ${ticket.slice(0, 13)}: cleanup: ${err.message}`); }
  }

  /**
   * Delete everything under imports/ issued more than SWEEP_AFTER_MS ago, every version, unless an import of
   * it is running (a live claim). Keys Dev Studio did not make go too. Then old temp files. Returns how many.
   */
  async function sweep() {
    const t = now();
    let n = 0;
    let versions;
    try { versions = await objects.listVersions(PREFIX); } catch (err) {
      log(`import sweep: listing versions: ${err.message}; deleting current objects only`);
      versions = (await objects.list(PREFIX)).map((key) => ({ key, versionId: null }));
    }
    const groups = new Map();   // ticket (or the key itself) -> versions
    for (const v of versions) {
      const m = /^imports\/(\d{13}-[a-f0-9]{32})\.(zip|json|used)$/.exec(v.key);
      const g = m ? m[1] : v.key;
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(v);
    }
    for (const [g, list] of groups) {
      const m = TICKET.exec(g);
      if (m && t - Number(m[1]) <= SWEEP_AFTER_MS) continue;
      if (m && list.some((v) => v.key.endsWith('.used') && !v.deleteMarker)) {
        const cur = await objects.get(keyOf(g, 'used')).catch(() => null);
        let held = null;
        try { held = cur ? JSON.parse(cur.body.toString('utf8')) : null; } catch { held = null; }
        if (held && Number(held.lease) > t) continue;   // an import is running
      }
      for (const v of list) {
        try { await objects.delete(v.key, v.versionId ? { versionId: v.versionId } : {}); n++; } catch (err) { log(`import sweep: ${err.message}`); }
      }
    }
    for (const f of (() => { try { return readdirSync(tmpDir); } catch { return []; } })()) {
      try { if (t - statSync(join(tmpDir, f)).mtimeMs > SWEEP_AFTER_MS) { unlinkSync(join(tmpDir, f)); n++; } } catch { /* gone */ }
    }
    if (n) log(`import sweep: ${n} old upload objects or files deleted`);
    return n;
  }

  return { issue, claim, download, remove, sweep, tmpDir };
}
