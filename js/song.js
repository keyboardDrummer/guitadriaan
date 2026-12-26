// Pieces to play along with, and the logic that follows a player through them.
import { OPEN_STRINGS } from './guitar.js';

// Each bar: a bass note as [string, fret], then per triplet the frets on strings 1, 2 and 3.
const arpeggio = (bass, ...beats) => ({ bass, beats });
const E1 = arpeggio([6, 0], [0, 0, 0], [3, 0, 0], [3, 0, 0]);
const AM = arpeggio([5, 0], [3, 1, 2], [2, 1, 2], [2, 1, 2]);
const B7 = arpeggio([5, 2], [5, 4, 2], [3, 4, 2], [2, 4, 2]);

export const ETUDE = {
  title: 'Study in E minor, Francisco Tárrega',
  key: 'Em',
  beats: 3,
  bpm: 84,
  sections: [[0, 8], [8, 16]], // each is repeated
  bars: [
    E1,
    AM,
    B7,
    arpeggio([6, 0], [7, 0, 0], [7, 0, 0], [7, 0, 0]),
    E1,
    AM,
    B7,
    { bass: [6, 0], ending: 0 },
    arpeggio([6, 0], [0, 0, 0], [3, 0, 0], [7, 0, 0]),
    arpeggio([5, 0], [7, 5, 5], [5, 5, 5], [8, 5, 5]),
    arpeggio([4, 0], [2, 1, 2], [3, 1, 2], [5, 3, 5]),
    arpeggio([6, 3], [5, 0, 0], [3, 0, 0], [7, 0, 0]),
    E1,
    AM,
    B7,
    { bass: [6, 0], ending: 12 }, // the closing chord is played as harmonics
  ],
};

// One octave of G major from the lowest G, for two players.
export const SCALE = {
  title: 'Level 1: G major scale',
  key: 'G',
  beats: 4,
  bpm: 80,
  sections: [[0, 2]],
  once: true,
  bars: [
    { melody: [[6, 3], [5, 0], [5, 2], [5, 3]] },
    { melody: [[4, 0], [4, 2], [4, 4], [3, 0]] },
  ],
};

export const SONGS = { etude: ETUDE, scale: SCALE };

const place = (string, fret) => ({ string, fret, midi: OPEN_STRINGS[string - 1] + fret });

// The bars of a song as steps: things played at one moment. Ticks are 12 to a quarter note.
export function songBars(song) {
  return song.bars.map((bar) => {
    if (bar.melody) return bar.melody.map(([string, fret], beat) => ({ tick: beat * 12, dur: 12, notes: [place(string, fret)] }));
    const bass = place(...bar.bass);
    if (bar.ending !== undefined) {
      return [
        { tick: 0, dur: 12, notes: [place(1, 0)], bass, bassDur: 24 },
        { tick: 12, dur: 12, notes: [1, 2, 3].map((s) => place(s, bar.ending)), harmonic: bar.ending === 12 },
      ];
    }
    return bar.beats.flatMap((frets, beat) =>
      frets.map((fret, i) => ({
        tick: beat * 12 + i * 4,
        dur: 4,
        notes: [place(i + 1, fret)],
        ...(beat + i === 0 && { bass, bassDur: 36 }),
      })),
    );
  });
}

export const stepMidis = (step) => [...step.notes, ...(step.bass ? [step.bass] : [])].map((n) => n.midi).sort((a, b) => a - b);

// Follows a player through the steps. The score waits: it only moves on when notes are right.
export class Follower {
  constructor(song, { repeats = false } = {}) {
    this.bars = songBars(song);
    this.barTicks = song.beats * 12;
    const order = song.sections.flatMap(([from, to]) => {
      const once = Array.from({ length: to - from }, (_, i) => from + i);
      return repeats && !song.once ? [...once, ...once] : once;
    });
    this.steps = order.flatMap((bar, visit) => this.bars[bar].map((step, index) => ({ bar, index, visit, step, tick: visit * song.beats * 12 + step.tick, midis: stepMidis(step) })));
    this.restart();
  }

