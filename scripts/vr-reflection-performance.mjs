import { chromium } from './isolated-chromium.mjs';
import { preview } from 'vite';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { installSimulatedXR } from './simulated-xr.mjs';
import { openView, uiControl } from './exploration-ui-helpers.mjs';
const output=fileURLToPath(new URL(`../artifacts/xr-interaction/vr-quality/performance-${new Date().toISOString().replaceAll(':','-')}/`,import.meta.url));
await mkdir(output,{recursive:true});
function instrument(){
 const p=window.vrWorldPerf={mode:'baseline',freezeTime:42,rows:[],targets:new Set(),featureTargets:new WeakSet(),usedTargets:new Set(),eyeViewports:[],queries:[],errors:[],measuring:false};
 window.vrWorldPerfHook=(r,world)=>{
  if(p.ready)return;p.ready=true;p.renderer=r;p.world=world;p.scene=world.scene;
  const gl=r.getContext(),debug=gl.getExtension('WEBGL_debug_renderer_info');
  p.software=debug?/SwiftShader|llvmpipe|software/i.test(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)):null;
  p.timer=gl.getExtension('EXT_disjoint_timer_query_webgl2');
  const set=r.setRenderTarget;r.setRenderTarget=function(target,...args){if(target&&!p.targets.has(target)){
    p.targets.add(target);if(p.mode==='new'&&this.xr.isPresenting&&!this.xr.enabled&&!target.isXRRenderTarget)p.featureTargets.add(target);
    target.addEventListener('dispose',()=>p.targets.delete(target));}if(p.measuring&&target&&!target.isXRRenderTarget)p.usedTargets.add(target);return set.call(this,target,...args);};
  const update=world.scene.updateMatrixWorld;world.scene.updateMatrixWorld=function(...args){const start=performance.now();try{return update.apply(this,args);}finally{if(p.current)p.current.matrixMs+=performance.now()-start;}};
  for(const name of['drawElements','drawArrays','drawElementsInstanced','drawArraysInstanced'])if(typeof gl[name]==='function'){
   const draw=gl[name];gl[name]=function(...args){if(p.current)p.current.draws++;return draw.apply(this,args);};
  }
  world.scene.traverse(o=>{if(!o.isMesh)return;const original=o.onBeforeRender;
   o.onBeforeRender=function(renderer,scene,camera,...rest){
    if(p.measuring&&renderer.xr.enabled&&renderer.xr.isPresenting&&renderer.getRenderTarget()?.isXRRenderTarget){
      const eye=renderer.xr.getCamera().cameras.indexOf(camera);
      if(eye>=0&&!p.eyeViewports[eye])p.eyeViewports[eye]={viewport:Array.from(gl.getParameter(gl.VIEWPORT)),scissor:Array.from(gl.getParameter(gl.SCISSOR_BOX)),scissorTest:gl.getParameter(gl.SCISSOR_TEST)};
    }
    if(p.mode==='baseline'&&renderer.xr.enabled&&renderer.xr.isPresenting){
     const material=rest[1];if(material?.isShaderMaterial&&material.uniforms.uLiveReflection){material.uniforms.uLiveReflection.value=0;return;}
     // The old XR policy left planar images and near AO disabled in prepareRender. Preserve the same high
     // materials/lights/shadows while skipping only the newly added per-eye callback work.
     const presenting=renderer.xr.isPresenting;renderer.xr.isPresenting=false;
     try{return original.call(this,renderer,scene,camera,...rest);}finally{renderer.xr.isPresenting=presenting;}
    }
    return original.call(this,renderer,scene,camera,...rest);
   };
  });
  const render=r.render;r.render=function(scene,camera){const target=this.getRenderTarget();
   const main=p.measuring&&this.xr.enabled&&this.xr.isPresenting&&scene===p.scene&&target?.isXRRenderTarget;
   if(main){const now=performance.now(),row={cpuMs:0,matrixMs:0,nestedMs:0,nestedPasses:0,worldCaptures:0,draws:0,intervalMs:p.lastMain===undefined?null:now-p.lastMain};
    p.lastMain=now;p.current=row;p.mainTarget=[target.width,target.height,target.samples];
    const q=p.timer?gl.createQuery():null;if(q)gl.beginQuery(p.timer.TIME_ELAPSED_EXT,q);const start=performance.now();
    try{return render.call(this,scene,camera);}finally{row.cpuMs=performance.now()-start;if(q){gl.endQuery(p.timer.TIME_ELAPSED_EXT);p.queries.push(q);}p.rows.push(row);p.current=undefined;}
   }
   const nested=Boolean(p.current&&this.xr.isPresenting&&!this.xr.enabled),start=performance.now();
   if(nested){p.current.nestedPasses++;if(scene===p.scene)p.current.worldCaptures++;}
   try{return render.call(this,scene,camera);}finally{if(nested)p.current.nestedMs+=performance.now()-start;}
  };
 };
}
async function requestObservedXR(page) {
  const before=await page.evaluate(()=>window.xrFixture.requests);
  const shell=await openView(page,'preferences.xr'),button=uiControl(shell,'xr.session.entry');
  await page.waitForFunction(()=>{const b=document.querySelector('[data-ui-control="xr.session.entry"]');return b&&!b.disabled;});
  const label=await button.textContent();await button.click();
  if(await page.evaluate(()=>window.xrFixture.requests)<=before&&label.includes('描画準備をやり直す')){
    await page.evaluate(()=>{(window.vrWorldPerf.preparationRetries??=[]).push({intent:'product-shader-preparation-retry'});});
    await page.waitForFunction(()=>{const b=document.querySelector('[data-ui-control="xr.session.entry"]');return b&&!b.disabled;});
    if((await button.textContent()).includes('描画準備をやり直す'))throw Error('Preparation failed after one product recovery attempt');
    await button.click();
  }
  if(await page.evaluate(()=>window.xrFixture.requests)<=before)throw Error('Entry did not synchronously issue an XR request');
}
async function pose(page,target,phase='high'){await page.evaluate(async ({target,phase})=>{const f=window.xrFixture,p=window.vrWorldPerf,eyes=Object.values(f.eyePoses),head=f.head;
  const center=['x','y','z'].map(axis=>eyes.reduce((s,e)=>s+e[axis],0)/eyes.length),yaw=eyes[0].yaw-head.yaw,c=Math.cos(yaw),s=Math.sin(yaw);
  const origin=[center[0]-(c*head.x+s*head.z),center[1]-head.y,center[2]-(-s*head.x+c*head.z)];
  const d=[target.x-origin[0],target.y-origin[1],target.z-origin[2]];
  p.phase=phase;await f.mutate({head:{x:c*d[0]-s*d[2],y:d[1],z:s*d[0]+c*d[2],yaw:target.yaw-yaw,pitch:target.pitch??-.15},frames:2});},{target,phase});}
