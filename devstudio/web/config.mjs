// Copyright (c) 2026 Ambivo, Inc. Licensed under the Ambivo Developer Kit License. See LICENSE.
// Dev Studio settings, read once from the environment.
//
// Laptop mode (DEVSTUDIO_PUBLIC_URL unset): 127.0.0.1, one user, no sign-in, as the prototype always ran.
// Server mode (DEVSTUDIO_PUBLIC_URL set): sign-in with GitHub or with an Ambivo account, projects owned per
// signed-in person, project containers on an internal network behind the egress proxy. See docs/HOSTING_PLAN.md.
//
// A private install (DEVSTUDIO_PRIVATE=on) is a partner's own Dev Studio on its own cluster, for its own
// people only. It signs people in against its own Ambivo API (never Ambivo's), and the parts that onboard
// or report to Ambivo are forced off: the Partner Program source, apply, access emails and app review.
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isFreeMail } from './partnersource.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));

/** A PEM key stored in an env file often has its newlines written as "\n". */
export function pem(value) {
  return String(value || '').replace(/\\n/g, '\n').trim();
}

/** The value Terraform puts in a secret until someone sets it by hand. It counts as not set. */
export const SECRET_PLACEHOLDER = 'SET-ME-OUT-OF-BAND';

/**
 * The Partner Program source. On when the tenant is set with a service key, or with an email and
 * password; otherwise Dev Studio keeps its own Access list. A key wins over the password: Dev Studio
 * then never signs in. The key and the password are not enumerable, so printing or serialising the
 * config does not show them.
 */
function partnerProgConfig(env, ambivoApi, region) {
  const val = (k) => { const v = String(env[k] || '').trim(); return v === SECRET_PLACEHOLDER ? '' : v; };
  const api = val('DEVSTUDIO_PARTNERPROG_API') || ambivoApi;
  const out = {
    tenant: val('DEVSTUDIO_PARTNERPROG_TENANT'),
    email: val('DEVSTUDIO_PARTNERPROG_EMAIL'),
    api: api.endsWith('/') ? api : `${api}/`,
    // The Partner Program app's address. Unused since the Access page moved to that app; kept for old settings.
    url: val('DEVSTUDIO_PARTNERPROG_URL'),
    // The custom objects' collection ids. Overridable in case the app's objects are renamed.
    partnerCollection: val('DEVSTUDIO_PARTNERPROG_PARTNER_COLLECTION') || 'partnerprog_partner',
    personCollection: val('DEVSTUDIO_PARTNERPROG_PERSON_COLLECTION') || 'partnerprog_person',
    applicationCollection: val('DEVSTUDIO_PARTNERPROG_APPLICATION_COLLECTION') || 'partnerprog_application',
  };
  const secret = (k) => (String(env[k] || '') === SECRET_PLACEHOLDER ? '' : String(env[k] || ''));
  Object.defineProperty(out, 'password', { value: secret('DEVSTUDIO_PARTNERPROG_PASSWORD'), enumerable: false });
  // An Ambivo service key (amb_sk_…) that reads the two collections. Made by a company admin in Ambivo.
  Object.defineProperty(out, 'key', { value: secret('DEVSTUDIO_PARTNERPROG_KEY').trim(), enumerable: false });
  out.on = !!(out.tenant && (out.key || (out.email && out.password)));
  // Email each person when their access turns active (notify.mjs). Only with the source on. The sender
  // is fixed here, never taken from a record. An empty reply-to or configuration set leaves it out.
  const or = (k, d) => (env[k] === undefined ? d : String(env[k]).trim());
  out.notify = {
    on: out.on && String(env.DEVSTUDIO_PARTNERPROG_NOTIFY || '').trim().toLowerCase() === 'on',
    from: or('DEVSTUDIO_NOTIFY_FROM', '') || 'Ambivo Dev Studio <notification@mail.ambivo.com>',
    replyTo: or('DEVSTUDIO_NOTIFY_REPLY_TO', 'dev-partner@ambivo.com'),
    configurationSet: or('DEVSTUDIO_SES_CONFIGURATION_SET', 'ambivo-prod'),
    region,
    sesEndpoint: String(env.DEVSTUDIO_SES_ENDPOINT || ''),   // tests only: a fake SES
  };
  // People who are not on the list may apply to become a partner, or to join one (apply.mjs). Only with
  // the source on: applications are Partner Program records. The key needs partnerprog_application on
  // both its collections and its write_collections.
  out.apply = {
    on: out.on && String(env.DEVSTUDIO_PARTNER_APPLY || '').trim().toLowerCase() === 'on',
    staffTo: or('DEVSTUDIO_APPLY_NOTIFY_TO', 'dev-partner@ambivo.com'),
    reviewUrl: (val('DEVSTUDIO_PARTNERPROG_URL') || 'https://devpartner.ambivo.com').replace(/\/+$/, ''),
  };
  return out;
}

