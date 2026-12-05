import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { test } from 'node:test';

const root = fileURLToPath(new URL('../', import.meta.url));
const assets = join(root, 'public/xr-controllers');
const script = join(root, 'scripts/prepare-xr-controller-assets.py');
const json = path => JSON.parse(readFileSync(path, 'utf8'));
const digest = data => createHash('sha256').update(data).digest('hex');
const noNetwork = `import runpy,socket,sys
def deny(*args,**kwargs): raise RuntimeError('NETWORK_FORBIDDEN')
socket.socket=deny
socket.create_connection=deny
sys.argv=sys.argv[1:]
runpy.run_path(sys.argv[0],run_name='__main__')`;
function pythonCommand(platform = process.platform, override = process.env.PYTHON) {
  return override || (platform === 'win32' ? 'python' : 'python3');
}
function pythonRecord(result) {
  if (result.error || result.signal || result.status === null) throw new Error('PYTHON_PROCESS_FAILED');
  if (typeof result.stdout !== 'string' || !result.stdout.trim()) throw new Error('PYTHON_OUTPUT_MISSING');
  try { return JSON.parse(result.stdout.trim().split('\n').at(-1)); }
  catch { throw new Error('PYTHON_OUTPUT_INVALID'); }
}
function runPython(args) {
  const result = spawnSync(pythonCommand(), ['-B', ...args], { encoding: 'utf8', windowsHide: true, timeout: 30_000 });
  return { status: result.status, record: pythonRecord(result) };
}
function prepare(args = []) {
  return runPython(['-c', noNetwork, script, ...args]);
}
function temporary(t, copy = false) {
  const dir = mkdtempSync(join(tmpdir(), 'lumen-xr-assets-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  if (copy) cpSync(assets, dir, { recursive: true });
  return dir;
}
function tree(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
    .map(entry => relative(dir, join(entry.parentPath, entry.name))).sort();
}
function helper(name) {
  const context = { module: { exports: {} } };
  vm.runInNewContext(readFileSync(join(assets, 'source/generation', name), 'utf8'), context, { timeout: 1000 });
  return context.module.exports;
}
function gltf(data) { return JSON.parse(data.subarray(20, 20 + data.readUInt32LE(12)).toString()); }
function rewriteGlb(path, mutate) {
  const data = readFileSync(path), originalSize = data.readUInt32LE(12), model = gltf(data);
  mutate(model);
  const text = Buffer.from(JSON.stringify(model));
  const body = Buffer.concat([text, Buffer.alloc((4 - text.length % 4) % 4, 0x20)]);
  const header = Buffer.alloc(20); header.write('glTF'); header.writeUInt32LE(2, 4);
  header.writeUInt32LE(20 + body.length + data.length - 20 - originalSize, 8);
  header.writeUInt32LE(body.length, 12); header.writeUInt32LE(0x4e4f534a, 16);
  writeFileSync(path, Buffer.concat([header, body, data.subarray(20 + originalSize)]));
}
function directSubset(modelRoot) {
  const code = `import importlib.util,json,sys
from pathlib import Path
assert sys.dont_write_bytecode
s=importlib.util.spec_from_file_location('xr_assets',sys.argv[1]);m=importlib.util.module_from_spec(s);s.loader.exec_module(m)
try:
 m.runtime_subset(m.load(Path(sys.argv[2])),Path(sys.argv[3]))
 print(json.dumps({'rejected':False}))
except (ValueError,AssertionError) as e:
 print(json.dumps({'rejected':True,'code':str(e)}))`;
  const result = runPython(['-c', code, script,
    join(assets, 'source/official-profiles/generic-trigger.json'), modelRoot]);
  assert.equal(result.status, 0);
  return result.record;
}

test('Python command selection respects the platform and explicit executable override', () => {
  assert.equal(pythonCommand('win32', ''), 'python');
  assert.equal(pythonCommand('linux', ''), 'python3');
  assert.equal(pythonCommand('win32', 'C:/fixture/python.exe'), 'C:/fixture/python.exe');
  assert.equal(pythonCommand('linux', '/fixture/python'), '/fixture/python');
  for (const result of [{ error: new Error('private process details'), status: null }, { status: null }, { status: 0, signal: 'SIGTERM' }]) {
    assert.throws(() => pythonRecord(result), { message: 'PYTHON_PROCESS_FAILED' });
  }
  for (const stdout of [undefined, '', '  ']) assert.throws(() => pythonRecord({ status: 1, stdout }), { message: 'PYTHON_OUTPUT_MISSING' });
  assert.throws(() => pythonRecord({ status: 1, stdout: 'private invalid output' }), { message: 'PYTHON_OUTPUT_INVALID' });
  assert.deepEqual(pythonRecord({ status: 2, stdout: '{"code":"FINITE_CODE"}\n' }), { code: 'FINITE_CODE' });
});

test('local input boundaries accept package paths and reject traversal or absolute paths on every platform', () => {
  const code = `import importlib.util,json,sys
from pathlib import Path
s=importlib.util.spec_from_file_location('xr_assets',sys.argv[1]);m=importlib.util.module_from_spec(s);s.loader.exec_module(m)
root=Path(sys.argv[2])
valid=m.package_file(root,'profiles/generic-trigger/profile.json').is_file()
rejected=[]
for path in ['../manifest.json','/manifest.json','C:/manifest.json',r'profiles\\generic-trigger\\profile.json','']:
 try: m.package_file(root,path)
 except m.PreparationError as e: rejected.append(e.code)
print(json.dumps({'valid':valid,'rejected':rejected}))`;
  const result = runPython(['-c', code, script, assets]);
  assert.equal(result.status, 0);
  assert.equal(result.record.valid, true);
  assert.equal(result.record.rejected.length, 5);
  // A rooted path without a drive is relative to the current drive on Windows.
  // Both parser rejection and the resolved-root boundary must fail closed.
  assert.ok(result.record.rejected.every(code => ['INVALID_LOCAL_PATH', 'MISSING_LOCAL_INPUT'].includes(code)));
});

test('offline check names its runtime scope while raw upstream findings remain incomplete', () => {
  const result = prepare(['--check']);
  assert.equal(result.status, 0);
  assert.equal(result.record.verifiedScope, 'local-originals-and-runtime-supported-subset');
  assert.equal(result.record.officialMergedProfilesEqual, 5);
  assert.equal(result.record.sourceModelsVerified, 10);
  assert.equal(result.record.runtimeVisualResponses, 60);
  assert.equal(result.record.rawUpstreamComplete, false);
  assert.deepEqual(result.record.rawUpstreamFindings,
    { layoutRootMissing: 10, componentRootMissing: 27, visualNodeReferenceMissing: 9, excludedNoneLayouts: 2 });
});

test('a separate complete output is reproduced byte-for-byte with network forbidden', t => {
  const output = temporary(t);
  assert.equal(prepare(['--write', '--output', output]).status, 0);
  assert.deepEqual(tree(output), tree(assets));
  for (const path of tree(assets)) assert.equal(digest(readFileSync(join(output, path))), digest(readFileSync(join(assets, path))), path);
});

test('pinned official pure helpers independently reproduce all five merged references', () => {
  const expand = helper('expandRegistryProfile.js'), merge = helper('buildAssetProfile.js');
  for (const profile of json(join(assets, 'manifest.json')).profiles) {
    const id = profile.profileId;
    const result = merge(json(join(assets, 'source/asset-info', `${id}.json`)), expand(json(join(assets, 'source/registry', `${id}.json`))));
    assert.deepEqual(JSON.parse(JSON.stringify(result)), json(join(assets, 'source/official-profiles', `${id}.json`)));
  }
});

test('local path bases, original model identities and supported button animations agree', () => {
  const manifest = json(join(assets, 'manifest.json')), base = new URL('https://example.invalid/xr-controllers/');
  const schema = json(join(assets, 'manifest.schema.json'));
  assert.deepEqual(Object.keys(manifest).sort(), [...schema.required].sort());
  assert.deepEqual(Object.keys(manifest).sort(), Object.keys(schema.properties).sort());
  assert.equal(manifest.defaultUnknownProfile, 'generic-trigger');
  assert.deepEqual(manifest.supportedHandedness, ['left', 'right']);
  assert.equal(manifest.modelAssetBytes, 'unchanged');
  assert.equal(manifest.profiles.length, 5);
  assert.equal(new Set(manifest.profiles.map(p => p.profileId)).size, 5);
  assert.equal(/candidateOnly|private-status|\/private\/|\/Users\//.test(JSON.stringify(manifest)), false);
  for (const profile of manifest.profiles) {
    assert.deepEqual(Object.keys(profile).sort(), [...schema.$defs.profile.required].sort());
    const runtime = json(join(assets, profile.profilePath)), original = json(join(assets, 'source/official-profiles', `${profile.profileId}.json`));
    assert.deepEqual(Object.keys(runtime.layouts), ['left', 'right']);
    assert.equal(profile.representation, profile.profileId.startsWith('generic-') ? 'generic-proxy' : 'device-model');
    for (const side of ['left', 'right']) {
      const layout = profile.layouts[side], url = new URL(layout.assetPath, base);
      assert.deepEqual(Object.keys(layout).sort(), [...schema.$defs.layout.required].sort());
      assert.equal(url.origin, base.origin); assert.ok(url.pathname.startsWith(base.pathname));
      assert.equal(url.href, new URL(runtime.layouts[side].assetPath, new URL(profile.profilePath, base)).href);
      const data = readFileSync(join(assets, layout.assetPath));
      assert.equal(data.length, layout.rawBytes); assert.equal(digest(data), layout.sha256);
      assert.equal(createHash('sha1').update(Buffer.from(`blob ${data.length}\0`)).update(data).digest('hex'), layout.gitBlobSha1);
      assert.equal(layout.attachObject, 'GLTF.scene'); assert.equal(layout.advisoryRootNamesRead, false);
      const model = gltf(data), names = new Set(model.nodes.map(node => node.name));
      assert.deepEqual(model.extensionsRequired ?? [], []); assert.deepEqual(model.extensionsUsed ?? [], []);
      assert.ok([...model.buffers, ...model.images].every(resource => !('uri' in resource)));
      for (const response of layout.animationPlan) for (const field of ['valueNodeName', 'minNodeName', 'maxNodeName']) {
        if (field in response) assert.ok(names.has(response[field]));
      }
      for (const [id, component] of Object.entries(runtime.layouts[side].components)) {
        assert.deepEqual(component.gamepadIndices, original.layouts[side].components[id].gamepadIndices);
        if (id !== 'menu') assert.deepEqual(component, original.layouts[side].components[id]);
      }
      for (const [index, id] of (side === 'left' ? ['x-button', 'y-button'] : ['a-button', 'b-button']).entries()) {
        if (id in runtime.layouts[side].components) assert.equal(runtime.layouts[side].components[id].gamepadIndices.button, index + 4);
      }
    }
  }
});

test('strict original-reference mode reports incompleteness instead of claiming all-static success', () => {
  const result = prepare(['--strict-upstream']);
  assert.equal(result.status, 2); assert.equal(result.record.rawUpstreamComplete, false);
  assert.equal(result.record.explicitOmittedMenuResponses, 3);
});

test('a changed original model is rejected by check and is not overwritten', t => {
  const dir = temporary(t, true), path = join(dir, 'profiles/meta-quest-touch-plus/left.glb');
  const bytes = readFileSync(path); bytes[bytes.length - 1] ^= 1; writeFileSync(path, bytes);
  const result = prepare(['--check', '--asset-root', dir]);
  assert.equal(result.status, 1); assert.equal(result.record.error, 'SOURCE_BYTES_MISMATCH');
  assert.equal(digest(readFileSync(path)), digest(bytes));
});

test('altering a runtime face-button index cannot be accepted as the official mapping', t => {
  const dir = temporary(t, true), path = join(dir, 'profiles/meta-quest-touch-plus/profile.json'), value = json(path);
  value.layouts.left.components['x-button'].gamepadIndices.button = 5;
  writeFileSync(path, JSON.stringify(value));
  const result = prepare(['--check', '--asset-root', dir]);
  assert.equal(result.status, 1); assert.equal(result.record.error, 'STALE_GENERATED_FILE');
  assert.equal(json(path).layouts.left.components['x-button'].gamepadIndices.button, 5);
});

test('required non-menu visual nodes and unique node identities fail closed', t => {
  for (const [kind, expected] of [['missing', 'UNEXPECTED_MISSING_VISUAL_NODE'], ['duplicate', 'AMBIGUOUS_NODE_NAMES']]) {
    const dir = temporary(t), target = join(dir, 'generic-trigger'); cpSync(join(assets, 'profiles/generic-trigger'), target, { recursive: true });
    rewriteGlb(join(target, 'left.glb'), model => {
      if (kind === 'missing') model.nodes.find(n => n.name === 'xr_standard_trigger_pressed_min').name = 'fixture_missing';
      else model.nodes[1].name = model.nodes[0].name;
    });
    assert.deepEqual(directSubset(dir), { rejected: true, code: expected });
  }
});

test('a model resource that would require another URL is rejected before runtime loading', t => {
  const dir = temporary(t), target = join(dir, 'generic-trigger'); cpSync(join(assets, 'profiles/generic-trigger'), target, { recursive: true });
  rewriteGlb(join(target, 'left.glb'), model => { model.buffers[0].uri = 'https://example.invalid/unsupported.bin'; });
  assert.deepEqual(directSubset(dir), { rejected: true, code: 'NON_EMBEDDED_MODEL_RESOURCE' });
});

test('missing notice and orphan distribution files cannot produce a complete package', t => {
  const missing = temporary(t, true); unlinkSync(join(missing, 'notices/W3C-LICENSE.txt'));
  assert.equal(prepare(['--check', '--asset-root', missing]).record.error, 'MISSING_LOCAL_INPUT');
  const orphan = temporary(t, true); writeFileSync(join(orphan, 'orphan.glb'), 'fixture');
  assert.equal(prepare(['--check', '--asset-root', orphan]).record.error, 'MISSING_OR_ORPHAN_DISTRIBUTION_FILE');
});
