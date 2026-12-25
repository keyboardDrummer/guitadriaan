// Note names, fingerings and chord names.
import { MIN_MIDI } from './detector.js';

export const OPEN_STRINGS = [64, 59, 55, 50, 45, 40]; // string 1 (high E) to string 6 (low E)
export const FRETS = 24;

const SHARPS = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const FLATS = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'];

export const pitchClass = (midi, flats = false) => (flats ? FLATS : SHARPS)[midi % 12];
export const octave = (midi) => Math.floor(midi / 12) - 1;

// Picks a string and fret for every note, staying close to the previous hand position.
export function fingering(midis, hand = 1) {
  const notes = midis.filter((m) => m >= MIN_MIDI).sort((a, b) => b - a);
  let best = null;
  const place = (i, used, picked) => {
    if (i === notes.length) {
      const fretted = picked.filter((p) => p.fret > 0).map((p) => p.fret);
      const low = fretted.length ? Math.min(...fretted) : null;
      const span = fretted.length ? Math.max(...fretted) - low : 0;
      let cost = span > 4 ? 100 * (span - 4) : span * 0.5;
      for (const f of fretted) {
        cost += f * 0.15 / fretted.length;
        // The hand covers about four frets without moving.
        cost += (Math.max(0, hand - f) + Math.max(0, f - hand - 3)) / fretted.length;
      }
      if (!best || cost < best.cost) best = { cost, picked: [...picked], low };
      return;
    }
    for (let s = 0; s < 6; s++) {
      const fret = notes[i] - OPEN_STRINGS[s];
      if (fret < 0 || fret > FRETS || used & (1 << s)) continue;
      picked.push({ string: s + 1, fret, midi: notes[i] });
      place(i + 1, used | (1 << s), picked);
      picked.pop();
    }
  };
  place(0, 0, []);
  // More notes than fit on the neck: drop the lowest and try again.
  if (!best) return notes.length > 1 ? fingering(notes.slice(0, -1), hand) : { positions: [], hand };
  let next = hand;
  if (best.low !== null) {
    const high = Math.max(...best.picked.map((p) => p.fret));
    if (best.low < hand) next = best.low;
    else if (high > hand + 3) next = Math.max(1, high - 3);
  }
  return { positions: best.picked, hand: next };
}

const CHORDS = [
  ['', [0, 4, 7]],
  ['m', [0, 3, 7]],
  ['7', [0, 4, 7, 10]],
  ['m7', [0, 3, 7, 10]],
  ['maj7', [0, 4, 7, 11]],
  ['sus4', [0, 5, 7]],
  ['sus2', [0, 2, 7]],
  ['dim', [0, 3, 6]],
  ['aug', [0, 4, 8]],
  ['5', [0, 7]],
];

export function chordName(midis, flats = false) {
  const classes = [...new Set(midis.map((m) => m % 12))];
  if (classes.length < 2) return null;
  const bass = Math.min(...midis) % 12;
  const roots = [bass, ...classes.filter((c) => c !== bass)];
  for (const root of roots) {
    const shape = classes.map((c) => (c - root + 12) % 12).sort((a, b) => a - b).join();
    const match = CHORDS.find(([, tones]) => tones.join() === shape);
    if (match) return pitchClass(root, flats) + match[0] + (root === bass ? '' : `/${pitchClass(bass, flats)}`);
  }
  return null;
}
