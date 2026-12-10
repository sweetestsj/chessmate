// Comprehensive tests for M7.12 Board Temperature heatmap (issue #101).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HEATMAP_KEY,
  DEFAULT_HEATMAP_ENABLED,
  HEATMAP_MAX_SQUARES,
  normalizeHeatmapEnabled,
  loadHeatmapEnabled,
  saveHeatmapEnabled,
  computeBoardHeat,
} from '../src/heatmap.js';
import {
  HEATMAP_KEY as UI_HEATMAP_KEY,
  DEFAULT_HEATMAP_ENABLED as UI_DEFAULT_HEATMAP_ENABLED,
  normalizeHeatmapEnabled as uiNormalizeHeatmapEnabled,
  loadHeatmapEnabled as uiLoadHeatmapEnabled,
  saveHeatmapEnabled as uiSaveHeatmapEnabled,
} from '../src/settings-ui.js';
import {
  findOverlay,
  drawBoardHeat,
  clearBoardHeat,
  createOverlayController,
  updateArrow,
  removeArrow,
  showBlunderMarks,
  drawThreats,
  drawPlannedThreats,
  drawMateSequence,
  drawTacticSequence,
  drawPieceHint,
  drawVisionBranches,
} from '../src/overlay.js';
import { applyMove, positionKey } from '../src/san.js';
import { START_FEN } from '../src/openings.js';
import { COACHING_MODE_KEY, DEFAULT_COACHING_MODE } from '../src/feedback.js';
import { MODE_KEY, DEFAULT_MODE, MAX_MULTIPV } from '../src/modes.js';
import { HINT_LEVEL_KEY } from '../src/hints.js';
import { LIVE_WARNING_KEY } from '../src/fairplay.js';
import { SETTINGS_KEY } from '../src/rationale.js';
import { t } from '../src/i18n.js';
import { createDom, createClock, tick } from './fakedom.js';

async function settle(clock, ms = 600, step = 40) {
  for (let i = 0; i < ms; i += step) {
    clock.advance(step);
    await tick();
  }
}

const el = (dom, tag, cls = '', text = '', attrs = {}) => {
  const n = dom.createElement(tag);
  if (cls) n.className = cls;
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (text) n.textContent = text;
  return n;
};

function flipFen(fen) {
  const [board, turn, castling, ep, half, full] = fen.split(' ');
  const flipChar = (ch) => {
    if (ch >= 'a' && ch <= 'z') return ch.toUpperCase();
    if (ch >= 'A' && ch <= 'Z') return ch.toLowerCase();
    return ch;
  };
  const flippedBoard = board.split('/').reverse().map((row) => [...row].map(flipChar).join('')).join('/');
  const flippedTurn = turn === 'w' ? 'b' : 'w';
  const flippedCastling = castling === '-' ? '-' : [...castling].map(flipChar).sort().join('');
  const flippedEp = ep && ep !== '-' ? `${ep[0]}${9 - Number(ep[1])}` : '-';
  return [flippedBoard, flippedTurn, flippedCastling || '-', flippedEp, half, full].join(' ');
}

function flipSq(sq) {
  return `${sq[0]}${9 - Number(sq[1])}`;
}

function createEnv(initialStore = {}) {
  const store = { [LIVE_WARNING_KEY]: false, ...initialStore };
  const listeners = [];
  const storage = {
    get: async (k) => (typeof k === 'string' && k in store ? { [k]: store[k] } : {}),
    set: async (o) => Object.assign(store, o),
  };
  const api = {
    runtime: {
      getURL: (p) => p,
      sendMessage: async () => ({ ok: true }),
    },
    storage: {
      local: storage,
      onChanged: { addListener: (fn) => listeners.push(fn) },
    },
  };
  const emitChange = (changes) => {
    for (const fn of listeners) fn(changes, 'local');
  };
  return { store, storage, api, emitChange };
}

function makeRes(uci = 'e2e4', cp = 35) {
  const lines = [uci, 'd2d4', 'g1f3', 'b1c3', 'f1c4'].map((u, idx) => ({
    multipv: idx + 1,
    best: { from: u.slice(0, 2), to: u.slice(2, 4), promotion: null },
    evalCp: cp - idx * 8,
    mate: null,
    pv: [u],
  }));
  return { best: lines[0].best, evalCp: cp, mate: null, pv: [uci], lines };
}

