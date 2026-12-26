import { GuitarDetector } from './detector.js';
import { quantize, toBars } from './rhythm.js';
import { chordName, octave, pitchClass } from './guitar.js';
import { Setup } from './setup.js';
import { Score } from './score.js';
import { demoNotes, render } from './synth.js';
import { Follower, SONGS, performance as perform } from './song.js';
import { Metronome, TempoTracker } from './tempo.js';
import { SongScore } from './songscore.js';
import { Duet, results } from './duet.js';
import { connect } from './net.js';
import { COMMANDS, Commands } from './commands.js';

const $ = (id) => document.getElementById(id);
const score = new Score($('score'));

const SAVED = ['music', 'repeats', 'mode', 'bpm', 'beats', 'grid', 'names', 'sensitivity', 'click', 'tick', 'shift'];
let settings = { music: 'free', repeats: false, mode: 'auto', bpm: 90, beats: 4, grid: 'sixteenth', names: 'sharps', sensitivity: 50, click: true, tick: false, shift: 30 }; // shift in milliseconds: browsers add about this much without saying so
try {
  settings = { ...settings, ...JSON.parse(localStorage.getItem('guitadriaan') ?? '{}') };
} catch {
  // Storage can be blocked or damaged; the defaults work fine.
}

// What each microphone was found to pick up from this guitar, by device.
let profiles = {};
try {
  profiles = JSON.parse(localStorage.getItem('guitadriaan-microphones') ?? '{}') ?? {};
} catch {
  // Then the player is simply asked to set up again.
}
function saveProfiles() {
  try {
    localStorage.setItem('guitadriaan-microphones', JSON.stringify(profiles));
  } catch {
    // It still works for this visit.
  }
}

let notes = []; // { id, time, end, midis }, times in seconds on the audio clock
let scale = 1; // the "half" and "double" tempo corrections
let anchor = 0; // when the metronome's first beat fell
let ctx = null;
let session = null; // what is running: { kind: 'mic' | 'demo' | 'play', stop() }
let wantMic = true; // listening starts by itself, until the player turns it off
let asking = false; // waiting for permission to use the microphone
let mic = null; // the microphone's stream, kept open while it is wanted
const skipped = new Set(); // microphones whose setup was skipped, until the page is opened again
let stale = false; // the notes on the page are from an earlier take
let paused = false;
let written = { bpm: null, notes: [] };

// Playing along with a piece, or free playing when null.
let follower = null;
let song = null;
let offs = []; // per step, how many seconds the note was from the player's own steady beat
const tempo = new TempoTracker();
const metronome = new Metronome(36);
function resetTempo() {
  tempo.reset();
  metronome.reset();
}
const songScore = new SongScore($('song'), (bar) => {
  if (session?.kind === 'demo' || duet) return;
  follower.restart(follower.steps.findIndex((s) => s.bar === bar));
  paused = false;
  resetTempo();
  showProgress(false);
});
const beatsPerBar = () => (song ? song.beats : settings.beats);
const flats = () => settings.names === 'flats' && !follower;

function say(text, isError = false) {
  $('status').textContent = text;
  $('status').classList.toggle('error', isError);
}

// ---- Score ----

let queued = false;
function redraw() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => {
    queued = false;
    written = quantize(notes, { ...settings, anchor, scale });
    score.draw(toBars(written.notes, settings), written.notes, { beats: settings.beats, flats: flats(), follow: !!session && session.kind !== 'play' });
    $('score').setAttribute('aria-label', describe());
    $('tempo').textContent = settings.mode === 'auto' ? (written.bpm ? `♩ = ${Math.round(written.bpm)}` : '♩ = –') : `♩ = ${settings.bpm}`;
    $('empty').hidden = notes.length > 0;
    updateButtons();
  });
}

function showProgress(smooth = true) {
  songScore.update(smooth, tempo, metronome);
  const { rightCount, wrongCount, steps, done, at } = follower;
  const wrong = `${wrongCount} wrong ${wrongCount === 1 ? 'note' : 'notes'}`;
  $('progress').textContent = done ? `Finished: ${rightCount} of ${steps.length} played, ${wrong}` : `Bar ${steps[at].bar + 1} of ${song.bars.length}, ${wrong}`;
  $('song-tempo').textContent = `♩ = ${settings.mode === 'click' ? settings.bpm : metronome.bpm ? Math.round(metronome.bpm) : '–'}`;
  showCommands();
  updateButtons();
}

