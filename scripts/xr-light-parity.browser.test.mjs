import { appBundle, prepareRender } from './app-observation.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';
import { chromium } from './isolated-chromium.mjs';
import { preview } from 'vite';
import { installSimulatedXR } from './simulated-xr.mjs';
import { openView, uiControl, setQuality, closeWorkspace } from './exploration-ui-helpers.mjs';

// Capture only the isolated, locally served application. Never connect a real XR
// runtime, screen share, media source, personal browser or persisted user profile.
const eyeSize = 480;
const buildRoot = resolve(process.env.XR_PARITY_BUILD_ROOT ?? fileURLToPath(new URL('../',import.meta.url)));
const layerType = process.env.XR_PARITY_LAYER ?? 'base';
assert.ok(['base', 'projection'].includes(layerType));
const label = process.env.XR_PARITY_LABEL ?? 'observation';
const sourceBuildCommit = process.env.XR_PARITY_BUILD_COMMIT ?? null;
if (sourceBuildCommit) assert.match(sourceBuildCommit,/^[0-9a-f]{40}$/);
assert.match(label, /^[a-z0-9_-]+$/i);
const cadenceProbe=process.env.XR_PARITY_CADENCE_PROBE==='1';
const primeRightProjection=process.env.XR_PARITY_PRIME_RIGHT_PROJECTION==='1';
const selected = new Set((process.env.XR_PARITY_SCENARIOS ?? 'residence-media-day').split(','));
const scenarios = [
  { id: 'residence-media-day', world: 'residence', place: 'living-theater', time: 'day' },
  { id: 'residence-media-night', world: 'residence', place: 'living-theater', time: 'night' },
  { id: 'residence-window-day', world: 'residence', place: 'living-window', time: 'day', pose: {x:19.5,y:1.65,z:-4.8,yaw:Math.PI,pitch:-.4} },
  { id: 'residence-window-night', world: 'residence', place: 'living-window', time: 'night', pose: {x:19.5,y:1.65,z:-4.8,yaw:Math.PI,pitch:-.4} },
  { id: 'residence-mirror-day', world: 'residence', place: 'foyer', time: 'day', mirror: true },
  { id: 'residence-mirror-night', world: 'residence', place: 'foyer', time: 'night', mirror: true },
  { id: 'coast-day', world: 'coast', place: 'inlet', time: 'day' },
  { id: 'coast-night', world: 'coast', place: 'inlet', time: 'night' },
  { id: 'overlook-day', world: 'overlook', place: 'main-deck', time: 'day' },
  { id: 'overlook-night', world: 'overlook', place: 'main-deck', time: 'night' },
  { id: 'atrium-day', world: 'atrium', place: 'concourse', time: 'day' },
  { id: 'atrium-night', world: 'atrium', place: 'concourse', time: 'night' },
  { id: 'lake-day', world: 'lake', place: 'west-window', time: 'day' },
  { id: 'lake-night', world: 'lake', place: 'west-window', time: 'night' },
  { id: 'cinema-day', world: 'cinema', place: 'center', time: 'day' },
  { id: 'cinema-night', world: 'cinema', place: 'center', time: 'night' },
].filter(scenario => selected.has('all') || selected.has(scenario.id));
assert.ok(scenarios.length > 0, 'Select a known scenario');
if(cadenceProbe)assert.ok(scenarios.every(s=>s.id==='residence-mirror-day'),'Cadence probe is scoped to the fixed residence mirror');
if(primeRightProjection)assert.ok(scenarios.every(s=>s.world==='lake'),'Projection-primed reference is scoped to lake diagnostic cases');
const stamp = new Date().toISOString().replaceAll(':', '-');
const output = fileURLToPath(new URL(`../artifacts/xr-interaction/light-parity/${label}-${layerType}-${stamp}/`, import.meta.url));
const hash = value => createHash('sha256').update(value).digest('hex');

