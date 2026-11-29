/** Shared, allocation-free time-domain kernel used by the worklet and direct CPU/native tests. */
export const MONITOR_SURROUND_KERNEL_SOURCE = String.raw`
class SurroundBiquad {
  constructor(kind, frequency, q, rate) {
    const k = Math.tan(Math.PI * Math.min(frequency, rate * .45) / rate);
    const d = 1 + k / q + k * k;
    this.a1 = 2 * (k * k - 1) / d;
    this.a2 = (1 - k / q + k * k) / d;
    if (kind === 'low') { this.b0 = k * k / d; this.b1 = 2 * this.b0; this.b2 = this.b0; }
    else if (kind === 'high') { this.b0 = 1 / d; this.b1 = -2 / d; this.b2 = this.b0; }
    else { this.b0 = this.a2; this.b1 = this.a1; this.b2 = 1; }
    this.reset();
  }
  reset() { this.z1 = 0; this.z2 = 0; }
  tick(x) {
    const y = this.b0 * x + this.z1;
    this.z1 = this.b1 * x - this.a1 * y + this.z2;
    this.z2 = this.b2 * x - this.a2 * y;
    return y;
  }
}
class SurroundDiffuse {
  constructor(rate, right, delay) {
    this.filters = [new SurroundBiquad('high', 250, Math.SQRT1_2, rate),
      new SurroundBiquad('low', 5000, Math.SQRT1_2, rate),
      new SurroundBiquad('all', right ? 700 : 450, Math.SQRT1_2, rate),
      new SurroundBiquad('all', right ? 2100 : 1350, Math.SQRT1_2, rate)];
    this.ring = new Float64Array(Math.round(rate * delay));
    this.index = 0;
  }
  reset() { for (const filter of this.filters) filter.reset(); this.ring.fill(0); this.index = 0; }
  tick(x) {
    let y = x;
    for (const filter of this.filters) y = filter.tick(y);
    if (!this.ring.length) return y;
    const delayed = this.ring[this.index];
    this.ring[this.index] = y;
    if (++this.index === this.ring.length) this.index = 0;
    return delayed;
  }
}
function surroundStep(a, b, x) {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
class MonitorSurroundKernel {
  constructor(rate) {
    this.rate = rate;
    const cutoff = Math.min(80, rate * .1);
    const filter = kind => new SurroundBiquad(kind, cutoff, Math.SQRT1_2, rate);
    this.highU = [filter('high'), filter('high')];
    this.highC = [filter('high'), filter('high')];
    this.bass = [filter('low'), filter('low')];
    this.side = filter('all');
    // Web Audio low/high-pass Q uses dB. Preserve the existing native LFE response.
    this.nativeLfe = new SurroundBiquad('low', 120, 10 ** (Math.SQRT1_2 / 20), rate);
    this.diffuse = [new SurroundDiffuse(rate, false, 0), new SurroundDiffuse(rate, true, 0),
      new SurroundDiffuse(rate, false, .012), new SurroundDiffuse(rate, true, .015)];
    this.slowAlpha = Math.exp(-1 / (rate * .04));
    this.fastAlpha = Math.exp(-1 / (rate * .002));
    this.releaseAlpha = Math.exp(-1 / (rate * .005));
    this.peakAlpha = Math.exp(-1 / (rate * .05));
    this.rampFrames = Math.ceil(rate * .005);
    this.holdFrames = Math.ceil(rate * .002);
    this.processedFrames = 0; this.limitedFrames = 0; this.guardFrames = 0;
    this.format = -1;
    this.reset();
  }
  reset() {
    for (const filters of [this.highU, this.highC, this.bass]) for (const filter of filters) filter.reset();
    this.side.reset(); this.nativeLfe.reset();
    for (const branch of this.diffuse) branch.reset();
    this.el = 0; this.er = 0; this.cross = 0; this.fl = 0; this.fr = 0;
    this.centerGain = 0; this.rearGain = 0; this.peakGain = 1;
    this.guard = false; this.enter = 0; this.exit = 0;
    this.fade = 0;
  }
  process(input, output) {
    const count = input.length;
    if (count !== this.format) { this.reset(); this.format = count; }
    const frames = output[0].length;
    for (let i = 0; i < frames; ++i) {
      for (let channel = 0; channel < 6; ++channel) output[channel][i] = 0;
      if (!count) continue;
      const l = Number.isFinite(input[0][i]) ? input[0][i] : 0;
      const r = count > 1 && Number.isFinite(input[1][i]) ? input[1][i] : 0;
      if (count === 1 || count === 2) {
        let frontL, frontR, center, sub, rearL, rearR;
        if (count === 1) {
          center = this.highC[1].tick(this.highC[0].tick(l));
          sub = this.bass[1].tick(this.bass[0].tick(l));
          frontL = .015 * this.diffuse[0].tick(l);
          frontR = .015 * this.diffuse[1].tick(l);
          rearL = .02 * this.diffuse[2].tick(l);
          rearR = .02 * this.diffuse[3].tick(l);
        } else {
          const ll = l * l, rr = r * r;
          this.el = this.slowAlpha * this.el + (1 - this.slowAlpha) * ll;
          this.er = this.slowAlpha * this.er + (1 - this.slowAlpha) * rr;
          this.cross = this.slowAlpha * this.cross + (1 - this.slowAlpha) * l * r;
          this.fl = this.fastAlpha * this.fl + (1 - this.fastAlpha) * ll;
          this.fr = this.fastAlpha * this.fr + (1 - this.fastAlpha) * rr;
          const audible = this.fl + this.fr >= 1e-10;
          const ratio = Math.min(this.fl, this.fr) / Math.max(this.fl, this.fr, 1e-20);
          if (!this.guard) {
            this.enter = audible && ratio <= .001 ? this.enter + 1 : 0;
            if (this.enter >= this.holdFrames) { this.guard = true; this.exit = 0; }
          } else {
            this.exit = ratio >= .01 || !audible ? this.exit + 1 : 0;
            if (this.exit >= this.holdFrames) { this.guard = false; this.enter = 0; }
          }
          let centerTarget = 0, rearTarget = 0;
          if (this.el + this.er >= 1e-10 && !this.guard) {
            const product = Math.sqrt(Math.max(0, this.el * this.er));
            const rho = Math.max(-1, Math.min(1, this.cross / Math.max(product, 1e-10)));
            const balance = 2 * product / (this.el + this.er + 1e-20);
            centerTarget = surroundStep(.75, .95, rho) * surroundStep(.8, .98, balance);
            rearTarget = surroundStep(.2, .8, balance) * (1 - surroundStep(.55, .9, Math.max(rho, 0)));
          }
          if (this.guard) {
            this.centerGain = Math.max(0, this.centerGain - 1 / this.rampFrames);
            this.rearGain = Math.max(0, this.rearGain - 1 / this.rampFrames);
            ++this.guardFrames;
          } else {
            this.centerGain = centerTarget + (centerTarget > this.centerGain ? this.slowAlpha : this.releaseAlpha) * (this.centerGain - centerTarget);
            this.rearGain = rearTarget + (rearTarget > this.rearGain ? this.slowAlpha : this.releaseAlpha) * (this.rearGain - rearTarget);
          }
          const mid = (l + r) * .5, side = (l - r) * .5;
          const c0 = .1 * this.centerGain * mid;
          const u = mid - c0 * Math.SQRT1_2;
          const high = this.highU[1].tick(this.highU[0].tick(u));
          const alignedSide = this.side.tick(side);
          const rawBass = this.bass[1].tick(this.bass[0].tick(mid));
          // Retain most common bass at its original front positions; share one filtered sample.
          const front = high + .75 * rawBass;
          frontL = alignedSide + front; frontR = -alignedSide + front;
          center = this.highC[1].tick(this.highC[0].tick(c0));
          sub = .25 * rawBass;
          rearL = .1 * this.rearGain * this.diffuse[2].tick(side);
          rearR = .1 * this.rearGain * this.diffuse[3].tick(-side);
        }
        const peak = Math.max(Math.abs(frontL), Math.abs(frontR), Math.abs(center), Math.abs(sub), Math.abs(rearL), Math.abs(rearR));
        const need = Math.min(1, .891250938 / Math.max(peak, 1e-20));
        this.peakGain = Math.min(need, 1 - (1 - this.peakGain) * this.peakAlpha);
        if (this.peakGain < 1 - 1e-6) ++this.limitedFrames;
        output[0][i] = frontL * this.peakGain; output[1][i] = frontR * this.peakGain;
        output[2][i] = center * this.peakGain; output[3][i] = sub * this.peakGain;
        output[4][i] = rearL * this.peakGain; output[5][i] = rearR * this.peakGain;
      } else {
        if (count === 4) {
          output[0][i] = l; output[1][i] = r;
          output[4][i] = Number.isFinite(input[2][i]) ? input[2][i] : 0;
          output[5][i] = Number.isFinite(input[3][i]) ? input[3][i] : 0;
        } else {
          for (let channel = 0; channel < Math.min(count, 6); ++channel) {
            const sample = input[channel][i];
            output[channel][i] = Number.isFinite(sample) ? sample : 0;
          }
          output[3][i] = this.nativeLfe.tick(output[3][i]);
        }
      }
      const gain = Math.min(1, ++this.fade / this.rampFrames);
      if (gain < 1) for (let channel = 0; channel < 6; ++channel) output[channel][i] *= gain;
    }
    this.processedFrames += frames;
  }
}
`;

export const MONITOR_SURROUND_PROCESSOR_SOURCE = `${MONITOR_SURROUND_KERNEL_SOURCE}
class MonitorSurroundProcessor extends AudioWorkletProcessor {
  constructor() {
    super(); this.kernel = new MonitorSurroundKernel(sampleRate); this.lastFormat = -1; this.disposed = false;
    this.port.onmessage = event => { if (event.data?.type === 'dispose') { this.disposed = true; this.kernel.reset(); } };
  }
  process(inputs, outputs) {
    if (this.disposed) return false;
    this.kernel.process(inputs[0], outputs[0]);
    if (this.kernel.format !== this.lastFormat) {
      this.lastFormat = this.kernel.format;
      this.port.postMessage({ type: 'format', channels: this.lastFormat });
    }
    return true;
  }
}
registerProcessor('monitor-surround', MonitorSurroundProcessor);
`;