// Lights up the tempo on a beat.
function flash() {
  $('song-tempo').classList.add('on');
  setTimeout(() => $('song-tempo').classList.remove('on'), 130);
}

// Keeps the line moving at the player's tempo. `now` gives the time on the clock of the notes,
// and `delay` how long it takes before the player hears a sound we send out.
function runLine(now, delay = 0) {
  if (!follower) return;
  const own = session;
  let ticked = -Infinity; // when the last beat sounded
  const step = () => {
    if (session !== own || !follower) return songScore.hideLine();
    const next = follower.steps[follower.at];
    if (paused) {
      requestAnimationFrame(step);
      return;
    }
    if (next) {
      const position = tempo.position(now(), next.tick);
      songScore.moveLine(position);
      tellPosition(position);
    } else songScore.hideLine();
    // Once the tempo is known the beats keep coming, whether or not notes are missed.
    if (settings.mode === 'auto' && next && metronome.bpm) {
      const beat = metronome.nextBeat(now() + delay - 0.03, ticked);
      const time = metronome.timeOf(beat * 12);
      const wait = time - now() - delay;
      if (wait < 0.1) {
        const first = beat % song.beats === 0;
        if (settings.tick) soundClick(ctx.currentTime + Math.max(0, wait), first);
        setTimeout(flash, (wait + delay) * 1000);
        ticked = time;
      }
    }
    requestAnimationFrame(step);
  };
  step();
}

function openMusic() {
  resetTempo();
  offs = [];
  song = SONGS[settings.music] ?? null;
  follower = song && new Follower(song, settings);
  metronome.barTicks = beatsPerBar() * 12;
  document.body.dataset.music = song ? 'song' : 'free';
  document.body.dataset.song = settings.music;
  showSettings();
  if (follower) {
    songScore.open(song, follower);
    showProgress(false);
  } else redraw();
}

function describe() {
  if (!written.notes.length) return 'Empty score';
  return `Score: ${written.notes.map((n) => `${label(n.midis)} ${+(n.dur / 12).toFixed(2)} beats`).join(', ')}`;
}

const label = (midis) => midis.map((m) => pitchClass(m, flats()) + octave(m)).join(' ');

function updateButtons() {
  const kind = session?.kind;
  $('listen').setAttribute('aria-pressed', wantMic);
  $('listen').title = wantMic ? 'Stop listening' : 'Start listening';
  $('demo').textContent = kind === 'demo' ? 'Stop demo' : 'Hear a demo';
  $('play').textContent = kind === 'play' ? 'Stop playback' : 'Play it back';
  $('demo').disabled = !!duet || kind === 'play';
  $('play').disabled = kind === 'demo' || !notes.length;
  $('clear').disabled = !notes.length;
  $('undo').disabled = !notes.length;
}

// ---- What is sounding now ----

function showNow(midis) {
  const chord = midis?.length > 1 ? chordName(midis, flats()) : null;
  const big = !midis?.length ? '–' : midis.length === 1 ? pitchClass(midis[0], flats()) : (chord ?? midis.map((m) => pitchClass(m, flats())).join(' '));
  $('note').textContent = big;
  $('note').classList.toggle('long', big.length > 4);
  $('note').classList.toggle('idle', !midis?.length);
  $('octave').textContent = midis?.length === 1 ? octave(midis[0]) : '';
  $('detail').textContent = midis?.length > 1 ? label(midis) : '';
}

function showFrame({ level, midi, cents }) {
  $('level').style.transform = `scaleX(${Math.min(1, Math.max(0, 1 + Math.log10(level + 1e-6) / 3))})`;
  const show = midi !== null && !(notes.at(-1)?.midis.length > 1 && notes.at(-1).end === null);
  $('tuner').classList.toggle('active', show);
  if (!show) return;
  $('needle').style.left = `${50 + Math.max(-50, Math.min(50, cents))}%`;
  $('cents').textContent = Math.abs(cents) <= 5 ? 'In tune' : `${Math.abs(cents)} cents ${cents < 0 ? 'flat' : 'sharp'}`;
}

