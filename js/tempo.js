// Follows the tempo of someone playing a known piece. Positions are in ticks, 12 to a quarter note.

const WINDOW = 7; // notes used to measure the tempo, a little over two beats of triplets

export class TempoTracker {
  constructor() {
    this.reset();
  }

  reset() {
    this.points = [];
    this.perTick = null; // seconds
    this.odd = 0;
    this.stirred = -Infinity;
    this.gaps = new Map(); // tick -> { ticks, seconds } since the note before, hesitations left out
  }

  // Seconds per tick, as far as the next note can be expected at that pace.
  get steady() {
    return this.odd < 2 ? this.perTick : null;
  }

  // Beats per minute over a stretch of the piece, or null when too little of it was played.
  between(from, to, least = 12) {
    let ticks = 0;
    let seconds = 0;
    for (const [tick, gap] of this.gaps) {
      if (tick > to || tick - gap.ticks < from) continue;
      ticks += gap.ticks;
      seconds += gap.seconds;
    }
    return ticks >= least ? (5 * ticks) / seconds : null;
  }

  // When the player should reach a position further on, in seconds.
  timeOf(tick) {
    const last = this.points.at(-1);
    return last && this.steady ? last.time + (tick - last.tick) * this.steady : null;
  }

  get bpm() {
    return this.perTick ? 60 / this.perTick / 12 : null;
  }

  // A right note: where it is in the piece, when it was played, and its step number.
  hear(tick, time, index) {
    const last = this.points.at(-1);
    const point = { tick, time, index };
    if (last) {
      const ticks = tick - last.tick;
      const pace = (time - last.time) / ticks;
      // After a longer gap only the known tempo can tell whether the player kept going.
      const kept = this.perTick && ticks <= 54 && Math.abs(Math.log(pace / this.perTick)) < 0.12;
      if (ticks <= 0 || (ticks > 24 && !kept)) {
        this.points = [point]; // jumped elsewhere in the piece
        return;
      }
      const ratio = this.perTick ? pace / this.perTick : 1;
      if (ratio > 1.6 || ratio < 0.55) {
        // One odd gap is a hesitation or a mistake. Two in a row are a new tempo.
        this.odd++;
        this.points = this.odd > 1 ? [last, point] : [point];
        if (this.odd > 1) this.perTick = pace;
        return;
      }
    }
    this.odd = 0;
    if (last) this.gaps.set(tick, { ticks: tick - last.tick, seconds: time - last.time });
    this.points.push(point);
    if (this.points.length > WINDOW) this.points.shift();
    if (this.points.length < 4) return;
    this.perTick = this.slope();
  }

  // Least squares fit of time against position.
  slope() {
    const n = this.points.length;
    const tick = this.points.reduce((s, p) => s + p.tick, 0) / n;
    const time = this.points.reduce((s, p) => s + p.time, 0) / n;
    let up = 0;
    let down = 0;
    for (const p of this.points) {
      up += (p.tick - tick) * (p.time - time);
      down += (p.tick - tick) ** 2;
    }
    return up / down;
  }

  // Something was heard, right or not, so the player is still playing.
  stir(time) {
    this.stirred = time;
  }

  // Until when to believe that the player goes on at this tempo, while the score waits for `next`:
  // a beat after the last sound, but no more than a bar without a right note.
  until(next) {
    const last = this.points.at(-1);
    const due = last.time + (next - last.tick) * this.perTick;
    const heard = Math.min(this.stirred, last.time + 36 * this.perTick);
    // Notes are recognised a moment after they sound.
    return Math.max(due, heard + 12 * this.perTick) + 0.45;
  }

  // Where the player is now. `next` is the position of the note the score is waiting for.
  position(time, next) {
    const last = this.points.at(-1);
    // When the player really has stopped, the line goes back to wait at the next note.
    if (!last || !this.perTick || next <= last.tick || time > this.until(next)) return next;
    return last.tick + (time - last.time) / this.perTick;
  }
}

// A metronome that goes along with the player: its beats follow the notes, but the tempo it
// shows only changes at each new bar.
export class Metronome {
  constructor(barTicks) {
    this.barTicks = barTicks;
    this.reset();
  }

  reset() {
    this.perTick = null; // seconds, for this bar
    this.pace = null; // the same, but closer to how the player goes right now
    this.bar = null;
    this.tempos = new Map(); // bar -> beats per minute
    this.from = null; // { tick, time } from which the beats are counted
  }

  get bpm() {
    return this.perTick ? 60 / this.perTick / 12 : null;
  }

  // When a position in the piece comes by, in seconds.
  timeOf(tick) {
    return this.pace ? this.from.time + (tick - this.from.tick) * this.pace : null;
  }

  // The first beat from `time` on. When the beats have just been moved, the one that sounded last,
  // at `before`, does not come again.
  nextBeat(time, before = -Infinity) {
    const from = Math.max(time, before + 6 * this.pace);
    return Math.ceil((this.from.tick + (from - this.from.time) / this.pace) / 12);
  }

  // To be told after every right note.
  follow(tracker) {
    const last = tracker.points.at(-1);
    if (!last || !tracker.steady) return;
    const bar = Math.floor(last.tick / this.barTicks);
    if (bar !== this.bar) {
      if (!this.perTick && tracker.points.length < 4) return;
      const start = bar * this.barTicks;
      // After a jump, the bar before this one was played some other time.
      const bpm = this.bar === null || bar === this.bar + 1 ? tracker.between(start - this.barTicks, start, this.barTicks * 0.6) : null;
      this.perTick = bpm ? 5 / bpm : (this.bar !== null && tracker.points.length < 4 && this.perTick) || tracker.steady;
      this.bar = bar;
      this.tempos.set(bar, this.bpm);
    }
    // The beats are lined up with the player again after every note. The middle one of the last
    // three counts, so that a single uneven note does not move them.
    this.pace = 0.25 * this.perTick + 0.75 * tracker.steady;
    const starts = tracker.points.slice(-3).map((p) => p.time + (last.tick - p.tick) * this.pace).sort((a, b) => a - b);
    this.from = { tick: last.tick, time: starts[starts.length >> 1] };
  }
}
