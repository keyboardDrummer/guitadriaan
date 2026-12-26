// Guitar note detection. Pure DSP with no browser APIs, so it can be tested in Node.
// Feed it audio with push(); it calls back with note events.

export const MIN_MIDI = 40; // E2, open low string
export const MAX_MIDI = 88; // E6, 24th fret on the high string

export const midiToFreq = (m) => 440 * 2 ** ((m - 69) / 12);
export const freqToMidi = (f) => 69 + 12 * Math.log2(f / 440);

export class FFT {
  constructor(n) {
    this.n = n;
    this.re = new Float64Array(n);
    this.im = new Float64Array(n);
    this.cos = new Float64Array(n / 2);
    this.sin = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i++) {
      this.cos[i] = Math.cos((2 * Math.PI * i) / n);
      this.sin[i] = Math.sin((2 * Math.PI * i) / n);
    }
    const bits = Math.log2(n);
    this.rev = new Uint32Array(n);
    for (let i = 0; i < n; i++) this.rev[i] = (this.rev[i >> 1] >> 1) | ((i & 1) << (bits - 1));
  }

  // Magnitudes of a Hann-windowed, zero-padded frame, scaled so a sine of amplitude 1 peaks at 1.
  magnitudes(x, start, len, out = new Float32Array(this.n / 2)) {
    const { n, re, im, rev, cos, sin } = this;
    re.fill(0);
    im.fill(0);
    for (let i = 0; i < len; i++) {
      re[rev[i]] = x[start + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / len));
    }
    for (let size = 2; size <= n; size *= 2) {
      const half = size / 2;
      const step = n / size;
      for (let i = 0; i < n; i += size) {
        for (let j = 0, k = 0; j < half; j++, k += step) {
          const a = i + j;
          const b = a + half;
          const tr = re[b] * cos[k] + im[b] * sin[k];
          const ti = im[b] * cos[k] - re[b] * sin[k];
          re[b] = re[a] - tr;
          im[b] = im[a] - ti;
          re[a] += tr;
          im[a] += ti;
        }
      }
    }
    for (let i = 0; i < n / 2; i++) out[i] = (Math.hypot(re[i], im[i]) * 4) / len;
    return out;
  }
}

// YIN pitch estimate. Returns { freq, clarity } where clarity is 1 for a perfectly periodic signal.
export function yin(x, start, len, sampleRate, fMin = 76, fMax = 1400) {
  const maxLag = Math.min(Math.ceil(sampleRate / fMin), Math.floor(len / 2));
  const minLag = Math.max(2, Math.floor(sampleRate / fMax));
  const w = len - maxLag;
  const d = new Float32Array(maxLag + 1);
  d[0] = 1;
  let sum = 0;
  for (let lag = 1; lag <= maxLag; lag++) {
    let s = 0;
    for (let i = start; i < start + w; i++) {
      const e = x[i] - x[i + lag];
      s += e * e;
    }
    sum += s;
    d[lag] = sum > 0 ? (s * lag) / sum : 1;
  }
  let best = -1;
  for (let lag = minLag; lag < maxLag; lag++) {
    if (d[lag] < 0.15 && d[lag] <= d[lag + 1]) {
      best = lag;
      break;
    }
  }
  if (best < 0) {
    best = minLag;
    for (let lag = minLag; lag < maxLag; lag++) if (d[lag] < d[best]) best = lag;
  }
  const a = d[best - 1];
  const b = d[best];
  const c = d[Math.min(best + 1, maxLag)];
  const den = a - 2 * b + c;
  const shift = den > 0 ? Math.max(-0.5, Math.min(0.5, (a - c) / (2 * den))) : 0;
  return { freq: sampleRate / (best + shift), clarity: Math.max(0, 1 - b) };
}

// Strongest value within two percent of a frequency.
function peakNear(mag, freq, binHz) {
  const lo = Math.max(1, Math.floor((freq * 0.98) / binHz));
  const hi = Math.min(mag.length - 1, Math.ceil((freq * 1.02) / binHz));
  let best = 0;
  for (let i = lo; i <= hi; i++) best = Math.max(best, mag[i]);
  return best;
}

