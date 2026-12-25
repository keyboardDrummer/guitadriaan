// An SVG guitar neck that lights up the notes being played.
import { OPEN_STRINGS, fingering, pitchClass } from './guitar.js';

const NS = 'http://www.w3.org/2000/svg';
const SHOWN = 15;
const W = 1200;
const H = 190;
const NUT = 54;
const TOP = 22;
const GAP = 29;

function make(tag, attrs, parent) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  parent?.append(el);
  return el;
}

// Real fret spacing: every fret divides the remaining string by the twelfth root of two.
const fretX = (n) => NUT + ((1 - 2 ** (-n / 12)) / (1 - 2 ** (-SHOWN / 12))) * (W - NUT - 8);
const spotX = (n) => (n === 0 ? NUT / 2 - 2 : (fretX(n - 1) + fretX(n)) / 2);
const stringY = (s) => TOP + (s - 1) * GAP;

export class Fretboard {
  constructor(svg) {
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    make('rect', { x: NUT, y: 6, width: W - NUT, height: H - 12, class: 'wood' }, svg);
    for (const n of [3, 5, 7, 9, 15]) make('circle', { cx: spotX(n), cy: H / 2, r: 9, class: 'inlay' }, svg);
    for (const y of [stringY(2) + GAP / 2, stringY(4) + GAP / 2]) make('circle', { cx: spotX(12), cy: y, r: 9, class: 'inlay' }, svg);
    for (let n = 1; n <= SHOWN; n++) {
      make('rect', { x: fretX(n) - 2, y: 6, width: 4, height: H - 12, class: 'fret' }, svg);
      make('rect', { x: fretX(n) + 2, y: 6, width: 3, height: H - 12, class: 'shade' }, svg);
    }
    make('rect', { x: NUT - 7, y: 4, width: 8, height: H - 8, class: 'nut' }, svg);
    for (let s = 1; s <= 6; s++) {
      const thick = 1.2 + s * 0.55;
      make('rect', { x: NUT, y: stringY(s) + 2, width: W - NUT, height: thick, class: 'shade' }, svg);
      make('rect', { x: 0, y: stringY(s) - thick / 2, width: W, height: thick, class: 'string' }, svg);
    }
    this.layer = make('g', {}, svg);
    this.hand = 1;
  }

  show(midis, flats) {
    this.layer.replaceChildren();
    if (!midis?.length) return;
    const { positions, hand } = fingering(midis, this.hand);
    this.hand = hand;
    for (const { string, fret, midi } of positions) {
      if (fret > SHOWN) continue;
      const g = make('g', { class: 'spot' }, this.layer);
      make('circle', { cx: spotX(fret), cy: stringY(string), r: 16 }, g);
      make('text', { x: spotX(fret), y: stringY(string) + 6 }, g).textContent = pitchClass(midi, flats);
    }
    // The same single note elsewhere on the neck.
    if (midis.length > 1) return;
    OPEN_STRINGS.forEach((open, i) => {
      const fret = midis[0] - open;
      if (fret < 0 || fret > SHOWN || positions.some((p) => p.string === i + 1)) return;
      make('circle', { cx: spotX(fret), cy: stringY(i + 1), r: 11, class: 'also' }, this.layer);
    });
  }
}
