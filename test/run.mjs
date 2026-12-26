// Run with: node test/run.mjs
import assert from 'node:assert/strict';
import { GuitarDetector } from '../js/detector.js';
import { quantize, toBars, estimateTempo } from '../js/rhythm.js';
import { fingering, chordName } from '../js/guitar.js';
import { demoNotes, render } from '../js/synth.js';
import { Metronome, TempoTracker } from '../js/tempo.js';
import { Calibration, STRINGS } from '../js/calibrate.js';
import { Duet, results } from '../js/duet.js';
import { ETUDE, SCALE, Follower, performance, songBars } from '../js/song.js';
import { COMMANDS, Commands } from '../js/commands.js';

let seed = 1;
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

function listen(audio, sampleRate, options) {
  const notes = [];
  const detector = new GuitarDetector(sampleRate, (e) => {
    if (e.type === 'note') notes.push({ ...e, end: null });
    if (e.type === 'end') notes.find((n) => n.id === e.id).end = e.time;
  }, options);
  for (let i = 0; i < audio.length; i += 512) detector.push(audio.subarray(i, i + 512));
  detector.flush();
  return notes;
}

// Plays a rhythm in ticks with human timing errors and returns the detected-note shape.
function perform(durations, bpm, { jitter = 0.012, drift = 0 } = {}) {
  let time = 1;
  let tempo = bpm;
  return durations.map((d) => {
    const start = time + (random() - 0.5) * 2 * jitter;
    time += (d * 60) / tempo / 12;
    tempo *= 1 + drift;
    return { time: start, end: time - 0.01, midis: [60] };
  });
}

for (const sampleRate of [44100, 48000]) {
  test(`demo tune is transcribed exactly at ${sampleRate} Hz`, () => {
    const played = demoNotes();
    const heard = listen(render(played, sampleRate, random), sampleRate);
    assert.deepEqual(heard.map((n) => n.midis), played.map((n) => n.midis));
    const { notes, bpm } = quantize(heard);
    assert.ok(Math.abs(bpm - 112) < 3, `tempo ${bpm}`);
    assert.deepEqual(notes.slice(0, -1).map((n) => n.dur), played.slice(0, -1).map((n) => Math.round((n.duration * 112) / 5)));
  });
}

test('silence and noise give no notes', () => {
  assert.equal(listen(new Float32Array(96000), 48000).length, 0);
  assert.equal(listen(Float32Array.from({ length: 144000 }, () => (random() - 0.5) * 0.02), 48000).length, 0);
});

const rhythms = {
  quarters: [12, 12, 12, 12, 12, 12, 12, 12],
  mixed: [12, 6, 6, 12, 12, 6, 6, 6, 6, 24, 12, 6, 6, 18, 6, 24],
  sixteenths: [12, 3, 3, 3, 3, 12, 6, 3, 3, 12, 12, 6, 6, 12],
};
for (const [name, durations] of Object.entries(rhythms)) {
  for (const bpm of [80, 100, 120]) {
    test(`${name} at ${bpm} without a metronome`, () => {
      const r = quantize(perform(durations, bpm));
      assert.deepEqual(r.notes.slice(0, -1).map((n) => n.dur), durations.slice(0, -1));
      assert.ok(Math.abs(r.bpm - bpm) < bpm * 0.05, `tempo ${r.bpm}`);
    });
    test(`${name} at ${bpm} with a metronome and 60 ms delay`, () => {
      const r = quantize(perform(durations, bpm), { mode: 'click', bpm, anchor: 0.94 });
      assert.deepEqual(r.notes.slice(0, -1).map((n) => n.dur), durations.slice(0, -1));
    });
  }
}

test('follows a player who speeds up', () => {
  const durations = [...rhythms.mixed, ...rhythms.mixed];
  const r = quantize(perform(durations, 90, { drift: 0.004 }));
  assert.deepEqual(r.notes.slice(0, -1).map((n) => n.dur), durations.slice(0, -1));
});

test('triplets', () => {
  const durations = [12, 4, 4, 4, 12, 8, 4, 12, 4, 4, 4, 24];
  const r = quantize(perform(durations, 90), { grid: 'triplet' });
  assert.deepEqual(r.notes.slice(0, -1).map((n) => n.dur), durations.slice(0, -1));
});

