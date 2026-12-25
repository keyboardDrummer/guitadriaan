// Draws bars as standard notation with tablature underneath, using VexFlow (a global script).
import { fingering } from './guitar.js';

const LENGTHS = { 3: '16', 6: '8', 9: '8d', 12: 'q', 18: 'qd', 24: 'h', 36: 'hd', 48: 'w' };
const TRIPLET_LENGTHS = { 4: '8', 8: 'q' };
export const SHARP_KEYS = ['c', 'c#', 'd', 'd#', 'e', 'f', 'f#', 'g', 'g#', 'a', 'a#', 'b'];
const FLAT_KEYS = ['c', 'db', 'd', 'eb', 'e', 'f', 'gb', 'g', 'ab', 'a', 'bb', 'b'];

// Guitar music is written an octave higher than it sounds.
const vexKey = (midi, flats) => `${(flats ? FLAT_KEYS : SHARP_KEYS)[midi % 12]}/${Math.floor(midi / 12)}`;

export class Score {
  constructor(root) {
    this.root = root;
    this.rows = [];
  }

  // bars come from toBars(); notes are the quantised notes that their `source` points to.
  draw(bars, notes, { beats, flats, follow = false }) {
    const width = this.root.clientWidth;
    if (!width) return;
    let hand = 1;
    const places = notes.map((n) => {
      const f = fingering(n.midis, hand);
      hand = f.hand;
      return f.positions;
    });

    const densest = Math.max(4, ...bars.map((b) => b.length));
    const perRow = Math.max(1, Math.min(4, Math.floor((width - 60) / Math.max(230, densest * 34))));
    const count = Math.max(1, Math.ceil(bars.length / perRow));
    const grew = count > this.rows.length;
    while (this.rows.length > count) this.rows.pop().el.remove();

    for (let r = 0; r < count; r++) {
      const slice = bars.slice(r * perRow, (r + 1) * perRow);
      const before = bars[r * perRow - 1]?.at(-1);
      const open = !!before?.tied;
      // Finished rows are left alone; only a row whose content changed is drawn again.
      const used = slice.flat().map((i) => (i.midis ? places[i.source] : 0));
      const signature = JSON.stringify([width, perRow, beats, flats, r === 0, open, slice, used]);
      let row = this.rows[r];
      if (row?.signature === signature) continue;
      if (!row) {
        row = { el: document.createElement('div') };
        row.el.className = 'row';
        this.root.append(row.el);
        this.rows[r] = row;
      }
      row.signature = signature;
      row.el.replaceChildren();
      this.drawRow(row.el, slice, { width, perRow, beats, flats, first: r === 0, number: r * perRow + 1, open, places });
    }
    if (follow && grew && count > 1) this.rows.at(-1).el.scrollIntoView({ block: 'nearest' });
  }

