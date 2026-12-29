import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { gateIds } from './ci-impact.mjs';
import { handoff } from './verification-handoff.mjs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkAffected, eventComparison, executeGate, parseArguments, testTotals } from './check-affected.mjs';

const base = '1'.repeat(40), head = '2'.repeat(40);
const gate = id => ({ id, command: 'npm', args: ['run', id], reasons: ['fixture input changed'] });
const plan = selected => ({ schemaVersion: 1, selectionMode: 'files', base, head,
  changedPaths: ['public/lake-audio/koto-performance.wav'], selected, skipped: [gate('cinema')], browser: [], fallbackReasons: [] });
const temporary = async t => {
  const root = await mkdtemp(join(tmpdir(), 'lumen-affected-runner-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
};

async function handoffFixture(t) {
  const directory = await temporary(t);
  const args = { directory, number: '123', goals: { R1: 'private goal', R2: 'direct evidence' },
    mapping: { R1: ['build', 'coast-browser'], R2: [] } };
  const plan = { schemaVersion: 1, base, head, executionHead: head, cleanCheckout: true, runId: 'fixture',
    selected: [gate('build')], skipped: gateIds.standard.filter(id => id !== 'build').map(gate),
    browser: gateIds.browser.map(id => ({ ...gate(id), selected: id === 'coast-browser' })),
    changedPaths: ['private input'], fallbackReasons: [], blockingReasons: [] };
  const log = 'private diagnostic';
  const results = ['build', 'coast-browser'].map(id => ({ id, status: 'passed', exitCode: 0, signal: null,
    totals: id === 'build' ? {} : { tests: 1, pass: 1, skipped: 0, fail: 0 },
    spawnFailed: false, log: 'private location', logSha256: createHash('sha256').update(log).digest('hex') }));
  for (const result of results) await writeFile(join(directory, result.id + '.log'), log);
  const report = { schemaVersion: 1, executionSha: head, expectedCiExecutionSha: head, planOnly: false,
    browserRequested: true, plan, results };
  const save = async () => {
    await writeFile(join(directory, 'plan.json'), JSON.stringify(plan));
    await writeFile(join(directory, 'results.json'), JSON.stringify(report));
  };
  await save();
  return { args, plan, report, save };
}

test('handoff reconstructs gate evidence, suppresses raw fields and compares restored conditions', async t => {
  const { args } = await handoffFixture(t);
  const result = await handoff(args);
  assert.equal(result.evidence.build.state, 'passed');
  assert.deepEqual(result.remaining, []);
  assert.equal(result.conditions.R2.review, 'direct-evidence-required');
  assert.equal(result.acceptance, 'manual-review-required');
  assert.doesNotMatch(JSON.stringify(result), /private/);
  assert.deepEqual(await handoff({ ...args, previous: result }), result);
  const other = await handoff({ ...args, previous: { ...result, execution: base } });
  assert.ok(other.concerns.includes('different-handoff-revision'));
  await assert.rejects(handoff({ ...args, previous: result, goals: { ...args.goals, R1: 'changed' } }));
  for (const mapping of [{ R1: [] }, { R1: ['unknown'], R2: [] }, { R1: [], R2: [], R3: [] }]) {
    await assert.rejects(handoff({ ...args, mapping }));
  }
  await rm(join(args.directory, 'build.log'));
  assert.equal((await handoff(args)).evidence.build.state, 'needs-review');
});

test('unknown reporters and incomplete test counts never promote skipped cases to passed', async t => {
  const { args, report, save } = await handoffFixture(t);
  for (const prefix of ['#', 'ℹ']) {
    const counts = testTotals(['tests 1', 'pass 0', 'fail 0', 'skipped 1'].map(item => prefix + ' ' + item).join('\r\n'));
    assert.deepEqual(counts, { tests: 1, pass: 0, fail: 0, skipped: 1 });
  }
  for (const totals of [undefined, testTotals('unknown reporter'), { tests: 1, pass: 1, fail: 0 },
    { tests: 1, pass: 0, fail: 0, skipped: 1 }, { tests: 0, pass: 0, fail: 0, skipped: 0 },
    { tests: 2, pass: 1, fail: 0, skipped: 0 }]) {
    report.results[1].totals = totals;
    await save();
    const result = await handoff(args);
    assert.deepEqual(result.remaining, ['coast-browser']);
    assert.equal(result.evidence['coast-browser'].state, 'needs-review');
    assert.equal(result.evidence.build.state, 'passed');
  }
});

test('handoff never treats stale, missing, skipped or unexecuted evidence as success', async t => {
  for (const mutate of [
    ({ report }) => { report.planOnly = true; },
    ({ plan }) => { plan.changedPaths = []; },
    ({ plan }) => { plan.cleanCheckout = false; },
    ({ report }) => { report.plan = { ...report.plan, runId: 'earlier' }; },
    ({ report }) => { report.expectedCiExecutionSha = base; },
    ({ report }) => { report.executionSha = base; },
    ({ report }) => { report.results[0].totals = { skipped: 1 }; },
    ({ report }) => { report.results.reverse(); },
    ({ report }) => { report.results[0].exitCode = 1; },
    ({ report }) => { report.results[0].logSha256 = 'corrupted'; },
    ({ plan }) => { plan.blockingReasons.push('roster'); },
  ]) {
    const f = await handoffFixture(t);
    mutate(f);
    await f.save();
    const result = await handoff(f.args);
    assert.notEqual(result.evidence.build.state, 'passed');
  }
  const { args, report, save } = await handoffFixture(t);
  report.results.pop();
  report.results[0].status = 'failed';
  await save();
  const partial = await handoff(args);
  assert.equal(partial.evidence.build.state, 'failed');
  assert.equal(partial.evidence['coast-browser'].state, 'not-run');
  assert.deepEqual(partial.conditions.R1.missing, args.mapping.R1);
  await rm(join(args.directory, 'results.json'));
  assert.ok((await handoff(args)).concerns.includes('missing-or-mismatched-results'));
});

test('PR and push use immutable event endpoints, with different comparison semantics', () => {
  assert.deepEqual(eventComparison('pull_request', { pull_request: { base: { sha: base }, head: { sha: head } } }),
    { base, head, diffMode: 'merge-base' });
  assert.deepEqual(eventComparison('push', { before: base, after: head }), { base, head, diffMode: 'direct' });
  for (const [name, event] of [['push', { before: '0'.repeat(40), after: head }], ['pull_request', {}], ['unknown', {}]]) {
    assert.ok(eventComparison(name, event).forceAllReasons.length);
  }
  assert.throws(() => parseArguments(['--ci', '--base', base]));
  assert.throws(() => parseArguments(['--head', head]));
  assert.throws(() => parseArguments(['--output']));
  assert.throws(() => parseArguments(['--unrecognized']));
});

test('empty selection never starts a child or becomes an application-test pass', async t => {
  const root = await temporary(t);
  const result = await checkAffected({}, { root, environment: {}, planner: async () => plan([]),
    execute: async () => { throw new Error('An empty plan must not start test discovery.'); }, print() {} });
  assert.equal(result.exitCode, 0); assert.deepEqual(result.report.results, []);
  const summary = await readFile(join(root, 'artifacts/ci/summary.md'), 'utf8');
  assert.match(summary, /not applicable/); assert.match(summary, /Passed: 0/);
});

test('a failed selected process fails validation and prevents unneeded later commands', async t => {
  const root = await temporary(t);
  await writeFile(join(root, 'package.json'), JSON.stringify({ scripts: {
    failed: 'node -e "process.exit(7)"', later: 'node -e "process.exit(0)"',
  } }));
  const result = await checkAffected({}, { root, environment: { npm_execpath: process.env.npm_execpath },
    planner: async () => plan([gate('failed'), gate('later')]), print() {} });
  assert.equal(result.exitCode, 1); assert.equal(result.report.results.length, 1);
  assert.equal(result.report.results[0].status, 'failed'); assert.equal(result.report.results[0].exitCode, 7);
  const report = JSON.parse(await readFile(join(root, 'artifacts/ci/results.json')));
  assert.equal(report.results[0].exitCode, 7);
  const summary = await readFile(join(root, 'artifacts/ci/summary.md'), 'utf8');
  assert.match(summary, /later \| not executed/); assert.match(summary, /cinema \| not applicable/);
});

test('a stale catalog stops even a browser prerequisite build and reports the recovery command', async t => {
  const root = await temporary(t);
  const result = await checkAffected({ browser: true }, { root, environment: {}, print() {},
    planner: async () => ({ ...plan([gate('catalog'), gate('coast')]), browser: [{ ...gate('coast-browser'), selected: true }] }),
    execute: async ({ id }) => ({ id, status: 'failed', exitCode: 1 }),
  });
  assert.equal(result.exitCode, 1);
  assert.deepEqual(result.report.results.map(row => row.id), ['catalog']);
  assert.match(await readFile(join(root, 'artifacts/ci/summary.md'), 'utf8'), /npm run generate:interaction-catalog/);
});

test('spawn errors and exceptions are failures with retained result records', async t => {
  const root = await temporary(t);
  const missing = await executeGate(gate('anything'), { root, output: join(root, 'spawn'), npmPath: join(root, 'missing-npm-cli.mjs') });
  assert.equal(missing.status, 'failed');
  const spawnFailure = await executeGate(gate('anything'), { root: join(root, 'nonexistent'), output: join(root, 'spawn-error') });
  assert.equal(spawnFailure.status, 'failed'); assert.equal(spawnFailure.spawnFailed, true);
  const result = await checkAffected({}, { root, environment: {}, planner: async () => plan([gate('first')]),
    execute: async () => { throw new Error('private diagnostic must not be copied'); }, print() {} });
  assert.equal(result.exitCode, 1); assert.equal(result.report.results[0].executionError, true);
  assert.doesNotMatch(await readFile(join(root, 'artifacts/ci/results.json'), 'utf8'), /private diagnostic/);
});

test('an unregistered test or mismatched execution tree cannot be hidden by passing existing gates', async t => {
  const root = await temporary(t);
  let executed = false;
  const blockedPlan = { ...plan([gate('first')]), blockingReasons: ['A new test has no registered execution command.'] };
  const result = await checkAffected({}, { root, environment: {}, planner: async () => blockedPlan,
    execute: async () => { executed = true; }, print() {} });
  assert.equal(result.exitCode, 1); assert.equal(executed, false); assert.deepEqual(result.report.results, []);
  assert.match(await readFile(join(root, 'artifacts/ci/summary.md'), 'utf8'), /Planning blocked/);
  const event = join(root, 'event.json'); await writeFile(event, JSON.stringify({ before: base, after: head }));
  const mismatch = await checkAffected({ ci: true }, { root,
    environment: { GITHUB_EVENT_NAME: 'push', GITHUB_EVENT_PATH: event, GITHUB_SHA: head },
    planner: async () => ({ ...plan([]), executionHead: base }), print() {} });
  assert.equal(mismatch.exitCode, 1); assert.equal(mismatch.report.executionSha, base);
});

test('CI event read failure forces baseline, and valid payload never uses local working files', async t => {
  const root = await temporary(t);
  const observed = [];
  const planner = async options => { observed.push(options); return plan([]); };
  await checkAffected({ ci: true, planOnly: true }, { root, environment: { GITHUB_EVENT_PATH: join(root, 'missing') }, planner, print() {} });
  assert.ok(observed[0].forceAllReasons.length); assert.equal(observed[0].includeWorkingTree, false);
  const path = join(root, 'event.json'); await writeFile(path, JSON.stringify({ before: base, after: head }));
  await checkAffected({ ci: true, planOnly: true }, { root, environment: { GITHUB_EVENT_PATH: path, GITHUB_EVENT_NAME: 'push' }, planner, print() {} });
  assert.equal(observed[1].diffMode, 'direct'); assert.equal(observed[1].base, base); assert.equal(observed[1].head, head);
});

test('browser execution is opt-in and adds the required build exactly once', async t => {
  const root = await temporary(t), executed = [];
  const browser = { ...gate('lake-browser'), selected: true };
  const planner = async () => ({ ...plan([]), browser: [browser] });
  const execute = async item => { executed.push(item.id); return { id: item.id, status: 'passed', seconds: 0, totals: {} }; };
  await checkAffected({}, { root, environment: {}, planner, execute, print() {} });
  assert.deepEqual(executed, []);
  const result = await checkAffected({ browser: true }, { root, environment: {}, planner, execute, print() {} });
  assert.equal(result.exitCode, 0); assert.deepEqual(executed, ['build', 'lake-browser']);
  assert.match(await readFile(join(root, 'artifacts/ci/summary.md'), 'utf8'), /build \| passed/);
});
