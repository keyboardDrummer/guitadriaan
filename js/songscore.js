// Draws a piece as one long line that slides along while the player moves through it.
// Every bar is its own drawing, so only the bar that changed is drawn again.
import { fingering } from './guitar.js';
import { SHARP_KEYS } from './score.js';

const HEIGHT = 276;
const ROAD = 40; // height of the middle of the tempo road, in its own drawing
const SVG = 'http://www.w3.org/2000/svg';
const TOP = 40;
const TAB_TOP = 152;
const SCALE = 1.2;
const vexKey = (midi, head = '') => `${SHARP_KEYS[midi % 12]}/${Math.floor(midi / 12)}${head}`;

function canvas(el, width) {
  const VF = Vex.Flow;
  el.replaceChildren();
  const renderer = new VF.Renderer(el, VF.Renderer.Backends.SVG);
  renderer.resize(width * SCALE, HEIGHT * SCALE);
  const ctx = renderer.getContext();
  ctx.scale(SCALE, SCALE);
  ctx.setFillStyle('currentColor').setStrokeStyle('currentColor');
  el.querySelector('svg').setAttribute('aria-hidden', 'true');
  return ctx;
}

const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const LINES = { strokeStyle: 'var(--staff)', fillStyle: 'var(--staff)' };

export class SongScore {
  constructor(root, onPick) {
    this.root = root;
    this.onPick = onPick;
  }

  // Lays out a new follower from its first bar.
  open(song, follower) {
    this.song = song;
    this.follower = follower;
    const head = document.createElement('div');
    head.className = 'clef';
    this.drawHead(head);
    this.bars = follower.bars.map((_, i) => {
      const el = document.createElement('button');
      el.className = 'measure';
      el.setAttribute('aria-label', `Start from bar ${i + 1}`);
      el.title = `Start from bar ${i + 1}`;
      el.onclick = () => this.onPick(i);
      return el;
    });
    const end = document.createElement('div');
    end.className = 'after';
    // Room to keep the player's place in view; a short piece has no need of it.
    this.root.replaceChildren(head, ...this.bars, ...(song.once ? [] : [end]));
    this.drawn = [];
    this.places = []; // per bar, the [tick, x] of each note
    this.line = document.createElement('i');
    this.line.className = 'line';
    this.line.hidden = true;
    this.x = null;
    this.road = document.createElementNS(SVG, 'svg');
    this.road.setAttribute('class', 'road');
    this.road.setAttribute('aria-hidden', 'true');
    this.other = document.createElement('i'); // the other player, when there are two
    this.other.className = 'line other';
    this.other.hidden = true;
    this.root.append(this.road, this.other, this.line);
    this.update(false);
  }

  drawHead(el) {
    const VF = Vex.Flow;
    const ctx = canvas(el, 72);
    const stave = new VF.Stave(6, TOP, 100, { right_bar: false });
    stave.addClef('treble', 'default', '8vb').addKeySignature(this.song.key);
    const tab = new VF.TabStave(6, TAB_TOP, 100, { right_bar: false }).addClef('tab');
    for (const s of [stave, tab]) s.setStyle(LINES).setContext(ctx).draw();
    new VF.StaveConnector(stave, tab).setType(VF.StaveConnector.type.SINGLE_LEFT).setContext(ctx).draw();
  }

  // Which pass through each bar to show: the latest one that has been reached.
  visits() {
    const { steps, at } = this.follower;
    const shown = [];
    const now = steps[Math.min(at, steps.length - 1)].visit;
    steps.forEach(({ bar, visit }) => {
      if (shown[bar] === undefined || visit <= now) shown[bar] = visit;
    });
    // On a repeat, the section starts clean again.
    const current = steps.find((s) => s.visit === now).bar;
    const section = this.song.sections.find(([from, to]) => current >= from && current < to);
    for (let bar = current; bar < section[1]; bar++) {
      shown[bar] = steps.find((s) => s.bar === bar && s.visit >= now).visit;
    }
    return shown;
  }

  // Where a position in ticks is on the score, in pixels.
  placeOf(tick) {
    const length = this.song.beats * 12;
    const visit = Math.min(Math.floor(tick / length), this.follower.steps.at(-1).visit);
    const { bar } = this.follower.steps.find((s) => s.visit === visit);
    const inBar = tick - visit * length;
    const places = [...this.places[bar], [length, this.bars[bar].offsetWidth]];
    const after = Math.max(1, places.findIndex(([t]) => t > inBar));
    const [[t0, x0], [t1, x1]] = [places[after - 1], places[after]];
    return this.bars[bar].offsetLeft + x0 + ((x1 - x0) * Math.min(t1 - t0, inBar - t0)) / (t1 - t0);
  }

  // Shows where the other player is, or nothing for null.
  moveOther(tick) {
    this.other.hidden = tick === null;
    if (tick !== null) this.other.style.transform = `translateX(${this.placeOf(tick)}px)`;
  }