  drawRow(el, bars, { width, perRow, beats, flats, first, number, open, places }) {
    const VF = Vex.Flow;
    const renderer = new VF.Renderer(el, VF.Renderer.Backends.SVG);
    // Leave room for ledger lines above the stave.
    const highest = Math.max(0, ...bars.flat().flatMap((i) => i.midis ?? []));
    const top = 14 + Math.max(0, Math.round((highest - 72) * 3));
    const tabTop = top + 112;
    renderer.resize(width, tabTop + 125);
    const ctx = renderer.getContext();
    ctx.setFillStyle('currentColor').setStrokeStyle('currentColor');
    const lead = first ? 78 : 44;
    const barWidth = (width - 10 - lead) / perRow;
    const pairs = [];
    let x = 8;

    (bars.length ? bars : [[]]).forEach((items, b) => {
      const w = barWidth + (b === 0 ? lead : 0);
      const stave = new VF.Stave(x, top, w);
      const tab = new VF.TabStave(x, tabTop, w);
      if (b === 0) {
        stave.addClef('treble', 'default', '8vb');
        tab.addClef('tab');
        if (first) stave.addTimeSignature(`${beats}/4`);
        stave.setMeasure(number);
      }
      const line = { strokeStyle: 'var(--staff)', fillStyle: 'var(--staff)' };
      stave.setStyle(line);
      tab.setStyle(line);
      const from = Math.max(stave.getNoteStartX(), tab.getNoteStartX());
      stave.setNoteStartX(from);
      tab.setNoteStartX(from);
      stave.setContext(ctx).draw();
      tab.setContext(ctx).draw();
      if (b === 0) {
        new VF.StaveConnector(stave, tab).setType(VF.StaveConnector.type.SINGLE_LEFT).setContext(ctx).draw();
      }
      x += w;
      if (!items.length) return;

      const upper = [];
      const lower = [];
      for (const item of items) {
        const triplet = item.tuplet !== null;
        const length = item.full ? 'w' : (triplet && TRIPLET_LENGTHS[item.dur]) || LENGTHS[item.dur];
        const dots = length.endsWith('d') ? 1 : 0;
        const duration = length.replace('d', '');
        let note;
        let tabNote;
        if (item.midis) {
          note = new VF.StaveNote({ keys: item.midis.map((m) => vexKey(m, flats)), duration, dots, auto_stem: true });
          if (dots) VF.Dot.buildAndAttach([note], { all: true });
          note.setAttribute('id', `n${item.source}-${number + b}-${item.tick}`);
          const positions = places[item.source].map((p) => ({ str: p.string, fret: p.fret }));
          tabNote = item.continued || !positions.length ? new VF.GhostNote({ duration, dots }) : new VF.TabNote({ positions, duration, dots });
        } else {
          note = new VF.StaveNote({ keys: [item.full || duration === 'w' ? 'd/5' : 'b/4'], duration: `${duration}r`, dots, align_center: !!item.full });
          if (dots) VF.Dot.buildAndAttach([note], { all: true });
          tabNote = new VF.GhostNote({ duration, dots });
        }
        upper.push(note);
        lower.push(tabNote);
        pairs.push({ item, note });
      }

      const tuplets = [];
      for (const id of new Set(items.map((i) => i.tuplet).filter((t) => t !== null))) {
        const inside = (list) => list.filter((_, i) => items[i].tuplet === id);
        const options = { num_notes: 3, notes_occupied: 2 };
        tuplets.push(new VF.Tuplet(inside(upper), { ...options, bracketed: inside(upper).length < 3 }));
        new VF.Tuplet(inside(lower), options);
      }
      const voices = [upper, lower].map((list) => new VF.Voice({ num_beats: beats, beat_value: 4 }).setMode(VF.Voice.Mode.SOFT).addTickables(list));
      VF.Accidental.applyAccidentals([voices[0]], 'C');
      const beams = VF.Beam.generateBeams(upper, { groups: [new VF.Fraction(1, 4)], beam_rests: false });
      new VF.Formatter().joinVoices([voices[0]]).joinVoices([voices[1]]).format(voices, x - from - 24);
      voices[0].draw(ctx, stave);
      voices[1].draw(ctx, tab);
      for (const beam of beams) beam.setContext(ctx).draw();
      for (const tuplet of tuplets) tuplet.setContext(ctx).draw();
    });

    // Ties, including halves of ties that run over a line break.
    const indices = (item) => item.midis.map((_, i) => i);
    const tie = (a, b, item) =>
      new VF.StaveTie({ first_note: a, last_note: b, first_indices: indices(item), last_indices: indices(item) }).setContext(ctx).draw();
    if (open && pairs[0]?.item.midis) tie(null, pairs[0].note, pairs[0].item);
    pairs.forEach(({ item, note }, i) => {
      if (item.tied) tie(note, pairs[i + 1]?.note ?? null, item);
    });

    const svg = el.querySelector('svg');
    svg.setAttribute('aria-hidden', 'true');
    for (const { item, note } of pairs) {
      if (item.midis) note.getSVGElement()?.setAttribute('data-source', item.source);
    }
  }

  highlight(source) {
    for (const el of this.root.querySelectorAll('.on')) el.classList.remove('on');
    if (source === null) return;
    for (const el of this.root.querySelectorAll(`[data-source="${source}"]`)) el.classList.add('on');
  }
}
