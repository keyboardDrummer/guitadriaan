// Turns timed notes into notation: finds the tempo, snaps notes to a grid, splits them into bars.
// All musical positions are in ticks, 12 to a quarter note (16th = 3, triplet 8th = 4).

export const BEAT = 12;
export const GRIDS = { eighth: 6, sixteenth: 3, triplet: 4 };

const STRAIGHT_COST = { 3: 0.3, 6: 0.05, 9: 0.45, 12: 0, 18: 0.2, 24: 0.05, 36: 0.15, 48: 0.15 };
const TRIPLET_COST = { 4: 0.1, 8: 0.15, 12: 0, 24: 0.05, 36: 0.15, 48: 0.15 };

// Most plausible length in ticks for a measured gap between two notes.
function nearestStep(ticks, step) {
  const costs = step === 4 ? TRIPLET_COST : STRAIGHT_COST;
  let best = { cost: Infinity };
  const middle = Math.round(ticks / step);
  for (let k = Math.max(1, middle - 3); k <= middle + 3; k++) {
    const value = k * step;
    const error = (ticks - value) / (0.6 + 0.05 * value);
    const cost = error * error + (costs[value] ?? (value % BEAT ? 0.6 : 0.3));
    if (cost < best.cost) best = { value, cost };
  }
  return best;
}

export function estimateTempo(times, step = 3) {
  const gaps = [];
  for (let i = 1; i < times.length && gaps.length < 64; i++) gaps.push(times[i] - times[i - 1]);
  if (!gaps.length) return null;
  let best = { cost: Infinity };
  for (let bpm = 45; bpm <= 210; bpm *= 1.01) {
    const perTick = 60 / bpm / BEAT;
    let cost = 0.5 * Math.log2(bpm / 100) ** 2;
    for (const gap of gaps) cost += Math.min(4, nearestStep(gap / perTick, step).cost) / gaps.length;
    if (cost < best.cost) best = { bpm, cost };
  }
  return best.bpm;
}

// Free playing: follow the player, letting the tempo drift with them.
function followPlayer(times, bpm, step, bar) {
  let perTick = 60 / bpm / BEAT;
  let tick = 0;
  let clock = times[0];
  const ticks = [0];
  const tempos = [];
  for (let i = 1; i < times.length; i++) {
    const gap = (times[i] - clock) / perTick;
    if (gap > bar * 2) {
      // A long pause starts a new phrase on a fresh bar.
      tick = (Math.floor(tick / bar) + 2) * bar;
      clock = times[i];
    } else {
      const { value } = nearestStep(gap, step);
      const error = gap - value;
      const drift = Math.max(-0.1, Math.min(0.1, error / Math.max(value, 6)));
      clock += value * perTick + 0.6 * error * perTick;
      perTick *= 1 + 0.15 * drift;
      tick += value;
    }
    ticks.push(tick);
    tempos.push(60 / perTick / BEAT);
  }
  tempos.sort((a, b) => a - b);
  return { ticks, bpm: tempos[tempos.length >> 1] ?? bpm };
}

// Playing to a metronome: the grid is fixed, apart from a constant reaction or audio delay.
function followClick(times, bpm, step, bar, anchor) {
  const perTick = 60 / bpm / BEAT;
  const raw = times.map((t) => (t - anchor) / perTick);
  let offset = 0;
  if (raw.length >= 4) {
    let x = 0;
    let y = 0;
    for (const r of raw) {
      x += Math.cos((2 * Math.PI * r) / step);
      y += Math.sin((2 * Math.PI * r) / step);
    }
    offset = (Math.atan2(y, x) / (2 * Math.PI)) * step;
  }
  let last = -Infinity;
  const ticks = raw.map((r) => {
    let t = Math.round((r - offset) / step) * step;
    if (t <= last) t = last + step;
    last = t;
    return t;
  });
  const start = Math.floor(ticks[0] / bar) * bar;
  return { ticks: ticks.map((t) => t - start), bpm };
}

