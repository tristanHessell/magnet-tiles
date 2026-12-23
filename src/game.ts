/**
 * game.ts: core engine for the magnet-tile puzzle.
 *
 * THE GAME
 *   16 tiles in 4 colours (4 each) are magnetic squares that cling together on
 *   an unbounded grid. On your turn you move ONE tile ONE step (up, down, left
 *   or right) into an empty cell. The board must still be valid afterwards
 *   (see VALIDITY_RULE), so a tile can never be pulled away if that would
 *   split the group, and it can never end up floating on its own.
 *   Goal: every colour forms one connected group.
 *
 * DESIGN PRINCIPLES
 *   1. State is plain data (an array of tiles) and every function is pure.
 *      That keeps undo, testing and any future solver or generator simple, and
 *      lets the UI be a thin renderer.
 *   2. No grid array. The shape wanders as tiles move, so tiles carry their own
 *      (x, y) and may use negative coordinates. Renderers compute a bounding
 *      box (see `bounds`).
 *   3. A move only ever checks the END position: the target cell must be empty
 *      and the resulting board must be valid. A one-cell step can't jump over
 *      or through anything, so nothing else needs checking.
 *
 * MOVES ARE REVERSIBLE
 *   Moving a tile one way and then back the other way restores the board, and
 *   the starting board was valid, so the way back is always legal. Undo can
 *   therefore be done either with a history stack or by playing the opposite
 *   move. (The earlier row/column shear version did not have this property.)
 *
 * MOVING GROUPS
 *   A player may slide a connected chunk of tiles as one unit (`moveGroup`).
 *   The chosen tiles must be orthogonally connected to each other, none of
 *   their target cells may be held by a tile outside the group, and the
 *   resulting board must pass the same validity check. A single-tile move is
 *   just a group of one. Group moves are reversible for the same reason.
 *
 * FILE LAYOUT
 *   1. Types and constants      5. Puzzle generation
 *   2. Seeded randomness        6. Canonical form, hashing, daily puzzles
 *   3. Validity rules
 *   4. Moves and win detection
 */

// ---------------------------------------------------------------------------
// 1. Types and constants
// ---------------------------------------------------------------------------

export type Color = 0 | 1 | 2 | 3;

export interface Tile {
  /** Stable identity. Lets the UI animate the same element from old to new position. */
  readonly id: number;
  readonly color: Color;
  readonly x: number;
  readonly y: number;
}

/** The whole game state. Immutable by convention: moves return a new array. */
export type State = readonly Tile[];

export type Dir = 'up' | 'down' | 'left' | 'right';
export const ALL_DIRS: readonly Dir[] = ['up', 'down', 'left', 'right'];

/** Returns a float in [0, 1), like Math.random, but seedable. */
export type Rng = () => number;

export const COLOR_COUNT = 4;
export const TILES_PER_COLOR = 4;

/**
 * What makes a board valid after a move?
 *   'connected'   : the whole board is one orthogonally connected blob, like
 *                   magnets that never let go of the group. This matches the
 *                   toy the game is based on, so it is the default.
 *   'no-isolated' : every tile touches at least one other tile, but the board
 *                   may split into several clusters.
 */
export type ValidityRule = 'connected' | 'no-isolated';
export const VALIDITY_RULE: ValidityRule = 'connected';

/** The four orthogonal neighbours of a cell. */
const NEIGHBOURS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

/** Grid offset for each direction. y grows downward, like screen coordinates. */
const STEP: Record<Dir, readonly [number, number]> = {
  up: [0, -1],
  down: [0, 1],
  left: [-1, 0],
  right: [1, 0],
};

/** Map keys for coordinates. A string is simple, and fast enough for 16 tiles. */
const key = (x: number, y: number): string => `${x},${y}`;

// ---------------------------------------------------------------------------
// 2. Seeded randomness
// ---------------------------------------------------------------------------
// Math.random can't be seeded. A seedable RNG gives shareable puzzles ("seed
// 1234"), reproducible bug reports and daily puzzles that are identical for
// everyone without a server.