// Detector settings for a microphone profile. The slider lets softer or only louder notes through.
function listening(profile) {
  const minLevel = (profile?.minLevel ?? 0) * 10 ** ((50 - settings.sensitivity) / 80);
  // A faint microphone needs a lower basic threshold than usual.
  const faint = minLevel ? Math.log10(0.012 / (0.7 * minLevel)) / 1.6 : 0;
  const sensitivity = profile ? Math.max(0.5, faint) : settings.sensitivity / 100;
  return { ...(profile && { minPurity: profile.minPurity, maxMisfit: profile.maxMisfit, cents: profile.cents }), minLevel, sensitivity };
}

function makeDetector(sampleRate, startTime, delay, options) {
  return new GuitarDetector(
    sampleRate,
    (e) => {
      if (e.type === 'frame') return showFrame(e);
      // The player can correct for delays that the browser does not know about.
      const time = startTime + e.time - delay - (session?.kind === 'mic' ? settings.shift / 1000 : 0);
      if (e.type === 'note') {
        if (stale) {
          // The first new note starts a new take.
          notes = [];
          scale = 1;
          stale = false;
        }
        if (follower && session?.kind === 'mic' && heardCommand({ ...e, time })) return redraw();
        notes.push({ id: e.id, time, end: null, midis: e.midis });
        showNow(e.midis);
        if (follower && !paused) {
          tempo.stir(time);
          if (follower.hear({ ...e, time, perTick: tempo.steady }) === 'right') {
            const index = follower.last;
            const { tick } = follower.steps[index];
            // The first few notes set the beat, so they cannot be off it.
            const due = tempo.points.length > 3 ? tempo.timeOf(tick) : null;
            offs[index] = due === null ? 0 : time - due;
            tempo.hear(tick, time, index);
            metronome.follow(tempo);
          }
          showProgress();
          tellResults();
        }
      } else {
        const note = notes.findLast((n) => n.id === e.id && n.end === null);
        if (note) note.end = time;
      }
      redraw();
    },
    options,
  );
}

// ---- Audio ----

async function audio() {
  ctx ??= new AudioContext({ latencyHint: 'interactive' });
  if (ctx.state === 'running') return ctx;
  // Some browsers only start audio once the page has been touched.
  const wake = () => ctx.resume();
  const hint = setTimeout(() => say('Click or tap anywhere to start.'), 600);
  for (const event of ['pointerdown', 'keydown']) addEventListener(event, wake);
  await new Promise((resolve) => {
    const check = () => ctx.state === 'running' && resolve();
    ctx.addEventListener('statechange', check);
    ctx.resume().then(check, () => {});
  });
  clearTimeout(hint);
  for (const event of ['pointerdown', 'keydown']) removeEventListener(event, wake);
  return ctx;
}

function begin(kind, message) {
  // A new take replaces the previous one. When only listening, that waits for the first note.
  stale = kind === 'mic' && settings.mode === 'auto';
  if (!stale) {
    notes = [];
    scale = 1;
  }
  showNow(null);
  say(message);
  redraw();
  if (follower) {
    paused = false;
    commands.reset();
    // Carry on where the player left off, unless that was the end.
    if (duet) duet.over && restartBoth();
    else if (follower.done || kind === 'demo') {
      follower.restart();
      resetTempo();
    }
    showProgress(false);
  }
  session = { kind, stop() {} };
}

function finish(message = '') {
  const ended = session;
  session = null;
  ended?.stop();
  for (const n of notes) n.end ??= n.time + 0.5;
  $('level').style.transform = 'scaleX(0)';
  $('tuner').classList.remove('active');
  showNow(null);
  score.highlight(null);
  say(message);
  if (ended?.kind === 'demo' && follower) {
    follower.restart();
    resetTempo();
    showProgress(false);
  }
  redraw();
  // After a demo or a change, go back to listening.
  if (wantMic) listen({ message }).catch(noAudio);
}

const noAudio = (error) => say(`Audio could not be started (${error.message}).`, true);

function release() {
  mic?.getTracks().forEach((t) => t.stop());
  mic = null;
}

function micProblem(error) {
  if (!window.isSecureContext) return 'The microphone only works on a secure (https) page.';
  if (error?.name === 'NotAllowedError') return 'Microphone access is blocked. Allow it in your browser’s address bar, then try again.';
  if (error?.name === 'NotFoundError' || error?.name === 'OverconstrainedError') return 'No microphone was found. Connect one, then try again.';
  if (error?.name === 'NotReadableError') return 'Another program is using the microphone. Close it, then try again.';
  return `The microphone could not be started (${error?.message ?? 'not supported by this browser'}).`;
}

