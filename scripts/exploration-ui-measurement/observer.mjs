// Optional laboratory probes. No network requests, storage writes, draw interception or forced GPU sync.
export function installLatencyObserver() {
  const cap = 12000;
  const events = [], frames = [], longFrames = [], inputs = [];
  let active;
  const emptyCounts = () => ({ event: 0, frame: 0, longFrame: 0, input: 0 });
  let outsideSample = { event: 0, longFrame: 0 };
  const push = (list, value) => {
    if (list.length < cap) { list.push(value); return; }
    if (active) {
      const kind = list === events ? 'event' : list === frames ? 'frame' : list === longFrames ? 'longFrame' : 'input';
      active.bufferOverflow[kind] += 1;
    }
  };
  const finite = value => Number.isFinite(value) ? value : null;
  const supported = PerformanceObserver.supportedEntryTypes ?? [];
  if (supported.includes('event')) new PerformanceObserver(list => {
    for (const e of list.getEntries()) {
      if (!active) { outsideSample.event += 1; continue; }
      active.deliveredEvents += 1;
      if (e.startTime < active.armedAt) { active.beforeWindow += 1; continue; }
      if (active.renderOpportunityAt != null && e.startTime > active.renderOpportunityAt) { active.afterWindow += 1; continue; }
      push(events, {
      name: e.name, startTime: e.startTime, duration: e.duration,
      paintTime: finite(e.paintTime), presentationTime: finite(e.presentationTime),
      processingStart: e.processingStart, processingEnd: e.processingEnd, interactionId: e.interactionId,
      inputDelay: e.processingStart - e.startTime,
      processing: e.processingEnd - e.processingStart,
      presentation: Math.max(0, e.startTime + e.duration - e.processingEnd),
      });
    }
  }).observe({ type: 'event', buffered: true, durationThreshold: 16 });
  if (supported.includes('long-animation-frame')) new PerformanceObserver(list => {
    for (const e of list.getEntries()) {
      if (!active) { outsideSample.longFrame += 1; continue; }
      push(longFrames, {
      startTime: e.startTime, duration: e.duration, blockingDuration: e.blockingDuration,
      renderStart: e.renderStart, styleAndLayoutStart: e.styleAndLayoutStart,
      paintTime: finite(e.paintTime), presentationTime: finite(e.presentationTime),
      scripts: Array.from(e.scripts ?? []).slice(0, 8).map(s => ({
        startTime: s.startTime, duration: s.duration, invokerType: s.invokerType,
        sourceFunctionName: s.sourceFunctionName, sourceCharPosition: s.sourceCharPosition,
        forcedStyleAndLayoutDuration: s.forcedStyleAndLayoutDuration,
        // URL strings are restricted to local source filenames, never external URLs or query strings.
        sourcePath: (() => { try { const u = new URL(s.sourceURL); return u.origin === location.origin ? u.pathname : 'external'; } catch { return null; } })(),
      })),
      });
    }
  }).observe({ type: 'long-animation-frame', buffered: true });
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = callback => raf(time => {
    const start = performance.now();
    try { callback(time); } finally {
      if (active) push(frames, { start, end: performance.now(), frameTimestamp: time });
    }
  });
  for (const type of ['pointerdown', 'pointerup', 'click', 'keydown', 'keyup', 'input', 'change']) {
    window.addEventListener(type, event => {
      if (!active || !(event.target instanceof Element) || !event.target.closest(active.target)) return;
      const row = { type, timeStamp: event.timeStamp, captureAt: performance.now(), trusted: event.isTrusted };
      push(inputs, row);
      active.firstInputAt ??= event.timeStamp;
      const sample = active;
      queueMicrotask(() => {
        if (active === sample && matched(sample)) {
          sample.semanticAt ??= performance.now();
          sample.observer.disconnect();
        }
      });
    }, { capture: true, passive: true });
  }
  function state(spec) {
    const node = document.querySelector(spec.feedback);
    if (!node) return null;
    if (spec.kind === 'attr') return node.getAttribute(spec.attribute);
    if (spec.kind === 'property') return node[spec.property];
    return node.textContent;
  }
  function matched(sample) {
    const value = state(sample);
    return Object.hasOwn(sample, 'expected') ? value === sample.expected : value !== sample.before;
  }
  window.__uiLatency = {
    support: { event: supported.includes('event'), loaf: supported.includes('long-animation-frame') },
    arm(spec) {
      if (active) throw new Error('Sample already active.');
      // Setup and previous samples cannot consume the next sample's bounded storage.
      events.length = 0; frames.length = 0; longFrames.length = 0; inputs.length = 0;
      const sample = { ...spec, armedAt: performance.now(), before: state(spec), semanticAt: null,
        bufferOverflow: emptyCounts(), ignoredOutsideSample: outsideSample,
        deliveredEvents: 0, beforeWindow: 0, afterWindow: 0, renderOpportunityAt: null };
      outsideSample = { event: 0, longFrame: 0 };
      if (Object.hasOwn(spec, 'expected') && sample.before === spec.expected) throw new Error('Expected state was already present before input.');
      const root = document.querySelector(spec.root ?? spec.feedback) ?? document.querySelector('.coast-ui');
      sample.observer = new MutationObserver(() => {
        if (sample.firstInputAt != null && matched(sample)) {
          sample.semanticAt ??= performance.now();
          sample.observer.disconnect();
        }
      });
      if (root) sample.observer.observe(root, { attributes: true, childList: true, characterData: true, subtree: true });
      active = sample;
    },
    async finish(timeoutMs = 1500) {
      const sample = active;
      const deadline = performance.now() + timeoutMs;
      while (sample.semanticAt == null && performance.now() < deadline) {
        if (sample.firstInputAt != null && matched(sample)) sample.semanticAt = performance.now();
        else await new Promise(resolve => setTimeout(resolve, 8));
      }
      sample.observer.disconnect();
      const renderOpportunityAt = await new Promise(resolve => raf(() => setTimeout(() => resolve(performance.now()), 0)));
      sample.renderOpportunityAt = renderOpportunityAt;
      // Allow native asynchronous performance entries to be delivered; excluded from sample latency.
      await new Promise(resolve => setTimeout(resolve, 160));
      const end = performance.now();
      const selected = events.filter(e => e.startTime >= sample.armedAt && e.startTime <= renderOpportunityAt);
      const ids = [...new Set(selected.map(e => e.interactionId).filter(id => id > 0))];
      const interactions = ids.map(id => {
        const group = selected.filter(e => e.interactionId === id);
        const representative = group.reduce((worst, event) => event.duration > worst.duration
          || (event.duration === worst.duration && event.processing > worst.processing) ? event : worst);
        const { startTime, processingStart, processingEnd, duration } = representative;
        const presentationEstimate = duration - (processingEnd - startTime);
        return { interactionId: id, duration,
          aggregation: 'worst-actual-event; ties use larger handler duration', representativeEventName: representative.name,
          inputDelay: processingStart - startTime, processing: processingEnd - processingStart,
          presentation: presentationEstimate, presentationEstimateNegative: presentationEstimate < 0,
          startTime, processingStart, processingEnd,
          groupSpan: { firstEventStart: Math.min(...group.map(e => e.startTime)),
            firstProcessingStart: Math.min(...group.map(e => e.processingStart)),
            lastProcessingEnd: Math.max(...group.map(e => e.processingEnd)),
            latestPaintEstimate: Math.max(...group.map(e => e.startTime + e.duration)) },
          semanticObservedBeforePaintEstimate: sample.semanticAt != null && sample.semanticAt <= startTime + duration,
          events: group,
        };
      });
      const overflow = Object.values(sample.bufferOverflow).some(count => count > 0);
      const input = inputs.filter(e => e.timeStamp >= sample.armedAt && e.captureAt <= end);
      const result = { id: sample.id, armedAt: sample.armedAt, firstInputAt: sample.firstInputAt ?? null,
        semanticAt: sample.semanticAt, semanticReached: sample.semanticAt != null,
        semanticDelay: sample.semanticAt != null && sample.firstInputAt != null ? sample.semanticAt - sample.firstInputAt : null,
        renderOpportunityDelay: sample.firstInputAt == null ? null : renderOpportunityAt - sample.firstInputAt,
        ...(overflow ? { invalidReason: 'measurement-buffer-overflow' } : {}),
        nativeMissingReason: overflow ? 'measurement-buffer-overflow' : interactions.length ? null : supported.includes('event')
          ? 'not-reported; below-16ms-censoring-possible-or-nonqualifying-input' : 'EventTiming-unsupported',
        collection: { scope: 'per-sample', entryLimit: cap, deliveredEvents: sample.deliveredEvents,
          storedEvents: events.length, selectedEvents: selected.length,
          zeroInteractionId: selected.filter(e => !(e.interactionId > 0)).length,
          beforeWindow: sample.beforeWindow, afterWindow: sample.afterWindow,
          ignoredOutsideSample: sample.ignoredOutsideSample, overflow: sample.bufferOverflow },
        interactions, inputs: input,
        frames: frames.filter(f => f.start >= sample.armedAt && f.start <= renderOpportunityAt),
        longFrames: longFrames.filter(f => f.startTime + f.duration >= sample.armedAt && f.startTime <= renderOpportunityAt),
      };
      active = undefined;
      return result;
    },
    cancel() { active?.observer.disconnect(); active = undefined; },
    dimensions() {
      const canvas = document.querySelector('canvas.coast-view');
      const gl = canvas?.getContext('webgl2');
      const info = gl?.getExtension('WEBGL_debug_renderer_info');
      const renderer = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : null;
      return { innerWidth, innerHeight, devicePixelRatio, visibility: document.visibilityState,
        actualQuality: document.querySelector('.coast-ui')?.dataset.uiAppliedQuality ?? (document.querySelector('.coast-high[aria-pressed="true"]') ? 'high'
          : document.querySelector('.coast-light[aria-pressed="true"]') ? 'light' : null),
        qualityBasis: document.querySelector('.coast-ui')?.dataset.uiAppliedQuality
          ? 'applied-model-attribute-and-drawing-buffer' : 'baseline-applied-control-state-and-drawing-buffer',
        canvasClient: canvas ? [canvas.clientWidth, canvas.clientHeight] : null,
        canvasAttributes: canvas ? [canvas.width, canvas.height] : null,
        drawingBuffer: gl ? [gl.drawingBufferWidth, gl.drawingBufferHeight] : null,
        renderer, backend: /SwiftShader/i.test(renderer ?? '') ? 'software-swiftshader'
          : /Metal/i.test(renderer ?? '') ? 'reported-metal' : 'unclassified',
        xrFramebuffer: window.xrFixture?.layer ? [window.xrFixture.layer.framebufferWidth, window.xrFixture.layer.framebufferHeight] : null,
      };
    },
  };
}
