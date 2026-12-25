// A small plucked-string synthesiser (Karplus-Strong) for the demo and for playback.
import { midiToFreq } from './detector.js';

export function pluck(midi, seconds, sampleRate, random = Math.random) {
  const out = new Float32Array(Math.ceil(seconds * sampleRate));
  const period = sampleRate / midiToFreq(midi);
  const size = Math.floor(period - 0.5);
  const frac = period - 0.5 - size;
  const stretch = (1 - frac) / (1 + frac); // all-pass that supplies the fractional delay
  const line = new Float32Array(size);
  // Partials of a string plucked a fifth of the way along, with a little natural variation.
  for (let h = 1; h <= 24 && h < size / 2; h++) {
    const amp = (Math.sin((h * Math.PI) / 5) / h ** 1.1) * (0.85 + 0.3 * random());
    const phase = random() * 0.8;
    for (let i = 0; i < size; i++) line[i] += 0.6 * amp * Math.sin((2 * Math.PI * h * i) / size + phase);
  }
  const loss = 0.001 ** (period / sampleRate / (4.5 - (midi - 40) * 0.05));
  let prev = 0;
  let apIn = 0;
  let apOut = 0;
  const fade = 0.02 * sampleRate;
  for (let i = 0, p = 0; i < out.length; i++) {
    const v = line[p];
    out[i] = v * Math.min(1, (out.length - i) / fade);
    const low = loss * 0.5 * (v + prev);
    prev = v;
    apOut = stretch * low + apIn - stretch * apOut;
    apIn = low;
    line[p] = apOut;
    p = (p + 1) % size;
  }
  return out;
}

// notes: [{ time, duration, midis }]
export function render(notes, sampleRate, random) {
  const length = Math.max(...notes.map((n) => n.time + n.duration)) + 0.5;
  const out = new Float32Array(Math.ceil(length * sampleRate));
  for (const n of notes) {
    n.midis.forEach((midi, i) => {
      const at = Math.round((n.time + i * 0.01) * sampleRate);
      const tone = pluck(midi, n.duration, sampleRate, random);
      const gain = 0.5 / Math.sqrt(n.midis.length);
      for (let j = 0; j < tone.length && at + j < out.length; j++) out[at + j] += tone[j] * gain;
    });
  }
  return out;
}

// Ode to Joy (Beethoven, 1824) with closing chords, as [quarter notes, pitches].
const ODE = [
  [1, 64], [1, 64], [1, 65], [1, 67], [1, 67], [1, 65], [1, 64], [1, 62],
  [1, 60], [1, 60], [1, 62], [1, 64], [1.5, 64], [0.5, 62], [2, 62],
  [1, 64], [1, 64], [1, 65], [1, 67], [1, 67], [1, 65], [1, 64], [1, 62],
  [1, 60], [1, 60], [1, 62], [1, 64], [1.5, 62], [0.5, 60], [2, 60],
  [2, [43, 50, 55, 59]], [2, [48, 55, 64]],
];

export function demoNotes(bpm = 112, start = 0.5) {
  let time = start;
  return ODE.map(([beats, pitch]) => {
    const duration = (beats * 60) / bpm;
    const note = { time, duration, midis: [pitch].flat() };
    time += duration;
    return note;
  });
}