async function listen({ setUp = false, message = '' } = {}) {
  if (asking || session) return;
  asking = true;
  try {
    const wanted = $('device').value;
    const track = mic?.getAudioTracks()[0];
    if (track?.readyState !== 'live' || (wanted && wanted !== track.getSettings().deviceId)) {
      release();
      if (!message) say('Allow the microphone to begin. The sound stays on your device.');
      // Browsers tune microphones for speech; those filters would erase a ringing guitar.
      mic = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, ...(wanted && { deviceId: { exact: wanted } }) },
      });
    }
    if (wantMic && !session) {
      await audio();
      await loadWorklet();
    }
  } catch (error) {
    release();
    wantMic = false;
    asking = false;
    updateButtons();
    say(micProblem(error), true);
    return;
  }
  asking = false;
  if (!wantMic) return release();
  // A demo was started meanwhile; listening follows after it.
  if (session) return;
  const stream = mic;
  listDevices(stream);

  const click = settings.mode === 'click';
  const track = stream.getAudioTracks()[0];
  const device = track.getSettings().deviceId ?? 'default';
  let profile = profiles[device];
  let setup = null;
  let stopClick = null;
  const ready = click ? 'Counting in one bar…' : follower ? 'Listening. The score waits for you and moves on with each right note.' : 'Listening. Play something.';
  begin('mic', message ? `${message} ${ready}` : ready);
  // How much later the microphone hears the player than the player hears a click.
  const sending = (ctx.outputLatency || 0) + (ctx.baseLatency || 0);
  const delay = click || follower ? sending + (track.getSettings().latency || 0) : 0;
  const source = ctx.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(ctx, 'capture', { numberOfOutputs: 0 });
  let detector = null;
  let samples = 0;
  const own = session;
  node.port.onmessage = ({ data }) => {
    if (session !== own) return;
    const start = data.start + samples / ctx.sampleRate;
    samples += data.block.length;
    if (setup) return setup.push(data.block);
    detector ??= makeDetector(ctx.sampleRate, start, delay, listening(profile));
    const { minLevel, sensitivity } = listening(profile);
    Object.assign(detector, { minLevel, sensitivity });
    detector.push(data.block);
  };
  source.connect(node);
  // A profile from before the setup had steps lacks some of what is needed.
  if (setUp || (!profile?.maxMisfit && !skipped.has(device))) {
    if (!profile?.maxMisfit) profile = undefined;
    const before = settings.sensitivity;
    update({ sensitivity: 50 });
    setup = new Setup(ctx.sampleRate, {
      listening,
      done(found) {
        setup = null;
        if (found) {
          profile = profiles[device] = found;
          saveProfiles();
        } else {
          skipped.add(device);
          update({ sensitivity: before });
        }
        if (click) stopClick = startClick();
        $('listen').focus();
        showCommands();
      },
    });
  } else if (click) stopClick = startClick();
  track.onended = () => {
    if (session !== own) return;
    wantMic = false;
    finish('The microphone was disconnected.');
    release();
  };
  runLine(() => ctx.currentTime - sending, sending);
  own.stop = () => {
    setup?.close();
    detector?.flush();
    node.port.onmessage = null;
    source.disconnect();
    stopClick?.();
  };
  updateButtons();
}

let workletReady = null;
function loadWorklet() {
  workletReady ??= ctx.audioWorklet.addModule(new URL('./capture-worklet.js', import.meta.url)).catch((e) => {
    workletReady = null;
    throw e;
  });
  return workletReady;
}

async function listDevices(stream) {
  const current = stream.getAudioTracks()[0].getSettings().deviceId;
  const inputs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput' && d.deviceId);
  $('device').replaceChildren(...inputs.map((d, i) => new Option(d.label || `Microphone ${i + 1}`, d.deviceId, false, d.deviceId === current)));
  $('device-field').hidden = inputs.length < 2;
}

// Higher than any guitar note, so it cannot be mistaken for one.
function soundClick(time, first) {
  const osc = new OscillatorNode(ctx, { frequency: first ? 3500 : 2600 });
  const gain = new GainNode(ctx, { gain: 0.25 });
  gain.gain.setValueAtTime(0.25, time);
  gain.gain.exponentialRampToValueAtTime(0.001, time + 0.03);
  osc.connect(gain).connect(ctx.destination);
  osc.start(time);
  osc.stop(time + 0.04);
}