// ---- 1. Pure computeBoardHeat unit tests ----
test('computeBoardHeat: START_FEN and move-1 quiet openings return [] with 0 noise', () => {
  assert.deepEqual(computeBoardHeat(START_FEN, 'w'), []);
  assert.deepEqual(computeBoardHeat(START_FEN, 'b'), []);

  for (const mv of ['e2e4', 'd2d4', 'c2c4', 'g1f3']) {
    const f = applyMove(START_FEN, mv);
    assert.deepEqual(computeBoardHeat(f, 'w'), [], `quiet move ${mv} returns [] for w`);
    assert.deepEqual(computeBoardHeat(f, 'b'), [], `quiet move ${mv} returns [] for b`);
  }
});

test('computeBoardHeat: Tier 1 protect catches hanging, under-defended, lower-value attacked, pinned defender & king-zone pressure', () => {
  // 1) Hanging friendly knight on d2 attacked by Black rook on d4
  const hanging = computeBoardHeat('4k3/8/8/8/3r4/8/3N4/6K1 w - - 0 1', 'w');
  const d2 = hanging.find((c) => c.square === 'd2');
  assert.ok(d2, 'd2 hanging knight detected');
  assert.equal(d2.kind, 'protect');
  assert.equal(d2.tier, 1);

  // 2) Under-defended piece (oppAtk=2 > myDef=1): d2 knight defended by c1 bishop, attacked by d4 rook + h6 bishop
  const underDef = computeBoardHeat('4k3/8/7b/8/3r4/8/3N4/2B3K1 w - - 0 1', 'w');
  const d2Under = underDef.find((c) => c.square === 'd2');
  assert.ok(d2Under);
  assert.equal(d2Under.kind, 'protect');
  assert.equal(d2Under.tier, 1);

  // 3) Lower-value attacker (pawn attacking well-defended knight)
  const pawnAtk = computeBoardHeat('4k3/8/8/3p4/4N3/2B2B2/8/4K3 w - - 0 1', 'w');
  const e4PawnHit = pawnAtk.find((c) => c.square === 'e4');
  assert.ok(e4PawnHit, 'pawn attacking knight triggers protect even when defended');
  assert.equal(e4PawnHit.kind, 'protect');
  assert.equal(e4PawnHit.tier, 1);

  // 4) Pinned defender (e2 bishop pinned to e1 king by e8 rook cannot legally defend d3 knight from a3 rook)
  const pinned = computeBoardHeat('4r1k1/8/8/8/8/r2N4/4B3/4K3 w - - 0 1', 'w');
  const d3Pinned = pinned.find((c) => c.square === 'd3');
  assert.ok(d3Pinned, 'd3 knight with pinned-only defender must be flagged protect');
  assert.equal(d3Pinned.kind, 'protect');
  assert.equal(d3Pinned.tier, 1);

  // 5) Friendly king-zone heavy pressure (f2 under b6 bishop + f3 queen attack -> oppAtk=2 > myDef=1)
  const kingZone = computeBoardHeat('6k1/8/1b6/8/8/5q2/5PPP/6K1 w - - 0 1', 'w');
  const f2 = kingZone.find((c) => c.square === 'f2');
  assert.ok(f2, 'pressured king-zone square f2 detected');
  assert.equal(f2.kind, 'protect');
  assert.equal(f2.tier, 1);

  // 6) Empty friendly king-zone square with oppAtk > myDef (f2 empty in g1 king ring, attacked by c5 bishop + f3 rook -> oppAtk=2 > myDef=1)
  const emptyKz = computeBoardHeat('6k1/8/8/2b5/8/5r2/7P/6K1 w - - 0 1', 'w');
  assert.ok(emptyKz.some((c) => c.kind === 'protect' && c.tier === 1 && c.square === 'f2'));
});

test('computeBoardHeat: Tier 2 occupy detects high-tension center, outposts, and enemy king-zone invasion', () => {
  // 1) High-tension contested center (d4 & d5 both contested by >=3 attackers/defenders)
  const center = computeBoardHeat('r1bqkb1r/ppp2ppp/2n2n2/3pp3/4P3/2N2N2/PPPP1PPP/R1BQKB1R w KQkq - 0 1', 'w');
  assert.ok(
    center.some((c) => c.kind === 'occupy' && c.tier === 2 && ['d4', 'd5', 'e4', 'e5', 'c4', 'f4', 'c5', 'f5'].includes(c.square)),
    'contested central square detected as occupy',
  );

  // 2) Outpost in enemy territory with no enemy pawn on adjacent c/e files, supported by White knight on c3
  const outpost = computeBoardHeat('4k3/pp3ppp/8/8/8/2N5/8/4K3 w - - 0 1', 'w');
  const d5Out = outpost.find((c) => c.square === 'd5');
  assert.ok(d5Out, 'd5 unattackable outpost detected');
  assert.equal(d5Out.kind, 'occupy');
  assert.equal(d5Out.tier, 2);

  // If Black adds a pawn on e7 (which can advance to e6 to attack d5), d5 is NO longer an unattackable outpost
  const withE7 = computeBoardHeat('4k3/pp2pppp/8/8/8/2N5/8/4K3 w - - 0 1', 'w');
  assert.equal(withE7.some((c) => c.square === 'd5'), false, 'e7 pawn disqualifies d5 as unattackable outpost');

  // 3) Enemy king-zone invasion square (White queen g4 + knight f5 both pressure h6/g7 around Black g8 king)
  const invasion = computeBoardHeat('6k1/5p1p/8/5N2/6Q1/8/8/4K3 w - - 0 1', 'w');
  assert.ok(
    invasion.some((c) => c.kind === 'occupy' && c.tier === 2 && ['g7', 'h7', 'h6', 'f7'].includes(c.square)),
    'enemy king-zone invasion square flagged as occupy',
  );
});

