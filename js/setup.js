// The setup screens: a quiet room, the six strings one by one, and a trial with what was learned.
// Nothing moves on by itself; the player confirms every step.
import { GuitarDetector } from './detector.js';
import { Calibration, PLUCKS, QUIET_SECONDS, STRINGS } from './calibrate.js';
import { octave, pitchClass } from './guitar.js';

const $ = (id) => document.getElementById(id);
const NAMES = ['Low E', 'A', 'D', 'G', 'B', 'High E'];
const TRIAL = 7;
const TRIAL_NOTES = 3;

const name = (midi) => pitchClass(midi) + octave(midi);

export class Setup {
  // `listening` turns a profile into detector settings. `done` gets the profile, or null when skipped.
  constructor(sampleRate, { listening, done }) {
    Object.assign(this, { sampleRate, listening, done });
    $('strings').replaceChildren(...[...STRINGS].reverse().map((midi) => {
      const row = document.createElement('li');
      row.textContent = pitchClass(midi);
      return row;
    }));
    $('setup-next').onclick = () => (this.step === TRIAL ? this.finish(this.profile) : this.go(this.step + 1));
    $('setup-back').onclick = () => this.go(this.step - 1);
    $('setup-over').onclick = () => this.start();
    $('setup-skip').onclick = () => this.finish(null);
    document.body.dataset.setup = 'on';
    this.start();
  }

  start() {
    this.calibration = new Calibration();
    this.go(0);
  }

  go(step) {
    this.step = step;
    this.heard = [];
    this.note = '';
    this.blocks = 0;
    this.lastPitch = -Infinity;
    if (step === TRIAL) {
      this.profile = this.calibration.profile();
      this.detector = new GuitarDetector(this.sampleRate, (e) => this.hear(e), this.listening(this.profile));
    } else {
      this.calibration.go(step);
      // While learning, hear even faint guitars.
      this.detector = new GuitarDetector(this.sampleRate, (e) => this.hear(e), { sensitivity: 0.9 });
    }
    const string = step > 0 && step < TRIAL;
    $('setup-count').textContent = step === TRIAL ? 'Last check' : `Step ${step + 1} of 7`;
    $('setup-title').textContent = step === 0 ? 'Don’t play yet' : string ? `${NAMES[step - 1]} string` : 'Play a few notes';
    $('setup-text').textContent = step === 0
      ? 'Hold the strings still for a few seconds, so I can hear what the room sounds like.'
      : string
        ? `Pluck only this string, let it ring, and tune it to ${name(STRINGS[step - 1])}.${step === 1 ? ' It is the thickest one.' : step === 6 ? ' It is the thinnest one.' : ''}`
        : 'Play single notes anywhere on the neck. Does the list show what you played?';
    [...$('strings').children].reverse().forEach((row, i) => {
      row.className = i + 1 === step ? 'on' : i + 1 < step ? 'ready' : '';
    });
    $('strings').hidden = step === TRIAL;
    $('setup-tuner').hidden = !string;
    $('setup-trial').hidden = step !== TRIAL;
    $('setup-back').hidden = step === 0;
    $('setup-over').hidden = step !== TRIAL;
    $('setup-next').textContent = step === TRIAL ? 'Yes, start playing' : 'Next';
    $('setup-heard').textContent = '';
    this.showPitch(null);
    this.show();
    $('setup-title').focus();
  }

  push(block) {
    if (this.step === TRIAL) {
      const { minLevel, sensitivity } = this.listening(this.profile);
      Object.assign(this.detector, { minLevel, sensitivity });
    }
    this.detector.push(block);
    if (this.step === 0 || this.step === TRIAL || ++this.blocks % 2) return;
    const pitch = this.detector.tuning();
    const now = this.detector.total / this.sampleRate;
    if (pitch !== null) {
      // A pause means a new pluck, maybe after turning the peg.
      if (now - this.lastPitch > 0.5) this.calibration.readings = [];
      this.lastPitch = now;
      this.showPitch(this.calibration.tune(pitch), pitch);
    }
    $('setup-tuner').classList.toggle('active', now - this.lastPitch < 0.3);
    this.show();
  }

  hear(event) {
    if (event.type === 'frame') $('setup-level').style.transform = `scaleX(${Math.min(1, Math.max(0, 1 + Math.log10(event.level + 1e-6) / 3))})`;
    if (this.step === TRIAL) {
      if (event.type !== 'note') return;
      this.heard.push(event.midis.map(name).join(' + '));
      $('setup-heard').textContent = this.heard.slice(-8).join('   ');
    } else if (this.calibration.hear(event) === 'guitar') this.note = 'I heard the guitar. Hold the strings still, starting again.';
    this.show();
  }

  showPitch(cents, pitch) {
    $('setup-needle').style.left = `${50 + Math.max(-50, Math.min(50, cents ?? 0))}%`;
    $('setup-tuner').classList.toggle('right', cents !== null && Math.abs(cents) <= 5);
    if (cents === null) $('setup-cents').textContent = 'Pluck the string';
    else if (Math.abs(cents) <= 5) $('setup-cents').textContent = 'In tune';
    else {
      const turn = cents < 0 ? 'tighten the string' : 'loosen the string';
      $('setup-cents').textContent = Math.abs(cents) < 100
        ? `${Math.abs(cents)} cents too ${cents < 0 ? 'low' : 'high'}: ${turn}`
        : `This is ${name(Math.round(pitch))}. Is it the right string? If so, ${turn}`;
    }
  }

  show() {
    const { calibration, step } = this;
    let ready;
    let text;
    if (step === TRIAL) {
      ready = this.heard.length >= TRIAL_NOTES;
      text = `${this.profile.noisy ? 'It is noisy here, so soft notes may be missed. ' : ''}${ready ? '' : `Play at least ${TRIAL_NOTES} notes.`}`;
    } else {
      ({ ready } = calibration);
      if (step === 0) text = ready ? 'Done. Press Next.' : this.note || `Listening for ${QUIET_SECONDS} seconds…`;
      else {
        const { plucks } = calibration.string;
        text = ready ? 'I can hear this string well. Press Next when it is in tune.'
          : plucks.length < PLUCKS ? `Heard ${plucks.length} of ${PLUCKS} plucks.` : 'Tune it closer to the middle to go on.';
      }
    }
    // Only real changes, so that screen readers are not flooded.
    if ($('setup-state').textContent !== text) $('setup-state').textContent = text;
    $('setup-next').disabled = !ready;
  }

  finish(profile) {
    this.close();
    this.done(profile);
  }

  close() {
    delete document.body.dataset.setup;
  }
}