test('silence becomes a rest', () => {
  const notes = perform([12, 12, 12, 12, 12, 12], 100).filter((_, i) => i !== 2);
  const bars = toBars(quantize(notes, { mode: 'click', bpm: 100, anchor: 1 }).notes);
  assert.deepEqual(bars[0].map((i) => [i.dur, !!i.midis]), [[12, true], [12, true], [12, false], [12, true]]);
});

test('bars are always full and tuplets complete', () => {
  for (let run = 0; run < 600; run++) {
    const grid = ['eighth', 'sixteenth', 'triplet'][run % 3];
    const beats = [4, 3, 2][Math.floor(random() * 3)];
    const step = { eighth: 6, sixteenth: 3, triplet: 4 }[grid];
    let tick = 0;
    const notes = Array.from({ length: 12 }, () => {
      const room = step * (1 + Math.floor(random() * 14));
      const note = { tick, dur: random() < 0.7 ? room : step, midis: [60] };
      tick += room;
      return note;
    });
    const bars = toBars(notes, { beats, grid });
    for (const bar of bars) {
      let t = 0;
      const tuplets = {};
      for (const item of bar) {
        assert.equal(item.tick, t);
        t += item.dur;
        if (item.tuplet !== null) tuplets[item.tuplet] = (tuplets[item.tuplet] ?? 0) + item.dur;
        else if (!item.full) assert.ok([3, 6, 9, 12, 18, 24, 36, 48].includes(item.dur), `length ${item.dur}`);
      }
      assert.equal(t, beats * 12);
      for (const sum of Object.values(tuplets)) assert.equal(sum, 12);
    }
  }
});

test('fingerings', () => {
  const frets = (midis, hand) => fingering(midis, hand).positions.map((p) => `${p.string}:${p.fret}`).join(' ');
  assert.equal(frets([48, 52, 55, 60, 64]), '1:0 2:1 3:0 4:2 5:3');
  assert.equal(frets([40, 47, 52, 56, 59, 64]), '1:0 2:0 3:1 4:2 5:2 6:0');
  assert.equal(frets([40]), '6:0');
  assert.equal(frets([88]), '1:24');
});

test('chord names', () => {
  assert.equal(chordName([45, 52, 57, 60, 64]), 'Am');
  assert.equal(chordName([43, 47, 50, 53]), 'G7');
  assert.equal(chordName([40, 47]), 'E5');
  assert.equal(chordName([47, 50, 55]), 'G/B');
  assert.equal(chordName([60]), null);
});

test('tempo needs two notes', () => assert.equal(estimateTempo([1]), null));

test('every bar of the study is full and playable', () => {
  const bars = songBars(ETUDE);
  assert.equal(bars.length, 16);
  bars.forEach((bar, i) => assert.equal(bar.reduce((sum, s) => sum + s.dur, 0), i % 8 === 7 ? 24 : 36));
  // In E minor the only altered note is the leading tone, D sharp.
  const scale = [4, 6, 7, 9, 11, 0, 2, 3];
  for (const step of bars.flat()) for (const n of step.notes) assert.ok(scale.includes(n.midi % 12), `odd note ${n.midi}`);
});

test('following the study: right, wrong, skipped and lost', () => {
  const f = new Follower(ETUDE);
  let time = 0;
  const play = (i) => f.hear({ midis: f.steps[i].midis, time: time++ });
  assert.equal(play(0), 'right');
  assert.equal(f.hear({ midis: [61], time: time++ }), 'wrong');
  assert.deepEqual([f.at, f.state[1].wrong.length], [1, 1]);
  assert.equal(play(1), 'right');
  assert.equal(play(3), 'right'); // left one out
  assert.deepEqual([f.state[2].played, f.at], [false, 4]);
  for (const i of [10, 11, 12]) play(i); // jumped ahead
  assert.deepEqual([f.at, f.state[4].wrong.length], [13, 0]);
  while (!f.done) play(f.at);
  assert.equal(f.wrongCount, 1);
  assert.equal(f.hear({ midis: [64] }), null);
});

test('repeats play each section twice', () => {
  const f = new Follower(ETUDE, { repeats: true });
  assert.equal(f.steps.length, 2 * new Follower(ETUDE).steps.length);
  assert.equal(f.steps.find((s) => s.visit === 8).bar, 0);
});

