import { spawn, execFile } from 'node:child_process';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { createHash } from 'node:crypto';
import { mkdir, open, readFile, readdir, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const script = fileURLToPath(import.meta.url);
const repository = resolve(dirname(script), '..');
const fixtures = join(dirname(script), 'exploration-ui-measurement');
const hash = value => createHash('sha256').update(value).digest('hex');
const sleep = ms => new Promise(done => setTimeout(done, ms));
const json = (path, value) => writeFile(path, JSON.stringify(value, null, 2) + '\n');

function argumentsFor(argv) {
  const options = { adapter: 'current', root: repository, deadline: 2700, caseIds: [] };
  for (let index = 0; index < argv.length; ++index) {
    const name = argv[index];
    if (name === '--run' || name === '--prepare' || name === '--help') options[name.slice(2)] = true;
    else if (['--root','--output','--adapter','--expect-commit','--expect-input-hash','--source-origin','--source-base','--deadline','--case-id'].includes(name)) {
      const value = argv[++index];
      if (!value || value.startsWith('--')) throw new Error('Missing option value.');
      if (name === '--case-id') options.caseIds.push(value);
      else options[name.slice(2).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = value;
    } else throw new Error('Unknown option.');
  }
  if (!['baseline','current'].includes(options.adapter)) throw new Error('Unsupported UI adapter.');
  options.deadline = Number(options.deadline);
  if (!Number.isInteger(options.deadline) || options.deadline < 30 || options.deadline > 2700) throw new Error('Invalid deadline.');
  if (options.run && options.prepare) throw new Error('Choose preparation or execution.');
  if (options.sourceBase && !/^[a-f\d]{40}$/i.test(options.sourceBase)) throw new Error('Use an exact declared source base.');
  if (options.sourceOrigin && !/^[a-z][a-z\d._-]{0,63}$/i.test(options.sourceOrigin)) throw new Error('Use a short source origin tag.');
  options.root = resolve(options.root);
  options.output = resolve(options.output ?? join(repository, 'artifacts/exploration-ui-measurements', new Date().toISOString().replaceAll(':','-')));
  return options;
}

async function filesUnder(path) {
  const result = [];
  for (const entry of await readdir(path, { withFileTypes: true }).catch(() => [])) {
    const full = join(path, entry.name);
    if (entry.isDirectory()) result.push(...await filesUnder(full));
    else if (entry.isFile()) result.push(full);
  }
  return result;
}

async function inputManifest(root) {
  const files = new Set((await Promise.all(['src','public','dist'].map(name => filesUnder(join(root,name))))).flat());
  const rootNames = (await readdir(root,{withFileTypes:true})).filter(entry => entry.isFile()).map(entry => entry.name);
  const configs = rootNames.filter(name => /^vite\.config\.(?:[cm]?[jt]s)$/.test(name) || /^tsconfig.*\.json$/.test(name));
  if (!configs.some(name => name.startsWith('vite.config.')) || !configs.some(name => name.startsWith('tsconfig'))) {
    throw new Error('Required project configuration is missing.');
  }
  const edges = [];
  const inspected = new Set();
  const normalized = path => relative(root,path).replaceAll('\\','/');
  const inside = path => { const location = relative(root,path); return location !== '..' && !location.startsWith('../') && !location.startsWith('..\\'); };
  async function resolveLocal(from, reference) {
    if (!reference.startsWith('.') && !reference.startsWith('/')) return null;
    const local = reference.split(/[?#]/)[0];
    if (!local) return null;
    const requested = local.startsWith('/') ? resolve(root,`.${local}`) : resolve(dirname(from),local);
    if (!inside(requested)) throw new Error('A configuration dependency is outside the source snapshot.');
    const candidates = extname(requested) ? [requested] : [requested,
      ...['.mjs','.js','.cjs','.ts','.mts','.cts','.tsx','.jsx','.json'].map(extension => requested+extension),join(requested,'index.mjs'),join(requested,'index.ts')];
    if (local.startsWith('/')) candidates.push(join(root,'public',local.slice(1)));
    for (const path of candidates) {
      try { await readFile(path); return path; } catch {}
    }
    throw new Error('A required configuration dependency is missing.');
  }
  async function inspect(path) {
    if (inspected.has(path)) return;
    inspected.add(path);
    const content = await readFile(path,'utf8'); files.add(path);
    const references = [];
    if (/\.[cm]?[jt]sx?$/.test(path)) {
      for (const match of content.matchAll(/(?:\bfrom\s*|\bimport\s*(?:\(\s*)?)["']([^"']+)["']/g)) references.push(match[1]);
      for (const match of content.matchAll(/new\s+URL\(\s*["']([^"']+)["']\s*,\s*import\.meta\.url\s*\)/g)) {
        if (!['.','..'].includes(match[1]) && !match[1].endsWith('/')) references.push(match[1]);
      }
    } else if (path.endsWith('.html')) {
      for (const match of content.matchAll(/(?:src|href)\s*=\s*["']([^"']+)["']/g)) references.push(match[1]);
    } else if (basename(path).startsWith('tsconfig')) {
      for (const match of content.matchAll(/["'](?:extends|path)["']\s*:\s*["']([^"']+)["']/g)) references.push(match[1]);
    }
    for (const reference of references) {
      const dependency = await resolveLocal(path,reference);
      if (!dependency) continue;
      edges.push({from:normalized(path),to:normalized(dependency)});
      await inspect(dependency);
    }
  }
  for (const name of ['package.json','package-lock.json','index.html','tsconfig.json']) {
    await readFile(join(root,name)); files.add(join(root,name));
  }
  for (const name of configs) await inspect(join(root,name));
  const eventFixture = join(root,'scripts/simulated-xr.mjs');
  try { await readFile(eventFixture); files.add(eventFixture); } catch {}
  const entries = [];
  for (const path of [...files].sort()) entries.push([normalized(path), hash(await readFile(path))]);
  const closure = Object.fromEntries(entries);
  return { closure, configurations:configs.sort(), dependencyEdges:edges,
    inputGroups:{ productSource:Object.keys(closure).filter(path => !path.startsWith('dist/') && path !== 'scripts/simulated-xr.mjs'),
      compiledDistribution:Object.keys(closure).filter(path => path.startsWith('dist/')),
      eventFixture:Object.hasOwn(closure,'scripts/simulated-xr.mjs') ? ['scripts/simulated-xr.mjs'] : [] } };
}

async function inputClosure(root) { return (await inputManifest(root)).closure; }

function closureHash(closure) {
  // Preserve the existing sorted filename->hash JSON protocol and its separators.
  const ascii = value => JSON.stringify(value).replace(/[\u0080-\uffff]/g, character => `\\u${character.charCodeAt(0).toString(16).padStart(4,'0')}`);
  return hash(`{${Object.keys(closure).sort().map(path => `${ascii(path)}: ${ascii(closure[path])}`).join(', ')}}`);
}

async function prepare(options) {
  const manifest = await inputManifest(options.root);
  const closure = manifest.closure;
  let commit = null;
  if (options.expectCommit) {
    if (!/^[a-f\d]{40}$/i.test(options.expectCommit)) throw new Error('Use an exact commit.');
    const observed = await execute('git',['-C',options.root,'rev-parse','HEAD'],{ timeout: 5000 });
    commit = observed.stdout.trim();
    if (commit !== options.expectCommit) throw new Error('The source commit does not match.');
    await execute('git',['-C',options.root,'diff','--quiet','HEAD','--',...manifest.inputGroups.productSource],{ timeout: 5000 });
  }
  const casePath = join(fixtures,'cases-baseline.json');
  const allCases = JSON.parse(await readFile(casePath,'utf8'));
  const cases = allCases.filter(workload => !options.caseIds.length || options.caseIds.includes(workload.id));
  if (!cases.length || options.caseIds.some(id => !allCases.some(workload => workload.id === id))) throw new Error('Unknown workload selection.');
  const tools = [script, ...['worker.mjs','observer.mjs','current-adapter.mjs','cases-baseline.json']
    .map(name => join(fixtures,name)), join(dirname(script),'exploration-ui-helpers.mjs')];
  const toolHashes = Object.fromEntries(await Promise.all(tools.sort().map(async path => [relative(repository,path).replaceAll('\\','/'),hash(await readFile(path))])));
  const packageInfo = JSON.parse(await readFile(join(options.root,'node_modules/playwright/package.json'),'utf8'));
  const inputHash = closureHash(closure);
  if (options.expectInputHash && inputHash !== options.expectInputHash) throw new Error('The input closure does not match.');
  const distFiles = Object.keys(closure).filter(path => path.startsWith('dist/'));
  return { root: options.root, uiAdapter: options.adapter, sourceCommit: commit,
    sourceOrigin:options.sourceOrigin ?? (commit ? 'git-verified' : 'filesystem-snapshot'), sourceBase:options.sourceBase ?? commit,
    sourceBaseVerification:commit && (!options.sourceBase || options.sourceBase === commit) ? 'verified-head' : 'declared-not-git-verified',
    inputSchema:'exploration-ui-config-closure-v2', inputHash, inputClosure: closure,
    configurations:manifest.configurations, dependencyEdges:manifest.dependencyEdges,
    inputGroups:{...manifest.inputGroups, measurementSource:Object.keys(toolHashes).filter(path => path.endsWith('.mjs')),
      measurementFixture:[relative(repository,casePath).replaceAll('\\','/')], output:{directory:options.output,includedInClosure:false}},
    toolHashes, workloadHash: hash(await readFile(casePath)), cases, samples: 20, phase: options.adapter === 'baseline' ? 'baseline' : 'candidate',
    browserProfile: { channel: 'chromium', playwright: packageInfo.version,
      arguments: ['--enable-unsafe-swiftshader','--disable-background-timer-throttling','--disable-renderer-backgrounding'] },
    distFiles: distFiles.length, preparedAt: new Date().toISOString(),
    scope: { statistic: 'per-operation laboratory p95; not field INP', firstInvocationSeparate: true,
      nativeMissingIsNull: true, durationQuantizationMs: 8, physicalPhotonAndGPUTime: 'not-measured',
      zoomEquivalent: '720x450/DPR2 reflow equivalent, not actual browser zoom',
      currentNavigation: 'retain all native interactions needed to reach the same semantic task; setup excluded' },
  };
}

async function snapshot() {
  if (!['darwin','linux'].includes(process.platform)) throw new Error('Verified process identity is unavailable on this platform.');
  const { stdout } = await execute('/bin/ps',['-axo','pid=,ppid=,pgid=,lstart=,comm='],
    { timeout: 5000, maxBuffer: 8*1024*1024, env: { ...process.env, LC_ALL: 'C' } });
  const rows = new Map();
  for (const line of stdout.split('\n')) {
    const match = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(\w{3}\s+\w{3}\s+\d{1,2}\s+[\d:]+\s+\d{4})\s+(.+)$/);
    if (!match) continue;
    const [,pid,ppid,pgid,birth,executable] = match;
    rows.set(Number(pid), { pid:Number(pid),ppid:Number(ppid),pgid:Number(pgid),birth,executable:basename(executable) });
  }
  if (!rows.has(process.pid)) throw new Error('Process metadata could not be validated.');
  return rows;
}

const same = (now, previous) => Boolean(now && previous && now.birth === previous.birth);

function collectOwned(rows, known) {
  let changed = true;
  while (changed) {
    changed = false;
    const alive = new Set([...known].filter(([pid,old]) => same(rows.get(pid),old)).map(([pid]) => pid));
    const groups = new Set([...alive].map(pid => rows.get(pid).pgid));
    for (const [pid,row] of rows) if (!known.has(pid) && (alive.has(row.ppid) || groups.has(row.pgid))) {
      known.set(pid,row); changed = true;
    }
  }
}

async function cleanup(known) {
  let rows = await snapshot(); collectOwned(rows,known);
  const signals = [];
  for (const [signal,grace] of [['SIGTERM',5000],['SIGKILL',3000]]) {
    let live = [...known].filter(([pid,old]) => same(rows.get(pid),old));
    if (!live.length) break;
    for (const [pid,identity] of live.reverse()) {
      if (!same((await snapshot()).get(pid),identity)) continue;
      try { process.kill(pid,signal); signals.push({pid,signal}); } catch (error) { if (error.code !== 'ESRCH') throw new Error('Owned process cleanup failed.'); }
    }
    const end = Date.now()+grace;
    do {
      rows = await snapshot();
      live = [...known].filter(([pid,old]) => same(rows.get(pid),old));
      if (!live.length || Date.now() >= end) break;
      await sleep(200);
    } while (true);
  }
  return { status:'complete', recordedProcessCount:known.size, remainingOwned:[...known].filter(([pid,old]) => same(rows.get(pid),old)).map(([,row]) => row), signals };
}

async function run(options, prepared) {
  if (!prepared.distFiles) throw new Error('Build the target before measurement.');
  await snapshot();
  const request = { ...prepared, output:options.output, runAuthorized:true };
  await json(join(options.output,'request.json'),request);
  const log = await open(join(options.output,'raw-private.log'),'wx');
  const known = new Map(), registrations = new Set();
  let child, timer, interrupted = false, result;
  let interrupt;
  const interruption = new Promise(resolveInterrupt => { interrupt = () => { interrupted = true; resolveInterrupt('signal'); }; });
  process.once('SIGINT',interrupt); process.once('SIGTERM',interrupt);
  const started = performance.now();
  try {
    child = spawn(process.execPath,[script,'--worker',join(options.output,'request.json')],
      { cwd:options.root, detached:true, stdio:['ignore',log.fd,log.fd,'ipc'] });
    child.on('message', message => {
      if (message?.kind !== 'owned-spawn' || !Number.isInteger(message.pid) || message.ppid !== child.pid) return;
      const pending = snapshot().then(rows => {
        const row = rows.get(message.pid);
        if (row?.ppid === child.pid) known.set(row.pid,row);
        collectOwned(rows,known);
      });
      registrations.add(pending); void pending.finally(() => registrations.delete(pending)).catch(() => {});
    });
    const initial = (await snapshot()).get(child.pid);
    if (!initial || initial.ppid !== process.pid || initial.pgid !== child.pid) throw new Error('The measurement worker identity was not verified.');
    known.set(child.pid,initial);
    const closed = new Promise(done => { child.once('error',() => done('spawn-failed')); child.once('close',code => done(code)); });
    const timeout = new Promise(done => { timer = setTimeout(() => done('timeout'),options.deadline*1000); });
    result = await Promise.race([closed,timeout,interruption]);
  } finally {
    clearTimeout(timer); process.removeListener('SIGINT',interrupt); process.removeListener('SIGTERM',interrupt);
    await Promise.allSettled([...registrations]);
    let cleanupResult;
    try { cleanupResult = await cleanup(known); }
    catch { cleanupResult = {status:'unverified',remainingOwned:null,unverifiedIdentities:[...known.values()]}; }
    finally { await log.close(); }
    const unchanged = closureHash(await inputClosure(options.root)) === prepared.inputHash;
    const toolsUnchanged = (await Promise.all(Object.entries(prepared.toolHashes)
      .map(async ([path,expected]) => hash(await readFile(join(repository,path))) === expected))).every(Boolean);
    const final = { workerResult:result, interrupted, elapsedSeconds:(performance.now()-started)/1000,
      inputUnchanged:unchanged, toolsUnchanged, cleanup:cleanupResult, summary:'summary.json' };
    await json(join(options.output,'supervisor.json'),final);
    if (result !== 0 || interrupted || !unchanged || !toolsUnchanged || cleanupResult.status !== 'complete'
      || cleanupResult.remainingOwned.length) throw new Error('Measurement infrastructure did not finish cleanly.');
  }
  const summary = JSON.parse(await readFile(join(options.output,'summary.json'),'utf8'));
  const operations = summary.cases.flatMap(workload => workload.operations);
  const first = operations.flatMap(operation => operation.firstUse);
  const firstDurations = first.filter(row => row.interactions.length && !row.nativeInputCoverage?.possibleUnreportedInputs)
    .map(row => Math.max(...row.interactions.map(entry => entry.duration)));
  return { workloads:summary.cases.length, operations:operations.length,
    warmPassed:operations.filter(operation => operation.acceptance === 'pass').length,
    firstAbove200:firstDurations.filter(duration => duration-4>200).length,
    firstQuantizationBorderline:firstDurations.filter(duration => duration-4<=200 && duration+4>200).length,
    firstUnmeasured:first.length-firstDurations.length,
    firstInvalid:first.filter(row => row.invalidReason || !row.semanticReached).length,
    nativeMissing:operations.reduce((sum,operation) => sum+operation.nativeMissing,0),
    errors:summary.errors.length+summary.cases.reduce((sum,workload) => sum+workload.errors.length,0), artifact:options.output };
}

export { inputManifest, inputClosure, closureHash, prepare };

if (process.argv[1] && resolve(process.argv[1]) === script) {
  if (process.argv[2] === '--worker') {
    try {
      if (!process.send) throw new Error('A supervised worker is required.');
      const original = childProcess.spawn;
      childProcess.spawn = function (command,...args) {
        const child = Reflect.apply(original,this,[command,...args]);
        if (child.pid) process.send?.({kind:'owned-spawn',pid:child.pid,ppid:process.pid});
        return child;
      };
      syncBuiltinESMExports();
      const { runMeasurement } = await import('./exploration-ui-measurement/worker.mjs');
      await runMeasurement(JSON.parse(await readFile(process.argv[3],'utf8')));
    } catch { process.stderr.write('The supervised measurement worker failed.\n'); process.exitCode = 1; }
    finally { process.disconnect?.(); }
  } else {
    let output;
    try {
      const options = argumentsFor(process.argv.slice(2)); output = options.output;
      if (options.help) process.stdout.write('Optional UI laboratory measurement (not a CI gate).\n--prepare (default) | --run\n--root PATH --adapter baseline|current --output PATH\n--expect-commit FULL_SHA --expect-input-hash SHA256 --case-id ID --deadline SECONDS\n--source-origin TAG --source-base DECLARED_SHA (Git verification remains optional)\nNative execution requires POSIX PID/birth metadata. Build first; one owned port0 preview and bundled Chromium are used.\n');
      else {
        await mkdir(dirname(output),{recursive:true});
        await mkdir(output,{recursive:false});
        const prepared = await prepare(options);
        await json(join(output,'prepared.json'),prepared);
        if (!options.run) process.stdout.write(JSON.stringify({prepared:true,inputHash:prepared.inputHash,workloads:prepared.cases.length,operations:prepared.cases.reduce((sum,c) => sum+c.operations.length,0),browserLaunched:false,artifact:output})+'\n');
        else {
          const result = await run(options,prepared); process.stdout.write(JSON.stringify(result)+'\n');
          if (result.errors || result.nativeMissing || result.warmPassed !== result.operations || result.firstAbove200
            || result.firstQuantizationBorderline || result.firstUnmeasured || result.firstInvalid) process.exitCode = 1;
        }
      }
    } catch {
      process.stderr.write('UI measurement preparation or execution failed; inspect the selected private artifact directory.\n');
      process.exitCode = 1;
    }
  }
}