  restart(at = 0) {
    this.at = at;
    this.last = at - 1; // the step of the last right note
    this.loop = null; // the visit that is being repeated
    this.state = this.steps.map(() => ({ played: false, wrong: [] }));
    this.recent = []; // what was heard since the last right note
    this.heardCount = 0;
    this.held = null; // the first note that came too soon to be sure of
    this.lastTime = -Infinity;
  }

  // Everything there is to know about how far the player is, to come back to with load().
  save() {
    const { at, last, loop, recent, heardCount, held, lastTime } = this;
    return { at, last, loop, recent: [...recent], heardCount, held, lastTime, state: this.state.map((s) => ({ ...s, wrong: [...s.wrong] })) };
  }

  load(saved) {
    Object.assign(this, saved);
  }

  // Goes to the start of a bar, by its place in the playing order. What was played before it stays.
  goTo(visit) {
    const at = this.steps.findIndex((s) => s.visit === visit);
    if (at < 0) return;
    this.at = at;
    this.last = at - 1;
    this.recent = [];
    this.held = null;
    for (let i = at; i < this.state.length; i++) this.state[i] = { played: false, wrong: [] };
  }

  get visit() {
    return this.steps[Math.min(this.at, this.steps.length - 1)].visit;
  }

  get done() {
    return this.at >= this.steps.length;
  }

  get rightCount() {
    return this.state.filter((s) => s.played).length;
  }

  get wrongCount() {
    return this.state.reduce((sum, s) => sum + s.wrong.length, 0);
  }

  fits(index, midis) {
    const step = this.steps[index];
    if (!step) return false;
    if (midis.some((m) => step.midis.includes(m))) return true;
    // Octaves blur together when several strings sound at once, and harmonics may be played as plain notes.
    return step.midis.length > 1 && midis.some((m) => step.midis.some((s) => Math.abs(s - m) === 12));
  }

  // At a steady tempo, a note is expected at its own moment. Is it still too early for this one?
  // `perTick` is the player's tempo in seconds, when known.
  tooSoon(index, time, perTick) {
    if (!perTick || !this.at) return false;
    const from = this.steps[this.at - 1].tick;
    const due = this.steps[index].tick - from;
    // To leave notes out, the moment must be nearer to the later note than to the one before it.
    const least = index === this.at ? 0.55 * due : (due + this.steps[index - 1].tick - from) / 2;
    return (time - this.lastTime) / perTick < least;
  }

  // Is this only the last step sounding on, or the rest of its chord, before the next step is due?
  // However often that is heard, it says nothing about the next step, also when that has the same notes.
  soundingOn(added, bass, time, perTick, gainedAt) {
    const last = this.steps[this.last];
    if (!last) return false;
    // When a bar is repeated, its start comes after its end.
    const ahead = this.steps[this.at].tick - last.tick;
    const due = ahead > 0 ? ahead : ahead + this.barTicks;
    // Before the tempo is known, a trace of a new note is enough.
    if (!perTick && this.steps[this.at].midis.some((m) => !last.midis.includes(m) && gainedAt(m))) return false;
    // Without a known tempo, allow for the time it takes to strum a chord.
    const passed = perTick ? (time - this.lastTime) / perTick : last.midis.length > 1 && time - this.lastTime < 0.3 ? 0 : due;
    // After a long note, half of the time is not close enough.
    if (passed >= Math.max(0.55 * due, due - 6)) return false;
    // In a long note the strings also sound on as their octaves and overtones.
    const long = due >= 12;
    const old = long ? [...last.midis, bass] : last.midis;
    const same = long ? [-12, 0, 12, 19, 24, 28, 31] : [0];
    return added.every((m) => old.some((o) => same.includes(m - o)));
  }

