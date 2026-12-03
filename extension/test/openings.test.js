// Tests for curated opening book, transposition lookup, safety guards, persistence, and content/panel integration (issue #37).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  OPENING_KEY, DEFAULT_OPENING, START_FEN, OPENINGS,
  normalizeOpening, openingList, lookupOpeningMove, isOpeningPhase, loadOpening, saveOpening,
} from '../src/openings.js';
import { applyMove, legalMoves, moveFacts, positionKey } from '../src/san.js';
import { sanitize, MAX_WORDS, MAX_CHARS } from '../src/explainer.js';
import { findOverlay } from '../src/overlay.js';
import { createDom, createClock, tick } from './fakedom.js';

const words = (s) => (s.trim() ? s.trim().split(/\s+/).length : 0);
const play = (ucis, start = START_FEN) => ucis.reduce((f, u) => {
  const next = applyMove(f, u);
  assert.ok(next, `illegal move ${u} from ${f}`);
  return next;
}, start);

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

const panelOf = (dom) => dom.doc.querySelector('[data-chessmate-panel]');
const moveOf = (dom) => panelOf(dom)?.children.find((c) => c.getAttribute('data-chessmate-move') !== null);
const bodyOf = (dom) => panelOf(dom)?.children.find((c) => c.getAttribute('data-chessmate-body') !== null);
const bannerOf = (dom) => panelOf(dom)?.children.find((c) => c.getAttribute('data-chessmate-banner'));
const badgeOf = (dom) => panelOf(dom)?.querySelector?.('[data-chessmate-book-badge]') || null;
const openingSelectOf = (dom) => panelOf(dom)?.querySelector?.('[data-chessmate-opening]') || null;

// ---- 1. Registry, prototype safety, and 100% move legality + note format verification ----
test('OPENINGS registry contains all White/Black openings and normalizes prototype/garbage keys safely', () => {
  assert.equal(OPENING_KEY, 'chessmate.opening');
  assert.equal(DEFAULT_OPENING, 'any');

  const expectedIds = [
    'any',
    'italian', 'queens-gambit', 'london', 'kings-gambit', 'fried-liver', 'ruy-lopez', 'vienna', 'english',
    'sicilian', 'caro-kann', 'french', 'kings-indian', 'petrov', 'scandinavian',
  ];
  assert.deepEqual(openingList().map((o) => o.id), expectedIds);
  assert.equal(OPENINGS.any.side, 'both');
  for (const id of expectedIds.slice(1, 9)) assert.equal(OPENINGS[id].side, 'w', id);
  for (const id of expectedIds.slice(9)) assert.equal(OPENINGS[id].side, 'b', id);

  for (const bad of [undefined, null, '', 0, 42, {}, [], ['italian'], 'ITALIAN', 'constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf']) {
    assert.equal(normalizeOpening(bad), DEFAULT_OPENING, String(bad));
    assert.equal(lookupOpeningMove(bad, START_FEN), null, `lookupOpeningMove(${String(bad)})`);
  }
  for (const id of expectedIds) assert.equal(normalizeOpening(id), id);
});

