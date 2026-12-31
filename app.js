import { Chess } from './vendor/chess.js';

/* ============================================================
   SpaceChess — original chess UI for SpaceTen
   Rules: chess.js (BSD-2-Clause)
   Engine: Stockfish 19 (GPLv3, lite single-threaded WASM) running locally in a Web Worker
   Pieces: "SpaceChess Classic" original artwork
   ============================================================ */

const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
const PIECE_NAMES = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
const PIECE_VALUES = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const LS_SETTINGS = 'spaceten_chess_settings_v1';
const MIN_ELO = 100;
const MAX_ELO = 3200;

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const clone = (obj) => JSON.parse(JSON.stringify(obj));

/* ---------------- Strength tiers ---------------- */
const TIERS = [
  { max: 400, name: 'Beginner', desc: 'Makes plenty of mistakes' },
  { max: 800, name: 'Casual', desc: 'Knows the basics' },
  { max: 1200, name: 'Club player', desc: 'Punishes easy blunders' },
  { max: 1600, name: 'Intermediate', desc: 'Solid tactics, some slips' },
  { max: 2000, name: 'Advanced', desc: 'Strong tactical play' },
  { max: 2400, name: 'Expert', desc: 'Deep, precise calculation' },
  { max: 2800, name: 'Master', desc: 'Rarely misses a tactic' },
  { max: 3200, name: 'Grandmaster', desc: 'Maximum engine strength' },
];
function tierFor(elo) {
  return TIERS.find((t) => elo <= t.max) || TIERS[TIERS.length - 1];
}

/**
 * Map a displayed Elo (100..3200) to a playable engine configuration.
 *
 * Stockfish 19 supports real UCI strength limiting (UCI_LimitStrength + UCI_Elo)
 * from 1320 up to 3190 Elo. At 1320 and above we use it directly, with a
 * growing thinking time so higher levels also search deeper.
 *
 * UCI_Elo cannot go below 1320, so for 100..1319 Elo we use a calibrated
 * error model on top of a full-strength multi-PV search (depth 6, 6 lines):
 *  - with probability pRand, play a random legal move (captures and checks are
 *    weighted up a little, like a beginner grabbing material);
 *  - otherwise choose among the top engine lines with a softmax at tempCp.
 * The table below was tuned in matches against Stockfish at UCI_Elo 1320
 * (200 ms/move) so that each rating plays at its nominal strength.
 */
const UCI_ELO_MIN = 1320;
const UCI_ELO_MAX = 3190;
const LOW_ELO_TABLE = [
  { elo: 100, pRand: 0.82, tempCp: 110 },
  { elo: 200, pRand: 0.735, tempCp: 100 },
  { elo: 300, pRand: 0.65, tempCp: 97 },
  { elo: 400, pRand: 0.57, tempCp: 95 },
  { elo: 500, pRand: 0.515, tempCp: 94 },
  { elo: 600, pRand: 0.46, tempCp: 95 },
  { elo: 700, pRand: 0.39, tempCp: 98 },
  { elo: 800, pRand: 0.32, tempCp: 100 },
  { elo: 900, pRand: 0.235, tempCp: 112 },
  { elo: 1000, pRand: 0.16, tempCp: 128 },
  { elo: 1100, pRand: 0.10, tempCp: 115 },
  { elo: 1200, pRand: 0.05, tempCp: 230 },
  { elo: 1300, pRand: 0.05, tempCp: 150 },
  { elo: 1320, pRand: 0.05, tempCp: 135 },
];

function lowEloParams(elo) {
  const table = LOW_ELO_TABLE;
  if (elo <= table[0].elo) return { ...table[0] };
  const last = table[table.length - 1];
  if (elo >= last.elo) return { ...last };
  let hi = 1;
  while (table[hi].elo < elo) hi += 1;
  const a = table[hi - 1];
  const b = table[hi];
  const t = (elo - a.elo) / (b.elo - a.elo);
  return {
    elo,
    pRand: a.pRand + (b.pRand - a.pRand) * t,
    tempCp: Math.exp(Math.log(a.tempCp) + (Math.log(b.tempCp) - Math.log(a.tempCp)) * t),
  };
}

function strengthConfig(elo) {
  elo = clamp(elo, MIN_ELO, MAX_ELO);
  if (elo < UCI_ELO_MIN) {
    const p = lowEloParams(elo);
    return {
      mode: 'sampler',
      depth: 6,
      multiPV: 6,
      pRand: p.pRand,
      tempCp: p.tempCp,
      capBias: 2.2,
      checkBias: 1.6,
      minThink: Math.round(380 + ((elo - MIN_ELO) / (UCI_ELO_MIN - MIN_ELO)) * 280),
    };
  }
  const t = (elo - UCI_ELO_MIN) / (MAX_ELO - UCI_ELO_MIN);
  const movetime = Math.round(200 + Math.pow(t, 1.3) * 1000);
  return {
    mode: 'uci',
    limitStrength: true,
    elo: Math.min(UCI_ELO_MAX, Math.round(elo)),
    skill: 20,
    multiPV: 1,
    movetime,
    minThink: Math.round(420 + t * 300),
  };
}

/* ---------------- UCI engine wrapper ---------------- */
class UciEngine {
  constructor() {
    this.worker = null;
    this.ready = false;
    this.options = {};
    this.current = null;
    this.readyWaiters = [];
    this.queue = Promise.resolve();
    this.epoch = 0;
    this._initPromise = this._start();
    this._initPromise.catch(() => {});
  }