const scenarios=[{id:'coast',world:'coast',place:'inlet'},
 {id:'residence',world:'residence',place:'living-window',pose:{x:19.5,y:1.65,z:-4.8,yaw:Math.PI,pitch:-.4}}];
const summarize=values=>{const a=values.filter(v=>v!==null).sort((a,b)=>a-b);return{n:a.length,median:a[Math.floor(a.length*.5)]??null,p95:a[Math.floor(a.length*.95)]??null};};
let server,browser;const results=[];
try{
 server=await preview({logLevel:'error',preview:{host:'127.0.0.1',port:0}});
 browser=await chromium.launch({headless:true,args:['--enable-gpu','--disable-background-timer-throttling','--disable-renderer-backgrounding','--disable-blink-features=WebXRLayers,WebXRLayersCommon,WebXRGPUBinding']});
 for(const scenario of scenarios)for(const[eyeWidth,eyeHeight]of[[480,480],[1600,1800]]){
  const page=await browser.newPage({viewport:{width:960,height:640}}),errors=[];page.setDefaultTimeout(90000);page.on('pageerror',e=>errors.push(e.name));
  try{
   await page.addInitScript(installSimulatedXR,{layerType:'base',eyeWidth,eyeHeight,reuseAnimationFrame:true});await page.addInitScript(instrument);
   await page.route('**/assets/CoastApp-*.js',async route=>{const response=await route.fetch(),source=await response.text(),token='this.world.prepareRender?.(';if(source.split(token).length!==2)throw Error('Performance hook unavailable');
    await route.fulfill({response,body:source.replace(token,'window.vrWorldPerfHook?.(this.renderer,this.world),'+token).replace('this.world.update(this.elapsed,','this.world.update((window.vrWorldPerf?.freezeTime??this.elapsed),')});});
   await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/?vr=pc&world=${scenario.world}&place=${scenario.place}&time=day`,{waitUntil:'commit'});
   await page.waitForFunction(()=>window.vrWorldPerf?.ready);await requestObservedXR(page);await page.waitForFunction(()=>Object.values(window.xrFixture.eyePoses).length===2);
   await page.evaluate(async()=>{await window.xrFixture.mutate({head:{pitch:-.35},frames:3});});if(scenario.pose)await pose(page,scenario.pose);
   // Warm the newly allocated per-eye paths too before either measured mode. Both use the same source,
   // camera, high materials, day lighting, fixed world time and framebuffer dimensions.
   await page.evaluate(async()=>{const p=window.vrWorldPerf;p.mode='new';await window.xrFixture.mutate({frames:12});p.mode='baseline';await window.xrFixture.mutate({frames:12});});
   for(const mode of['baseline','new']){
    const measurement=await page.evaluate(async mode=>{const p=window.vrWorldPerf;p.mode=mode;await window.xrFixture.mutate({frames:10});
     p.rows=[];p.queries=[];p.usedTargets.clear();p.eyeViewports=[];p.lastMain=undefined;p.started=new Date().toISOString();p.measuring=true;
     await window.xrFixture.mutate({frames:40});p.measuring=false;p.ended=new Date().toISOString();await window.xrFixture.mutate({frames:10});
     const gl=p.renderer.getContext(),available=p.queries.filter(q=>gl.getQueryParameter(q,gl.QUERY_RESULT_AVAILABLE));
     const gpuMs=available.map(q=>gl.getQueryParameter(q,gl.QUERY_RESULT)/1e6),disjoint=p.timer?gl.getParameter(p.timer.GPU_DISJOINT_EXT):null;
     for(const q of p.queries)gl.deleteQuery(q);
     const targets=[...p.targets].filter(t=>!t.isXRRenderTarget).map(t=>{const bpp=t.texture.type===1016?8:t.texture.type===1015?16:4,faces=t.isWebGLCubeRenderTarget?6:1;
      const color=t.width*t.height*bpp*faces*(t.texture.generateMipmaps?4/3:1),depth=t.depthBuffer?t.width*t.height*4*faces:0;
      return{feature:p.featureTargets.has(t),active:p.usedTargets.has(t),name:t.texture.name,width:t.width,height:t.height,type:t.texture.type,samples:t.samples,mipmaps:t.texture.generateMipmaps,depth:t.depthBuffer,
       estimatedPayloadBytes:Math.round(color*(t.samples?1+t.samples:1)+depth*(t.samples||1))};});
     let visiblePresentationObjects=0;p.scene.traverseVisible(o=>{if(o.renderOrder>=9000)visiblePresentationObjects++;});
     return{mode,started:p.started,ended:p.ended,rows:p.rows,gpuMs,disjoint,software:p.software,targets,mainTarget:p.mainTarget,
      drawingBuffer:[gl.drawingBufferWidth,gl.drawingBufferHeight],canvas:[gl.canvas.width,gl.canvas.height],eyeViewports:p.eyeViewports,
      frozenWorldTime:p.freezeTime,rawHead:{...window.xrFixture.head},visiblePresentationObjects,preparationRetries:p.preparationRetries??[]};
    },mode);
    measurement.scenario=scenario.id;measurement.eye=[eyeWidth,eyeHeight];measurement.errors=errors.slice();
    measurement.stats=Object.fromEntries(['cpuMs','matrixMs','nestedMs','nestedPasses','worldCaptures','draws','intervalMs'].map(k=>[k,summarize(measurement.rows.map(r=>r[k]))]));
    measurement.stats.gpuMs=summarize(measurement.gpuMs);measurement.targetPayloadBytes=measurement.targets.reduce((n,t)=>n+t.estimatedPayloadBytes,0);
    measurement.featurePayloadBytes=measurement.targets.filter(t=>t.feature).reduce((n,t)=>n+t.estimatedPayloadBytes,0);
    measurement.activeFeaturePayloadBytes=measurement.targets.filter(t=>t.feature&&t.active).reduce((n,t)=>n+t.estimatedPayloadBytes,0);
    measurement.fullEyePixels=measurement.drawingBuffer[0]===eyeWidth*2&&measurement.drawingBuffer[1]===eyeHeight
      &&measurement.eyeViewports.length===2&&measurement.eyeViewports.every((v,i)=>JSON.stringify(v.viewport)===JSON.stringify([i*eyeWidth,0,eyeWidth,eyeHeight])&&!v.scissorTest);
    measurement.pass=measurement.fullEyePixels&&errors.length===0&&measurement.rows.length>=40&&measurement.software===false&&measurement.disjoint!==true
     &&measurement.rows.every(r=>mode==='baseline'?r.nestedPasses===0:r.worldCaptures===(scenario.id==='coast'?2:8)&&r.nestedPasses===(scenario.id==='coast'?2:14));
    await writeFile(join(output,`${scenario.id}-${eyeWidth}x${eyeHeight}-${mode}.json`),JSON.stringify(measurement,null,2));
    results.push({scenario:scenario.id,eye:measurement.eye,mode,pass:measurement.pass,stats:measurement.stats,mainTarget:measurement.mainTarget,targetPayloadBytes:measurement.targetPayloadBytes,
     drawingBuffer:measurement.drawingBuffer,eyeViewports:measurement.eyeViewports,fullEyePixels:measurement.fullEyePixels,
     featurePayloadBytes:measurement.featurePayloadBytes,activeFeaturePayloadBytes:measurement.activeFeaturePayloadBytes,
     disjoint:measurement.disjoint,software:measurement.software,started:measurement.started,ended:measurement.ended});
   }
  }catch(error){await writeFile(join(output,`${scenario.id}-${eyeWidth}x${eyeHeight}-failure.json`),JSON.stringify({name:error.name,message:error.message,errors},null,2));results.push({scenario:scenario.id,eye:[eyeWidth,eyeHeight],pass:false,failure:error.name});}
  finally{await page.close();}
 }
 await writeFile(join(output,'summary.json'),JSON.stringify({results,output,scope:'Synthetic legacy XR, old approximation versus new reflection callback policy at identical high scene/pose/time. Controlled automated jobs excluded; existing user apps untouched. RT payload estimate is not total VRAM.'},null,2));
 if(results.some(result=>!result.pass))process.exitCode=1;
 console.log(JSON.stringify({results,output}));
}finally{await browser?.close();await server?.close();}
