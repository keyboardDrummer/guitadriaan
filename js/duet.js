// Two players on the same score, each at their own tempo. Only results and positions are exchanged.
export const ON_BEAT = 0.1; // seconds a note may be off the player's own steady beat

// How one player did on each step: 'beat', 'off' (right, but not on their beat), 'missed',
// or null when not reached yet. `offs` holds how far each note was from the player's own beat.
export function results(follower, offs) {
  return follower.state.map(({ played }, i) => {
    if (played) return Math.abs(offs[i] ?? 0) <= ON_BEAT ? 'beat' : 'off';
    return i < follower.at ? 'missed' : null;
  });
}

export class Duet {
  constructor(count) {
    this.count = count;
    this.round = 0;
    this.clear();
  }

  clear() {
    this.mine = Array(this.count).fill(null);
    this.theirs = Array(this.count).fill(null);
    this.tick = null; // where the other player is
  }

  // Both players start over together.
  restart() {
    this.round++;
    this.clear();
    return { type: 'restart', round: this.round };
  }

  message(position) {
    return { type: 'state', round: this.round, results: this.mine, position };
  }

  // Takes a message from the other player, which may be anything. Returns 'restart', 'state' or null.
  receive(message) {
    const { type, round, results: list, position } = message ?? {};
    if (!Number.isInteger(round) || round < 0 || round > 1e6) return null;
    if (type === 'restart' && round > this.round) {
      this.round = round;
      this.clear();
      return 'restart';
    }
    if (type !== 'state' || !Array.isArray(list) || list.length !== this.count) return null;
    if (!list.every((r) => r === null || r === 'beat' || r === 'off' || r === 'missed')) return null;
    // From before a restart that has not reached them yet, or one that has not reached us.
    if (round < this.round) return null;
    const behind = round > this.round;
    if (behind) {
      this.round = round;
      this.clear();
    }
    this.theirs = [...list];
    this.tick = Number.isFinite(position) && position >= 0 ? position : null;
    return behind ? 'restart' : 'state';
  }

  // Notes that both played right, each on their own beat.
  get together() {
    return this.mine.map((r, i) => r === 'beat' && this.theirs[i] === 'beat');
  }

  // The current streak, counted back from the last note both have finished with, and the longest one.
  get streaks() {
    let now = 0;
    let best = 0;
    this.together.forEach((both, i) => {
      if (this.mine[i] === null || this.theirs[i] === null) return;
      now = both ? now + 1 : 0;
      best = Math.max(best, now);
    });
    return { now, best };
  }

  get over() {
    return [...this.mine, ...this.theirs].every((r) => r !== null);
  }
}