  _start() {
    return new Promise((resolve, reject) => {
      let worker;
      try {
        worker = new Worker('engine/stockfish-19-lite-single.js');
      } catch (err) {
        reject(err);
        return;
      }
      this.worker = worker;
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error('Engine startup timed out'));
        }
      }, 15000);

      worker.onmessage = (e) => {
        const line = String(e.data);
        if (!this.ready) {
          if (line.startsWith('option name ')) this._parseOption(line);
          if (line === 'uciok') {
            this.ready = true;
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              resolve();
            }
            return;
          }
        }
        this._onLine(line);
      };
      worker.onerror = (e) => {
        const err = new Error(e && e.message ? e.message : 'Chess engine failed to load');
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(err);
        }
        if (this.current) {
          const cur = this.current;
          this.current = null;
          cur.reject(err);
        }
      };
      worker.postMessage('uci');
    });
  }

  _parseOption(line) {
    const m = line.match(/^option name (.+?) type (\w+) default ?(.*)$/);
    if (m) this.options[m[1]] = { type: m[2], default: m[3] };
  }

  _onLine(line) {
    if (line === 'readyok') {
      const waiter = this.readyWaiters.shift();
      if (waiter) waiter();
      return;
    }
    const cur = this.current;
    if (!cur) return;
    if (line.startsWith('info ')) {
      cur.handleInfo(line);
    } else if (line.startsWith('bestmove')) {
      this.current = null;
      const parts = line.split(/\s+/);
      cur.resolve({
        bestmove: parts[1] || null,
        candidates: cur.candidates,
        depth: cur.depth,
        elapsed: Math.round(performance.now() - cur.started),
        cancelled: false,
      });
    }
  }

  _sync() {
    return new Promise((resolve) => {
      if (!this.worker) {
        resolve();
        return;
      }
      this.readyWaiters.push(resolve);
      this.worker.postMessage('isready');
    });
  }

  init() {
    return this._initPromise;
  }

  /** Cancel any running search and skip queued searches from older epochs. */
  stop() {
    this.epoch += 1;
    if (this.worker && this.ready && this.current) {
      try {
        this.worker.postMessage('stop');
      } catch {
        /* ignore */
      }
    }
  }

  analyse({
    fen,
    multiPV = 1,
    skill = 20,
    limitStrength = false,
    elo = null,
    go = 'movetime 500',
    onInfo,
  }) {
    const epoch = this.epoch;
    const task = async () => {
      await this._initPromise;
      if (epoch !== this.epoch) {
        return { bestmove: null, candidates: [], depth: 0, elapsed: 0, cancelled: true };
      }
      if (!this.worker) throw new Error('Engine unavailable');
      // Order matters: configure Skill first, then LimitStrength / UCI_Elo last.
      this.worker.postMessage(`setoption name MultiPV value ${multiPV}`);
      this.worker.postMessage(`setoption name Skill Level value ${skill}`);
      this.worker.postMessage(
        `setoption name UCI_LimitStrength value ${limitStrength ? 'true' : 'false'}`
      );
      if (limitStrength && elo != null) {
        this.worker.postMessage(`setoption name UCI_Elo value ${Math.round(elo)}`);
      }
      await this._sync();
      if (epoch !== this.epoch) {
        return { bestmove: null, candidates: [], depth: 0, elapsed: 0, cancelled: true };
      }

      const candidates = [];
      const cur = {
        started: performance.now(),
        candidates,
        depth: 0,
        resolve: null,
        reject: null,
        handleInfo(line) {
          const dm = line.match(/\bdepth (\d+)\b/);
          if (dm) this.depth = Math.max(this.depth, Number(dm[1]));
          const mvm = line.match(/\bmultipv (\d+)\b/);
          const idx = mvm ? Number(mvm[1]) - 1 : 0;
          const sm = line.match(/\bscore (cp|mate) (-?\d+)\b/);
          const pm = line.match(/\bpv (\S+)/);
          if (sm && pm) {
            candidates[idx] = { move: pm[1], type: sm[1], score: Number(sm[2]) };
          }
          if (onInfo) {
            onInfo({
              depth: this.depth,
              score: sm ? { type: sm[1], value: Number(sm[2]) } : null,
              move: pm ? pm[1] : null,
            });
          }
        },
      };

      return new Promise((resolve, reject) => {
        cur.resolve = resolve;
        cur.reject = reject;
        this.current = cur;
        this.worker.postMessage(`position fen ${fen}`);
        this.worker.postMessage(`go ${go}`);
      });
    };

    const run = this.queue.then(task, task);
    this.queue = run.catch(() => {});
    return run;
  }

  dispose() {
    if (this.worker) {
      try {
        this.worker.postMessage('quit');
      } catch {
        /* ignore */
      }
      try {
        this.worker.terminate();
      } catch {
        /* ignore */
      }
      this.worker = null;
    }
  }
}

/* ---------------- Sound synthesis ---------------- */
class SoundFX {
  constructor(enabled = true) {
    this.enabled = enabled;
    this.ctx = null;
  }
  _ensure() {
    if (!this.enabled) return null;
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      try {
        this.ctx = new AC();
      } catch {
        return null;
      }
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }
  _tone(ctx, freq, dur, opts = {}) {
    const { type = 'sine', gain = 0.12, delay = 0, slideTo = null } = opts;
    const t0 = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(Math.max(30, slideTo), t0 + dur);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t0 + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g).connect(ctx.destination);
    osc.start(t0);
    osc.stop(t0 + dur + 0.03);
  }
  _noise(ctx, dur, opts = {}) {
    const { gain = 0.08, delay = 0, freq = 800, q = 1.1 } = opts;
    const t0 = ctx.currentTime + delay;
    const length = Math.max(1, Math.floor(ctx.sampleRate * dur));
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / length);
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = freq;
    filter.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, t0);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(filter).connect(g).connect(ctx.destination);
    src.start(t0);
  }
  play(kind) {
    if (!this.enabled) return;
    const ctx = this._ensure();
    if (!ctx) return;
    try {
      switch (kind) {
        case 'move':
          this._noise(ctx, 0.035, { gain: 0.1, freq: 950 });
          this._tone(ctx, 210, 0.055, { type: 'triangle', gain: 0.12 });
          break;
        case 'capture':
          this._noise(ctx, 0.06, { gain: 0.14, freq: 520 });
          this._tone(ctx, 130, 0.09, { type: 'triangle', gain: 0.16, slideTo: 95 });
          break;
        case 'check':
          this._tone(ctx, 880, 0.11, { type: 'sine', gain: 0.1, delay: 0.1 });
          this._tone(ctx, 1245, 0.13, { type: 'sine', gain: 0.09, delay: 0.2 });
          break;
        case 'illegal':
          this._tone(ctx, 140, 0.09, { type: 'sawtooth', gain: 0.035 });
          break;
        case 'ui':
          this._tone(ctx, 720, 0.025, { type: 'sine', gain: 0.035 });
          break;
        case 'start':
          this._tone(ctx, 523.25, 0.07, { type: 'triangle', gain: 0.08 });
          this._tone(ctx, 659.25, 0.09, { type: 'triangle', gain: 0.09, delay: 0.07 });
          break;
        case 'win':
          this._tone(ctx, 523.25, 0.16, { type: 'triangle', gain: 0.1 });
          this._tone(ctx, 659.25, 0.16, { type: 'triangle', gain: 0.1, delay: 0.12 });
          this._tone(ctx, 783.99, 0.28, { type: 'triangle', gain: 0.11, delay: 0.24 });
          break;
        case 'lose':
          this._tone(ctx, 392, 0.18, { type: 'triangle', gain: 0.09 });
          this._tone(ctx, 311.13, 0.18, { type: 'triangle', gain: 0.09, delay: 0.14 });
          this._tone(ctx, 261.63, 0.3, { type: 'triangle', gain: 0.09, delay: 0.28 });
          break;
        case 'draw':
          this._tone(ctx, 440, 0.18, { type: 'sine', gain: 0.08 });
          this._tone(ctx, 440, 0.22, { type: 'sine', gain: 0.07, delay: 0.18 });
          break;
        default:
          break;
      }
    } catch {
      /* Audio failures are never fatal. */
    }
  }
}

