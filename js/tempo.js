// Follows the tempo of someone playing a known piece. Positions are in ticks, 12 to a quarter note.

const WINDOW = 7; // notes used to measure the tempo, a little over two beats of triplets
const CHANGE = 0.08; // a smaller difference in tempo is ordinary human timing

export class TempoTracker {
  constructor() {
    this.reset();
  }

  reset() {
    this.points = [];
    this.perTick = null; // seconds
    this.reference = null; // the tempo the last mark was compared with
    this.marks = new Map(); // step index -> { faster, bpm }
    this.odd = 0;
    this.changed = 0;
    this.gaps = new Map(); // tick -> { ticks, seconds } since the note before, hesitations left out
    this.base = null; // the first tempo measured, for drawing the others against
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
      if (ticks <= 0 || ticks > 24) {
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
    this.base ??= this.bpm;
    if (this.points.length === WINDOW) this.compare();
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

  compare() {
    this.reference ??= this.perTick;
    const speed = this.reference / this.perTick;
    this.changed = Math.abs(Math.log(speed)) > Math.log(1 + CHANGE) ? this.changed + 1 : 0;
    if (this.changed < 4) return;
    // By now most of the notes measured are in the new tempo; it began near the first of them.
    this.marks.set(this.points[1].index, { faster: speed > 1, bpm: Math.round(this.bpm) });
    this.reference = this.perTick;
    this.changed = 0;
  }

  // Where the player is now. `next` is the position of the note the score is waiting for.
  position(time, next) {
    const last = this.points.at(-1);
    if (!last || !this.perTick || next <= last.tick) return next;
    const passed = time - last.time;
    // Notes are recognised a moment after they sound, so the line may run on a little. When the
    // player really has stopped, it goes back to wait at the next note.
    if (passed > (next - last.tick) * this.perTick + 0.45) return next;
    return last.tick + passed / this.perTick;
  }
}