// Local maxima of a spectrum with interpolated frequencies. With `before`, each peak keeps only
// the energy it gained, so strings that were already ringing drop out.
export function spectralPeaks(mag, binHz, before = null) {
  const peaks = [];
  const last = Math.min(mag.length - 2, Math.ceil(5000 / binHz));
  let top = 0;
  for (let i = Math.floor(72 / binHz); i <= last; i++) {
    if (mag[i] <= mag[i - 1] || mag[i] < mag[i + 1]) continue;
    const den = mag[i - 1] - 2 * mag[i] + mag[i + 1];
    const shift = den < 0 ? (mag[i - 1] - mag[i + 1]) / (2 * den) : 0;
    let amp = mag[i];
    if (before) amp = Math.max(0, amp - 1.1 * Math.max(before[i - 1], before[i], before[i + 1]));
    top = Math.max(top, amp);
    peaks.push({ freq: (i + shift) * binHz, amp });
  }
  return peaks.filter((p) => p.amp > top * 0.01).map((p) => ({ freq: p.freq, amp: Math.sqrt(p.amp / top) }));
}

// Several simultaneous notes: explain all peaks at once as a sparse, non-negative mix of
// harmonic series, one per note on the fretboard, using multiplicative updates.
const HARMONICS = 12;
const COMPRESSION = 0.35; // amplitudes are raised to this power so quiet partials still count
const SPARSITY = 0.9;
const TUNING_TOLERANCE = 0.017; // about 30 cents
const ITERATIONS = 60;

export function polyphonic(peaks, { maxNotes = 6, threshold = 0.2 } = {}) {
  if (!peaks.length) return [];
  const n = peaks.length;
  const target = peaks.map((p) => p.amp ** (2 * COMPRESSION));
  const notes = [];
  for (let midi = MIN_MIDI; midi <= MAX_MIDI; midi++) {
    const f0 = midiToFreq(midi);
    const shape = new Float64Array(n);
    let energy = 0;
    let missing = 0;
    for (let h = 1; h <= HARMONICS && h * f0 < 5000; h++) {
      const freq = h * f0 * Math.sqrt(1 + 0.00006 * h * h); // strings are slightly inharmonic
      const tolerance = Math.max(freq * TUNING_TOLERANCE, 2.5);
      let best = -1;
      for (let i = 0; i < n; i++) {
        if (Math.abs(peaks[i].freq - freq) < tolerance && (best < 0 || peaks[i].amp > peaks[best].amp)) best = i;
      }
      const weight = h ** -COMPRESSION;
      energy += weight * weight;
      if (best >= 0) shape[best] += weight;
      else missing += weight * weight;
    }
    const norm = Math.sqrt(energy);
    for (let i = 0; i < n; i++) shape[i] /= norm;
    notes.push({ midi, shape, missing: missing / energy, gain: 0.1 });
  }

  const model = new Float64Array(n);
  for (let it = 0; it < ITERATIONS; it++) {
    model.fill(0);
    for (const { shape, gain } of notes) for (let i = 0; i < n; i++) model[i] += gain * shape[i];
    for (const note of notes) {
      let up = 0;
      let down = SPARSITY + note.gain * note.missing;
      for (let i = 0; i < n; i++) {
        up += note.shape[i] * target[i];
        down += note.shape[i] * model[i];
      }
      note.gain *= up / down;
    }
  }
  const top = Math.max(...notes.map((note) => note.gain));
  return notes
    .filter((note) => note.gain > threshold * top)
    .sort((a, b) => b.gain - a.gain)
    .slice(0, maxNotes)
    .map((note) => note.midi)
    .sort((a, b) => a - b);
}