/* ---------------- DOM references ---------------- */
const els = {
  squares: $('#squares'),
  pieces: $('#pieces'),
  board: $('#board'),
  boardFrame: $('#boardFrame'),
  arrows: $('#arrows'),
  promotion: $('#promotion'),
  promotionOptions: $('#promotionOptions'),
  gameOverOverlay: $('#gameOverOverlay'),
  resultIcon: $('#resultIcon'),
  gameOverTitle: $('#gameOverTitle'),
  gameOverSubtitle: $('#gameOverSubtitle'),
  rematchBtn: $('#rematchBtn'),
  viewBoardBtn: $('#viewBoardBtn'),
  overNewGameBtn: $('#overNewGameBtn'),
  topCard: $('#topCard'),
  bottomCard: $('#bottomCard'),
  botName: $('#botName'),
  botEloChip: $('#botEloChip'),
  playerColorChip: $('#playerColorChip'),
  topCaptured: $('#topCaptured'),
  bottomCaptured: $('#bottomCaptured'),
  topMaterial: $('#topMaterial'),
  bottomMaterial: $('#bottomMaterial'),
  eloSlider: $('#eloSlider'),
  eloValue: $('#eloValue'),
  tierName: $('#tierName'),
  tierDesc: $('#tierDesc'),
  sideSelect: $('#sideSelect'),
  startBtn: $('#startBtn'),
  newGameQuickBtn: $('#newGameQuickBtn'),
  undoBtn: $('#undoBtn'),
  hintBtn: $('#hintBtn'),
  flipBtn: $('#flipBtn'),
  resignBtn: $('#resignBtn'),
  movesScroll: $('#movesScroll'),
  movesEmpty: $('#movesEmpty'),
  movesList: $('#movesList'),
  turnStatus: $('#turnStatus'),
  enginePill: $('#enginePill'),
  enginePillText: $('#enginePillText'),
  soundBtn: $('#soundBtn'),
  howBtn: $('#howBtn'),
  howDialog: $('#howDialog'),
  resignDialog: $('#resignDialog'),
  confirmResignBtn: $('#confirmResignBtn'),
  toast: $('#toast'),
};

/* ---------------- State ---------------- */
let persisted = { elo: 800, side: 'white', sound: true };
loadPersistedSettings();
const sound = new SoundFX(persisted.sound);
const engine = new UciEngine();

const state = {
  chess: new Chess(),
  playerColor: 'w',
  botElo: persisted.elo,
  botThinking: false,
  gameOver: false,
  overDismissed: false,
  gameResult: null,
  flipped: false,
  selection: null,
  legalTargets: [],
  lastMove: null,
  hint: null,
  hintBusy: false,
  hintToken: 0,
  botToken: 0,
  thinkDepth: 0,
  dragging: null,
  promotion: null,
  setup: { elo: persisted.elo, side: persisted.side },
  engineReady: false,
  engineError: null,
};

let toastTimer = 0;

/* ---------------- Persistence ---------------- */
function loadPersistedSettings() {
  const defaults = { elo: 800, side: 'white', sound: true };
  try {
    const raw = JSON.parse(localStorage.getItem(LS_SETTINGS) || 'null');
    if (raw && typeof raw === 'object') {
      if (Number.isFinite(Number(raw.elo))) {
        defaults.elo = clamp(Math.round(Number(raw.elo) / 50) * 50, MIN_ELO, MAX_ELO);
      }
      if (['white', 'black', 'random'].includes(raw.side)) defaults.side = raw.side;
      if (typeof raw.sound === 'boolean') defaults.sound = raw.sound;
    }
  } catch {
    /* Corrupt storage is ignored. */
  }
  persisted = defaults;
}
function savePersisted() {
  try {
    localStorage.setItem(
      LS_SETTINGS,
      JSON.stringify({ elo: state.setup.elo, side: state.setup.side, sound: sound.enabled })
    );
  } catch {
    /* Storage may be unavailable in private mode. */
  }
}

/* ---------------- Helpers ---------------- */
const fileIdx = (sq) => sq.charCodeAt(0) - 97;
const rankNum = (sq) => Number(sq[1]);

function squareToRC(sq, flipped) {
  const f = fileIdx(sq);
  const r = rankNum(sq);
  return { col: flipped ? 7 - f : f, row: flipped ? r - 1 : 8 - r };
}
function rcToSquare(col, row, flipped) {
  return FILES[flipped ? 7 - col : col] + (flipped ? row + 1 : 8 - row);
}
function uciOf(move) {
  return move.from + move.to + (move.promotion || '');
}
function squareFromPoint(clientX, clientY) {
  const rect = els.board.getBoundingClientRect();
  if (clientX < rect.left || clientX >= rect.right || clientY < rect.top || clientY >= rect.bottom) {
    return null;
  }
  const col = clamp(Math.floor(((clientX - rect.left) / rect.width) * 8), 0, 7);
  const row = clamp(Math.floor(((clientY - rect.top) / rect.height) * 8), 0, 7);
  return rcToSquare(col, row, state.flipped);
}
function findKing(color) {
  for (const row of state.chess.board()) {
    for (const piece of row) {
      if (piece && piece.type === 'k' && piece.color === color) return piece.square;
    }
  }
  return null;
}
function hasPlayerMove() {
  return state.chess.history({ verbose: true }).some((m) => m.color === state.playerColor);
}
function showToast(message, ms = 1900) {
  els.toast.textContent = message;
  els.toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => els.toast.classList.remove('show'), ms);
}

