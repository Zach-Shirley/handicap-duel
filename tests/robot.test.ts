import { describe, expect, it } from 'vitest';
import { createMatch, MODES, playMove, SOLO_WINS, step, type GameState, type Mode } from '../src/game';
import { levelHandicap, MIN_LEVEL, neutral, nextLevel } from '../src/handicap';
import { MODE_INFO } from '../src/game';
import { pickMove, readSolo, Robot, type Skill } from '../src/robot';

function seeded(seed = 1) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}
function solo(mode: Mode, level: number, rng = seeded()) {
  return createMatch(levelHandicap(level, MODE_INFO[mode].effect), mode, rng, level);
}
/** One round: the robot against a player who stands still. */
function idleRound(mode: Mode, level: number, seed: number): GameState {
  const rng = seeded(seed);
  const s = solo(mode, level, rng);
  const robot = new Robot();
  for (let i = 0; i < 60 * 120 && s.phase !== 'roundOver'; i++) step(s, [{ x: 0, y: 0 }, robot.steer(s, 1 / 60, rng)], 1 / 60, rng);
  return s;
}

describe('levels', () => {
  it('hold the player back above 0 and the robot below 0', () => {
    expect(levelHandicap(0, 'speed')).toEqual(neutral());
    expect(levelHandicap(2, 'speed').speed).toEqual([0.8464, 1]);
    expect(levelHandicap(-2, 'speed').speed).toEqual([1, 0.8464]);
    expect(levelHandicap(1, 'size').size).toEqual([1.16, 1]);
    expect(levelHandicap(5, 'none')).toEqual(neutral());
  });
  it('go up on a win, down on a loss, and stop at the bottom', () => {
    expect(nextLevel(3, true)).toBe(4);
    expect(nextLevel(3, false)).toBe(2);
    expect(nextLevel(MIN_LEVEL, false)).toBe(MIN_LEVEL);
  });
  it('change with the round, along with the handicap', () => {
    const s = idleRound('coins', 1, 3);
    expect(s.roundWinner).toBe(1);
    expect([s.soloBefore, s.solo]).toEqual([1, 0]);
    expect(s.handicap).toEqual(neutral());
  });
  it('leave two-player matches alone', () => {
    const s = createMatch(neutral(), 'coins', seeded());
    expect(s.solo).toBeNull();
    s.timeLeft = 0.001;
    s.phase = 'playing';
    s.coins = [];
    s.players[0].score = 5;
    step(s, [{ x: 0, y: 0 }, { x: 0, y: 0 }], 0.01, seeded());
    expect(s.handicap.speed[0]).toBe(0.92);
    expect(s.phase).toBe('roundOver');
  });
});

describe('the robot', () => {
  it('beats someone who never moves at coins and paint', () => {
    for (const mode of ['coins', 'paint'] as const) for (let seed = 1; seed <= 4; seed++) expect(idleRound(mode, 0, seed).roundWinner).toBe(1);
  });
  it('outlasts someone who never moves in most meteor rounds', () => {
    let n = 0;
    for (let seed = 1; seed <= 12; seed++) if (idleRound('meteor', 0, seed).roundWinner === 1) n++;
    expect(n).toBeGreaterThanOrEqual(8);
  });
  it('gives a newcomer a fair start in Meteor Dodge', () => {
    const newcomer: Skill = { react: 0.6, wobble: 0.8, miss: 0.3 };
    let won = 0;
    for (let seed = 1; seed <= 40; seed++) {
      const rng = seeded(seed * 7919);
      const s = solo('meteor', 0, rng);
      const me = new Robot(0, newcomer);
      const robot = new Robot();
      for (let i = 0; i < 60 * 120 && s.phase !== 'roundOver'; i++) step(s, [me.steer(s, 1 / 60, rng), robot.steer(s, 1 / 60, rng)], 1 / 60, rng);
      if (s.roundWinner === 0) won++;
    }
    expect(won).toBeGreaterThanOrEqual(12);
    expect(won).toBeLessThanOrEqual(28);
  });
  it('finishes a whole tic-tac-toe match with legal moves only', () => {
    const rng = seeded(4);
    const s = solo('ttt', 2, rng);
    const robot = new Robot();
    for (let i = 0; i < 60 * 900 && s.phase !== 'matchOver'; i++) {
      step(s, [{ x: 0, y: 0 }, robot.steer(s, 1 / 60, rng)], 1 / 60, rng);
      if (s.phase === 'playing' && s.ttt.turn === 0) {
        const m = pickMove(s.ttt, -4, rng)!;
        expect(playMove(s, 0, m.board, m.cell)).toBe(true);
      }
    }
    expect(s.phase).toBe('matchOver');
    expect(Math.max(...s.roundWins)).toBe(2);
  });
  it('plays tic-tac-toe better at a higher level', () => {
    let n = 0;
    for (let g = 0; g < 10; g++) {
      const rng = seeded(g * 31 + 5);
      const s = solo('ttt', 4, rng);
      while (s.phase === 'playing') {
        const m = pickMove(s.ttt, s.ttt.turn === 0 ? 0 : 4, rng)!;
        playMove(s, s.ttt.turn, m.board, m.cell);
      }
      if (s.roundWinner === 1) n++;
    }
    expect(n).toBeGreaterThanOrEqual(8);
  }, 30000);
  it('needs three rounds, not five', () => {
    const s = solo('coins', 0);
    s.roundWins = [SOLO_WINS - 1, 0];
    s.phase = 'playing';
    s.timeLeft = 0.001;
    s.coins = [];
    s.players[0].score = 5;
    step(s, [{ x: 0, y: 0 }, { x: 0, y: 0 }], 0.01, seeded());
    expect(s.phase).toBe('matchOver');
  });
});

describe('saved levels', () => {
  it('start at 0 and survive odd data', () => {
    for (const raw of ['', 'null', '{', '[]', '{"coins":{"level":"x","best":{}}}']) for (const m of MODES) expect(readSolo(raw)[m]).toEqual({ level: 0, best: null });
    expect(readSolo('{"paint":{"level":4,"best":5},"meteor":{"level":-40,"best":2.5}}')).toMatchObject({ paint: { level: 4, best: 5 }, meteor: { level: MIN_LEVEL, best: null } });
  });
});
