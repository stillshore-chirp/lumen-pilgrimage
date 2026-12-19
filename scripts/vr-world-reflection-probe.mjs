import { chromium } from './isolated-chromium.mjs';
import { preview } from 'vite';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { installSimulatedXR } from './simulated-xr.mjs';
import { openView, uiControl } from './exploration-ui-helpers.mjs';

const output=fileURLToPath(new URL(`../artifacts/xr-interaction/vr-quality/worlds-${new Date().toISOString().replaceAll(':','-')}/`,import.meta.url));
await mkdir(output,{recursive:true});
const selected=new Set((process.env.VR_REFLECTION_WORLDS??'').split(',').filter(Boolean));
const scenarios=[
  {id:'upland',world:'coast',place:'lake',required:['water']},
  {id:'lake',world:'lake',place:'west-window',required:['water'],lightRequired:['water']},
  {id:'atrium',world:'atrium',place:'concourse',required:['floor'],lightRequired:['floor']},
  {id:'residence',world:'residence',place:'living-window',required:['floor','windowSouth','ao'],lightRequired:['windowSouth'],pose:{x:19.5,y:1.65,z:-4.8,yaw:Math.PI,pitch:-.4}},
  {id:'residence-mirror',world:'residence',place:'foyer',required:['mirror','ao'],lightRequired:['mirror'],mirror:true},
];
if([...selected].some(id=>!scenarios.some(scenario=>scenario.id===id)))throw Error('Unknown reflection scenario');
function instrument(options){
  const p=window.vrWorldProbe={observe:false,phase:'desktop',freezeTime:42,records:{},images:{},states:{},captureCounts:{},sceneCaptureCounts:{},drawPasses:{},ids:new WeakMap(),targets:new WeakMap(),shaders:new WeakMap(),frames:new WeakMap(),serial:0,frameSerial:0};
  const id=o=>{if(!p.ids.has(o))p.ids.set(o,++p.serial);return p.ids.get(o);};
  const half=v=>{const sign=v&0x8000?-1:1,e=v>>10&31,f=v&1023;return sign*(e?e===31?0:2**(e-15)*(1+f/1024):2**-14*f/1024);};
  function snapshot(r){const g=r.getContext(),v=r.getRenderTarget()?.viewport.clone()??p.vector.clone(),visibility=[];p.scene.traverse(o=>visibility.push(o.visible));return{
    beforeHook:p.scene.onBeforeRender,afterHook:p.scene.onAfterRender,background:p.scene.background,visibility,
    autoClear:r.autoClear,clear:r.getClearColor(p.color.clone()).toArray(),alpha:r.getClearAlpha(),shadowEnabled:r.shadowMap.enabled,shadowNeeds:r.shadowMap.needsUpdate,
    target:r.getRenderTarget(),face:r.getActiveCubeFace(),mip:r.getActiveMipmapLevel(),pub:r.getViewport(v.clone()).toArray(),current:r.getCurrentViewport(v.clone()).toArray(),
    viewport:Array.from(g.getParameter(g.VIEWPORT)),scissor:Array.from(g.getParameter(g.SCISSOR_BOX)),test:g.getParameter(g.SCISSOR_TEST),publicTest:r.getScissorTest(),depth:g.getParameter(g.DEPTH_WRITEMASK),xr:r.xr.enabled,shadow:r.shadowMap.autoUpdate,auto:p.scene.matrixWorldAutoUpdate};}
  function same(a,b){return Object.keys(a).every(k=>Array.isArray(a[k])?JSON.stringify(a[k])===JSON.stringify(b[k]):a[k]===b[k]);}
  function upload(r,name,texture,matrices,u){
    const g=r.getContext(),program=g.getParameter(g.CURRENT_PROGRAM);if(!program)return null;const loc=g.getUniformLocation(program,name);if(loc===null)return null;
    const unit=g.getUniform(program,loc),previous=g.getParameter(g.ACTIVE_TEXTURE);g.activeTexture(g.TEXTURE0+unit);
    let bound;try{bound=g.getParameter(g.TEXTURE_BINDING_2D)===r.properties.get(texture).__webglTexture&&Boolean(r.properties.get(texture).__webglTexture);}finally{g.activeTexture(previous);}
    const matrix=Object.fromEntries(matrices.map(key=>{const location=g.getUniformLocation(program,key);if(location===null)return[key,null];
      const actual=Array.from(g.getUniform(program,location)),expected=u[key].value.elements.map(Math.fround);return[key,Math.max(...actual.map((v,i)=>Math.abs(v-expected[i])))];}));
    return{bound,matrix,unit};
  }
  function read(r,texture,key,ao){
    const t=p.targets.get(texture);if(!t||p.images[key])return;const width=t.width,height=t.height,isHalf=t.texture.type===1016;
    const raw=isHalf?new Uint16Array(width*height*4):new Uint8Array(width*height*4);r.readRenderTargetPixels(t,0,0,width,height,raw);
    const c=document.createElement('canvas');c.width=width;c.height=height;const ctx=c.getContext('2d'),im=ctx.createImageData(width,height);
    let coverage=0;for(let y=0;y<height;y++)for(let x=0;x<width;x++){const from=(y*width+x)*4,to=((height-y-1)*width+x)*4;
      const rgba=[0,1,2,3].map(i=>isHalf?half(raw[from+i]):raw[from+i]/255);if(rgba[3]>.001)coverage++;
      for(let i=0;i<3;i++)im.data[to+i]=Math.round(255*(ao?rgba[3]:Math.max(0,Math.min(1,rgba[i]))**(1/2.2)));im.data[to+3]=255;}
    ctx.putImageData(im,0,0);p.images[key]={width,height,coverage,png:c.toDataURL('image/png'),scope:ao?'AO alpha diagnostic':'Linear reflection color displayed with diagnostic gamma'};
  }
  const defs=[['water','uLiveReflection','tDiffuse',['textureMatrix']],['floor','atriumCaptured','atriumMirror',['atriumMirrorProjection']],
    ['windowSouth','windowSouthVisible','windowSouthImage',['windowSouthMatrix']],['windowEast','windowEastVisible','windowEastImage',['windowEastMatrix']],
    ['windowBedroom','windowBedroomVisible','windowBedroomImage',['windowBedroomMatrix']],['mirror','mirrorVisible','mirrorImage',['mirrorMatrix']],
    ['floor','floorVisible','floorImage',['floorMatrix']],['ao','residenceNearAO','residenceNearImage',['depthView','depthProjection','depthInverseProjection']]];
  window.vrWorldProbeHook=(r,world)=>{
    if(p.ready)return;p.ready=true;p.renderer=r;p.world=world;p.scene=world.scene;r.domElement.setAttribute('data-xr-observe','');p.waterName=options.waterName;
    // A Vector4 is available on every render target; borrow a clone only as the snapshot scratch type.
    const set=r.setRenderTarget;r.setRenderTarget=function(t,...rest){if(t){p.vector??=t.viewport.clone();p.targets.set(t.texture,t);if(t.depthTexture)p.targets.set(t.depthTexture,t);
      if(this.xr.isPresenting&&!this.xr.enabled&&!t.isXRRenderTarget){const k=`${window.xrFixture.frames+1}:${id(t.texture)}`;p.captureCounts[k]=(p.captureCounts[k]??0)+1;}}
      return set.call(this,t,...rest);};
    const render=r.render;r.render=function(scene,camera){const target=this.getRenderTarget();if(scene===p.scene&&this.xr.isPresenting&&!this.xr.enabled&&target&&!target.isXRRenderTarget){
      const k=`${window.xrFixture.frames+1}:${id(target.texture)}`;p.sceneCaptureCounts[k]=(p.sceneCaptureCounts[k]??0)+1;}
      return render.call(this,scene,camera);};
    p.transmissive=[];
    world.scene.traverse(o=>{if(!o.isMesh)return;const materials=Array.isArray(o.material)?o.material:[o.material];
      for(const m of materials){p.color??=m.color?.clone();if(m.transmission>0)p.transmissive.push({name:o.name||o.type,transmission:m.transmission});}
      const before=o.onBeforeRender,after=o.onAfterRender;
      o.onBeforeRender=function(renderer,scene,camera,...rest){const eye=renderer.xr.isPresenting?renderer.xr.getCamera().cameras.indexOf(camera):-1;
        const main=renderer.xr.enabled&&(!renderer.getRenderTarget()||renderer.getRenderTarget().isXRRenderTarget);
        const m=rest[1],u=m?.isShaderMaterial?m.uniforms:renderer.properties.get(m).uniforms;
        const pipeline=main?'main':'transmission';
        const keys=defs.filter(([role,live])=>u?.[live]&&(role!=='water'||!p.waterName||o.name===p.waterName)).map(([role])=>`${p.phase}:${eye}:${pipeline}:${role}`).filter(k=>p.states[k]===undefined);
        const owned=p.observe&&renderer.xr.enabled&&renderer.xr.isPresenting&&!renderer.getContext().isContextLost()&&keys.length&&p.vector&&p.color?snapshot(renderer):undefined;
        if(renderer.xr.enabled&&renderer.xr.isPresenting&&eye>=0){const k=renderer.getRenderTarget()?.isXRRenderTarget?'main':'transmission';p.drawPasses[k]=(p.drawPasses[k]??0)+1;}
        try{return before.call(this,renderer,scene,camera,...rest);}
        finally{if(owned&&!renderer.getContext().isContextLost()){const value=same(owned,snapshot(renderer));for(const key of keys)p.states[key]=value;}}};
      o.onAfterRender=function(renderer,scene,camera,...rest){after.call(this,renderer,scene,camera,...rest);
        const main=renderer.xr.enabled&&(!renderer.getRenderTarget()||renderer.getRenderTarget().isXRRenderTarget);if(!p.observe||renderer.getContext().isContextLost())return;
        if(!main)return;
        const eye=renderer.xr.isPresenting?renderer.xr.getCamera().cameras.indexOf(camera):-1;
        const m=rest[1],u=m?.isShaderMaterial?m.uniforms:renderer.properties.get(m).uniforms;if(!u)return;
        for(const [role,live,sampler,matrices]of defs){if(!u[live]||(role==='water'&&p.waterName&&o.name!==p.waterName))continue;const key=`${p.phase}:${eye}:${role}`;if(p.records[key])continue;
          const active=u[live].value,texture=u[sampler]?.value;let gpu=null,depth=null;
          const gl=renderer.getContext(),program=gl.getParameter(gl.CURRENT_PROGRAM),liveLocation=program&&gl.getUniformLocation(program,live);
          if(!liveLocation)continue;const gpuLive=gl.getUniform(program,liveLocation);
          if(active&&texture){gpu=upload(renderer,sampler,texture,matrices,u);if(!gpu)continue;
            if(role==='ao')depth=upload(renderer,'sampledDepth',u.sampledDepth.value,matrices,u);}
          p.records[key]={role,phase:p.phase,eye,active,gpuLive,texture:texture?id(texture):null,gpu,depth,
            world:camera.matrixWorld.toArray(),projection:camera.projectionMatrix.toArray(),lookup:Object.fromEntries(matrices.map(k=>[k,u[k].value.toArray()])),
            target:texture&&p.targets.get(texture)?[p.targets.get(texture).width,p.targets.get(texture).height]:null,
            depthTexture:role==='ao'&&u.sampledDepth?.value?id(u.sampledDepth.value):null};
          if(active&&texture)read(renderer,texture,key,role==='ao');}
      };
    });
  };
}
async function requestObservedXR(page) {
  const before=await page.evaluate(()=>window.xrFixture.requests);
  const shell=await openView(page,'preferences.xr'),button=uiControl(shell,'xr.session.entry');
  await page.waitForFunction(()=>{const b=document.querySelector('[data-ui-control="xr.session.entry"]');return b&&!b.disabled;});
  const label=await button.textContent();await button.click();
  if(await page.evaluate(()=>window.xrFixture.requests)<=before&&label.includes('描画準備をやり直す')){
    await page.evaluate(()=>{(window.vrWorldProbe.preparationRetries??=[]).push({intent:'product-shader-preparation-retry'});});
    await page.waitForFunction(()=>{const b=document.querySelector('[data-ui-control="xr.session.entry"]');return b&&!b.disabled;});
    if((await button.textContent()).includes('描画準備をやり直す'))throw Error('Preparation failed after one product recovery attempt');
    await button.click();
  }
  if(await page.evaluate(()=>window.xrFixture.requests)<=before)throw Error('Entry did not synchronously issue an XR request');
}
async function pose(page,target,phase='high'){await page.evaluate(async ({target,phase})=>{const f=window.xrFixture,p=window.vrWorldProbe,eyes=Object.values(f.eyePoses),head=f.head;
  const center=['x','y','z'].map(axis=>eyes.reduce((s,e)=>s+e[axis],0)/eyes.length),yaw=eyes[0].yaw-head.yaw,c=Math.cos(yaw),s=Math.sin(yaw);
  const origin=[center[0]-(c*head.x+s*head.z),center[1]-head.y,center[2]-(-s*head.x+c*head.z)];
  const d=[target.x-origin[0],target.y-origin[1],target.z-origin[2]];
  p.phase=phase;await f.mutate({head:{x:c*d[0]-s*d[2],y:d[1],z:s*d[0]+c*d[2],yaw:target.yaw-yaw,pitch:target.pitch??-.15},frames:2});},{target,phase});}