// How much of what an attack added belongs to the harmonics of its notes, from 0 to 1.
// Strings score high; knocks, coughs and other noise spread their energy everywhere.
export function purity(after, before, binHz, midis, blurHz, tunings) {
  const first = Math.floor(72 / binHz);
  const last = Math.min(after.length, Math.floor(5000 / binHz));
  let total = 0;
  const inside = tunings.map((cents) => ({ roots: midis.map((m) => midiToFreq(m + cents / 100)), sum: 0 }));
  for (let i = first; i < last; i++) {
    const gain = Math.max(0, after[i] - before[i]) ** 2;
    if (!gain) continue;
    total += gain;
    const freq = i * binHz;
    const reach = Math.max(blurHz, freq * 0.012);
    for (const tuning of inside) {
      const near = tuning.roots.some((f0) => {
        const h = Math.round(freq / f0);
        return h >= 1 && Math.abs(freq - h * f0) < reach;
      });
      if (near) tuning.sum += gain;
    }
  }
  return total ? Math.max(...inside.map((t) => t.sum)) / total : 0;
}

// How far the first partials of these notes lie from where a string would put them, in cents:
// on average (the tuning) and around that average. Alarms, creaks and voices rarely fit a string.
export function misfit(mag, binHz, midis) {
  let weight = 0;
  let sum = 0;
  let squares = 0;
  for (const midi of midis) {
    for (let h = 1; h <= 5; h++) {
      const freq = h * midiToFreq(midi) * Math.sqrt(1 + 0.00006 * h * h);
      let top = Math.max(1, Math.floor((freq * 0.965) / binHz));
      for (let i = top; i <= Math.min(mag.length - 2, (freq * 1.035) / binHz); i++) if (mag[i] > mag[top]) top = i;
      const den = mag[top - 1] - 2 * mag[top] + mag[top + 1];
      const shift = den < 0 ? (mag[top - 1] - mag[top + 1]) / (2 * den) : 0;
      const cents = 1200 * Math.log2(((top + shift) * binHz) / freq);
      const energy = mag[top] ** 2;
      weight += energy;
      sum += energy * cents;
      squares += energy * cents * cents;
    }
  }
  if (!weight) return { offset: 0, spread: 0 };
  const offset = sum / weight;
  return { offset, spread: Math.sqrt(Math.max(0, squares / weight - offset * offset)) };
}

export class GuitarDetector {
  // onEvent receives { type: 'note', id, time, midis, velocity }, { type: 'end', id, time }
  // and { type: 'frame', time, level, midi, cents }.
  constructor(sampleRate, onEvent, { sensitivity = 0.5, minLevel = 0, minPurity = 0.6, maxMisfit = Infinity, cents = null } = {}) {
    this.sr = sampleRate;
    this.onEvent = onEvent;
    this.sensitivity = sensitivity;
    this.minLevel = minLevel;
    this.minPurity = minPurity;
    this.maxMisfit = maxMisfit;
    // A guitar tuned slightly high or low is heard as if it were recorded at another speed.
    this.cents = cents ?? 0;
    // While the tuning is unknown, allow for a few when judging whether a sound is a string.
    this.tunings = cents === null ? [-40, -20, 0, 20, 40] : [0];
    this.pitchRate = sampleRate / 2 ** (this.cents / 1200);
    this.hop = 512;
    this.size = 1 << 16;
    this.buf = new Float32Array(this.size * 2); // written twice so any window is contiguous
    this.total = 0;
    this.nextHop = this.hop;
    this.fluxLen = 1024;
    this.fluxFFT = new FFT(1024);
    this.chordFFT = new FFT(16384);
    this.floor = null;
    this.prevLogs = [];
    this.flux = [];
    this.levels = [];
    this.pending = null;
    this.current = null;
    this.lastOnset = -1;
    this.id = 0;
    this.bend = null;
  }

  // Lowest RMS level that counts as playing.
  get gate() {
    return 0.012 * 10 ** (-1.6 * this.sensitivity);
  }

  // Index in buf of absolute sample s, contiguous for one ring length after it.
  at(s) {
    return ((s % this.size) + this.size) % this.size;
  }

