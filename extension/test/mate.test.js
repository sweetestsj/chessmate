// Comprehensive tests for Mate-in-X sequence extraction, overlay/panel integration, content.js wiring, and real Stockfish WASM (issue #28).
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMateSequence, moveToSan, stepOpacity, MATE_MAX_PLIES, MATE_FOLLOW_OPACITIES } from '../src/mate.js';
import { findOverlay } from '../src/overlay.js';
import { realEngine } from './sf-helper.js';
import { createDom, createClock, tick } from './fakedom.js';

const MATE_1_W = '6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1'; // 1. Ra8#
const MATE_1_B = '3r2k1/5ppp/8/8/8/8/5PPP/6K1 b - - 0 1'; // 1... Rd1#
const MATE_2_W = '3r2k1/5ppp/8/8/8/8/4R3/4R1K1 w - - 0 1'; // 1. Re8+ Rxe8 2. Rxe8#
const MATE_2_B = '4r1k1/4r3/8/8/8/8/5PPP/3R2K1 b - - 0 1'; // 1... Re1+ 2. Rxe1 Rxe1#
const MATE_3_W = '1q1r2k1/5ppp/8/8/8/8/4R3/3QR1K1 w - - 0 1'; // 1. Qxd8+ Qxd8 2. Re8+ Qxe8 3. Rxe8#
const MATE_3_B = '3qr1k1/4r3/8/8/8/8/5PPP/1Q1R2K1 b - - 0 1'; // 1... Qxd1+ 2. Qxd1 Re1+ 3. Qxe1 Rxe1#

async function settle(clock, ms = 1000, step = 40) {
  for (let t = 0; t < ms; t += step) { clock.advance(step); await tick(); }
}

const el = (dom, tag, cls = '', text = '', attrs = {}) => {
  const n = dom.createElement(tag);
  if (cls) n.className = cls;
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (text) n.textContent = text;
  return n;
};

// ---- 1. Pure unit tests for buildMateSequence ----
test('buildMateSequence: mate-in-1, mate-in-2, mate-in-3, progressive dimming, and SAN formatting', () => {
  // Mate in 1
  const m1 = buildMateSequence(MATE_1_W, { mate: 1, pv: ['a1a8'], best: { from: 'a1', to: 'a8', promotion: null } });
  assert.ok(m1);
  assert.equal(m1.mateIn, 1);
  assert.equal(m1.summary, 'Mate in 1');
  assert.equal(m1.lineText, '1. Ra8#');
  assert.deepEqual(m1.steps, [
    { ply: 1, side: 'user', from: 'a1', to: 'a8', promotion: null, san: 'Ra8#', uci: 'a1a8', opacity: 1 },
  ]);

  // Mate in 2
  const m2 = buildMateSequence(MATE_2_W, { mate: 2, pv: ['e2e8', 'd8e8', 'e1e8'], best: 'e2e8' });
  assert.ok(m2);
  assert.equal(m2.mateIn, 2);
  assert.equal(m2.summary, 'Mate in 2');
  assert.equal(m2.lineText, '1. Re8+ Rxe8 2. Rxe8#');
  assert.equal(m2.steps.length, 3);
  assert.deepEqual(m2.steps.map((s) => [s.ply, s.side, s.san, s.opacity]), [
    [1, 'user', 'Re8+', 1],
    [2, 'opp', 'Rxe8', 0.55],
    [3, 'user', 'Rxe8#', 0.42],
  ]);

  // Mate in 3 (White)
  const m3 = buildMateSequence(MATE_3_W, { mate: 3, pv: ['d1d8', 'b8d8', 'e2e8', 'd8e8', 'e1e8'] });
  assert.ok(m3);
  assert.equal(m3.mateIn, 3);
  assert.equal(m3.summary, 'Mate in 3');
  assert.equal(m3.lineText, '1. Qxd8+ Qxd8 2. Re8+ Qxe8 3. Rxe8#');
  assert.equal(m3.steps.length, 5);
  assert.deepEqual(m3.steps.map((s) => [s.ply, s.side, s.san, s.opacity]), [
    [1, 'user', 'Qxd8+', 1],
    [2, 'opp', 'Qxd8', 0.55],
    [3, 'user', 'Re8+', 0.42],
    [4, 'opp', 'Qxe8', 0.32],
    [5, 'user', 'Rxe8#', 0.24],
  ]);

  // Black-to-move with non-1 fullmove number
  const m2b = buildMateSequence(MATE_2_B.replace(' 0 1', ' 0 24'), { mate: 2, pv: ['e7e1', 'd1e1', 'e8e1'] });
  assert.ok(m2b);
  assert.equal(m2b.lineText, '24... Re1+ 25. Rxe1 Rxe1#');
  assert.deepEqual(m2b.steps.map((s) => [s.ply, s.side, s.san]), [
    [1, 'user', 'Re1+'],
    [2, 'opp', 'Rxe1'],
    [3, 'user', 'Rxe1#'],
  ]);

  // Promotion mate
  const promoFen = '6k1/4Pppp/8/8/8/8/8/4R1K1 w - - 0 1';
  const mp = buildMateSequence(promoFen, { mate: 1, pv: ['e7e8q'], best: { from: 'e7', to: 'e8', promotion: 'q' } });
  assert.equal(mp.steps[0].promotion, 'q');
  assert.equal(mp.steps[0].san, 'e8=Q#');
  assert.equal(moveToSan(promoFen, 'e7e8q'), 'e8=Q#');

  // Step opacity strictly decreases across default 7 plies and floors cleanly beyond
  assert.equal(MATE_MAX_PLIES, 7);
  assert.deepEqual(MATE_FOLLOW_OPACITIES.slice(1, 5), [0.55, 0.42, 0.32, 0.24]);
  for (let p = 2; p <= 7; p++) {
    assert.ok(stepOpacity(p) < stepOpacity(p - 1), `opacity must strictly decrease at ply ${p}`);
  }
  for (let p = 8; p <= 10; p++) {
    assert.ok(stepOpacity(p) <= stepOpacity(p - 1) && stepOpacity(p) >= 0.12, `opacity bounded at ply ${p}`);
  }
});

