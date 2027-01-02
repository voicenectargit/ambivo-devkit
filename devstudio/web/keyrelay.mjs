// Copyright (c) 2026 Ambivo, Inc. Licensed under the Ambivo Developer Kit License. See LICENSE.
// The key relay: a person's Claude or OpenAI key never enters a project's container.
//
// Each message the assistant runs gets a token of its own, made here, bound to one project, one user
// and that one run. The container gets only the token and a base URL that points back at Dev Studio:
//
//   Claude Code, API key       ANTHROPIC_API_KEY=<token>        ANTHROPIC_BASE_URL=<relay>/key-relay/<project>
//   Claude Code, subscription  CLAUDE_CODE_OAUTH_TOKEN=<token>  ANTHROPIC_BASE_URL=<relay>/key-relay/<project>
//   Codex                      OPENAI_API_KEY=<token>           -c model_providers.devstudio.base_url=<relay>/key-relay/<project>/v1
//
// Claude Code sends the token as x-api-key (API key) or as Authorization: Bearer (subscription, with
// the oauth beta header); Codex as Authorization: Bearer. The relay (handle) takes the token from either
// header, checks it, drops every header the container sent except a short allow-list, adds the real key
// for that token's provider, and streams the answer back as it arrives.
//
// A token is refused (401, the same answer whatever the reason) when it is unknown, revoked, past its
// hard lifetime, for another project, or used from a second address. It is revoked when its run ends
// (close or spawn error), when its project is deleted, and when its owner saves, replaces or deletes
// their key or loses access. Tokens live in memory only, so a restart revokes every one.
//
// What the token cannot protect: code in the container can read it while the run goes (from the
// assistant's environment, or /proc/<pid>/environ: same user), and use it from inside the container.
// So each token has a spending cap: the relay reads the usage in every answer as it streams by, prices
// it (an estimate, see PRICES), and refuses calls once the run's cap is spent. A call the container leaves
// before its usage arrived is counted by estimate (unfinishedUsage). It also caps calls in
// flight at once, refuses requests that would make the provider fetch a URL or reach an MCP server,
// and never follows a redirect (which would carry the key to another host).
//
// Nothing here logs a key, a token, or a request or answer body.
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';

/** The longest a token lives, even if its run never ends: 6 hours. */
export const RELAY_MAX_MS = 6 * 3600 * 1000;
/** The largest request the relay forwards. The Anthropic Messages API takes up to 32 MB. */
export const RELAY_MAX_BODY = 32 << 20;
/** Calls one token may have in flight at once. Claude Code runs a few in parallel (sub-agents). */
export const RELAY_MAX_INFLIGHT = 8;
/** A run's spending cap when its project sets no phase budget, in US dollars (an estimate). */
export const RELAY_RUN_USD = 50;
/** The prefix of every relay token, so one is easy to recognise (and to scrub) in text. */
export const TOKEN_PREFIX = 'dsr_';
const TOKEN_RE = /^dsr_[A-Za-z0-9_-]{43}$/;

/** Where each provider's calls go, and which method + path pairs the relay forwards there. */
export const UPSTREAM = {
  anthropic: {
    base: 'https://api.anthropic.com',
    // Claude Code's model calls. It adds ?beta=true to every one.
    routes: [['POST', /^\/v1\/messages$/], ['POST', /^\/v1\/messages\/count_tokens$/]],
    query: /^(beta=true)?$/,
  },
  openai: {
    base: 'https://api.openai.com',
    // Codex's model calls (Responses API over HTTPS; its WebSocket transport is off for this provider).
    routes: [['POST', /^\/v1\/responses$/], ['POST', /^\/v1\/responses\/compact$/]],
    query: /^$/,
  },
};

// Request headers the container may send on. Everything else is dropped, above all any
// Authorization, x-api-key, Cookie, OpenAI-Organization or OpenAI-Project it sent.
const PASS_REQUEST = {
  anthropic: /^(content-type|accept|user-agent|anthropic-version|anthropic-beta|x-app|x-claude-code-session-id|x-stainless-[a-z-]+)$/,
  openai: /^(content-type|accept|user-agent|originator|version|session-id|thread-id|x-client-request-id|x-codex-[a-z-]+|openai-beta)$/,
};
// Answer headers sent back: the type, request ids, and the rate-limit and retry headers both clients read.
const PASS_RESPONSE = /^(content-type|retry-after|retry-after-ms|request-id|x-request-id|anthropic-ratelimit-[a-z0-9-]+|x-ratelimit-[a-z0-9-]+|openai-processing-ms|x-should-retry)$/;

