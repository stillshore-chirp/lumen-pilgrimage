import './immersive-test-loader.mjs';
import { pathToFileURL } from 'node:url';
import { Matrix4, PerspectiveCamera, Quaternion, Vector3 } from 'three';
const { ImmersiveMenuAnchor } = await import('../src/xr/ImmersiveMenuAnchor.ts');
const { ImmersiveControls } = await import('../src/xr/ImmersiveControls.ts');

function source(side) {
  return { handedness: side, targetRayMode: 'tracked-pointer', profiles: ['meta-quest-touch-plus'],
    targetRaySpace: {}, gripSpace: {}, gamepad: { mapping: 'xr-standard', axes: [0, 0, 0, 0],
      buttons: Array.from({ length: 8 }, () => ({ pressed: false, value: 0 })) } };
}

/** Pure synthetic time/pose trace through the actual anchor and input neutral barrier.
 * It follows CoastXR's sample -> anchor -> cancellation/rearm ordering. It does not
 * substitute for actual Menu hit/readiness, eye draw or HMD tracking observations. */
export function traceVisualAnchor(scenario, rate = 90, frames = 240, placement = 'world') {
  if (!['stationary', 'jitter', 'press-jitter', 'tracking-gaps', 'band-crossing', 'source-change'].includes(scenario)
    || ![72, 90, 120].includes(rate) || frames < 120 || frames > 240) throw Error('Invalid bounded trace');
  const anchor = new ImmersiveMenuAnchor(), input = new ImmersiveControls();
  const viewer = new PerspectiveCamera(); viewer.position.set(0, 1.65, 0);
  const grip = new Matrix4(), reference = {}, left = source('left'), right = source('right');
  const session = { inputSources: [left, right] }, lost = new Set();
  const frame = { session, getPose: space => lost.has(space) ? null
    : { transform: { matrix: grip.toArray() }, emulatedPosition: false } };
  const rows = [], position = new Vector3(), orientation = new Quaternion();
  let capture = false, previousEpoch, previousMode, previousVisible, previousReady;
  anchor.begin(viewer, 0, placement);
  for (let index = 0; index < frames; index++) {
    const now = index * 1000 / rate, t = index / rate;
    const jitter = scenario === 'jitter' || scenario === 'press-jitter' ? .004 : 0;
    grip.makeTranslation(-.25 + jitter * Math.sin(t * 2 * Math.PI * 7),
      1.35 + jitter * Math.sin(t * 2 * Math.PI * 9), -.65 + jitter * Math.sin(t * 2 * Math.PI * 11));
    viewer.position.set(.001 * Math.sin(t * 2 * Math.PI * 2), 1.65, 0);
    if (scenario === 'band-crossing' && index > 40) grip.elements[14] = -.68 + .025 * Math.sin(t * 2 * Math.PI * 2);
    if (scenario === 'tracking-gaps') {
      lost.clear();
      if ((index >= 50 && index < 57) || (index >= 100 && index < 140)) lost.add(left.gripSpace);
    }
    if (scenario === 'source-change' && index === 90) session.inputSources[0] = source('left');
    if (scenario === 'press-jitter' && index === 60) {
      capture = true; input.selectStart(right); right.gamepad.buttons[0] = { pressed: true, value: 1 };
      anchor.freezeForPress(viewer.position);
    }
    if (scenario === 'press-jitter' && index === 130) {
      capture = false; input.selectEnd(right); right.gamepad.buttons[0] = { pressed: false, value: 0 };
    }
    input.sample(frame, reference, true, now);
    const precise = input.preciseMenuGrip;
    anchor.update({ viewer, gripWorld: precise ? grip : undefined, gripSource: precise,
      forceViewer: input.temporaryPointer || input.mode === 'hand' || input.mode === 'gaze',
      neutral: input.neutralNow, hasCapture: capture, reducedMotion: false, now });
    const cancelled = anchor.consumeCancellation();
    if (cancelled) { capture = false; input.rearm(); }
    anchor.matrix.decompose(position, orientation, new Vector3());
    rows.push({ index, now, position: position.toArray(), orientation: orientation.toArray(),
      epoch: anchor.epoch, inputEpoch: input.epoch, mode: anchor.activeMode, visible: anchor.visible,
      opacity: anchor.opacity, ready: input.ready, cancelled, capture,
      epochChanged: previousEpoch !== undefined && previousEpoch !== anchor.epoch,
      modeChanged: previousMode !== undefined && previousMode !== anchor.activeMode,
      visibilityChanged: previousVisible !== undefined && previousVisible !== anchor.visible,
      readyChanged: previousReady !== undefined && previousReady !== input.ready });
    previousEpoch = anchor.epoch; previousMode = anchor.activeMode;
    previousVisible = anchor.visible; previousReady = input.ready;
  }
  const settled = rows.filter(row => row.index >= 30), origin = new Vector3().fromArray(settled[0].position);
  const q = new Quaternion().fromArray(settled[0].orientation);
  const summary = { scenario, placement, rate, frames, cancellations: rows.filter(row => row.cancelled).length,
    settled: { frames: settled.length, epochChanges: settled.filter(row => row.epochChanged).length,
      modeChanges: settled.filter(row => row.modeChanged).length, visibilityChanges: settled.filter(row => row.visibilityChanged).length,
      readyChanges: settled.filter(row => row.readyChanged).length, unreadyFrames: settled.filter(row => !row.ready).length,
      partialOpacityFrames: settled.filter(row => row.opacity < 1).length,
      maxPositionFromFirstMetres: Math.max(...settled.map(row => new Vector3().fromArray(row.position).distanceTo(origin))),
      maxAngleFromFirstRadians: Math.max(...settled.map(row => new Quaternion().fromArray(row.orientation).angleTo(q))) },
    limitation: 'Synthetic 4 mm per-axis grip jitter and 1 mm head translation; no Menu hitReady, GPU, compositor, or physical tracking claim' };
  return { summary, rows };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const scenarios = ['stationary', 'jitter', 'press-jitter', 'tracking-gaps', 'band-crossing', 'source-change'];
  console.log(JSON.stringify({ schema: 'lumen-xr-visual-anchor-trace/1',
    traces: ['world', 'hand'].flatMap(placement => [72, 90, 120].flatMap(rate =>
      scenarios.map(scenario => traceVisualAnchor(scenario, rate, 240, placement).summary))) }, null, 2));
}
