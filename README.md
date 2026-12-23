# Magnet Tiles

A small browser puzzle based on a toy: plastic squares with magnets on every side, in four colours. Slide the tiles around until each colour is in one piece, without ever letting the group come apart.

Built with plain TypeScript and Vite. There is no UI framework and no server.

## How to play

The board holds 16 tiles in four colours, four tiles of each colour. They start as one connected group in a random layout.

- **Drag a tile** to an empty cell beside it. It follows your pointer for one cell. Let go past 40% of the way and the move happens. Otherwise it springs back.
- A move is only allowed if the **whole board is still one connected group** afterwards, where tiles touch along their sides, not just at corners. A tile that is holding two parts together can't be pulled away, and a tile can't step to a spot where it would touch nothing. Blocked drags only give a small tug.
- You win when the tiles of each colour form one connected group. The four groups can sit anywhere on the board.

- **Move several tiles at once:** click a tile to select it, then click tiles next to the selection to add them, building up any connected group. The arrow keys (or WASD) then move the whole group one cell, if the result is still valid. Dragging a selected tile drags the whole group. Clicking a selected tile removes it; clicking a tile that doesn't touch the selection starts a new one.
- **Select with a box:** press on empty space, with a mouse or a finger, and drag a box around the tiles you want. A tile counts once its centre is inside. A selection has to be one connected group, so if the box catches separate groups, only the biggest is selected. Clicking empty space deselects.

Keyboard: Tab to a tile and press Space or Enter to select it (or add it to the group), then move with the arrow keys or WASD. `Escape` deselects, `Ctrl/Cmd+Z` undoes.

Each colour also has its own mark (circle, diamond, triangle, square), so the game doesn't depend on telling hues apart.

## Running it

Requires Node.js 18 or newer.

```sh
npm install
npm run dev       # starts Vite at http://localhost:5173 and opens the browser
```

Other commands:

| Command | What it does |
| --- | --- |
| `npm run build` | Type-checks, then builds a static site into `dist/` |
| `npm run preview` | Serves the built `dist/` locally |
| `npm run typecheck` | Runs `tsc --noEmit` only |

The build uses relative paths, so `dist/` can be hosted from any folder (e.g. GitHub Pages).

## Commit messages

All commits must follow [Conventional Commits](https://www.conventionalcommits.org) (`feat: …`, `fix: …`, `docs: …`, `chore: …`, etc.). `npm install` sets up a Husky `commit-msg` hook that runs commitlint locally, and the **Commit messages** GitHub workflow checks every push and pull request.

## Hosting on GitHub Pages

`.github/workflows/deploy.yml` builds the site and publishes `dist/` to GitHub Pages on every push to `main` (it can also be run by hand from the Actions tab). One-time setup: in the repo's **Settings → Pages**, set **Source** to **GitHub Actions**.

## Project layout

| File | Purpose |
| --- | --- |
| `src/game.ts` | The whole game engine. Pure functions, no DOM, no dependencies. |
| `src/main.ts` | The UI: draws the board, handles dragging and keys, keeps the undo stack. |
| `src/style.css` | Layout, tile colours and marks, animation. |
| `index.html` | Page shell. |
| `vite.config.ts` | Dev server and build settings. |
| `tsconfig.json` | Strict TypeScript settings. |

## How it works

### State is plain data

The game state is an array of tiles, each with an `id`, a `color`, and an `(x, y)` position. There is no grid array. The shape wanders as tiles move, so tiles carry their own coordinates, which may be negative, and the UI computes a bounding box every time it draws.

Every game function is pure: it takes a state and returns a new one. That keeps undo, testing and any future solver or generator simple.

### A move is one tile, one step

`move(state, id, dir)` moves one tile one cell up, down, left or right. It only checks the end position: the target cell must be empty, and the resulting board must be valid. A one-cell step can't jump over or through anything, so nothing else needs checking.

The validity rule is one constant, `VALIDITY_RULE` in `game.ts`:

- `'connected'` (default): the whole board must be one connected blob, like magnets that never let go of the group.
- `'no-isolated'`: every tile must touch at least one other tile, but the board may split into several clusters.

### Moves are reversible

Moving a tile one way and then back the other way restores the board, and the earlier board was valid, so the way back is always legal. Undo uses a history stack in the UI, but it would work just as well by playing the opposite move. (An earlier row/column shear version of this game didn't have this property.)

### Puzzle generation

`generateRandomStart` places the first tile, then keeps placing the next tile in a random free cell next to an existing tile. Every board it produces is valid by construction.

`generateStart` wraps it with `isAcceptableStart`, a deliberately simple **heuristic**: it rejects boards that are already solved, or that have three or more colours already in one piece. There is no solver any more, so nothing checks how many moves a puzzle needs, or even that it can be solved. Replace or extend `isAcceptableStart` as the design settles.

### Canonical form and puzzle identity

`canonicalKey` produces a string that is the same for boards that are "the same puzzle". It ignores translation, colour naming, rotation and mirroring (a tile moves equally in all four directions, so all eight symmetries of a square play the same). `puzzleHash` (SHA-256 of the canonical form) gives a short ID for recording which puzzles have been used.

### Seeds and shareable links

Randomness comes from a seeded generator (`mulberry32`), so the same seed always gives the same puzzle. The UI writes `#seed=<number>` to the URL, and "Copy link" shares that puzzle.

### Rendering and dragging

Each tile is one `<button>`, created once and kept by tile id. Moving a tile changes only its CSS transform, and the transition does the sliding. While you drag, the transition is switched off so the tile tracks the pointer exactly, then switched back on so the release snaps smoothly. The drag follows whichever axis the pointer has travelled further along, and the engine's `legalGroupDirs` decides whether that direction is allowed.

The board is drawn relative to the bounding box of the tiles, with a one-cell margin on every side. The cell size is chosen from the available space on every resize.

## Daily puzzles

`dailyPuzzle(date, { history })` in `game.ts` builds a puzzle from the date, and retries with a new seed if its hash is already in the history. It isn't wired into the UI yet.

With no server there is no shared history. The plan is to run it from an offline script that generates upcoming dates, records each hash, and writes the results to a JSON file that ships with the app. The app would then only look up today's entry.

## Ideas for later

- **A better start heuristic**, for example scoring how scattered each colour is.

## Known limitations

- **Winnability is unconfirmed.** Random starts aren't proven solvable. Moves are reversible and a typical position has around ten legal moves, but a quick automated random search didn't manage to solve any of the boards it tried, which says more about the search than the puzzle. A real check needs a proper solver.
- When the board's bounding box changes, the whole board re-centres at the same moment as the move. This can make it look like the other tiles moved.
- There are no automated tests in this repo yet. The engine is pure, so it is easy to test, for example that every legal move can be undone by the opposite move.