// Betas the relay drops: they let the provider reach out (MCP, URL fetch, code containers, files).
// Claude Code works without them; the request checks below refuse the matching request fields anyway.
const DROP_BETA = /^(mcp-client|mcp-servers|web-fetch|code-execution|files-api|skills|computer-use)/;

/**
 * Prices per million tokens, US dollars, for the spending cap only (Claude Code reports the real cost
 * itself). First match wins; an unknown Claude model is priced as the most expensive. Cache writes are
 * 1.25x input (5 minutes) or 2x (1 hour), cache reads 0.1x; fast mode doubles. OpenAI: one deliberately
 * high price for every model.
 */
export const PRICES = {
  anthropic: [[/^claude-(fable|mythos)/, 10, 50], [/^claude-opus-5-5/, 4, 20], [/^claude-opus/, 5, 25],
    [/^claude-sonnet-5/, 2, 10], [/^claude-sonnet/, 3, 15], [/^claude-haiku-5-5/, 0.5, 2.5], [/^claude-haiku/, 1, 5], [/./, 10, 50]],
  openai: [[/./, 5, 40]],
};
const n = (x) => (Number.isFinite(Number(x)) && Number(x) > 0 ? Number(x) : 0);

/** The estimated cost in US dollars of one answer's usage. */
export function priceOf(provider, model, u = {}) {
  const [, pin, pout] = PRICES[provider].find(([re]) => re.test(String(model || '')));
  if (provider === 'openai') {
    const cached = Math.min(n(u.input_tokens_details?.cached_tokens), n(u.input_tokens));
    return ((n(u.input_tokens) - cached) * pin + cached * pin * 0.1 + n(u.output_tokens) * pout) / 1e6;
  }
  const w1h = n(u.cache_creation?.ephemeral_1h_input_tokens);
  const w5m = Math.max(n(u.cache_creation_input_tokens) - w1h, 0);
  const usd = (n(u.input_tokens) * pin + w5m * pin * 1.25 + w1h * pin * 2 + n(u.cache_read_input_tokens) * pin * 0.1
    + n(u.output_tokens) * pout) / 1e6;
  return u.speed === 'fast' ? usd * 2 : usd;
}

/** Output tokens a second, and tokens for one attached picture or file, for a call left unfinished. */
const UNFINISHED_TOKENS_PER_SECOND = 100;
const ATTACHMENT_TOKENS = 1600;

/** About how many input tokens a request holds: a quarter of its text, and a fixed count per attachment. */
function inputEstimate(parsed) {
  let attached = 0;
  const text = JSON.stringify(parsed, (k, v) => {
    if (typeof v !== 'string' || v.length < 1000 || !(k === 'data' || v.startsWith('data:'))) return v;
    attached++;
    return '';
  });
  return Math.ceil(text.length / 4) + attached * ATTACHMENT_TOKENS;
}

/**
 * The usage to count for a call the client left before the provider reported it. The provider bills what
 * it read and what it had written by then. Input: as reported, else estimated from the request. Output:
 * the larger of the text seen and the time the call ran (thinking is not always in the stream), never
 * more than the request allowed.
 */
export function unfinishedUsage(usage, parsed, chars, seconds) {
  const most = n(parsed?.max_tokens ?? parsed?.max_output_tokens) || 128_000;
  const written = Math.min(most, Math.max(Math.ceil(chars / 4), Math.ceil(seconds * UNFINISHED_TOKENS_PER_SECOND)));
  return { ...usage, input_tokens: usage.input_tokens ?? inputEstimate(parsed),
    output_tokens: Math.max(n(usage.output_tokens), written), ...(parsed?.speed === 'fast' ? { speed: 'fast' } : {}) };
}

/**
 * Why the relay will not forward this request body, or ''. Refused: anything that makes the provider
 * fetch a URL or reach a server of the request's choosing (MCP servers and toolsets, server-side web
 * fetch, code execution containers, url image and document sources; OpenAI: MCP, web search, code
 * interpreter, computer use, file search, image generation, http image or file URLs) and OpenAI
 * background runs. Kept: Anthropic web_search (Claude Code's WebSearch tool), tool search, advisor, and
 * every client tool. Checked against what Claude Code 2.1 and Codex 0.160 send.
 */