test('the study is followed by ear, wrong notes included', () => {
  const slips = { 13: 65, 60: 70 };
  const f = new Follower(ETUDE);
  for (const n of listen(render(performance(ETUDE, { slips }), 48000, random), 48000)) f.hear(n);
  assert.ok(f.done, `stopped at ${f.at}`);
  assert.ok(f.rightCount >= f.steps.length - 2, `${f.rightCount} right`);
  assert.deepEqual(f.state.flatMap((s, i) => (s.wrong.length ? [[i, s.wrong.map((w) => w.midis)]] : [])), [[13, [[65]]], [60, [[70]]]]);
});

// Plays triplets with human timing errors; tempo is a function from note number to beats per minute.
function track(tempo, count = 90, pause = null) {
  const tracker = new TempoTracker();
  let time = 1;
  for (let i = 0; i < count; i++) {
    if (i === pause) time += 1.5;
    tracker.hear(i * 4, time + (random() - 0.5) * 0.03, i);
    time += 60 / tempo(i) / 3;
  }
  return tracker;
}

test('a steady tempo is measured, even after a pause', () => {
  for (const bpm of [50, 84, 120]) {
    const tracker = track(() => bpm, 90, 40);
    assert.ok(Math.abs(tracker.bpm - bpm) < bpm * 0.06, `${tracker.bpm}`);
  }
});

test('the metronome keeps its tempo within a bar, and adjusts at the next one', () => {
  const tracker = new TempoTracker();
  const metronome = new Metronome(36);
  const seen = [];
  let time = 1;
  for (let i = 0; i < 90; i++) {
    tracker.hear(i * 4, time + (random() - 0.5) * 0.03, i);
    metronome.follow(tracker);
    (seen[Math.floor(i / 9)] ??= new Set()).add(metronome.bpm);
    if (i > 9) assert.ok(Math.abs(metronome.timeOf(i * 4) - time) < 0.06, `note ${i}: ${metronome.timeOf(i * 4) - time}`);
    time += 60 / (i < 45 ? 80 : 92) / 3;
  }
  assert.ok(seen.slice(1).every((bar) => bar.size === 1));
  const bpm = seen.map((bar) => [...bar].at(-1));
  assert.ok(bpm.slice(1, 6).every((b) => Math.abs(b - 80) < 3), bpm.join());
  assert.ok(bpm.slice(6).every((b) => Math.abs(b - 92) < 4), bpm.join());
  // After a hesitation the beats shift along with the player, at the same tempo.
  time += 0.4;
  const before = metronome.bpm;
  tracker.hear(90 * 4 + 4, time + 0.2, 91);
  tracker.hear(90 * 4 + 8, time + 0.42, 92);
  metronome.follow(tracker);
  assert.ok(Math.abs(metronome.timeOf(368) - time - 0.42) < 0.05);
  assert.ok(Math.abs(metronome.bpm - before) < 4);
});

test('the tempo is known for each bar, without the hesitations', () => {
  const tracker = track((i) => (i < 45 ? 80 : 100), 90, 40);
  const bars = [0, 1, 2, 3, 4, 5, 6, 7, 8].map((bar) => tracker.between(bar * 36, bar * 36 + 36));
  bars.forEach((bpm, i) => assert.ok(Math.abs(bpm - (i < 5 ? 80 : 100)) < 3, `bar ${i + 1}: ${bpm}`));
  assert.equal(tracker.between(10 * 36, 11 * 36), null);
});

test('at a steady tempo, a note that sounds too soon does not move the score', () => {
  const start = () => {
    const f = new Follower(ETUDE);
    for (let i = 0; i < 4; i++) f.hear({ midis: f.steps[i].midis, time: i * 0.24, perTick: 0.06 });
    return f;
  };
  // The next note is the third harmonic of the ringing bass.
  let f = start();
  const next = f.steps[4].midis;
  assert.equal(f.hear({ midis: next, time: 0.8, perTick: 0.06 }), null);
  assert.equal(f.at, 4);
  assert.equal(f.hear({ midis: next, time: 0.96, perTick: 0.06 }), 'right');
  // The one after it does not count yet either.
  assert.equal(f.hear({ midis: f.steps[6].midis, time: 1.06, perTick: 0.06 }), null);
  assert.equal(f.at, 5);
  // Without a known tempo every right note counts.
  f = start();
  assert.equal(f.hear({ midis: next, time: 0.8 }), 'right');
  // Suddenly playing twice as fast is followed after one note.
  f = start();
  for (let i = 4; i < 9; i++) f.hear({ midis: f.steps[i].midis, time: 0.72 + (i - 3) * 0.125, perTick: 0.06 });
  assert.ok(f.at >= 8, `at ${f.at}`);
});

