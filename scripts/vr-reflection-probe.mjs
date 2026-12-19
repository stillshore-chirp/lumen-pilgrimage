import { chromium } from './isolated-chromium.mjs';
import { preview } from 'vite';
import { mkdir, writeFile, readdir, readFile, copyFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { installSimulatedXR } from './simulated-xr.mjs';
import { requestXR } from './exploration-ui-helpers.mjs';

const output = fileURLToPath(new URL('../artifacts/xr-interaction/vr-quality/coast-prototype/', import.meta.url));
await mkdir(output, { recursive: true });
// Keep each completed diagnostic snapshot before the next limited comparison overwrites current outputs.
try {
  const prior=JSON.parse(await readFile(join(output,'result.json'),'utf8'));
  const archive=join(output,'history',(prior.timing?.started??prior.started).replaceAll(':','-'));
  await mkdir(archive,{recursive:true});
  for(const name of await readdir(output)) if(/\.(json|png)$/.test(name)) await copyFile(join(output,name),join(archive,name));
} catch(error) { if(error.code!=='ENOENT') throw error; }
function instrument() {
  const p = window.reflectionProbe = { records: [], phase: 'desktop', freezeTime: 42, serial: 0, ids: new WeakMap(),
    requestImage: false, targets: new WeakMap(), images: {}, errors: [], mainBefore: 0, mainAfter: 0, eyeDraws: [0, 0] };
  const id = object => { if (!p.ids.has(object)) p.ids.set(object, ++p.serial); return p.ids.get(object); };
  const half = value => { const sign = value & 0x8000 ? -1 : 1, exponent = value >> 10 & 31, fraction = value & 1023;
    return sign * (exponent ? exponent === 31 ? 0 : 2 ** (exponent - 15) * (1 + fraction / 1024) : 2 ** -14 * fraction / 1024); };
  window.reflectionProbeHook = (renderer, scene) => {
    if (p.ready) return;
    const ocean = scene.getObjectByName('Clear shoals and open sea');
    if (!ocean) return;
    p.ready = true; p.renderer = renderer; p.scene = scene; p.ocean = ocean; p.sources = []; p.passMs = []; p.stateQueryMs=[];p.nestedRenderMs=[];p.nestedCalls=[];p.callGroups={};p.worldMatrixMs=[];p.frameMs = []; p.queries = [];
    const gl = renderer.getContext(), debug = gl.getExtension('WEBGL_debug_renderer_info');
    p.softwareRenderer = debug ? /SwiftShader|llvmpipe|software/i.test(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)) : null;
    p.timerExtension = gl.getExtension('EXT_disjoint_timer_query_webgl2');
    renderer.domElement.setAttribute('data-xr-observe', '');
    renderer.domElement.addEventListener('lumen-xr-frame-observation', event => {
      if (event.detail.phase === 'before') p.mainBefore++; else { p.mainAfter++; if(p.timing) { const now=performance.now(); if(p.lastFrameAt!==undefined) p.frameMs.push(now-p.lastFrameAt); p.lastFrameAt=now; } }
    });
    const source = [];
    scene.traverse(object => { if (object.isMesh && object.geometry.type === 'BoxGeometry'
      && object.material?.color) source.push(object); });
    if (source.length) {
      const marker = source[0].clone(false); marker.geometry = source[0].geometry.clone(); marker.geometry.computeBoundingBox();
      const box = marker.geometry.boundingBox, center = box.getCenter(source[0].position.clone()), size = box.getSize(center.clone());
      marker.geometry.translate(-center.x, -center.y, -center.z); marker.scale.setScalar(1.5 / Math.max(size.x, size.y, size.z));
      if (marker.isInstancedMesh) { marker.count = 1; marker.instanceColor = null; marker.setMatrixAt(0, marker.matrix.clone().identity()); marker.instanceMatrix.needsUpdate = true; }
      marker.material = source[0].material.clone(); marker.material.map = null; marker.material.normalMap = null; marker.material.bumpMap = null; marker.material.vertexColors = false; marker.material.color.setRGB(1, 0, 0);
      marker.material.emissive?.setRGB(1, 0, 0); marker.name = 'quality-reflection-marker'; marker.castShadow = false;
      marker.visible = true; marker.receiveShadow = false; marker.position.set(-12, 2, 60); scene.add(marker); p.marker = marker;
    }
    const original = ocean.onBeforeRender;
    ocean.onBeforeRender = function (r, s, camera, ...rest) {
      if (p.timing) {
        const gl = r.getContext(), own = r.xr.enabled && r.getRenderTarget()?.isXRRenderTarget;
        const query = own && p.timerExtension ? gl.createQuery() : null;
        if(query) gl.beginQuery(p.timerExtension.TIME_ELAPSED_EXT, query);
        let stateQueryMs=0,nestedRenderMs=0,nestedCalls=0;
        const get=gl.getParameter,render=r.render,direct=r.renderBufferDirect,update=s.updateMatrixWorld;let worldMatrixMs=0;
        gl.getParameter=function(...args){const start=performance.now();try{return get.apply(this,args);}finally{stateQueryMs+=performance.now()-start;}};
        s.updateMatrixWorld=function(...args){const start=performance.now();try{return update.apply(this,args);}finally{worldMatrixMs+=performance.now()-start;}};
        r.renderBufferDirect=function(...args){let object=args[4];while(object?.parent&&object.parent!==s)object=object.parent;
          const key=object?.name||object?.type||'unclassified';p.callGroups[key]=(p.callGroups[key]??0)+1;return direct.apply(this,args);};
        r.render=function(...args){const start=performance.now();try{return render.apply(this,args);}finally{nestedRenderMs+=performance.now()-start;nestedCalls+=r.info.render.calls;}};
        const started = performance.now();
        try { return original.call(this, r, s, camera, ...rest); }
        finally { gl.getParameter=get;r.render=render;r.renderBufferDirect=direct;s.updateMatrixWorld=update;if(own){p.stateQueryMs.push(stateQueryMs);p.nestedRenderMs.push(nestedRenderMs);p.nestedCalls.push(nestedCalls);p.worldMatrixMs.push(worldMatrixMs);} if(own) p.passMs.push(performance.now()-started); if(query) { gl.endQuery(p.timerExtension.TIME_ELAPSED_EXT); p.queries.push(query); } }
      }
      const gl = r.getContext(), savedTarget = r.getRenderTarget(), beforeViewport = Array.from(gl.getParameter(gl.VIEWPORT));
      const beforeScissor = Array.from(gl.getParameter(gl.SCISSOR_BOX)), beforeTest = r.getScissorTest();
      const beforeCurrentViewport=r.getCurrentViewport(camera.viewport?.clone()??ocean.getRenderTarget().viewport.clone());
      const beforeActualTest=gl.getParameter(gl.SCISSOR_TEST),beforeDepth=gl.getParameter(gl.DEPTH_WRITEMASK);
      const targetSettings=savedTarget?JSON.stringify([savedTarget.viewport.toArray(),savedTarget.scissor.toArray(),savedTarget.scissorTest]):null;
      const beforeXr = r.xr.enabled, beforeShadow = r.shadowMap.autoUpdate;
      let capture;
      const set = r.setRenderTarget;
      r.setRenderTarget = function (target, ...args) { if (target && target !== savedTarget && !target.isXRRenderTarget && target.width === 840 && target.height === 512) { capture = target; p.targets.set(target.texture, target); }
        return set.call(this, target, ...args); };
      try { original.call(this, r, s, camera, ...rest); } finally { r.setRenderTarget = set; }
      if (!p.phase.startsWith('oracle') && (!r.xr.enabled || (savedTarget && !savedTarget.isXRRenderTarget))) return;
      const eye = r.xr.isPresenting ? r.xr.getCamera().cameras.indexOf(camera) : -1;
      const key = `${p.phase}:${eye}`;
      const safe = r.getRenderTarget() === savedTarget && r.xr.enabled === beforeXr && r.shadowMap.autoUpdate === beforeShadow
        && r.getScissorTest() === beforeTest && beforeCurrentViewport.equals(r.getCurrentViewport(beforeCurrentViewport.clone()))
        && gl.getParameter(gl.SCISSOR_TEST)===beforeActualTest && gl.getParameter(gl.DEPTH_WRITEMASK)===beforeDepth
        && (savedTarget?JSON.stringify([savedTarget.viewport.toArray(),savedTarget.scissor.toArray(),savedTarget.scissorTest]):null)===targetSettings
        && JSON.stringify(Array.from(gl.getParameter(gl.VIEWPORT))) === JSON.stringify(beforeViewport)
        && JSON.stringify(Array.from(gl.getParameter(gl.SCISSOR_BOX))) === JSON.stringify(beforeScissor);
      if (eye >= 0) { p.eyeDraws[eye]++; p.sources[eye] = camera; }
      const u = ocean.material.uniforms;
      const record = { phase: p.phase, eye, at: performance.now(), live: u.uLiveReflection.value,
        texture: id(u.tDiffuse.value), lookup: u.textureMatrix.value.toArray(), sourceWorld: camera.matrixWorld.toArray(),
        sourceProjection: camera.projectionMatrix.toArray(), markerWorld:p.marker?.matrixWorld.toArray(),sceneMatrixAutoUpdate:s.matrixWorldAutoUpdate, restored: safe, captured: Boolean(capture), viewport: beforeViewport };
      if (p.records.length < 250) p.records.push(record);
      const readTarget = capture ?? p.targets.get(u.tDiffuse.value);
      if (!p.requestImage || p.images[key] || !readTarget) return;
      const width = readTarget.width, height = readTarget.height;
      const isHalf = readTarget.texture.type === 1016, raw = isHalf ? new Uint16Array(width * height * 4) : new Uint8Array(width * height * 4);
      r.readRenderTargetPixels(readTarget, 0, 0, width, height, raw);
      const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
      const ctx = canvas.getContext('2d'), image = ctx.createImageData(width, height);
      let red = 0, sumX = 0, sumY = 0;
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const offset = (y * width + x) * 4, out = ((height - y - 1) * width + x) * 4;
        const rgb = [0, 1, 2].map(c => isHalf ? half(raw[offset + c]) : raw[offset + c] / 255);
        if (rgb[0] > .4 && rgb[0] > rgb[1] * 3 + .15 && rgb[0] > rgb[2] * 3 + .15) { red++; sumX += x; sumY += y; }
        for (let c = 0; c < 3; c++) image.data[out + c] = Math.round(255 * Math.max(0, Math.min(1, rgb[c])) ** (1 / 2.2));
        image.data[out + 3] = 255;
      }
      ctx.putImageData(image, 0, 0);
      p.images[key] = { record, width, height, red, redCenter: red ? [sumX / red, sumY / red] : null,
        png: canvas.toDataURL('image/png'), scope: 'Linear reflection target displayed with diagnostic gamma, not a final HMD image' };
    };
  };
}
let browser, server, page, stage = 'launch';
const errors = [];
try {
  server = await preview({ logLevel: 'error', preview: { host: '127.0.0.1', port: 0 } });
  const url = `http://127.0.0.1:${server.httpServer.address().port}/?vr=pc&world=coast&place=inlet&time=day`;
  browser = await chromium.launch({ headless: true, args: ['--enable-gpu', '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
    '--disable-blink-features=WebXRLayers,WebXRLayersCommon,WebXRGPUBinding'] });
  page = await browser.newPage({ viewport: { width: 960, height: 640 } });
  page.setDefaultTimeout(90_000);
  page.on('pageerror', error => errors.push(error.name));
  await page.addInitScript(installSimulatedXR, { layerType: 'base', eyeWidth: 480, eyeHeight: 480 });
  await page.addInitScript(instrument);
  await page.route('**/assets/CoastApp-*.js', async route => {
    const response = await route.fetch(), source = await response.text(), token = 'this.world.prepareRender?.(';
    if (source.split(token).length !== 2) throw new Error('Reflection probe render hook unavailable');
    await route.fulfill({ response, body: source.replace(token, 'window.reflectionProbeHook?.(this.renderer,this.world.scene),' + token)
      .replace('this.world.update(this.elapsed,', 'this.world.update((window.reflectionProbe?.freezeTime??this.elapsed),') });
  });
  stage = 'load-and-instrument';
  await page.goto(url, { waitUntil: 'commit' });
  await page.waitForFunction(() => window.reflectionProbe?.ready && window.reflectionProbe.records.length > 1);
  await page.evaluate(() => { window.reflectionProbe.requestImage = true; });
  stage = 'desktop-image';
  await page.waitForFunction(() => window.reflectionProbe.images['desktop:-1']);
  await page.screenshot({ path: join(output, 'desktop-main.png') });
  stage = 'session-entry';
  await requestXR(page);
  await page.waitForFunction(() => window.xrFixture.frames > 3 && window.reflectionProbe.eyeDraws.every(n => n > 0));
  await page.evaluate(async () => { const p = window.reflectionProbe; p.phase = 'stereo'; p.requestImage = true;
    await window.xrFixture.mutate({ head: { x: .02, pitch: -.25 }, frames: 1 }); });
  stage = 'stereo-images';
  await page.waitForFunction(() => window.reflectionProbe.images['stereo:0'] && window.reflectionProbe.images['stereo:1']);
  await page.screenshot({ path: join(output, 'stereo-main.png') });
  stage = 'same-eye-normal-oracles';
  await page.evaluate(() => {
    const p=window.reflectionProbe,r=p.renderer,gl=r.getContext(),saved=r.getRenderTarget(),cube=r.getActiveCubeFace(),mip=r.getActiveMipmapLevel();
    // Use real Vector4 instances from existing geometry viewport state.
    const publicViewport=r.getViewport(p.sources[0].viewport.clone()),publicScissor=r.getScissor(p.sources[0].viewport.clone());
    const actualViewport=Array.from(gl.getParameter(gl.VIEWPORT)),actualScissor=Array.from(gl.getParameter(gl.SCISSOR_BOX));
    const test=r.getScissorTest(), enabled=r.xr.enabled,presenting=r.xr.isPresenting,night=p.ocean.material.uniforms.uCoastNight.value;
    const target=p.ocean.getRenderTarget().clone();
    try {
      r.xr.enabled=false;r.xr.isPresenting=false;r.setRenderTarget(target);r.setViewport(0,0,840,512);r.setScissorTest(false);
      for(let index=0;index<2;index++){
        const camera=p.sources[index].clone(); camera.matrix.copy(p.sources[index].matrixWorld);camera.matrix.decompose(camera.position,camera.quaternion,camera.scale);camera.updateMatrixWorld(true);
        p.phase=`oracle-${index}`;
        // Invalidate only the desktop capture cache. These positive subnormal doubles upload as exactly float32 zero;
        // all GPU scene inputs, including shared animation time, remain identical to the stereo image.
        if(night!==0)throw new Error('Normal oracle expects the day fixture');
        p.ocean.material.uniforms.uCoastNight.value=Number.MIN_VALUE*(index+1);
        r.render(p.scene,camera);
      }
    } finally {
      p.ocean.material.uniforms.uCoastNight.value=night;r.xr.enabled=enabled;r.xr.isPresenting=presenting;
      r.setRenderTarget(saved,cube,mip);r.setViewport(publicViewport);r.setScissor(publicScissor);r.setScissorTest(test);
      r.state.viewport(publicViewport.clone().fromArray(actualViewport));r.state.scissor(publicScissor.clone().fromArray(actualScissor));target.dispose();
    }
  });
  await page.evaluate(async () => { const p = window.reflectionProbe; p.phase = 'moved';
    await window.xrFixture.mutate({ head: { x: .22, pitch: -.25 }, frames: 1 }); });
  stage = 'moved-images';
  await page.waitForFunction(() => window.reflectionProbe.images['moved:0'] && window.reflectionProbe.images['moved:1']);

  stage='dynamic-object-images';
  await page.evaluate(async()=>{const p=window.reflectionProbe;p.phase='object-moved';p.freezeTime+=.001;
    p.marker.position.x+=1;await window.xrFixture.mutate({frames:1});});
  await page.waitForFunction(()=>window.reflectionProbe.images['object-moved:0']&&window.reflectionProbe.images['object-moved:1']);

  stage='timing';
  await page.evaluate(async()=>{const p=window.reflectionProbe; p.requestImage=false;p.freezeTime=undefined;
    await window.xrFixture.mutate({frames:6});p.timingStarted=new Date().toISOString();p.timing=true;p.lastFrameAt=undefined;
    await window.xrFixture.mutate({frames:40});p.timing=false;p.timingEnded=new Date().toISOString();await window.xrFixture.mutate({frames:10});
    const gl=p.renderer.getContext();p.gpuMs=p.queries.filter(q=>gl.getQueryParameter(q,gl.QUERY_RESULT_AVAILABLE)).map(q=>gl.getQueryParameter(q,gl.QUERY_RESULT)/1e6);
    p.disjoint=p.timerExtension?gl.getParameter(p.timerExtension.GPU_DISJOINT_EXT):null;for(const q of p.queries)gl.deleteQuery(q);
  });
  const result = await page.evaluate(() => {
    const p = window.reflectionProbe;
    return { records: p.records, images: p.images, mainBefore: p.mainBefore, mainAfter: p.mainAfter,
      eyeDraws: p.eyeDraws, viewport:{desktop:[960,640],eye:[480,480],reflection:[840,512]},timing:{started:p.timingStarted,ended:p.timingEnded,passMs:p.passMs,stateQueryMs:p.stateQueryMs,nestedRenderMs:p.nestedRenderMs,nestedCalls:p.nestedCalls,worldMatrixMs:p.worldMatrixMs,frameMs:p.frameMs,gpuMs:p.gpuMs,disjoint:p.disjoint,softwareRenderer:p.softwareRenderer}, callGroups:p.callGroups,fixtureFrames: window.xrFixture.frames, marker: Boolean(p.marker), started: new Date().toISOString() };
  });
  for (const [key, image] of Object.entries(result.images)) { await writeFile(join(output, `${key.replace(':', '-')}.png`), Buffer.from(image.png.split(',')[1], 'base64')); delete image.png; }
  result.errors = errors;
  result.oracle = [0,1].map(eye=>{const a=result.images[`stereo:${eye}`],b=result.images[`oracle-${eye}:-1`];
    const delta=field=>Math.max(...a.record[field].map((v,i)=>Math.abs(v-b.record[field][i])));
    return {eye,markerPixelsEqual:a.red===b.red,markerCenterError:Math.hypot(...a.redCenter.map((v,i)=>v-b.redCenter[i])),worldMaxError:delta('sourceWorld'),projectionMaxError:delta('sourceProjection'),textureMatrixMaxError:delta('lookup')};});
  result.dynamic = [0,1].map(eye=>{const a=result.images[`moved:${eye}`],b=result.images[`object-moved:${eye}`];return{
    eye,markerCenterDistance:Math.hypot(...a.redCenter.map((v,i)=>v-b.redCenter[i])),markerWorldDelta:b.record.markerWorld[12]-a.record.markerWorld[12],
    eyeWorldEqual:a.record.sourceWorld.every((v,i)=>v===b.record.sourceWorld[i]),sceneAutoUpdateRestored:b.record.sceneMatrixAutoUpdate};});
  result.pass = result.dynamic.every(v=>v.markerCenterDistance>1&&Math.abs(v.markerWorldDelta-1)<1e-9&&v.eyeWorldEqual&&v.sceneAutoUpdateRestored) && errors.length === 0 && result.oracle.every(v=>v.markerPixelsEqual&&v.markerCenterError<.01&&v.projectionMaxError===0&&v.worldMaxError<1e-9&&v.textureMatrixMaxError<1e-8) && result.marker && result.records.every(r => r.restored)
    && result.images['stereo:0'].record.texture !== result.images['stereo:1'].record.texture
    && ['desktop:-1', 'stereo:0', 'stereo:1', 'moved:0', 'moved:1','oracle-0:-1','oracle-1:-1','object-moved:0','object-moved:1'].every(k => result.images[k].record.live === 1 && result.images[k].red > 20);
  await writeFile(join(output, 'result.json'), JSON.stringify(result, null, 2));
  if (!result.pass) process.exitCode = 1;
  console.log(JSON.stringify({ pass: result.pass, errors, marker: result.marker, oracle:result.oracle,dynamic:result.dynamic,callGroups:result.callGroups, images: Object.fromEntries(Object.entries(result.images).map(([k,v])=>[k,{red:v.red,redCenter:v.redCenter,texture:v.record.texture}])),
    timing: Object.fromEntries(Object.entries(result.timing).map(([k,v])=>[k,Array.isArray(v)?{n:v.length,median:v.slice().sort((a,b)=>a-b)[Math.floor(v.length*.5)]??null,p95:v.slice().sort((a,b)=>a-b)[Math.floor(v.length*.95)]??null}:v])),restored: result.records.every(r=>r.restored), mainBefore:result.mainBefore, mainAfter:result.mainAfter, eyeDraws:result.eyeDraws,output }));
} catch (error) {
  const state = await page?.evaluate(() => ({ready: Boolean(window.reflectionProbe?.ready), records:window.reflectionProbe?.records.length, images: Object.keys(window.reflectionProbe?.images??{}), requests:window.xrFixture?.requests, frames:window.xrFixture?.frames})).catch(() => null);
  await writeFile(join(output, 'failure.json'), JSON.stringify({ name: error.name, stage, reason: error.message, state, errors }, null, 2));
  console.log('REFLECTION_PROBE_FAILED: diagnostic retained in artifact'); process.exitCode = 1;
} finally { await browser?.close(); await server?.close(); }