let server,browser;const results=[];
try{
  server=await preview({logLevel:'error',preview:{host:'127.0.0.1',port:0}});
  browser=await chromium.launch({headless:true,args:['--enable-gpu','--disable-background-timer-throttling','--disable-renderer-backgrounding','--disable-blink-features=WebXRLayers,WebXRLayersCommon,WebXRGPUBinding']});
  for(const scenario of scenarios.filter(s=>!selected.size||selected.has(s.id))){let stage="load";const details=[];const page=await browser.newPage({viewport:{width:960,height:640}}),errors=[];page.setDefaultTimeout(60000);page.on('pageerror',e=>{errors.push(e.name);details.push({name:e.name,message:e.message,stack:e.stack,stage});});
    try{
      await page.addInitScript(installSimulatedXR,{layerType:'base',eyeWidth:480,eyeHeight:480,reuseAnimationFrame:true});await page.addInitScript(instrument,{waterName:scenario.id==='upland'?'Lake surface with actual reflected mountain and sky':scenario.id==='lake'?'Lake water surface':null});
      await page.route('**/assets/CoastApp-*.js',async route=>{const response=await route.fetch(),source=await response.text(),token='this.world.prepareRender?.(';if(source.split(token).length!==2)throw Error('World render hook unavailable');
        await route.fulfill({response,body:source.replace(token,'window.vrWorldProbeHook?.(this.renderer,this.world),'+token).replace('this.world.update(this.elapsed,','this.world.update((window.vrWorldProbe?.freezeTime??this.elapsed),')});});
      await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/?vr=pc&world=${scenario.world}&place=${scenario.place}&time=day`,{waitUntil:'commit'});
      await page.waitForFunction(()=>window.vrWorldProbe?.ready);stage='initial-session-entry';await requestObservedXR(page);await page.waitForFunction(()=>Object.values(window.xrFixture.eyePoses).length===2);
      await page.evaluate(async()=>{const p=window.vrWorldProbe;p.observe=true;p.phase='high';await window.xrFixture.mutate({head:{pitch:-.35},frames:3});});
      let targetPose=scenario.pose;
      if(scenario.mirror){targetPose=await page.evaluate(()=>{const p=window.vrWorldProbe;let found;p.scene.traverse(o=>{if(!found&&o.isMesh&&o.material.name==='Optical silvered mirror')found=o;});if(!found)return null;
          found.geometry.computeBoundingBox();const box=found.geometry.boundingBox.clone().applyMatrix4(found.matrixWorld),center=box.getCenter(found.position.clone()),east=box.max.x-box.min.x<box.max.z-box.min.z;
          return{x:center.x+(east?1:0),y:1.65,z:center.z+(east?0:1),yaw:east?Math.PI/2:0,pitch:-.05};});if(!targetPose)throw Error('Mirror fixture missing');}
      if(targetPose){await page.evaluate(()=>{const p=window.vrWorldProbe;p.phase='pose-transition';for(const dict of[p.records,p.images,p.states])for(const key of Object.keys(dict))if(key.startsWith('high:'))delete dict[key];});await pose(page,targetPose);}
      stage='high-bindings';await page.waitForFunction(required=>required.every(role=>[0,1].every(eye=>window.vrWorldProbe.records[`high:${eye}:${role}`]?.active===1)),scenario.required);
      await page.screenshot({path:join(output,`${scenario.id}-high-main.png`)});
      for(const phase of ['night','light','high-return']){stage=phase;await page.evaluate(async phase=>{const p=window.vrWorldProbe;p.phase=phase;
          if(phase==='night')p.world.setTimeOfDay('night');if(phase==='light')p.world.setQuality('light');if(phase==='high-return')p.world.setQuality('high');await window.xrFixture.mutate({frames:3});},phase);
        await page.waitForFunction(({phase,required})=>required.every(role=>[0,1].every(eye=>window.vrWorldProbe.records[`${phase}:${eye}:${role}`])),{phase,required:scenario.required});}
      stage='desktop-return';await page.evaluate(async()=>{window.vrWorldProbe.phase='desktop-return';await window.xrFixture.session.end();});
      await page.waitForFunction(()=>!window.vrWorldProbe.renderer.xr.isPresenting);await page.screenshot({path:join(output,`${scenario.id}-desktop-return-main.png`)});
      stage='context-return';await page.evaluate(()=>{const p=window.vrWorldProbe;p.observe=false;p.phase='context-return';const ext=p.renderer.getContext().getExtension('WEBGL_lose_context');p.contextExtension=Boolean(ext);if(!ext)return;
        p.restored=new Promise(resolve=>p.renderer.domElement.addEventListener('webglcontextrestored',resolve,{once:true}));ext.loseContext();setTimeout(()=>ext.restoreContext(),120);});
      await page.evaluate(async()=>{await window.vrWorldProbe.restored;});
      stage='reentry';await requestObservedXR(page);await page.evaluate(async()=>{window.vrWorldProbe.observe=true;window.vrWorldProbe.phase='reentry-setup';await window.xrFixture.mutate({head:{pitch:-.35},frames:3});});
      if(targetPose)await pose(page,targetPose,'reentry');else await page.evaluate(()=>{window.vrWorldProbe.phase='reentry';});
      await page.waitForFunction(required=>required.every(role=>[0,1].every(eye=>window.vrWorldProbe.records[`reentry:${eye}:${role}`]?.active===1)),scenario.required);
      const result=await page.evaluate(()=>{const p=window.vrWorldProbe;return{records:p.records,images:p.images,states:p.states,captureCounts:p.captureCounts,sceneCaptureCounts:p.sceneCaptureCounts,drawPasses:p.drawPasses,transmissive:p.transmissive,contextExtension:p.contextExtension,preparationRetries:p.preparationRetries??[],frozenWorldTime:p.freezeTime,reusesAnimationFrame:true};});
      for(const [key,image]of Object.entries(result.images)){await writeFile(join(output,`${scenario.id}-${key.replaceAll(':','-')}.png`),Buffer.from(image.png.split(',')[1],'base64'));delete image.png;}
      result.errorDetails=details;result.errors=errors;result.scenario=scenario;result.pass=errors.length===0&&Object.values(result.states).every(Boolean)&&scenario.required.every(role=>[0,1].every(eye=>{
        const record=result.records[`high:${eye}:${role}`];return record?.active===1&&record.gpuLive===1&&record.gpu?.bound&&Object.values(record.gpu.matrix).every(v=>v===0)&&(role!=='ao'||record.depth?.bound);}))
        &&scenario.required.every(role=>result.records[`high:0:${role}`].texture!==result.records[`high:1:${role}`].texture)
        &&scenario.required.every(role=>[0,1].every(eye=>{
          const record=result.records[`light:${eye}:${role}`], active=(scenario.lightRequired??[]).includes(role);
          return active ? record?.active===1&&record.gpuLive===1&&record.gpu?.bound&&Object.values(record.gpu.matrix).every(v=>v===0)
            : record?.gpuLive===0;
        }))&&(scenario.lightRequired??[]).every(role=>result.records[`light:0:${role}`].texture!==result.records[`light:1:${role}`].texture);
      await writeFile(join(output,`${scenario.id}.json`),JSON.stringify(result,null,2));results.push({id:scenario.id,pass:result.pass,errors,states:result.states,roles:scenario.required.map(role=>({role,left:result.records[`high:0:${role}`]?.texture,right:result.records[`high:1:${role}`]?.texture})),drawPasses:result.drawPasses,transmissive:result.transmissive.length});
    }catch(error){await page.screenshot({path:join(output,`${scenario.id}-failure-main.png`)}).catch(()=>{});const partial=await page.evaluate(()=>{const p=window.vrWorldProbe;return{ready:p?.ready,phase:p?.phase,records:p?.records,images:p?.images,states:p?.states,
        frames:window.xrFixture?.frames,requests:window.xrFixture?.requests,presenting:p?.renderer.xr.isPresenting,eyes:window.xrFixture?.eyePoses,
        entry:document.querySelector('[data-ui-control="xr.session.entry"]')?.textContent,
        entryDisabled:document.querySelector('[data-ui-control="xr.session.entry"]')?.disabled,
        statuses:[...document.querySelectorAll('[data-ui-command-status="xr.session.entry"]')].map(n=>n.textContent)};}).catch(()=>null);
      if(partial?.images)for(const[key,image]of Object.entries(partial.images)){await writeFile(join(output,`${scenario.id}-partial-${key.replaceAll(':','-')}.png`),Buffer.from(image.png.split(',')[1],'base64'));delete image.png;}
      await writeFile(join(output,`${scenario.id}-failure.json`),JSON.stringify({name:error.name,message:error.message,stage,partial,errors,errorDetails:details},null,2));results.push({id:scenario.id,pass:false,failure:error.name,stage,errors});}
    finally{await page.close();}
  }
  await writeFile(join(output,'summary.json'),JSON.stringify({results,output},null,2));if(results.some(result=>!result.pass))process.exitCode=1;console.log(JSON.stringify({results,output}));
}finally{await browser?.close();await server?.close();}