  // Moves the line to a position in ticks, and the score along with it.
  moveLine(tick) {
    const x = this.placeOf(tick);
    // Glide over small corrections; jump only when far off.
    const far = this.x === null || Math.abs(x - this.x) > 300;
    this.x = far ? x : this.x + (x - this.x) * 0.3;
    this.line.hidden = false;
    this.line.style.transform = `translateX(${this.x}px)`;
    if (!calm()) this.root.scrollLeft = this.x - this.root.clientWidth * 0.4;
  }

  hideLine() {
    this.line.hidden = true;
    this.x = null;
  }

  update(smooth = true, tempo = null) {
    const { steps, state, at, done } = this.follower;
    const visits = this.visits();
    this.bars.forEach((el, bar) => {
      const items = [];
      steps.forEach((s, i) => {
        if (s.bar === bar && s.visit === visits[bar]) items.push({ step: s.step, ...state[i], next: i === at });
      });
      const signature = JSON.stringify(items);
      if (this.drawn[bar] === signature) return;
      this.drawn[bar] = signature;
      this.drawBar(el, bar, items);
    });
    this.drawRoad(visits, tempo);
    // While the line is moving, the score follows that instead.
    if (!this.line.hidden && !calm()) return;
    const target = done ? this.bars.at(-1) : this.root.querySelector('.next');
    if (!target) return;
    const box = this.root.getBoundingClientRect();
    const left = this.root.scrollLeft + target.getBoundingClientRect().left - box.left - box.width * 0.4;
    this.root.scrollTo({ left: Math.max(0, left), behavior: smooth && !calm() ? 'smooth' : 'instant' });
  }

  // The tempo as a road under the whole piece: up is faster, down is slower.
  drawRoad(visits, tempo) {
    const length = this.song.beats * 12;
    const { steps, at: next } = this.follower;
    const now = steps[next - 1]?.tick ?? -1;
    const points = []; // [x, height, tempo a beat later compared with a beat earlier, driven]
    const labels = [];
    let height = 0;
    this.bars.forEach((el, bar) => {
      const from = visits[bar] * length;
      const bpm = tempo?.between(from, from + length, length * 0.6);
      if (bpm) labels.push([el.offsetLeft + 6, `♩ = ${Math.round(bpm)}`]);
      for (const [tick, x] of this.places[bar]) {
        const at = from + tick;
        const near = tempo?.between(at - 12, at + 12, 16);
        // Without a measurement here the road just goes on.
        if (near) height = Math.max(-16, Math.min(16, 55 * Math.log2(near / tempo.base)));
        const before = tempo?.between(at - 24, at, 16);
        const after = tempo?.between(at, at + 24, 16);
        points.push([el.offsetLeft + x, height, before && after ? after / before : 1, at <= now]);
      }
    });
    const last = this.bars.at(-1);
    const width = last.offsetLeft + last.offsetWidth;
    const reached = points.findLastIndex((p) => p[3]);
    points.unshift([this.bars[0].offsetLeft, points[0][1], 1, false]);
    points.push([width, height, 1, false]);
    // Curves with level ends, so that the road has no corners.
    const path = (list) => list.map(([x, h], i) => {
      const y = ROAD - h;
      if (!i) return `M${x} ${y}`;
      const middle = (list[i - 1][0] + x) / 2;
      return `C${middle} ${ROAD - list[i - 1][1]} ${middle} ${y} ${x} ${y}`;
    }).join('');
    const add = (tag, attributes, text = '') => {
      const el = document.createElementNS(SVG, tag);
      for (const [key, value] of Object.entries(attributes)) el.setAttribute(key, value);
      el.textContent = text;
      return el;
    };
    const driven = points.slice(0, reached + 2);
    const arrows = points.flatMap(([x, h, change], i) => {
      if (Math.abs(change - 1) < 0.06 || i > reached + 1) return [];
      const way = change > 1 ? 1 : -1;
      return [-7, 0, 7].map((dx) => `M${x + dx - 3 * way} ${ROAD - h - 5}l${6 * way} 5l${-6 * way} 5`);
    });
    this.road.setAttribute('width', width);
    this.road.replaceChildren(
      add('path', { d: path(points), class: 'ahead' }),
      ...(reached < 0 ? [] : [add('path', { d: path(driven), class: 'driven' })]),
      add('path', { d: path(points), class: 'lane' }),
      add('path', { d: arrows.join(''), class: 'arrows' }),
      ...labels.map(([x, text]) => add('text', { x, y: 86 }, text)),
    );
  }