/* ---------------- Board rendering ---------------- */
function buildSquares() {
  els.squares.innerHTML = '';
  const frag = document.createDocumentFragment();
  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      const sq = rcToSquare(col, row, state.flipped);
      const isDark = (fileIdx(sq) + rankNum(sq)) % 2 === 1;
      const el = document.createElement('div');
      el.className = `square ${isDark ? 'dark' : 'light'}`;
      el.dataset.square = sq;
      const coordFile = row === 7 ? `<span class="cf">${FILES[fileIdx(sq)]}</span>` : '';
      const coordRank = col === 0 ? `<span class="cr">${rankNum(sq)}</span>` : '';
      el.innerHTML = `<span class="marker"></span>${coordFile}${coordRank}`;
      frag.appendChild(el);
    }
  }
  els.squares.appendChild(frag);
}

function renderPieces(anim = null) {
  els.pieces.innerHTML = '';
  const board = state.chess.board();
  // Board is [rank8, rank7, ..., rank1] and each row is [a..h].
  for (let r = 0; r < 8; r++) {
    for (let f = 0; f < 8; f++) {
      const piece = board[r][f];
      if (!piece) continue;
      const sq = FILES[f] + (8 - r);
      const { col, row } = squareToRC(sq, state.flipped);
      const el = document.createElement('div');
      el.className = `piece ${piece.color}`;
      el.dataset.square = sq;
      el.dataset.color = piece.color;
      el.dataset.type = piece.type;
      el.style.transform = `translate(${col * 100}%, ${row * 100}%)`;
      el.setAttribute('aria-label', `${piece.color === 'w' ? 'White' : 'Black'} ${PIECE_NAMES[piece.type]} on ${sq}`);
      const img = document.createElement('img');
      img.src = `assets/pieces/${piece.color}${piece.type.toUpperCase()}.svg`;
      img.alt = '';
      img.draggable = false;
      el.appendChild(img);
      els.pieces.appendChild(el);
    }
  }

  if (anim && anim.from && anim.to) {
    const fromRC = squareToRC(anim.from, state.flipped);
    const toRC = squareToRC(anim.to, state.flipped);
    if (fromRC.col !== toRC.col || fromRC.row !== toRC.row) {
      const el = els.pieces.querySelector(`.piece[data-square="${anim.to}"]`);
      if (el && typeof el.animate === 'function') {
        el.animate(
          [
            { transform: `translate(${fromRC.col * 100}%, ${fromRC.row * 100}%)` },
            { transform: `translate(${toRC.col * 100}%, ${toRC.row * 100}%)` },
          ],
          { duration: 180, easing: 'cubic-bezier(0.2, 0.75, 0.25, 1)' }
        );
      }
    }
  }
}

function renderMarks() {
  const legalMap = new Map();
  for (const m of state.legalTargets) {
    if (!legalMap.has(m.to)) legalMap.set(m.to, []);
    legalMap.get(m.to).push(m);
  }
  const kingSq = state.chess.inCheck() ? findKing(state.chess.turn()) : null;
  for (const sqEl of $$('.square', els.squares)) {
    const sq = sqEl.dataset.square;
    sqEl.classList.remove('legal', 'is-capture', 'last-move', 'selected', 'hint', 'in-check');
    if (state.lastMove && (sq === state.lastMove.from || sq === state.lastMove.to)) {
      sqEl.classList.add('last-move');
    }
    if (state.selection === sq) sqEl.classList.add('selected');
    if (legalMap.has(sq)) {
      sqEl.classList.add('legal');
      if (legalMap.get(sq).some((m) => m.captured)) sqEl.classList.add('is-capture');
    }
    if (kingSq && sq === kingSq) sqEl.classList.add('in-check');
    if (state.hint && (sq === state.hint.from || sq === state.hint.to)) sqEl.classList.add('hint');
  }
  renderHintArrow();
}

function renderHintArrow() {
  els.arrows.innerHTML = '';
  if (!state.hint) return;
  const f = squareToRC(state.hint.from, state.flipped);
  const t = squareToRC(state.hint.to, state.flipped);
  const x1 = f.col + 0.5;
  const y1 = f.row + 0.5;
  const x2 = t.col + 0.5;
  const y2 = t.row + 0.5;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const tipX = x2 - ux * 0.16;
  const tipY = y2 - uy * 0.16;
  const head = 0.36;
  const halfW = 0.2;
  const baseX = tipX - ux * head;
  const baseY = tipY - uy * head;
  const leftX = baseX - uy * halfW;
  const leftY = baseY + ux * halfW;
  const rightX = baseX + uy * halfW;
  const rightY = baseY - ux * halfW;
  const lineEndX = baseX + ux * 0.03;
  const lineEndY = baseY + uy * 0.03;
  els.arrows.innerHTML = `
    <line x1="${x1}" y1="${y1}" x2="${lineEndX}" y2="${lineEndY}" stroke="#3b9cff" stroke-width="0.13" stroke-linecap="round" opacity="0.88"/>
    <polygon points="${tipX},${tipY} ${leftX},${leftY} ${rightX},${rightY}" fill="#3b9cff" opacity="0.92"/>
  `;
}

/* ---------------- Cards, moves, status ---------------- */
function renderCards() {
  const botColor = state.playerColor === 'w' ? 'b' : 'w';
  const history = state.chess.history({ verbose: true });
  const caps = { w: [], b: [] };
  for (const m of history) {
    if (m.captured) caps[m.color].push(m.captured);
  }

  let whiteMat = 0;
  let blackMat = 0;
  for (const row of state.chess.board()) {
    for (const p of row) {
      if (!p) continue;
      const v = PIECE_VALUES[p.type] || 0;
      if (p.color === 'w') whiteMat += v;
      else blackMat += v;
    }
  }
  const diff = whiteMat - blackMat;
  const playerDiff = state.playerColor === 'w' ? diff : -diff;

  const capImg = (type, color) =>
    `<img class="cap" src="assets/pieces/${color}${type.toUpperCase()}.svg" alt="${PIECE_NAMES[type]}" title="${PIECE_NAMES[type]}">`;
  const sortCaps = (arr) => arr.slice().sort((a, b) => PIECE_VALUES[b] - PIECE_VALUES[a]);

  els.botName.textContent = 'Computer';
  els.botName.title = tierFor(state.botElo).name;
  els.botEloChip.textContent = `${state.botElo} Elo`;
  els.playerColorChip.textContent = state.playerColor === 'w' ? 'White' : 'Black';

  els.topCaptured.innerHTML = sortCaps(caps[botColor]).map((t) => capImg(t, state.playerColor)).join('');
  els.bottomCaptured.innerHTML = sortCaps(caps[state.playerColor]).map((t) => capImg(t, botColor)).join('');

  if (playerDiff > 0) {
    els.bottomMaterial.textContent = `+${playerDiff}`;
    els.bottomMaterial.classList.add('positive');
  } else {
    els.bottomMaterial.textContent = '';
    els.bottomMaterial.classList.remove('positive');
  }
  if (playerDiff < 0) {
    els.topMaterial.textContent = `+${-playerDiff}`;
    els.topMaterial.classList.add('positive');
  } else {
    els.topMaterial.textContent = '';
    els.topMaterial.classList.remove('positive');
  }
}

