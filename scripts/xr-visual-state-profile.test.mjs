import assert from 'node:assert/strict';
import { test } from 'node:test';
import { installXRVisualStateProfile } from './xr-visual-state-profile.mjs';

test('state observer preserves calls and failures while recording only measured phase aggregates', t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  globalThis.window = {};
  t.after(() => previous ? Object.defineProperty(globalThis, 'window', previous) : delete globalThis.window);
  const calls = [], nativeFailure = new Error('fixture'), nativeResult = { privateValue: 'must-not-serialize' };
  const gl = Object.fromEntries(['VIEWPORT', 'SCISSOR_BOX', 'SCISSOR_TEST', 'DEPTH_WRITEMASK', 'DEPTH_CLEAR_VALUE', 'COLOR_WRITEMASK']
    .map((name, index) => [name, index + 1]));
  gl.getParameter = function(...args) { calls.push({ method: 'getParameter', receiver: this, args }); if (args[0] === -1) throw nativeFailure; return nativeResult; };
  for (const name of ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced', 'bindFramebuffer', 'viewport']) {
    gl[name] = function(...args) { calls.push({ method: name, receiver: this, args }); return nativeResult; };
  }
  const world = { children: [] }, ao = { children: [], overrideMaterial: { name: 'Residence near occlusion normal and depth' } };
  let target = { isXRRenderTarget: true };
  const renderer = { xr: { enabled: true, isPresenting: true }, getContext: () => gl,
    getRenderTarget: () => target, getActiveCubeFace: () => 0, getActiveMipmapLevel: () => 0,
    setRenderTarget(value, ...rest) { calls.push({ method: 'setRenderTarget', receiver: this, args: [value, ...rest] }); target = value; return nativeResult; },
    render(scene, camera) {
      assert.equal(camera, 7);
      assert.equal(gl.getParameter(gl.VIEWPORT, 'forwarded-extra-argument'), nativeResult);
      if (scene === world) this.render(ao, camera);
      else gl.drawElements(4, 6, 0, 0);
      return nativeResult;
    },
  };
  const mirror = { copy(value) { assert.equal(value, 9); gl.bindFramebuffer(10, nativeResult); return nativeResult; } };
  const originals = { render: renderer.render, target: renderer.setRenderTarget, parameter: gl.getParameter, viewport: gl.viewport, mirror: mirror.copy };
  installXRVisualStateProfile();
  const observer = window.createXRVisualStateProfile(renderer, world, mirror);
  t.after(() => observer.dispose());
  assert.equal(renderer.render(world, 7), nativeResult, 'inactive observation forwards the original call');
  gl.viewport(0, 0, 10, 10);
  observer.beginFrame(0);
  assert.equal(renderer.render(world, 7), nativeResult);
  assert.equal(mirror.copy(9), nativeResult);
  gl.viewport(0, 0, 10, 10); gl.viewport(0, 0, 20, 10);
  const outerTarget = target;
  renderer.setRenderTarget(null); renderer.setRenderTarget(null); renderer.setRenderTarget(outerTarget);
  assert.throws(() => gl.getParameter(-1), error => error === nativeFailure);
  observer.endFrame();
  gl.getParameter(gl.VIEWPORT);
  const result = observer.collect(), frame = result.frames[0];
  assert.equal(frame.balanced, true);
  assert.equal(frame.truncated, false);
  assert.equal(frame.phases.main.renderCalls, 1);
  assert.equal(frame.phases['ao-depth'].renderCalls, 1);
  assert.equal(frame.phases.main.parameters.VIEWPORT.calls, 1);
  assert.equal(frame.phases['ao-depth'].parameters.VIEWPORT.calls, 1);
  assert.equal(frame.phases['ao-depth'].drawCalls.drawElements, 1);
  assert.equal(frame.phases.mirror.framebufferBindCalls, 1);
  assert.equal(frame.phases['outside-render'].viewportCalls, 2);
  assert.equal(frame.phases['outside-render'].viewportChanges, 1);
  assert.equal(frame.phases['outside-render'].targetCalls, 3);
  assert.equal(frame.phases['outside-render'].targetSwitches, 2);
  assert.ok(frame.phases.main.renderInclusiveMs >= frame.phases.main.renderExclusiveMs);
  assert.ok(frame.clockReads > 0);
  assert.equal(JSON.stringify(result).includes('must-not-serialize'), false);
  assert.equal(JSON.stringify(result).includes('forwarded-extra-argument'), false);
  assert.ok(calls.filter(call => call.method === 'getParameter').some(call => call.receiver === gl && call.args[1] === 'forwarded-extra-argument'));
  observer.dispose(); observer.dispose();
  assert.equal(renderer.render, originals.render);
  assert.equal(renderer.setRenderTarget, originals.target);
  assert.equal(gl.getParameter, originals.parameter);
  assert.equal(gl.viewport, originals.viewport);
  assert.equal(mirror.copy, originals.mirror);
});