function instrument({ layerType, eyeSize, primeRightProjection, cadenceProbe }) {
  const p = window.lightParity = { freezeTime: 42, images: {}, states: {}, draws: {}, frame: 0, scope: 'closed synthetic scene only', currentPhase:'regular', offscreenTargets:{}, drawUniforms:{},
    exclusions: ['XR rig and all app.xr.menu.elements (controllers, pointers, menu, hint, launcher, vignette) during guarded scene-only capture'] };
  function guard() {
    if (!/^https?:\/\/127\.0\.0\.1:\d+$/.test(location.origin) || !window.xrFixture) throw Error('Capture origin is not isolated');
    if ([...document.querySelectorAll('video')].some(video => video.srcObject || video.currentSrc)) throw Error('Media capture is forbidden');
    if (p.app.xr.menuOpen || document.querySelector('#exploration-ui-dialog')?.open) throw Error('Scene capture requires closed UI');
  }
  function inventory(r) {
    const materials = [], lights = [], objects = [], seenMaterials=new Set();
    p.scene.traverse(o => {
      p.inventoryObject={id:o.id,type:o.type,name:o.name};p.inventoryStep='light-or-mesh';
      if (o.isLight) lights.push({ id: o.id, name: o.name, type: o.type, visible: o.visible, color: o.color.toArray(),
        intensity: o.intensity, distance: o.distance, decay: o.decay, position: o.getWorldPosition(o.position.clone()).toArray(), castShadow: o.castShadow });
      if (!o.isMesh) return;
      objects.push({ id: o.id, name: o.name, parent: o.parent?.name, visible: o.visible, layers: o.layers.mask, castShadow: o.castShadow, receiveShadow: o.receiveShadow, materials:(Array.isArray(o.material)?o.material:[o.material]).map(m=>m.id) });
      for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
        p.inventoryStep='material';
        if(seenMaterials.has(m.id))continue;seenMaterials.add(m.id);
        const maps = {};
        for (const key of Object.keys(m)) if (m[key]?.isTexture) {
          p.inventoryStep='texture';p.inventoryProperty=key;const t = m[key]; maps[key] = { id: t.id, name: t.name, colorSpace: t.colorSpace, type: t.type, format: t.format,
            width: t.image?.width, height: t.image?.height, matrix: t.matrix.toArray(), channel: t.channel, flipY: t.flipY, version:t.version, uploadedVersion:r.properties.get(t).__version, gpuTextureAllocated:Boolean(r.properties.get(t).__webglTexture) };
        }
        materials.push({ representativeObject: o.id, id: m.id, name: m.name, type: m.type, color: m.color?.toArray(), emissive: m.emissive?.toArray(),
          roughness: m.roughness, metalness: m.metalness, transmission: m.transmission, opacity: m.opacity,
          programOutputColorSpace: r.properties.get(m).outputColorSpace, programToneMapping: r.properties.get(m).toneMapping, toneMapped: m.toneMapped, vertexColors: m.vertexColors, transparent: m.transparent, side: m.side, maps });
      }
    });
    p.inventoryStep='renderer';
    const gl = r.getContext(), debug = gl.getExtension('WEBGL_debug_renderer_info');
    return { quality: p.app.quality, time: p.app.time, worldTime: p.freezeTime, artificialLightingMode: p.world.artificialLightingMode,
      xrPresenting: r.xr.isPresenting, xrEnabled: r.xr.enabled, outputColorSpace: r.outputColorSpace, toneMapping: r.toneMapping,
      exposure: r.toneMappingExposure, pixelRatio: r.getPixelRatio(), drawingBuffer: [gl.drawingBufferWidth, gl.drawingBufferHeight],
      target: r.getRenderTarget() ? { xr: r.getRenderTarget().isXRRenderTarget, colorSpace: r.getRenderTarget().texture.colorSpace } : null,
      fog: p.scene.fog ? {type:p.scene.fog.type,color:p.scene.fog.color?.toArray(),near:p.scene.fog.near,far:p.scene.fog.far,density:p.scene.fog.density}:null,
      shadow: { enabled: r.shadowMap.enabled, type: r.shadowMap.type, autoUpdate: r.shadowMap.autoUpdate },
      softwareRenderer: debug ? /SwiftShader|llvmpipe|software/i.test(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)) : null,
      coverage:{objects:objects.length,uniqueMaterials:materials.length,lights:lights.length,materialSnapshots:'Deduplicated by material ID; every mesh retains material ID references'},materials, lights, objects };
  }
  function encode(pixels, width, height) {
    const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
    const context = canvas.getContext('2d'), image = context.createImageData(width, height), stride = width * 4;
    for (let y = 0; y < height; y++) image.data.set(pixels.subarray(y * stride, (y + 1) * stride), (height - y - 1) * stride);
    context.putImageData(image, 0, 0);
    let raw = ''; for (let offset = 0; offset < pixels.length; offset += 8192) raw += String.fromCharCode(...pixels.subarray(offset, offset + 8192));
    return { png: canvas.toDataURL('image/png'), rgbaBottomUpBase64: btoa(raw) };
  }
  function read(r, x, y, width, height, texture, baseFramebuffer = null) {
    const gl = r.getContext(), priorRead = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING), priorBuffer = gl.getParameter(gl.READ_BUFFER);
    const framebuffer = texture ? gl.createFramebuffer() : baseFramebuffer;
    const pixels = new Uint8Array(width * height * 4);
    try {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, framebuffer);
      if (texture) gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
      gl.readBuffer(framebuffer ? gl.COLOR_ATTACHMENT0 : gl.BACK);
      const status = gl.checkFramebufferStatus(gl.READ_FRAMEBUFFER), errorBefore = gl.getError();
      gl.readPixels(x, y, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      const errorAfter = gl.getError();
      if (status !== gl.FRAMEBUFFER_COMPLETE || errorBefore || errorAfter) throw Error('Framebuffer readback failed');
      return { pixels, width, height, viewport: [x, y, width, height], resolvedLayerTexture: Boolean(texture), status, errorBefore, errorAfter };
    } finally {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, priorRead); gl.readBuffer(priorBuffer); if (texture && framebuffer) gl.deleteFramebuffer(framebuffer);
    }
  }
  function regions(camera, width, height) {
    const found = [];
    p.scene.traverse(o => {
      if (!o.isMesh || !o.geometry || !o.visible) return;
      let parent = o; while (parent) { if (!parent.visible) return; parent = parent.parent; }
      const material = Array.isArray(o.material) ? o.material[0] : o.material;
      const description = `${o.name} ${o.parent?.name} ${material?.name}`;
      const category = /residence-tv|screen/i.test(description) ? 'screen' : /wool|rug|carpet/i.test(description) ? 'textile'
        : /speaker|front-left|front-right|grille|felt/i.test(description) ? 'speaker'
        : /metal|steel|brass/i.test(description) ? 'metal' : /oak|wood|cedar|timber/i.test(description) ? 'wood'
        : /wall|plaster|ceiling/i.test(description) ? 'wall' : /stone|tile|floor/i.test(description) ? 'floor-stone'
        : /glass|window/i.test(description) ? 'glass' : /water|sea|lake/i.test(description) ? 'water'
        : /leaf|leaves|foliage|grass/i.test(description) ? 'vegetation' : null;
      if (!category) return;
      o.geometry.computeBoundingBox(); const box = o.geometry.boundingBox; if (!box) return;
      const projected = [];
      for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) {
        const v = o.position.clone().set(x, y, z).applyMatrix4(o.matrixWorld).project(camera);
        if (v.z < -1 || v.z > 1) return; projected.push(v);
      }
      const x = Math.max(0, Math.floor((Math.min(...projected.map(v => v.x)) + 1) * width / 2));
      const y = Math.max(0, Math.floor((Math.min(...projected.map(v => v.y)) + 1) * height / 2));
      const right = Math.min(width, Math.ceil((Math.max(...projected.map(v => v.x)) + 1) * width / 2));
      const top = Math.min(height, Math.ceil((Math.max(...projected.map(v => v.y)) + 1) * height / 2));
      const area = (right - x) * (top - y);
      if (right <= x || top <= y || area < 100 || area > width * height * .8) return;
      if (o.name === 'residence-tv') found.push({ category: 'unlit-tv-interior', object: o.id, name: o.name, material: material?.name, boundsBottomUp: [x + Math.floor((right-x)*.25), y + Math.floor((top-y)*.25), Math.floor((right-x)*.5), Math.floor((top-y)*.5)], area: area*.25, expectedRGB: [17,23,27] });
      found.push({ category, object: o.id, name: o.name, parent: o.parent?.name, material: material?.name, boundsBottomUp: [x, y, right - x, top - y], area });
    });
    // Up to three large representatives of each material class. These are
    // projected boxes, not segmentation masks; occlusion is assessed visually.
    const counts = new Map(); return found.sort((a, b) => b.area - a.area).filter(roi => {
      const count = counts.get(roi.category) ?? 0; counts.set(roi.category, count + 1); return count < 3;
    });
  }
  function save(key, capture, camera) {
    p.raw ??= {}; p.raw[key] = capture.pixels;
    p.images[key] = { ...capture, pixels: undefined, ...encode(capture.pixels, capture.width, capture.height),
      camera: { matrixWorld: camera.matrixWorld.toArray(), projection: camera.projectionMatrix.toArray(), layers: camera.layers.mask },
      regions: regions(camera, capture.width, capture.height) };
  }
  function observeCadenceDraw(renderer, camera, object, material) {
    const row=p.cadenceFrame;
    if(!row||material?.name!=='Optical silvered mirror'||!renderer.xr.enabled||!renderer.xr.isPresenting||!renderer.getRenderTarget()?.isXRRenderTarget)return;
    const eye=renderer.xr.getCamera().cameras.indexOf(camera);
    if(eye<0||row.samples[eye])return;
    const gl=renderer.getContext(),program=gl.getParameter(gl.CURRENT_PROGRAM),uniforms=renderer.properties.get(material).uniforms;
    if(!program||!uniforms)return;
    const gpu=name=>{const location=gl.getUniformLocation(program,name);if(location===null)return null;const value=gl.getUniform(program,location);return ArrayBuffer.isView(value)?Array.from(value):value;};
    const delta=(actual,expected)=>actual?Math.max(...actual.map((value,index)=>Math.abs(value-Math.fround(expected[index])))):null;
    const gpuView=gpu('viewMatrix'),gpuProjection=gpu('projectionMatrix'),gpuModelView=gpu('modelViewMatrix');
    const texture=uniforms.mirrorImage?.value,unit=gpu('mirrorImage');let bound=false;
    if(texture?.isTexture&&Number.isInteger(unit)){const prior=gl.getParameter(gl.ACTIVE_TEXTURE);gl.activeTexture(gl.TEXTURE0+unit);try{bound=gl.getParameter(gl.TEXTURE_BINDING_2D)===renderer.properties.get(texture).__webglTexture;}finally{gl.activeTexture(prior);}}
    row.samples[eye]={eye,material:material.name,textureId:texture?.id,textureSize:[texture?.image?.width,texture?.image?.height],unit,bound,
      active:gpu('mirrorVisible'),lookup:gpu('mirrorMatrix'),gpuView,gpuProjection,gpuModelView,
      gpuViewDelta:delta(gpuView,camera.matrixWorldInverse.elements),gpuProjectionDelta:delta(gpuProjection,camera.projectionMatrix.elements),
      gpuModelViewDelta:delta(gpuModelView,object.modelViewMatrix.elements),world:camera.matrixWorld.toArray(),projection:camera.projectionMatrix.toArray()};
  }
  function finishCadenceFrame(renderer) {
    const row=p.cadenceFrame;if(!row)return;
    const eyes=renderer.xr.getCamera().cameras,frame=renderer.xr.getFrame(),pose=frame.getViewerPose(renderer.xr.getReferenceSpace());
    row.targetBinds=[...row.targetBinds.entries()].map(([textureId,at])=>({textureId,at}));
    row.expectedInputEyes=pose.views.map(view=>p.app.xr.rig.matrixWorld.clone().multiply(eyes[0].matrix.clone().fromArray(view.transform.matrix)).toArray());
    p.cadenceHistory??={};
    row.samples=row.samples.map((sample,eye)=>{
      if(!sample)return null;
      const write=row.targetBinds.find(entry=>entry.textureId===sample.textureId);
      if(write)p.cadenceHistory[eye]={frame:row.frame,at:write.at,world:sample.world.slice(),lookup:sample.lookup?.slice(),textureId:sample.textureId};
      const previous=p.cadenceHistory[eye];
      return {...sample,inputWorldDelta:Math.max(...sample.world.map((value,index)=>Math.abs(value-row.expectedInputEyes[eye][index]))),
        refreshed:Boolean(write),storedCapture:previous?{...previous,ageAtDrawMs:performance.now()-previous.at}:null};
    });
    row.endedAt=performance.now();row.scope='Observational GL probes; cadence timing is described, not a performance sample';
    row.endpointReadback=p.cadenceSnapshotLabels.has(row.label);
    if(row.endpointReadback){
      const target=renderer.getRenderTarget(),texture=layerType==='projection'?renderer.properties.get(target.texture).__webglTexture:null;
      const baseFramebuffer=layerType==='base'?window.xrFixture.layer.framebuffer:null;
      eyes.forEach((eye,index)=>{const [x,y,width,height]=eye.viewport.toArray();save(`cadence-${row.label}-eye-${index}`,read(renderer,x,y,width,height,texture,baseFramebuffer),eye);});
    }
    p.cadenceRows.push(row);p.cadenceFrame=undefined;
  }
  window.lightParityHook = app => {
    if (p.ready) return;
    p.ready = true; p.app = app; p.renderer = app.renderer; p.world = app.world; p.scene = app.world.scene;
    const r = p.renderer, render = r.render, setTarget=r.setRenderTarget;
    r.setRenderTarget=function(target,...args){if(p.cadenceFrame&&target&&!target.isXRRenderTarget)p.cadenceFrame.targetBinds.set(target.texture.id,performance.now());if(target&&!target.isXRRenderTarget)p.offscreenTargets[`${p.currentPhase}:${target.texture.id}`]={phase:p.currentPhase,textureId:target.texture.id,width:target.width,height:target.height,samples:target.samples,type:target.texture.type,colorSpace:target.texture.colorSpace};return setTarget.call(this,target,...args);};
    p.scene.traverse(object=>{if(!object.isMesh)return;const after=object.onAfterRender;object.onAfterRender=function(renderer,scene,camera,geometry,material,...rest){after.call(this,renderer,scene,camera,geometry,material,...rest);
      observeCadenceDraw(renderer,camera,this,material);
      if(!(p.requestXR||p.capturingOracle)||!(renderer.getRenderTarget()===null||renderer.getRenderTarget()?.isXRRenderTarget))return;
      const uniforms=material?.isShaderMaterial?material.uniforms:renderer.properties.get(material).uniforms; if(!uniforms)return;
      const names=Object.keys(uniforms).filter(key=>/^(uLiveReflection|uWaterDetailLevel|tDiffuse|atriumMirror|sampledDepth|atriumCaptured|window(South|East|Bedroom)Visible|mirrorVisible|floorVisible|residenceNearAO|.*(Image|Matrix|Projection))$/.test(key));
      if(!names.length)return;const eye=renderer.xr.isPresenting?renderer.xr.getCamera().cameras.indexOf(camera):-1,key=`${p.currentPhase}:${eye}:${object.id}:${material.id}`;if(p.drawUniforms[key])return;
      const gl=renderer.getContext(),program=gl.getParameter(gl.CURRENT_PROGRAM),values={},bindings={};if(!program)return;
      for(const name of names){const location=gl.getUniformLocation(program,name);if(location===null)continue;const value=gl.getUniform(program,location);values[name]=ArrayBuffer.isView(value)?Array.from(value):value;
        const texture=uniforms[name]?.value;if(texture?.isTexture&&Number.isInteger(value)){const prior=gl.getParameter(gl.ACTIVE_TEXTURE);gl.activeTexture(gl.TEXTURE0+value);try{const allocated=renderer.properties.get(texture).__webglTexture;bindings[name]={unit:value,textureId:texture.id,colorSpace:texture.colorSpace,width:texture.image?.width,height:texture.image?.height,bound:Boolean(allocated)&&gl.getParameter(gl.TEXTURE_BINDING_2D)===allocated};}finally{gl.activeTexture(prior);}}
      }
      p.drawUniforms[key]={object:object.id,name:object.name,material:material.name,eye,phase:p.currentPhase,values,bindings};};});
    r.render = function(scene, camera) {
      const main = scene === p.scene && (!this.getRenderTarget() || this.getRenderTarget().isXRRenderTarget);
      if (!main || p.inRender) {if(p.cadenceFrame&&scene===p.scene&&this.xr.isPresenting&&!this.xr.enabled&&this.getRenderTarget()&&!this.getRenderTarget().isXRRenderTarget)p.cadenceFrame.worldCaptures++;return render.call(this, scene, camera);}
      p.inRender = true; const captureXR = p.requestXR && this.xr.isPresenting && this.xr.enabled;
      if(captureXR)p.currentPhase='xr';
      if(p.cadenceActive&&this.xr.isPresenting&&this.xr.enabled){p.cadenceFrame={frame:window.xrFixture.frames+1,label:p.cadenceLabel,at:performance.now(),head:{...window.xrFixture.head},worldSeconds:p.freezeTime,samples:[],targetBinds:new Map(),worldCaptures:0};}
      const presentation = [app.xr.rig, ...(app.xr.menu?.elements ?? [])];
      const presentationVisibility = presentation.map(object => object.visible);
      try {
        if (captureXR || p.capturingOracle || p.cadenceActive) { guard(); for (const object of presentation) object.visible = false; }
        const result = render.call(this, scene, camera);
        p.frame++;
        if(p.cadenceFrame)finishCadenceFrame(this);
        if (p.requestDesktop && !this.xr.isPresenting) {
          guard(); p.states.desktop = inventory(this); const gl = this.getContext();
          save('desktop-regular', read(this, 0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight), camera); p.requestDesktop = false;
        }
        if (captureXR) {
          p.states.xr = inventory(this);
          const target = this.getRenderTarget();
          if (!target?.isXRRenderTarget) throw Error('Production render did not use the XR target');
          const texture = layerType === 'projection' ? this.properties.get(target.texture).__webglTexture : null;
          if (layerType === 'projection' && !texture) throw Error('Resolved projection texture missing');
          const gl = this.getContext(), layer = window.xrFixture.layer;
          const baseFramebuffer = layerType === 'base' ? layer.framebuffer : null;
          p.states.xr.captureProvenance = { layerType, baseFramebufferIsNull: baseFramebuffer === null, syntheticBaseUsesDefault: layerType === 'base' && layer.framebuffer === null, mainIsXRRenderTarget: target.isXRRenderTarget, boundReadMatchesBase: layerType === 'base' ? gl.getParameter(gl.READ_FRAMEBUFFER_BINDING) === baseFramebuffer : null };
          p.eyeCameras = this.xr.getCamera().cameras.map(eye => eye.clone());
          p.commonViewer = app.xr.pose.clone();
          this.xr.getCamera().cameras.forEach((eye, index) => {
            const [x,y,width,height] = eye.viewport.toArray();
            if (width !== eyeSize || height !== eyeSize) throw Error('Unexpected actual eye dimensions');
            save(`xr-eye-${index}`, read(this, x, y, width, height, texture, baseFramebuffer), p.eyeCameras[index]);
          });
          p.requestXR = false; p.xrCaptured = true;
        }
        return result;
      } finally { presentation.forEach((object,index) => { object.visible = presentationVisibility[index]; }); p.inRender = false; }
    };
    p.runCadence = async () => {
      guard();const f=window.xrFixture,base={...f.head};p.cadenceRows=[];p.cadenceSnapshotLabels=new Set(['micro-0','micro-15','micro-39','jump','snap']);
      p.cadenceParameters={microFrames:40,xAmplitudeMetres:.015,yAmplitudeMetres:.006,yawAmplitudeRadians:.008,pitchAmplitudeRadians:.004,
        xFrequencyPerFrame:.17,yFrequencyPerFrame:.23,yawFrequencyPerFrame:.11,pitchFrequencyPerFrame:.19,jumpMetres:.30,snapRadians:.35,worldSeconds:42,
        timestampScope:'CPU render-target bind timestamps; not GPU completion timestamps',baseHead:base};
      p.cadenceActive=true;
      try{
        for(let index=0;index<40;index++){p.cadenceLabel=`micro-${index}`;await f.mutate({head:{x:base.x+.015*Math.sin(index*.17),y:base.y+.006*Math.sin(index*.23),yaw:base.yaw+.008*Math.sin(index*.11),pitch:base.pitch+.004*Math.sin(index*.19)},frames:1});}
        p.cadenceLabel='restore-before-jump';await f.mutate({head:base,frames:1});
        p.cadenceLabel='jump';await f.mutate({head:{...base,x:base.x+.30},frames:1});
        p.cadenceLabel='snap';await f.mutate({head:{...base,x:base.x+.30,yaw:base.yaw+.35},frames:1});
      }finally{p.cadenceActive=false;p.cadenceFrame=undefined;await f.mutate({head:base,frames:4});}
    };
    p.captureOracles = () => {
      guard(); if (r.xr.isPresenting) throw Error('Ordinary oracle requires ended XR session');
      r.setAnimationLoop(null); r.setPixelRatio(1); r.setSize(eyeSize * 2, eyeSize, false); r.setRenderTarget(null);
      const presentation = [p.app.xr.rig, ...(p.app.xr.menu?.elements ?? [])], visible = presentation.map(o=>o.visible);
      for(const object of presentation) object.visible=false;
      p.capturingOracle = true;
      try { for (const [index, eye] of p.eyeCameras.entries()) {
        // Reflector clones this camera and updates the clone's reflected transform.
        // Keep normal production auto-update semantics so that clone can move.
        eye.matrixWorld.decompose(eye.position,eye.quaternion,eye.scale);
        eye.matrixAutoUpdate = true; eye.matrixWorldAutoUpdate = true; eye.updateMatrixWorld(true);
        p.currentPhase=`desktop-eye-${index}`;
        const [x,y,width,height] = p.images[`xr-eye-${index}`].viewport;
        eye.viewport = undefined; r.setViewport(x,y,width,height); r.setScissor(x,y,width,height); r.setScissorTest(true);
        if(index===1&&primeRightProjection){
          const exact=eye.projectionMatrix.clone();eye.projectionMatrix.elements[0]*=1.01;eye.projectionMatrixInverse.copy(eye.projectionMatrix).invert();
          const warm=eye.projectionMatrix.toArray();p.currentPhase='desktop-eye-1-projection-prime';
          p.world.update(p.freezeTime,p.commonViewer);p.world.prepareRender?.(r,eye);r.render(p.scene,eye);
          eye.projectionMatrix.copy(exact);eye.projectionMatrixInverse.copy(exact).invert();p.currentPhase='desktop-eye-1';
          p.projectionPrimeRecord={factor:1.01,warmProjection:warm,restoredProjection:exact.toArray(),worldSeconds:p.freezeTime,scope:'Ordinary projection transition triggers production capture refresh; no cache flags or methods changed'};
        }
        const trace = label => (p.cameraTrace ??= []).push({eye:index,label,world:eye.matrixWorld.toArray(),projection:eye.projectionMatrix.toArray(),position:eye.position.toArray()});
        trace('before-update'); p.world.update(p.freezeTime, p.commonViewer); trace('after-common-viewer-update');
        p.world.prepareRender?.(r, eye); trace('after-prepare'); r.render(p.scene, eye); trace('after-draw');
        save(`desktop-eye-${index}`, read(r, x, y, width, height), eye);
        try {p.states[`desktop-eye-${index}`] = inventory(r);}catch(error){p.inventoryFailure={eye:index,step:p.inventoryStep,object:p.inventoryObject,property:p.inventoryProperty,name:error.name};throw Error('ORACLE_INVENTORY_FAILED');}
      } } finally { p.capturingOracle = false; presentation.forEach((o,i)=>{o.visible=visible[i];}); }
    };
  };
}