export function requestProblem(provider, j) {
  if (!j || typeof j !== 'object' || Array.isArray(j)) return 'the body is not a JSON object';
  let found = '';
  const walk = (v, depth) => {
    if (found || depth > 64 || !v || typeof v !== 'object') return;
    if (Array.isArray(v)) { for (const x of v) walk(x, depth + 1); return; }
    if (v.source && typeof v.source === 'object' && v.source.type === 'url') { found = 'a url source'; return; }
    for (const k of ['image_url', 'file_url']) {
      const u = typeof v[k] === 'string' ? v[k] : v[k]?.url;
      if (typeof u === 'string' && /^\s*https?:/i.test(u)) { found = `an ${k} on the web`; return; }
    }
    // A tool's arguments and schema are data the model wrote or the client declared, never fetched.
    // (Anthropic: a tool_use block's input and a tool's input_schema; OpenAI: a tool's parameters. OpenAI's
    // own top-level `input` is the conversation and is checked.)
    const skip = provider === 'anthropic' ? ['input', 'input_schema'] : ['parameters'];
    for (const [k, x] of Object.entries(v)) if (!skip.includes(k)) walk(x, depth + 1);
  };
  const tools = Array.isArray(j.tools) ? j.tools : [];
  if (provider === 'anthropic') {
    if (j.mcp_servers !== undefined) return 'mcp_servers';
    if (j.container !== undefined) return 'container';
    const bad = tools.find((t) => /^(web_fetch|mcp_toolset|code_execution|bash_code_execution|text_editor_code_execution|computer)/.test(String(t?.type || '')));
    if (bad) return `the ${bad.type} tool`;
  } else {
    if (j.background === true) return 'background';
    const bad = tools.find((t) => /^(mcp|web_search|code_interpreter|computer|file_search|image_generation|connector)/.test(String(t?.type || '')));
    if (bad) return `the ${bad.type} tool`;
  }
  walk(j, 0);
  return found;
}

/**
 * Reads the usage out of an answer as its bytes pass (SSE or JSON), without holding the answer back.
 * finish() returns { model, usage } with the last values seen, whether the provider's final usage arrived
 * (final), and how many characters of the answer's text went by (chars).
 */
function meter(provider, model) {
  let text = '', usage = {}, json = '', jsonOk = true, final = false, chars = 0;
  const dec = new TextDecoder();
  const take = (o) => {
    if (!o || typeof o !== 'object') return;
    if (provider === 'anthropic') {
      if (o.type === 'message_start' && o.message) { model = o.message.model || model; Object.assign(usage, o.message.usage || {}); }
      else if (o.type === 'message_delta' && o.usage) { Object.assign(usage, o.usage); final = true; }
      else if (o.type === 'message' && o.usage) { model = o.model || model; Object.assign(usage, o.usage); final = true; }
      else if (o.type === 'content_block_delta') chars += String(o.delta?.text ?? o.delta?.thinking ?? o.delta?.partial_json ?? '').length;
    } else if (o.response?.usage) { model = o.response.model || model; usage = { ...o.response.usage }; final = true; }
    else if (o.object === 'response' && o.usage) { model = o.model || model; usage = { ...o.usage }; final = true; }
    else if (typeof o.delta === 'string') chars += o.delta.length;
  };
  return {
    feed(chunk, sse) {
      const t = dec.decode(chunk, { stream: true });
      if (!sse) { if (jsonOk) { json += t; if (json.length > (16 << 20)) { jsonOk = false; json = ''; } } return; }
      text += t;
      let i;
      while ((i = text.indexOf('\n')) >= 0) {
        const line = text.slice(0, i).trim();
        text = text.slice(i + 1);
        if (line.startsWith('data:') && (line.includes('usage') || line.includes('delta'))) { try { take(JSON.parse(line.slice(5))); } catch { /* not JSON */ } }
      }
      if (text.length > (4 << 20)) text = '';   // a line this long carries no usage
    },
    finish() {
      if (jsonOk && json) { try { take(JSON.parse(json)); } catch { /* not JSON */ } }
      return { model, usage, final, chars };
    },
  };
}

