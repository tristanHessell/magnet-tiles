/**
 * main.ts: the browser UI. No framework: the game engine (game.ts) is pure,
 * so this file only draws a State and turns input into moves.
 *
 * INPUT
 *   - Drag a tile toward a neighbouring cell. It follows the pointer along one
 *     axis, up to one cell. Let go past 40% of the way and the move is played,
 *     otherwise the tile springs back. Directions the engine says are illegal
 *     only give a small rubber-band pull, so the board "feels" blocked.
 *   - Selecting groups: click a tile (or Tab to it and press Space/Enter) to
 *     select it. Clicking a tile next to the selection adds it, so you can
 *     build up any connected group. Clicking a selected tile removes it (if
 *     that would split the group, only the clicked tile stays selected).
 *     Clicking a tile that doesn't touch the selection starts a new one.
 *     Escape clears the selection.
 *   - Box select: press on empty space and drag a box (mouse or finger). Tiles
 *     whose centre is inside become the selection, updated live. A selection
 *     has to be connected, so if the box catches separate groups the biggest
 *     one is used. An empty box, or a plain click on empty space, deselects.
 *     Escape during the drag puts the old selection back.
 *   - Arrow keys or WASD move the whole selection one cell, if that is legal.
 *   - Dragging a selected tile drags the whole selection; dragging any other
 *     tile drags just that tile (and clears the selection).
 *   - Ctrl/Cmd+Z undoes.
 *
 * HOW RENDERING WORKS
 *   - Each tile is one <button>, created once and kept in `tileEls` by tile id.
 *     Moving a tile only changes its CSS transform, and the CSS transition does
 *     the sliding. Recreating the elements would kill the animation.
 *   - The board is drawn relative to the bounding box of the tiles, plus a
 *     one-cell margin on every side so a tile has room to be dragged outward.
 *
 * STATE
 *   `positions` is the undo stack: positions[0] is the starting board and the
 *   last item is the current one.
 */
import './style.css';
import {
  bounds,
  generateStart,
  isConnectedGroup,
  isSolved,
  largestConnectedGroup,
  legalGroupDirs,
  moveGroup,
  mulberry32,
} from './game';
import type { Dir, State } from './game';

// ---------------------------------------------------------------------------
// DOM lookups
// ---------------------------------------------------------------------------

function $<T extends HTMLElement>(selector: string): T {
  const el = document.querySelector<T>(selector);
  if (!el) throw new Error(`Missing element: ${selector}`);
  return el;
}

const stage = $<HTMLElement>('#stage');
const board = $<HTMLElement>('#board');
const statusEl = $<HTMLElement>('#status');
const movesEl = $<HTMLElement>('#moves');
const undoBtn = $<HTMLButtonElement>('#undo');
const restartBtn = $<HTMLButtonElement>('#restart');
const newBtn = $<HTMLButtonElement>('#new');
const shareBtn = $<HTMLButtonElement>('#share');

// ---------------------------------------------------------------------------
// App state
// ---------------------------------------------------------------------------

const MIN_CELL = 18;
const MAX_CELL = 72;
/** Fraction of a cell a drag must cover to count as a move. */
const COMMIT_AT = 0.4;
/** How far (in cells) a tile may be pulled toward a blocked direction. */
const RUBBER_BAND = 0.12;
/** Pointer travel (px) below which a press counts as a click, not a drag. */
const CLICK_SLOP = 5;

const COLOR_NAMES = ['cobalt circle', 'saffron diamond', 'rose triangle', 'jade square'];

let positions: State[] = [];
let seed = 0;
let cell = MAX_CELL; // current cell size in px, updated on every render
/** Ids of the selected tiles. Always empty or one connected group. */
let selected = new Set<number>();

const tileEls = new Map<number, HTMLButtonElement>();

const current = (): State => positions[positions.length - 1];

/** Translate for a grid cell position at the current cell size. */
const place = (gx: number, gy: number): string => `translate(${gx * cell}px, ${gy * cell}px)`;

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

/** Where each tile sits in the drawn grid, relative to the bounding box. */
function gridOrigin(state: State): { minX: number; minY: number; w: number; h: number } {
  const b = bounds(state);
  return { minX: b.minX, minY: b.minY, w: b.maxX - b.minX + 1, h: b.maxY - b.minY + 1 };
}

/**
 * Draws `current()`.
 * @param animate false skips transitions (used when the window resizes, so
 *                tiles don't lag behind the new cell size).
 */
