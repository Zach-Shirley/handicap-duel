import {
  ARENA,
  BLAST_R,
  CELL,
  GRID_H,
  GRID_W,
  HIT_FORGIVENESS,
  LINES,
  METEOR_WARN,
  isLegalMove,
  playMove,
  type GameState,
  type Mode,
  type Rng,
  type Ttt,
  type Vec,
} from './game';
import { MIN_LEVEL, type Side } from './handicap';

/**
 * The robot, for playing alone. Its skill in each arena game never changes:
 * the level changes the handicap instead. Above 0 the player is held back,
 * below 0 the robot is. In tic-tac-toe the level sets how well it plays.
 */
export interface SoloRecord {
  level: number;
  /** Highest level a round was won at, or null before the first win. */
  best: number | null;
}
export type SoloRecords = Record<Mode, SoloRecord>;

/** Accept saved data defensively; anything odd starts again at level 0. */
export function readSolo(raw: string): SoloRecords {
  const out: SoloRecords = { coins: fresh(), paint: fresh(), meteor: fresh(), ttt: fresh() };
  try {
    const saved = JSON.parse(raw) as Record<string, { level?: unknown; best?: unknown }> | null;
    for (const m of Object.keys(out) as Mode[]) {
      const r = saved?.[m];
      if (Number.isInteger(r?.level)) out[m].level = Math.max(MIN_LEVEL, Math.min(99, r!.level as number));
      if (Number.isInteger(r?.best)) out[m].best = Math.max(MIN_LEVEL, Math.min(99, r!.best as number));
    }
  } catch {
    /* nothing saved yet */
  }
  return out;
}
function fresh(): SoloRecord {
  return { level: 0, best: null };
}

export interface Skill {
  /** Seconds between decisions, and before a new meteor is noticed. */
  react: number;
  /** How far off its aim can be, in radians. */
  wobble: number;
  /** Share of meteors it doesn't see coming. */
  miss: number;
}
export const ROBOT: Skill = { react: 0.3, wobble: 0.4, miss: 0.1 };
/** In Meteor Dodge one slip ends the round, so the robot slips more: a newcomer wins about half of the first rounds. */
export const METEOR_ROBOT: Skill = { react: 0.45, wobble: 0.6, miss: 0.25 };

export class Robot {
  private wait = 0;
  private move: Vec = { x: 0, y: 0 };
  private think = 0;
  /** Meteors it has met, and whether it saw each one. */
  private met = new Map<number, boolean>();

  constructor(
    private who: Side = 1,
    private fixed?: Skill,
  ) {}
  private skill: Skill = ROBOT;

  /** The stick direction for this step. In tic-tac-toe it plays its own moves. */
  steer(s: GameState, dt: number, rng: Rng = Math.random): Vec {
    this.skill = this.fixed ?? (s.mode === 'meteor' ? METEOR_ROBOT : ROBOT);
    if (s.mode === 'ttt') {
      if (s.phase !== 'playing' || s.ttt.turn !== this.who) this.think = 0;
      else if ((this.think += dt) > 0.8) {
        this.think = 0;
        const m = pickMove(s.ttt, s.solo ?? 0, rng);
        if (m) playMove(s, this.who, m.board, m.cell);
      }
      return { x: 0, y: 0 };
    }
    if (s.phase !== 'playing' && s.phase !== 'sudden') {
      this.wait = this.skill.react;
      return (this.move = { x: 0, y: 0 });
    }
    if ((this.wait -= dt) > 0) return this.move;
    this.wait = this.skill.react * (0.7 + rng() * 0.6);
    const to = s.mode === 'coins' ? this.coin(s) : s.mode === 'paint' ? this.floor(s, rng) : this.safe(s, rng);
    const me = s.players[this.who];
    const d = to ? Math.hypot(to.x - me.x, to.y - me.y) : 0;
    if (!to || d < 6) return (this.move = { x: 0, y: 0 });
    // Aim is steadier up close, so it doesn't circle what it's after.
    const a = Math.atan2(to.y - me.y, to.x - me.x) + (rng() - 0.5) * 2 * this.skill.wobble * Math.min(1, d / 200);
    return (this.move = { x: Math.cos(a), y: Math.sin(a) });
  }

