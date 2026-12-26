// Setting up for one guitar and microphone: first the quiet room, then each open string by itself.
// From that it learns which sounds to ignore afterwards.
import { OPEN_STRINGS } from './guitar.js';

export const QUIET_SECONDS = 3;
export const PLUCKS = 2; // how often each string has to be heard
export const STRINGS = [...OPEN_STRINGS].reverse(); // from the low E string to the high one

const median = (list) => {
  const sorted = [...list].sort((a, b) => a - b);
  return sorted[sorted.length >> 1];
};

export class Calibration {
  constructor() {
    this.strings = STRINGS.map((midi) => ({ midi, plucks: [], cents: null }));
    this.go(0);
  }

  // Step 0 is the quiet room, steps 1 to 6 are the strings.
  go(step) {
    this.step = step;
    this.readings = [];
    if (step === 0) this.listenAgain();
  }

  listenAgain() {
    this.levels = [];
    this.bangs = [];
    this.since = null;
    this.quietFor = 0;
  }

  get string() {
    return this.strings[this.step - 1];
  }

  // Feed it every detector event. In the quiet step it answers 'guitar' if someone plays after all.
  hear(event) {
    if (this.step === 0) {
      if (event.type === 'frame') {
        this.since ??= event.time;
        this.quietFor = event.time - this.since;
        this.levels.push(event.level);
      } else if (event.type === 'note' && !event.legato) {
        const likeString = event.purity > 0.9 && Math.hypot(event.offset, event.spread) < 15;
        if (likeString) {
          this.listenAgain();
          return 'guitar';
        }
        this.bangs.push(event.velocity);
      }
    } else if (event.type === 'note' && !event.legato && event.midis.length === 1 && event.midis[0] === this.string.midi) {
      this.string.plucks.push(event);
    }
    return null;
  }

  // The pitch sounding now, as a fractional note number. Returns the cents from the wanted string.
  tune(pitch) {
    // A fading string can sound mostly an octave up. No other open string is there.
    const octaveUp = Math.abs(pitch - this.string.midi - 12) < 0.6;
    this.readings = [...this.readings, octaveUp ? pitch - 12 : pitch].slice(-7);
    const cents = Math.round((median(this.readings) - this.string.midi) * 100);
    this.string.cents = cents;
    return cents;
  }

  // Whether this step has heard enough. Only the player decides to move on.
  get ready() {
    if (this.step === 0) return this.quietFor >= QUIET_SECONDS;
    const { plucks, cents } = this.string;
    return plucks.length >= PLUCKS && cents !== null && Math.abs(cents) < 50;
  }

  profile() {
    // Earlier plucks may be from before the string was tuned.
    const plucks = this.strings.flatMap((s) => s.plucks.slice(-PLUCKS));
    const levels = plucks.map((p) => p.velocity);
    const softest = Math.min(...levels);
    const cents = median(this.strings.map((s) => s.cents));
    const room = median(this.levels);
    const wanted = Math.min(median(levels) * 0.2, softest * 0.5);
    // One bang while it should be quiet must not make the app deaf to soft playing.
    const bangs = Math.min(softest * 0.4, Math.max(0, ...this.bangs) * 1.1);
    const misfit = Math.max(...plucks.map((p) => Math.hypot(p.offset - cents, p.spread)));
    return {
      // Leave room for soft playing, but stay above the room.
      minLevel: Math.min(softest * 0.7, Math.max(wanted, bangs, room * 3)),
      minPurity: Math.min(0.75, 0.85 * Math.min(...plucks.map((p) => p.purity))),
      maxMisfit: Math.max(25, Math.min(35, misfit * 1.3)),
      cents,
      noisy: room * 3 > softest * 0.7,
    };
  }
}