test('the metronome beats on without notes, and never twice for one beat', () => {
  const tracker = new TempoTracker();
  const metronome = new Metronome(36);
  for (let i = 0; i < 12; i++) {
    tracker.hear(i * 4, i * 0.24, i);
    metronome.follow(tracker);
  }
  // A long silence.
  const beats = [];
  for (let time = 3, last = -Infinity; time < 12; time += 0.01) {
    const beat = metronome.nextBeat(time, last);
    if (metronome.timeOf(beat * 12) - time < 0.1) beats.push((last = metronome.timeOf(beat * 12)));
  }
  assert.ok(beats.length >= 12);
  assert.ok(beats.slice(1).every((b, i) => Math.abs(b - beats[i] - 0.72) < 0.01));
  // The beats move 0.2 seconds later just after one sounded: the same beat is not repeated.
  const [last] = beats;
  metronome.from.time += 0.2;
  assert.ok(metronome.timeOf(metronome.nextBeat(last, last) * 12) - last > 0.6);
});

test('missed notes do not hold up a player who goes on at the same tempo', () => {
  const f = new Follower(ETUDE);
  const play = (i, midis = f.steps[i].midis) => f.hear({ midis, time: f.steps[i].tick * 0.06, perTick: 0.06 });
  for (let i = 0; i < 10; i++) play(i);
  // Three notes not heard, one wrong, and straight back in.
  play(13, [61]);
  play(14);
  assert.equal(f.at, 15);
  assert.deepEqual(f.state.flatMap((s, i) => (s.wrong.length ? [i] : [])), [13]);
  assert.equal(f.rightCount, 11);
  // After a real stop, the score is still waiting for the next note.
  f.hear({ midis: f.steps[15].midis, time: 9, perTick: 0.06 });
  assert.equal(f.at, 16);
});

test('the line goes on for a while after a missed note, then waits', () => {
  const tracker = new TempoTracker();
  for (let i = 0; i < 10; i++) tracker.hear(i * 4, i * 0.24, i);
  assert.ok(Math.abs(tracker.position(2.8, 40) - 46.7) < 0.1);
  assert.equal(tracker.position(4, 40), 40);
  tracker.stir(3.4);
  assert.ok(tracker.position(4, 40) > 60);
  tracker.stir(20);
  assert.equal(tracker.position(20.1, 40), 40);
});

test('the line moves evenly, and waits when the player stops', () => {
  const tracker = track(() => 60, 10);
  const { tick, time } = tracker.points.at(-1);
  assert.ok(Math.abs(tracker.position(time + 0.25, tick + 4) - tick - 3) < 0.4);
  assert.equal(tracker.position(time + 3, tick + 4), tick + 4);
});

// Goes through the setup: a quiet room, then each string twice.
function setUp(play) {
  const calibration = new Calibration();
  const detector = new GuitarDetector(48000, (e) => calibration.hear(e), { sensitivity: 0.9 });
  const feed = (audio) => {
    for (let i = 0; i < audio.length; i += 1024) {
      detector.push(audio.subarray(i, i + 1024));
      const pitch = calibration.step ? detector.tuning() : null;
      if (pitch !== null) calibration.tune(pitch);
    }
  };
  feed(new Float32Array(48000 * 3.5).map(() => (random() - 0.5) * 0.001));
  assert.ok(calibration.ready, 'quiet');
  STRINGS.forEach((midi, i) => {
    calibration.go(i + 1);
    assert.ok(!calibration.ready);
    feed(play([{ time: 0.3, duration: 1, midis: [midi] }, { time: 1.4, duration: 1, midis: [midi] }]));
    assert.ok(calibration.ready, `string ${i + 1}`);
  });
  return calibration.profile();
}

test('setting up learns the level and tuning, and then ignores quieter sounds', () => {
  // A guitar tuned 30 cents low is the same recording at a slower rate.
  const play = (tune) => render(tune, 48000 * 2 ** (30 / 1200), random);
  const profile = setUp(play);
  assert.ok(Math.abs(profile.cents + 30) <= 4, `${profile.cents} cents`);
  const tune = [52, 57, 55, 59, 64, 60].map((m, i) => ({ time: 0.8 + i * 0.8, duration: 0.75, midis: [m] }));
  const low = play(tune);
  assert.deepEqual(listen(low, 48000, profile).map((n) => n.midis[0]), tune.map((n) => n.midis[0]));
  const faint = low.map((v) => v * 0.08);
  assert.equal(listen(faint, 48000, { ...profile, sensitivity: 0.9 }).length, 0);
  assert.equal(listen(faint, 48000, { cents: -30, sensitivity: 0.9 }).length, tune.length);
});