function renderMoves() {
  const hist = state.chess.history({ verbose: true });
  const hasMoves = hist.length > 0;
  els.movesEmpty.style.display = hasMoves ? 'none' : '';
  els.movesList.classList.toggle('has-moves', hasMoves);
  if (!hasMoves) {
    els.movesList.innerHTML = '';
    return;
  }
  const rows = [];
  for (let i = 0; i < hist.length; i += 2) {
    const white = hist[i];
    const black = hist[i + 1];
    const num = Math.floor(i / 2) + 1;
    const wLatest = i === hist.length - 1 ? ' latest' : '';
    const bLatest = i + 1 === hist.length - 1 ? ' latest' : '';
    rows.push(
      `<li class="move-row"><span class="num">${num}.</span>` +
        `<span class="san${wLatest}">${white.san}</span>` +
        `<span class="san${black ? bLatest : ' empty'}">${black ? black.san : ''}</span></li>`
    );
  }
  els.movesList.innerHTML = rows.join('');
  els.movesScroll.scrollTop = els.movesScroll.scrollHeight;
}

function updateStatus() {
  const el = els.turnStatus;
  el.classList.remove('your', 'thinking', 'over');
  if (state.gameOver) {
    el.textContent = state.gameResult ? state.gameResult.title : 'Game over';
    el.classList.add('over');
  } else if (state.botThinking) {
    el.textContent = state.thinkDepth ? `Bot is thinking · depth ${state.thinkDepth}` : 'Bot is thinking…';
    el.classList.add('thinking');
  } else if (state.chess.turn() === state.playerColor) {
    el.textContent = state.chess.inCheck() ? 'Your turn · check!' : 'Your turn';
    el.classList.add('your');
  } else {
    el.textContent = "Bot's turn";
    el.classList.add('thinking');
  }

  const botActive =
    !state.gameOver && (state.botThinking || state.chess.turn() !== state.playerColor);
  const youActive = !state.gameOver && !state.botThinking && state.chess.turn() === state.playerColor;
  els.topCard.classList.toggle('active', botActive);
  els.bottomCard.classList.toggle('active', youActive);

  const playerCanAct =
    !state.gameOver && !state.botThinking && state.chess.turn() === state.playerColor && !state.promotion;
  els.board.classList.toggle('interactive', playerCanAct);
  els.board.style.cursor = playerCanAct ? 'pointer' : 'default';

  els.undoBtn.disabled =
    state.botThinking || !!state.promotion || !!state.dragging || !hasPlayerMove();
  els.hintBtn.disabled = !playerCanAct || !state.engineReady || state.hintBusy;
  els.resignBtn.disabled = state.gameOver || !!state.promotion;
  els.startBtn.disabled = false;
}

function syncGameOverOverlay() {
  const show = state.gameOver && state.gameResult && !state.overDismissed;
  els.gameOverOverlay.classList.toggle('hidden', !show);
  if (!show) return;
  const { title, subtitle, type } = state.gameResult;
  els.gameOverTitle.textContent = title;
  els.gameOverSubtitle.textContent = subtitle;
  els.resultIcon.className = `result-icon ${type}`;
  if (type === 'win') {
    const color = state.playerColor === 'w' ? 'w' : 'b';
    els.resultIcon.innerHTML = `<img src="assets/pieces/${color}K.svg" alt="">`;
  } else if (type === 'lose') {
    const botColor = state.playerColor === 'w' ? 'b' : 'w';
    els.resultIcon.innerHTML = `<img src="assets/pieces/${botColor}K.svg" alt="">`;
  } else {
    els.resultIcon.innerHTML = '<span>½</span>';
  }
}

function renderAll(anim = null) {
  renderPieces(anim);
  renderMarks();
  renderCards();
  renderMoves();
  updateStatus();
  syncGameOverOverlay();
}

function updateSetupUI() {
  const elo = state.setup.elo;
  const tier = tierFor(elo);
  els.eloSlider.value = String(elo);
  els.eloSlider.style.setProperty('--pct', `${((elo - MIN_ELO) / (MAX_ELO - MIN_ELO)) * 100}%`);
  els.eloValue.textContent = String(elo);
  els.tierName.textContent = tier.name;
  els.tierDesc.textContent = tier.desc;
  for (const btn of $$('button', els.sideSelect)) {
    btn.classList.toggle('active', btn.dataset.side === state.setup.side);
  }
}

function updateSoundUI() {
  els.soundBtn.classList.toggle('muted', !sound.enabled);
  els.soundBtn.setAttribute('aria-pressed', String(sound.enabled));
  els.soundBtn.setAttribute('aria-label', sound.enabled ? 'Sound on' : 'Sound off');
  els.soundBtn.title = sound.enabled ? 'Sound on' : 'Sound off';
}

function updateEnginePill() {
  els.enginePill.classList.remove('loading', 'ready', 'error');
  if (state.engineError) {
    els.enginePill.classList.add('error');
    els.enginePillText.textContent = 'Engine unavailable';
  } else if (state.engineReady) {
    els.enginePill.classList.add('ready');
    els.enginePillText.textContent = 'Engine ready';
  } else {
    els.enginePill.classList.add('loading');
    els.enginePillText.textContent = 'Loading engine…';
  }
}

/* ---------------- Game flow ---------------- */
function startNewGame(opts = {}) {
  state.botToken += 1;
  state.hintToken += 1;
  engine.stop();

  if (opts.elo !== undefined) state.setup.elo = clamp(Math.round(opts.elo / 50) * 50, MIN_ELO, MAX_ELO);
  if (opts.side !== undefined) state.setup.side = opts.side;
  savePersisted();

  const side = state.setup.side;
  let color;
  if (opts.fixedColor) color = opts.fixedColor;
  else if (side === 'random') color = Math.random() < 0.5 ? 'w' : 'b';
  else color = side === 'white' ? 'w' : 'b';

  state.botElo = state.setup.elo;
  state.playerColor = color;
  state.chess = new Chess();
  state.botThinking = false;
  state.gameOver = false;
  state.overDismissed = false;
  state.gameResult = null;
  state.selection = null;
  state.legalTargets = [];
  state.lastMove = null;
  state.hint = null;
  state.hintBusy = false;
  state.thinkDepth = 0;
  state.dragging = null;
  state.promotion = null;
  state.flipped = state.playerColor === 'b';

  hidePromotion();
  buildSquares();
  updateSetupUI();
  renderAll();
  if (!opts.silent) sound.play('start');

  if (state.playerColor === 'b') {
    // The computer plays White and moves first.
    scheduleBot();
  }
}