/** mulberry32: a tiny, fast, decent-quality 32-bit seedable PRNG. */
export function mulberry32(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** FNV-1a: turns a string such as "2026-12-16#0" into a 32-bit seed. */
export function hashStringToSeed(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Fisher-Yates shuffle that returns a new array and uses the supplied RNG. */
function shuffled<T>(items: readonly T[], rng: Rng): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function pick<T>(items: readonly T[], rng: Rng): T {
  return items[Math.floor(rng() * items.length)];
}

// ---------------------------------------------------------------------------
// 3. Validity rules
// ---------------------------------------------------------------------------

/**
 * Counts how many of `tiles` are reachable from the first one by orthogonal
 * steps through other tiles *in the same list*. Used for whole-board
 * connectivity and per-colour grouping, so there is one flood fill to trust.
 */
function reachableCount(tiles: readonly Tile[]): number {
  return tiles.length === 0 ? 0 : floodFrom(tiles[0], tiles).size;
}

/** Number of separate orthogonally connected groups in `tiles`. */
function groupCount(tiles: readonly Tile[]): number {
  let rest = tiles;
  let groups = 0;
  while (rest.length > 0) {
    // Flood from the first remaining tile, then drop everything it reached.
    const reached = floodFrom(rest[0], rest);
    rest = rest.filter((t) => !reached.has(key(t.x, t.y)));
    groups++;
  }
  return groups;
}

/** Keys of every tile in `tiles` reachable from `start` by orthogonal steps. */
function floodFrom(start: Tile, tiles: readonly Tile[]): Set<string> {
  const at = new Map<string, Tile>(tiles.map((t) => [key(t.x, t.y), t]));
  const seen = new Set<string>([key(start.x, start.y)]);
  const stack: Tile[] = [start];
  while (stack.length > 0) {
    const t = stack.pop() as Tile;
    for (const [dx, dy] of NEIGHBOURS) {
      const k = key(t.x + dx, t.y + dy);
      const n = at.get(k);
      if (n && !seen.has(k)) {
        seen.add(k);
        stack.push(n);
      }
    }
  }
  return seen;
}

export function isConnected(state: State): boolean {
  return state.length > 0 && reachableCount(state) === state.length;
}

export function hasNoIsolatedTile(state: State): boolean {
  const occupied = new Set(state.map((t) => key(t.x, t.y)));
  return state.every((t) => NEIGHBOURS.some(([dx, dy]) => occupied.has(key(t.x + dx, t.y + dy))));
}

export function isValid(state: State, rule: ValidityRule = VALIDITY_RULE): boolean {
  return rule === 'connected' ? isConnected(state) : hasNoIsolatedTile(state);
}

/** Bounding box of the board. Renderers use it to position and centre tiles. */
export function bounds(state: State) {
  const xs = state.map((t) => t.x);
  const ys = state.map((t) => t.y);
  return {
    minX: Math.min(...xs),
    maxX: Math.max(...xs),
    minY: Math.min(...ys),
    maxY: Math.max(...ys),
  };
}

// ---------------------------------------------------------------------------
// 4. Moves and win detection
// ---------------------------------------------------------------------------

/** True if the tiles with these ids form one orthogonally connected group. */
export function isConnectedGroup(state: State, ids: Iterable<number>): boolean {
  const set = new Set(ids);
  const tiles = state.filter((t) => set.has(t.id));
  return tiles.length > 0 && tiles.length === set.size && reachableCount(tiles) === tiles.length;
}

/**
 * The biggest connected group within `ids`, or an empty set if `ids` is empty.
 * On a tie, the group whose first tile comes earliest in `state` wins.
 */
export function largestConnectedGroup(state: State, ids: Iterable<number>): Set<number> {
  const set = new Set(ids);
  let rest = state.filter((t) => set.has(t.id));
  let best: Tile[] = [];
  while (rest.length > best.length) {
    const reached = floodFrom(rest[0], rest);
    const group = rest.filter((t) => reached.has(key(t.x, t.y)));
    if (group.length > best.length) best = group;
    rest = rest.filter((t) => !reached.has(key(t.x, t.y)));
  }
  return new Set(best.map((t) => t.id));
}

/**
 * Moves every tile in `ids` one cell in `dir`, as one rigid unit. Returns the
 * new state, or null if the move isn't allowed: an unknown id, the group isn't
 * connected, a target cell is held by a tile outside the group, or the
 * resulting board is invalid.
 */
export function moveGroup(
  state: State,
  ids: Iterable<number>,
  dir: Dir,
  rule: ValidityRule = VALIDITY_RULE,
): State | null {
  const set = new Set(ids);
  if (!isConnectedGroup(state, set)) return null;
  const [dx, dy] = STEP[dir];
  const blockers = new Set(state.filter((t) => !set.has(t.id)).map((t) => key(t.x, t.y)));
  for (const t of state) {
    if (set.has(t.id) && blockers.has(key(t.x + dx, t.y + dy))) return null;
  }
  const next = state.map((t) => (set.has(t.id) ? { ...t, x: t.x + dx, y: t.y + dy } : t));
  return isValid(next, rule) ? next : null;
}

/** Moves a single tile `id` one cell in `dir`. See `moveGroup`. */
export function move(state: State, id: number, dir: Dir, rule: ValidityRule = VALIDITY_RULE): State | null {
  return moveGroup(state, [id], dir, rule);
}

/** The directions the group `ids` can legally move right now. */
export function legalGroupDirs(
  state: State,
  ids: Iterable<number>,
  rule: ValidityRule = VALIDITY_RULE,
): Dir[] {
  const list = [...ids];
  return ALL_DIRS.filter((d) => moveGroup(state, list, d, rule) !== null);
}

/** The directions tile `id` can legally move right now. */
export function legalDirs(state: State, id: number, rule: ValidityRule = VALIDITY_RULE): Dir[] {
  return legalGroupDirs(state, [id], rule);
}

/** Won when every colour forms a single orthogonally connected group. */
export function isSolved(state: State): boolean {
  for (let c = 0; c < COLOR_COUNT; c++) {
    const ofColor = state.filter((t) => t.color === c);
    if (reachableCount(ofColor) !== ofColor.length) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// 5. Puzzle generation
// ---------------------------------------------------------------------------

/**
 * Builds a random connected layout: shuffle 16 colours, place the first tile at
 * the origin, then repeatedly place the next tile in a random free cell that is
 * orthogonally adjacent to an already placed tile. Every board produced is
 * valid by construction.
 */
export function generateRandomStart(rng: Rng): State {
  const bag = shuffled(
    Array.from({ length: COLOR_COUNT }, (_, c) => Array<Color>(TILES_PER_COLOR).fill(c as Color)).flat(),
    rng,
  );
  const tiles: Tile[] = [{ id: 0, color: bag[0], x: 0, y: 0 }];
  const occupied = new Set<string>([key(0, 0)]);

  for (let i = 1; i < bag.length; i++) {
    // The frontier is every free cell next to a placed tile. A Map keyed by
    // coordinates dedupes cells that touch several tiles, so those cells are
    // not picked more often than others. Drop the Map if you want that bias,
    // which would make compact layouts more likely.
    const frontier = new Map<string, readonly [number, number]>();
    for (const t of tiles) {
      for (const [dx, dy] of NEIGHBOURS) {
        const nx = t.x + dx;
        const ny = t.y + dy;
        if (!occupied.has(key(nx, ny))) frontier.set(key(nx, ny), [nx, ny]);
      }
    }
    const [x, y] = pick([...frontier.values()], rng);
    tiles.push({ id: i, color: bag[i], x, y });
    occupied.add(key(x, y));
  }
  return tiles;
}

/**
 * Heuristic check that a starting board is worth playing. DELIBERATELY SIMPLE:
 * there is no solver any more, so this can't prove anything about difficulty.
 * For now it only rejects boards that are already solved, or that are nearly
 * solved because three or more colours are already in one piece. Replace or
 * extend it later (for example, score how scattered each colour is).
 */
export function isAcceptableStart(state: State): boolean {
  if (isSolved(state)) return false;
  let split = 0;
  for (let c = 0; c < COLOR_COUNT; c++) {
    if (groupCount(state.filter((t) => t.color === c)) > 1) split++;
  }
  return split >= 3;
}

/** A random start that passes `isAcceptableStart`. Same rng, same result. */
export function generateStart(rng: Rng, maxAttempts = 100): State {
  let candidate = generateRandomStart(rng);
  for (let i = 1; i < maxAttempts && !isAcceptableStart(candidate); i++) {
    candidate = generateRandomStart(rng);
  }
  return candidate;
}

// ---------------------------------------------------------------------------
// 6. Canonical form, hashing and daily puzzles
// ---------------------------------------------------------------------------

/**
 * Symmetries of the RULES, as coordinate transforms. A tile can move in all
 * four directions equally, so every rotation and mirror image of a board plays
 * the same: the four rotations and four mirrors (the 8 symmetries of a square).
 */
const SYMMETRIES: ReadonlyArray<(x: number, y: number) => readonly [number, number]> = [
  (x, y) => [x, y],
  (x, y) => [-y, x],
  (x, y) => [-x, -y],
  (x, y) => [y, -x],
  (x, y) => [-x, y],
  (x, y) => [x, -y],
  (x, y) => [y, x],
  (x, y) => [-y, -x],
];

/**
 * A string that is identical for all boards that are "the same puzzle": the
 * same up to translation, colour naming, rotation and mirroring.
 *
 * How: for each symmetry, transform the cells, shift them to start at (0,0),
 * sort them in reading order, rename colours by first appearance (so the colour
 * names don't matter), and serialise. Take the lexicographically smallest
 * result across the symmetries. Tile ids are deliberately ignored.
 */
export function canonicalKey(state: State): string {
  let best = '';
  for (const f of SYMMETRIES) {
    const cells = state.map((t) => {
      const [x, y] = f(t.x, t.y);
      return { x, y, c: t.color as number };
    });
    const minX = Math.min(...cells.map((c) => c.x));
    const minY = Math.min(...cells.map((c) => c.y));
    cells.sort((a, b) => a.y - b.y || a.x - b.x);
    const names = new Map<number, number>();
    const s = cells
      .map((c) => {
        if (!names.has(c.c)) names.set(c.c, names.size);
        return `${c.x - minX},${c.y - minY},${names.get(c.c)}`;
      })
      .join(';');
    if (best === '' || s < best) best = s;
  }
  return best;
}

/**
 * SHA-256 hex digest of the canonical form. A compact fixed-length ID to store
 * in a history of used puzzles. Uses the browser's built-in Web Crypto API, so
 * no dependency is needed. It is async by design, hence the Promise.
 */
export async function puzzleHash(state: State): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalKey(state));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Minimal storage interface for "puzzles we've already used". Kept abstract on
 * purpose so you can back it with an in-memory set, a JSON file bundled with
 * the app, localStorage, or a database later.
 */
export interface PuzzleHistory {
  has(hash: string): boolean;
  add(hash: string): void;
}

export function memoryHistory(initial: Iterable<string> = []): PuzzleHistory {
  const hashes = new Set<string>(initial);
  return { has: (h) => hashes.has(h), add: (h) => void hashes.add(h) };
}

export interface DailyPuzzle {
  date: string;
  state: State;
  hash: string;
  /** Which seed attempt succeeded. Store it so the puzzle is reproducible. */
  attempt: number;
}

/**
 * Deterministically builds the puzzle for `date` (e.g. "2026-12-16") that is
 * not already in `history`.
 *
 * The seed is `${date}#${attempt}`. If the resulting puzzle is a repeat, bump
 * `attempt` and try again. Same date plus same history always gives the same
 * answer, so every player sees the same puzzle.
 *
 * It doesn't add to `history`; the caller decides when a puzzle is "used".
 *
 * WITH NO SERVER: players can't share a live history, so a client can't know
 * which puzzles were used before. Instead, run this from an offline script for
 * each upcoming date, append each hash to the history, and commit the resulting
 * JSON (date -> state) to the repo. The app then only looks up today's entry.
 */
export async function dailyPuzzle(
  date: string,
  opts: { history: PuzzleHistory },
): Promise<DailyPuzzle> {
  for (let attempt = 0; ; attempt++) {
    const rng = mulberry32(hashStringToSeed(`${date}#${attempt}`));
    const state = generateStart(rng);
    const hash = await puzzleHash(state);
    if (!opts.history.has(hash)) return { date, state, hash, attempt };
  }
}
