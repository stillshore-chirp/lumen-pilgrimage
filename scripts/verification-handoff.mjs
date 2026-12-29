import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { pathToFileURL } from 'node:url';
import { gateIds } from './ci-impact.mjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const json = async file => JSON.parse(await readFile(file, 'utf8'));
const revision = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value) ? value : null;
const known = new Set([...gateIds.standard, ...gateIds.browser]);
const sameKeys = (actual, expected) => isDeepStrictEqual([...actual].sort(), [...expected].sort());

function completeCounts(id, totals) {
  // Build and catalog report command status only. Missing counters from a
  // test reporter cannot distinguish a clean run from an entirely skipped one.
  if (id === 'build' || id === 'catalog') return !totals?.fail && !totals?.skipped;
  return Number.isSafeInteger(totals?.tests) && totals.tests > 0 && totals.pass === totals.tests
    && totals.fail === 0 && totals.skipped === 0;
}

/** Reconstruct evidence, never an acceptance decision. Only fixed labels, counts,
 * validated revisions, goal numbers and known gate names leave the local record. */
export async function handoff({ directory, number, goals, mapping, previous }) {
  const ids = Object.keys(goals).sort();
  if (!/^[1-9]\d*$/.test(number) || !ids.length || !sameKeys(ids, Object.keys(mapping))
    || !ids.every(id => /^R[1-9]\d*$/.test(id) && typeof goals[id] === 'string' && goals[id].trim()
      && Array.isArray(mapping[id]) && mapping[id].every(name => known.has(name))
      && new Set(mapping[id]).size === mapping[id].length)) throw new Error('Invalid acceptance mapping');
  const acceptanceHash = digest(JSON.stringify(ids.map(id => [id, goals[id]])));
  if (previous && (previous.issue !== number || previous.acceptanceHash !== acceptanceHash)) {
    throw new Error('Restored acceptance conditions differ');
  }

  const plan = await json(join(directory, 'plan.json'));
  const report = await json(join(directory, 'results.json')).catch(() => null);
  const base = revision(plan.base), head = revision(plan.head), execution = revision(plan.executionHead);
  const concerns = [];
  if (!base || !head || !execution || plan.cleanCheckout !== true) concerns.push('unconfirmed-revision');
  if (previous && (previous.base !== base || previous.head !== head || previous.execution !== execution)) {
    concerns.push('different-handoff-revision');
  }
  if (!plan.changedPaths.length) concerns.push('empty-change');
  if (plan.blockingReasons.length) concerns.push('blocked');
  if (!sameKeys([...plan.selected, ...plan.skipped].map(g => g.id), gateIds.standard)
    || !sameKeys(plan.browser.map(g => g.id), gateIds.browser)) throw new Error('Invalid gate inventory');

  // A previous attempt may have left results.json or logs in the same directory.
  const matches = report?.schemaVersion === 1 && plan.schemaVersion === 1 && Boolean(plan.runId)
    && isDeepStrictEqual(plan, report.plan) && execution && report.executionSha === execution
    && (report.expectedCiExecutionSha === null ? execution === head : report.expectedCiExecutionSha === execution);
  if (!matches) concerns.push('missing-or-mismatched-results');
  if (matches && report.planOnly !== false) concerns.push('plan-only');

  const standard = plan.selected.map(g => g.id);
  const browsers = plan.browser.filter(g => g.selected).map(g => g.id);
  const requested = matches && report.browserRequested === true;
  const prerequisite = requested && browsers.length && !standard.includes('build') ? ['build'] : [];
  const expected = [...standard];
  if (prerequisite.length) expected.splice(expected[0] === 'catalog' ? 1 : 0, 0, 'build');
  if (requested) expected.push(...browsers);
  const results = matches ? report.results : [];
  const executed = results.map(row => row.id);
  if (!isDeepStrictEqual(expected.slice(0, executed.length), executed)
    || results.slice(0, -1).some(row => row.status !== 'passed')
    || !sameKeys(prerequisite, (matches && report.additionalGates || []).map(g => g.id))) {
    concerns.push('inconsistent-gates');
  }
  const evidence = {};
  for (const id of known) {
    const selected = expected.includes(id) || browsers.includes(id);
    const row = results.find(result => result.id === id);
    let state = selected ? 'not-run' : 'not-selected';
    if (selected && row) {
      const bytes = await readFile(join(directory, id + '.log')).catch(() => null);
      if (row.status === 'failed') state = 'failed';
      else if (concerns.length || !bytes || digest(bytes) !== row.logSha256 || row.status !== 'passed'
        || row.exitCode !== 0 || row.signal !== null || row.spawnFailed !== false || row.executionError
        || !completeCounts(id, row.totals)) state = 'needs-review';
      else state = 'passed';
    }
    evidence[id] = { state, reference: row ? id + '.log' : 'plan.json' };
  }
  const remaining = Object.keys(evidence).filter(id =>
    (expected.includes(id) || browsers.includes(id) || ids.some(key => mapping[key].includes(id)))
      && evidence[id].state !== 'passed');
  const conditions = Object.fromEntries(ids.map(id => [id, {
    gates: mapping[id], missing: mapping[id].filter(key => evidence[key].state !== 'passed'),
    review: mapping[id].length ? 'verify-outcome' : 'direct-evidence-required',
  }]));
  return { issue: number, acceptanceHash, base, head, execution, changedCount: plan.changedPaths.length,
    fallback: Boolean(plan.fallbackReasons.length), concerns, conditions, evidence, remaining,
    resume: concerns.length ? 'reconcile-plan-and-revision' : remaining.length ? 'inspect-remaining-gates' : 'verify-outcomes-and-issue',
    acceptance: 'manual-review-required' };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const [number, file, directory = 'artifacts/ci', prior] = process.argv.slice(2);
    if (!/^[1-9]\d*$/.test(number)) throw new Error();
    const common = execFileSync('git', ['rev-parse', '--git-common-dir'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const result = await handoff({ number, directory, goals: await json(join(common, 'lumen-acceptance', number + '.json')),
      mapping: await json(file), previous: prior ? await json(prior) : undefined });
    console.log(JSON.stringify(result, null, 2));
    if (result.concerns.length || result.remaining.length) process.exitCode = 2;
  } catch {
    console.error('Cannot reconstruct evidence. Check the acceptance baseline, goal mapping, previous handoff and validation artifacts.');
    process.exitCode = 1;
  }
}
