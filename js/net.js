// A direct connection between two browsers, set up by PeerJS's free public server.
// Nothing here runs, or is even downloaded, until a player has agreed to connect.

// PeerJS would also ask a Google server for the player's address. Only its own servers are used here.
const SERVERS = { iceServers: [{ urls: ['turn:eu-0.turn.peerjs.com:3478', 'turn:us-0.turn.peerjs.com:3478'], username: 'peerjs', credential: 'peerjsp' }] };
const PATIENCE = 20000; // milliseconds to wait for a connection

let library = null;
function load() {
  library ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = new URL('../vendor/peerjs.js', import.meta.url);
    script.onload = resolve;
    script.onerror = () => {
      library = null;
      script.remove();
      reject(new Error('load'));
    };
    document.head.append(script);
  });
  return library;
}

const PROBLEMS = {
  'peer-unavailable': 'That game is no longer open. Ask for a new link.',
  'browser-incompatible': 'This browser cannot connect to another player.',
};
const NO_CONNECTION = 'No connection could be made. Check your internet connection; some networks block this.';

// Opens a game, or joins the one with this `id`. Calls back with onReady(id) once a game is open,
// onJoin() when the other player is there, onMessage(data), onLeave() when they go, and onProblem(text).
export function connect({ id = null, onReady = () => {}, onJoin, onMessage, onLeave, onProblem }) {
  let peer = null;
  let link = null;
  let closed = false;
  let timer = null;
  const close = () => {
    closed = true;
    clearTimeout(timer);
    peer?.destroy();
  };
  const fail = (text) => {
    if (closed) return;
    close();
    onProblem(text);
  };
  const use = (connection) => {
    link = connection;
    connection.on('open', () => {
      if (closed || link !== connection) return;
      clearTimeout(timer);
      onJoin();
    });
    connection.on('data', (data) => !closed && link === connection && onMessage(data));
    connection.on('close', () => {
      if (closed || link !== connection) return;
      link = null;
      onLeave();
    });
  };
  load().then(() => {
    if (closed) return;
    peer = new window.Peer({ config: SERVERS, debug: 0 });
    timer = setTimeout(() => fail(NO_CONNECTION), PATIENCE);
    peer.on('open', (own) => {
      if (closed) return;
      if (id) return use(peer.connect(id, { reliable: true, serialization: 'json' }));
      clearTimeout(timer);
      onReady(own);
    });
    peer.on('connection', (connection) => {
      // Two players at most, and nobody can walk in on someone who joined a game.
      if (id || link) connection.on('open', () => connection.close());
      else {
        use(connection);
        // Make room again when it comes to nothing.
        setTimeout(() => {
          if (link === connection && !connection.open) link = null;
        }, PATIENCE);
      }
    });
    // The two browsers stay connected without the server.
    peer.on('disconnected', () => !closed && !link?.open && peer.reconnect());
    peer.on('error', (error) => {
      if (!link?.open) fail(PROBLEMS[error.type] ?? NO_CONNECTION);
    });
  }, () => fail(NO_CONNECTION));
  return {
    send: (message) => link?.open && link.send(message),
    close,
  };
}