  // The step that is due at this moment if the player kept going, or -1 when it falls in between.
  projected(time, perTick) {
    if (!perTick || !this.at) return -1;
    const position = this.steps[this.at - 1].tick + (time - this.lastTime) / perTick;
    // Up to a bar and a half: further on, a small error in the tempo is a whole note.
    for (let i = this.at; i < this.steps.length && this.steps[i].tick < this.steps[this.at - 1].tick + 54; i++) {
      const gap = this.steps[i].tick - this.steps[i - 1].tick;
      if (Math.abs(this.steps[i].tick - position) < 0.35 * gap) return i;
    }
    return -1;
  }

  // The player went on without us. What was heard meanwhile belongs to the steps it was played at.
  catchUp(index, time, perTick) {
    const { wrong } = this.state[this.at];
    for (const { heard, strange, number, time: then } of this.recent) {
      const i = this.projected(then, perTick);
      if (i < 0 || i >= index) continue;
      const mistake = wrong.findIndex((w) => w.trail === number);
      if (heard.some((m) => this.steps[i].midis.includes(m))) {
        this.state[i].played = true;
        if (mistake >= 0) wrong.splice(mistake, 1);
      } else if (mistake >= 0 && i > this.at && strange.length) this.state[i].wrong.push(...wrong.splice(mistake, 1));
    }
    return this.accept(index, time);
  }

  // Takes a note event from the detector. Returns 'right', 'wrong', or null when the sound tells
  // us nothing certain.
  hear({ midis, added = midis, gainedAt = () => false, time = 0, legato = false, perTick = null }) {
    if (this.done) return null;
    const fits = (index) => this.fits(index, midis) || this.fits(index, added);
    // What should still be sounding: the last note on each string.
    const past = this.steps.slice(Math.max(0, this.at - 9), this.at);
    const bass = past.findLast((s) => s.step.bass)?.step.bass.midi;
    if (this.soundingOn(added, bass, time, perTick, gainedAt)) return null;
    const ringing = new Set([bass, ...past.slice(-3).flatMap((s) => s.midis)]);
    // One early note may be the last one sounding on: its overtones, or a finger touching a string.
    // After a second, the player must have changed tempo.
    const trusted = this.held && time - this.held.time > 0.12;
    const early = (index) => !trusted && this.tooSoon(index, time, perTick);
    // Notes were missed, by the player or by us, and this is the one that is due now. When nothing
    // was heard in between, the player probably stopped, so then the expected note comes first.
    const due = legato ? -1 : this.projected(time, perTick);
    if (due > this.at + 1 && this.steps[due].midis.some((m) => added.includes(m)) && (this.recent.length || !fits(this.at))) {
      return this.catchUp(due, time, perTick);
    }
    if (fits(this.at)) {
      const overtone = (m) => [...ringing].some((r) => [0, 12, 19, 24, 28].includes(m - r));
      const fresh = this.steps[this.at].midis.some((m) => added.includes(m) && !overtone(m));
      if (fresh || !early(this.at)) return this.accept(this.at, time);
      this.held ??= { time, index: this.at };
      return null;
    }
    // One string plucked can be heard twice.
    if (time - this.lastTime < 0.12 && this.at > 0 && fits(this.at - 1)) return null;
    // This piece has no slurs, so an unexpected pitch change is a string ringing on.
    if (legato) return null;

    const strange = added.filter((m) => !ringing.has(m) && !ringing.has(m - 12));
    // Only old strings were recognised, or a phantom whose overtones are the expected note: check
    // whether the expected note itself is in there.
    const phantom = (low, midi) => [12, 19, 24, 28, 31].includes(midi - low);
    const here = this.steps[this.at].midis;
    // When it is time for the note after that one, and that is what sounds, believe the clock.
    const later = !!perTick && fits(this.at + 1) && !this.tooSoon(this.at + 1, time, perTick) && (!this.steps[this.at + 2] || this.tooSoon(this.at + 2, time, perTick));
    if (!early(this.at) && !later && here.some((m) => gainedAt(m) && strange.every((s) => phantom(s, m)))) return this.accept(this.at, time);
    // A single note that was left out, or not heard.
    if (fits(this.at + 1)) {
      if (early(this.at + 1)) {
        this.held ??= { time, index: this.at + 1 };
        return null;
      }
      if (trusted && this.held.index === this.at) this.state[this.at].played = true;
      return this.accept(this.at + 1, time);
    }
    // The held note was that later one after all, and this one follows it.
    if (trusted && this.held.index === this.at + 1 && fits(this.at + 2)) {
      this.state[this.at + 1].played = true;
      return this.accept(this.at + 2, time);
    }
    // A new bass note or chord is unmistakable, even after two missing notes.
    for (const index of [this.at + 2, this.at + 3]) {
      if (!this.steps[index] || early(index)) continue;
      const target = this.steps[index].midis;
      const sure = target.filter((m) => added.includes(m) && !ringing.has(m));
      if (target.length > 1 && (sure.length > 1 || sure.includes(target[0]))) return this.accept(index, time);
    }

    // Anywhere else only counts when at least three of the last four notes fit there.
    const heard = [...midis, ...added];
    const trail = [...this.recent.slice(-3).map((r) => r.heard), heard];
    if (trail.length >= 3) {
      for (const jump of [2, -1, 3, -2, 4, -3, 5, -4, 6, -5, 7, -6, 8, 9, 10, 11, 12]) {
        const end = this.at + jump;
        const from = end - trail.length + 1;
        const fit = trail.map((t, i) => this.fits(from + i, t));
        if (!fit.at(-1) || fit.filter(Boolean).length < 3) continue;
        const { wrong } = this.state[this.at];
        while (wrong.length && wrong.at(-1).trail > this.heardCount - trail.length + 1) wrong.pop();
        fit.forEach((ok, i) => ok && (this.state[from + i].played = true));
        return this.accept(end, time);
      }
    }
    this.heardCount++;
    this.recent.push({ heard, strange, time, number: this.heardCount });
    if (!strange.length) return null;
    this.state[this.at].wrong.push({ midis: strange, trail: this.heardCount });
    return 'wrong';
  }