  /** The coin worth most for the walk, less any the other player will reach first. */
  private coin(s: GameState): Vec | null {
    const me = s.players[this.who];
    const foe = s.players[this.who === 0 ? 1 : 0];
    let best: Vec | null = null;
    let top = -Infinity;
    for (const c of s.coins) {
      const mine = Math.max(0, Math.hypot(c.x - me.x, c.y - me.y) - me.r) / me.speed;
      const theirs = Math.max(0, Math.hypot(c.x - foe.x, c.y - foe.y) - foe.r) / foe.speed;
      const v = ((c.value > 1 ? 2 : 1) * (theirs < mine * 0.8 ? 0.45 : 1)) / (mine + 90);
      if (v > top) {
        top = v;
        best = c;
      }
    }
    return best ?? { x: ARENA.w / 2, y: ARENA.h / 2 };
  }

  /** The direction with the most floor that isn't its own yet. */
  private floor(s: GameState, rng: Rng): Vec {
    const me = s.players[this.who];
    const mine = this.who + 1;
    let best: Vec = { x: ARENA.w / 2, y: ARENA.h / 2 };
    let top = -Infinity;
    const start = rng() * Math.PI * 2;
    for (let i = 0; i < 16; i++) {
      const a = start + (i / 16) * Math.PI * 2;
      let v = 0;
      let end: Vec = me;
      for (let d = CELL; d <= 260; d += CELL) {
        const x = me.x + Math.cos(a) * d;
        const y = me.y + Math.sin(a) * d;
        if (x < me.r || y < me.r || x > ARENA.w - me.r || y > ARENA.h - me.r) break;
        end = { x, y };
        for (const side of [-1, 0, 1]) {
          const cx = Math.floor((x - Math.sin(a) * side * CELL) / CELL);
          const cy = Math.floor((y + Math.cos(a) * side * CELL) / CELL);
          if (cx < 0 || cy < 0 || cx >= GRID_W || cy >= GRID_H) continue;
          const o = s.grid[cy * GRID_W + cx];
          if (o !== mine) v += (o ? 1.5 : 1) / (1 + d / 160);
        }
      }
      // Finished corners pull a little less than the middle, so it never gets stuck in one.
      v -= Math.hypot(end.x - ARENA.w / 2, end.y - ARENA.h / 2) / 900;
      if (v > top) {
        top = v;
        best = end;
      }
    }
    return best;
  }

  /** Somewhere no meteor it has noticed is about to land. */
  private safe(s: GameState, rng: Rng): Vec {
    const me = s.players[this.who];
    const reach = BLAST_R + me.r * HIT_FORGIVENESS + 12;
    if (this.met.size > 200) this.met.clear();
    const seen = s.meteors.filter((m) => {
      if (!this.met.has(m.id)) this.met.set(m.id, rng() >= this.skill.miss);
      return this.met.get(m.id) && m.t < METEOR_WARN - this.skill.react;
    });
    const danger = (x: number, y: number) => {
      let v = Math.hypot(x - ARENA.w / 2, (y - ARENA.h / 2) * 1.4) / 1500;
      for (const m of seen) {
        const gap = Math.hypot(m.x - x, m.y - y) - reach;
        if (gap < 0) v += 4 - gap / 40;
        else if (gap < 40) v += 0.25;
      }
      return v;
    };
    let best: Vec = { x: me.x, y: me.y };
    let low = danger(me.x, me.y) - 0.06;
    const start = rng() * Math.PI * 2;
    for (let i = 0; i < 24; i++) {
      const a = start + (i / 12) * Math.PI * 2;
      const d = i < 12 ? 90 : 170;
      const x = me.x + Math.cos(a) * d;
      const y = me.y + Math.sin(a) * d;
      if (x < me.r || y < me.r || x > ARENA.w - me.r || y > ARENA.h - me.r) continue;
      const v = danger(x, y) + d / 900;
      if (v < low) {
        low = v;
        best = { x, y };
      }
    }
    return best;
  }
}