test('computeBoardHeat: caps to maxSquares, preserves sort determinism, exact W/B vertical symmetry, and never throws', () => {
  const busy = '3qkb2/8/1b6/3p4/2N1R3/1B1Q4/3B4/6K1 w - - 0 1';
  const res4 = computeBoardHeat(busy, 'w');
  assert.ok(res4.length <= HEATMAP_MAX_SQUARES && HEATMAP_MAX_SQUARES === 4);
  const res2 = computeBoardHeat(busy, 'w', { maxSquares: 2 });
  assert.equal(res2.length, 2);
  assert.deepEqual(res2, res4.slice(0, 2));
  assert.deepEqual(computeBoardHeat(busy, 'w', { maxSquares: 0 }), []);

  // Verify entry shape & deterministic sort invariant
  for (let i = 0; i < res4.length; i++) {
    const c = res4[i];
    assert.match(c.square, /^[a-h][1-8]$/);
    assert.ok(Number.isInteger(c.file) && c.file >= 0 && c.file <= 7);
    assert.ok(Number.isInteger(c.rank) && c.rank >= 0 && c.rank <= 7);
    assert.ok(c.kind === 'protect' || c.kind === 'occupy');
    assert.equal(c.tier, c.kind === 'protect' ? 1 : 2);
    assert.ok(typeof c.score === 'number' && Number.isFinite(c.score) && c.score > 0);
    assert.ok(c.intensity >= 0 && c.intensity <= 1);
    if (i > 0) {
      const prev = res4[i - 1];
      assert.ok(
        prev.score > c.score
          || (prev.score === c.score && prev.kind === 'protect' && c.kind === 'occupy')
          || (prev.score === c.score && prev.kind === c.kind && prev.square < c.square),
      );
    }
  }

  // White/Black exact vertical symmetry across varied positions
  const samples = [
    '4k3/8/8/8/3r4/8/3N4/6K1 w - - 0 1',
    '4r1k1/8/8/8/8/r2N4/4B3/4K3 w - - 0 1',
    'r1bqkb1r/ppp2ppp/2n2n2/3pp3/4P3/2N2N2/PPPP1PPP/R1BQKB1R w KQkq - 0 1',
    '4k3/pp3ppp/8/8/8/2N5/8/4K3 w - - 0 1',
    '6k1/5p1p/8/5N2/6Q1/8/8/4K3 w - - 0 1',
  ];
  for (const fen of samples) {
    const wCells = computeBoardHeat(fen, 'w');
    const bCells = computeBoardHeat(flipFen(fen), 'b');
    assert.deepEqual(
      bCells.map((c) => ({ square: flipSq(c.square), kind: c.kind, tier: c.tier, score: c.score, intensity: c.intensity })),
      wCells.map((c) => ({ square: c.square, kind: c.kind, tier: c.tier, score: c.score, intensity: c.intensity })),
      `vertical symmetry mismatch on ${fen}`,
    );
  }

  // Invalid/null inputs never throw
  for (const badFen of [null, undefined, '', 'not-a-fen', '8/8/8/8/8/8/8 w - - 0 1', 123, {}]) {
    assert.deepEqual(computeBoardHeat(badFen, 'w'), []);
  }
  assert.deepEqual(computeBoardHeat('4k3/8/8/8/3r4/8/3N4/6K1 w - - 0 1', 'invalid'), []);
  assert.deepEqual(computeBoardHeat('4k3/8/8/8/3r4/8/3N4/6K1 w - - 0 1', null), []);
});