function render(animate = true): void {
  if (positions.length === 0) return;
  const state = current();
  const { minX, minY, w, h } = gridOrigin(state);

  // Pick the biggest cell that fits the board plus its one-cell margin.
  const rect = stage.getBoundingClientRect();
  const fit = Math.floor(Math.min(rect.width / (w + 2), rect.height / (h + 2)));
  cell = Math.max(MIN_CELL, Math.min(MAX_CELL, fit));

  stage.classList.toggle('instant', !animate);
  board.style.setProperty('--cell', `${cell}px`);
  board.style.width = `${(w + 2) * cell}px`;
  board.style.height = `${(h + 2) * cell}px`;

  const solved = isSolved(state);
  for (const t of state) {
    let el = tileEls.get(t.id);
    if (!el) {
      el = createTile(t.id, t.color);
      tileEls.set(t.id, el);
      board.append(el);
    }
    // Tiles under the pointer are positioned by the drag handler, not here.
    if (!drag?.ids.has(t.id)) el.style.transform = place(t.x - minX + 1, t.y - minY + 1);
    el.classList.toggle('selected', selected.has(t.id));
    el.setAttribute('aria-pressed', String(selected.has(t.id)));
    el.disabled = solved;
  }

  stage.classList.toggle('solved', solved);
  updateChrome(solved);
}

function createTile(id: number, color: number): HTMLButtonElement {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = `tile c${color}`;
  el.setAttribute('aria-label', `${COLOR_NAMES[color]} tile`);
  el.addEventListener('pointerdown', (e) => startDrag(e, id, el));
  el.addEventListener('click', (e) => {
    // Pointer clicks are handled in endDrag. This only catches keyboard
    // activation (Space/Enter), which reports detail === 0.
    if (e.detail === 0) select(id);
  });
  return el;
}

/** Status line and toolbar. Everything that isn't the board itself. */
function updateChrome(solved: boolean): void {
  const n = positions.length - 1;
  if (boxSelect) {
    // Leave the status alone mid-drag: if its text wrapped differently, the
    // stage would resize and the tiles would shift under the box.
  } else if (solved) {
    statusEl.textContent = `Solved in ${n} ${n === 1 ? 'move' : 'moves'}.`;
  } else if (selected.size > 0) {
    statusEl.textContent =
      selected.size === 1
        ? 'Use the arrow keys to move the selected tile, or click a neighbour to add it.'
        : `Drag any of the ${selected.size} selected tiles, or use the arrow keys, to move them together.`;
  } else {
    statusEl.textContent = 'Drag a tile to an empty spot beside it. Every tile must keep touching the group.';
  }
  movesEl.textContent = positions.length > 0 ? `Moves: ${n}` : '';
  undoBtn.disabled = n < 1;
  restartBtn.disabled = n < 1;
}

// ---------------------------------------------------------------------------
// Playing a move
// ---------------------------------------------------------------------------

function play(ids: Iterable<number>, dir: Dir): boolean {
  const next = moveGroup(current(), ids, dir);
  if (!next) return false;
  positions.push(next);
  render();
  return true;
}

/** Click/activate a tile: grow, shrink or restart the selected group. */
function select(id: number): void {
  const state = current();
  if (selected.has(id)) {
    const rest = new Set(selected);
    rest.delete(id);
    // Removing a tile that holds the group together would split it.
    selected = rest.size === 0 || isConnectedGroup(state, rest) ? rest : new Set([id]);
  } else {
    const grown = new Set(selected).add(id);
    selected = isConnectedGroup(state, grown) ? grown : new Set([id]);
  }
  render();
}

function undo(): void {
  if (positions.length < 2) return;
  positions.pop();
  render();
}

function restart(): void {
  if (positions.length < 2) return;
  positions = [positions[0]];
  render();
}

// ---------------------------------------------------------------------------
// Dragging
// ---------------------------------------------------------------------------

interface Drag {
  id: number; // tile under the pointer
  ids: ReadonlySet<number>; // every tile moving with it
  el: HTMLButtonElement;
  pointerId: number;
  startX: number; // pointer position at press
  startY: number;
  legal: ReadonlySet<Dir>; // directions the engine allows for this group
  dir: Dir | null; // direction the drag currently leans toward
  amount: number; // progress toward a move, in cells (0 to 1)
  moved: boolean; // true once the pointer has travelled past CLICK_SLOP
}

let drag: Drag | null = null;

