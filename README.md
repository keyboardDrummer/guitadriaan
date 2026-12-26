# Guitadriaan

Play guitar into your microphone and see the notes and rhythm written down as standard notation and tablature.

**Open it: https://keyboarddrummer.github.io/guitadriaan/**

- Single notes, ringing arpeggios, chords, hammer-ons and slides
- Play along with Tárrega's Study in E minor: the score waits for you, slides along with your tempo, marks wrong notes, and shows where you speed up or slow down
- Play level 1 together with someone else over the internet: notes light up when you both get them right (prototype)
- Follows your own tempo, or records against a metronome
- Big note display and tuner
- Commands from the guitar: pause, go back or repeat a bar without putting it down
- Plays the written score back to you
- All sound is analysed in the browser and never sent anywhere

## Commands

While playing along, pluck the same open string three times in a row, about two or three times a second:

| Open string | Command |
| --- | --- |
| E (low or high) | Pause, or continue |
| A | Back a bar |
| D | Repeat this bar, or stop repeating |
| G | Start again |
| B | Tick on or off |

The plucks do not count as wrong notes. Let other strings fall silent first: over ringing strings a command is sometimes missed.
In a two-player game only E, G and B work. The commands are also buttons above the score.

## Tips

- Listening starts when you open the page. The microphone button at the top turns it off and on.
- The first time, a setup in seven steps listens to the quiet room and then to each open string, with a tuner. You press Next yourself, and at the end you play a few notes to check that they are heard correctly. After that the app ignores softer sounds and sounds that do not fit a guitar string. Choose "Set up microphone again" after moving or changing guitars.
- If soft notes are missed, raise the sensitivity.
- If the tempo comes out twice too fast or slow, use the ½× and 2× buttons.
- Choose "Eighth triplets" for triplet or shuffle rhythms.
- When playing along, "Tick on every beat" adds a metronome that adjusts to your own tempo at each bar. It starts after a few notes and then keeps going, also when you miss some.
- If the beat is always a little late or early, use "Shift the beat". Bluetooth headphones in particular add a delay that the browser may not know about.
- If you miss a note, just play on: the score joins you again where you are.
- Use headphones when the tick or the metronome click is on.

## Playing with someone

"Play with someone" gives you a link to send. After both have agreed, the browsers connect directly with
[PeerJS](https://peerjs.com). Its public server introduces them and relays the data, encrypted, when a direct connection is
not possible. That server and the other player's browser can see your IP address. Only your results and
your place in the score are sent, not sound. You don't hear each other yet.

## Limits

- Standard tuning (E2 to E6), in 2/4, 3/4 or 4/4.
- Single notes are far more reliable than chords. In full chords, a note that is an octave above another is sometimes left out.
- Tablature positions are a guess in free playing: the same pitch can be played in several places.

- When playing along, notes are judged by pitch, not by timing. A few notes that sound fine to you may be missed or marked wrong.

## How it works

| File | Job |
| --- | --- |
| `js/detector.js` | Finds attacks by spectral flux, then pitch by YIN for single notes and a sparse harmonic fit for chords |
| `js/tempo.js` | Follows the player's tempo through a known piece |
| `js/song.js`, `js/songscore.js` | The study, following the player through it, and its sliding score |
| `js/commands.js` | Recognises commands played on the guitar |
| `js/calibrate.js`, `js/setup.js` | Learns the room and the guitar's level, sound and tuning, and the setup screens |
| `js/duet.js`, `js/net.js` | The two-player game, and the connection between the players |
| `js/rhythm.js` | Estimates and follows the tempo, snaps notes to a grid, splits them into bars |
| `js/guitar.js` | Chord names and fingerings |
| `js/score.js` | Drawing the score |
| `js/app.js` | Microphone, metronome, playback and controls |

There is no build step. Serve the folder and open it, and run the tests with Node:

```sh
python3 -m http.server 8000
node test/run.mjs
```

## Pull request previews

Every pull request from a branch in this repository is published at
`https://keyboarddrummer.github.io/guitadriaan/pr/<number>/` once its tests pass, and a comment on the
pull request links to it. The preview is updated on each push and removed when the pull request is closed.
Merging to `main` updates the real site. See `.github/workflows/site.yml`.

## Licence

MIT. Includes [VexFlow](https://github.com/0xfe/vexflow) (MIT), [PeerJS](https://github.com/peers/peerjs) (MIT) and [Familjen Grotesk](https://github.com/Familjen-Sthlm/Familjen-Grotesk) (OFL 1.1); see `vendor/`.