  push(chunk) {
    for (let i = 0; i < chunk.length; i++) {
      const p = this.total % this.size;
      this.buf[p] = this.buf[p + this.size] = chunk[i];
      this.total++;
      if (this.total === this.nextHop) {
        this.nextHop += this.hop;
        this.analyse();
      }
    }
  }

  analyse() {
    const now = this.total;
    if (now < 4096) return;
    const { sr, hop } = this;

    let sq = 0;
    const s0 = this.at(now - 1024);
    for (let i = 0; i < 1024; i++) sq += this.buf[s0 + i] ** 2;
    const level = Math.sqrt(sq / 1024);
    this.levels.push(level);
    if (this.levels.length > 40) this.levels.shift();

    this.detectOnset(now, level);

    if (this.pending && now - this.pending.sample >= 0.18 * sr) this.finish(now);

    // Continuous monophonic pitch, for the tuner and for hammer-ons, pull-offs and slides.
    let midi = null;
    let cents = 0;
    if (level > this.gate * 0.6) {
      const p = this.pitch(now);
      if (p.clarity > 0.88) {
        const exact = freqToMidi(p.freq);
        midi = Math.round(exact);
        cents = Math.round((exact - midi) * 100);
        if (midi < MIN_MIDI - 1 || midi > MAX_MIDI) midi = null;
      }
    }
    this.trackLegato(now, midi, cents);
    this.trackEnd(now, level);
    this.onEvent({ type: 'frame', time: now / sr, level, midi, cents: cents + this.cents });
  }

  pitch(now) {
    // Halving the sample rate makes YIN four times cheaper.
    const len = 1200;
    const x = new Float32Array(len);
    const s = this.at(now - len * 2);
    for (let i = 0; i < len; i++) x[i] = (this.buf[s + 2 * i] + this.buf[s + 2 * i + 1]) / 2;
    return yin(x, 0, len, this.pitchRate / 2);
  }

  // A slower, more exact pitch for tuning a string, also well below the lowest note. Null if unclear.
  tuning() {
    const len = 2400;
    if (this.total < len * 2 || !(this.levels.at(-1) > this.gate * 0.6)) return null;
    const x = new Float32Array(len);
    const s = this.at(this.total - len * 2);
    for (let i = 0; i < len; i++) x[i] = (this.buf[s + 2 * i] + this.buf[s + 2 * i + 1]) / 2;
    const { freq, clarity } = yin(x, 0, len, this.sr / 2, 55, 700);
    return clarity > 0.9 ? freqToMidi(freq) : null;
  }

  detectOnset(now, level) {
    const mag = this.fluxFFT.magnitudes(this.buf, this.at(now - this.fluxLen), this.fluxLen);
    const binHz = this.sr / this.fluxLen;
    const lo = Math.max(1, Math.floor(70 / binHz));
    const hi = Math.floor(8000 / binHz);
    // Loudness is measured relative to each band's own background noise.
    if (!this.floor) this.floor = new Float32Array(mag.length).fill(this.gate * 0.05);
    const logs = new Float32Array(mag.length);
    const minFloor = this.gate * 0.05;
    for (let k = lo; k < hi; k++) {
      const f = this.floor[k];
      this.floor[k] = Math.max(minFloor, mag[k] < f ? f * 0.9 + mag[k] * 0.1 : f * 1.001);
      logs[k] = Math.log1p(mag[k] / (this.floor[k] * 4));
    }
    this.prevLogs.push(logs);
    if (this.prevLogs.length < 3) {
      this.flux.push(0);
      return;
    }
    const before = this.prevLogs.shift();
    let sum = 0;
    for (let k = lo; k < hi; k++) sum += Math.max(0, logs[k] - before[k]);
    this.flux.push(sum / (hi - lo));
    if (this.flux.length > 24) this.flux.shift();

    // Look for a peak one frame back.
    const n = this.flux.length;
    if (n < 4) return;
    const v = this.flux[n - 2];
    if (v < this.flux[n - 1] || v < this.flux[n - 3]) return;
    const history = this.flux.slice(0, n - 3).sort((a, b) => a - b);
    const median = history[history.length >> 1] ?? 0;
    if (v < 0.06 + median * 1.4) return;
    if (level < this.gate) return;
    const sample = now - this.hop - this.fluxLen / 2;
    if (this.lastOnset >= 0 && sample - this.lastOnset < 0.07 * this.sr) return;
    // The attack must add energy, which rules out strings squeaking under ringing notes.
    const quietest = Math.min(...this.levels.slice(-6));
    if (level < quietest * 1.04) return;

    if (this.pending) this.finish(sample);
    this.lastOnset = sample;
    this.pending = { sample };
  }

