import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { after, before, test } from 'node:test';
import { chromium } from './isolated-chromium.mjs';
import { createServer } from 'vite';

const evidence = resolve(process.env.SHADER_PREPARATION_ARTIFACT_DIR
  || 'node_modules/.cache/lumen-local-setup/vr-usability/scene-shader-preparation-browser');
let server, browser, origin;
before(async () => {
  await mkdir(evidence, { recursive: true });
  server = await createServer({ configFile: false, logLevel: 'silent', appType: 'custom',
    cacheDir: join(evidence, '.vite'), optimizeDeps: { noDiscovery: true, include: [] },
    server: { host: '127.0.0.1', port: 0 }, plugins: [{ name: 'shader-preparation-direct-fixture',
      resolveId(id) { if (id === '/__shader-preparation.js') return '\0shader-preparation-direct-fixture'; },
      load(id) { if (id === '\0shader-preparation-direct-fixture') return "export * from 'three'; export { SceneShaderPreparation } from '/src/coast/SceneShaderPreparation.ts'; export { saveRendererCaptureState, restoreRendererCaptureState } from '/src/coast/world/PlanarReflectionPass.ts';"; },
    }] });
  server.middlewares.use('/__shader-preparation.html', (_request, response) => {
    response.setHeader('Content-Type', 'text/html');
    response.end('<!doctype html><title>Scene program preparation fixture</title><link rel="icon" href="data:,">');
  });
  await server.listen(); origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = await chromium.launch({ channel: process.env.COAST_CHROME_CHANNEL || 'chrome', args: [
    ...(process.env.XR_BROWSER_GPU === 'native' ? ['--enable-gpu'] : ['--enable-unsafe-swiftshader']),
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
  ] });
});
after(async () => { try { await browser?.close(); } finally { await server?.close(); } });