/** Ambivo's own API hosts. A private install must sign its people in somewhere else. */
export const AMBIVO_API_HOSTS = new Set(['ingress.ambivo.com', 'api.ambivo.com', 'goferapi.ambivo.com']);

const isOn = (v) => String(v || '').trim().toLowerCase() === 'on';
const list = (v) => String(v || '').split(',').map((s) => s.trim()).filter(Boolean);

/** The marketplace's legal links, from DEVSTUDIO_LEGAL_<KEY>_URL. Unset or not https: left out. */
export const LEGAL_LINKS = [
  ['privacy', 'PRIVACY', 'Privacy policy'], ['terms', 'TERMS', 'Terms of use'], ['notice', 'NOTICE', 'Legal notice'],
  ['cookie', 'COOKIE', 'Cookie policy'], ['dpa', 'DPA', 'Data processing agreement'],
];
export function legalLinksFrom(env) {
  const out = {};
  for (const [key, name] of LEGAL_LINKS) {
    const v = String(env[`DEVSTUDIO_LEGAL_${name}_URL`] || '').trim();
    if (/^https:\/\/[^\s"'<>]+$/.test(v)) out[key] = v;
  }
  return out;
}

export function loadConfig(env = process.env) {
  const publicUrl = String(env.DEVSTUDIO_PUBLIC_URL || '').replace(/\/+$/, '');
  const serverMode = !!publicUrl;
  const cfg = {
    serverMode,
    publicUrl,
    port: Number(env.DEVSTUDIO_PORT || 4400),
    host: env.DEVSTUDIO_HOST || (serverMode ? '0.0.0.0' : '127.0.0.1'),
    data: env.DEVSTUDIO_DATA || join(HERE, 'data'),
    // Share links' built files. Caddy serves them on a server (infra/core/compose.yaml mounts this
    // folder read-only into Caddy), so they stay on this host's disk even when state is in S3.
    shares: env.DEVSTUDIO_SHARES || join(env.DEVSTUDIO_DATA || join(HERE, 'data'), 'shares'),
    image: env.DEVSTUDIO_IMAGE || 'ambivo-devstudio-runner:0.1',
    // 'docker': a container per project (the hosted Dev Studio, or a laptop with Docker). 'local': every
    // project runs right here, in its own folder under DEVSTUDIO_PROJECTS (Dev Studio inside the dev container).
    driver: String(env.DEVSTUDIO_DRIVER || 'docker').trim().toLowerCase(),
    projectsRoot: env.DEVSTUDIO_PROJECTS || '/work',
    // The ambivo-devkit plugin folder the assistant loads. The dev container keeps it under plugins/.
    plugin: env.DEVSTUDIO_PLUGIN || '/opt/ambivo-devkit',
    // What the page tells a laptop user to run to sign in to their Ambivo sandbox. Default: the plugin's own CLI.
    loginCommand: env.DEVSTUDIO_LOGIN_COMMAND || '',
    // The dev container's checks (container/ambivo-checks.mjs). Set in the image only; Dev Studio shows them.
    checks: env.DEVSTUDIO_CHECKS || '',
    // The GitHub CLI the dev container signs in with; tests point it at a stand-in.
    ghCommand: env.DEVSTUDIO_GH || '',
    // A project container idle this long is saved and stopped; 0 turns it off. The local driver has no
    // containers, and its preview is used without Dev Studio seeing it, so it is always off there.
    idleMinutes: String(env.DEVSTUDIO_DRIVER || '').trim().toLowerCase() === 'local' ? 0
      : env.DEVSTUDIO_IDLE_MINUTES === undefined ? 30 : Number(env.DEVSTUDIO_IDLE_MINUTES),
    previewDomain: String(env.DEVSTUDIO_PREVIEW_DOMAIN || '').toLowerCase(),
    proxyUrl: env.DEVSTUDIO_PROXY_URL || '',
    // Where a project's container reaches the key relay (keyrelay.mjs), as scheme://host[:port]. Empty: the
    // public URL on a server, http://127.0.0.1:<port> for the local driver, http://host.docker.internal:<port>
    // for a laptop with Docker.
    keyRelayUrl: String(env.DEVSTUDIO_KEY_RELAY_URL || '').trim().replace(/\/+$/, ''),
    // The longest a run's relay token lives, in minutes. Empty: 6 hours.
    keyRelayMaxMs: Number(env.DEVSTUDIO_KEY_RELAY_MAX_MINUTES || 0) * 60000,
    // What one run may spend through the key relay when its project sets no phase budget, in US dollars
    // (the relay's own estimate). Empty: 50.
    keyRelayRunUsd: Number(env.DEVSTUDIO_KEY_RELAY_RUN_USD || 0),
    network: env.DEVSTUDIO_NETWORK || '',
    allowed: String(env.DEVSTUDIO_ALLOWED_GITHUB || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
    // A partner's own install for its own people (see the top of this file).
    private: isOn(env.DEVSTUDIO_PRIVATE),
    // The yellow "shared Dev Studio is a trial" note. On by default, off by default on a private install.
    // DEVSTUDIO_TRIAL_NOTICE=off hides it on any install, for example a partner's own Dev Studio.
    trialNotice: env.DEVSTUDIO_TRIAL_NOTICE === undefined || String(env.DEVSTUDIO_TRIAL_NOTICE).trim() === ''
      ? !isOn(env.DEVSTUDIO_PRIVATE) : isOn(env.DEVSTUDIO_TRIAL_NOTICE),
    // Who may sign in with an Ambivo account: these emails (any case), and on a private install every
    // email at these domains (the partner's own, from its definition in the deploy console).
    allowedEmails: list(env.DEVSTUDIO_ALLOWED_EMAILS).map((s) => s.toLowerCase()),
    allowedEmailDomains: list(env.DEVSTUDIO_ALLOWED_EMAIL_DOMAINS).map((s) => s.toLowerCase().replace(/\.$/, '')),
    // GitHub logins that see the link to the Partner Program app (/api/me admin). Staff pages live there.
    admins: String(env.DEVSTUDIO_ADMINS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
    kmsKeyId: env.DEVSTUDIO_KMS_KEY_ID || '',
    kmsEndpoint: env.DEVSTUDIO_KMS_ENDPOINT || '',   // tests only: a fake KMS
    region: env.AWS_REGION || env.AWS_DEFAULT_REGION || 'us-east-1',
    // The region this install runs in, with no default: the marketplace footer names its data center from it.
    dataRegion: env.AWS_REGION || env.AWS_DEFAULT_REGION || '',
    // The legal pages the marketplace footer links (the console sets them per cluster). Only https URLs.
    legalLinks: legalLinksFrom(env),
    // Server mode: keep projects, histories, keys and project files in this S3 bucket instead of
    // DEVSTUDIO_DATA only, so a second server could run Dev Studio. Empty: everything stays local.
    s3Bucket: env.DEVSTUDIO_S3_BUCKET || '',
    s3Endpoint: env.DEVSTUDIO_S3_ENDPOINT || '',     // tests only: a fake S3
    sessionSecret: env.DEVSTUDIO_SESSION_SECRET || '',
    sessionHours: Number(env.DEVSTUDIO_SESSION_HOURS || 8),
    // A session in use is renewed for another sessionHours, up to this many days after signing in.
    sessionMaxDays: Number(env.DEVSTUDIO_SESSION_MAX_DAYS || 7),
    // Where partners sign in to their Ambivo sandbox (server mode). Tests point it at a fake.
    ambivoApi: env.DEVSTUDIO_AMBIVO_API || 'https://ingress.ambivo.com/',
    // The Origin sent with an app's /api calls (shares). The API's load balancer must allow it.
    // A partner cluster's Dev Studio sends one of that cluster's own app hosts.
    apiOrigin: env.DEVSTUDIO_API_ORIGIN || 'https://apps.ambivo.com',
    // A partner cluster's domain (<slug>.ambivo.com): its apps and sandbox companies live there, and the
    // assistant is told so (clusterContext in app.mjs). Empty on Ambivo's own.
    appsDomain: env.DEVSTUDIO_APPS_DOMAIN || '',
    // App review (review.mjs), hosted only. The key to Ambivo's /app_review/runner routes, and Ambivo's own
    // Claude key for the review agent. Empty: no reviews. Staff decide in the Partner Program app.
    // An install whose review secrets were never set holds the SSM placeholder. Read
    // as set, reviews counted as on, and the runner polled Ambivo once a minute with
    // the placeholder as its secret, refused every time (a partner cluster's install).
    reviewSecret: String(env.DEVSTUDIO_APP_REVIEW_SECRET || '') === SECRET_PLACEHOLDER ? '' : (env.DEVSTUDIO_APP_REVIEW_SECRET || ''),
    reviewAnthropicKey: String(env.DEVSTUDIO_REVIEW_ANTHROPIC_KEY || '') === SECRET_PLACEHOLDER ? '' : (env.DEVSTUDIO_REVIEW_ANTHROPIC_KEY || ''),
    reviewModel: env.DEVSTUDIO_REVIEW_MODEL || 'claude-opus-5-5',
    // The support code reader (codereader.mjs): a GitHub token that can only read the listed repositories. Empty: off.
    supportRepoToken: String(env.DEVSTUDIO_SUPPORT_REPO_TOKEN || '') === SECRET_PLACEHOLDER ? '' : (env.DEVSTUDIO_SUPPORT_REPO_TOKEN || ''),
    // The Docker Dev Studio sends apps for review to this hosted Dev Studio.
    reviewHost: env.DEVSTUDIO_REVIEW_HOST || 'https://devstudio.ambivo.com',
    // Who may sign in beyond the floor, read from the Partner Program app in Ambivo (partnersource.mjs).
    partnerProg: partnerProgConfig(env, env.DEVSTUDIO_AMBIVO_API || 'https://ingress.ambivo.com/', env.AWS_REGION || env.AWS_DEFAULT_REGION || 'us-east-1'),
    github: {
      appId: env.GITHUB_APP_ID || '',
      clientId: env.GITHUB_APP_CLIENT_ID || '',
      // The SSM placeholder is unset: the server-mode check then names the missing secret
      // instead of passing and failing later at GitHub's sign-in.
      clientSecret: String(env.GITHUB_APP_CLIENT_SECRET || '') === SECRET_PLACEHOLDER ? '' : (env.GITHUB_APP_CLIENT_SECRET || ''),
      slug: env.GITHUB_APP_SLUG || '',
      privateKey: String(env.GITHUB_APP_PRIVATE_KEY || '') === SECRET_PLACEHOLDER ? '' : pem(env.GITHUB_APP_PRIVATE_KEY),
      // Overrides for a fake GitHub in tests and the local end-to-end run. Production uses the defaults.
      api: (env.DEVSTUDIO_GITHUB_API || 'https://api.github.com').replace(/\/+$/, ''),
      web: (env.DEVSTUDIO_GITHUB_WEB || 'https://github.com').replace(/\/+$/, ''),
      browserWeb: (env.DEVSTUDIO_GITHUB_BROWSER_WEB || env.DEVSTUDIO_GITHUB_WEB || 'https://github.com').replace(/\/+$/, ''),
    },
  };
  if (cfg.keyRelayUrl && !/^https?:\/\/[A-Za-z0-9.-]+(:\d{1,5})?$/.test(cfg.keyRelayUrl)) {
    throw new Error('DEVSTUDIO_KEY_RELAY_URL must be http(s)://host or http(s)://host:port, with no path');
  }
  if (!(cfg.keyRelayMaxMs >= 0)) throw new Error('DEVSTUDIO_KEY_RELAY_MAX_MINUTES must be a number of minutes');
  if (!(cfg.keyRelayRunUsd >= 0)) throw new Error('DEVSTUDIO_KEY_RELAY_RUN_USD must be a number of dollars');
  if (!['docker', 'local'].includes(cfg.driver)) throw new Error(`DEVSTUDIO_DRIVER must be docker or local, not ${cfg.driver}`);
  // The local driver runs every project as this process's own user, with no wall between them: one maker only.
  if (serverMode && cfg.driver === 'local') throw new Error('DEVSTUDIO_DRIVER=local is for one maker on their own computer, not server mode');
  if (!serverMode && cfg.s3Bucket) throw new Error('DEVSTUDIO_S3_BUCKET is for server mode only (set DEVSTUDIO_PUBLIC_URL too)');
  // GitHub sign-in and pushing need the GitHub App. A private install may run without it.
  cfg.github.on = !!(cfg.github.clientId && cfg.github.clientSecret);
  // DEVSTUDIO_GITHUB=off: no GitHub at all, whatever the App settings say. No Sign in with GitHub, no
  // Connect GitHub, no Push to GitHub; Download zip stays. A private install only: elsewhere GitHub
  // sign-in is how people get in. Unset or anything else leaves GitHub as the settings above decide.
  cfg.githubOff = String(env.DEVSTUDIO_GITHUB || '').trim().toLowerCase() === 'off';
  if (cfg.githubOff) {
    if (!cfg.private) throw new Error('DEVSTUDIO_GITHUB=off needs DEVSTUDIO_PRIVATE=on');
    cfg.github.on = false;
    cfg.allowed = [];
  }
  cfg.privateForcedOff = [];
  // A domain lets in every address there, so it must be one company's own: no free mail.
  for (const d of cfg.allowedEmailDomains) {
    if (/[@\s]/.test(d) || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(d)) throw new Error(`DEVSTUDIO_ALLOWED_EMAIL_DOMAINS: ${d} is not an email domain. Write it like antriksh.com.`);
    if (isFreeMail(d)) throw new Error(`DEVSTUDIO_ALLOWED_EMAIL_DOMAINS: ${d} is free mail. Anyone can get an address there. List the company's own domain.`);
  }
  if (cfg.private) {
    let host = '';
    try { host = new URL(String(env.DEVSTUDIO_AMBIVO_API || '')).hostname.toLowerCase().replace(/\.$/, ''); } catch { /* unset or not a URL */ }
    if (!host) throw new Error('DEVSTUDIO_PRIVATE=on needs DEVSTUDIO_AMBIVO_API: this cluster\'s own Ambivo API');
    if (AMBIVO_API_HOSTS.has(host)) throw new Error(`DEVSTUDIO_PRIVATE=on needs this cluster's own Ambivo API in DEVSTUDIO_AMBIVO_API, not ${host}`);
    // Whatever the other settings say. The names of those that were on go in the startup log line.
    const off = cfg.privateForcedOff;
    if (cfg.partnerProg.on) off.push('Partner Program source');
    if (cfg.partnerProg.apply.on) off.push('apply');
    if (cfg.partnerProg.notify.on) off.push('access emails');
    cfg.partnerProg.on = false;
    // Ambivo's own source never goes to a partner cluster.
    cfg.supportRepoToken = '';
    cfg.partnerProg.apply.on = false;
    cfg.partnerProg.notify.on = false;
    // App review stays on with BOTH keys: the runner key of this cluster's own Core and an Anthropic
    // key for the review agent (the console's copy-secrets sets them). The runner sends reviews to
    // DEVSTUDIO_AMBIVO_API, so the code stays on the cluster; its Core signs the certificate and its
    // superadmin decides in Tenant Admin. With only one key, review is off: Deploy needs a certificate,
    // and a half-set install would take submissions it can never finish.
    if (!(cfg.reviewSecret && cfg.reviewAnthropicKey)) {
      if (cfg.reviewSecret || cfg.reviewAnthropicKey) off.push('app review');
      cfg.reviewSecret = '';
      cfg.reviewAnthropicKey = '';
    }
  }
  if (serverMode) {
    const missing = [];
    if (!cfg.previewDomain) missing.push('DEVSTUDIO_PREVIEW_DOMAIN');
    if (cfg.sessionSecret.length < 32) missing.push('DEVSTUDIO_SESSION_SECRET (32 characters or more)');
    // A private install lets in listed email domains, emails or GitHub accounts; it needs the GitHub App only
    // for GitHub accounts. Elsewhere the GitHub floor list and the App are always needed, as before.
    if (cfg.private) {
      if (!cfg.allowed.length && !cfg.allowedEmails.length && !cfg.allowedEmailDomains.length) {
        missing.push('one of DEVSTUDIO_ALLOWED_EMAIL_DOMAINS, DEVSTUDIO_ALLOWED_EMAILS or DEVSTUDIO_ALLOWED_GITHUB');
      }
    } else if (!cfg.allowed.length) missing.push('DEVSTUDIO_ALLOWED_GITHUB');
    if (!cfg.private || cfg.allowed.length) {
      if (!cfg.github.clientId) missing.push('GITHUB_APP_CLIENT_ID');
      if (!cfg.github.clientSecret) missing.push('GITHUB_APP_CLIENT_SECRET');
    }
    if (!cfg.network) missing.push('DEVSTUDIO_NETWORK');
    if (!cfg.proxyUrl) missing.push('DEVSTUDIO_PROXY_URL');
    // A record saved with the local key file opens only on the server that has that file.
    if (cfg.s3Bucket && !cfg.kmsKeyId) missing.push('DEVSTUDIO_KMS_KEY_ID (DEVSTUDIO_S3_BUCKET is set)');
    if (missing.length) throw new Error(`Server mode (DEVSTUDIO_PUBLIC_URL is set) needs: ${missing.join(', ')}`);
    cfg.secureCookies = publicUrl.startsWith('https://');
  }
  return cfg;
}
