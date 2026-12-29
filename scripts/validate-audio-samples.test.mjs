import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { validateAudioSamples } from './validate-audio-samples.mjs';
import { samples } from './sound-samples.mjs';

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'audio-ledger-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'public/audio'), { recursive: true });
  await mkdir(join(root, 'src'));
  const bytes = Buffer.from('test audio bytes');
  await writeFile(join(root, 'public/audio/note.wav'), bytes);
  await writeFile(join(root, 'src/player.ts'), 'export const note = "/audio/note.wav";');
  const source = {
    id: 'self-recorded-koto', status: 'adopted',
    nameAndFiles: { title: 'Test note', originalFilename: 'note.wav' },
    roles: { creator: 'Test creator', recordist: 'Test creator', performer: 'Test creator' },
    officialSource: { url: 'https://example.org/recording' },
    license: { spdx: 'CC0-1.0', statementUrl: 'https://example.org/recording',
      legalCodeUrl: 'https://creativecommons.org/publicdomain/zero/1.0/legalcode' },
    checkedDate: '2026-11-27',
    licenseEvidence: { checkedAt: '2026-11-27T12:00:00Z', shortRecord: 'Test-only observed statement',
      observedLicenseHref: 'https://creativecommons.org/publicdomain/zero/1.0/' },
    rights: { affirmer: 'Test creator', confirmedScope: ['Own performance and recording'], basis: 'Test fixture' },
    thirdParty: { composition: 'Single note', performance: 'Own', recording: 'Own',
      otherRights: 'No declared third-party content', intent: 'Instrument samples', conclusion: 'Fixture only' },
    sourceIdentity: { sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length,
      complete: true, kind: 'original-recording' },
    retrievalAndProcessing: { steps: ['Test fixture creation'] },
    distribution: [{ path: 'public/audio/note.wav', sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length }],
    usage: [{ path: 'src/player.ts', purpose: 'Test instrument playback' }],
    quality: { status: 'technical-test-only', evidence: 'Fixture bytes, no listening claim' }, uncertainties: [],
  };
  return { root, source, manifest: { schemaVersion: 1, casePolicy: { newExternalAudioLicense: 'CC0-1.0' },
    sources: [source], managedAudioDirectories: ['public/audio'] } };
}

test('adopted source evidence points to identical distributed bytes and a real usage path', async t => {
  const { root, manifest } = await fixture(t);
  assert.deepEqual(await validateAudioSamples(root, manifest), { errors: [], files: 1, adoptedSources: 1 });
});

test('changed audio cannot retain a stale hash or byte count', async t => {
  const { root, manifest } = await fixture(t);
  await writeFile(join(root, 'public/audio/note.wav'), 'different wave');
  assert.match((await validateAudioSamples(root, manifest)).errors.join('\n'), /bytes\/hash mismatch/);
});

test('a candidate cannot distribute audio or have active implementation usage', async t => {
  const { root, source, manifest } = await fixture(t);
  source.status = 'candidate';
  assert.match((await validateAudioSamples(root, manifest)).errors.join('\n'), /unadopted candidate/);
});

test('CC0 case constraint does not become a global ban on other licensed cases', async t => {
  const { root, source, manifest } = await fixture(t);
  source.license.spdx = 'CC-BY-4.0';
  source.license.legalCodeUrl = 'https://creativecommons.org/licenses/by/4.0/legalcode';
  assert.match((await validateAudioSamples(root, manifest)).errors.join('\n'), /case policy/);
  delete manifest.casePolicy.newExternalAudioLicense;
  assert.deepEqual((await validateAudioSamples(root, manifest)).errors, []);
});

test('adopted records need observed license and separate performance-rights assessment', async t => {
  const { root, source, manifest } = await fixture(t);
  delete source.thirdParty.performance;
  source.licenseEvidence.observedLicenseHref = 'https://example.org/free';
  const { errors } = await validateAudioSamples(root, manifest);
  assert.match(errors.join('\n'), /CC0 1.0 observation/);
  assert.match(errors.join('\n'), /performance required/);
});

test('distribution and usage cannot escape the repository through traversal or symlinks', async t => {
  const { root, source, manifest } = await fixture(t);
  source.distribution[0].path = '../outside.wav';
  await symlink(tmpdir(), join(root, 'outside-link'), process.platform === 'win32' ? 'junction' : 'dir');
  source.usage[0].path = 'outside-link';
  const { errors } = await validateAudioSamples(root, manifest);
  assert.match(errors.join('\n'), /path leaves repository/);
  assert.match(errors.join('\n'), /symlink leaves repository/);
});

test('managed audio inventory rejects an unrecorded file and unadopted derivative source', async t => {
  const { root, source, manifest } = await fixture(t);
  await writeFile(join(root, 'public/audio/extra.ogg'), 'unrecorded');
  manifest.generatedAssets = [{ ...source.distribution[0], generator: 'src/player.ts', sourceIds: ['not-adopted'] }];
  const { errors } = await validateAudioSamples(root, manifest);
  assert.match(errors.join('\n'), /no distribution/);
  assert.match(errors.join('\n'), /unadopted source/);
});

import { auditCatalog, auditDelivery, inspectPlayer } from './validate-sound.mjs';
import { readWorldProfiles } from './world-inventory.mjs';