function startDrag(e: PointerEvent, id: number, el: HTMLButtonElement): void {
  if (drag || boxSelect || positions.length === 0 || isSolved(current()) || e.button !== 0) return;
  el.setPointerCapture(e.pointerId);
  // Grabbing a selected tile drags the whole selection; otherwise just this tile.
  const ids: ReadonlySet<number> = selected.has(id) ? new Set(selected) : new Set([id]);
  drag = {
    id,
    ids,
    el,
    pointerId: e.pointerId,
    startX: e.clientX,
    startY: e.clientY,
    legal: new Set(legalGroupDirs(current(), ids)),
    dir: null,
    amount: 0,
    moved: false,
  };
  for (const i of ids) tileEls.get(i)?.classList.add('dragging');
  el.addEventListener('pointermove', onDragMove);
  el.addEventListener('pointerup', endDrag);
  el.addEventListener('pointercancel', cancelDrag);
}

function onDragMove(e: PointerEvent): void {
  if (!drag || e.pointerId !== drag.pointerId) return;
  const dx = e.clientX - drag.startX;
  const dy = e.clientY - drag.startY;
  if (Math.hypot(dx, dy) > CLICK_SLOP) drag.moved = true;

  // Follow whichever axis the pointer has travelled further along.
  const horizontal = Math.abs(dx) >= Math.abs(dy);
  const dir: Dir = horizontal ? (dx >= 0 ? 'right' : 'left') : dy >= 0 ? 'down' : 'up';
  const distance = (horizontal ? Math.abs(dx) : Math.abs(dy)) / cell;
  const allowed = drag.legal.has(dir);

  drag.dir = dir;
  drag.amount = Math.min(distance, allowed ? 1 : RUBBER_BAND);

  // Offset in px along the chosen axis only.
  const sign = dir === 'right' || dir === 'down' ? 1 : -1;
  const off = sign * drag.amount * cell;
  const state = current();
  const { minX, minY } = gridOrigin(state);
  const ox = horizontal ? off : 0;
  const oy = horizontal ? 0 : off;
  for (const t of state) {
    const el = drag.ids.has(t.id) ? tileEls.get(t.id) : undefined;
    if (el) el.style.transform = `translate(${(t.x - minX + 1) * cell + ox}px, ${(t.y - minY + 1) * cell + oy}px)`;
  }
}

function finishDrag(): Drag | null {
  const d = drag;
  if (!d) return null;
  d.el.releasePointerCapture?.(d.pointerId);
  for (const i of d.ids) tileEls.get(i)?.classList.remove('dragging');
  d.el.removeEventListener('pointermove', onDragMove);
  d.el.removeEventListener('pointerup', endDrag);
  d.el.removeEventListener('pointercancel', cancelDrag);
  drag = null; // clear before render so the tile gets its transform back
  return d;
}

function endDrag(e: PointerEvent): void {
  if (!drag || e.pointerId !== drag.pointerId) return;
  const d = finishDrag() as Drag;
  if (!d.moved) {
    select(d.id); // a plain click selects the tile for keyboard play
    return;
  }
  const commit = d.dir !== null && d.legal.has(d.dir) && d.amount >= COMMIT_AT;
  if (!selected.has(d.id)) selected = new Set(); // dragged a lone tile: drop the old selection
  if (commit && d.dir) {
    if (!play(d.ids, d.dir)) render();
  } else render(); // spring back
}

function cancelDrag(e: PointerEvent): void {
  if (!drag || e.pointerId !== drag.pointerId) return;
  finishDrag();
  render();
}

// ---------------------------------------------------------------------------
// Box selection
// ---------------------------------------------------------------------------

interface BoxSelect {
  el: HTMLElement; // the drawn rectangle
  pointerId: number;
  startX: number; // pointer position at press
  startY: number;
  before: Set<number>; // selection to restore if the drag is cancelled
}

let boxSelect: BoxSelect | null = null;

function startBoxSelect(e: PointerEvent): void {
  // Presses on tiles bubble up to the stage too; those belong to startDrag.
  if (e.target !== stage && e.target !== board) return;
  if (drag || boxSelect || isSolved(current()) || e.button !== 0) return;
  stage.setPointerCapture(e.pointerId);
  const el = document.createElement('div');
  el.className = 'select-box';
  stage.append(el);
  boxSelect = { el, pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, before: selected };
}