function checkGameEnd() {
  if (!state.chess.isGameOver()) return false;

  state.gameOver = true;
  state.botThinking = false;
  state.overDismissed = false;
  state.selection = null;
  state.legalTargets = [];
  state.hint = null;
  state.promotion = null;
  state.botToken += 1;
  state.hintToken += 1;
  engine.stop();

  let title;
  let subtitle;
  let type;
  if (state.chess.isCheckmate()) {
    const winner = state.chess.turn() === 'w' ? 'b' : 'w';
    if (winner === state.playerColor) {
      title = 'You won!';
      subtitle = 'by checkmate';
      type = 'win';
    } else {
      title = 'Computer wins';
      subtitle = 'by checkmate';
      type = 'lose';
    }
  } else {
    title = 'Draw';
    type = 'draw';
    if (state.chess.isStalemate()) subtitle = 'by stalemate';
    else if (state.chess.isThreefoldRepetition()) subtitle = 'by threefold repetition';
    else if (state.chess.isInsufficientMaterial()) subtitle = 'by insufficient material';
    else if (state.chess.isDrawByFiftyMoves()) subtitle = 'by fifty-move rule';
    else subtitle = 'by repetition';
  }
  state.gameResult = { title, subtitle, type };
  sound.play(type === 'win' ? 'win' : type === 'lose' ? 'lose' : 'draw');
  return true;
}

function commitMove(move, byBot = false) {
  let applied;
  try {
    applied = state.chess.move({
      from: move.from,
      to: move.to,
      ...(move.promotion ? { promotion: move.promotion } : {}),
    });
  } catch {
    applied = null;
  }
  if (!applied) return false;

  state.lastMove = { from: applied.from, to: applied.to };
  state.selection = null;
  state.legalTargets = [];
  state.hint = null;
  state.hintToken += 1;
  state.promotion = null;
  hidePromotion();
  if (byBot) state.botThinking = false;

  sound.play(applied.captured ? 'capture' : 'move');
  if (state.chess.inCheck() && !state.chess.isGameOver()) {
    window.setTimeout(() => {
      if (!state.gameOver) sound.play('check');
    }, 100);
  }

  const ended = checkGameEnd();
  renderAll({ animate: { from: applied.from, to: applied.to } });
  if (!ended && !byBot) scheduleBot();
  return true;
}

function selectSquare(sq) {
  const piece = state.chess.get(sq);
  if (!piece || piece.color !== state.chess.turn()) return false;
  state.selection = sq;
  state.legalTargets = state.chess.moves({ square: sq, verbose: true });
  renderMarks();
  updateStatus();
  return true;
}

function clearSelection() {
  state.selection = null;
  state.legalTargets = [];
}

function attemptPlayerMove(from, to, fromDrag = false) {
  let moves = [];
  try {
    moves = state.chess.moves({ square: from, verbose: true }).filter((m) => m.to === to);
  } catch {
    moves = [];
  }
  if (!moves.length) {
    sound.play('illegal');
    clearSelection();
    renderPieces();
    renderMarks();
    updateStatus();
    return;
  }
  if (moves.length > 1 || moves[0].promotion) {
    openPromotion(from, to, moves);
    return;
  }
  commitMove(moves[0], false);
}

function openPromotion(from, to, moves) {
  state.promotion = { from, to, moves };
  state.selection = null;
  state.legalTargets = [];
  state.dragging = null;
  renderPieces();
  renderMarks();
  updateStatus();
  const color = state.chess.turn();
  els.promotionOptions.innerHTML = ['q', 'r', 'b', 'n']
    .map(
      (type) =>
        `<button class="promo-btn" type="button" data-promo="${type}" aria-label="Promote to ${PIECE_NAMES[type]}" title="${PIECE_NAMES[type]}"><img src="assets/pieces/${color}${type.toUpperCase()}.svg" alt=""></button>`
    )
    .join('');
  els.promotion.classList.remove('hidden');
}

function hidePromotion() {
  els.promotion.classList.add('hidden');
}

function cancelPromotion() {
  if (!state.promotion) return;
  state.promotion = null;
  hidePromotion();
  renderPieces();
  renderMarks();
  updateStatus();
}

/** Random legal move, slightly preferring captures and checks (beginner mistakes). */
function pickWeightedRandomMove(legal, cfg = {}) {
  if (!legal.length) return null;
  const capBias = cfg.capBias || 1;
  const checkBias = cfg.checkBias || 1;
  const weights = legal.map(
    (m) => (m.captured ? capBias : 1) * (m.san.includes('+') || m.san.includes('#') ? checkBias : 1)
  );
  const total = weights.reduce((a, b) => a + b, 0);
  let x = Math.random() * total;
  for (let i = 0; i < legal.length; i++) {
    x -= weights[i];
    if (x <= 0) return legal[i];
  }
  return legal[legal.length - 1];
}

async function pickBotMove(fen, cfg, onInfo) {
  const probe = new Chess(fen);
  const legal = probe.moves({ verbose: true });
  if (!legal.length) return null;
  const legalMap = new Map(legal.map((m) => [uciOf(m), m]));

  if (cfg.mode === 'sampler') {
    // Decide on a random blunder before searching: the distribution is the
    // same, but weak levels skip engine work on the moves they give away.
    if (Math.random() < cfg.pRand) {
      return pickWeightedRandomMove(legal, cfg);
    }
    let res;
    try {
      res = await engine.analyse({
        fen,
        multiPV: cfg.multiPV,
        skill: 20,
        limitStrength: false,
        go: `depth ${cfg.depth}`,
        onInfo,
      });
    } catch {
      return pickWeightedRandomMove(legal, cfg);
    }
    if (res.cancelled) return undefined;
    const cands = res.candidates.filter((c) => c && legalMap.has(c.move));
    if (!cands.length) {
      return res.bestmove && legalMap.has(res.bestmove)
        ? legalMap.get(res.bestmove)
        : pickWeightedRandomMove(legal, cfg);
    }
    if (cands.length === 1) return legalMap.get(cands[0].move);

    const toCp = (c) => {
      if (c.type === 'mate') {
        return Math.sign(c.score) * (10000 - Math.min(Math.abs(c.score), 50) * 100);
      }
      return c.score;
    };
    const max = Math.max(...cands.map(toCp));
    const tempCp = Math.max(1, cfg.tempCp);
    const weights = cands.map((c) => Math.exp(Math.max(toCp(c) - max, -2400) / tempCp));
    const total = weights.reduce((a, b) => a + b, 0);
    let r = Math.random() * total;
    for (let i = 0; i < cands.length; i++) {
      r -= weights[i];
      if (r <= 0) return legalMap.get(cands[i].move);
    }
    return legalMap.get(cands[cands.length - 1].move);
  }

  // 1320+ Elo: genuine Stockfish UCI_Elo strength limiting + time budget.
  let res;
  try {
    res = await engine.analyse({
      fen,
      multiPV: 1,
      skill: 20,
      limitStrength: true,
      elo: cfg.elo,
      go: `movetime ${cfg.movetime}`,
      onInfo,
    });
  } catch {
    return pickWeightedRandomMove(legal, cfg);
  }
  if (res.cancelled) return undefined;
  if (res.bestmove && legalMap.has(res.bestmove)) return legalMap.get(res.bestmove);
  return pickWeightedRandomMove(legal, cfg);
}