test('every move in every opening line is 100% legal from START_FEN and every note is 1 crisp <=25w sentence', () => {
  let totalMoves = 0;
  let totalEntries = 0;
  for (const [id, def] of Object.entries(OPENINGS)) {
    if (id === 'any') {
      assert.equal(def.book.size, 0);
      continue;
    }
    assert.ok(def.lines.length >= 4, `${id} should cover multiple opponent responses`);
    for (let li = 0; li < def.lines.length; li++) {
      const line = def.lines[li];
      let fen = START_FEN;
      for (let ply = 0; ply < line.moves.length; ply++) {
        const uci = line.moves[ply];
        const legal = legalMoves(fen);
        assert.ok(legal.includes(uci), `${id} line ${li} ply ${ply}: ${uci} must be in legalMoves(${fen})`);
        const mf = moveFacts(fen, uci);
        assert.ok(mf && mf.san, `${id} line ${li} ply ${ply}: moveFacts(${uci})`);
        const next = applyMove(fen, uci);
        assert.ok(next, `${id} line ${li} ply ${ply}: applyMove(${uci})`);
        totalMoves++;
        fen = next;
      }
    }
    assert.ok(def.book.size > 0, `${id} must compile book entries`);
    for (const entry of def.book.values()) {
      totalEntries++;
      assert.equal(entry.openingId, id);
      assert.equal(entry.openingLabel, def.label);
      const w = words(entry.note);
      assert.ok(w >= 5 && w <= 25 && w <= MAX_WORDS, `${id} ${entry.uci} note word count=${w}: ${entry.note}`);
      assert.ok(entry.note.length <= 180 && entry.note.length <= MAX_CHARS, `${id} ${entry.uci} len=${entry.note.length}`);
      assert.equal(entry.note.split(/[.!?]+/).filter(Boolean).length, 1, `${id} ${entry.uci} 1 sentence: ${entry.note}`);
      assert.equal(sanitize(entry.note), entry.note, `${id} ${entry.uci} must pass sanitize() untouched`);
      assert.doesNotMatch(entry.note, /^(?:This move|Playing |It is important|Here(?:'s| is) why)/i);
      assert.doesNotMatch(entry.note, /prepare for action|improve your position|set up future play/i);
    }
  }
  assert.ok(totalMoves >= 300 && totalEntries >= 100);
});

// ---- 2. Lookup: transpositions, color mismatch, illegal rights, tactical override ----
test('lookupOpeningMove: transposition matching, color mismatch, illegal castling, and out-of-book', () => {
  // 'any' -> null
  assert.equal(lookupOpeningMove('any', START_FEN), null);
  assert.equal(lookupOpeningMove('italian', 'garbage'), null);

  // White opening on Black's turn -> null
  const afterE4 = play(['e2e4']);
  assert.equal(lookupOpeningMove('italian', afterE4), null);

  // Black opening on White's turn -> null
  assert.equal(lookupOpeningMove('sicilian', START_FEN), null);
  assert.equal(lookupOpeningMove('sicilian', afterE4).uci, 'c7c5');

  // Transposition 1: 1. e4 Nc6 2. Nf3 e5 reaches the exact same Italian position as 1. e4 e5 2. Nf3 Nc6 -> Bc4
  const transItalian = play(['e2e4', 'b8c6', 'g1f3', 'e7e5']);
  const itRes = lookupOpeningMove('italian', transItalian);
  assert.equal(itRes.uci, 'f1c4');
  assert.equal(itRes.san, 'Bc4');
  assert.equal(itRes.outOfBook, false);
  assert.deepEqual(itRes.move, { from: 'f1', to: 'c4', promotion: null });

  // Transposition 2: Queen's Gambit 1. d4 e6 2. c4 d5 -> Nc3
  const transQgd = play(['d2d4', 'e7e6', 'c2c4', 'd7d5']);
  assert.equal(lookupOpeningMove('queens-gambit', transQgd).uci, 'b1c3');

  // Transposition 3: King's Indian 1. c4 Nf6 2. Nc3 g6 3. d4 -> Bg7, then 4. Nf3 -> O-O
  const transKid1 = play(['c2c4', 'g8f6', 'b1c3', 'g7g6', 'd2d4']);
  assert.equal(lookupOpeningMove('kings-indian', transKid1).uci, 'f8g7');
  const transKid2 = play(['c2c4', 'g8f6', 'b1c3', 'g7g6', 'd2d4', 'f8g7', 'g1f3']);
  assert.equal(lookupOpeningMove('kings-indian', transKid2).uci, 'e8g8');

  // Fried Liver reaches Ng5 -> Nxf7
  const friedLiverPos = play(['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'g8f6', 'f3g5', 'd7d5', 'e4d5', 'f6d5']);
  assert.equal(lookupOpeningMove('fried-liver', friedLiverPos).uci, 'g5f7');

  // Legality verification: if castling rights were lost in an artificial FEN, Ruy Lopez O-O is illegal -> returns null
  const ruyCastleFen = play(['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1b5', 'g8f6']);
  assert.equal(lookupOpeningMove('ruy-lopez', ruyCastleFen).uci, 'e1g1');
  const noCastleFen = ruyCastleFen.replace(' KQkq ', ' kq ');
  assert.equal(positionKey(noCastleFen), positionKey(ruyCastleFen));
  assert.equal(lookupOpeningMove('ruy-lopez', noCastleFen), null);

  // Out of book after opponent weird move 1...a6
  assert.equal(lookupOpeningMove('italian', play(['e2e4', 'a7a6'])), null);
});

test('lookupOpeningMove: Stockfish safety guard overrides forced mates, mate traps, and >150cp losses', () => {
  const italianNc6 = play(['e2e4', 'e7e5', 'g1f3', 'b8c6']); // book move is f1c4
  const mv = (u) => ({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: null });

  // 1. Top line is forced mate (mate > 0) -> tactical-override
  const mateTop = lookupOpeningMove('italian', italianNc6, [
    { best: mv('f3e5'), evalCp: null, mate: 2, multipv: 1 },
    { best: mv('f1c4'), evalCp: 30, mate: null, multipv: 2 },
  ]);
  assert.deepEqual(mateTop, { outOfBook: true, reason: 'tactical-override' });

  // 2. Book move in analysisLines allows forced mate (mate < 0) -> tactical-override
  const mateTrap = lookupOpeningMove('italian', italianNc6, [
    { best: mv('d2d4'), evalCp: 40, mate: null, multipv: 1 },
    { best: mv('f1c4'), evalCp: null, mate: -3, multipv: 2 },
  ]);
  assert.deepEqual(mateTrap, { outOfBook: true, reason: 'tactical-override' });

  // 3. Book move loses >150cp (151cp) vs rank-1 -> tactical-override
  const bigLoss = lookupOpeningMove('italian', italianNc6, [
    { best: mv('d2d4'), evalCp: 180, mate: null, multipv: 1 },
    { best: mv('f1c4'), evalCp: 29, mate: null, multipv: 2 }, // 180 - 29 = 151 > 150
  ]);
  assert.deepEqual(bigLoss, { outOfBook: true, reason: 'tactical-override' });

  // 4. Exactly 150cp loss stays in book (strictly > 150 triggers override)
  const edgeLoss = lookupOpeningMove('italian', italianNc6, [
    { best: mv('d2d4'), evalCp: 180, mate: null, multipv: 1 },
    { best: mv('f1c4'), evalCp: 30, mate: null, multipv: 2 },
  ]);
  assert.equal(edgeLoss.uci, 'f1c4');
  assert.equal(edgeLoss.outOfBook, false);

  // 5. Book move absent from < 5 MultiPV lines stays in book
  const gambitFen = play(['e2e4', 'e7e5']);
  const kgShort = lookupOpeningMove('kings-gambit', gambitFen, [
    { best: mv('g1f3'), evalCp: 300, mate: null, multipv: 1 },
    { best: mv('f1c4'), evalCp: 20, mate: null, multipv: 2 },
  ]);
  assert.equal(kgShort.uci, 'f2f4');
  assert.equal(kgShort.outOfBook, false);

  // 6. Book move absent from 5 MultiPV lines when top.evalCp - tail.evalCp > 150 -> tactical-override
  const absentBigLoss = lookupOpeningMove('italian', italianNc6, [
    { best: mv('f3e5'), evalCp: 350, mate: null, multipv: 1 },
    { best: mv('d2d4'), evalCp: 40, mate: null, multipv: 2 },
    { best: mv('f1b5'), evalCp: 30, mate: null, multipv: 3 },
    { best: mv('b1c3'), evalCp: 20, mate: null, multipv: 4 },
    { best: mv('d2d3'), evalCp: 10, mate: null, multipv: 5 }, // 350 - 10 = 340 > 150
  ]);
  assert.deepEqual(absentBigLoss, { outOfBook: true, reason: 'tactical-override' });

  // 7. Book move absent from 5 MultiPV lines when tail.mate <= 0 -> tactical-override
  const absentTailMate = lookupOpeningMove('italian', italianNc6, [
    { best: mv('d2d4'), evalCp: 20, mate: null, multipv: 1 },
    { best: mv('b1c3'), evalCp: 10, mate: null, multipv: 2 },
    { best: mv('d2d3'), evalCp: 0, mate: null, multipv: 3 },
    { best: mv('a2a3'), evalCp: -50, mate: null, multipv: 4 },
    { best: mv('h2h3'), evalCp: null, mate: -2, multipv: 5 },
  ]);
  assert.deepEqual(absentTailMate, { outOfBook: true, reason: 'tactical-override' });

  // 8. Book move absent from 5 MultiPV lines when top.evalCp - tail.evalCp <= 150 stays in book (sound gambit/system)
  const londonFen = play(['d2d4', 'd7d5']);
  const londonAbsentSound = lookupOpeningMove('london', londonFen, [
    { best: mv('c2c4'), evalCp: 35, mate: null, multipv: 1 },
    { best: mv('g1f3'), evalCp: 25, mate: null, multipv: 2 },
    { best: mv('e2e3'), evalCp: 15, mate: null, multipv: 3 },
    { best: mv('b1c3'), evalCp: 5, mate: null, multipv: 4 },
    { best: mv('c2c3'), evalCp: -10, mate: null, multipv: 5 }, // 35 - (-10) = 45 <= 150
  ]);
  assert.equal(londonAbsentSound.uci, 'c1f4');
  assert.equal(londonAbsentSound.outOfBook, false);

  const kgExactEdge = lookupOpeningMove('kings-gambit', gambitFen, [
    { best: mv('g1f3'), evalCp: 40, mate: null, multipv: 1 },
    { best: mv('f1c4'), evalCp: 20, mate: null, multipv: 2 },
    { best: mv('b1c3'), evalCp: 10, mate: null, multipv: 3 },
    { best: mv('d2d4'), evalCp: 0, mate: null, multipv: 4 },
    { best: mv('a2a3'), evalCp: -110, mate: null, multipv: 5 }, // 40 - (-110) = 150 <= 150
  ]);
  assert.equal(kgExactEdge.uci, 'f2f4');
  assert.equal(kgExactEdge.outOfBook, false);

  // 9. Non-finite rank-1 evalCp does not crash or false-trigger (neither when present nor when absent)
  const nanTop = lookupOpeningMove('italian', italianNc6, [
    { best: mv('d2d4'), evalCp: NaN, mate: null, multipv: 1 },
    { best: mv('f1c4'), evalCp: -200, mate: null, multipv: 2 },
  ]);
  assert.equal(nanTop.uci, 'f1c4');
  const nanTopAbsent = lookupOpeningMove('italian', italianNc6, [
    { best: mv('f3e5'), evalCp: NaN, mate: null, multipv: 1 },
    { best: mv('d2d4'), evalCp: 350, mate: null, multipv: 2 },
    { best: mv('f1b5'), evalCp: 30, mate: null, multipv: 3 },
    { best: mv('b1c3'), evalCp: 20, mate: null, multipv: 4 },
    { best: mv('d2d3'), evalCp: 10, mate: null, multipv: 5 },
    { best: mv('a2a3'), evalCp: 0, mate: null, multipv: 6 },
  ]);
  assert.equal(nanTopAbsent.uci, 'f1c4');
});

// ---- 3. Persistence ----
test('opening persistence: defaults to any, saves under chessmate.opening, handles corrupt values & errors', async () => {
  const store = {};
  const st = { get: async (k) => ({ [k]: store[k] }), set: async (o) => Object.assign(store, o) };
  assert.equal(await loadOpening(st), 'any');
  assert.equal(await saveOpening('london', st), 'london');
  assert.equal(store[OPENING_KEY], 'london');
  assert.equal(await loadOpening(st), 'london');

  for (const bad of ['bogus', '__proto__', 'constructor', 42, null]) {
    assert.equal(await loadOpening({ get: async () => ({ [OPENING_KEY]: bad }) }), 'any');
  }
  assert.equal(await saveOpening('constructor', st), 'any');
  assert.equal(store[OPENING_KEY], 'any');

  const failing = { get: async () => { throw new Error('boom'); }, set: async () => { throw new Error('quota'); } };
  assert.equal(await loadOpening(failing), 'any');
  assert.equal(await saveOpening('sicilian', failing), 'sicilian');
  assert.equal(await loadOpening(null), 'any');
});

// ---- 4. End-to-end content.js integration ----
test('content.js integration: pre-game persistence (0 engine/LLM), loadOpening race, instant turn-1 switch, onChanged sync, tactical & opponent-blunder priority', async () => {
  const prevChrome = globalThis.chrome;
  const prevFetch = globalThis.fetch;
  const prevWorker = globalThis.Worker;
  const prevMO = globalThis.MutationObserver;

  let workersCreated = 0;
  let goCalls = 0;
  let llmCalls = 0;
  let engineScript = 'normal'; // 'normal' | 'tactical_override' | 'opp_blunder'
  const storageListeners = [];
  const store = {};
  let resolveSlowGet = null;
  let holdInitialLoad = true;
  const savedWrites = [];

  const storage = {
    get: (k) => {
      if (holdInitialLoad && k === OPENING_KEY) {
        return new Promise((r) => { resolveSlowGet = () => r({ [OPENING_KEY]: 'french' }); });
      }
      return Promise.resolve(typeof k === 'string' && k in store ? { [k]: store[k] } : {});
    },
    set: async (o) => { savedWrites.push(o); Object.assign(store, o); },
  };

  const api = {
    runtime: {
      getURL: (p) => p,
      sendMessage: async (m) => {
        if (m?.type === 'chessmate:explain') {
          llmCalls++;
          return { text: 'Engine AI explanation.', source: 'llm' };
        }
        return { ok: true };
      },
    },
    storage: {
      local: storage,
      onChanged: { addListener: (fn) => storageListeners.push(fn) },
    },
  };

  globalThis.chrome = api;
  globalThis.fetch = async () => ({ blob: async () => new Blob(['x']), arrayBuffer: async () => new ArrayBuffer(4) });
  globalThis.Worker = class {
    constructor() { workersCreated++; this._fen = ''; }
    postMessage(s) {
      const say = (l) => queueMicrotask(() => this.onmessage && this.onmessage({ data: l }));
      if (s === 'uci') say('uciok');
      else if (s === 'isready') say('readyok');
      else if (s.startsWith('position fen ')) this._fen = s.slice('position fen '.length);
      else if (s === 'stop') say('bestmove d2d4');
      else if (s.startsWith('go')) {
        goCalls++;
        if (engineScript === 'tactical_override') {
          say('info depth 10 multipv 1 score mate 2 pv d2d4 d7d5');
          say('info depth 10 multipv 2 score cp 30 pv e2e4 e7e5');
          say('bestmove d2d4');
        } else if (engineScript === 'opp_blunder') {
          if (this._fen.startsWith('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w')) {
            say('info depth 10 multipv 1 score cp 20 pv e2e4 e7e5');
            say('info depth 10 multipv 2 score cp -40 pv g1f3');
            say('bestmove e2e4');
          } else {
            // After 1...e5 (in Italian book, which wants 2. Nf3), simulate opp blunder where Qh5 wins (+450cp)
            say('info depth 10 multipv 1 score cp 450 pv d1h5 g7g6');
            say('info depth 10 multipv 2 score cp 30 pv g1f3 b8c6');
            say('bestmove d1h5');
          }
        } else {
          // Top engine move is d2d4 (+35), while Italian book move on turn 1 is e2e4 (+30)
          say('info depth 10 multipv 1 score cp 35 pv d2d4 d7d5');
          say('info depth 10 multipv 2 score cp 30 pv e2e4 e7e5');
          say('info depth 10 multipv 3 score cp 20 pv g1f3 d7d5');
          say('bestmove d2d4');
        }
      }
    }
    terminate() {}
  };

  const content = await import('../src/content.js');
  content.__resetEngine();
  const dom = createDom();
  const clock = createClock();
  globalThis.MutationObserver = dom.MutationObserver;

  try {
    // Enable AI in settings to verify opening book skips unnecessary LLM calls
    store['chessmate.settings'] = { useAi: true, apiKey: 'sk-test' };

    const loc = { pathname: '/play/online' };
    const win = {
      innerWidth: 1400, innerHeight: 900,
      _ls: new Map(),
      history: { pushState(_s, _t, u) { loc.pathname = u; }, replaceState(_s, _t, u) { loc.pathname = u; } },
      addEventListener(t, f) { (this._ls.get(t) || this._ls.set(t, new Set()).get(t)).add(f); },
      removeEventListener(t, f) { this._ls.get(t)?.delete(f); },
    };
    dom.doc.defaultView = win;

    const page = dom.makeLivePage({ moveListEmpty: true });
    const lobby = el(dom, 'div', 'sidebar-play-component new-game-index-component');
    lobby.append(el(dom, 'button', 'cc-button-primary', 'Start Game'));
    dom.body.appendChild(lobby);

    const watcher = content.start(dom.doc, {
      setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now,
      loc, win, chromeApi: api, storage,
    });
    await settle(clock, 600);

    // 1. Pre-game lobby: Opening select visible, zero engine/LLM/arrows, slow loadOpening pending
    const sel = openingSelectOf(dom);
    assert.ok(sel && sel.value === 'any');
    assert.equal(workersCreated, 0);
    assert.equal(goCalls, 0);
    assert.equal(llmCalls, 0);
    assert.equal(findOverlay(page.board), null);
    assert.equal(typeof resolveSlowGet, 'function');

    // User selects 'italian' pre-game BEFORE slow initial loadOpening settles
    sel.value = 'italian';
    sel.dispatchEvent({ type: 'change', stopPropagation() {} });
    await tick();
    assert.equal(store[OPENING_KEY], 'italian');
    assert.equal(workersCreated, 0, 'pre-game opening pick keeps zero-engine invariant');
    assert.equal(goCalls, 0);
    assert.equal(llmCalls, 0);
    assert.equal(findOverlay(page.board), null);

    // Slow initial loadOpening('french') resolves late -> MUST NOT revert 'italian'
    holdInitialLoad = false;
    resolveSlowGet();
    await tick();
    assert.equal(sel.value, 'italian', 'openingTouched protects pre-game user selection from stale loadOpening');

    // 2. Game starts at move 0 (White's turn) -> renders Italian Game book move e4 with zero LLM calls
    lobby.remove();
    dom.body.appendChild(el(dom, 'button', 'abort-button', 'Abort'));
    win.history.pushState({}, '', '/game/live/3701');
    await tick();
    await settle(clock, 1200);

    assert.equal(workersCreated, 1);
    assert.equal(goCalls, 1);
    assert.equal(llmCalls, 0, 'book move must skip LLM calls even with useAi: true');
    assert.match(moveOf(dom).textContent, /^e4/);
    assert.equal(badgeOf(dom).textContent, 'Book · Italian Game');
    assert.equal(badgeOf(dom).style.display, 'inline-block');
    assert.ok(bodyOf(dom).textContent.includes('Source: Opening Book'));

    // 3. Instant switch between 'italian' -> 'any' -> 'queens-gambit' on turn 1 (zero new Stockfish calls)
    const goBefore = goCalls;
    sel.value = 'any';
    sel.dispatchEvent({ type: 'change', stopPropagation() {} });
    await tick();
    assert.equal(goCalls, goBefore, 'switching to Any re-uses cached analysis with 0 engine calls');
    assert.match(moveOf(dom).textContent, /^d4/, 'Any switches immediately to cached engine move d4');
    assert.equal(badgeOf(dom).style.display, 'none');
    assert.equal(llmCalls, 1, 'Any triggers AI when useAi: true');

    // Switch back to Italian -> immediately restores e4 + Book badge without calling LLM again
    sel.value = 'italian';
    sel.dispatchEvent({ type: 'change', stopPropagation() {} });
    await tick();
    assert.equal(goCalls, goBefore);
    assert.equal(llmCalls, 1, 'switching back to book skips LLM');
    assert.match(moveOf(dom).textContent, /^e4/);
    assert.equal(badgeOf(dom).textContent, 'Book · Italian Game');
    assert.ok(bodyOf(dom).textContent.includes('Source: Opening Book'));

    // 4. Cross-tab sync via storage.onChanged (switch to Queen's Gambit -> d4 Book · Queen's Gambit; prototype value -> Any)
    for (const fn of storageListeners) fn({ [OPENING_KEY]: { newValue: 'queens-gambit' } }, 'local');
    await tick();
    assert.equal(sel.value, 'queens-gambit');
    assert.match(moveOf(dom).textContent, /^d4/);
    assert.equal(badgeOf(dom).textContent, "Book · Queen's Gambit");

    for (const fn of storageListeners) fn({ [OPENING_KEY]: { newValue: '__proto__' } }, 'local');
    await tick();
    assert.equal(sel.value, 'any');
    assert.equal(badgeOf(dom).style.display, 'none');

    // 5. Tactical safety override: forced mate in analysisLines overrides Italian book move
    watcher.stop();
    content.__resetEngine();
    workersCreated = 0; goCalls = 0; llmCalls = 0;
    engineScript = 'tactical_override';
    store[OPENING_KEY] = 'italian';

    const dom2 = createDom();
    const clock2 = createClock();
    globalThis.MutationObserver = dom2.MutationObserver;
    dom2.makeLivePage({ moveListEmpty: true });
    dom2.body.appendChild(el(dom2, 'button', 'abort-button', 'Abort'));
    const w2 = content.start(dom2.doc, {
      setTimer: clock2.setTimer, clearTimer: clock2.clearTimer, now: clock2.now,
      loc: { pathname: '/game/live/3702' }, chromeApi: api, storage,
    });
    await settle(clock2, 1200);
    assert.match(moveOf(dom2).textContent, /^d4/, 'tactical forced mate overrides book move e4');
    assert.equal(badgeOf(dom2).style.display, 'none', 'book badge hidden on tactical override');
    w2.stop();

    // 6. Opponent blunder overrides opening book
    content.__resetEngine();
    workersCreated = 0; goCalls = 0; llmCalls = 0;
    engineScript = 'opp_blunder';
    store[OPENING_KEY] = 'italian';
    store['chessmate.settings'] = { useAi: false };

    const dom3 = createDom();
    const clock3 = createClock();
    globalThis.MutationObserver = dom3.MutationObserver;
    const p3 = dom3.makeLivePage({ moveListEmpty: true });
    dom3.body.appendChild(el(dom3, 'button', 'abort-button', 'Abort'));
    const w3 = content.start(dom3.doc, {
      setTimer: clock3.setTimer, clearTimer: clock3.clearTimer, now: clock3.now,
      loc: { pathname: '/game/live/3703' }, chromeApi: api, storage,
    });
    await settle(clock3, 1200);
    assert.equal(badgeOf(dom3).textContent, 'Book · Italian Game');

    // White plays 1. e4, then Black plays 1...e5 (in Italian book, but mock flags opp blunder with best Qh5)
    dom3.movePiece('e2', 'e4');
    p3.addMove('e4');
    await tick();
    await settle(clock3, 600);

    dom3.movePiece('e7', 'e5');
    p3.addMove('e5');
    await tick();
    await settle(clock3, 1200);

    assert.equal(bannerOf(dom3)?.getAttribute('data-chessmate-banner'), 'opp');
    assert.match(moveOf(dom3).textContent, /^Qh5/, 'opponent blunder capture takes priority over Italian book (2. Nf3)');
    assert.equal(badgeOf(dom3).style.display, 'none', 'book badge hidden when taking opponent blunder');
    assert.equal(dom3.runaway, false);
    w3.stop();
  } finally {
    content.__resetEngine();
    globalThis.chrome = prevChrome;
    globalThis.fetch = prevFetch;
    globalThis.Worker = prevWorker;
    globalThis.MutationObserver = prevMO;
  }
});

test('content.js: color mismatch falls back to Vibe, stale in-flight LLM never overwrites Book, and <select> causes no MO loop', async () => {
  const prevChrome = globalThis.chrome;
  const prevFetch = globalThis.fetch;
  const prevWorker = globalThis.Worker;
  const prevMO = globalThis.MutationObserver;

  let resolveLlm = null;
  const store = { 'chessmate.opening': 'italian', 'chessmate.settings': { useAi: true, apiKey: 'sk-test' } };
  const api = {
    runtime: {
      getURL: (p) => p,
      sendMessage: (m) => {
        if (m?.type === 'chessmate:explain') return new Promise((r) => { resolveLlm = r; });
        return Promise.resolve({ ok: true });
      },
    },
    storage: {
      local: { get: async (k) => (typeof k === 'string' && k in store ? { [k]: store[k] } : {}), set: async (o) => Object.assign(store, o) },
      onChanged: { addListener: () => {} },
    },
  };

  globalThis.chrome = api;
  globalThis.fetch = async () => ({ blob: async () => new Blob(['x']), arrayBuffer: async () => new ArrayBuffer(4) });
  globalThis.Worker = class {
    postMessage(s) {
      const say = (l) => queueMicrotask(() => this.onmessage && this.onmessage({ data: l }));
      if (s === 'uci') say('uciok');
      else if (s === 'isready') say('readyok');
      else if (s.startsWith('go')) {
        say('info depth 10 multipv 1 score cp 20 pv c7c5 e2e4');
        say('info depth 10 multipv 2 score cp 15 pv e7e5 e2e4');
        say('bestmove c7c5');
      }
    }
    terminate() {}
  };

  const content = await import('../src/content.js');
  content.__resetEngine();
  const dom = createDom();
  const clock = createClock();
  globalThis.MutationObserver = dom.MutationObserver;

  try {
    // Flipped board (user is Black) after 1. e4, while White opening 'italian' is selected -> color mismatch falls back to engine Vibe
    const page = dom.makeLivePage({ moveListEmpty: false, moves: ['e4'] });
    page.board.className = 'board flipped';
    dom.movePiece('e2', 'e4');
    dom.body.appendChild(el(dom, 'button', 'abort-button', 'Abort'));

    const watcher = content.start(dom.doc, {
      setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now,
      loc: { pathname: '/game/live/3704' }, chromeApi: api, storage: api.storage.local,
    });
    await settle(clock, 1200);

    // Color mismatch: Italian (White) on Black's turn falls back to engine move c5, LLM in-flight
    assert.match(moveOf(dom).textContent, /^c5/);
    assert.equal(badgeOf(dom).style.display, 'none');
    assert.equal(typeof resolveLlm, 'function', 'LLM in flight for engine fallback');

    // User switches Opening to 'sicilian' while LLM is in flight -> immediately renders c5 Book · Sicilian Defense
    const sel = openingSelectOf(dom);
    sel.value = 'sicilian';
    sel.dispatchEvent({ type: 'change', stopPropagation() {} });
    await tick();
    assert.equal(badgeOf(dom).textContent, 'Book · Sicilian Defense');
    assert.ok(bodyOf(dom).textContent.includes('Source: Opening Book'));

    // Stale LLM resolves late -> MUST NOT overwrite Opening Book explanation or Source line
    resolveLlm({ text: 'STALE LLM TEXT', source: 'llm' });
    await tick();
    await settle(clock, 300);
    assert.ok(bodyOf(dom).textContent.includes('Source: Opening Book'));
    assert.doesNotMatch(bodyOf(dom).textContent, /STALE LLM TEXT/);
    assert.equal(dom.runaway, false);

    watcher.stop();
  } finally {
    content.__resetEngine();
    globalThis.chrome = prevChrome;
    globalThis.fetch = prevFetch;
    globalThis.Worker = prevWorker;
    globalThis.MutationObserver = prevMO;
  }
});

// ---- 5. Auto-hide phase detection & content.js lifecycle (issue #44) ----
test('isOpeningPhase: pure phase detection across early opening, deep book, middlegame, <24 pieces, and bad FENs', () => {
  // Null / garbage / empty FENs never throw and return false
  for (const bad of [null, undefined, '', 0, 42, {}, [], 'garbage', '8/8/8/8/8/8/8/8 w - - 0 1']) {
    assert.doesNotThrow(() => isOpeningPhase(bad));
    assert.doesNotThrow(() => isOpeningPhase(bad, 0));
    assert.equal(isOpeningPhase(bad), false, `bad FEN without movesCount: ${String(bad)}`);
    assert.equal(isOpeningPhase(bad, 0), false, `bad FEN with movesCount=0: ${String(bad)}`);
  }

  // Starting position and all compiled book entries are in opening phase
  assert.equal(isOpeningPhase(START_FEN, 0), true);
  assert.equal(isOpeningPhase(START_FEN), true);
  for (const [id, def] of Object.entries(OPENINGS)) {
    if (id === 'any') continue;
    for (const line of def.lines) {
      let fen = START_FEN;
      for (let ply = 0; ply < line.moves.length; ply++) {
        assert.equal(isOpeningPhase(fen, ply), true, `${id} ply ${ply} should be opening phase`);
        fen = applyMove(fen, line.moves[ply]);
      }
    }
  }

  // Early opening (moves 1-5, movesCount < 10) stays true even when out of book
  const oddEarly = play(['e2e4', 'a7a6', 'd2d4', 'h7h6', 'g1f3', 'a6a5', 'b1c3', 'h6h5', 'f1c4']); // 9 plies, out of book
  assert.equal(isOpeningPhase(oddEarly, 9), true, 'ply 9 (move 5 White) still in early opening');

  // At ply 10 (movesCount >= 10) and out of book -> false
  const pastFiveOutOfBook = play(['e2e4', 'a7a6', 'd2d4', 'h7h6', 'g1f3', 'a6a5', 'b1c3', 'h6h5', 'f1c4', 'c7c6']); // 10 plies
  assert.equal(isOpeningPhase(pastFiveOutOfBook, 10), false, 'ply 10 out of book hides opening selector');
  assert.equal(isOpeningPhase(pastFiveOutOfBook, 14), false, 'ply 14 out of book hides opening selector');

  // Deep in-book line (Fried Liver at ply 10 before 6. Nxf7) stays visible even with movesCount >= 10 or fullmove > 6
  const friedLiverMove6 = play(['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'g8f6', 'f3g5', 'd7d5', 'e4d5', 'f6d5']);
  assert.equal(isOpeningPhase(friedLiverMove6, 10), true, 'deep in-book Fried Liver at ply 10 stays visible');
  assert.equal(isOpeningPhase(friedLiverMove6.replace(/ 0 1$/, ' 0 10')), true, 'in-book position stays visible even at fullmove 10');

  // Once past the end of Fried Liver book (after 6. Nxf7, ply 11, out of book) -> false
  const afterFriedLiverBook = applyMove(friedLiverMove6, 'g5f7');
  assert.equal(isOpeningPhase(afterFriedLiverBook, 11), false, 'past end of Fried Liver book at ply 11 hides');

  // When movesCount is omitted (or null/NaN/negative), falls back to FEN fullmove > 6
  const fenMove6 = pastFiveOutOfBook.replace(/ 0 1$/, ' 0 6');
  const fenMove7 = pastFiveOutOfBook.replace(/ 0 1$/, ' 0 7');
  assert.equal(isOpeningPhase(fenMove6), true, 'fullmove 6 without movesCount stays visible');
  assert.equal(isOpeningPhase(fenMove7), false, 'fullmove 7 without movesCount and out of book hides');
  assert.equal(isOpeningPhase(fenMove7, null), false, 'null movesCount falls back to fullmove > 6');
  assert.equal(isOpeningPhase(fenMove7, NaN), false, 'NaN movesCount falls back to fullmove > 6');
  assert.equal(isOpeningPhase(fenMove7, -1), false, 'negative movesCount falls back to fullmove > 6');

  // Fewer than 24 pieces (endgame / heavily simplified position) always returns false, even with movesCount=0 or fullmove=1
  const endgameFen = '4k3/8/8/8/8/8/8/4K2R w K - 0 1';
  assert.equal(isOpeningPhase(endgameFen), false, 'endgame with 3 pieces hides');
  assert.equal(isOpeningPhase(endgameFen, 0), false, 'endgame with movesCount=0 hides');
  // Boundary: 23 pieces -> false; 24 pieces early -> true; 24 pieces ply >= 10 out of book -> false
  const exact23 = 'rnbqkbnr/ppp5/8/8/8/8/PPPP4/RNBQKBNR w KQkq - 0 1'; // 8+3 + 4+8 = 23
  const exact24 = 'rnbqkbnr/pppp4/8/8/8/8/PPPP4/RNBQKBNR w KQkq - 0 1'; // 8+4 + 4+8 = 24
  assert.equal(isOpeningPhase(exact23, 2), false, '23 pieces (< 24) returns false');
  assert.equal(isOpeningPhase(exact24, 4), true, '24 pieces in early opening returns true');
  assert.equal(isOpeningPhase(exact24, 10), false, '24 pieces past move 5 and out of book returns false');
});

test('content.js auto-hides Opening selector past opening phase and re-shows on game-over / lobby / new game (issue #44)', async () => {
  const prevChrome = globalThis.chrome;
  const prevFetch = globalThis.fetch;
  const prevWorker = globalThis.Worker;
  const prevMO = globalThis.MutationObserver;

  const store = { [OPENING_KEY]: 'fried-liver', 'chessmate.settings': { useAi: false } };
  const api = {
    runtime: { getURL: (p) => p, sendMessage: async () => ({ ok: true }) },
    storage: {
      local: { get: async (k) => (typeof k === 'string' && k in store ? { [k]: store[k] } : {}), set: async (o) => Object.assign(store, o) },
      onChanged: { addListener: () => {} },
    },
  };
  globalThis.chrome = api;
  globalThis.fetch = async () => ({ blob: async () => new Blob(['x']), arrayBuffer: async () => new ArrayBuffer(4) });
  globalThis.Worker = class {
    postMessage(s) {
      const say = (l) => queueMicrotask(() => this.onmessage && this.onmessage({ data: l }));
      if (s === 'uci') say('uciok');
      else if (s === 'isready') say('readyok');
      else if (s.startsWith('go')) {
        say('info depth 10 multipv 1 score cp 35 pv e2e4 e7e5');
        say('bestmove e2e4');
      }
    }
    terminate() {}
  };

  const content = await import('../src/content.js');
  content.__resetEngine();
  const dom = createDom();
  const clock = createClock();
  globalThis.MutationObserver = dom.MutationObserver;

  const openingRowOf = (d) => panelOf(d)?.querySelector?.('[data-chessmate-opening-row]') || null;
  const capMove = (from, to) => {
    if (dom.pieces[to]) dom.pieces[to].remove();
    dom.movePiece(from, to);
  };

  try {
    const loc = { pathname: '/play/online' };
    const win = {
      innerWidth: 1400, innerHeight: 900,
      _ls: new Map(),
      history: { pushState(_s, _t, u) { loc.pathname = u; }, replaceState(_s, _t, u) { loc.pathname = u; } },
      addEventListener(t, f) { (this._ls.get(t) || this._ls.set(t, new Set()).get(t)).add(f); },
      removeEventListener(t, f) { this._ls.get(t)?.delete(f); },
    };
    dom.doc.defaultView = win;

    const page = dom.makeLivePage({ moveListEmpty: true });
    const lobby = el(dom, 'div', 'sidebar-play-component new-game-index-component');
    lobby.append(el(dom, 'button', 'cc-button-primary', 'Start Game'));
    dom.body.appendChild(lobby);

    const watcher = content.start(dom.doc, {
      setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now,
      loc, win, chromeApi: api, storage: api.storage.local,
    });
    await settle(clock, 500);

    // 1. Pre-game lobby: Opening selector visible
    assert.equal(openingRowOf(dom)?.style.display, 'flex', 'pre-game lobby shows Opening selector');

    // 2. Start live game -> play Fried Liver sequence up to ply 10 (deep in-book move 6: Nxf7)
    lobby.remove();
    const abortBtn = el(dom, 'button', 'abort-button', 'Abort');
    dom.body.appendChild(abortBtn);
    win.history.pushState({}, '', '/game/live/4401');
    await tick();
    await settle(clock, 600);
    assert.equal(openingRowOf(dom)?.style.display, 'flex', 'move 0 shows Opening selector');

    const friedLiverSteps = [
      ['e2', 'e4', 'e4'],
      ['e7', 'e5', 'e5'],
      ['g1', 'f3', 'Nf3'],
      ['b8', 'c6', 'Nc6'],
      ['f1', 'c4', 'Bc4'],
      ['g8', 'f6', 'Nf6'],
      ['f3', 'g5', 'Ng5'],
      ['d7', 'd5', 'd5'],
      ['e4', 'd5', 'exd5'],
    ];
    for (const [f, t, san] of friedLiverSteps) {
      capMove(f, t);
      page.addMove(san);
      await tick();
      await settle(clock, 300);
      assert.equal(openingRowOf(dom)?.style.display, 'flex', `early/in-book move ${san} keeps Opening selector visible`);
    }

    // Ply 10: 5...Nxd5 -> still in Fried Liver book for 6. Nxf7 -> MUST stay visible!
    capMove('f6', 'd5');
    page.addMove('Nxd5');
    await tick();
    await settle(clock, 800);
    assert.equal(openingRowOf(dom)?.style.display, 'flex', 'deep in-book position at ply 10 keeps Opening selector visible');

    // Ply 11: 6. Nxf7 (opponent's turn, past end of book) -> auto-hides immediately on opponent's turn!
    capMove('g5', 'f7');
    page.addMove('Nxf7');
    await tick();
    await settle(clock, 300);
    assert.equal(openingRowOf(dom)?.style.display, 'none', 'hides immediately on opponent turn once past opening book');

    // Ply 12: 6...Kxf7 (user's turn, out of book) -> stays hidden on user's turn!
    capMove('e8', 'f7');
    page.addMove('Kxf7');
    await tick();
    await settle(clock, 800);
    assert.equal(openingRowOf(dom)?.style.display, 'none', 'stays hidden in middlegame on user turn');
    assert.equal(dom.runaway, false, 'no MO feedback loop when opening row hides');

    // 3. Game-over modal appears -> deactivates with keepBar=true -> re-shows Opening selector on Ready bar!
    const gameOver = el(dom, 'div', 'game-over-modal-component', 'Checkmate');
    dom.body.appendChild(gameOver);
    await tick();
    await settle(clock, 300);
    assert.equal(openingRowOf(dom)?.style.display, 'flex', 'game-over modal re-shows Opening selector for next game');

    // 4. Return to lobby, then start a fresh live game -> Opening selector visible
    gameOver.remove();
    abortBtn.remove();
    dom.body.appendChild(lobby);
    win.history.pushState({}, '', '/play/online');
    await tick();
    await settle(clock, 300);
    assert.equal(openingRowOf(dom)?.style.display, 'flex', 'lobby re-shows Opening selector');

    lobby.remove();
    for (const c of [...page.ml.children]) c.remove();
    for (const c of [...page.board.children]) c.remove();
    const resetBoard = dom.makeBoard();
    for (const c of [...resetBoard.children]) page.board.appendChild(c);
    dom.body.appendChild(abortBtn);
    win.history.pushState({}, '', '/game/live/4402');
    await tick();
    await settle(clock, 400);
    assert.equal(openingRowOf(dom)?.style.display, 'flex', 'new live game at move 0 keeps Opening selector visible');

    // 5. Endgame board (< 24 pieces) even at moves=[] on /analysis hides Opening selector, then reset to 32 pieces re-shows it
    abortBtn.remove();
    for (const sq of ['a7', 'b7', 'c7', 'd7', 'f7', 'g7', 'h7', 'a2', 'b2', 'c2']) {
      if (dom.pieces[sq]) { dom.pieces[sq].remove(); delete dom.pieces[sq]; }
    }
    win.history.pushState({}, '', '/analysis');
    await tick();
    await settle(clock, 300);
    assert.equal(openingRowOf(dom)?.style.display, 'none', 'endgame (< 24 pieces) hides Opening selector even with 0 moves');

    // Restore 32 pieces (analysis board reset) -> re-shows Opening selector
    for (const c of [...page.board.children]) c.remove();
    const freshBoard = dom.makeBoard();
    for (const c of [...freshBoard.children]) page.board.appendChild(c);
    await tick();
    await settle(clock, 300);
    assert.equal(openingRowOf(dom)?.style.display, 'flex', 'analysis reset to full board re-shows Opening selector');
    assert.equal(dom.runaway, false);

    watcher.stop();
  } finally {
    content.__resetEngine();
    globalThis.chrome = prevChrome;
    globalThis.fetch = prevFetch;
    globalThis.Worker = prevWorker;
    globalThis.MutationObserver = prevMO;
  }
});
