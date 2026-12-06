// Serialized browser observer. It forwards every call unchanged and reads no GL state itself.
export function installXRVisualStateProfile() {
  window.createXRVisualStateProfile = (renderer, worldScene, mirror) => {
    const gl = renderer.getContext(), frames = [], restores = [];
    const phases = ['outside-render', 'main', 'reflection-world', 'ao-depth', 'ao-integrate', 'ao-filter', 'auxiliary-other', 'mirror'];
    const parameters = new Map(['VIEWPORT', 'SCISSOR_BOX', 'SCISSOR_TEST', 'DEPTH_WRITEMASK', 'DEPTH_CLEAR_VALUE', 'COLOR_WRITEMASK']
      .map(name => [gl[name], name]));
    const stack = Array.from({ length: 16 }, () => ({ phase: '', start: 0, childMs: 0 }));
    const lastViewport = [NaN, NaN, NaN, NaN];
    let current, depth = 0, disposed = false;
    const clockIterations = 5000, clockStart = performance.now();
    for (let index = 0; index < clockIterations; index++) performance.now();
    const clockReadLoopMeanMs = (performance.now() - clockStart) / clockIterations;
    let lastTarget = renderer.getRenderTarget(), lastCube = renderer.getActiveCubeFace(), lastMip = renderer.getActiveMipmapLevel();
    const activePhase = () => depth ? stack[depth - 1].phase : 'outside-render';
    const bucket = () => current.phases[activePhase()];
    const clock = () => { ++current.clockReads; return performance.now(); };
    function replace(owner, name, wrapper) {
      const descriptor = Object.getOwnPropertyDescriptor(owner, name), original = owner[name];
      if (typeof original !== 'function') return;
      const observed = wrapper(original);
      owner[name] = observed;
      restores.push(() => {
        if (owner[name] !== observed) return;
        if (descriptor) Object.defineProperty(owner, name, descriptor); else delete owner[name];
      });
    }
    function timed(phase, invoke) {
      if (!current) return invoke();
      if (depth >= stack.length) { current.truncated = true; return invoke(); }
      const entry = stack[depth++]; entry.phase = phase; entry.childMs = 0; entry.start = clock();
      const row = current, counts = row.phases[phase]; ++counts.renderCalls;
      try { return invoke(); }
      finally {
        const elapsed = clock() - entry.start;
        counts.renderInclusiveMs += elapsed;
        counts.renderExclusiveMs += elapsed - entry.childMs;
        --depth;
        if (depth) stack[depth - 1].childMs += elapsed;
      }
    }
    replace(renderer, 'render', original => function(scene, camera, ...rest) {
      if (!current) return original.call(this, scene, camera, ...rest);
      const material = scene.overrideMaterial ?? (scene.children.length === 1 ? scene.children[0].material : undefined);
      const main = !depth && scene === worldScene && this.xr.enabled && this.xr.isPresenting && this.getRenderTarget()?.isXRRenderTarget;
      const phase = main ? 'main' : material?.name === 'Residence near occlusion normal and depth' ? 'ao-depth'
        : material?.name === 'Residence near occlusion integration' ? 'ao-integrate'
          : material?.name === 'Residence near occlusion reconstruction' ? 'ao-filter'
            : scene === worldScene ? 'reflection-world' : 'auxiliary-other';
      return timed(phase, () => original.call(this, scene, camera, ...rest));
    });
    replace(mirror, 'copy', original => function(...args) {
      return timed('mirror', () => original.apply(this, args));
    });
    replace(gl, 'getParameter', original => function(...args) {
      const parameter = args[0];
      const name = parameters.get(parameter);
      if (!current || !name) return original.apply(this, args);
      const counts = bucket().parameters[name], start = clock(); ++counts.calls;
      try { return original.apply(this, args); }
      finally { counts.cpuMs += clock() - start; }
    });
    for (const name of ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced']) {
      replace(gl, name, original => function(...args) {
        if (current) ++bucket().drawCalls[name];
        return original.apply(this, args);
      });
    }
    replace(gl, 'bindFramebuffer', original => function(...args) {
      if (current) ++bucket().framebufferBindCalls;
      return original.apply(this, args);
    });
    replace(renderer, 'setRenderTarget', original => function(...args) {
      const [target, cube = 0, mip = 0] = args;
      const changed = target !== lastTarget || cube !== lastCube || mip !== lastMip;
      const result = original.apply(this, args);
      if (current) { ++bucket().targetCalls; if (changed) ++bucket().targetSwitches; }
      lastTarget = target; lastCube = cube; lastMip = mip;
      return result;
    });
    replace(gl, 'viewport', original => function(...args) {
      const [x, y, width, height] = args;
      const changed = x !== lastViewport[0] || y !== lastViewport[1] || width !== lastViewport[2] || height !== lastViewport[3];
      const result = original.apply(this, args);
      if (current) { ++bucket().viewportCalls; if (changed) ++bucket().viewportChanges; }
      lastViewport[0] = x; lastViewport[1] = y; lastViewport[2] = width; lastViewport[3] = height;
      return result;
    });
    return {
      beginFrame(index) {
        if (disposed || current) throw Error('STATE_PROFILE_FRAME_BOUNDARY');
        depth = 0;
        current = { index, clockReads: 0, truncated: false, failed: false, balanced: true,
          phases: Object.fromEntries(phases.map(phase => [phase, {
            renderCalls: 0, renderInclusiveMs: 0, renderExclusiveMs: 0,
            parameters: Object.fromEntries([...parameters.values()].map(name => [name, { calls: 0, cpuMs: 0 }])),
            drawCalls: { drawArrays: 0, drawElements: 0, drawArraysInstanced: 0, drawElementsInstanced: 0 },
            targetCalls: 0, targetSwitches: 0, framebufferBindCalls: 0, viewportCalls: 0, viewportChanges: 0,
          }])) };
      },
      endFrame(failed = false) {
        if (!current) return;
        current.failed = failed; current.balanced = depth === 0;
        frames.push(current); current = undefined; depth = 0;
      },
      collect() {
        return { schema: 'lumen-xr-visual-state-profile/1', frames, clockCalibration: { iterations: clockIterations, clockReadLoopMeanMs },
          observations: 'Counts and CPU wall time only while the owning measured callback is active; no arguments, GL objects or state values serialized',
          overhead: 'One wrapper branch per observed API call; measured draws increment counters; each selected getParameter and renderer.render/copy adds two performance.now reads; frame allocation/aggregation outside timing',
          limitations: ['Clock calibration includes loop overhead and timer quantization; it estimates observer cost rather than correcting the measured frame',
            'CPU API wall time includes clock/wrapper overhead and possible waiting; it is not GPU active execution time',
            'Parent render CPU times are inclusive; exclusive subtracts nested render/copy time but retains capture setup and restore',
            'Viewport changes compare observed JavaScript calls; native runtime mutations are not independently queried',
            'Compare this instrumented run with the uninstrumented baseline; instrumentation can perturb command submission'] };
      },
      dispose() { if (disposed) return; disposed = true; current = undefined; for (const restore of restores.reverse()) restore(); },
    };
  };
}