function startClick() {
  const { bpm } = settings;
  const beats = beatsPerBar();
  const beat = 60 / bpm;
  const first = ctx.currentTime + 0.15;
  anchor = first + beats * beat;
  let next = 0;
  const queue = [];
  const schedule = () => {
    while (first + next * beat < ctx.currentTime + 0.3) {
      const time = Math.max(ctx.currentTime, first + next * beat);
      queue.push({ time, beat: next % beats, bar: Math.floor(next / beats) });
      if (settings.click && !paused) soundClick(time, next % beats === 0);
      next++;
    }
  };
  schedule();
  const timer = setInterval(schedule, 50);
  let frame;
  const paint = () => {
    while (queue.length && queue[0].time <= ctx.currentTime) {
      const now = queue.shift();
      flash();
      [...$('beats-row').children].forEach((el, i) => el.classList.toggle('on', i === now.beat));
      if (now.bar === 1 && now.beat === 0) say('Listening. Play along with the beat.');
    }
    frame = requestAnimationFrame(paint);
  };
  paint();
  return () => {
    clearInterval(timer);
    cancelAnimationFrame(frame);
    for (const el of $('beats-row').children) el.classList.remove('on');
  };
}

function playSamples(samples, onEnd) {
  const buffer = ctx.createBuffer(1, samples.length, ctx.sampleRate);
  buffer.copyToChannel(samples, 0);
  const node = new AudioBufferSourceNode(ctx, { buffer });
  const start = ctx.currentTime + 0.05;
  node.connect(ctx.destination);
  node.onended = onEnd;
  node.start(start);
  return {
    start,
    stop() {
      node.onended = null;
      node.stop();
    },
  };
}

// The demo sends a synthesised guitar through the same detector as the microphone.
async function demo() {
  await audio();
  if (!follower) update({ mode: 'auto', beats: 4, grid: 'sixteenth' });
  begin('demo', settings.music === 'scale' ? 'A synthesised guitar plays the scale.' : follower ? 'A synthesised guitar plays the study, with two wrong notes and some tempo changes on purpose.' : 'A synthesised guitar plays Ode to Joy, and the app writes down what it hears.');
  const samples = render(follower ? perform(song, settings.music === 'etude' ? { slips: { 13: 65, 60: 70 }, pace: { 8: 1.2, 12: 0.95 } } : {}) : demoNotes(), ctx.sampleRate);
  const detector = makeDetector(ctx.sampleRate, 0, 0, {});
  const player = playSamples(samples, () => session === own && finish('That was the demo. Now try your own guitar.'));
  const own = session;
  runLine(() => ctx.currentTime - player.start);
  let sent = 0;
  let frame;
  const feed = () => {
    const until = Math.min(samples.length, Math.floor((ctx.currentTime - player.start) * ctx.sampleRate));
    if (until > sent) detector.push(samples.subarray(sent, until));
    sent = Math.max(sent, until);
    frame = requestAnimationFrame(feed);
  };
  feed();
  own.stop = () => {
    cancelAnimationFrame(frame);
    detector.flush();
    player.stop();
  };
  updateButtons();
}

async function playBack() {
  await audio();
  const perTick = 60 / (written.bpm ?? 100) / 12;
  const tune = written.notes.map((n) => ({ time: n.tick * perTick, duration: n.dur * perTick, midis: n.midis }));
  say('Playing the score as written.');
  session = { kind: 'play', stop() {} };
  const own = session;
  const player = playSamples(render(tune, ctx.sampleRate), () => session === own && finish());
  let at = -1;
  let frame;
  const follow = () => {
    const time = ctx.currentTime - player.start;
    const index = tune.findLastIndex((n) => n.time <= time);
    if (index !== at && index >= 0) {
      at = index;
      score.highlight(index);
      showNow(tune[index].midis);
    }
    frame = requestAnimationFrame(follow);
  };
  follow();
  own.stop = () => {
    cancelAnimationFrame(frame);
    player.stop();
  };
  updateButtons();
}

// ---- Commands, from the guitar or the buttons ----

const commands = new Commands();
let before = null; // where the player was before the first pluck of a command
let lastSound = 0; // when something was last heard, on the page's clock

const LABELS = {
  pause: () => (paused ? 'Continue' : 'Pause'),
  back: () => 'Back a bar',
  repeat: () => (follower.loop === null ? 'Repeat this bar' : 'Stop repeating'),
  restart: () => 'Start again',
  tick: () => (settings[tickSetting()] ? 'Tick off' : 'Tick on'),
};
const tickSetting = () => (settings.mode === 'click' ? 'click' : 'tick');
// In a game, both players stay on the same bars.
const available = () => COMMANDS.filter((c) => !duet || !['back', 'repeat'].includes(c.id));