function compare(a, b, bounds, width) {
  const [x, y, w, h] = bounds; let abs = 0, squared = 0, changed = 0, lumA = 0, lumB = 0, edgeA = 0, edgeB = 0;
  const channelA = [0, 0, 0], channelB = [0, 0, 0], deltaChannels = [[], [], []], valuesA = [[], [], []], valuesB = [[], [], []];
  const luminance = (pixels, offset) => .2126 * pixels[offset] + .7152 * pixels[offset + 1] + .0722 * pixels[offset + 2];
  for (let row = y; row < y + h; row++) for (let col = x; col < x + w; col++) {
    const offset = (row * width + col) * 4; let max = 0;
    for (let c = 0; c < 3; c++) { const d = Math.abs(a[offset + c] - b[offset + c]); abs += d; squared += d * d; max = Math.max(max, d); channelA[c] += a[offset + c]; channelB[c] += b[offset + c]; deltaChannels[c].push(d); valuesA[c].push(a[offset+c]); valuesB[c].push(b[offset+c]); }
    if (max > 8) changed++;
    lumA += luminance(a, offset); lumB += luminance(b, offset);
    if (col + 1 < x + w) { edgeA += Math.abs(luminance(a, offset + 4) - luminance(a, offset)); edgeB += Math.abs(luminance(b, offset + 4) - luminance(b, offset)); }
  }
  const alphaA=[],alphaB=[]; for(let row=y;row<y+h;row++)for(let col=x;col<x+w;col++){const offset=(row*width+col)*4+3;alphaA.push(a[offset]);alphaB.push(b[offset]);}
  const n = w * h;
  const quantile = (values, fraction) => values.sort((a,b)=>a-b)[Math.min(values.length-1,Math.floor(values.length*fraction))];
  return { pixels: n, alpha: {xr:{min:quantile(alphaA,0),median:quantile(alphaA,.5),max:alphaA.at(-1),fractionBelow255:alphaA.filter(v=>v<255).length/n},desktop:{min:quantile(alphaB,0),median:quantile(alphaB,.5),max:alphaB.at(-1),fractionBelow255:alphaB.filter(v=>v<255).length/n}}, perChannel: deltaChannels.map((d,c) => ({ medianAbs: quantile(d,.5), p95Abs: quantile(d,.95), maxAbs: d.at(-1), medianXR: quantile(valuesA[c],.5), minXR: valuesA[c][0], maxXR: valuesA[c].at(-1), medianDesktop: quantile(valuesB[c],.5), minDesktop: valuesB[c][0], maxDesktop: valuesB[c].at(-1), meanAbs: d.reduce((a,b)=>a+b,0)/n, fractionDeltaOver8: d.filter(v=>v>8).length/n })), meanAbsoluteRGB: abs / (3 * n), rmseRGB: Math.sqrt(squared / (3 * n)), fractionMaxChannelDeltaOver8: changed / n,
    meanDisplayLumaXR: lumA / n, meanDisplayLumaDesktop: lumB / n, meanRGBXR: channelA.map(v => v / n), meanRGBDesktop: channelB.map(v => v / n),
    meanHorizontalDisplayLumaEdgeXR: edgeA / n, meanHorizontalDisplayLumaEdgeDesktop: edgeB / n };
}