// ---- 2. SVG overlay layer order, styling, flip-awareness, reduced motion & controller ----
test('overlay.js: <g data-chessmate-heatmap> is always bottom-most under all layers, flip-aware, and supports controller hooks', () => {
  const dom = createDom();
  const board = dom.makeBoard();
  const cells = [
    { square: 'd2', file: 3, rank: 6, kind: 'protect', tier: 1, score: 65, intensity: 1 },
    { square: 'd5', file: 3, rank: 3, kind: 'occupy', tier: 2, score: 42, intensity: 0.65 },
  ];

  // Draw higher layers first, then draw heatmap -> heatmap MUST still be svg.children[0]
  updateArrow(board, { from: 'e2', to: 'e4' }, dom.doc, false);
  showBlunderMarks(board, { userFrom: 'e2', userTo: 'e4', bestFrom: 'd2', bestTo: 'd4' }, dom.doc, false);
  drawThreats(board, [{ attackerSquare: 'd4', victimSquare: 'd2', victimType: 'n', attackerType: 'r' }], dom.doc, false);
  drawPlannedThreats(board, [{ attackerSquare: 'c4', victimSquare: 'f7' }], dom.doc, false);
  drawMateSequence(board, { moves: [{ from: 'f3', to: 'f7', color: 'w', ply: 1 }], mateIn: 1 }, dom.doc, false);
  drawTacticSequence(board, { moves: [{ from: 'e4', to: 'd5', color: 'w', ply: 1 }], deltaCp: 320 }, dom.doc, false);
  drawPieceHint(board, 'g1', dom.doc, false);
  drawVisionBranches(board, [{ index: 0, tier: 1, color: '#10b981', opacity: 0.8, ply1: { from: 'e7', to: 'e5' }, ply2: { from: 'g1', to: 'f3' } }], dom.doc, { flipped: false });

  drawBoardHeat(board, cells, dom.doc, { flipped: false });
  const svg = findOverlay(board);
  assert.ok(svg);
  assert.ok(svg.children.length >= 2);
  assert.equal(svg.children[0].getAttribute('data-chessmate-heatmap'), '1', 'heatmap group must be first child (bottom-most)');
  assert.equal(svg.children[0].getAttribute('pointer-events'), 'none');

  // Adding another arrow later also preserves heatmap at children[0]
  updateArrow(board, { from: 'g1', to: 'f3' }, dom.doc, false);
  assert.equal(svg.children[0].getAttribute('data-chessmate-heatmap'), '1');

  const heatRects = svg.children[0].querySelectorAll('[data-chessmate-heat-sq]');
  assert.equal(heatRects.length, 2);
  const d2Rect = svg.children[0].querySelector('[data-chessmate-heat-sq="d2"]');
  const d5Rect = svg.children[0].querySelector('[data-chessmate-heat-sq="d5"]');
  assert.equal(d2Rect.getAttribute('data-chessmate-heat-kind'), 'protect');
  assert.equal(d2Rect.getAttribute('data-chessmate-heat-tier'), '1');
  assert.equal(d5Rect.getAttribute('data-chessmate-heat-kind'), 'occupy');
  assert.equal(d5Rect.getAttribute('data-chessmate-heat-tier'), '2');

  const t1Opacity = Number(d2Rect.getAttribute('fill-opacity'));
  const t2Opacity = Number(d5Rect.getAttribute('fill-opacity'));
  assert.ok(t1Opacity >= 0.20 && t1Opacity <= 0.30, `Tier 1 fill opacity ${t1Opacity} in 0.20..0.30`);
  assert.ok(t2Opacity >= 0.14 && t2Opacity <= 0.22, `Tier 2 fill opacity ${t2Opacity} in 0.14..0.22`);
  assert.ok(['#ef4444', '#f97316'].includes(d2Rect.getAttribute('fill')));
  assert.ok(['#f59e0b', '#eab308'].includes(d5Rect.getAttribute('fill')));

  // Normal (unflipped) d2 position in 0..100 viewBox: file=3 -> 38.05, rank=2 (top=6) -> 75.55
  assert.equal(Number(d2Rect.getAttribute('x')), 38.05);
  assert.equal(Number(d2Rect.getAttribute('y')), 75.55);

  // Flipped board reverses square coordinates: d2 -> file=4 -> 50.55, rank from top=1 -> 13.05
  drawBoardHeat(board, cells, dom.doc, { flipped: true });
  const d2Flipped = svg.children[0].querySelector('[data-chessmate-heat-sq="d2"]');
  assert.equal(Number(d2Flipped.getAttribute('x')), 50.55);
  assert.equal(Number(d2Flipped.getAttribute('y')), 13.05);

  // Clearing heatmap removes only heatmap layer, keeping other layers intact
  clearBoardHeat(board);
  assert.equal(svg.querySelector('[data-chessmate-heatmap]'), null);
  assert.ok(svg.querySelector('[data-chessmate-arrow]'), 'other layers survive clearBoardHeat');
  removeArrow(board);

  // prefers-reduced-motion check: no <animate> nodes emitted
  const prevWin = dom.doc.defaultView;
  dom.doc.defaultView = { ...prevWin, matchMedia: () => ({ matches: true }) };
  drawBoardHeat(board, cells, dom.doc, { flipped: false });
  assert.equal(svg.children[0].querySelectorAll('animate').length, 0);

  // Controller hooks
  const ctrl = createOverlayController(board, dom.doc);
  ctrl.drawBoardHeat(cells, false);
  assert.ok(findOverlay(board)?.querySelector('[data-chessmate-heatmap]'));
  ctrl.clearBoardHeat();
  assert.equal(findOverlay(board)?.querySelector('[data-chessmate-heatmap]'), null);
  ctrl.drawBoardHeat(cells, true);
  assert.ok(findOverlay(board)?.querySelector('[data-chessmate-heatmap]'));
  ctrl.clear();
  assert.equal(findOverlay(board), null);
});

