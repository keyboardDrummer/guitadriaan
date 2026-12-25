// Learns what this guitar sounds like through this microphone from a few notes played on their own,
// so that quieter sounds and sounds unlike a string can be ignored afterwards.

export const CALIBRATION_NOTES = 5;
const SPREAD = 5; // notes of one player differ in level by less than this factor

const median = (list) => {
  const sorted = [...list].sort((a, b) => a - b);
  return sorted[sorted.length >> 1];
};

export class Calibration {
  constructor() {
    this.heard = [];
    this.levels = []; // recent levels while nothing was being played
    this.cents = [];
  }

  // Feed it every detector event. Returns the profile once enough notes were heard, else null.
  hear(event) {
    if (event.type === 'frame') {
      if (event.midi === null) this.levels.push(event.level);
      else if (this.notes.length) this.cents.push({ midi: event.midi, cents: event.cents });
      return null;
    }
    if (event.type !== 'note' || event.legato) return null;
    if (event.midis.length === 1 && event.purity > 0.75) this.heard.push(event);
    return this.notes.length >= CALIBRATION_NOTES ? this.profile() : null;
  }

  // The loudest sounds are taken to be the guitar. A quiet noise heard earlier drops out by itself.
  get notes() {
    const loudest = Math.max(0, ...this.heard.map((n) => n.velocity));
    return this.heard.filter((n) => n.velocity * SPREAD > loudest);
  }

  profile() {
    const { notes } = this;
    const typical = median(notes.map((n) => n.velocity));
    const softest = Math.min(...notes.map((n) => n.velocity));
    const played = new Set(notes.map((n) => n.midis[0]));
    const offsets = this.cents.filter((c) => played.has(c.midi)).map((c) => c.cents);
    // The room between notes, ignoring the odd bang.
    const quiet = [...this.levels].sort((a, b) => a - b);
    const ambient = quiet.length ? quiet[Math.floor(quiet.length * 0.5)] : 0;
    // Leave room for soft playing, but stay above the room.
    const wanted = Math.min(typical * 0.2, softest * 0.5);
    return {
      minLevel: Math.min(softest * 0.7, Math.max(wanted, ambient * 3)),
      minPurity: Math.min(0.75, 0.85 * Math.min(...notes.map((n) => n.purity))),
      cents: offsets.length > 20 ? median(offsets) : null,
      noisy: ambient * 3 > softest * 0.7,
    };
  }
}
