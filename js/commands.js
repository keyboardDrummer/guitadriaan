// Steering the app with the guitar: the same open string three times in a row is a command.
// None of the pieces have that in them.
const TIMES = 3;
const LONGEST = 1.3; // seconds between two of the plucks
const STRUCK = 0.5; // how much of the string's sound the last two plucks must have made louder, on average
const SHORTEST = 0.12; // one pluck can be heard twice

export const COMMANDS = [
  { id: 'pause', letter: 'E', midis: [40, 64] },
  { id: 'back', letter: 'A', midis: [45] },
  { id: 'repeat', letter: 'D', midis: [50] },
  { id: 'restart', letter: 'G', midis: [55] },
  { id: 'tick', letter: 'B', midis: [59] },
];

export class Commands {
  constructor() {
    this.reset();
  }

  reset() {
    this.midi = null;
    this.count = 0;
    this.struck = 0;
    this.time = -Infinity;
  }

  // The command being played, and how many of its plucks were heard.
  get started() {
    return this.count ? COMMANDS.find((c) => c.midis.includes(this.midi)) : null;
  }

  // Is one more pluck likely to complete it?
  get nearly() {
    return this.count === TIMES - 1 && this.struck >= STRUCK;
  }

  // Forgets plucks that were not followed up.
  expire(time) {
    if (time - this.time > LONGEST) this.reset();
  }

  // Takes every note event. Returns the command that it completes, or null.
  hear({ midis, added = midis, struck = 1, time, legato = false }) {
    if (legato || time - this.time < SHORTEST) return null;
    this.expire(time);
    // A string plucked again is sometimes heard with its own octave.
    // With others ringing, what was added tells which one was plucked.
    const plucked = midis.length > 1 && added.length ? added : midis;
    const [midi] = plucked;
    const alone = plucked.every((m) => m === midi || m === midi + 12);
    if (!alone || !COMMANDS.some((c) => c.midis.includes(midi))) {
      this.reset();
      return null;
    }
    this.count = midi === this.midi ? this.count + 1 : 1;
    this.midi = midi;
    this.time = time;
    // Another note can be mistaken for a string that rings on. That is music, not a command.
    const sure = this.struck + struck >= 2 * STRUCK;
    this.struck = struck;
    if (this.count < TIMES || !sure) return null;
    const command = this.started;
    this.reset();
    return command.id;
  }
}