  finish(until) {
    const { sr } = this;
    const { sample } = this.pending;
    this.pending = null;
    const from = sample + Math.round(0.008 * sr);
    const len = Math.min(until - from, 8192);
    if (len < 0.045 * sr) return;

    const after = this.chordFFT.magnitudes(this.buf, this.at(from), len);
    const start = Math.max(0, sample - Math.round(0.012 * sr) - len);
    const before = this.chordFFT.magnitudes(this.buf, this.at(start), len);
    const binHz = this.pitchRate / this.chordFFT.n;
    const midis = this.identify(from, len, after, before, binHz);
    if (!midis.length) return;
    // A second opinion for callers that know what to expect: only what this attack added. It finds
    // quiet notes under a loud ringing bass, but is less sure about the same note played again.
    const gains = spectralPeaks(after, binHz, before);
    const added = this.growth(after, before, midis, binHz) > 1.8 ? midis : polyphonic(gains);
    const gainedAt = (midi) => {
      const f0 = midiToFreq(midi);
      return gains.some((p) => p.amp > 0.35 && Math.abs(p.freq / f0 - 1) < 0.02);
    };

    let peak = 0;
    for (const l of this.levels.slice(-Math.ceil((this.total - sample) / this.hop) - 1)) peak = Math.max(peak, l);
    // Sounds that are too soft or not string-like are not the guitar; what was ringing rings on.
    // A shorter recording gives blurrier harmonics.
    const pure = purity(after, before, binHz, midis, (1.6 * sr) / len, this.tunings);
    // A string plucked again while it rings adds little, and part of that is the pluck itself. But it
    // does get louder again, which a knock would not do.
    const again = this.current?.midis.length === 1 && midis.length === 1 && midis[0] === this.current.midis[0];
    const grown = again && this.pluckedAgain(sample, until, midis, binHz);
    const { offset, spread } = misfit(after, binHz, midis);
    if (peak < this.minLevel || (pure < this.minPurity && !grown) || Math.hypot(offset, spread) > this.maxMisfit) return;
    if (this.current) this.end(sample);
    const struck = midis.length === 1 ? this.struck(sample, until, midis[0], binHz) : 1;
    this.emit(sample, midis, peak, { struck, added, gainedAt, purity: pure, offset, spread });
  }

  identify(from, len, after, before, binHz) {
    // One clear pitch throughout the note: trust YIN.
    const single = this.singlePitch(from, len);
    if (single !== null && this.soundsSingle(after, single, binHz)) return [single];

    // Otherwise look only at what the attack added, so strings still ringing are left out.
    let added = 0;
    let all = 0;
    for (let i = 0; i < after.length; i++) {
      added += Math.max(0, after[i] - before[i] * 1.1) ** 2;
      all += after[i] ** 2;
    }
    const peaks = spectralPeaks(after, binHz, added > all * 0.05 ? before : null);
    return polyphonic(peaks);
  }

  // Compares the note just before the attack with just after it, past the noise of the pluck.
  pluckedAgain(sample, until, midis, binHz) {
    const around = this.around(sample, until);
    return !!around && this.growth(...around, midis, binHz) > 1.25;
  }