test('after setting up, a loud tone that does not fit a string is ignored', () => {
  const { minLevel, ...profile } = setUp((tune) => render(tune, 48000, random));
  // Like an alarm: a harsh beep between two notes.
  const alarm = Float32Array.from({ length: 48000 * 2 }, (_, i) => (i < 24000 ? 0 : [1, 2, 3, 4, 5, 6, 7].reduce((sum, h) => sum + (0.2 / h) * Math.sin((2 * Math.PI * 899 * h * i) / 48000), 0)));
  assert.equal(listen(alarm, 48000).length, 1);
  assert.equal(listen(alarm, 48000, profile).length, 0);
});

test('setting up notices playing during the quiet step, and other strings', () => {
  const calibration = new Calibration();
  const frame = (time) => calibration.hear({ type: 'frame', time, level: 0.001 });
  const note = (midi) => calibration.hear({ type: 'note', midis: [midi], velocity: 0.1, purity: 0.98, offset: 2, spread: 2 });
  frame(0);
  frame(3.1);
  assert.ok(calibration.ready);
  assert.equal(note(52), 'guitar');
  assert.ok(!calibration.ready);
  calibration.go(1);
  note(45);
  note(45);
  assert.equal(calibration.tune(45), 500);
  assert.ok(!calibration.ready);
  note(40);
  note(40);
  assert.ok(!calibration.ready, 'still out of tune');
  calibration.go(1);
  assert.equal(calibration.tune(40.03), 3);
  assert.ok(calibration.ready);
});

test('the scale is one octave of G major, and is followed by ear', () => {
  const f = new Follower(SCALE, { repeats: true });
  assert.deepEqual(f.steps.map((s) => s.midis[0]), [43, 45, 47, 48, 50, 52, 54, 55]);
  for (const n of listen(render(performance(SCALE), 48000, random), 48000)) f.hear(n);
  assert.ok(f.done);
  assert.equal(f.rightCount, 8);
  assert.equal(f.wrongCount, 0);
});

test('two players score the notes they both play on their own beat', () => {
  const a = new Duet(4);
  const b = new Duet(4);
  const f = new Follower(SCALE);
  for (const i of [0, 1, 3]) f.accept(i, i);
  assert.deepEqual(results(f, [0, 0.2, undefined, -0.05]).slice(0, 5), ['beat', 'off', 'missed', 'beat', null]);
  a.mine = ['beat', 'beat', 'off', 'beat'];
  b.mine = ['beat', 'beat', 'beat', null];
  assert.equal(a.receive(b.message(36)), 'state');
  assert.equal(a.tick, 36);
  assert.deepEqual(a.together, [true, true, false, false]);
  assert.deepEqual(a.streaks, { now: 0, best: 2 });
  assert.ok(!a.over);
  b.mine[3] = 'beat';
  a.receive(b.message(null));
  assert.deepEqual(a.streaks, { now: 1, best: 2 });
  assert.ok(a.over);
  // Starting over is for both, and what was still on its way no longer counts.
  const late = b.message(40);
  assert.equal(b.receive(a.restart()), 'restart');
  assert.deepEqual(b.mine, [null, null, null, null]);
  assert.equal(a.receive(late), null);
});

test('nonsense from the other player is ignored', () => {
  const duet = new Duet(2);
  for (const message of [null, 5, 'x', {}, { type: 'restart', round: 1e99 }, { type: 'state', round: 0, results: ['<b>', null] }, { type: 'state', round: 0, results: Array(9).fill(null) }, { type: 'state', round: 0 }]) {
    assert.equal(duet.receive(message), null);
  }
  duet.receive({ type: 'state', round: 0, results: [null, 'beat'], position: 'far' });
  assert.equal(duet.tick, null);
});

const plucks = (midis, gap = 0.4, extra = {}) => midis.map((m, i) => ({ midis: [m].flat(), time: 1 + i * gap, ...extra }));
const given = (events) => {
  const commands = new Commands();
  return events.map((e) => commands.hear(e)).filter(Boolean);
};