let server, browser;
const results = [], bundles = [];
const sourceFiles = ['scripts/xr-light-parity.browser.test.mjs', 'scripts/app-observation.mjs', 'scripts/simulated-xr.mjs', 'package-lock.json'];
const sourceHashes = Object.fromEntries(await Promise.all(sourceFiles.map(async path => [path, hash(await readFile(resolve(path)))])));
const visualDataset = new Map(), pendingResponses = new Set();
await mkdir(output, { recursive: true });
try {
  server = await preview({ root:buildRoot, logLevel: 'silent', preview: { host: '127.0.0.1', port: 0 } });
  browser = await chromium.launch({ headless: true, args: ['--enable-gpu', '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
    ...(layerType === 'base' ? ['--disable-blink-features=WebXRLayers,WebXRLayersCommon,WebXRGPUBinding'] : [])] });
  for (const scenario of scenarios) {
    const page = await browser.newPage({ viewport: { width: 960, height: 640 } }); page.setDefaultTimeout(90_000);
    const errors = []; page.on('pageerror', () => errors.push('PAGE_ERROR'));
    page.on('response', response => {
      const url = new URL(response.url());
      if (url.hostname !== '127.0.0.1' || !/\.(js|json|png|jpe?g|webp|ktx2?|glb|gltf|woff2?)$/.test(url.pathname)) return;
      const task = response.body().then(body => visualDataset.set(url.pathname,{bytes:body.length,sha256:hash(body)})).catch(() => visualDataset.set(url.pathname,{error:'DATASET_HASH_FAILED'}));
      pendingResponses.add(task); task.finally(() => pendingResponses.delete(task));
    });
    let stage = 'load';
    try {
      await page.addInitScript(installSimulatedXR, { layerType, eyeWidth: eyeSize, eyeHeight: eyeSize, reuseAnimationFrame: true, sources: [] });
      await page.addInitScript(instrument, { layerType, eyeSize, primeRightProjection, cadenceProbe });
      await page.route(appBundle, async route => {
        const response = await route.fetch(), source = await response.text(), marker = prepareRender, update = 'this.world.update(this.elapsed,';
        assert.equal(source.split(marker).length, 2, 'APP_OBSERVATION_MARKER_MISMATCH');
        assert.equal(source.split(update).length, 2, 'APP_OBSERVATION_UPDATE_MISMATCH');
        const body = source.replace(marker, 'window.lightParityHook?.(this),' + marker)
          .replace(update, 'this.world.update((window.lightParity?.freezeTime??this.elapsed),');
        bundles.push({ path: new URL(route.request().url()).pathname, originalSha256: hash(source), observedSha256: hash(body) });
        await route.fulfill({ response, body });
      });
      await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/?vr=pc&renderer=webgl&world=${scenario.world}&place=${scenario.place}&time=${scenario.time}`, { waitUntil: 'commit' });
      await page.waitForFunction(() => window.lightParity?.ready);
      await setQuality(page, 'light');
      await page.evaluate(() => { window.lightParity.requestDesktop = true; });
      await page.waitForFunction(() => Boolean(window.lightParity.images['desktop-regular']));
      stage = 'xr-entry';
      const shell = await openView(page, 'preferences.xr'), button = uiControl(shell, 'xr.session.entry');
      await page.waitForFunction(() => { const entry = document.querySelector('[data-ui-control="xr.session.entry"]'); return entry && !entry.disabled; });
      await button.click();
      if (await page.evaluate(() => window.xrFixture.requests) === 0) {
        await page.waitForFunction(() => { const entry = document.querySelector('[data-ui-control="xr.session.entry"]'); return entry && !entry.disabled && !entry.textContent.includes('描画準備をやり直す'); });
        await button.click();
      }
      await page.waitForFunction(() => window.lightParity.renderer.xr.isPresenting && window.xrFixture.frames > 3);
      await closeWorkspace(page);
      let targetPose = scenario.pose;
      if (scenario.mirror) targetPose = await page.evaluate(() => { let mirror; window.lightParity.scene.traverse(o=>{if(o.isMesh&&o.material?.name==='Optical silvered mirror')mirror=o;}); if(!mirror) throw Error('Mirror target missing'); mirror.geometry.computeBoundingBox();const box=mirror.geometry.boundingBox.clone().applyMatrix4(mirror.matrixWorld),center=box.getCenter(mirror.position.clone()),east=box.max.x-box.min.x<box.max.z-box.min.z;return {x:center.x+(east?1:0),y:1.65,z:center.z+(east?0:1),yaw:east?Math.PI/2:0,pitch:-.05}; });
      if (targetPose) await page.evaluate(async target => {const f=window.xrFixture,eyes=Object.values(f.eyePoses),h=f.head;const center=['x','y','z'].map(axis=>eyes.reduce((sum,eye)=>sum+eye[axis],0)/eyes.length),yaw=eyes[0].yaw-h.yaw,c=Math.cos(yaw),s=Math.sin(yaw);const origin=[center[0]-(c*h.x+s*h.z),center[1]-h.y,center[2]-(-s*h.x+c*h.z)],d=[target.x-origin[0],target.y-origin[1],target.z-origin[2]];await f.mutate({head:{x:c*d[0]-s*d[2],y:d[1],z:s*d[0]+c*d[2],yaw:target.yaw-yaw,pitch:target.pitch},frames:3});},targetPose);
      stage = 'xr-readback';
      await page.evaluate(async () => { const p = window.lightParity; p.app.xr.closeMenu(); await window.xrFixture.mutate({ frames: 3 }); p.requestXR = true; });
      await page.waitForFunction(() => window.lightParity.xrCaptured);
      if(cadenceProbe){stage='cadence-functional';await page.evaluate(()=>window.lightParity.runCadence());}
      stage = 'ordinary-eye-oracle';
      await page.evaluate(async () => { const p = window.lightParity; await window.xrFixture.session.end(); p.captureOracles(); });
      stage='export-metadata';
      const result = await page.evaluate(() => { const p=window.lightParity; return {cadenceRows:p.cadenceRows??null,cadenceParameters:p.cadenceParameters??null,cameraTrace:p.cameraTrace,projectionPrimeRecord:p.projectionPrimeRecord??null,offscreenTargets:p.offscreenTargets,drawUniforms:p.drawUniforms,exclusions:p.exclusions,frame:p.frame,fixture:{frames:window.xrFixture.frames,xrDraws:window.xrFixture.xrDraws,foveation:window.xrFixture.layer.fixedFoveation,scaleFactor:window.xrFixture.scaleFactor}}; });
      result.images={};result.states={};
      for(const key of await page.evaluate(()=>Object.keys(window.lightParity.images))){stage=`export-image-${key}`;result.images[key]=await page.evaluate(key=>window.lightParity.images[key],key);}
      for(const key of await page.evaluate(()=>Object.keys(window.lightParity.states))){stage=`export-state-${key}`;result.states[key]=await page.evaluate(key=>window.lightParity.states[key],key);}
      stage='compare';
      if(cadenceProbe){
        const rows=result.cadenceRows??[],micro=rows.filter(row=>row.label.startsWith('micro-'));
        const samples=rows.flatMap(row=>row.samples??[]).filter(Boolean);
        const coherent=sample=>sample.refreshed||!sample.storedCapture||sample.lookup.every((value,index)=>value===sample.storedCapture.lookup[index]);
        const events=['jump','snap'].map(label=>{const row=rows.find(row=>row.label===label);return {label,frame:row?.frame,eyes:row?.samples?.map(sample=>({eye:sample.eye,refreshed:sample.refreshed,bound:sample.bound,active:sample.active,inputWorldDelta:sample.inputWorldDelta,textureId:sample.textureId}))??[]};});
        result.cadenceSummary={frames:rows.length,microFrames:micro.length,microCaptureFrames:micro.filter(row=>row.samples?.some(sample=>sample?.refreshed)).length,
          microWorldCaptures:micro.reduce((sum,row)=>sum+row.worldCaptures,0),pairedRefresh:rows.every(row=>row.samples?.length===2&&row.samples[0]?.refreshed===row.samples[1]?.refreshed),
          heldMovingViewFrames:micro.filter(row=>row.samples?.every(sample=>sample&&!sample.refreshed&&sample.storedCapture&&sample.world.some((value,index)=>Math.abs(value-sample.storedCapture.world[index])>1e-9))).length,
          maxInputWorldDelta:Math.max(...samples.map(sample=>sample.inputWorldDelta)),maxGPUViewDelta:Math.max(...samples.map(sample=>sample.gpuViewDelta??0)),
          maxGPUProjectionDelta:Math.max(...samples.map(sample=>sample.gpuProjectionDelta??0)),maxGPUModelViewDelta:Math.max(...samples.map(sample=>sample.gpuModelViewDelta??0)),
          cachedLookupCoherent:samples.every(coherent),allSamplersBound:samples.every(sample=>sample.bound&&sample.active===1),events,
          timestampScope:'CPU target-bind times describe observed capture writes; not GPU completion or an exact source-clock interval. Endpoint readbacks can affect pacing.',
          performanceScope:'Functional observations only; paired performance uses the separate unchanged timing harness'};
        assert.equal(micro.length,40,'Functional micro-head sequence frame count');
        assert.ok(rows.every(row=>row.samples?.length===2&&row.samples.every(Boolean)),'Both actual eye draws observed');
        assert.ok(result.cadenceSummary.maxInputWorldDelta<=1e-10&&result.cadenceSummary.maxGPUProjectionDelta===0,'Current head/projection reaches actual main-eye draw');
        assert.ok(result.cadenceSummary.maxGPUViewDelta<=1e-5&&result.cadenceSummary.maxGPUModelViewDelta<=1e-5,'Actual GPU view uniforms match current eye');
        assert.ok(result.cadenceSummary.cachedLookupCoherent&&result.cadenceSummary.allSamplersBound,'Cached image and lookup remain coupled');
        assert.ok(events.every(event=>event.eyes.length===2&&event.eyes.every(eye=>eye.refreshed&&eye.bound&&eye.active===1)),'Abrupt jump and snap refresh both actual eyes');
      }
      const comparisons = [];
      for (let eye = 0; eye < 2; eye++) {
        const xr = result.images[`xr-eye-${eye}`], desktop = result.images[`desktop-eye-${eye}`];
        const delta = xr.camera.matrixWorld.map((value,index)=>Math.abs(value-desktop.camera.matrixWorld[index]));
        const basis=[0,1,2,4,5,6,8,9,10], translation=[12,13,14], homogeneous=[3,7,11,15];
        const trace=result.cameraTrace.filter(row=>row.eye===eye), initial=trace[0];
        const laterWorldDelta=Math.max(...trace.flatMap(row=>row.world.map((value,index)=>Math.abs(value-initial.world[index]))));
        const laterProjectionDelta=Math.max(...trace.flatMap(row=>row.projection.map((value,index)=>Math.abs(value-initial.projection[index]))));
        const cameraDelta={world:Math.max(...delta),rotation:Math.max(...basis.map(index=>delta[index])),translation:Math.max(...translation.map(index=>delta[index])),
          homogeneous:Math.max(...homogeneous.map(index=>delta[index])),projection:Math.max(...xr.camera.projection.map((value,index)=>Math.abs(value-desktop.camera.projection[index]))),
          laterWorldDelta,laterProjectionDelta,rotationComponents:basis.map(index=>({index,xr:xr.camera.matrixWorld[index],ordinary:desktop.camera.matrixWorld[index],delta:delta[index]}))};
        const focalPixels=Math.max(Math.abs(xr.camera.projection[0]),Math.abs(xr.camera.projection[5]))*eyeSize/2;
        cameraDelta.firstOrderCentralRayPixelBound=focalPixels*Math.sqrt(basis.reduce((sum,index)=>sum+delta[index]**2,0));
        cameraDelta.toleranceCentralRayPixelBound=focalPixels*3*2e-7;
        assert.ok(cameraDelta.rotation<=2e-7 && cameraDelta.translation<=1e-10 && cameraDelta.homogeneous===0 && cameraDelta.projection===0
          &&laterWorldDelta<=1e-10&&laterProjectionDelta===0,'Camera equivalence gate');
        const a = Buffer.from(xr.rgbaBottomUpBase64, 'base64'), b = Buffer.from(desktop.rgbaBottomUpBase64, 'base64');
        if (scenario.id.startsWith('residence-media')) { const fixed=[['opaque-wall',[180,122,180,30]],['opaque-right-wall',[382,175,35,130]],['left-speaker',[23,246,24,180]],['right-speaker',[438,246,22,180]],['cabinet',[155,407,30,35]],['floor',[50,465,95,12]]]; for(const [name,[x,top,w,h]] of fixed) xr.regions.push({category:'visually-verified-opaque-interior',name,boundsBottomUp:[x,eyeSize-top-h,w,h],scope:'Fixed first-view interior region; no material coverage inference'}); }
        const tvRegions = xr.regions.filter(roi => roi.category === 'unlit-tv-interior');
        for (const roi of tvRegions) { const metric = compare(a,b,roi.boundsBottomUp,eyeSize); roi.expectedRGBMatched = roi.expectedRGB.every((value,c) => ['minXR','maxXR','minDesktop','maxDesktop'].every(key=>Math.abs(metric.perChannel[c][key]-value)<=1)); }
        comparisons.push({ eye, exactCamera: cameraDelta.world===0&&cameraDelta.projection===0, cameraDelta, cameraEquivalenceTolerance:{initialUnitBasis:2e-7,translation:1e-10,projection:0,homogeneous:0,laterWorld:1e-10,rationale:'Approximately two Float32 ULP around unit basis during initial XR-matrix to ordinary TRS normalization only'}, dimensions: [eyeSize, eyeSize], whole: compare(a, b, [0, 0, eyeSize, eyeSize], eyeSize),
          regions: xr.regions.map(roi => ({ ...roi, metrics: compare(a, b, roi.boundsBottomUp, eyeSize) })) });
      }
      for (const [key, image] of Object.entries(result.images)) {
        await writeFile(join(output, `${scenario.id}-${key}.png`), Buffer.from(image.png.split(',')[1], 'base64'));
        await writeFile(join(output, `${scenario.id}-${key}.rgba`), Buffer.from(image.rgbaBottomUpBase64, 'base64'));
        image.sha256 = hash(Buffer.from(image.rgbaBottomUpBase64, 'base64')); delete image.png; delete image.rgbaBottomUpBase64;
      }
      const fixedGates = comparisons.flatMap(c=>c.regions.filter(r=>r.maxAllowedChannelDelta!==undefined).map(r=>({eye:c.eye,name:r.name,pass:r.metrics.perChannel.every(channel=>channel.maxAbs<=r.maxAllowedChannelDelta)})));
      const record = { scenario, layerType, errors, fixedGates, ...result, comparisons, captureValid: errors.length === 0 && result.states.xr.quality === 'light' };
      await writeFile(join(output, `${scenario.id}.json`), JSON.stringify(record, null, 2));
      console.log(JSON.stringify({event:'scenario-captured',id:scenario.id,output,wholeMeanAbs:comparisons.map(c=>c.whole.meanAbsoluteRGB),tv:comparisons.map(c=>c.regions.filter(r=>r.expectedRGB).map(r=>r.expectedRGBMatched))}));
      results.push({ id: scenario.id, captureValid: record.captureValid, comparisons: comparisons.map(({ eye, whole }) => ({ eye, whole })) });
    } catch (error) {
      const failureClass = error.code === 'ERR_ASSERTION' ? 'COMPARISON_ASSERTION' : error.name === 'TimeoutError' ? 'OBSERVATION_TIMEOUT' : 'CAPTURE_RUNTIME';
      const diagnostic = await page.evaluate(() => ({ ready: window.lightParity?.ready, xrCaptured: window.lightParity?.xrCaptured, images: Object.keys(window.lightParity?.images ?? {}), requests: window.xrFixture?.requests, frames: window.xrFixture?.frames, presenting: window.lightParity?.renderer.xr.isPresenting, quality: window.lightParity?.app.quality,cadenceRows:window.lightParity?.cadenceRows,cadenceParameters:window.lightParity?.cadenceParameters, inventoryFailure:window.lightParity?.inventoryFailure, cameraTrace:window.lightParity?.cameraTrace,cameraDelta:[0,1].map(eye=>{const images=window.lightParity?.images,x=images?.[`xr-eye-${eye}`]?.camera,d=images?.[`desktop-eye-${eye}`]?.camera;return x&&d?{world:Math.max(...x.matrixWorld.map((v,i)=>Math.abs(v-d.matrixWorld[i]))),projection:Math.max(...x.projection.map((v,i)=>Math.abs(v-d.projection[i])))}:null}), menuOpen: window.lightParity?.app.xr.menuOpen, closedDialog: !document.querySelector('#exploration-ui-dialog')?.open })).catch(() => null);
      const partialImages=await page.evaluate(()=>window.lightParity?.images??{}).catch(()=>({}));
      for(const [key,image] of Object.entries(partialImages)){if(image.png)await writeFile(join(output,`${scenario.id}-partial-${key}.png`),Buffer.from(image.png.split(',')[1],'base64'));if(image.rgbaBottomUpBase64)await writeFile(join(output,`${scenario.id}-partial-${key}.rgba`),Buffer.from(image.rgbaBottomUpBase64,'base64'));}
      await writeFile(join(output, `${scenario.id}-diagnostic.json`), JSON.stringify({failureClass,errorName:['Error','TypeError','RangeError','TimeoutError','AssertionError'].includes(error.name)?error.name:'OTHER_ERROR',failureLocation:error.stack?.match(/xr-light-parity\.browser\.test\.mjs:(\d+):(\d+)/)?.slice(1),...diagnostic},null,2));
      results.push({ id: scenario.id, captureValid: false, stage, error: 'PARITY_CAPTURE_FAILED', errors });
      await writeFile(join(output, `${scenario.id}-failure.json`), JSON.stringify({ scenario, stage, error: 'PARITY_CAPTURE_FAILED', errors }, null, 2));
    } finally { await page.close(); }
  }
} catch {
  results.push({ id: 'runtime', captureValid: false, error: 'ISOLATED_RUNTIME_FAILED' });
} finally {
  await browser?.close(); await server?.close();
  await Promise.allSettled([...pendingResponses]);
  const dataset = Object.fromEntries([...visualDataset.entries()].sort(([a],[b])=>a.localeCompare(b)));
  const datasetSha256 = hash(JSON.stringify(dataset));
  const manifest = { started: stamp, label, layerType, sourceBuildCommit, buildRoot, buildProvenance:'Actual served original bundle hashes are authoritative; working source may advance while dist remains frozen', conditions: { quality: 'light', worldElapsedSeconds: 42, eyeSize, primeRightProjection, cadenceProbe,
    ordinary: 'Production default framebuffer; regular desktop plus exact actual-eye camera oracle after XR end', xr: 'Production resolved actual XR base/projection colorbuffer',
    outputTransform: 'No diagnostic gamma, linear target conversion, or product shader changes',
    limitations: ['Synthetic XR poses/layer; foveation setter is inert in fixture', 'No native HMD compositor, optics, physical tracking or headset performance claim',
      'Projected material ROIs are bounding boxes and can contain occlusion; they do not establish visible material coverage', 'Actual XR matrices retained; ordinary unparented TRS normalization permits at most2e-7 initial unit-basis roundoff, translation1e-10, exactprojection/homogeneous; later posemutation remains limited1e-10'] }, sourceHashes, datasetSha256, dataset, bundles, results };
  await writeFile(join(output, 'manifest.json'), JSON.stringify(manifest, null, 2));
  console.log(JSON.stringify({output,results:results.map(r=>({id:r.id,captureValid:r.captureValid,stage:r.stage,wholeMeanAbs:r.comparisons?.map(c=>c.whole.meanAbsoluteRGB)}))}));
  if (results.some(result => !result.captureValid)) process.exitCode = 1;
}