  // The share of a note's partials that got louder: nearly all when its own string was plucked, but
  // few when another note is mistaken for a string that rings on.
  struck(sample, until, midi, binHz) {
    const around = this.around(sample, until);
    if (!around) return 0;
    const partials = [1, 2, 3, 4, 5, 6].map((h) => around.map((mag) => peakNear(mag, h * midiToFreq(midi), binHz)));
    const loudest = Math.max(...partials.map(([now]) => now));
    const clear = partials.filter(([now]) => now > 0.1 * loudest);
    return clear.filter(([now, then]) => now > 1.15 * then).length / clear.length;
  }

  // The spectrum just after an attack and just before it.
  around(sample, until) {
    const len = 2048;
    const from = sample + Math.round(0.025 * this.sr);
    if (from + len > until) return null;
    return [from, sample - Math.round(0.012 * this.sr) - len].map((s) => this.chordFFT.magnitudes(this.buf, this.at(s), len));
  }

  // How much louder the attack made these notes' own partials, as a ratio of energy.
  growth(after, before, midis, binHz) {
    let now = 0;
    let then = 0;
    for (const midi of midis) {
      for (let h = 1; h <= 6; h++) {
        now += peakNear(after, h * midiToFreq(midi), binHz) ** 2;
        then += peakNear(before, h * midiToFreq(midi), binHz) ** 2;
      }
    }
    return now / (then + 1e-12);
  }

  singlePitch(from, len) {
    const n = 1200;
    const votes = new Map();
    let frames = 0;
    for (let off = Math.min(len - n * 2, Math.round(0.02 * this.sr)); off + n * 2 <= len; off += 1024) {
      if (off < 0) break;
      frames++;
      const p = this.pitch(from + off + n * 2);
      if (p.clarity < 0.88) continue;
      const m = Math.round(freqToMidi(p.freq));
      votes.set(m, (votes.get(m) ?? 0) + 1);
    }
    for (const [m, c] of votes) {
      if (c >= frames * 0.7 && m >= MIN_MIDI && m <= MAX_MIDI) return m;
    }
    return null;
  }

  // Two notes a fifth apart are periodic an octave down. Such a phantom lacks its own harmonics.
  soundsSingle(mag, midi, binHz) {
    const f0 = midiToFreq(midi);
    const a = [];
    for (let h = 1; h <= 7; h++) a.push(peakNear(mag, h * f0, binHz));
    const top = Math.max(...a);
    return !(a[0] < top * 0.04 && a[4] < top * 0.04);
  }

  trackLegato(now, midi, cents) {
    const c = this.current;
    if (!c || this.pending || c.midis.length > 1 || midi === null || midi < MIN_MIDI || midi === c.midis[0] || Math.abs(cents) > 35) {
      this.bend = null;
      return;
    }
    // Octave jumps are nearly always the estimator changing its mind about a decaying string.
    if (Math.abs(midi - c.midis[0]) % 12 === 0 || Math.abs(midi - c.midis[0]) > 7) return;
    if (!this.bend || this.bend.midi !== midi) this.bend = { midi, count: 0, sample: now - 1200 };
    if (++this.bend.count * this.hop < 0.06 * this.sr || this.levels.at(-1) < this.minLevel * 0.5) return;
    const { sample } = this.bend;
    this.bend = null;
    this.end(sample);
    this.emit(sample, [midi], this.levels.at(-1), { legato: true });
  }

  trackEnd(now, level) {
    const c = this.current;
    if (!c || this.pending) return;
    c.peak = Math.max(c.peak, level);
    c.quiet = level < Math.max(this.gate * 0.5, c.peak * 0.04) ? c.quiet + 1 : 0;
    if (c.quiet >= 4) this.end(now - 4 * this.hop);
  }

  emit(sample, midis, peak, details) {
    this.current = { id: ++this.id, midis, peak, quiet: 0 };
    this.onEvent({ type: 'note', id: this.id, time: sample / this.sr, midis, velocity: peak, ...details });
  }

  end(sample) {
    if (!this.current) return;
    this.onEvent({ type: 'end', id: this.current.id, time: sample / this.sr });
    this.current = null;
  }

  // Report anything still in progress, for when listening stops.
  flush() {
    if (this.pending) this.finish(this.total);
    this.end(this.total);
  }
}
