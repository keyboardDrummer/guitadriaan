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
let starting = false;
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
  let ticked = -1; // the last beat that sounded
  const step = () => {
    if (session !== own || !follower) return songScore.hideLine();
    const next = follower.steps[follower.at];
    if (next) {
      const position = tempo.position(now(), next.tick);
      songScore.moveLine(position);
      tellPosition(position);
    } else songScore.hideLine();
    // Each beat comes when the metronome reaches it. When the player stops, it waits, like the line.
    if (settings.mode === 'auto' && next && metronome.bpm) {
      const last = tempo.points.at(-1).tick;
      if (ticked * 12 > last + 48) ticked = -1; // went back to an earlier bar
      const beat = Math.max(ticked, Math.floor(last / 12)) + 1;
      const time = metronome.timeOf(beat * 12);
      const wait = time - now() - delay;
      if (beat * 12 <= follower.steps.at(-1).tick && time <= tempo.until(next.tick) && wait > -0.03 && wait < 0.1) {
        const first = beat % song.beats === 0;
        if (settings.tick) soundClick(ctx.currentTime + Math.max(0, wait), first);
        setTimeout(flash, (wait + delay) * 1000);
        ticked = beat;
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
  $('listen').textContent = kind === 'mic' ? 'Stop' : 'Start listening';
  $('listen').classList.toggle('live', kind === 'mic');
  $('demo').textContent = kind === 'demo' ? 'Stop demo' : 'Hear a demo';
  $('play').textContent = kind === 'play' ? 'Stop playback' : 'Play it back';
  $('listen').disabled = starting || (!!kind && kind !== 'mic');
  $('demo').disabled = starting || !!duet || (!!kind && kind !== 'demo');
  $('play').disabled = starting || (kind ? kind !== 'play' : !notes.length);
  $('restart').disabled = !follower || kind === 'demo';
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
        notes.push({ id: e.id, time, end: null, midis: e.midis });
        showNow(e.midis);
        if (follower) {
          tempo.stir(time);
          if (follower.hear({ ...e, time, perTick: tempo.steady }) === 'right') {
            const index = follower.at - 1;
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
  await ctx.resume();
  return ctx;
}

function begin(kind, message) {
  // A new take replaces the previous one: its times belong to another clock position.
  notes = [];
  scale = 1;
  showNow(null);
  say(message);
  redraw();
  if (follower) {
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
  redraw();
}

function micProblem(error) {
  if (!window.isSecureContext) return 'The microphone only works on a secure (https) page.';
  if (error?.name === 'NotAllowedError') return 'Microphone access is blocked. Allow it in your browser’s address bar, then try again.';
  if (error?.name === 'NotFoundError' || error?.name === 'OverconstrainedError') return 'No microphone was found. Connect one, then try again.';
  if (error?.name === 'NotReadableError') return 'Another program is using the microphone. Close it, then try again.';
  return `The microphone could not be started (${error?.message ?? 'not supported by this browser'}).`;
}

async function listen({ setUp = false } = {}) {
  starting = true;
  updateButtons();
  let stream;
  try {
    const wanted = $('device').value;
    // Browsers tune microphones for speech; those filters would erase a ringing guitar.
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, ...(wanted && { deviceId: { exact: wanted } }) },
    });
    await audio();
    await loadWorklet();
  } catch (error) {
    stream?.getTracks().forEach((t) => t.stop());
    starting = false;
    updateButtons();
    say(micProblem(error), true);
    return;
  }
  starting = false;
  listDevices(stream);

  const click = settings.mode === 'click';
  const track = stream.getAudioTracks()[0];
  const device = track.getSettings().deviceId ?? 'default';
  let profile = profiles[device];
  let setup = null;
  let stopClick = null;
  const ready = click ? 'Counting in one bar…' : follower ? 'Listening. The score waits for you and moves on with each right note.' : 'Listening. Play something.';
  begin('mic', ready);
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
  if (setUp || !profile?.maxMisfit) {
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
        } else update({ sensitivity: before });
        if (click) stopClick = startClick();
        $('listen').focus();
      },
    });
  } else if (click) stopClick = startClick();
  track.onended = () => session === own && finish('The microphone was disconnected.');
  runLine(() => ctx.currentTime - sending, sending);
  own.stop = () => {
    setup?.close();
    detector?.flush();
    node.port.onmessage = null;
    source.disconnect();
    stream.getTracks().forEach((t) => t.stop());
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
      if (settings.click) soundClick(time, next % beats === 0);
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
    ? `Finished: ${both} of ${duet.count} notes together, longest streak ${streaks.best}.${both === duet.count ? ' Perfect!' : ''} Press Start again to play again.`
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
  if (session) finish();
  update({ music: 'scale', mode: 'auto' });
  openMusic();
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
      showGame('playing', 'You are connected. Both press Start listening and play whenever you like.');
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
  if (session?.kind === kind) finish(kind === 'mic' && !notes.length ? 'Nothing was picked up. Try raising the sensitivity.' : '');
  else if (!session && !starting) Promise.resolve(start()).catch((e) => finish(`Audio could not be started (${e.message}).`));
};
$('listen').onclick = toggle('mic', () => listen());
$('demo').onclick = toggle('demo', demo);
$('play').onclick = toggle('play', playBack);
$('recalibrate').onclick = () => {
  if (session?.kind === 'mic') finish();
  if (!session && !starting) listen({ setUp: true }).catch((e) => finish(`Audio could not be started (${e.message}).`));
};
$('clear').onclick = () => {
  if (session?.kind === 'play') finish();
  notes = [];
  scale = 1;
  showNow(null);
  redraw();
};
$('restart').onclick = () => {
  if (duet) return restartBoth();
  follower.restart();
  resetTempo();
  showProgress();
};
const changeMusic = (change) => {
  if (session) finish('Stopped, because the music was changed.');
  if (partner && change.music !== 'scale') leaveGame();
  update(change);
  openMusic();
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
// The click and the grid must agree, so changing the pulse ends a take in progress.
const endTake = () => session?.kind === 'mic' && finish('Stopped, because the beat was changed.');
for (const id of ['mode', 'beats', 'bpm', 'tap']) $(id).addEventListener(id === 'tap' ? 'click' : 'change', endTake);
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
$('grid').onchange = (e) => update({ grid: e.target.value });
$('names').onchange = (e) => update({ names: e.target.value });
for (const id of ['sensitivity', 'setup-sensitivity']) $(id).oninput = (e) => update({ sensitivity: +e.target.value });
$('click').onchange = (e) => update({ click: e.target.checked });
$('shift').oninput = (e) => update({ shift: +e.target.value });
$('tick').onchange = (e) => update({ tick: e.target.checked });
$('device').onchange = () => session?.kind === 'mic' && finish('Microphone changed. Start listening again.');

openMusic();
readLink();
showNow(null);
redraw();
new ResizeObserver(redraw).observe($('score'));