function scheduleBot() {
  if (state.gameOver) return;
  state.botThinking = true;
  state.thinkDepth = 0;
  state.selection = null;
  state.legalTargets = [];
  state.hint = null;
  state.hintToken += 1;
  const token = ++state.botToken;
  renderMarks();
  updateStatus();
  runBotTurn(token);
}

async function runBotTurn(token) {
  const cfg = strengthConfig(state.botElo);
  const fen = state.chess.fen();
  const started = performance.now();
  let move = null;

  const onInfo = (info) => {
    if (token !== state.botToken || state.gameOver) return;
    if (info && info.depth && info.depth !== state.thinkDepth) {
      state.thinkDepth = info.depth;
      updateStatus();
    }
  };

  try {
    await engine.init();
    if (token !== state.botToken || state.gameOver) return;
    move = await pickBotMove(fen, cfg, onInfo);
  } catch {
    move = undefined;
  }
  if (token !== state.botToken || state.gameOver) return;

  const elapsed = performance.now() - started;
  if (elapsed < cfg.minThink) {
    await sleep(cfg.minThink - elapsed);
  }
  if (token !== state.botToken || state.gameOver) return;

  const legal = state.chess.moves({ verbose: true });
  if (!legal.length) return;
  const legalMap = new Map(legal.map((m) => [uciOf(m), m]));
  let chosen = move ? legalMap.get(uciOf(move)) : null;
  if (!chosen) chosen = legal[Math.floor(Math.random() * legal.length)];

  state.botThinking = false;
  commitMove(chosen, true);
}

function undoMove() {
  if (state.botThinking || state.promotion || state.dragging) return;
  if (!hasPlayerMove()) return;

  state.botToken += 1;
  state.hintToken += 1;
  state.hintBusy = false;
  engine.stop();
  state.botThinking = false;
  state.gameOver = false;
  state.overDismissed = false;
  state.gameResult = null;
  state.selection = null;
  state.legalTargets = [];
  state.hint = null;
  state.promotion = null;
  state.thinkDepth = 0;
  hidePromotion();

  try {
    do {
      const undone = state.chess.undo();
      if (!undone) break;
    } while (state.chess.turn() !== state.playerColor && state.chess.history().length > 0);
  } catch {
    /* ignore */
  }

  const hist = state.chess.history({ verbose: true });
  state.lastMove = hist.length
    ? { from: hist[hist.length - 1].from, to: hist[hist.length - 1].to }
    : null;
  renderAll();
  sound.play('ui');
}

function doResign() {
  if (state.gameOver) return;
  state.botToken += 1;
  state.hintToken += 1;
  state.hintBusy = false;
  engine.stop();
  state.botThinking = false;
  state.selection = null;
  state.legalTargets = [];
  state.hint = null;
  state.promotion = null;
  state.dragging = null;
  hidePromotion();
  state.gameOver = true;
  state.overDismissed = false;
  state.gameResult = { title: 'You resigned', subtitle: 'Computer wins by resignation', type: 'lose' };
  renderAll();
  sound.play('lose');
}

async function requestHint() {
  if (
    state.gameOver ||
    state.botThinking ||
    state.hintBusy ||
    state.promotion ||
    state.chess.turn() !== state.playerColor ||
    !state.engineReady
  ) {
    return;
  }
  state.hintBusy = true;
  const token = ++state.hintToken;
  updateStatus();
  const fen = state.chess.fen();
  const probe = new Chess(fen);
  const legalMap = new Map(probe.moves({ verbose: true }).map((m) => [uciOf(m), m]));
  let res = null;
  try {
    res = await engine.analyse({
      fen,
      multiPV: 1,
      skill: 20,
      limitStrength: false,
      go: 'movetime 350',
    });
  } catch {
    res = null;
  }
  state.hintBusy = false;
  if (
    token !== state.hintToken ||
    state.gameOver ||
    state.botThinking ||
    state.chess.turn() !== state.playerColor ||
    state.chess.fen() !== fen
  ) {
    updateStatus();
    return;
  }
  const suggestion = res && res.bestmove ? legalMap.get(res.bestmove) : null;
  if (suggestion) {
    state.hint = { from: suggestion.from, to: suggestion.to, san: suggestion.san };
    state.selection = null;
    state.legalTargets = [];
    renderMarks();
    updateStatus();
    showToast(`Hint: ${suggestion.san}`);
  } else {
    showToast('Hint is not available right now');
    updateStatus();
  }
}

function flipBoard() {
  state.flipped = !state.flipped;
  buildSquares();
  renderAll();
  sound.play('ui');
}