test('buildMateSequence: capping (maxPlies, mate*2-1), early checkmate/illegal-move stopping, and null guards', () => {
  // Excess PV beyond mate*2-1 stops at mate*2-1 / checkmate
  const extraPv = buildMateSequence(MATE_2_W, { mate: 2, pv: ['e2e8', 'd8e8', 'e1e8', 'a7a6'] });
  assert.equal(extraPv.steps.length, 3);

  // maxPlies cap truncates long mate and appends ellipsis
  const longFen = 'k7/8/1K6/8/8/8/8/7R w - - 0 1';
  const cap3 = buildMateSequence(longFen, { mate: 4, pv: ['h1a1', 'a8b8', 'a1a7', 'b8c8', 'b6c6', 'c8d8', 'a7a8'] }, { maxPlies: 3 });
  assert.equal(cap3.steps.length, 3);
  assert.equal(cap3.mateIn, 4);
  assert.match(cap3.lineText, /…$/);

  // Illegal move at ply 3 stops cleanly and returns legal prefix
  const partialIllegal = buildMateSequence(MATE_2_W, { mate: 2, pv: ['e2e8', 'd8e8', 'a1a8'] });
  assert.equal(partialIllegal.steps.length, 2);
  assert.deepEqual(partialIllegal.steps.map((s) => s.uci), ['e2e8', 'd8e8']);

  // Returns null for mate <= 0, bad FEN, empty PV, illegal first move, or mismatched best
  const nulls = [
    [MATE_1_W, { mate: 0, pv: ['a1a8'] }],
    [MATE_1_W, { mate: -1, pv: ['a1a8'] }],
    [MATE_1_W, { mate: -3, pv: ['a1a8'] }],
    [MATE_1_W, { mate: null, pv: ['a1a8'] }],
    [MATE_1_W, { mate: NaN, pv: ['a1a8'] }],
    [MATE_1_W, { mate: Infinity, pv: ['a1a8'] }],
    [MATE_1_W, { mate: '2', pv: ['a1a8'] }],
    [MATE_1_W, { mate: 1, pv: [] }],
    [MATE_1_W, { mate: 1, pv: [], best: { from: 'a1', to: 'a8' } }],
    [MATE_1_W, { mate: 1, pv: null }],
    [MATE_1_W, null],
    [null, { mate: 1, pv: ['a1a8'] }],
    ['', { mate: 1, pv: ['a1a8'] }],
    ['bad-fen', { mate: 1, pv: ['a1a8'] }],
    ['8/8/8/8/8/8/8/8 w - - 0 1', { mate: 1, pv: ['a1a8'] }],
    ['6k1/5ppp/8/8/8/8/8/R5K1 x - - 0 1', { mate: 1, pv: ['a1a8'] }],
    [MATE_1_W, { mate: 1, pv: ['a1a9'] }],
    [MATE_1_W, { mate: 1, pv: ['e2e4'] }],
    [MATE_2_W, { mate: 2, pv: ['e2e8', 'd8e8', 'e1e8'], best: { from: 'g1', to: 'f1' } }],
    [MATE_2_W, { mate: 2, pv: ['e2e8', 'd8e8', 'e1e8'] }, { maxPlies: 0 }],
  ];
  for (const [f, a, o] of nulls) {
    assert.doesNotThrow(() => buildMateSequence(f, a, o));
    assert.equal(buildMateSequence(f, a, o), null, `expected null for ${JSON.stringify({ f, a, o })}`);
  }
});

