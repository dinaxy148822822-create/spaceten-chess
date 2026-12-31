# SpaceChess

An original, chess.com-inspired chess interface for **SpaceTen**. Play chess against a local Stockfish engine with selectable strength from **100 Elo to 3200 Elo**, right in the browser.

Live: https://dinaxy148822822-create.github.io/spaceten-chess/

## Features

- **Play vs Computer** — choose White, Black or Random, and pick any strength from 100 to 3200 Elo with the slider.
- **Chess.com-inspired look** — dark charcoal UI, green accent, classic green/cream board, crisp Chessnut pieces, player cards with captured pieces and material count, move list, promotion picker and game-over dialog.
- **Full legal chess** — castling, en passant, promotion, check/checkmate, stalemate, threefold repetition, insufficient material, fifty-move rule.
- **Helpful controls** — New Game, Undo, Hint (engine suggestion arrow), Flip board, Resign.
- **Sound effects** with a mute toggle (synthesized in the browser with WebAudio).
- **Private and offline-friendly** — all moves are calculated locally in your browser by Stockfish.js (WebAssembly). No sign-in, no backend, no tracking, no network calls to a chess server.
- **Responsive** — works on desktop and mobile (tap or drag pieces).
- **Remembers settings** — strength, side and sound preference are saved in `localStorage`.

## How strength works

`engine/stockfish.js` is Stockfish 10 compiled to JavaScript/WebAssembly. Its UCI options expose `Skill Level` (0–20) and `MultiPV`, but not `UCI_Elo`, so strength is shaped in `app.js`:

| Strength | Behaviour |
| --- | --- |
| 100–1400 Elo | Shallow multi-PV searches (`depth 1–4`, up to 4 lines) with softmax move selection and an occasional random legal blunder. |
| 1450–3200 Elo | Stockfish `Skill Level` 2–20 with increasing thinking time (about 0.18–1.2 s per move). |

Tier labels (Beginner, Casual, Club player, Intermediate, Advanced, Expert, Master, Grandmaster) are displayed next to the slider. Lower levels are designed to feel more human and beatable; 3200 Elo is maximum engine strength with the time budget available in a browser tab.

## Controls

- **Move:** click a piece then click a highlighted square, or drag and drop.
- **Buttons:** `New Game`, `Undo` (takes back your last move and the bot's reply), `Hint`, `Flip`, `Resign`.
- **Keyboard:** `Escape` cancels promotion; dialogs close with `Esc`.
- **Sound:** speaker button in the top bar.

## Run locally

No build step is needed; it is a static site.

```bash
python -m http.server 8766
# open http://127.0.0.1:8766/
```

A static HTTP server is required because the app uses ES modules and a Web Worker (opening `index.html` via `file://` will not work).

## Deploy

The repository is ready for GitHub Pages: publish the `master` branch from the repository root. The site is fully static.

## Project structure

```
index.html                 Page markup
styles.css                 Dark green/charcoal theme, responsive layout
app.js                     Game logic, UCI engine wrapper, rendering, sound
vendor/chess.js            chess.js 1.4.0 (BSD-2-Clause)
engine/                    stockfish.js 10.0.2 — stockfish.wasm.js, stockfish.wasm, stockfish.js (GPLv3)
assets/pieces/             Chessnut SVG pieces (Apache-2.0)
assets/icon.html           Source for rendering icon.png (512×512)
icon.png                   App icon for SpaceTen listing
callback.html              Static landing page for the SpaceTen OAuth callback URL
screenshot-*.png           Screenshots for the SpaceTen listing
```

## Credits & licenses

- **chess.js** © Jeff Hlywa — BSD-2-Clause (`vendor/chess.js.LICENSE`).
- **Stockfish.js / Stockfish** — GPLv3 (`engine/Copying.txt`, `engine/README.md`). Stockfish.js is loaded locally as a Web Worker; see `NOTICE.txt`.
- **Chessnut piece set** by Alexis Luengas — Apache-2.0 (`assets/pieces/LICENSE-chessnut.txt`).
- Interface, layout, styling and sound synthesis were created from scratch for this project. SpaceChess is an independent project and is not affiliated with Chess.com or SpaceTen; no Chess.com assets or trademarks are used.

This project is free software; the GPLv3 applies to Stockfish and its wrapper, and the corresponding license texts are included alongside the files.