/* ---------------- Pointer & board interactions ---------------- */
function onBoardPointerDown(e) {
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  if (state.promotion) return;
  const sq = squareFromPoint(e.clientX, e.clientY);
  if (!sq) return;

  const playerCanAct =
    !state.gameOver && !state.botThinking && state.chess.turn() === state.playerColor;
  if (!playerCanAct) return;

  const piece = state.chess.get(sq);

  if (state.selection) {
    const targets = state.legalTargets.filter((m) => m.to === sq);
    if (targets.length && sq !== state.selection) {
      e.preventDefault();
      attemptPlayerMove(state.selection, sq);
      return;
    }
  }

  if (piece && piece.color === state.playerColor) {
    e.preventDefault();
    const wasSelected = state.selection === sq;
    selectSquare(sq);
    const pieceEl = els.pieces.querySelector(`.piece[data-square="${sq}"]`);
    state.dragging = {
      from: sq,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      moved: false,
      wasSelected,
      el: pieceEl,
    };
    try {
      els.board.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    return;
  }

  if (state.selection) {
    clearSelection();
    renderMarks();
    updateStatus();
  }
}

function onBoardPointerMove(e) {
  const d = state.dragging;
  if (!d || e.pointerId !== d.pointerId) return;
  const dx = e.clientX - d.startX;
  const dy = e.clientY - d.startY;
  if (!d.moved && Math.hypot(dx, dy) > 5) {
    d.moved = true;
    if (d.el) {
      d.el.classList.add('dragging');
      d.el.style.transition = 'none';
    }
  }
  if (d.moved && d.el) {
    const rect = els.board.getBoundingClientRect();
    const size = rect.width / 8;
    const x = e.clientX - rect.left - size / 2;
    const y = e.clientY - rect.top - size / 2;
    d.el.style.transform = `translate(${x}px, ${y}px)`;
  }
}

function onBoardPointerUp(e) {
  const d = state.dragging;
  if (!d || e.pointerId !== d.pointerId) return;
  state.dragging = null;
  try {
    els.board.releasePointerCapture(e.pointerId);
  } catch {
    /* ignore */
  }
  if (!d.moved) {
    if (d.wasSelected) {
      clearSelection();
      renderMarks();
      updateStatus();
    }
    return;
  }
  const target = squareFromPoint(e.clientX, e.clientY);
  if (target && target !== d.from) {
    attemptPlayerMove(d.from, target, true);
  } else {
    clearSelection();
    renderPieces();
    renderMarks();
    updateStatus();
  }
}

function onBoardPointerCancel(e) {
  if (!state.dragging || e.pointerId !== state.dragging.pointerId) return;
  state.dragging = null;
  renderPieces();
  renderMarks();
  updateStatus();
}

/* ---------------- Event bindings ---------------- */
els.board.addEventListener('pointerdown', onBoardPointerDown);
els.board.addEventListener('pointermove', onBoardPointerMove);
els.board.addEventListener('pointerup', onBoardPointerUp);
els.board.addEventListener('pointercancel', onBoardPointerCancel);
els.board.addEventListener('contextmenu', (e) => e.preventDefault());

els.eloSlider.addEventListener('input', () => {
  const val = clamp(Number(els.eloSlider.value) || 800, MIN_ELO, MAX_ELO);
  state.setup.elo = Math.round(val / 50) * 50;
  updateSetupUI();
  savePersisted();
});

els.sideSelect.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-side]');
  if (!btn) return;
  state.setup.side = btn.dataset.side;
  updateSetupUI();
  savePersisted();
  sound.play('ui');
});

els.startBtn.addEventListener('click', () => {
  startNewGame();
  if (window.innerWidth < 1020) {
    els.boardFrame.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
});

els.newGameQuickBtn.addEventListener('click', () => {
  startNewGame();
  sound.play('ui');
});

els.undoBtn.addEventListener('click', undoMove);
els.hintBtn.addEventListener('click', requestHint);
els.flipBtn.addEventListener('click', flipBoard);

els.resignBtn.addEventListener('click', () => {
  if (state.gameOver) return;
  els.resignDialog.showModal();
});

els.confirmResignBtn.addEventListener('click', () => {
  els.resignDialog.close();
  doResign();
});

els.rematchBtn.addEventListener('click', () => {
  startNewGame({
    elo: state.botElo,
    side: state.playerColor === 'w' ? 'white' : 'black',
  });
});

els.viewBoardBtn.addEventListener('click', () => {
  state.overDismissed = true;
  syncGameOverOverlay();
  sound.play('ui');
});

els.overNewGameBtn.addEventListener('click', () => {
  state.overDismissed = true;
  syncGameOverOverlay();
  const panel = $('.setup-panel');
  if (panel) {
    panel.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
  window.setTimeout(() => {
    try {
      els.eloSlider.focus({ preventScroll: true });
    } catch {
      /* ignore */
    }
  }, 150);
});

els.soundBtn.addEventListener('click', () => {
  sound.enabled = !sound.enabled;
  updateSoundUI();
  savePersisted();
  if (sound.enabled) sound.play('ui');
});

els.howBtn.addEventListener('click', () => {
  els.howDialog.showModal();
});

els.promotionOptions.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-promo]');
  if (!btn || !state.promotion) return;
  const promo = state.promotion;
  const chosen = promo.moves.find((m) => m.promotion === btn.dataset.promo);
  state.promotion = null;
  hidePromotion();
  if (chosen) commitMove(chosen, false);
});

els.promotion.addEventListener('pointerdown', (e) => {
  if (e.target === els.promotion) {
    e.preventDefault();
    cancelPromotion();
  }
});

document.addEventListener('click', (e) => {
  const closer = e.target.closest('[data-close-dialog]');
  if (closer) {
    const dialog = closer.closest('dialog');
    if (dialog) dialog.close();
    return;
  }
  if (e.target instanceof HTMLDialogElement) {
    const rect = e.target.getBoundingClientRect();
    const inside =
      e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom;
    if (!inside) e.target.close();
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && state.promotion) {
    cancelPromotion();
  }
});

/* ---------------- Initialization ---------------- */
function init() {
  updateSetupUI();
  updateSoundUI();
  updateEnginePill();

  engine
    .init()
    .then(() => {
      state.engineReady = true;
      state.engineError = null;
      updateEnginePill();
      updateStatus();
    })
    .catch((err) => {
      state.engineReady = false;
      state.engineError = err;
      updateEnginePill();
      updateStatus();
      showToast('Engine failed to load — using basic legal moves', 3200);
    });

  startNewGame({ silent: true });
}

init();

if (new URLSearchParams(location.search).has('debug')) {
  window.__chess = {
    state,
    engine,
    sound,
    startNewGame,
    flipBoard,
    undoMove,
    requestHint,
    commitMove,
    doResign,
    pickBotMove,
    strengthConfig,
    setPosition(fen) {
      state.botToken++;
      engine.stop();
      state.chess.load(fen);
      state.lastMove = null;
      state.hint = null;
      state.gameOver = false;
      state.overDismissed = false;
      state.gameResult = null;
      state.selection = null;
      state.legalTargets = [];
      state.dragging = null;
      state.promotion = null;
      state.botThinking = false;
      hidePromotion();
      renderAll();
    },
  };
}