// ---- 2. Real Stockfish WASM mate-in-1/2/3 fixtures ----
test('real Stockfish WASM: mate-in-1, mate-in-2, and mate-in-3 fixtures build legal checkmate sequences', async () => {
  const engine = realEngine();
  try {
    const cases = [
      { name: 'mate-in-1 (White)', fen: MATE_1_W, expectedMate: 1, expectedPlies: 1 },
      { name: 'mate-in-1 (Black)', fen: MATE_1_B, expectedMate: 1, expectedPlies: 1 },
      { name: 'mate-in-2 (White)', fen: MATE_2_W, expectedMate: 2, expectedPlies: 3 },
      { name: 'mate-in-2 (Black)', fen: MATE_2_B, expectedMate: 2, expectedPlies: 3 },
      { name: 'mate-in-3 (White)', fen: MATE_3_W, expectedMate: 3, expectedPlies: 5 },
      { name: 'mate-in-3 (Black)', fen: MATE_3_B, expectedMate: 3, expectedPlies: 5 },
    ];
    for (const c of cases) {
      const res = await engine.analyze(c.fen, { depth: 10, multipv: 5 });
      assert.equal(res.mate, c.expectedMate, `${c.name}: expected mate=${c.expectedMate}, got ${res.mate}`);
      const seq = buildMateSequence(c.fen, res);
      assert.ok(seq, `${c.name}: expected non-null mate sequence`);
      assert.equal(seq.mateIn, c.expectedMate, c.name);
      assert.equal(seq.summary, `Mate in ${c.expectedMate}`, c.name);
      assert.equal(seq.steps.length, c.expectedPlies, c.name);
      assert.ok(seq.steps.at(-1).san.endsWith('#'), `${c.name}: final step must end with # (${seq.lineText})`);
      for (let i = 1; i < seq.steps.length; i++) {
        assert.ok(seq.steps[i].opacity < seq.steps[i - 1].opacity, `${c.name}: progressive dimming at ply ${i + 1}`);
      }
    }
  } finally {
    engine.dispose();
  }
});