test('playback inventory rejects duplicate, empty or implicit world registrations', () => {
  const source = fields => `const profiles = { ${fields} } as const satisfies Record<string, WorldProfile>;`;
  assert.deepEqual([...readWorldProfiles(source("coast: {score:'horizon'}, lake: {score:null}"))],
    [['coast', { score: 'horizon' }], ['lake', { score: null }]]);
  for (const fields of ['', 'coast: {}', 'coast: {score:null}, coast: {score:null}', '...more', 'coast: {score:key}']) {
    assert.throws(() => readWorldProfiles(source(fields)));
  }
});

test('delivery requires Sound provenance, complete edits and an exact lossless file inventory', async t => {
  const { readFile } = await import('node:fs/promises');
  const catalog = JSON.parse(await readFile(new URL('../assets/sound/catalog.json', import.meta.url)));
  assert.deepEqual(auditCatalog(catalog), []);
  for (const corrupt of [
    c => { c.generator = 'recording'; },
    c => { delete c.sources.air.sha256; },
    c => { c.sources.air.description = ''; },
    c => { c.files.air.frames++; },
    c => { c.files.air.source = 'unlisted'; },
    c => { c.files.tile.starts[0] = -1; },
    c => { c.files.tile.fade = 90; },
    c => { c.files.air.rotation = c.files.air.frames; },
    c => { c.files.air.worlds = ['unknown']; },
  ]) {
    const broken = structuredClone(catalog);
    corrupt(broken);
    assert.ok(auditCatalog(broken).length);
  }
  const root = await mkdtemp(join(tmpdir(), 'sound-delivery-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const files = { cue: catalog.files.cue };
  assert.match((await auditDelivery(root, files)).join(), /missing asset/);
  await mkdir(join(root, 'sound'));
  const bytes = await readFile(new URL('../public/sound/cue.flac', import.meta.url));
  const path = join(root, 'sound/cue.flac');
  await writeFile(path, bytes);
  assert.deepEqual(await auditDelivery(root, files), []);
  await writeFile(join(root, 'hidden.bin'), bytes);
  await writeFile(join(root, 'foreign.ogg'), 'untracked');
  bytes[19] ^= 1;
  await writeFile(path, bytes);
  const errors = await auditDelivery(root, files);
  for (const expected of ['hidden.bin', 'foreign.ogg', 'mismatch', 'stream format']) {
    assert.ok(errors.some(message => message.includes(expected)), expected);
  }
  await symlink(path, join(root, 'link'));
  await assert.rejects(auditDelivery(root, files), /Symbolic link/);
});

test('sound policy distinguishes response processing from fallback tone generation', () => {
  const inspect = source => inspectPlayer('coast/CoastAudio.ts', source, new Set(['stone'])).errors;
  assert.deepEqual(inspect('function createRockImpulse(ctx) { return ctx.createBuffer(2, n, rate) }'), []);
  assert.deepEqual(inspect("// ctx.createOscillator()\nbank.load(['stone'])"), []);
  for (const code of ["ctx['createOscillator']()", "bank.load(['other'])", 'new AudioBuffer(opts)',
    "const cues = ['other'] as const; bank.load([...cues, 'stone'])",
    "const sounds = ['stone', 'other']; bank.load(sounds)",
    "bank.get(isNight ? 'stone' : 'other')", "fetch('voice.flac?v=3')",
    "fetch('https://media.invalid/track.mp3')", "new Audio('data:audio/ogg,...')",
    'function fallback(ctx) { return ctx.createBuffer(1, n, rate) }', "import './kotoPhysicalModel'"]) {
    assert.ok(inspect(code).length, code);
  }
});

test('distributed takes decode completely, without silent cuts, clipping or isolated jumps at loop seams', async () => {
  const { readFile } = await import('node:fs/promises');
  const catalog = JSON.parse(await readFile(new URL('../assets/sound/catalog.json', import.meta.url)));
  for (const [name, entry] of Object.entries(catalog.files)) {
    const pcm = samples(name);
    const width = entry.channels;
    assert.equal(pcm.length, entry.frames * width, name);
    const frames = entry.frames / (entry.starts?.length ?? 1);
    assert.ok(Number.isSafeInteger(frames) && frames > 1 && [1, 2].includes(width), name);
    for (let channel = 0; channel < width; channel++) {
      for (let start = channel; start < pcm.length; start += frames * width) {
        let peak = 0;
        let differences = 0;
        for (let frame = 0; frame < frames; frame++) {
          const i = start + frame * width;
          peak = Math.max(peak, Math.abs(pcm[i]));
          if (frame) differences += (pcm[i] - pcm[i - width]) ** 2;
        }
        assert.ok(peak > 0 && peak < 32767 / 32768, name + ' peak at ' + start);
        if (entry.overlap) {
          const jump = Math.abs(pcm[start] - pcm[start + (frames - 1) * width]);
          // Screen large discontinuities against the signal's own first differences.
          // Listening across repeated joins remains a separate acceptance step.
          assert.ok(jump <= 6 * Math.sqrt(differences / (frames - 1)) + 1 / 32768, name + ' loop');
        }
      }
    }
  }
});