// Takes a note; true when it completed a command, so that it is not part of the music.
function heardCommand(note) {
  lastSound = performance.now();
  const saved = follower.save();
  const command = commands.hear(note);
  if (commands.count === 1) before = saved;
  if (!command || !available().some((c) => c.id === command)) return false;
  // The plucks were not wrong notes.
  if (!paused) follower.load(before);
  showNow(note.midis);
  run(command);
  return true;
}

function run(command) {
  if (session?.kind === 'demo') return;
  if (command === 'pause') {
    paused = !paused;
    resetTempo();
  } else if (command === 'back') {
    follower.loop = null;
    follower.goTo(Math.max(0, follower.done ? follower.visit : follower.visit - 1));
    paused = false;
    resetTempo();
  } else if (command === 'repeat') {
    if (follower.loop === null) {
      follower.loop = follower.visit;
      follower.goTo(follower.loop);
    } else follower.loop = null;
    paused = false;
  } else if (command === 'restart') {
    if (duet) return restartBoth();
    follower.restart();
    paused = false;
    resetTempo();
  } else if (command === 'tick') update({ [tickSetting()]: !settings[tickSetting()] });
  showProgress();
}

function showCommands() {
  if (!follower) return;
  const started = commands.started?.id;
  const key = JSON.stringify([started, commands.count, paused, follower.loop, settings.tick, settings.click, settings.mode, !!duet]);
  if ($('commands').dataset.key !== key) {
    $('commands').dataset.key = key;
    // Keep the buttons themselves, so that the keyboard focus stays where it is.
    const buttons = new Map([...$('commands').children].map((b) => [b.dataset.command, b]));
    $('commands').replaceChildren(...available().map(({ id, letter }) => {
      const button = buttons.get(id) ?? document.createElement('button');
      button.dataset.command = id;
      button.onclick = () => run(id);
      const plucks = document.createElement('span');
      plucks.setAttribute('aria-hidden', 'true');
      for (let i = 0; i < 3; i++) {
        const pluck = document.createElement('i');
        pluck.textContent = letter;
        pluck.className = started === id && i < commands.count ? 'on' : '';
        plucks.append(pluck);
      }
      button.replaceChildren(plucks, LABELS[id]());
      button.setAttribute('aria-pressed', (id === 'pause' && paused) || (id === 'repeat' && follower.loop !== null));
      return button;
    }));
  }
  const text = hint();
  if ($('hint').textContent !== text) $('hint').textContent = text;
}

// The most useful thing to know right now.
function hint() {
  const { steps, at, state, done, loop } = follower;
  const bar = steps[Math.min(at, steps.length - 1)].bar;
  const wrongHere = steps.reduce((sum, s, i) => sum + (s.bar === bar ? state[i].wrong.length : 0), 0);
  const listening = session?.kind === 'mic';
  if (session?.kind === 'demo') return '';
  if (!listening) return 'Turn on the microphone at the top to play.';
  if (commands.count === 2 && available().includes(commands.started)) return `Once more ${commands.started.letter}: ${LABELS[commands.started.id]().toLowerCase()}.`;
  if (paused) return 'Paused. Play an open E string three times to continue.';
  if (done) return 'Finished! Play the open G string three times to play it again.';
  if (loop !== null) return `Repeating bar ${bar + 1}. Play the open D string three times to go on.`;
  if (wrongHere > 2 && !duet) return `Tricky bar? Play the open D string three times to repeat bar ${bar + 1}.`;
  if (!at) return 'Play the red note to begin. Three times the same open string is a command.';
  if (performance.now() - lastSound > 6000) return duet ? 'Play the red note to go on.' : 'Lost your place? Play the open A string three times to go back a bar.';
  return 'Need a break? Play an open E string three times.';
}
setInterval(() => {
  if (performance.now() - lastSound > 1500) commands.reset();
  showCommands();
}, 500);

// ---- Two players ----

let partner = null; // the connection, from the moment a player agreed to it
let duet = null; // the game, while both are there
let told = 0;
let joining = null; // the game in the link this page was opened with

function tellResults() {
  if (!duet) return;
  duet.mine = results(follower, offs);
  partner.send(duet.message(follower.steps[follower.at]?.tick ?? null));
  drawDuet();
}