// ---- 3. End-to-end content.js integration ----
test('content.js integration: mate sequence renders on mate > 0, suppresses planned-threats, respects flip/AI/opp-turn/#22 gate', async () => {
  const prevChrome = globalThis.chrome;
  const prevMO = globalThis.MutationObserver;
  const content = await import('../src/content.js');

  const mountFenBoard = (dom, pieces, moves, { flipped = false, abort = true } = {}) => {
    const page = dom.makeLivePage({ moveListEmpty: false, moves });
    page.board.className = `board${flipped ? ' flipped' : ''}`;
    for (const c of [...page.board.children]) page.board.removeChild(c);
    dom.pieces = {};
    for (const [pc, sq] of pieces) {
      const f = sq.charCodeAt(0) - 96;
      const r = sq[1];
      const p = el(dom, 'div', `piece ${pc} square-${f}${r}`);
      page.board.appendChild(p);
      dom.pieces[sq] = p;
    }
    if (abort) dom.body.appendChild(el(dom, 'button', 'abort-button', 'Abort'));
    return page;
  };

  try {
    // 1. Mate in 3 (White) + Scholar-like planted-threat-eligible position?
    // Wait: use MATE_3_W and also verify no planned-threats appear during mate > 0 even when threatPlanner is ON,
    // then transition to a non-mate Scholar setup to verify planned-threats re-enable cleanly!
    const mate3Res = {
      best: { from: 'd1', to: 'd8', promotion: null },
      evalCp: null,
      mate: 3,
      pv: ['d1d8', 'b8d8', 'e2e8', 'd8e8', 'e1e8'],
      lines: [
        { best: { from: 'd1', to: 'd8', promotion: null }, evalCp: null, mate: 3, pv: ['d1d8', 'b8d8', 'e2e8', 'd8e8', 'e1e8'], multipv: 1 },
        { best: { from: 'g1', to: 'f1', promotion: null }, evalCp: 100, mate: null, pv: ['g1f1'], multipv: 2 },
      ],
    };
    const scholarsNonMateRes = {
      best: { from: 'd1', to: 'h5', promotion: null },
      evalCp: 25,
      mate: null,
      pv: ['d1h5', 'g7g6', 'h5f3'],
      lines: [{ best: { from: 'd1', to: 'h5', promotion: null }, evalCp: 25, mate: null, pv: ['d1h5', 'g7g6', 'h5f3'], multipv: 1 }],
    };

    const storage = { get: async () => ({ 'chessmate.settings': { useAi: true } }), set: async () => {} };
    let resolveAi;
    const api = {
      runtime: {
        getURL: (p) => p,
        sendMessage: (msg) => (msg?.type === 'chessmate:explain'
          ? new Promise((r) => { resolveAi = r; })
          : Promise.resolve({ ok: true })),
      },
      storage: { local: storage, onChanged: { addListener: () => {} } },
    };
    globalThis.chrome = api;

    // A: #22 inactive lobby gate suppresses mate sequence completely
    content.__resetEngine(Promise.resolve({ analyze: async () => mate3Res, stop() {}, dispose() {} }));
    const domLobby = createDom();
    const clockLobby = createClock();
    globalThis.MutationObserver = domLobby.MutationObserver;
    const pageLobby = mountFenBoard(domLobby, [
      ['bq', 'b8'], ['br', 'd8'], ['bk', 'g8'],
      ['bp', 'f7'], ['bp', 'g7'], ['bp', 'h7'],
      ['wr', 'e2'], ['wq', 'd1'], ['wr', 'e1'], ['wk', 'g1'],
    ], ['e4', 'e5']);
    const lobbyUi = el(domLobby, 'div', 'sidebar-play-component new-game-index-component');
    lobbyUi.appendChild(el(domLobby, 'button', 'cc-button-primary', 'Start Game'));
    domLobby.body.appendChild(lobbyUi);
    const wLobby = content.start(domLobby.doc, {
      setTimer: clockLobby.setTimer, clearTimer: clockLobby.clearTimer, now: clockLobby.now,
      loc: { pathname: '/play/online' }, chromeApi: api, storage,
    });
    await settle(clockLobby, 600);
    assert.equal(findOverlay(pageLobby.board), null, '#22 inactive lobby draws zero mate-seq');
    assert.equal(domLobby.doc.querySelector('[data-chessmate-mate]'), null, '#22 inactive lobby shows zero MATE IN X');
    wLobby.stop();

    // B: Active White Mate in 3 -> <g data-chessmate-mate-seq>, MATE IN 3 badge + SAN line, planned-threats suppressed, AI upgrade keeps MATE IN 3
    const dom = createDom();
    const clock = createClock();
    globalThis.MutationObserver = dom.MutationObserver;
    const page = mountFenBoard(dom, [
      ['bq', 'b8'], ['br', 'd8'], ['bk', 'g8'],
      ['bp', 'f7'], ['bp', 'g7'], ['bp', 'h7'],
      ['wr', 'e2'], ['wq', 'd1'], ['wr', 'e1'], ['wk', 'g1'],
    ], ['e4', 'e5']);
    const watcher = content.start(dom.doc, {
      setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now,
      loc: { pathname: '/game/live/2801' }, chromeApi: api, storage,
    });
    await settle(clock, 600);

    const ov = findOverlay(page.board);
    assert.ok(ov?.querySelector('[data-chessmate-arrow]'), 'primary arrow drawn');
    const mateLayer = ov?.querySelector('[data-chessmate-mate-seq]');
    assert.ok(mateLayer, 'mate-seq SVG layer drawn');
    assert.equal(mateLayer.children.length, 5, 'all 5 plies in mate-in-3 represented');
    assert.equal(ov.querySelector('[data-chessmate-planned-threats]'), null, 'planned-threats suppressed during mate > 0');

    const mateBox = dom.doc.querySelector('[data-chessmate-mate]');
    assert.ok(mateBox && mateBox.style.display === 'flex');
    assert.equal(dom.doc.querySelector('[data-chessmate-mate-badge]').textContent, 'MATE IN 3');
    assert.ok(dom.doc.querySelector('[data-chessmate-mate-line]').textContent.includes('2. Qxd8+ Qxd8 3. Re8+ Qxe8 4. Rxe8#'));
    assert.equal(dom.doc.querySelector('[data-chessmate-planned]'), null, 'PLANTS callout suppressed during mate > 0');

    // Async AI upgrade preserves MATE IN 3 badge + SAN line
    resolveAi({ text: 'Sacrifice the queen to clear the back rank.', source: 'llm' });
    await tick();
    assert.equal(dom.doc.querySelector('[data-chessmate-mate]')?.style.display, 'flex');
    assert.ok(dom.doc.querySelector('[data-chessmate-panel]').textContent.includes('Source: AI'));

    // Opponent turn clears mate-seq & MATE IN 3
    dom.movePiece('d1', 'd8');
    page.addMove('Qxd8+');
    await tick();
    await settle(clock, 300);
    assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-arrow],[data-chessmate-marks],[data-chessmate-threats],[data-chessmate-planned-threats],[data-chessmate-mate-seq],[data-chessmate-tactic-seq],[data-chessmate-piece-hint],[data-chessmate-vision]') || null, null, 'opponent turn clears mate-seq overlay');
    assert.equal(dom.doc.querySelector('[data-chessmate-mate]')?.style.display, 'none', 'opponent turn hides MATE IN 3');
    assert.equal(dom.runaway, false);
    watcher.stop();

    // C: Flipped board (Black to move) Mate in 2 -> flipped coordinates, clears on game-over
    content.__resetEngine(Promise.resolve({
      analyze: async () => ({
        best: { from: 'e7', to: 'e1', promotion: null },
        evalCp: null,
        mate: 2,
        pv: ['e7e1', 'd1e1', 'e8e1'],
        lines: [{ best: { from: 'e7', to: 'e1', promotion: null }, evalCp: null, mate: 2, pv: ['e7e1', 'd1e1', 'e8e1'], multipv: 1 }],
      }),
      stop() {},
      dispose() {},
    }));
    const domFlip = createDom();
    const clockFlip = createClock();
    globalThis.MutationObserver = domFlip.MutationObserver;
    const pageFlip = mountFenBoard(domFlip, [
      ['br', 'e8'], ['bk', 'g8'], ['br', 'e7'],
      ['wp', 'f2'], ['wp', 'g2'], ['wp', 'h2'],
      ['wr', 'd1'], ['wk', 'g1'],
    ], ['e4', 'e5', 'Nf3'], { flipped: true });
    const wFlip = content.start(domFlip.doc, {
      setTimer: clockFlip.setTimer, clearTimer: clockFlip.clearTimer, now: clockFlip.now,
      loc: { pathname: '/game/live/2802' }, chromeApi: api, storage: null,
    });
    await settle(clockFlip, 600);
    const flipLayer = findOverlay(pageFlip.board)?.querySelector('[data-chessmate-mate-seq]');
    assert.ok(flipLayer, 'flipped Black mate-in-2 renders mate-seq layer');
    assert.equal(domFlip.doc.querySelector('[data-chessmate-mate-badge]')?.textContent, 'MATE IN 2');
    // Check step 2 (opp Rxe1: d1 -> e1) has flipped y coordinates near top of screen (rank 1 -> y ~ 6.25)
    const step2Line = flipLayer.children[1].children[0];
    assert.ok(Number(step2Line.getAttribute('y1')) < 15 && Number(step2Line.getAttribute('y2')) < 15, 'flipped rank 1 is at top of SVG');

    // Game-over modal clears mate sequence (#22)
    domFlip.body.appendChild(el(domFlip, 'div', 'game-over-modal-component', 'Checkmate'));
    await tick();
    await settle(clockFlip, 200);
    assert.equal(findOverlay(pageFlip.board), null, 'game-over clears mate-seq overlay');
    assert.equal(domFlip.doc.querySelector('[data-chessmate-mate]')?.style.display, 'none', 'game-over clears MATE IN 2');
    wFlip.stop();

    // D: Transition from forced mate > 0 (planned suppressed) -> non-mate move (planned threats re-enabled)
    let turnPhase = 'mate';
    content.__resetEngine(Promise.resolve({
      analyze: async () => (turnPhase === 'mate' ? {
        best: { from: 'd1', to: 'h5', promotion: null },
        evalCp: null,
        mate: 2,
        pv: ['d1h5', 'g7g6', 'h5f7'],
        lines: [{ best: { from: 'd1', to: 'h5', promotion: null }, evalCp: null, mate: 2, pv: ['d1h5', 'g7g6', 'h5f7'], multipv: 1 }],
      } : scholarsNonMateRes),
      stop() {},
      dispose() {},
    }));
    const domTrans = createDom();
    const clockTrans = createClock();
    globalThis.MutationObserver = domTrans.MutationObserver;
    const pageTrans = domTrans.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5', 'Bc4', 'Nc6'] });
    domTrans.movePiece('e2', 'e4');
    domTrans.movePiece('e7', 'e5');
    domTrans.movePiece('f1', 'c4');
    domTrans.movePiece('b8', 'c6');
    domTrans.body.appendChild(el(domTrans, 'button', 'abort-button', 'Abort'));
    const wTrans = content.start(domTrans.doc, {
      setTimer: clockTrans.setTimer, clearTimer: clockTrans.clearTimer, now: clockTrans.now,
      loc: { pathname: '/game/live/2803' }, chromeApi: api, storage: null,
    });
    await settle(clockTrans, 600);
    assert.ok(findOverlay(pageTrans.board)?.querySelector('[data-chessmate-mate-seq]'), 'mate phase shows mate-seq');
    assert.equal(findOverlay(pageTrans.board)?.querySelector('[data-chessmate-planned-threats]'), null, 'mate phase suppresses planned-threats even when Qh5 plants Qxf7#');

    // Now move a4 / a6 into a non-mate position where Qh5 still plants Qxf7#
    turnPhase = 'nonmate';
    domTrans.movePiece('a2', 'a3');
    pageTrans.addMove('a3');
    await tick();
    await settle(clockTrans, 200);
    domTrans.movePiece('a7', 'a6');
    pageTrans.addMove('a6');
    await tick();
    await settle(clockTrans, 600);
    assert.equal(findOverlay(pageTrans.board)?.querySelector('[data-chessmate-mate-seq]'), null, 'non-mate clears mate-seq');
    assert.ok(findOverlay(pageTrans.board)?.querySelector('[data-chessmate-planned-threats]'), 'non-mate restores planned-threats');
    wTrans.stop();

    // E: prefers-reduced-motion suppresses SMIL <animate> on mate-seq step 1 badge in content.js
    content.__resetEngine(Promise.resolve({ analyze: async () => mate3Res, stop() {}, dispose() {} }));
    const domRM = createDom();
    domRM.doc.defaultView = { innerWidth: 1400, innerHeight: 900, matchMedia: () => ({ matches: true }) };
    const clockRM = createClock();
    globalThis.MutationObserver = domRM.MutationObserver;
    const pageRM = mountFenBoard(domRM, [
      ['bq', 'b8'], ['br', 'd8'], ['bk', 'g8'],
      ['bp', 'f7'], ['bp', 'g7'], ['bp', 'h7'],
      ['wr', 'e2'], ['wq', 'd1'], ['wr', 'e1'], ['wk', 'g1'],
    ], ['e4', 'e5']);
    const wRM = content.start(domRM.doc, {
      setTimer: clockRM.setTimer, clearTimer: clockRM.clearTimer, now: clockRM.now,
      loc: { pathname: '/game/live/2804' }, chromeApi: api, storage: null,
    });
    await settle(clockRM, 600);
    const rmLayer = findOverlay(pageRM.board)?.querySelector('[data-chessmate-mate-seq]');
    assert.ok(rmLayer, 'reduced-motion still renders mate-seq layer');
    assert.equal(rmLayer.querySelectorAll('animate').length, 0, 'reduced-motion drops SMIL animate nodes');
    wRM.stop();
  } finally {
    content.__resetEngine();
    globalThis.chrome = prevChrome;
    globalThis.MutationObserver = prevMO;
  }
});