/** Required for a Claude subscription token (`claude setup-token`). Claude Code sends it; added if missing. */
const OAUTH_BETA = 'oauth-2025-04-20';

const hash = (t) => createHash('sha256').update(String(t)).digest();

/** The token a client sent: x-api-key, or Authorization: Bearer. '' when neither. */
function sentToken(req) {
  const k = req.headers['x-api-key'];
  if (typeof k === 'string' && k) return k.trim();
  const m = /^Bearer\s+(\S+)\s*$/i.exec(String(req.headers.authorization || ''));
  return m ? m[1] : '';
}

/** Replace every copy of each secret in `text` (strings only). */
export function scrub(text, secrets) {
  let out = String(text ?? '');
  for (const s of secrets) if (s && s.length >= 8) out = out.split(s).join('[hidden]');
  return out;
}

/**
 * @param fetchImpl    the upstream fetch (tests pass a fake)
 * @param maxMs        a token's hard lifetime (RELAY_MAX_MS)
 * @param maxBody      the largest request forwarded (RELAY_MAX_BODY)
 * @param trustForwardedFor  server mode: web is reached only through Caddy, which sets X-Forwarded-For
 *                     to the address it saw. Elsewhere the socket's own address is used.
 */
export function createKeyRelay({ fetchImpl = fetch, log = console.log, now = Date.now, maxMs = RELAY_MAX_MS,
  maxBody = RELAY_MAX_BODY, trustForwardedFor = false, upstream = UPSTREAM, maxInflight = RELAY_MAX_INFLIGHT,
  runUsd = RELAY_RUN_USD } = {}) {
  // sha256(token) hex -> { projectId, userId, provider, kind, until, addr, hash, capUsd, spent, inflight, onSpend, key() }
  const live = new Map();

  function sweep() {
    const t = now();
    for (const [h, r] of live) if (!(r.until > t)) live.delete(h);
  }

  /**
   * A token for one run. `key` is the real key, kept in a closure (never an enumerable field, so a
   * record printed or serialised by mistake does not show it). `capUsd`: what this run may spend
   * (default runUsd). `onSpend(usd)`: called with each answer's estimated cost. Returns
   * { token, revoke, spent() }.
   */
  function issue({ projectId, userId, provider, key, capUsd = runUsd, onSpend = null }) {
    if (!upstream[provider]) throw new Error(`key relay: unknown provider ${provider}`);
    const real = String(key || '').trim();
    if (!real) throw new Error('key relay: no key');
    sweep();
    const token = `${TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
    const h = hash(token).toString('hex');
    const kind = provider === 'anthropic' && real.startsWith('sk-ant-oat') ? 'subscription' : 'api';
    const rec = { projectId: String(projectId), userId: String(userId), provider, kind, until: now() + maxMs, addr: null,
      hash: hash(token), capUsd: Number(capUsd) > 0 ? Number(capUsd) : runUsd, spent: 0, inflight: 0, onSpend };
    Object.defineProperty(rec, 'key', { value: () => real, enumerable: false });
    live.set(h, rec);
    return { token, revoke: () => { live.delete(h); }, spent: () => rec.spent };
  }

  function revokeWhere(fn) {
    let n = 0;
    for (const [h, r] of live) if (fn(r)) { live.delete(h); n++; }
    return n;
  }
  const revokeProject = (projectId) => revokeWhere((r) => r.projectId === String(projectId));
  const revokeUser = (userId, provider = null) => revokeWhere((r) => r.userId === String(userId) && (!provider || r.provider === provider));
  const revokeAll = () => { const n = live.size; live.clear(); return n; };

  /** The address a call came from. */
  function addrOf(req) {
    if (trustForwardedFor) {
      const xff = String(req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean);
      if (xff.length) return xff.at(-1);
    }
    return String(req.socket?.remoteAddress || '');
  }

  /** The record a token opens, or null. The lookup is by hash; the compare is constant time. */
  function find(token, projectId) {
    if (!TOKEN_RE.test(token)) return null;
    const hb = hash(token);
    const r = live.get(hb.toString('hex'));
    if (!r) return null;
    // Found by its hash, so the lookup reveals nothing about the token itself; the final check is constant time.
    if (!timingSafeEqual(hb, r.hash)) return null;
    if (!(r.until > now())) { live.delete(hb.toString('hex')); return null; }
    if (r.projectId !== String(projectId)) return null;
    return r;
  }

  const send = (res, code, body, headers = {}) => {
    if (res.headersSent) { res.destroy(); return; }
    res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers });
    res.end(JSON.stringify(body));
  };
  const refuse = (res) => send(res, 401, { type: 'error', error: { type: 'authentication_error', message: 'Not allowed' } });

  /** Read the request body, refusing past `max` bytes without reading the rest. */
  async function body(req, max) {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > max) throw Object.assign(new Error('too large'), { status: 413 });
    const chunks = [];
    let n = 0;
    for await (const c of req) {
      n += c.length;
      if (n > max) throw Object.assign(new Error('too large'), { status: 413 });
      chunks.push(c);
    }
    return Buffer.concat(chunks);
  }

  /**
   * One relayed call: /key-relay/<projectId><path>?<query>. Answers 401 for any token problem, 404 for a
   * method and path the relay does not forward, 413 past the size cap, 502 when the provider cannot be
   * reached; otherwise the provider's own status, headers (allow-listed) and body, streamed.
   */
  async function handle(req, res, projectId, path, query = '') {
    const rec = find(sentToken(req), projectId);
    if (!rec) return refuse(res);
    const addr = addrOf(req);
    // The first call pins the token to the address it came from, so a copy sent off this server is
    // refused. It does not tell projects apart: every container on a server comes through the same
    // proxy address, and code in the container can make the first call itself (it can read the token
    // as soon as the run starts). The spending cap below is the control that counts.
    if (rec.addr === null) rec.addr = addr;
    else if (rec.addr !== addr) {
      log(`key relay: project ${rec.projectId}: a call from a second address was refused`);
      return refuse(res);
    }
    const up = upstream[rec.provider];
    if (!up.routes.some(([m, re]) => m === req.method && re.test(path)) || !up.query.test(query)) {
      return send(res, 404, { type: 'error', error: { type: 'not_found_error', message: 'Not found' } });
    }
    if (rec.spent >= rec.capUsd) {
      log(`key relay: project ${rec.projectId}: the run reached its spending cap`);
      return send(res, 403, { type: 'error', error: { type: 'permission_error', message: 'This run reached its spending limit in Dev Studio. Send a new message to carry on.' } });
    }
    if (rec.inflight >= maxInflight) {
      return send(res, 429, { type: 'error', error: { type: 'rate_limit_error', message: 'Too many calls at once' } }, { 'retry-after': '1' });
    }
    rec.inflight++;
    try { await forward(req, res, rec, up, path, query); }
    finally { rec.inflight--; }
    return undefined;
  }

  async function forward(req, res, rec, up, path, query) {
    let payload;
    try { payload = await body(req, maxBody); }
    catch (err) { return send(res, err.status === 413 ? 413 : 400, { type: 'error', error: { type: 'request_too_large', message: 'Request too large' } }); }
    let parsed = null;
    try { parsed = JSON.parse(payload.toString('utf8')); } catch { /* below */ }
    const problem = requestProblem(rec.provider, parsed);
    if (problem) {
      return send(res, 400, { type: 'error', error: { type: 'invalid_request_error', message: `Dev Studio does not forward this request (${problem}).` } });
    }

    const headers = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (PASS_REQUEST[rec.provider].test(k) && typeof v === 'string') headers[k] = v;
    }
    if (headers['anthropic-beta']) {
      headers['anthropic-beta'] = headers['anthropic-beta'].split(',').map((b) => b.trim()).filter((b) => b && !DROP_BETA.test(b)).join(',');
      if (!headers['anthropic-beta']) delete headers['anthropic-beta'];
    }
    if (rec.provider === 'openai') headers.authorization = `Bearer ${rec.key()}`;
    else if (rec.kind === 'subscription') {
      headers.authorization = `Bearer ${rec.key()}`;
      const betas = String(headers['anthropic-beta'] || '').split(',').map((s) => s.trim()).filter(Boolean);
      if (!betas.includes(OAUTH_BETA)) betas.push(OAUTH_BETA);
      headers['anthropic-beta'] = betas.join(',');
    } else headers['x-api-key'] = rec.key();
    if (rec.provider === 'anthropic' && !headers['anthropic-version']) headers['anthropic-version'] = '2023-06-01';

    // A client that goes away stops the upstream call too.
    const ac = new AbortController();
    const gone = () => ac.abort();
    if (res.destroyed) return undefined;   // already gone: nothing is sent, so nothing is spent
    res.on('close', gone);
    const counted = !/count_tokens/.test(path);
    const sentAt = now();
    const spend = (model, usage) => {
      const usd = priceOf(rec.provider, model, usage);
      if (usd > 0) {
        rec.spent += usd;
        try { rec.onSpend?.(usd); } catch (err) { log(`key relay: project ${rec.projectId}: the cost was not recorded: ${err.message}`); }
      }
    };
    const seconds = () => (now() - sentAt) / 1000;
    let answer;
    try {
      // redirect: 'manual': a redirect would carry the key to wherever it points.
      answer = await fetchImpl(`${up.base}${path}${query ? `?${query}` : ''}`, { method: req.method, headers, body: payload, signal: ac.signal, redirect: 'manual' });
    } catch {
      res.off('close', gone);
      if (ac.signal.aborted) {
        // The request was on its way when the client left: the provider may well bill it.
        if (counted) spend(parsed?.model, unfinishedUsage({}, parsed, 0, seconds()));
        return undefined;
      }
      log(`key relay: project ${rec.projectId}: ${rec.provider} could not be reached`);
      return send(res, 502, { type: 'error', error: { type: 'api_error', message: 'The model API could not be reached' } });
    }
    const status = answer.status;
    if ((status >= 300 && status < 400) || status === 0) {
      res.off('close', gone);
      answer.body?.cancel?.().catch(() => {});
      log(`key relay: project ${rec.projectId}: ${rec.provider} answered with a redirect, not followed`);
      return send(res, 502, { type: 'error', error: { type: 'api_error', message: 'The model API answered with a redirect' } });
    }
    if (status === 401 || status === 403) {
      // The provider's own text can quote part of the key (OpenAI shows its last characters).
      res.off('close', gone);
      answer.body?.cancel?.().catch(() => {});
      const message = status === 401 ? 'The model API did not accept the key saved in Dev Studio. Save the key again.'
        : 'The model API does not let the key saved in Dev Studio do this.';
      return send(res, status, rec.provider === 'openai'
        ? { error: { message, type: 'invalid_request_error', code: status === 401 ? 'invalid_api_key' : 'forbidden' } }
        : { type: 'error', error: { type: status === 401 ? 'authentication_error' : 'permission_error', message } });
    }
    const pass = { 'Cache-Control': 'no-store' };
    for (const [k, v] of answer.headers) if (PASS_RESPONSE.test(k)) pass[k] = v;
    if (!pass['content-type']) pass['content-type'] = 'application/json';
    res.writeHead(status, pass);
    // SSE and JSON alike: each chunk is written as it arrives, never collected first. The meter reads
    // the usage on the way past.
    res.flushHeaders?.();
    const sse = /event-stream/.test(pass['content-type']);
    const m = status < 300 && counted ? meter(rec.provider, parsed?.model) : null;
    try {
      if (answer.body?.getReader) {
        const reader = answer.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          m?.feed(value, sse);
          if (!res.write(value) && !res.destroyed) await new Promise((r) => { res.once('drain', r); res.once('close', r); });
          if (res.destroyed) { reader.cancel().catch(() => {}); break; }
        }
      } else { const b = Buffer.from(await answer.arrayBuffer()); m?.feed(b, sse); res.write(b); }
    } catch {
      // The upstream stream broke, or the client left. Nothing more to send.
    } finally {
      res.off('close', gone);
      if (!res.writableEnded) res.end();
      if (m) {
        const { model, usage, final, chars } = m.finish();
        spend(model, !final && ac.signal.aborted ? unfinishedUsage(usage, parsed, chars, seconds()) : usage);
      }
    }
    return undefined;
  }

  return { issue, handle, revokeProject, revokeUser, revokeAll, size: () => { sweep(); return live.size; } };
}

/** Matches a relay call's path: /key-relay/<12-hex project id><rest>. */
export const RELAY_ROUTE = /^\/key-relay\/([a-f0-9]{12})(\/v1\/[a-z_/]+)$/;