test('three plucks of an open string are a command', () => {
  assert.deepEqual(COMMANDS.map((c) => given(plucks([c.midis[0], c.midis[0], c.midis[0]]))[0]), COMMANDS.map((c) => c.id));
  assert.deepEqual(given(plucks([45, 45])), []);
  assert.deepEqual(given(plucks([45, 45, 50])), []);
  assert.deepEqual(given(plucks([45, 45, 45], 1.5)), [], 'too slow');
  assert.deepEqual(given(plucks([45, 45, 45], 0.05)), [], 'one pluck heard more than once');
  assert.deepEqual(given(plucks([47, 47, 47])), [], 'not an open string');
  assert.deepEqual(given(plucks([40, 40, 40], 0.4, { struck: 0.4 })), [], 'other notes over a ringing string');
  assert.deepEqual(given(plucks([[45, 52], [45, 52], [45, 52]])), [], 'a chord');
  assert.deepEqual(given(plucks([45, [45, 57], 45])), ['back'], 'heard with its octave');
  assert.deepEqual(given(plucks([[45, 64], [45, 64], [45, 64]], 0.4, { added: [45] })), ['back'], 'over a ringing string');
});

test('no piece contains a command', () => {
  for (const song of [ETUDE, SCALE]) {
    for (const repeats of [false, true]) assert.deepEqual(given(performance(song, { repeats })), []);
  }
});

test('the player can go back a bar, repeat it, and take back plucks', () => {
  const f = new Follower(ETUDE);
  const playBar = () => {
    const { visit } = f;
    const n = f.steps.filter((s) => s.visit === visit).length;
    for (let i = 0; i < n; i++) f.accept(f.at, i);
  };
  playBar();
  playBar();
  assert.equal(f.visit, 2);
  f.goTo(1);
  assert.equal(f.at, f.steps.findIndex((s) => s.visit === 1));
  assert.ok(f.state[0].played);
  assert.ok(!f.state[f.at].played);
  f.loop = 1;
  const end = f.steps.findLastIndex((s) => s.visit === 1);
  playBar();
  assert.equal(f.visit, 1);
  assert.equal(f.last, end, 'the last note of the bar still counts for the tempo');
  f.loop = null;
  playBar();
  assert.equal(f.visit, 2);
  const saved = f.save();
  f.state[f.at].wrong.push(45);
  f.accept(f.at, 1);
  f.load(saved);
  assert.equal(f.visit, 2);
  assert.deepEqual(f.state[f.at], { played: false, wrong: [] });
});

test('a chord ringing on does not start the next bar, which has the same notes', () => {
  const perTick = 0.06;
  const f = new Follower(ETUDE);
  const next = f.steps.findIndex((s) => s.bar === 8);
  const strum = (perTick) => {
    f.restart(next - 1);
    f.lastTime = 0;
    // The three strings one by one, then ringing on, being touched, and heard as overtones.
    for (const [time, midi] of [[0.72, 55], [0.82, 59], [0.92, 64], [1.1, 59], [1.3, 64], [1.45, 76], [1.6, 64]]) {
      if (perTick || time < 1) f.hear({ midis: [midi], time, perTick });
      assert.equal(f.at, next, `after ${midi} at ${time}`);
    }
  };
  strum(perTick);
  assert.equal(f.wrongCount, 0);
  assert.equal(f.hear({ midis: [40, 64], time: 0.72 + 24 * perTick, perTick }), 'right');
  assert.equal(f.at, next + 1);
  // A player who comes in a little early is still followed.
  strum(perTick);
  assert.equal(f.hear({ midis: [40, 64], time: 0.72 + 19 * perTick, perTick }), 'right');
  strum(null);
});

test('repeating the bar with the long chord waits for the chord to end', () => {
  const f = new Follower(ETUDE);
  const perTick = 0.06;
  f.goTo(7);
  f.loop = 7;
  const start = f.at;
  f.hear({ midis: [40, 64], time: 10, perTick });
  f.hear({ midis: [55, 59, 64], time: 10 + 12 * perTick, perTick });
  assert.equal(f.at, start);
  for (const ticks of [14, 17, 20]) f.hear({ midis: [64], time: 10 + ticks * perTick, perTick });
  assert.equal(f.at, start);
  f.hear({ midis: [40, 64], time: 10 + 36 * perTick, perTick });
  assert.equal(f.at, start + 1);
});

let failed = 0;
for (const [name, fn] of tests) {
  try {
    fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}\n     ${e.message.split('\n').slice(0, 30).join('\n     ')}`);
  }
}
console.log(`${tests.length - failed} of ${tests.length} passed`);
process.exitCode = failed ? 1 : 0;