test('content.js integration (#70): Dominate hides MATE IN X while targets remain and shows MATE IN X once board is cleared', async () => {
  const prevChrome = globalThis.chrome;
  const prevMO = globalThis.MutationObserver;
  const content = await import('../src/content.js');

  const mountFenBoard = (dom, pieces, moves) => {
    const page = dom.makeLivePage({ moveListEmpty: false, moves });
    page.board.className = 'board';
    for (const c of [...page.board.children]) page.board.removeChild(c);
    dom.pieces = {};
    for (const [pc, sq] of pieces) {
      const f = sq.charCodeAt(0) - 96;
      const r = sq[1];
      const p = el(dom, 'div', `piece ${pc} square-${f}${r}`);
      page.board.appendChild(p);
      dom.pieces[sq] = p;
    }
    dom.body.appendChild(el(dom, 'button', 'abort-button', 'Abort'));
    return page;
  };

  try {
    let phase = 'targets';
    let analyzeCalls = 0;
    const multipvOpts = [];
    const targetsRes = {
      best: { from: 'e2', to: 'e8', promotion: null },
      evalCp: null,
      mate: 1,
      pv: ['e2e8'],
      lines: [
        { best: { from: 'e2', to: 'e8', promotion: null }, evalCp: null, mate: 1, pv: ['e2e8'], multipv: 1 },
        { best: { from: 'a7', to: 'a8', promotion: 'q' }, evalCp: null, mate: 8, pv: ['a7a8q', 'c8f5'], multipv: 2 },
      ],
    };
    const clearedRes = {
      best: { from: 'a1', to: 'a8', promotion: null },
      evalCp: null,
      mate: 1,
      pv: ['a1a8'],
      lines: [
        { best: { from: 'a1', to: 'a8', promotion: null }, evalCp: null, mate: 1, pv: ['a1a8'], multipv: 1 },
      ],
    };
    const store = { 'chessmate.settings': { useAi: false }, 'chessmate.mode': 'orthodox' };
    const storage = {
      get: async (k) => (typeof k === 'string' ? { [k]: store[k] } : { ...store }),
      set: async (obj) => { Object.assign(store, obj); },
    };
    const api = {
      runtime: { getURL: (p) => p, sendMessage: async () => ({ ok: true }) },
      storage: { local: storage, onChanged: { addListener: () => {} } },
    };
    globalThis.chrome = api;

    content.__resetEngine(Promise.resolve({
      analyze: async (_fen, opts) => {
        analyzeCalls += 1;
        multipvOpts.push(opts?.multipv ?? null);
        return phase === 'targets' ? targetsRes : clearedRes;
      },
      stop() {},
      dispose() {},
    }));

    // Part A: Enemy bishop+pawns and White a7 pawn remain -> Orthodox shows MATE IN 1; Dominate suppresses MATE IN X & mate-seq arrows
    const dom = createDom();
    const clock = createClock();
    globalThis.MutationObserver = dom.MutationObserver;
    const page = mountFenBoard(dom, [
      ['bb', 'c8'], ['bk', 'g8'],
      ['bp', 'c7'], ['bp', 'f7'], ['bp', 'g7'], ['bp', 'h7'],
      ['wp', 'a7'], ['wq', 'e2'], ['wp', 'f2'], ['wp', 'g2'], ['wp', 'h2'], ['wk', 'g1'],
    ], ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Nf6', 'O-O', 'Be7', 'd3', 'O-O', 'c3', 'd6']);

    const w1 = content.start(dom.doc, {
      setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now,
      loc: { pathname: '/game/live/7001' }, chromeApi: api, storage,
    });
    await settle(clock, 600);
    assert.equal(analyzeCalls, 1);
    assert.match(dom.doc.querySelector('[data-chessmate-move]').textContent, /^Qe8#/);
    assert.equal(dom.doc.querySelector('[data-chessmate-mate]').style.display, 'flex');
    assert.equal(dom.doc.querySelector('[data-chessmate-mate-badge]').textContent, 'MATE IN 1');
    assert.ok(findOverlay(page.board)?.querySelector('[data-chessmate-mate-seq]'), 'Orthodox draws mate-seq');

    // Switch to Dominate mid-turn: immediately (0 ms) promotes a8=Q & hides MATE IN X, and upgrades search to MultiPV=10 once
    dom.doc.querySelector('[data-chessmate-vibe="dominate"]').click();
    assert.match(dom.doc.querySelector('[data-chessmate-move]').textContent, /^a8=Q\b/);
    assert.equal(dom.doc.querySelector('[data-chessmate-mate]').style.display, 'none', 'Dominate hides MATE IN X badge');
    await tick();
    assert.equal(analyzeCalls, 2, 'Dominate switch upgrades cached MultiPV=5 position to MultiPV=10 once');
    assert.deepEqual(multipvOpts, [5, 10]);
    assert.match(dom.doc.querySelector('[data-chessmate-move]').textContent, /^a8=Q\b/);
    assert.equal(dom.doc.querySelector('[data-chessmate-mate]').style.display, 'none', 'Dominate hides MATE IN X badge');
    assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-mate-seq]'), null, 'Dominate hides mate-seq arrows');
    assert.ok(findOverlay(page.board)?.querySelector('[data-chessmate-arrow]'), 'primary domination arrow still rendered');
    assert.doesNotMatch(dom.doc.querySelector('[data-chessmate-body]').textContent, /checkmate/i);

    // Hint level switches (Idea -> Arrow) and EN -> KO toggle keep mate UI hidden
    dom.doc.querySelector('[data-chessmate-hint-level="principle"]').click();
    await tick();
    assert.equal(dom.doc.querySelector('[data-chessmate-mate]').style.display, 'none');
    assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-mate-seq]') ?? null, null);
    dom.doc.querySelector('[data-chessmate-hint-level="full"]').click();
    await tick();
    dom.doc.querySelector('[data-chessmate-lang-toggle]').click();
    await tick();
    assert.equal(dom.doc.querySelector('[data-chessmate-mate]').style.display, 'none');
    assert.doesNotMatch(dom.doc.querySelector('[data-chessmate-body]').textContent, /메이트/);
    dom.doc.querySelector('[data-chessmate-lang-toggle]').click();
    await tick();

    // Switching back to Orthodox immediately restores MATE IN 1 + mate-seq overlay with 0 extra engine calls
    dom.doc.querySelector('[data-chessmate-vibe="orthodox"]').click();
    await tick();
    assert.equal(analyzeCalls, 2);
    assert.match(dom.doc.querySelector('[data-chessmate-move]').textContent, /^Qe8#/);
    assert.equal(dom.doc.querySelector('[data-chessmate-mate]').style.display, 'flex');
    assert.equal(dom.doc.querySelector('[data-chessmate-mate-badge]').textContent, 'MATE IN 1');
    assert.ok(findOverlay(page.board)?.querySelector('[data-chessmate-mate-seq]'));
    w1.stop();

    // Part B: Board cleared (lone enemy king + 0 friendly pawns) under Dominate -> delivers mate & shows MATE IN 1 normally
    phase = 'cleared';
    store['chessmate.mode'] = 'dominate';
    const domCleared = createDom();
    const clockCleared = createClock();
    globalThis.MutationObserver = domCleared.MutationObserver;
    const pageCleared = mountFenBoard(domCleared, [
      ['bk', 'g8'], ['wk', 'g6'], ['wr', 'a1'],
    ], ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Nf6', 'O-O', 'Be7', 'd3', 'O-O', 'c3', 'd6']);

    const w2 = content.start(domCleared.doc, {
      setTimer: clockCleared.setTimer, clearTimer: clockCleared.clearTimer, now: clockCleared.now,
      loc: { pathname: '/game/live/7002' }, chromeApi: api, storage,
    });
    await settle(clockCleared, 600);
    assert.match(domCleared.doc.querySelector('[data-chessmate-move]').textContent, /^Ra8#/);
    assert.equal(domCleared.doc.querySelector('[data-chessmate-mate]').style.display, 'flex');
    assert.equal(domCleared.doc.querySelector('[data-chessmate-mate-badge]').textContent, 'MATE IN 1');
    assert.ok(findOverlay(pageCleared.board)?.querySelector('[data-chessmate-mate-seq]'), 'cleared board renders mate-seq under Dominate');
    assert.equal(dom.runaway, false);
    assert.equal(domCleared.runaway, false);
    w2.stop();
  } finally {
    content.__resetEngine();
    globalThis.chrome = prevChrome;
    globalThis.MutationObserver = prevMO;
  }
});

test('content.js PR #71 regressions: Dominate preserves getting-mated warnings/LLM prompt and hides forced-mate fallback note', async () => {
  const prevChrome = globalThis.chrome;
  const prevMO = globalThis.MutationObserver;
  const content = await import('../src/content.js');
  const { buildPrompt } = await import('../src/rationale.js');

  const mountFenBoard = (dom, pieces, moves) => {
    const page = dom.makeLivePage({ moveListEmpty: false, moves });
    page.board.className = 'board';
    for (const c of [...page.board.children]) page.board.removeChild(c);
    dom.pieces = {};
    for (const [pc, sq] of pieces) {
      const f = sq.charCodeAt(0) - 96;
      const r = sq[1];
      const p = el(dom, 'div', `piece ${pc} square-${f}${r}`);
      page.board.appendChild(p);
      dom.pieces[sq] = p;
    }
    dom.body.appendChild(el(dom, 'button', 'abort-button', 'Abort'));
    return page;
  };

  try {
    // 1. Getting mated (mate: -2) under Dominate + useAi:true preserves negative mate warning & LLM prompt eval
    const matedRes = {
      best: { from: 'g1', to: 'f1', promotion: null },
      evalCp: null,
      mate: -2,
      pv: ['g1f1', 'e1e1', 'e2e1'],
      lines: [{ best: { from: 'g1', to: 'f1', promotion: null }, evalCp: null, mate: -2, pv: ['g1f1', 'e1e1', 'e2e1'], multipv: 1 }],
    };
    const explainInputs = [];
    const store1 = { 'chessmate.settings': { useAi: true }, 'chessmate.mode': 'dominate' };
    const storage1 = {
      get: async (k) => (typeof k === 'string' ? { [k]: store1[k] } : { ...store1 }),
      set: async (obj) => { Object.assign(store1, obj); },
    };
    const api1 = {
      runtime: {
        getURL: (p) => p,
        sendMessage: (msg) => {
          if (msg?.type === 'chessmate:explain') {
            explainInputs.push(msg.input);
            return new Promise(() => {}); // keep instant engine explanation visible
          }
          return Promise.resolve({ ok: true });
        },
      },
      storage: { local: storage1, onChanged: { addListener: () => {} } },
    };
    globalThis.chrome = api1;
    content.__resetEngine(Promise.resolve({ analyze: async () => matedRes, stop() {}, dispose() {} }));

    const domMated = createDom();
    const clockMated = createClock();
    globalThis.MutationObserver = domMated.MutationObserver;
    const pageMated = mountFenBoard(domMated, [
      ['bk', 'g8'], ['bp', 'f7'], ['bp', 'g7'], ['bp', 'h7'],
      ['br', 'e2'], ['wp', 'f2'], ['wp', 'g2'], ['wp', 'h2'], ['wr', 'e1'], ['wk', 'g1'],
    ], ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Nf6', 'O-O', 'Be7', 'd3', 'O-O', 'c3', 'd6']);

    const wMated = content.start(domMated.doc, {
      setTimer: clockMated.setTimer, clearTimer: clockMated.clearTimer, now: clockMated.now,
      loc: { pathname: '/game/live/7101' }, chromeApi: api1, storage: storage1,
    });
    await settle(clockMated, 600);
    assert.equal(domMated.doc.querySelector('[data-chessmate-mate]')?.style.display ?? 'none', 'none');
    assert.match(domMated.doc.querySelector('[data-chessmate-body]').textContent, /avoid getting mated/i);
    assert.equal(explainInputs.length, 1);
    assert.equal(explainInputs[0].mate, -2);
    assert.equal(Boolean(explainInputs[0].suppressMate), false);
    const promptMated = buildPrompt(explainInputs[0]);
    assert.match(promptMated.user, /getting mated in 2/);
    assert.doesNotMatch(promptMated.user, /decisively winning/);
    wMated.stop();

    // 2. Mate-in-3 forced-mate fallback with targets under Dominate hides Forced mate note & MATE IN 3
    const mate3Res = {
      best: { from: 'd1', to: 'd8', promotion: null },
      evalCp: null,
      mate: 3,
      pv: ['d1d8', 'b8d8', 'e2e8', 'd8e8', 'e1e8'],
      lines: [
        { best: { from: 'd1', to: 'd8', promotion: null }, evalCp: null, mate: 3, pv: ['d1d8', 'b8d8', 'e2e8', 'd8e8', 'e1e8'], multipv: 1 },
        { best: { from: 'd1', to: 'b3', promotion: null }, evalCp: 275, mate: null, pv: ['d1b3'], multipv: 2 },
      ],
    };
    const store2 = { 'chessmate.settings': { useAi: false }, 'chessmate.mode': 'dominate' };
    const storage2 = {
      get: async (k) => (typeof k === 'string' ? { [k]: store2[k] } : { ...store2 }),
      set: async (obj) => { Object.assign(store2, obj); },
    };
    const api2 = {
      runtime: { getURL: (p) => p, sendMessage: async () => ({ ok: true }) },
      storage: { local: storage2, onChanged: { addListener: () => {} } },
    };
    globalThis.chrome = api2;
    content.__resetEngine(Promise.resolve({ analyze: async () => mate3Res, stop() {}, dispose() {} }));

    const domM3 = createDom();
    const clockM3 = createClock();
    globalThis.MutationObserver = domM3.MutationObserver;
    const pageM3 = mountFenBoard(domM3, [
      ['bq', 'b8'], ['br', 'd8'], ['bk', 'g8'],
      ['bp', 'f7'], ['bp', 'g7'], ['bp', 'h7'],
      ['wr', 'e2'], ['wq', 'd1'], ['wr', 'e1'], ['wk', 'g1'],
    ], ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Nf6', 'O-O', 'Be7', 'd3', 'O-O', 'c3', 'd6']);

    const wM3 = content.start(domM3.doc, {
      setTimer: clockM3.setTimer, clearTimer: clockM3.clearTimer, now: clockM3.now,
      loc: { pathname: '/game/live/7102' }, chromeApi: api2, storage: storage2,
    });
    await settle(clockM3, 600);
    assert.equal(domM3.doc.querySelector('[data-chessmate-mate]')?.style.display ?? 'none', 'none');
    assert.equal(findOverlay(pageM3.board)?.querySelector('[data-chessmate-mate-seq]') ?? null, null);
    const bodyM3 = domM3.doc.querySelector('[data-chessmate-body]');
    assert.equal(bodyM3.children[2].textContent, '');
    assert.doesNotMatch(bodyM3.textContent, /Forced mate|checkmate/i);

    domM3.doc.querySelector('[data-chessmate-vibe="orthodox"]').click();
    await tick();
    assert.equal(domM3.doc.querySelector('[data-chessmate-mate]').style.display, 'flex');
    assert.equal(domM3.doc.querySelector('[data-chessmate-mate-badge]').textContent, 'MATE IN 3');
    assert.ok(findOverlay(pageM3.board)?.querySelector('[data-chessmate-mate-seq]'));
    assert.equal(domMated.runaway, false);
    assert.equal(domM3.runaway, false);
    assert.ok(pageMated.board);
    wM3.stop();
  } finally {
    content.__resetEngine();
    globalThis.chrome = prevChrome;
    globalThis.MutationObserver = prevMO;
  }
});
