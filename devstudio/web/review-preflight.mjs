// Copyright (c) 2026 Ambivo, Inc. Licensed under the Ambivo Developer Kit License. See LICENSE.
// Before a submit: the same fixed checks the review runs (plugins/ambivo-devkit/scripts/ambivo-review-checks.mjs),
// so a problem they would find stops the submit and the version is not used up. No AI, nothing from the app runs.
//
// This is a courtesy to the partner, never the gate: the review still runs every check on Ambivo's own copy
// of the dev kit, in a clean container. So when the checks cannot run here (a laptop without the dev kit, an
// older project image), the submit goes ahead.
//
// Used by the hosted and Docker Dev Studio (review.mjs, in the project's container) and the dev kit's
// submit_app (mcp/src/certify.mjs, on the developer's machine).

export const PREFLIGHT_SCRIPT = '/opt/ambivo-devkit/scripts/ambivo-review-checks.mjs';
const SHOW = 8;
// The check each finding category belongs to, where the names differ (ambivo-review-checks.mjs).
const CHECK_OF = { 'outside-address': 'hosts', 'api-route': 'routes', pattern: 'patterns', security: 'secrets',
  standards: 'rules', 'about-page': 'rules' };

/** What would make the review say no: failed checks, and critical or high findings. [] when nothing would. */
export function preflightProblems(fixed) {
  const checks = Array.isArray(fixed?.checks) ? fixed.checks : [];
  const findings = Array.isArray(fixed?.findings) ? fixed.findings : [];
  const serious = findings.filter((f) => f && (f.severity === 'critical' || f.severity === 'high'));
  const out = serious.map((f) => {
    const where = f.file ? ` (${f.file}${Number.isInteger(f.line) && f.line > 0 ? ` line ${f.line}` : ''})` : '';
    return `${String(f.title || 'Problem').slice(0, 300)}${where}`;
  });
  // A failed check with no serious finding of its own still fails the review: name the check.
  const named = new Set(serious.map((f) => CHECK_OF[f.category] || f.category));
  for (const c of checks) {
    if (c?.status === 'fail' && !named.has(c.id)) out.push(`${String(c.name || c.id).slice(0, 200)}: ${String(c.detail || 'failed').slice(0, 300)}`);
  }
  return [...new Set(out)];
}

/** The sentence for the partner, or '' when nothing is wrong. */
export function preflightMessage(problems) {
  if (!problems.length) return '';
  const list = problems.slice(0, SHOW).map((p) => `- ${p}`);
  if (problems.length > SHOW) list.push(`- and ${problems.length - SHOW} more`);
  return [`Fix these first. Ambivo's review would not approve the app with ${problems.length === 1 ? 'this problem' : 'these problems'}:`,
    ...list, 'This version was not submitted, so you can submit it again after the fix.'].join('\n');
}

/** The checks' JSON output, or null when it is not their output (not installed, crashed, cut short). */
export function parseChecks(stdout) {
  try {
    const out = JSON.parse(String(stdout || '').trim());
    return out && Array.isArray(out.checks) && Array.isArray(out.findings) ? out : null;
  } catch { return null; }
}

/**
 * In a project container: `sh(cmd)` resolves with { stdout }. Answers { message, ran }: message '' means
 * submit. ran false: the checks could not run here (see the top of this file).
 *
 * The checks read a copy made the way the submit's tar is (`excludes`: the driver's EXPORT_EXCLUDES), not the
 * live folder: a client zip or a .env file the tar leaves out must not fail a check the review never sees.
 */
export async function preflight(sh, { script = PREFLIGHT_SCRIPT, excludes = [] } = {}) {
  const x = excludes.map((p) => `--exclude='${String(p).replace(/'/g, '')}'`).join(' ');
  const cmd = `[ -f '${script}' ] || exit 0; d=$(mktemp -d) || exit 0; `
    + `if [ -d /work/app ]; then cd /work/app; else cd /work; fi; `
    + `tar -cf - ${x} . | tar -xf - -C "$d" && node '${script}' "$d"; rm -rf "$d"; exit 0`;
  let stdout = '';
  try { stdout = (await sh(cmd)).stdout; } catch { return { message: '', ran: false }; }
  const fixed = parseChecks(stdout);
  if (!fixed) return { message: '', ran: false };
  const problems = preflightProblems(fixed);
  return { message: preflightMessage(problems), problems, ran: true };
}