// ---------- tic-tac-toe ----------

/** How far ahead it looks, and how often it just plays anywhere, at each level. */
export function tttSkill(level: number): { depth: number; slip: number } {
  return { depth: level < 1 ? 1 : level < 4 ? 2 : level < 7 ? 3 : 4, slip: Math.max(0, Math.min(0.9, 0.4 - level * 0.08)) };
}

export function pickMove(t: Ttt, level: number, rng: Rng = Math.random): { board: number; cell: number } | null {
  const all = legal(t);
  if (!all.length) return null;
  const { depth: ahead, slip } = tttSkill(level);
  // With a free choice of board there are too many moves to look as far.
  const depth = all.length > 18 ? Math.min(3, ahead) : ahead;
  let pick = all[Math.floor(rng() * all.length)];
  if (rng() >= slip) {
    let top = -Infinity;
    // Shuffled, so equal moves vary. The search only proves later moves are no better, so ties must keep the first.
    for (let i = all.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [all[i], all[j]] = [all[j], all[i]];
    }
    for (const m of all) {
      const v = -search(play(t, m), depth - 1, -Infinity, -top);
      if (v > top) {
        top = v;
        pick = m;
      }
    }
  }
  return { board: Math.floor(pick / 9), cell: pick % 9 };
}

function legal(t: Ttt): number[] {
  const out: number[] = [];
  for (let k = 0; k < 81; k++) if (isLegalMove(t, Math.floor(k / 9), k % 9)) out.push(k);
  return out;
}

function owns(get: (i: number) => number, mark: number): boolean {
  return LINES.some((l) => l.every((i) => get(i) === mark));
}

function play(t: Ttt, k: number): Ttt {
  const b = Math.floor(k / 9);
  const n: Ttt = { ...t, cells: t.cells.slice(), boards: t.boards.slice(), line: null };
  n.cells[k] = t.turn + 1;
  if (owns((i) => n.cells[b * 9 + i], t.turn + 1)) n.boards[b] = t.turn + 1;
  else if (n.cells.subarray(b * 9, b * 9 + 9).every((v) => v !== 0)) n.boards[b] = 3;
  n.next = n.boards[k % 9] === 0 ? k % 9 : -1;
  n.turn = t.turn === 0 ? 1 : 0;
  return n;
}

/** Score for whoever is about to move. */
function search(t: Ttt, depth: number, lo: number, hi: number): number {
  const before = t.turn === 0 ? 2 : 1; // the mark that just moved
  if (owns((i) => t.boards[i], before)) return -1000 - depth;
  if (t.boards.every((b) => b !== 0)) return (count(t, t.turn + 1) - count(t, before)) * 300;
  if (depth <= 0) return rate(t, t.turn + 1) - rate(t, before);
  for (const k of legal(t)) {
    const v = -search(play(t, k), depth - 1, -hi, -lo);
    if (v > lo) lo = v;
    if (lo >= hi) break;
  }
  return lo;
}

function count(t: Ttt, mark: number): number {
  return t.boards.reduce((n, b) => n + (b === mark ? 1 : 0), 0);
}

function rate(t: Ttt, mark: number): number {
  let v = 0;
  for (const l of LINES) {
    const own = l.filter((i) => t.boards[i] === mark).length;
    if (l.every((i) => t.boards[i] === 0 || t.boards[i] === mark)) v += [0, 8, 34, 0][own];
  }
  for (let b = 0; b < 9; b++) {
    if (t.boards[b] === mark) v += b === 4 ? 16 : 12;
    if (t.boards[b] !== 0) continue;
    for (const l of LINES) {
      const own = l.filter((i) => t.cells[b * 9 + i] === mark).length;
      if (own && l.every((i) => t.cells[b * 9 + i] === 0 || t.cells[b * 9 + i] === mark)) v += own === 2 ? 3 : 0.6;
    }
  }
  return v;
}