  accept(index, time) {
    this.state[index].played = true;
    this.at = index + 1;
    this.last = index;
    this.recent = [];
    this.held = null;
    this.lastTime = time;
    if (this.loop !== null && this.steps[this.at]?.visit !== this.loop) {
      this.goTo(this.loop);
      this.last = index;
    }
    return 'right';
  }
}

// The song as timed notes for the synthesiser. `slips` maps a step number to a wrong pitch played first,
// `pace` maps a bar number to how much faster it is played from there on.
export function performance(song, { start = 0.5, slips = {}, pace = {} } = {}) {
  let tick = 0;
  let speed = 1;
  const notes = [];
  let time = start;
  let count = 0;
  for (const [number, bar] of songBars(song).entries()) {
    speed = pace[number] ?? speed;
    tick = 60 / (song.bpm * speed) / 12;
    const barStart = time;
    let late = 0;
    for (const step of bar) {
      const at = () => barStart + late + step.tick * tick;
      if (slips[count] !== undefined) {
        notes.push({ time: at(), duration: 4 * tick, midis: [slips[count]] });
        late += 4 * tick;
      }
      const ring = step.dur === 4 ? 12 - (step.tick % 12) : step.dur;
      notes.push({ time: at(), duration: ring * tick, midis: step.notes.map((n) => n.midi) });
      if (step.bass) notes.push({ time: at(), duration: step.bassDur * tick, midis: [step.bass.midi] });
      count++;
    }
    time = barStart + late + song.beats * 12 * tick;
  }
  return notes;
}
