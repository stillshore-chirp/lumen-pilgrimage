import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { inputManifest, closureHash, prepare } from './measure-exploration-ui.mjs';

async function fixture(t, extension = 'mjs') {
  const root = await mkdtemp(join(tmpdir(),'lumen-measure-inputs-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  const files = {
    'package.json':'{}', 'package-lock.json':'{}',
    'index.html':'<script type="module" src="/src/main.ts"></script>',
    [`vite.config.${extension}`]:`import { plugin } from './server/plugin.mjs';
      const root = new URL('.', import.meta.url);
      const entry = new URL('./tools/probe.html', import.meta.url);`,
    'tsconfig.json':'{"extends":"./config/ts-base.json"}',
    'tsconfig.extra.json':'{}', 'config/ts-base.json':'{}',
    'server/plugin.mjs':"import './shared.mjs'; export const plugin = {};",
    'server/shared.mjs':'export const value = 1;',
    'tools/probe.html':'<script type="module" src="/src/main.ts"></script>',
    'src/main.ts':"import data from '../data/product.json';",
    'data/product.json':'{"value":1}', 'public/asset.txt':'asset',
    'dist/main.js':'compiled', 'scripts/simulated-xr.mjs':'export const fixture = {};',
    'node_modules/playwright/package.json':'{"version":"fixture-only"}',
  };
  for (const [path,content] of Object.entries(files)) {
    const parts = path.split('/'); parts.pop();
    await mkdir(join(root,...parts),{recursive:true}); await writeFile(join(root,path),content);
  }
  return root;
}

test('configuration globs include transitive preview/build inputs and preserve input categories', async t => {
  for (const extension of ['mjs','ts']) {
    const root = await fixture(t,extension);
    const manifest = await inputManifest(root);
    for (const path of [`vite.config.${extension}`,'tsconfig.extra.json','config/ts-base.json',
      'server/plugin.mjs','server/shared.mjs','tools/probe.html','data/product.json']) {
      assert.ok(Object.hasOwn(manifest.closure,path), `Required local dependency ${path} is hashed`);
    }
    assert.deepEqual(manifest.inputGroups.compiledDistribution,['dist/main.js']);
    assert.deepEqual(manifest.inputGroups.eventFixture,['scripts/simulated-xr.mjs']);
    assert.ok(!manifest.inputGroups.productSource.includes('dist/main.js'));
    assert.ok(manifest.dependencyEdges.some(edge => edge.from === 'server/plugin.mjs' && edge.to === 'server/shared.mjs'));
  }
});

test('missing preview plugin, build HTML, transitive data or root config prevents preparation', async t => {
  for (const path of ['server/plugin.mjs','server/shared.mjs','tools/probe.html','data/product.json','vite.config.mjs','tsconfig.json']) {
    const root = await fixture(t);
    await rm(join(root,path));
    await assert.rejects(inputManifest(root), `Missing required input ${path} is not silently omitted`);
  }
});

test('dependency mutations change the closure while outputs and unrelated observers are excluded', async t => {
  const root = await fixture(t);
  const original = closureHash((await inputManifest(root)).closure);
  await mkdir(join(root,'artifacts/measurements'),{recursive:true});
  await writeFile(join(root,'artifacts/measurements/result.json'),'private output');
  await writeFile(join(root,'scripts/unrelated-observer.mjs'),'observation implementation');
  assert.equal(closureHash((await inputManifest(root)).closure),original);
  await writeFile(join(root,'server/shared.mjs'),'export const value = 2;');
  assert.notEqual(closureHash((await inputManifest(root)).closure),original);
});

test('Git-free snapshots retain declared origin/base and hashes without fabricating commit verification', async t => {
  const root = await fixture(t);
  const base = '1'.repeat(40);
  const prepared = await prepare({root,adapter:'baseline',caseIds:[],sourceOrigin:'fixed-snapshot',sourceBase:base,output:join(root,'artifacts/output')});
  assert.equal(prepared.sourceCommit,null);
  assert.equal(prepared.sourceOrigin,'fixed-snapshot');
  assert.equal(prepared.sourceBase,base);
  assert.equal(prepared.sourceBaseVerification,'declared-not-git-verified');
  assert.equal(prepared.inputHash,closureHash(prepared.inputClosure));
  assert.equal(prepared.inputGroups.output.includedInClosure,false);
  assert.ok(prepared.inputGroups.measurementFixture.some(path => path.endsWith('cases-baseline.json')));
  assert.ok(prepared.inputGroups.measurementSource.some(path => path.endsWith('observer.mjs')));
  await assert.rejects(readFile(join(root,'.git')));
});