function tellPosition(position) {
  if (!duet || performance.now() - told < 100) return;
  told = performance.now();
  partner.send(duet.message(position));
}

function startOver() {
  paused = false;
  follower.restart();
  resetTempo();
  offs = [];
  songScore.moveOther(null);
  showProgress(false);
  drawDuet();
}

function restartBoth() {
  partner.send(duet.restart());
  startOver();
}

function hearPartner(message) {
  const what = duet?.receive(message);
  if (what === 'restart') startOver();
  if (!what) return;
  songScore.moveOther(duet.tick);
  drawDuet();
}

function drawDuet() {
  if (!duet) return;
  const { together, streaks, over } = duet;
  const both = together.filter(Boolean).length;
  $('pairs').replaceChildren(...duet.mine.map((mine, i) => {
    const pair = document.createElement('li');
    pair.className = `${together[i] ? 'both' : ''} ${together[i] && together[i - 1] ? 'joined' : ''}`;
    for (const result of [mine, duet.theirs[i]]) {
      const dot = document.createElement('i');
      dot.className = result ?? '';
      dot.textContent = label(follower.steps[i].midis);
      pair.append(dot);
    }
    return pair;
  }));
  $('duet').classList.toggle('hot', streaks.now > 2 && !over);
  const text = over
    ? `Finished: ${both} of ${duet.count} notes together, longest streak ${streaks.best}.${both === duet.count ? ' Perfect!' : ''} Play G three times to play again.`
    : streaks.now > 1 ? `${streaks.now} in a row together` : 'Notes light up when you both play them right and on your own beat.';
  if ($('streak').textContent !== text) $('streak').textContent = text;
}

function showGame(state, text = '') {
  $('game').dataset.state = state;
  $('game').hidden = false;
  $('invite').hidden = true;
  $('game-text').textContent = text;
  $('game-yes').hidden = state !== 'ask';
  $('game-yes').textContent = joining ? 'Join the game' : 'Create a game';
  $('game-ask').hidden = state !== 'ask';
  $('game-link').hidden = state !== 'waiting';
  $('game-no').textContent = state === 'ask' ? 'Cancel' : state === 'over' ? 'Close' : 'Leave the game';
  $('duet').hidden = state !== 'playing';
}

function askGame() {
  showGame('ask', joining ? 'Someone invited you to play level 1 together: one octave of G major.' : 'Play level 1 together: one octave of G major. You each play at your own tempo and see each other’s line move.');
}

function endGame() {
  partner?.close();
  partner = duet = null;
  songScore.moveOther(null);
  updateButtons();
}

function leaveGame() {
  endGame();
  joining = null;
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);
  $('game').hidden = true;
  $('invite').hidden = false;
}

function openGame() {
  changeMusic({ music: 'scale', mode: 'auto' });
  showGame('busy', 'Connecting…');
  const waiting = 'Send this link to the other player, and keep this page open.';
  partner = connect({
    id: joining,
    onReady(id) {
      $('game-url').value = `${location.origin}${location.pathname}#game=${id}`;
      showGame('waiting', waiting);
    },
    onJoin() {
      duet = new Duet(follower.steps.length);
      showGame('playing', 'You are connected. Play whenever you like.');
      startOver();
    },
    onMessage: hearPartner,
    onLeave() {
      duet = null;
      songScore.moveOther(null);
      updateButtons();
      if (joining) {
        endGame();
        showGame('over', 'The other player left.');
      } else showGame('waiting', `The other player left. ${waiting}`);
    },
    onProblem(text) {
      endGame();
      showGame('over', text);
    },
  });
}

$('invite').onclick = askGame;
$('game-yes').onclick = openGame;
$('game-no').onclick = leaveGame;
$('game-copy').onclick = async () => {
  $('game-url').select();
  try {
    await navigator.clipboard.writeText($('game-url').value);
    $('game-copy').textContent = 'Copied';
    setTimeout(() => ($('game-copy').textContent = 'Copy link'), 2000);
  } catch {
    // The link is selected, so it can still be copied by hand.
  }
};
function readLink() {
  const id = /^#game=([\w-]{8,64})$/.exec(location.hash)?.[1];
  if (!id) return;
  if (partner) endGame();
  joining = id;
  askGame();
}
addEventListener('hashchange', readLink);

// ---- Controls ----