  drawBar(el, bar, items) {
    const VF = Vex.Flow;
    const wrongCount = items.reduce((sum, i) => sum + Math.min(4, i.wrong.length), 0);
    const first = bar === 0 ? 24 : 0;
    const width = first + (items.length > 3 ? 285 : 150) + wrongCount * 32;
    const ctx = canvas(el, width);
    const { sections, once } = this.song;
    const stave = new VF.Stave(0, TOP, width);
    const tab = new VF.TabStave(0, TAB_TOP, width);
    if (first) stave.addTimeSignature(`${this.song.beats}/4`);
    ctx.setFont('sans-serif', 9);
    ctx.fillText(String(bar + 1), 5, TOP + 30);
    for (const s of [stave, tab]) {
      if (!once && sections.some(([from]) => from === bar)) s.setBegBarType(VF.Barline.type.REPEAT_BEGIN);
      else s.setBegBarType(VF.Barline.type.NONE);
      if (!once && sections.some(([, to]) => to === bar + 1)) s.setEndBarType(VF.Barline.type.REPEAT_END);
      s.setStyle(LINES).setContext(ctx).draw();
    }

    const upper = [];
    const lower = [];
    const basses = [];
    const marks = []; // [drawn note, class]
    let hand = 1;
    for (const { step, played, next, wrong } of items) {
      const duration = step.dur === 4 ? '8' : 'q';
      const keys = step.notes.map((n) => n.midi).sort((a, b) => a - b);
      const note = new VF.StaveNote({ keys: keys.map((m) => vexKey(m, step.harmonic ? '/d2' : '')), duration, stem_direction: 1 });
      const spots = [...step.notes, ...(step.bass ? [step.bass] : [])];
      const fret = new VF.TabNote({ positions: spots.map((n) => ({ str: n.string, fret: step.harmonic && n !== step.bass ? `<${n.fret}>` : n.fret })), duration });
      if (wrong.length) {
        // Mistakes sit just before the note that was expected, with crossed heads.
        const shown = wrong.slice(-4);
        // Full size: these are mistakes to notice, not ornaments.
        Object.defineProperty(VF.GraceNote, 'SCALE', { value: 1, configurable: true });
        const crossed = shown.map((w) => new VF.GraceNote({ keys: w.midis.map((m) => vexKey(m, '/x2')), duration: 'q', stem_direction: 1 }));
        const frets = shown.map((w) => {
          const f = fingering(w.midis, hand);
          return new VF.GraceTabNote({ positions: f.positions.map((p) => ({ str: p.string, fret: p.fret })), duration: '8' });
        });
        note.addModifier(new VF.GraceNoteGroup(crossed), 0);
        fret.addModifier(new VF.GraceNoteGroup(frets), 0);
        for (const n of [...crossed, ...frets]) marks.push([n, 'wrong']);
      }
      hand = Math.max(1, Math.min(...step.notes.map((n) => n.fret)));
      upper.push(note);
      lower.push(fret);
      const mark = played ? 'played' : next ? 'next' : null;
      if (mark) marks.push([note, mark], [fret, mark]);
      if (step.bass) {
        const dots = step.bassDur === 36 ? 1 : 0;
        const bass = new VF.StaveNote({ keys: [vexKey(step.bass.midi)], duration: 'h', dots, stem_direction: -1 });
        if (dots) VF.Dot.buildAndAttach([bass], { all: true });
        basses.push(bass);
        if (mark) marks.push([bass, mark]);
      }
    }
    if (items.length < 3) {
      upper.push(new VF.StaveNote({ keys: ['b/4'], duration: 'qr' }));
      lower.push(new VF.GhostNote({ duration: 'q' }));
      basses.push(new VF.GhostNote({ duration: 'q' }));
    }

    const tuplets = [];
    const beams = [];
    if (items[0].step.dur === 4) {
      for (let i = 0; i < 9; i += 3) {
        const three = upper.slice(i, i + 3);
        tuplets.push(new VF.Tuplet(three, { num_notes: 3, notes_occupied: 2, bracketed: false }));
        new VF.Tuplet(lower.slice(i, i + 3), { num_notes: 3, notes_occupied: 2 });
        beams.push(new VF.Beam(three));
      }
    }
    const voices = [upper, basses, lower].map((notes) => new VF.Voice({ num_beats: this.song.beats, beat_value: 4 }).setMode(VF.Voice.Mode.SOFT).addTickables(notes));
    VF.Accidental.applyAccidentals([voices[0], voices[1]], this.song.key);
    const from = Math.max(stave.getNoteStartX(), tab.getNoteStartX(), 14);
    for (const s of [stave, tab]) s.setNoteStartX(from);
    new VF.Formatter().joinVoices(voices.slice(0, 2)).joinVoices([voices[2]]).format(voices, width - from - 22);
    voices[0].draw(ctx, stave);
    voices[1].draw(ctx, stave);
    voices[2].draw(ctx, tab);
    for (const part of [...beams, ...tuplets]) part.setContext(ctx).draw();
    this.places[bar] = items.map(({ step }, i) => [step.tick, (upper[i].getAbsoluteX() + 6) * SCALE]);
    for (const [note, mark] of marks) note.getSVGElement()?.classList.add(mark);
  }
}
