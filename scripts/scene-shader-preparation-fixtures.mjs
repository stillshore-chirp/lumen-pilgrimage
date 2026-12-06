import { EventDispatcher, Mesh, MeshStandardMaterial, PerspectiveCamera, Scene, Vector4, WebGLRenderTarget } from 'three';

/** State-faithful CPU fixture; this is not proof of driver timing or actual shader compilation. */
export function shaderPreparationFixture(t, { parallel = true, xr = false } = {}) {
  const probe = { now: 0, complete: false, uniformCalls: 0, compiles: 0, compileThrows: false,
    uniformsThrow: false, lost: false, snapshots: [], submissions: [], polls: 0, uniformMs: 0, compileMs: 0 };
  t.mock.method(performance, 'now', () => probe.now);
  const viewport = new Vector4(13, 17, 101, 103), scissor = new Vector4(19, 23, 107, 109);
  const actualViewport = new Vector4(29, 31, 113, 127), actualScissor = new Vector4(37, 41, 131, 137);
  let target = null, publicTest = false, actualTest = true, mask = false, cube = 3, mip = 2;
  const gl = { VIEWPORT: 1, SCISSOR_BOX: 2, SCISSOR_TEST: 3, DEPTH_WRITEMASK: 4,
    isContextLost: () => probe.lost,
    getExtension: () => parallel ? { COMPLETION_STATUS_KHR: 0x91b1 } : null,
    getProgramParameter() { probe.polls++; return probe.complete; },
    getParameter(pname) {
      return pname === 1 ? actualViewport.toArray() : pname === 2 ? actualScissor.toArray() : pname === 3 ? actualTest : mask;
    } };
  const program = () => ({ program: {}, getUniforms() {
    if (probe.uniformsThrow) throw new Error('Synthetic first-use failure');
    probe.now += probe.uniformMs; probe.uniformCalls++;
  } });
  const programs = [program(), program()];
  const renderer = {
    getContext: () => gl, getRenderTarget: () => target, getActiveCubeFace: () => cube, getActiveMipmapLevel: () => mip,
    getViewport: value => value.copy(viewport), getScissor: value => value.copy(scissor),
    getCurrentViewport: value => value.copy(actualViewport), getScissorTest: () => publicTest,
    setViewport: value => viewport.copy(value), setScissor: value => scissor.copy(value),
    setScissorTest: value => { publicTest = value; },
    setRenderTarget(value, face = 0, level = 0) {
      target = value; cube = face; mip = level;
      actualViewport.copy(value?.viewport ?? viewport); actualScissor.copy(value?.scissor ?? scissor);
      actualTest = value?.scissorTest ?? publicTest;
    },
    state: { viewport: value => actualViewport.copy(value), scissor: value => actualScissor.copy(value),
      setScissorTest: value => { actualTest = value; }, buffers: { depth: { setMask: value => { mask = value; } } } },
    outputColorSpace: 'srgb', toneMapping: 4, toneMappingExposure: 1.13, autoClear: false,
    shadowMap: { enabled: true, type: 1, autoUpdate: true, needsUpdate: true },
    xr: Object.assign(new EventDispatcher(), { isPresenting: xr, enabled: true }), domElement: new EventTarget(),
    info: { programs: [] }, debug: { checkShaderErrors: true },
    compile(scene, camera, targetScene = scene) {
      probe.compiles++; probe.now += probe.compileMs;
      const objects = [], lights = [];
      targetScene.traverseVisible(object => { if (object.isLight && object.layers.test(camera.layers)) lights.push(object); });
      if (scene !== targetScene) scene.traverseVisible(object => { if (object.isLight && object.layers.test(camera.layers)) lights.push(object); });
      scene.traverse(object => { if (object.isMesh || object.isPoints || object.isLine || object.isSprite) objects.push(object); });
      probe.submissions.push({ input: scene, targetScene, objects, lights });
      probe.snapshots.push({ target, xr: this.xr.enabled, output: this.outputColorSpace, tone: this.toneMapping,
        shadowAuto: this.shadowMap.autoUpdate, diagnostics: this.debug.checkShaderErrors });
      probe.compileHook?.(this, scene);
      if (probe.compileThrows) { this.xr.enabled = false; this.toneMapping = 0; throw new Error('Synthetic compile failure'); }
      // Both sides are cached, although material.currentProgram would identify only the final side.
      for (const entry of programs) if (!this.info.programs.includes(entry)) this.info.programs.push(entry);
    },
  };
  const scene = new Scene(), mesh = new Mesh(undefined, new MeshStandardMaterial()); scene.add(mesh);
  const camera = new PerspectiveCamera();
  const state = () => ({ target, cube, mip, viewport: viewport.toArray(), scissor: scissor.toArray(),
    actualViewport: actualViewport.toArray(), actualScissor: actualScissor.toArray(), publicTest, actualTest, mask,
    xr: renderer.xr.enabled, tone: renderer.toneMapping, output: renderer.outputColorSpace,
    exposure: renderer.toneMappingExposure, autoClear: renderer.autoClear, shadow: { ...renderer.shadowMap } });
  const mainTarget = new WebGLRenderTarget(480, 240); mainTarget.isXRRenderTarget = true; mainTarget.texture.colorSpace = 'srgb';
  return { probe, renderer, scene, camera, mesh, programs, mainTarget, state };
}