for (const targetKind of ['default', 'xr-like']) test(`real Three whole-scene versus bounded submissions preserve ${targetKind} programs and pixels`, { timeout: 45_000 }, async () => {
  const page = await browser.newPage(), errors = [];
  page.on('pageerror', () => errors.push('PAGE_ERROR'));
  page.on('console', message => { if (message.type() === 'error') errors.push('CONSOLE_ERROR'); });
  try {
    await page.goto(`${origin}/__shader-preparation.html`);
    const result = await page.evaluate(async targetKind => {
      const T = await import('/__shader-preparation.js');
      const tick = () => new Promise(resolve => requestAnimationFrame(resolve));
      const hash = async text => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))]
        .map(byte => byte.toString(16).padStart(2, '0')).join('');
      const encode = bytes => { let text = ''; for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192)); return btoa(text); };
      function makeScene() {
        const scene = new T.Scene(); scene.background = new T.Color(.047, .063, .089); scene.fog = new T.FogExp2(0x738196, .025);
        const sun = new T.DirectionalLight(0xffe5c7, 2.1); sun.position.set(3, 6, 4); sun.castShadow = true;
        sun.shadow.mapSize.set(64, 64); sun.shadow.camera.left = sun.shadow.camera.bottom = -6;
        sun.shadow.camera.right = sun.shadow.camera.top = 6; scene.add(sun, new T.AmbientLight(0x788ba1, .7));
        const hidden = new T.Group(); hidden.visible = false; hidden.add(new T.PointLight(0xff0000, 50)); scene.add(hidden);
        const geometry = new T.BoxGeometry(.42, .42, .42), flat = new T.PlaneGeometry(.48, .48);
        const solid = new T.MeshStandardMaterial({ color: 0xc6aa7f, roughness: .63 });
        const double = new T.MeshStandardMaterial({ color: 0x55aabb, transparent: true, opacity: .61, side: T.DoubleSide });
        solid.onBeforeCompile = shader => { shader.uniforms.uFixtureTint = { value: new T.Color(.93, .97, 1) };
          shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nuniform vec3 uFixtureTint;')
            .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb *= uFixtureTint;'); };
        solid.customProgramCacheKey = () => 'fixture-tint-v1';
        const parent = new T.Mesh(geometry, solid); parent.position.set(-2, 0, 0); parent.castShadow = parent.receiveShadow = true;
        const child = new T.Mesh(flat, double); child.position.set(0, .55, .2); parent.add(child); scene.add(parent);
        for (let i = 0; i < (targetKind === 'xr-like' ? 521 : 71); i++) {
          const mesh = new T.Mesh(i % 3 === 0 ? flat : geometry, i % 3 === 0 ? double : solid);
          mesh.position.set((i % 12) * .47 - 2.6, Math.floor(i / 12) * .47 - 1.3, -.4 - (i % 2) * .3);
          mesh.castShadow = mesh.receiveShadow = true; scene.add(mesh);
        }
        const instances = new T.InstancedMesh(geometry, solid, 3), matrix = new T.Matrix4();
        for (let i = 0; i < 3; i++) { instances.setMatrixAt(i, matrix.makeTranslation(-.7 + i * .6, 2, 0)); instances.setColorAt(i, new T.Color(.6 + i * .15, .8, .9)); }
        instances.castShadow = instances.receiveShadow = true; scene.add(instances);
        const pointsGeometry = new T.BufferGeometry().setAttribute('position', new T.Float32BufferAttribute([-.8, 2.5, 0, .8, 2.5, 0], 3));
        scene.add(new T.Points(pointsGeometry, new T.PointsMaterial({ color: 0xff7755, size: .14 })));
        const lineGeometry = new T.BufferGeometry().setFromPoints([new T.Vector3(-2, -1.8, 0), new T.Vector3(2, -1.8, 0)]);
        scene.add(new T.Line(lineGeometry, new T.LineBasicMaterial({ color: 0x55dd77 })));
        const sprite = new T.Sprite(new T.SpriteMaterial({ color: 0xaaccff })); sprite.scale.set(.3, .3, .3); sprite.position.set(2.5, 2, 0); scene.add(sprite);
        scene.updateMatrixWorld(true); return scene;
      }
      async function run(batched) {
        const renderer = new T.WebGLRenderer({ antialias: false, alpha: false });
        renderer.setPixelRatio(1); renderer.setSize(128, 96); renderer.outputColorSpace = T.SRGBColorSpace;
        renderer.toneMapping = T.NeutralToneMapping; renderer.toneMappingExposure = 1.07;
        renderer.shadowMap.enabled = true; renderer.shadowMap.type = T.PCFShadowMap;
        document.body.append(renderer.domElement);
        const gl = renderer.getContext(), scene = makeScene();
        const previousScene = new T.Scene(), foreignRoot = new T.Group();
        previousScene.fog = new T.Fog(0xff0000, .1, 1);
        previousScene.add(new T.PointLight(0xff0000, 30), foreignRoot);
        const foreignGeometry = new T.BoxGeometry(.43, .43, .43);
        foreignGeometry.setAttribute('color', new T.Float32BufferAttribute(
          Array.from({ length: foreignGeometry.attributes.position.count }, () => [.9, .6, .8]).flat(), 3));
        const foreignMaterial = new T.MeshStandardMaterial({ color: 0xcccccc, vertexColors: true, side: T.DoubleSide });
        const foreignMesh = new T.Mesh(foreignGeometry, foreignMaterial);
        foreignMesh.position.set(-2.5, 2.1, .3); foreignRoot.add(foreignMesh);
        if (!batched) scene.add(foreignRoot); // Reference uses the normal handoff before whole-scene compile.
        const camera = new T.PerspectiveCamera(47, 128 / 96, .1, 60); camera.position.set(.1, 1.2, 8); camera.lookAt(0, .3, 0); camera.updateMatrixWorld(true);
        const main = targetKind === 'xr-like' ? new T.WebGLRenderTarget(128, 96) : null;
        if (main) { main.isXRRenderTarget = true; main.texture.colorSpace = T.SRGBColorSpace; }
        renderer.setRenderTarget(main);
        const targetIds = new WeakMap(); let nextId = 1;
        const state = () => {
          const state = T.saveRendererCaptureState(renderer), target = state.target;
          if (target && !targetIds.has(target)) targetIds.set(target, nextId++);
          return JSON.stringify({ target: target ? targetIds.get(target) : null, cube: state.cube, mip: state.mip,
            viewport: state.viewport.toArray(), scissor: state.scissor.toArray(), current: state.currentViewport.toArray(),
            actual: state.actualViewport.toArray(), actualScissor: state.actualScissor.toArray(), actualTest: state.actualScissorTest,
            scissorTest: state.scissorTest, depthMask: state.depthMask, xr: state.xrEnabled, shadowAuto: state.shadowAutoUpdate,
            tone: renderer.toneMapping, exposure: renderer.toneMappingExposure, output: renderer.outputColorSpace });
        };
        const extension = gl.getExtension('KHR_parallel_shader_compile');
        let preparation, restored = true, callbacks = 0, timings, borrowedParentsPreserved = true;
        try {
          if (batched) {
            preparation = new T.SceneShaderPreparation(renderer, scene, {
              ...(targetKind === 'xr-like' ? { maxBatchObjects: 512 } : {}), extraRoots: [foreignRoot, foreignMesh] });
            for (; callbacks < 180 && preparation.pending; callbacks++) {
              const before = state(); preparation.advance(camera); restored &&= before === state();
              borrowedParentsPreserved &&= foreignRoot.parent === previousScene && foreignMesh.parent === foreignRoot;
              await tick();
            }
            if (preparation.state !== 'ready') return { ready: false, state: preparation.state, failure: preparation.failure };
            timings = preparation.timings;
          } else {
            const saved = T.saveRendererCaptureState(renderer), ordinary = new T.WebGLRenderTarget(1, 1, { depthBuffer: false, stencilBuffer: false });
            const before = state();
            try { renderer.compile(scene, camera); renderer.xr.enabled = false; renderer.shadowMap.autoUpdate = false;
              renderer.setRenderTarget(ordinary); renderer.compile(scene, camera); }
            finally { T.restoreRendererCaptureState(renderer, saved); ordinary.dispose(); }
            restored &&= before === state();
            const pending = [...renderer.info.programs];
            for (; callbacks < 180 && pending.length; callbacks++) {
              for (let i = pending.length - 1; i >= 0; i--) {
                if (!extension || gl.getProgramParameter(pending[i].program, extension.COMPLETION_STATUS_KHR)) { pending[i].getUniforms(); pending.splice(i, 1); }
              }
              if (pending.length) await tick();
            }
            if (pending.length) return { ready: false, state: 'reference-timeout' };
          }
          const preparedKeys = renderer.info.programs.map(program => program.cacheKey).sort();
          if (batched) scene.add(foreignRoot); // Preparation must not have done this itself.
          const diagnosticsRunnable = renderer.info.programs.every(program => program.diagnostics?.runnable !== false);
          const images = [];
          for (const eye of [-1, 1]) {
            camera.position.x = .1 + eye * .032; camera.updateMatrixWorld(true);
            renderer.setRenderTarget(main); renderer.render(scene, camera);
            const pixels = new Uint8Array(128 * 96 * 4); gl.readPixels(0, 0, 128, 96, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
            images.push({ label: eye < 0 ? 'left' : 'right', data: encode(pixels), alpha255: pixels.every((value, i) => i % 4 !== 3 || value === 255) });
          }
          const ordinary = new T.WebGLRenderTarget(128, 96), saved = T.saveRendererCaptureState(renderer);
          try { renderer.setRenderTarget(ordinary); renderer.render(scene, camera);
            const pixels = new Uint8Array(128 * 96 * 4); renderer.readRenderTargetPixels(ordinary, 0, 0, 128, 96, pixels);
            images.push({ label: 'ordinary-reflection-key', data: encode(pixels), alpha255: pixels.every((value, i) => i % 4 !== 3 || value === 255) });
          } finally { T.restoreRendererCaptureState(renderer, saved); ordinary.dispose(); }
          return { ready: true, restored, parallel: extension !== null, callbacks, timings, diagnosticsRunnable,
            borrowedParentsPreserved, foreignRootAttached: foreignRoot.parent === scene,
            keys: preparedKeys, keyDigest: await hash(JSON.stringify(preparedKeys)), images,
            glError: gl.getError(), contextLost: gl.isContextLost(), afterDrawKeys: renderer.info.programs.map(program => program.cacheKey).sort() };
        } finally { preparation?.dispose(); main?.dispose(); renderer.dispose(); renderer.forceContextLoss(); renderer.domElement.remove(); }
      }
      const reference = await run(false), batched = await run(true);
      const programSetsEqual = JSON.stringify(reference.keys) === JSON.stringify(batched.keys);
      const afterDrawProgramSetsEqual = JSON.stringify(reference.afterDrawKeys) === JSON.stringify(batched.afterDrawKeys);
      delete reference.keys; delete batched.keys; delete reference.afterDrawKeys; delete batched.afterDrawKeys;
      return { targetKind, reference, batched, programSetsEqual, afterDrawProgramSetsEqual, nativeXR: false };
    }, targetKind);
    const comparisons = [];
    for (let i = 0; i < (result.reference.images?.length ?? 0); i++) {
      const a = result.reference.images[i], b = result.batched.images?.[i];
      assert.ok(b, 'Both strategies produced the same bounded output views');
      const oldBytes = Buffer.from(a.data, 'base64'), nextBytes = Buffer.from(b.data, 'base64');
      let different = 0, max = 0;
      for (let j = 0; j < oldBytes.length; j++) { const delta = Math.abs(oldBytes[j] - nextBytes[j]); if (delta) different++; max = Math.max(max, delta); }
      comparisons.push({ label: a.label, bytes: oldBytes.length, different, max, alpha255: a.alpha255 && b.alpha255,
        sha256: createHash('sha256').update(oldBytes).digest('hex') });
      delete a.data; delete b.data;
    }
    const sources = {};
    for (const path of ['src/coast/SceneShaderPreparation.ts', 'src/coast/world/PlanarReflectionPass.ts', 'scripts/scene-shader-preparation.browser.test.mjs'])
      sources[path] = createHash('sha256').update(await readFile(resolve(path))).digest('hex');
    await writeFile(join(evidence, `${targetKind}.json`), JSON.stringify({ ...result, comparisons, sources, errors }, null, 2));
    assert.deepEqual(errors, []); assert.equal(result.reference.ready, true); assert.equal(result.batched.ready, true);
    assert.equal(result.programSetsEqual, true); assert.equal(result.afterDrawProgramSetsEqual, true);
    assert.equal(result.batched.timings.batchObjectLimit, targetKind === 'xr-like' ? 512 : 64);
    assert.equal(result.batched.timings.maxBatchObjectCount, targetKind === 'xr-like' ? 512 : 64);
    assert.ok(result.batched.timings.drawableCount > result.batched.timings.batchObjectLimit, 'Each configuration crosses a real batch boundary');
    assert.equal(result.batched.borrowedParentsPreserved, true); assert.equal(result.batched.foreignRootAttached, true);
    for (const row of [result.reference, result.batched]) { assert.equal(row.restored, true); assert.equal(row.diagnosticsRunnable, true); assert.equal(row.glError, 0); assert.equal(row.contextLost, false); }
    assert.equal(comparisons.length, 3);
    for (const row of comparisons) { assert.equal(row.different, 0); assert.equal(row.alpha255, true); }
  } finally { await page.close(); }
});