// notes: [{ time, end, midis }] in seconds, end null while still sounding.
export function quantize(notes, { mode = 'auto', bpm = 100, anchor = 0, scale = 1, grid = 'sixteenth', beats = 4 } = {}) {
  if (!notes.length) return { bpm: mode === 'auto' ? null : bpm, notes: [] };
  const step = GRIDS[grid];
  const bar = beats * BEAT;
  const times = notes.map((n) => n.time);
  let result;
  if (mode === 'auto') {
    const tempo = estimateTempo(times, step);
    result = followPlayer(times, (tempo ?? 100) * scale, step, bar);
    if (!tempo) result.bpm = null;
  } else {
    result = followClick(times, bpm, step, bar, anchor);
  }
  const perTick = 60 / (result.bpm ?? 100) / BEAT;
  const { ticks } = result;
  const unit = Math.max(step, step === 4 ? 4 : 6);
  const out = notes.map((n, i) => {
    const tick = ticks[i];
    const sounded = n.end == null ? null : (n.end - n.time) / perTick;
    let dur;
    if (i < notes.length - 1) {
      const room = ticks[i + 1] - tick;
      dur = room;
      if (sounded !== null) {
        const held = Math.max(step, Math.ceil(sounded / unit - 0.35) * unit);
        // Only a clear silence is written as a rest.
        if (room - held >= 6 && sounded < room * 0.75) dur = held;
      }
    } else {
      const options = step === 4 ? [4, 8, 12, 24, 36, 48] : [6, 12, 18, 24, 36, 48];
      const wanted = sounded ?? BEAT;
      dur = options.reduce((a, b) => (Math.abs(b - wanted) < Math.abs(a - wanted) ? b : a));
      dur = Math.min(dur, bar - (tick % bar));
    }
    return { ...n, tick, dur };
  });
  return { bpm: result.bpm, notes: out };
}

// Splits [from, to) inside one bar into lengths that can be written as single notes.
function split(from, to, triplet) {
  const parts = [];
  let t = from;
  while (t < to) {
    const inBeat = t % BEAT;
    const left = to - t;
    let len;
    if (inBeat === 0 && left >= BEAT) {
      len = [48, 36, 24, 18, 12].find((v) => v <= left && !(triplet && v === 18));
      // Keep the middle of the bar visible.
      if (t % (2 * BEAT) !== 0 && len > 24) len = 24;
    } else {
      const max = Math.min(left, BEAT - inBeat);
      len = triplet ? max : [9, 6, 3].find((v) => v <= max);
      if (!triplet && inBeat === 6 && left >= 12 && t % 24 !== 18) len = 12; // off-beat quarter
    }
    parts.push({ tick: t, dur: len });
    t += len;
  }
  return parts;
}

// Bars of [{ tick, dur, midis | null for a rest, source, tied, tuplet }], always completely filled.
export function toBars(notes, { beats = 4, grid = 'sixteenth' } = {}) {
  if (!notes.length) return [];
  const bar = beats * BEAT;
  const triplet = grid === 'triplet';
  const total = Math.ceil(Math.max(...notes.map((n) => n.tick + n.dur)) / bar) * bar;
  const spans = [];
  let t = 0;
  notes.forEach((n, i) => {
    if (n.tick > t) spans.push({ from: t, to: n.tick, midis: null });
    spans.push({ from: n.tick, to: n.tick + n.dur, midis: n.midis, source: i });
    t = n.tick + n.dur;
  });
  if (t < total) spans.push({ from: t, to: total, midis: null });

  const bars = Array.from({ length: total / bar }, () => []);
  for (const s of spans) {
    let last = null;
    for (let from = s.from; from < s.to; ) {
      const index = Math.floor(from / bar);
      const to = Math.min(s.to, (index + 1) * bar);
      const start = from - index * bar;
      const parts = !s.midis && to - from === bar ? [{ tick: 0, dur: bar, full: true }] : split(start, start + to - from, triplet);
      for (const p of parts) {
        const item = { ...p, midis: s.midis, source: s.source, tied: false, tuplet: null };
        if (triplet && !p.full && (p.tick % BEAT || p.dur % BEAT)) item.tuplet = Math.floor(p.tick / BEAT);
        if (last && s.midis) {
          last.tied = true;
          item.continued = true;
        }
        bars[index].push(item);
        last = item;
      }
      from = to;
    }
  }
  return bars;
}