function onBoxMove(e: PointerEvent): void {
  if (!boxSelect || e.pointerId !== boxSelect.pointerId) return;
  const { el, startX, startY } = boxSelect;
  // Keep the box inside the stage, even when the pointer leaves it.
  const s = stage.getBoundingClientRect();
  const x = Math.max(s.left, Math.min(s.right, e.clientX));
  const y = Math.max(s.top, Math.min(s.bottom, e.clientY));
  const left = Math.min(startX, x);
  const right = Math.max(startX, x);
  const top = Math.min(startY, y);
  const bottom = Math.max(startY, y);
  el.style.transform = `translate(${left}px, ${top}px)`;
  el.style.width = `${right - left}px`;
  el.style.height = `${bottom - top}px`;

  const state = current();
  const { minX, minY } = gridOrigin(state);
  const b = board.getBoundingClientRect();
  const inside = state.filter((t) => {
    const cx = b.left + (t.x - minX + 1.5) * cell;
    const cy = b.top + (t.y - minY + 1.5) * cell;
    return cx >= left && cx <= right && cy >= top && cy <= bottom;
  });
  const next = largestConnectedGroup(state, inside.map((t) => t.id));
  if (next.size === selected.size && [...next].every((id) => selected.has(id))) return;
  selected = next;
  render();
}

function finishBoxSelect(): void {
  if (!boxSelect) return;
  const { el, pointerId } = boxSelect;
  boxSelect = null; // clear before render so the status line updates
  if (stage.hasPointerCapture(pointerId)) stage.releasePointerCapture(pointerId);
  el.remove();
  render();
}

function endBoxSelect(e: PointerEvent): void {
  if (!boxSelect || e.pointerId !== boxSelect.pointerId) return;
  onBoxMove(e); // a plain click never moved, so this is what deselects
  finishBoxSelect();
}

function cancelBoxSelect(): void {
  if (!boxSelect) return;
  selected = boxSelect.before;
  finishBoxSelect();
}

// ---------------------------------------------------------------------------
// New puzzles and sharing
// ---------------------------------------------------------------------------

function randomSeed(): number {
  return crypto.getRandomValues(new Uint32Array(1))[0];
}

function loadPuzzle(newSeed: number): void {
  cancelBoxSelect();
  seed = newSeed;
  // Fresh puzzle: drop old elements so tiles don't animate in from the last game.
  board.replaceChildren();
  tileEls.clear();
  selected = new Set();
  positions = [generateStart(mulberry32(seed))];
  // The URL hash fully describes the puzzle, so copying it shares the puzzle.
  window.history.replaceState(null, '', `#seed=${seed}`);
  render(false);
}

function readHash(): number | null {
  const raw = new URLSearchParams(window.location.hash.slice(1)).get('seed');
  const n = Number(raw);
  return raw !== null && Number.isInteger(n) && n >= 0 && n <= 0xffffffff ? n : null;
}

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------

stage.addEventListener('pointerdown', startBoxSelect);
stage.addEventListener('pointermove', onBoxMove);
stage.addEventListener('pointerup', endBoxSelect);
stage.addEventListener('pointercancel', (e) => {
  if (e.pointerId === boxSelect?.pointerId) cancelBoxSelect();
});

undoBtn.addEventListener('click', undo);
restartBtn.addEventListener('click', restart);
newBtn.addEventListener('click', () => loadPuzzle(randomSeed()));
shareBtn.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(window.location.href);
    shareBtn.textContent = 'Copied';
  } catch {
    shareBtn.textContent = 'Copy failed';
  }
  window.setTimeout(() => (shareBtn.textContent = 'Copy link'), 1500);
});

const KEY_DIRS: Record<string, Dir> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
  w: 'up',
  s: 'down',
  a: 'left',
  d: 'right',
};

window.addEventListener('keydown', (e) => {
  if (boxSelect) {
    // The board must hold still while a box is being drawn over it.
    if (e.key === 'Escape') cancelBoxSelect();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    undo();
    return;
  }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === 'Escape' && selected.size > 0) {
    selected = new Set();
    render();
    return;
  }
  const dir = KEY_DIRS[e.key.length === 1 ? e.key.toLowerCase() : e.key];
  if (dir && selected.size > 0 && !isSolved(current())) {
    e.preventDefault(); // stop arrow keys from scrolling the page
    play(selected, dir);
  }
});

// Cell size depends on the stage size, so redraw (without animating) on resize.
new ResizeObserver(() => render(false)).observe(stage);

loadPuzzle(readHash() ?? randomSeed());