function update(change) {
  settings = { ...settings, ...change };
  try {
    localStorage.setItem('guitadriaan', JSON.stringify(Object.fromEntries(SAVED.map((k) => [k, settings[k]]))));
  } catch {
    // Not remembering settings is harmless.
  }
  showSettings();
  redraw();
}

function showSettings() {
  $('repeats').checked = settings.repeats;
  for (const key of ['music', 'mode', 'bpm', 'beats', 'grid', 'names', 'sensitivity', 'shift']) {
    if (document.activeElement !== $(key) || $(key).type !== 'number') $(key).value = settings[key];
  }
  $('setup-sensitivity').value = settings.sensitivity;
  $('click').checked = settings.click;
  $('tick').checked = settings.tick;
  document.body.dataset.mode = settings.mode;
  $('beats-row').replaceChildren(...Array.from({ length: beatsPerBar() }, () => document.createElement('i')));
}

const toggle = (kind, start) => () => {
  if (session?.kind === kind) return finish();
  // Leave the microphone for a moment.
  const was = wantMic;
  wantMic = false;
  if (session) finish();
  wantMic = was;
  Promise.resolve(start()).catch(noAudio);
};
$('listen').onclick = () => {
  wantMic = !wantMic;
  if (wantMic) listen().catch(noAudio);
  else {
    if (session?.kind === 'mic') finish('The microphone is off.');
    release();
  }
  updateButtons();
};
$('demo').onclick = toggle('demo', demo);
$('play').onclick = toggle('play', playBack);
$('recalibrate').onclick = () => {
  wantMic = false;
  if (session) finish();
  wantMic = true;
  listen({ setUp: true }).catch(noAudio);
};
$('clear').onclick = () => {
  if (session?.kind === 'play') finish();
  notes = [];
  scale = 1;
  showNow(null);
  redraw();
};
const changeMusic = (change) => {
  if (partner && change.music !== 'scale') leaveGame();
  const was = wantMic;
  wantMic = false;
  if (session) finish();
  wantMic = was;
  update(change);
  openMusic();
  if (wantMic) listen().catch(noAudio);
};
$('music').onchange = (e) => changeMusic({ music: e.target.value });
$('repeats').onchange = (e) => changeMusic({ repeats: e.target.checked });
$('undo').onclick = () => {
  if (session?.kind === 'play') finish();
  notes.pop();
  redraw();
};
$('half').onclick = () => {
  scale /= 2;
  redraw();
};
$('double').onclick = () => {
  scale *= 2;
  redraw();
};

const setBpm = (bpm) => update({ bpm: Math.max(40, Math.min(220, Math.round(bpm) || 90)) });
$('bpm').onchange = (e) => {
  setBpm(+e.target.value);
  e.target.value = settings.bpm;
};
let taps = [];
$('tap').onclick = () => {
  const now = performance.now();
  if (now - (taps.at(-1) ?? 0) > 2000) taps = [];
  taps = [...taps, now].slice(-6);
  if (taps.length > 1) setBpm((60000 * (taps.length - 1)) / (now - taps[0]));
};
$('mode').addEventListener('change', (e) => {
  // An existing take has no metronome to line up with, so take its first note as beat one.
  if (e.target.value === 'click' && notes.length) {
    anchor = notes[0].time;
    if (written.bpm) setBpm(written.bpm);
  }
  scale = 1;
  update({ mode: e.target.value });
});
$('beats').addEventListener('change', (e) => update({ beats: +e.target.value }));
// The click and the grid must agree, so changing the pulse starts a new take.
for (const id of ['mode', 'beats', 'bpm', 'tap']) $(id).addEventListener(id === 'tap' ? 'click' : 'change', () => session?.kind === 'mic' && finish());
$('grid').onchange = (e) => update({ grid: e.target.value });
$('names').onchange = (e) => update({ names: e.target.value });
for (const id of ['sensitivity', 'setup-sensitivity']) $(id).oninput = (e) => update({ sensitivity: +e.target.value });
$('click').onchange = (e) => update({ click: e.target.checked });
$('shift').oninput = (e) => update({ shift: +e.target.value });
$('tick').onchange = (e) => update({ tick: e.target.checked });
$('device').onchange = () => session?.kind === 'mic' && finish('Microphone changed.');

openMusic();
readLink();
showNow(null);
listen().catch(noAudio);
redraw();
new ResizeObserver(redraw).observe($('score'));
