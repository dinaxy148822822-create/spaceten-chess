# SpaceChess

An original, chess.com-inspired chess interface for **SpaceTen**. Play chess against a local Stockfish engine with selectable strength from **100 Elo to 3200 Elo**, right in the browser.

Live: https://dinaxy148822822-create.github.io/spaceten-chess/

## Features

- **Play vs Computer** — choose White, Black or Random, and pick any strength from 100 to 3200 Elo with the slider.
- **Chess.com-inspired look** — dark charcoal UI, green accent, classic green/cream board, crisp original "SpaceChess Classic" pieces (clean modern Staunton style with subtle shading), player cards with captured pieces and material count, move list, promotion picker and game-over dialog.
- **Full legal chess** — castling, en passant, promotion, check/checkmate, stalemate, threefold repetition, insufficient material, fifty-move rule.
- **Helpful controls** — New Game, Undo, Hint (engine suggestion arrow), Flip board, Resign.
- **Sound effects** with a mute toggle (synthesized in the browser with WebAudio).
- **Private and offline-friendly** — all moves are calculated locally in your browser by Stockfish 19 WebAssembly. No sign-in, no backend, no tracking, no network calls to a chess server.
- **Responsive** — works on desktop and mobile (tap or drag pieces).
- **Remembers settings** — strength, side and sound preference are saved in `localStorage`.

## How strength works

`engine/stockfish-19-lite-single.js` + `.wasm` is the Stockfish 19 "lite single-threaded" WebAssembly build from [stockfish.js](https://github.com/nmrugg/stockfish.js). It exposes real strength limiting through `UCI_LimitStrength` and `UCI_Elo`, but Stockfish only accepts `UCI_Elo` from 1320 to 3190. Strength is therefore handled in two ranges:

| Strength | Behaviour |
| --- | --- |
| 100–1319 Elo | Full-strength depth-6 multi-PV search (6 lines) with a calibrated error model: with probability `pRand` a random legal move is played (captures/checks slightly preferred), otherwise a move is chosen among the top engine lines with a softmax at `tempCp`. |
| 1320–3200 Elo | Genuine Stockfish `UCI_LimitStrength` + `UCI_Elo` (1320–3190) with a growing thinking time (0.2 s at 1320 Elo up to ~1.2 s at 3200 Elo). |

The low-range parameters were tuned in engine matches against Stockfish at `UCI_Elo 1320` (200 ms/move): 1200 plays at about 1200 strength (≈33% against the 1320 anchor), 800 at about 800 (≈5%), and levels below 600 are progressively weaker. Tier labels (Beginner, Casual, Club player, Intermediate, Advanced, Expert, Master, Grandmaster) are displayed next to the slider. 3200 Elo is maximum engine strength with the time budget available in a browser tab.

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
engine/                    Stockfish 19 lite single-threaded — stockfish-19-lite-single.js, .wasm (GPLv3)
assets/pieces/             Original "SpaceChess Classic" SVG pieces
assets/icon.html           Source for rendering icon.png (512×512)
icon.png                   App icon for SpaceTen listing
callback.html              Static landing page for the SpaceTen OAuth callback URL
screenshot-*.png           Screenshots for the SpaceTen listing
```

## Credits & licenses

- **chess.js** © Jeff Hlywa — BSD-2-Clause (`vendor/chess.js.LICENSE`).
- **Stockfish 19 / stockfish.js** by the Stockfish developers and Nathan Rugg — GPLv3 (`engine/Copying.txt`, `engine/README.txt`). The engine is loaded locally as a Web Worker.
- **"SpaceChess Classic" piece set** — original SVG artwork created for this project (`assets/pieces/NOTICE.txt`); no third-party piece artwork is included.
- Interface, layout, styling and sound synthesis were created from scratch for this project. SpaceChess is an independent project and is not affiliated with Chess.com or SpaceTen; no Chess.com assets or trademarks are used.

This project is free software; the GPLv3 applies to Stockfish and its wrapper, and the corresponding license texts are included alongside the files.