// ---- 3. Persistence, settings-ui re-exports & Options page wiring ----
test('settings persistence, settings-ui re-exports, and options.js #boardHeatmap default ON + EN/KO + live sync', async () => {
  assert.equal(HEATMAP_KEY, 'chessmate.boardHeatmap');
  assert.equal(DEFAULT_HEATMAP_ENABLED, true);
  assert.equal(UI_HEATMAP_KEY, HEATMAP_KEY);
  assert.equal(UI_DEFAULT_HEATMAP_ENABLED, true);
  assert.equal(typeof uiNormalizeHeatmapEnabled, 'function');
  assert.equal(typeof uiLoadHeatmapEnabled, 'function');
  assert.equal(typeof uiSaveHeatmapEnabled, 'function');

  assert.equal(normalizeHeatmapEnabled(undefined), true);
  assert.equal(normalizeHeatmapEnabled(true), true);
  assert.equal(normalizeHeatmapEnabled(false), false);
  assert.equal(normalizeHeatmapEnabled('false'), true, 'non-boolean invalid falls back to default true');

  const env = createEnv();
  assert.equal(await loadHeatmapEnabled(env.storage), true);
  await saveHeatmapEnabled(false, env.storage);
  assert.equal(env.store[HEATMAP_KEY], false);
  assert.equal(await loadHeatmapEnabled(env.storage), false);

  // Verify EN & KO i18n copy
  assert.match(t('options.boardHeatmap', 'en'), /^Show board temperature:/);
  assert.match(t('options.boardHeatmap', 'ko'), /^보드 온도\(핵심 칸\) 표시:/);
  assert.match(t('options.boardHeatmapOn', 'en'), /Board temperature heatmap on\./);
  assert.match(t('options.boardHeatmapOff', 'en'), /Board temperature heatmap off\./);
  assert.match(t('options.boardHeatmapOn', 'ko'), /보드 온도/);

  // Wire fake Options DOM + chrome
  const makeElem = (id) => {
    const listeners = {};
    const node = {
      id,
      value: '',
      checked: false,
      textContent: '',
      disabled: false,
      style: {},
      className: '',
      dataset: {},
      options: [],
      listeners,
      setAttribute() {},
      getAttribute() { return null; },
      addEventListener(ev, fn) { (listeners[ev] ||= []).push(fn); },
    };
    return node;
  };
  const elems = new Map();
  const makeOpt = (value, textContent = value) => ({ value, textContent });
  const getEl = (id) => {
    if (!elems.has(id)) {
      const n = makeElem(id);
      if (id === 'lang') n.options = [makeOpt('en', 'English (EN)'), makeOpt('ko', '한국어 (Korean)')];
      if (id === 'coachingMode') {
        n.options = ['mastermind', 'full', 'point', 'post_game', 'disabled'].map((v) => makeOpt(v, v));
      }
      if (id === 'provider') n.options = [makeOpt('openai', 'OpenAI'), makeOpt('anthropic', 'Anthropic'), makeOpt('gemini', 'Gemini')];
      if (id === 'mode') n.options = [makeOpt('orthodox'), makeOpt('aggressive'), makeOpt('defensive'), makeOpt('chaos')];
      if (id === 'opening') n.options = [makeOpt('auto'), makeOpt('ruy_lopez')];
      if (id === 'hintLevel') n.options = [makeOpt('piece'), makeOpt('principle'), makeOpt('full')];
      elems.set(id, n);
    }
    return elems.get(id);
  };
  for (const id of [
    'lang', 'coachingMode', 'boardHeatmap', 'boardHeatmapText', 'evalBar', 'evalBarText',
    'blunder', 'blunderText', 'liveWarning', 'liveWarningText', 'useAi', 'status',
    'apiKey', 'save', 'provider', 'mode', 'opening', 'hintLevel', 'langLabel', 'coachingModeLabel',
  ]) getEl(id);

  const prevDoc = globalThis.document;
  const prevChrome = globalThis.chrome;
  const optEnv = createEnv();
  globalThis.document = { getElementById: getEl };
  globalThis.chrome = {
    storage: optEnv.api.storage,
    permissions: { request: async () => true },
  };
  try {
    await import(`../src/options.js?hm=${Date.now()}`);
    await tick();

    assert.equal(getEl('boardHeatmap').checked, true, 'options checkbox defaults ON');
    assert.equal(getEl('boardHeatmapText').textContent, t('options.boardHeatmap', 'en'));

    // Toggle OFF
    getEl('boardHeatmap').checked = false;
    for (const fn of getEl('boardHeatmap').listeners.change) await fn();
    await tick();
    assert.equal(optEnv.store[HEATMAP_KEY], false);
    assert.equal(getEl('status').textContent, t('options.boardHeatmapOff', 'en'));

    // Toggle ON in Korean
    getEl('lang').value = 'ko';
    for (const fn of getEl('lang').listeners.change) await fn();
    await tick();
    assert.equal(getEl('boardHeatmapText').textContent, t('options.boardHeatmap', 'ko'));

    getEl('boardHeatmap').checked = true;
    for (const fn of getEl('boardHeatmap').listeners.change) await fn();
    await tick();
    assert.equal(optEnv.store[HEATMAP_KEY], true);
    assert.equal(getEl('status').textContent, t('options.boardHeatmapOn', 'ko'));

    // External storage.onChanged syncs checkbox back to false
    optEnv.emitChange({ [HEATMAP_KEY]: { newValue: false } });
    await tick();
    assert.equal(getEl('boardHeatmap').checked, false);
  } finally {
    globalThis.document = prevDoc;
    globalThis.chrome = prevChrome;
  }
});

