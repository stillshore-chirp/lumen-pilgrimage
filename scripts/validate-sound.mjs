import { createHash } from 'node:crypto';
import { lstat, open, readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';
import { readWorldProfiles } from './world-inventory.mjs';

const worlds = new Set(['coast', 'overlook', 'lake', 'sidereal', 'kasumi', 'residence', 'atrium', 'cinema']);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const hash = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const id = value => typeof value === 'string' && /^[a-z][a-z0-9-]*$/.test(value);
const media = /\.(?:wav|wave|ogg|oga|opus|mp[23]|aac|aif[f]?|flac|m4a|webm|midi?|pcm|caf|wma|mp4)$/i;
const allowedBuffers = new Map([
  ['coast/CoastAudio.ts', 'createRockImpulse'],
  ['coast/soundBank.ts', 'split'],
  ['coast/world/lake/lakeKotoAsset.ts', 'decode'],
  ['coast/world/sidereal/siderealAudio.ts', 'build'],
  ['coast/world/residence/residenceAudioSamples.ts', 'createRoomImpulse'],
  ['coast/world/cinema/cinemaAcoustics.ts', 'createCinemaTail'],
  ['coast/world/atrium/atriumAudioSamples.ts', 'createAtriumRoomTail'],
]);
const decoders = new Set(['coast/CoastAudio.ts', 'coast/soundBank.ts',
  'coast/world/lake/lakeAudio.ts', 'coast/world/lake/lakeKotoAsset.ts']);
const worklets = new Set(['monitor/monitorSurround.ts', 'coast/world/cinema/cinemaRoomAudio.ts']);

// Match syntax, not comments. An exception applies to a particular DSP operation,
// never to the rest of the file. Changes to DSP still require substantive review.
export function inspectPlayer(path, source, names) {
  const tree = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const errors = [], uses = new Set();
  const fail = (node, what) => errors.push(path + ':' + (tree.getLineAndCharacterOfPosition(node.getStart()).line + 1) + ' ' + what);
  function checkNames(node, seen = new Set()) {
    if (!node || seen.has(node)) return;
    seen.add(node);
    if (ts.isStringLiteralLike(node)) {
      if (!names.has(node.text)) fail(node, 'unknown bank identifier');
    } else if (ts.isArrayLiteralExpression(node)) {
      for (const item of node.elements) checkNames(item, seen);
    } else if (ts.isSpreadElement(node) || ts.isAsExpression(node) || ts.isParenthesizedExpression(node)
      || ts.isSatisfiesExpression(node)) {
      checkNames(node.expression, seen);
    } else if (ts.isConditionalExpression(node)) {
      checkNames(node.whenTrue, seen);
      checkNames(node.whenFalse, seen);
    } else if (ts.isIdentifier(node)) {
      // Resolve local literal lists, including as-const lists spread into another bank.
      for (let scope = node.parent; scope; scope = scope.parent) {
        if (!ts.isBlock(scope) && !ts.isSourceFile(scope)) continue;
        for (const statement of scope.statements) {
          if (!ts.isVariableStatement(statement)) continue;
          for (const binding of statement.declarationList.declarations) {
            if (ts.isIdentifier(binding.name) && binding.name.text === node.text) {
              if (binding.initializer) checkNames(binding.initializer, seen);
              return;
            }
          }
        }
      }
    }
  }
  function visit(node, scope) {
    if (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) scope = node.name?.getText(tree);
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateTail(node)) {
      const value = node.text;
      if (/^data:audio\/|(?:^|\/)[\w.-]+\.(?:wav|ogg|opus|mp3|aac|m4a|webm|aiff)(?:[?#]|$)/i.test(value)
        || !/^coast\/world\/lake\/(?:kotoSampleModel|lakeKotoScore)\.ts$/.test(path) && /(?:kotoPhysicalModel|kotoSampleModel|kotoExcitationColor|kotoPerformance|lakeKotoScore)(?:\.ts)?$/.test(value)) {
        fail(node, 'external, embedded or retired audio input');
      }
      if (/\.flac(?:[?#]|$)/i.test(value) && !(path === 'coast/soundBank.ts' && value === '.flac')) {
        const key = value.replace(/^sound\//, '').slice(0, -5);
        if (!names.has(key) || !decoders.has(path)) fail(node, 'unregistered audio reference');
        else uses.add(key);
      }
      if (names.has(value)) uses.add(value);
    }
    if (ts.isNewExpression(node) && ['Audio', 'AudioBuffer', 'OscillatorNode', 'PeriodicWave', 'ConstantSourceNode'].includes(node.expression.getText(tree))) {
      fail(node, 'unapproved audio constructor');
    }
    if (ts.isNewExpression(node) && node.expression.getText(tree) === 'AudioWorkletNode' && !worklets.has(path)) {
      fail(node, 'unreviewed worklet');
    }
    if (ts.isCallExpression(node)) {
      const target = node.expression;
      const method = ts.isPropertyAccessExpression(target) ? target.name.text
        : ts.isElementAccessExpression(target) ? target.argumentExpression.text : '';
      if (['createOscillator', 'createPeriodicWave', 'createConstantSource', 'createScriptProcessor'].includes(method)) {
        fail(node, 'procedural sound source');
      }
      if (method === 'createBuffer' && !(node.arguments.length === 1 && path.startsWith('coast/gpu/'))
          && (!allowedBuffers.has(path) || allowedBuffers.get(path) !== scope)) fail(node, 'unreviewed PCM allocation');
      if (method === 'decodeAudioData' && !decoders.has(path)) fail(node, 'unreviewed decoder');
      if (['load', 'get', 'split'].includes(method) && /(?:^|\.)bank$/i.test(target.expression.getText(tree))) {
        const arg = node.arguments[0];
        checkNames(arg);
      }
    }
    ts.forEachChild(node, child => visit(child, scope));
  }
  visit(tree);
  return { errors, uses };
}

async function* files(root, directory = '') {
  const entries = await readdir(resolve(root, directory), { withFileTypes: true });
  for (const entry of entries) {
    const path = directory ? directory + '/' + entry.name : entry.name;
    if (entry.isSymbolicLink()) throw new Error('Symbolic link in audited tree: ' + path);
    if (entry.isDirectory()) yield* files(root, path);
    else if (entry.isFile()) yield path;
  }
}

async function audioHeader(file) {
  const handle = await open(file, 'r');
  try {
    const buffer = Buffer.alloc(12);
    await handle.read(buffer, 0, 12, 0);
    return /^(?:fLaC|OggS|ID3|MThd|FORM....AIFF|RIFF....WAVE)/s.test(buffer.toString('latin1'));
  } finally { await handle.close(); }
}

export async function auditDelivery(directory, entries) {
  const errors = [];
  const expected = new Map(Object.entries(entries).map(([key, item]) => ['sound/' + key + '.flac', item]));
  if ((await lstat(directory)).isSymbolicLink()) throw new Error('Expected physical audio tree');
  for await (const path of files(directory)) {
    const file = resolve(directory, path);
    if (!expected.has(path)) {
      if (path.startsWith('sound/') || media.test(path) || await audioHeader(file)) errors.push(path + ': outside sound catalog');
      continue;
    }
    const item = expected.get(path);
    expected.delete(path);
    const bytes = await readFile(file);
    if (bytes.length !== item.bytes || digest(bytes) !== item.sha256) errors.push(path + ': byte count or SHA-256 mismatch');
    if (bytes.length < 42 || bytes.toString('ascii', 0, 4) !== 'fLaC' || (bytes[4] & 127) !== 0 || bytes.readUIntBE(5, 3) !== 34) {
      errors.push(path + ': missing FLAC STREAMINFO');
      continue;
    }
    const info = bytes.readUInt32BE(18);
    if ((info >>> 12) !== 48000 || ((info >>> 9) & 7) + 1 !== item.channels || ((info >>> 4) & 31) + 1 !== 16
      || bytes.readUIntBE(21, 5) % 2 ** 36 !== item.frames) errors.push(path + ': stream format or duration mismatch');
  }
  for (const path of expected.keys()) errors.push(path + ': missing asset');
  return errors;
}

export function auditCatalog(catalog) {
  const errors = [];
  if (catalog.generator !== 'OpenAI Sound' || catalog.sampleRate !== 48000 || catalog.format !== 'FLAC'
    || catalog.bits !== 16 || !Object.keys(catalog.files).length) errors.push('invalid catalog origin or format');
  const sources = new Set(Object.keys(catalog.sources));
  for (const [key, item] of Object.entries(catalog.files)) {
    const source = catalog.sources[item.source];
    if (!id(key) || !id(item.source) || !source || !hash(source.sha256) || !/^\d{4}-\d\d-\d\d$/.test(source.created)
      || !source.description?.trim() || source.generator && source.generator !== catalog.generator
      || !hash(item.sha256) || !Number.isSafeInteger(item.bytes) || item.bytes < 42 || !item.role?.trim()
      || !Array.isArray(item.worlds) || !item.worlds.length || !item.worlds.every(world => worlds.has(world))
      || ![1, 2].includes(item.channels) || !Number.isSafeInteger(item.frames) || item.frames <= 0) {
      errors.push(key + ': incomplete source or delivery record');
    }
    sources.delete(item.source);
    const valid = t => Number.isFinite(t) && t >= 0;
    if (item.starts) {
      if (!Array.isArray(item.starts) || !item.starts.length || !item.starts.every(valid)
        || !valid(item.fade) || item.fade > item.len
        || !Array.isArray(item.gainDb) || !item.gainDb.every(Number.isFinite) || item.gainDb.length !== item.starts.length
        || !valid(item.len) || Math.round(item.len * 48000) * item.starts.length !== item.frames) errors.push(key + ': invalid cuts');
    } else if (!valid(item.from) || !valid(item.to) || !valid(item.overlap ?? 0) || !Number.isFinite(item.gainDb)
      || (item.overlap ?? 0) * 2 > item.to - item.from
      || !Number.isSafeInteger(item.rotation ?? 0) || (item.rotation ?? 0) < 0 || (item.rotation ?? 0) >= item.frames
      || Math.round((item.to - item.from - (item.overlap ?? 0)) * 48000) !== item.frames) errors.push(key + ': invalid edit');
  }
  if (sources.size) errors.push('unused sources present');
  return errors;
}

export async function validateSound(root, dist = false) {
  const catalog = JSON.parse(await readFile(resolve(root, 'assets/sound/catalog.json'), 'utf8'));
  const errors = auditCatalog(catalog);
  const names = new Set(Object.keys(catalog.files));
  const used = new Map([...names].map(name => [name, new Set()]));
  for await (const path of files(resolve(root, 'src'))) {
    if (!/\.[cm]?[jt]sx?$/.test(path) || path.startsWith('dev/')) continue;
    const source = await readFile(resolve(root, 'src', path), 'utf8');
    const result = inspectPlayer(path, source, names);
    errors.push(...result.errors);
    if (path === 'coast/worldProfiles.ts') {
      const profiles = readWorldProfiles(source);
      if (profiles.size !== worlds.size || [...worlds].some(id => !profiles.has(id))) errors.push('unknown or missing playback world');
      for (const [world, { score: key }] of profiles) {
        if (key === null) continue;
        if (!names.has(key) || catalog.files[key].channels !== 2) errors.push('unknown stereo score for ' + world);
        else used.get(key).add(world);
      }
    } else if (/(?:Audio|AudioAsset|Foley|Ambience|Demo|KotoAsset)\.ts$/.test(path)) {
      const world = path.split('/')[1] === 'world' ? path.split('/')[2] : 'coast';
      for (const key of result.uses) used.get(key).add(world);
    }
  }
  for (const [key, entry] of Object.entries(catalog.files)) {
    if (!used.get(key).size || [...used.get(key)].sort().join() !== [...entry.worlds].sort().join()) {
      errors.push(key + ': playback worlds differ from catalog');
    }
  }
  errors.push(...await auditDelivery(resolve(root, 'public'), catalog.files));
  if (dist) errors.push(...await auditDelivery(resolve(root, 'dist'), catalog.files));
  return { errors, count: names.size };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const { errors, count } = await validateSound(root, process.argv.includes('--dist'));
  for (const error of errors) console.error(error);
  if (errors.length) process.exitCode = 1;
  else console.log('Sound catalog, player and delivery checks passed for ' + count + ' assets.');
}