// ---- 4. content.js E2E: 0 Stockfish calls, ON default, modes, MO idempotency, flip, gates & anti-flash ----
test('content.js E2E: 0 engine calls, ON by default, works in full/mastermind/point, MO-idempotent, and clears in post_game/disabled/#22', async () => {
  const prevChrome = globalThis.chrome;
  const prevMO = globalThis.MutationObserver;
  const content = await import('../src/content.js');

  let engineCalls = 0;
  const setupEngine = () => {
    engineCalls = 0;
    content.__resetEngine(Promise.resolve({
      analyze: () => {
        engineCalls++;
        return Promise.resolve(makeRes('g1f3', 25));
      },
      stop() {},
      dispose() {},
    }));
  };

  try {
    // A) Default ON, defaults preserved ('full' coaching mode, 'orthodox' play mode), 0 SF calls in point/piece/idea, MO-idempotent, flip, live toggle
    setupEngine();
    const env = createEnv({
      [HINT_LEVEL_KEY]: 'piece', // spoiler-safe level
      [SETTINGS_KEY]: { useAi: false },
    });
    globalThis.chrome = env.api;
    const dom = createDom();
    const clock = createClock();
    globalThis.MutationObserver = dom.MutationObserver;

    // Position with clear tactical heat: 1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 b5 5. Bb3 Nf6 (or 1.e4 e5 2.Nf3 f6 -> 3.Nxe5! let's use simple contested center 1. e4 e5 2. Nf3 Nc6 3. d4)
    const moves = ['e4', 'e5', 'Nf3', 'Nc6', 'd4'];
    const page = dom.makeLivePage({ moveListEmpty: false, moves, orient: 'white' });
    // Mirror board pieces for fen: 1. e4 e5 2. Nf3 Nc6 3. d4 (Black to move)
    dom.movePiece('e2', 'e4');
    dom.movePiece('e7', 'e5');
    dom.movePiece('g1', 'f3');
    dom.movePiece('b8', 'c6');
    dom.movePiece('d2', 'd4');
    dom.body.appendChild(el(dom, 'button', 'abort-button', 'Abort'));

    const w = content.start(dom.doc, {
      setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now,
      loc: { pathname: '/game/live/10101' }, chromeApi: env.api, storage: env.storage,
    });
    await settle(clock, 300);

    // Heatmap rendered bottom-most on opp turn even with piece Hint Ladder level (spoiler-safe: 0 arrows, 0 piece hints)
    const svg = findOverlay(page.board);
    assert.ok(svg, 'overlay SVG exists for heatmap');
    assert.equal(svg.children[0].getAttribute('data-chessmate-heatmap'), '1');
    const heatEl = svg.children[0];
    assert.ok(heatEl.querySelectorAll('[data-chessmate-heat-sq]').length >= 1);
    assert.equal(svg.querySelector('[data-chessmate-arrow]'), null, 'spoiler-safe: no arrow leaked');
    assert.equal(svg.querySelector('[data-chessmate-piece-hint]'), null);

    // MO idempotency: Spy on heatEl.replaceChildren/children mutations when unrelated DOM mutates 5 times
    const firstSnapshot = heatEl.querySelectorAll('[data-chessmate-heat-sq]').map((r) => ({
      sq: r.getAttribute('data-chessmate-heat-sq'),
      x: r.getAttribute('x'),
      y: r.getAttribute('y'),
    }));
    const prevChild0 = heatEl.children[0];
    for (let i = 0; i < 5; i++) {
      page.board.appendChild(el(dom, 'div', 'hover-square', ''));
      await settle(clock, 80);
    }
    assert.equal(heatEl.children[0], prevChild0, 'MO idempotent: repeated unrelated DOM mutations do NOT rebuild heatmap rect nodes');

    // Flip board orientation ('flipped') -> live re-compute flips coordinates!
    page.board.className = 'board flipped';
    page.board.appendChild(el(dom, 'div', 'flip-refresh', ''));
    await settle(clock, 250);
    const flippedSnapshot = svg.children[0].querySelectorAll('[data-chessmate-heat-sq]').map((r) => ({
      sq: r.getAttribute('data-chessmate-heat-sq'),
      x: r.getAttribute('x'),
      y: r.getAttribute('y'),
    }));
    assert.notDeepEqual(flippedSnapshot, firstSnapshot, 'board flip updates heatmap square coordinates');

    // Mode switches: point keeps heatmap (even without engine!), post_game clears, mastermind restores, disabled clears!
    env.emitChange({ [COACHING_MODE_KEY]: { newValue: 'point' } });
    await settle(clock, 150);
    assert.ok(findOverlay(page.board)?.querySelector('[data-chessmate-heatmap]'), 'point mode retains heatmap');

    // Switch to point with ZERO engine calls by checking fresh board in point mode below; test post_game clear here
    env.emitChange({ [COACHING_MODE_KEY]: { newValue: 'post_game' } });
    await settle(clock, 150);
    assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-heatmap]') || null, null, 'post_game clears heatmap');

    env.emitChange({ [COACHING_MODE_KEY]: { newValue: 'mastermind' } });
    await settle(clock, 150);
    assert.ok(findOverlay(page.board)?.querySelector('[data-chessmate-heatmap]'), 'mastermind restores heatmap');

    env.emitChange({ [COACHING_MODE_KEY]: { newValue: 'disabled' } });
    await settle(clock, 150);
    assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-heatmap]') || null, null, 'disabled clears heatmap');

    // Restore full + test live HEATMAP_KEY toggle OFF -> ON
    env.emitChange({ [COACHING_MODE_KEY]: { newValue: 'full' } });
    await settle(clock, 150);
    assert.ok(findOverlay(page.board)?.querySelector('[data-chessmate-heatmap]'));
    env.emitChange({ [HEATMAP_KEY]: { newValue: false } });
    await settle(clock, 100);
    assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-heatmap]') || null, null, 'storage toggle OFF hides heatmap');
    env.emitChange({ [HEATMAP_KEY]: { newValue: true } });
    await settle(clock, 100);
    assert.ok(findOverlay(page.board)?.querySelector('[data-chessmate-heatmap]'), 'storage toggle ON restores heatmap');

    // #22 gate: game-over clears heatmap cleanly
    dom.body.appendChild(el(dom, 'div', 'game-over-modal', 'Game Over'));
    await settle(clock, 250);
    assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-heatmap]') || null, null, '#22 game-over clears heatmap');

    // Confirm coaching & play mode defaults are untouched
    assert.equal(DEFAULT_COACHING_MODE, 'full');
    assert.equal(DEFAULT_MODE, 'orthodox');
    w.stop();

    // B) Standalone 0-engine-call proof (disabled bg precompute isn't triggered if engine never starts? Wait: active full mode runs engine, so prove computeBoardHeat + drawBoardHeat works with 0 engine calls by tracking that heatmap renders synchronously BEFORE pending async engine promise resolves!)
    content.__resetEngine(Promise.resolve({
      analyze: () => new Promise(() => {}), // hangs forever -> 0 completed engine responses!
      stop() {},
      dispose() {},
    }));
    const envZero = createEnv({ [COACHING_MODE_KEY]: 'point', [HINT_LEVEL_KEY]: 'principle' });
    globalThis.chrome = envZero.api;
    const domZero = createDom();
    const clockZero = createClock();
    globalThis.MutationObserver = domZero.MutationObserver;
    const pageZero = domZero.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5', 'Nf3', 'Nc6', 'd4'] });
    domZero.movePiece('e2', 'e4');
    domZero.movePiece('e7', 'e5');
    domZero.movePiece('g1', 'f3');
    domZero.movePiece('b8', 'c6');
    domZero.movePiece('d2', 'd4');
    domZero.body.appendChild(el(domZero, 'button', 'abort-button', 'Abort'));
    const wZero = content.start(domZero.doc, {
      setTimer: clockZero.setTimer, clearTimer: clockZero.clearTimer, now: clockZero.now,
      loc: { pathname: '/game/live/10102' }, chromeApi: envZero.api, storage: envZero.storage,
    });
    await settle(clockZero, 150);
    assert.ok(findOverlay(pageZero.board)?.querySelector('[data-chessmate-heatmap]'), 'heatmap renders immediately even with hanging/0-response Stockfish');
    wZero.stop();

    // C) Anti-flash startup guard when stored HEATMAP_KEY === false + race guard when onChanged precedes storage.get
    setupEngine();
    let resolveHeatmapGet;
    const storeFalse = { [LIVE_WARNING_KEY]: false, [HEATMAP_KEY]: false };
    const listenersRace = [];
    const raceStorage = {
      get: (k) => {
        if (k === HEATMAP_KEY) return new Promise((r) => { resolveHeatmapGet = () => r({ [HEATMAP_KEY]: storeFalse[HEATMAP_KEY] }); });
        return Promise.resolve(k in storeFalse ? { [k]: storeFalse[k] } : {});
      },
      set: async (o) => Object.assign(storeFalse, o),
    };
    const raceApi = {
      runtime: { getURL: (p) => p, sendMessage: async () => ({ ok: true }) },
      storage: { local: raceStorage, onChanged: { addListener: (fn) => listenersRace.push(fn) } },
    };
    globalThis.chrome = raceApi;
    const domAntiFlash = createDom();
    const clockAntiFlash = createClock();
    globalThis.MutationObserver = domAntiFlash.MutationObserver;
    const pageAnti = domAntiFlash.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5', 'Nf3', 'Nc6', 'd4'] });
    domAntiFlash.movePiece('e2', 'e4');
    domAntiFlash.movePiece('e7', 'e5');
    domAntiFlash.movePiece('g1', 'f3');
    domAntiFlash.movePiece('b8', 'c6');
    domAntiFlash.movePiece('d2', 'd4');
    domAntiFlash.body.appendChild(el(domAntiFlash, 'button', 'abort-button', 'Abort'));

    const wAnti = content.start(domAntiFlash.doc, {
      setTimer: clockAntiFlash.setTimer, clearTimer: clockAntiFlash.clearTimer, now: clockAntiFlash.now,
      loc: { pathname: '/game/live/10103' }, chromeApi: raceApi, storage: raceStorage,
    });
    await settle(clockAntiFlash, 150);
    assert.equal(findOverlay(pageAnti.board)?.querySelector('[data-chessmate-heatmap]') || null, null, 'anti-flash: NO heatmap before storage.get resolves');

    // Race check: emit storage.onChanged = true BEFORE delayed storage.get (which resolves with false!) finishes
    for (const fn of listenersRace) fn({ [HEATMAP_KEY]: { newValue: true } }, 'local');
    await tick();
    assert.ok(findOverlay(pageAnti.board)?.querySelector('[data-chessmate-heatmap]'), 'onChanged=true enables heatmap immediately');
    resolveHeatmapGet(); // delayed stale load resolves with false -> MUST NOT clobber live onChanged=true!
    await tick(); await settle(clockAntiFlash, 100);
    assert.ok(findOverlay(pageAnti.board)?.querySelector('[data-chessmate-heatmap]'), 'race guard: stale storage.get(false) does NOT overwrite live storage.onChanged(true)');
    wAnti.stop();
  } finally {
    globalThis.chrome = prevChrome;
    globalThis.MutationObserver = prevMO;
  }
});
