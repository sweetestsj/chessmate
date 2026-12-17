import test from 'node:test';
import assert from 'node:assert/strict';
import { createBlunderTracker, explainBlunderReason, bannerText, classify } from '../src/blunder.js';
import { applyMove, positionKey, sanOf } from '../src/san.js';
import { LANG_KEY } from '../src/i18n.js';
import { COACHING_MODE_KEY, DEFAULT_COACHING_MODE } from '../src/feedback.js';
import { MODE_KEY, DEFAULT_MODE } from '../src/modes.js';
import { HINT_LEVEL_KEY, DEFAULT_HINT_LEVEL } from '../src/hints.js';
import { SETTINGS_KEY } from '../src/rationale.js';
import { createPanel, findPanel } from '../src/panel.js';
import { createDom, createClock, tick } from './fakedom.js';
import { realEngine } from './sf-helper.js';

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const AFTER_D4_E5_DXE5 = 'rnbqkbnr/pppp1ppp/8/4P3/8/8/PPP1PPPP/RNBQKBNR b KQkq - 0 2';

const wordCount = (s) => (s ? s.trim().split(/\s+/).filter(Boolean).length : 0);
const hasSquareToken = (s) => /\b[a-h][1-8]\b/.test(s || '');
const hasMoveSanToken = (s) => /\b([KQRBN][a-h]?[1-8]?x?[a-h][1-8][+#]?|[a-h]x[a-h][1-8](?:=[QRBN])?[+#]?|O-O(?:-O)?[+#]?)\b/.test(s || '');

function playMoves(startFen, ucis) {
  const fens = [startFen];
  const sans = [];
  for (const u of ucis) {
    const cur = fens[fens.length - 1];
    sans.push(sanOf(cur, u));
    fens.push(applyMove(cur, u));
  }
  return { fens, sans };
}

async function settle(clock, totalMs = 450, stepMs = 50) {
  for (let i = 0; i < totalMs; i += stepMs) {
    clock.advance(stepMs);
    await tick();
  }
}

const el = (dom, tag, cls, txt) => {
  const n = dom.doc.createElement(tag);
  if (cls) n.className = cls;
  if (txt !== undefined) n.textContent = txt;
  return n;
};

const findOverlay = (board) => board?.children?.find((c) => c.getAttribute?.('data-chessmate-overlay') !== null) || null;

// ---- 1. Unit tests for explainBlunderReason() across all tactical motifs, EN/KO, word cap & edge cases ----
test('explainBlunderReason: allowed mate in N, missed mate, hung pieces, fork, pin, skewer, discovered check, trade loss, material drop (EN & KO <= 12w)', () => {
  // 1a. Allows forced checkmate in N (mate in 1 and mate in 2) + mate without count
  const mate2User = { kind: 'user', after: { cp: -10000, mate: -2 }, classification: { level: 'blunder', allowedMate: true, lossCp: 0 } };
  assert.equal(explainBlunderReason(mate2User, { lang: 'en' }), 'allows mate in 2');
  assert.equal(explainBlunderReason(mate2User, { lang: 'ko' }), '2수 메이트 허용');

  const mate1Opp = {
    kind: 'opp',
    fen: 'rnbqkbnr/pppp1ppp/8/4p3/6P1/5P2/PPPPP2P/RNBQKBNR b KQkq - 0 2',
    move: { uci: 'g2g4', from: 'g2', to: 'g4', san: 'g4' },
    best: { uci: 'd8h4', san: 'Qh4#' },
    after: { cp: -10000, mate: -1 },
    classification: { level: 'blunder', allowedMate: true, lossCp: 0 },
  };
  assert.equal(explainBlunderReason(mate1Opp, { lang: 'en', revealMove: true }), 'allows mate in 1');
  assert.equal(explainBlunderReason(mate1Opp, { lang: 'en', revealMove: false }), 'allows mate in 1');
  assert.equal(explainBlunderReason(mate1Opp, { lang: 'ko', revealMove: false }), '1수 메이트 허용');

  const mateGeneric = { kind: 'user', classification: { level: 'blunder', allowedMate: true, lossCp: 0 } };
  assert.equal(explainBlunderReason(mateGeneric, { lang: 'en' }), 'allows forced checkmate');
  assert.equal(explainBlunderReason(mateGeneric, { lang: 'ko' }), '체크메이트 허용');

  // 1b. Missed forced mate (user & opp)
  const missedUser = { kind: 'user', classification: { level: 'blunder', missedMate: true, lossCp: 0 }, best: { san: 'Qxd8#' } };
  const missedOpp = { kind: 'opp', before: { mate: 2 }, after: { cp: 150, mate: null }, classification: { level: 'blunder', missedMate: true, lossCp: 0 } };
  assert.equal(explainBlunderReason(missedUser, { lang: 'en' }), 'missed forced mate');
  assert.equal(explainBlunderReason(missedUser, { lang: 'ko' }), '메이트 기회 놓침');
  assert.equal(explainBlunderReason(missedOpp, { lang: 'en', revealMove: false }), 'missed forced mate');
  assert.equal(explainBlunderReason(missedOpp, { lang: 'ko', revealMove: false }), '메이트 기회 놓침');

  // 1c. Hung / undefended piece (user moved piece, user other piece left undefended, opp piece, and fallback scan without refutation)
  const fenAfterQg5 = applyMove(AFTER_D4_E5_DXE5, 'd8g5');
  const qHungUser = {
    kind: 'user', fen: fenAfterQg5, prevFen: AFTER_D4_E5_DXE5,
    move: { uci: 'd8g5', from: 'd8', to: 'g5', san: 'Qg5' },
    refutation: { uci: 'c1g5', san: 'Bxg5' },
    classification: { level: 'blunder', lossCp: 850, drop: 0.45 },
  };
  assert.equal(explainBlunderReason(qHungUser, { lang: 'en', revealMove: true }), 'hung your queen on g5');
  assert.equal(explainBlunderReason(qHungUser, { lang: 'ko', revealMove: true }), 'g5에 퀸을 공짜로 내줌');
  // Without refutation supplied, legal scan still detects the hung queen
  const qHungNoRefute = { ...qHungUser, refutation: null };
  assert.equal(explainBlunderReason(qHungNoRefute, { lang: 'en', revealMove: true }), 'hung your queen on g5');

  const qHungOpp = {
    kind: 'opp', fen: fenAfterQg5, prevFen: AFTER_D4_E5_DXE5,
    move: { uci: 'd8g5', from: 'd8', to: 'g5', san: 'Qg5' },
    best: { uci: 'c1g5', san: 'Bxg5' },
    classification: { level: 'blunder', lossCp: 850, drop: 0.45 },
  };
  assert.equal(explainBlunderReason(qHungOpp, { lang: 'en', revealMove: true }), 'left their queen undefended');
  assert.equal(explainBlunderReason(qHungOpp, { lang: 'en', revealMove: false }), 'left their queen undefended');
  assert.equal(explainBlunderReason(qHungOpp, { lang: 'ko', revealMove: true }), '퀸을 무방비로 노출');

  // User moves knight away from d2, leaving rook on f2 undefended against Qa2
  const leftRookFen = '4k3/8/8/8/8/8/q2N1R2/7K w - - 0 1';
  const afterLeftRookFen = applyMove(leftRookFen, 'd2b3');
  const leftRookVerdict = {
    kind: 'user', fen: afterLeftRookFen, prevFen: leftRookFen,
    move: { uci: 'd2b3', from: 'd2', to: 'b3', san: 'Nb3' },
    refutation: { uci: 'a2f2', san: 'Qxf2' },
    classification: { level: 'blunder', lossCp: 500 },
  };
  assert.equal(explainBlunderReason(leftRookVerdict, { lang: 'en', revealMove: true }), 'left your rook on f2 undefended');
  assert.equal(explainBlunderReason(leftRookVerdict, { lang: 'en', revealMove: false }), 'left your rook undefended');
  assert.equal(explainBlunderReason(leftRookVerdict, { lang: 'ko', revealMove: true }), 'f2에 룩을 무방비로 방치');
  assert.equal(explainBlunderReason(leftRookVerdict, { lang: 'ko', revealMove: false }), '룩을 무방비로 방치');

  // 1d. Fork refutation (Knight fork Nc7+ forking King e8 and Rook a8)
  const forkAfterFen = 'r3k3/pp1p1ppp/6n1/1N6/8/8/PPP2PPP/3RK3 w - - 1 2';
  const forkUser = {
    kind: 'user', fen: forkAfterFen,
    move: { uci: 'e7g6', from: 'e7', to: 'g6', san: 'Ng6' },
    refutation: { uci: 'b5c7', san: 'Nc7+' },
    pv: ['b5c7', 'e8e7', 'c7a8'],
    classification: { level: 'blunder', lossCp: 616 },
  };
  const forkOpp = { ...forkUser, kind: 'opp', best: { uci: 'b5c7', san: 'Nc7+' } };
  assert.equal(explainBlunderReason(forkUser, { lang: 'en', revealMove: true }), 'allows a fork');
  assert.equal(explainBlunderReason(forkUser, { lang: 'ko', revealMove: true }), '포크 허용');
  assert.equal(explainBlunderReason(forkOpp, { lang: 'en', revealMove: false }), 'allows a fork');
  assert.equal(explainBlunderReason(forkOpp, { lang: 'ko', revealMove: false }), '포크 허용');

  // 1e. Pin refutation (Bb5 pinning Nc6 to Ke8)
  const pinAfterFen = 'r1bqkbnr/ppp2ppp/2np4/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 0 3';
  const pinVerdict = {
    kind: 'user', fen: pinAfterFen,
    move: { uci: 'd7d6', from: 'd7', to: 'd6', san: 'd6' },
    refutation: { uci: 'f1b5', san: 'Bb5' },
    classification: { level: 'soft_blunder', lossCp: 140 },
  };
  assert.equal(explainBlunderReason(pinVerdict, { lang: 'en', revealMove: true }), 'allows a pin');
  assert.equal(explainBlunderReason(pinVerdict, { lang: 'ko', revealMove: true }), '핀 허용');

  // 1f. Skewer refutation (Re1+ skewering Ke5 behind undefended Qe8)
  const skewerFen = '4q3/8/8/4k3/8/8/8/3R2K1 w - - 0 1';
  const skewerVerdict = {
    kind: 'opp', fen: skewerFen,
    move: { uci: 'f5e5', from: 'f5', to: 'e5', san: 'Ke5' },
    best: { uci: 'd1e1', san: 'Re1+' },
    classification: { level: 'blunder', lossCp: 900 },
  };
  assert.equal(explainBlunderReason(skewerVerdict, { lang: 'en', revealMove: false }), 'allows a skewer');
  assert.equal(explainBlunderReason(skewerVerdict, { lang: 'ko', revealMove: false }), '스큐어 허용');

  // 1g. Discovered check refutation (Nf6+ uncovering Re1->Ke8 without immediate hang/fork)
  const discFen = '4k3/8/8/8/4N3/8/8/4R1K1 w - - 0 1';
  const discVerdict = {
    kind: 'user', fen: discFen,
    move: { uci: 'd8e8', from: 'd8', to: 'e8', san: 'Ke8' },
    refutation: { uci: 'e4f6', san: 'Nf6+' },
    classification: { level: 'blunder', lossCp: 500 },
  };
  assert.equal(explainBlunderReason(discVerdict, { lang: 'en' }), 'allows discovered check');
  assert.equal(explainBlunderReason(discVerdict, { lang: 'ko' }), '디스커버드 체크 허용');

  // 1h. Winning capture / losing exchange / losing bishop
  const bishopLossFen = applyMove('r1bq1rk1/pp3ppp/2np1n2/2b1p3/2B1P3/P1NP1N1P/1PP2PP1/R1BQ1RK1 b - - 0 8', 'c8g4');
  const bishopLossV = {
    kind: 'user', fen: bishopLossFen,
    move: { uci: 'c8g4', from: 'c8', to: 'g4', san: 'Bg4' },
    refutation: { uci: 'h3g4', san: 'hxg4' },
    classification: { level: 'blunder', lossCp: 429 },
  };
  assert.equal(explainBlunderReason(bishopLossV, { lang: 'en' }), 'loses the bishop');
  assert.equal(explainBlunderReason(bishopLossV, { lang: 'ko' }), '비숍 손실');

  // Exchange loss (Rook on d5 taken by Bishop on b3, defended by Queen on d8)
  const exchFen = '3qk3/8/8/3r4/8/1B6/8/4K3 w - - 0 1';
  const exchUser = {
    kind: 'user', fen: exchFen,
    move: { uci: 'd8d5', from: 'd8', to: 'd5', san: 'Rd5' },
    refutation: { uci: 'b3d5', san: 'Bxd5' },
    classification: { level: 'soft_blunder', lossCp: 190 },
  };
  const exchOpp = { ...exchUser, kind: 'opp', best: { uci: 'b3d5', san: 'Bxd5' } };
  assert.equal(explainBlunderReason(exchUser, { lang: 'en' }), 'loses the exchange');
  assert.equal(explainBlunderReason(exchOpp, { lang: 'en' }), 'loses an exchange');
  assert.equal(explainBlunderReason(exchUser, { lang: 'ko' }), '익스체인지 손실');

  // 1i. Pure positional/eval drop (human-language impact, zero ~X.Y pawns)
  const drop2 = { kind: 'opp', classification: { level: 'soft_blunder', lossCp: 205 } };
  const drop1 = { kind: 'opp', classification: { level: 'soft_blunder', lossCp: 105 } };
  assert.equal(explainBlunderReason(drop2, { lang: 'en' }), 'hands you a clear advantage');
  assert.equal(explainBlunderReason(drop2, { lang: 'ko' }), '분명한 이점을 넘겨줌');
  assert.equal(explainBlunderReason(drop1, { lang: 'en' }), 'hands you a clear advantage');

  // 1j. Length cap <= 12 words across ALL examples in EN and KO
  const samples = [
    mate2User, mate1Opp, mateGeneric, missedUser, missedOpp,
    qHungUser, qHungOpp, leftRookVerdict, forkUser, forkOpp,
    pinVerdict, skewerVerdict, discVerdict, bishopLossV, exchUser, exchOpp, drop2, drop1,
  ];
  for (const s of samples) {
    for (const lang of ['en', 'ko']) {
      for (const revealMove of [true, false]) {
        const r = explainBlunderReason(s, { lang, revealMove });
        assert.ok(r.length > 0, `expected non-empty reason for ${JSON.stringify(s.move || s.classification)}`);
        assert.ok(wordCount(r) <= 12, `reason "${r}" exceeded 12 words (${wordCount(r)})`);
        if (!revealMove) {
          assert.equal(hasSquareToken(r), false, `revealMove:false leaked square in "${r}"`);
          assert.equal(hasMoveSanToken(r), false, `revealMove:false leaked SAN in "${r}"`);
        }
      }
    }
  }

  // 1k. Bad/null/ok inputs never throw and return ''
  for (const bad of [null, undefined, '', 42, {}, { fen: 'garbage', move: 'bad' }, { variant: 'ok', kind: 'user', san: 'Nf3' }, { variant: 'alt_good', san: 'd4' }]) {
    assert.equal(explainBlunderReason(bad), '');
  }
});

// ---- 2. bannerText() checks: allowedMate, missedMate, soft/hard user/opp, revealMove:false ----
test('bannerText: incorporates concise why explanation cleanly for user & opp hard/soft blunders with zero spoilers on revealMove:false', () => {
  const userMate2 = {
    kind: 'user', severity: 'blunder',
    after: { cp: -10000, mate: -2 },
    best: { san: 'Kg1' },
    classification: classify({ cp: 50 }, { mate: -2 }),
  };
  assert.equal(bannerText(userMate2, { lang: 'en' }), 'Blunder — allows mate in 2 (better: Kg1)');
  assert.equal(bannerText(userMate2, { lang: 'ko' }), '블런더 — 2수 메이트 허용 (최선: Kg1)');

  const forkFen = 'r3k3/pp1p1ppp/6n1/1N6/8/8/PPP2PPP/3RK3 w - - 1 2';
  const oppForkSoft = {
    kind: 'opp', severity: 'soft_blunder',
    fen: forkFen,
    move: { uci: 'e7g6', from: 'e7', to: 'g6', san: 'Ng6' },
    best: { uci: 'b5c7', san: 'Nc7+' },
    classification: { level: 'soft_blunder', drop: 0.16, lossCp: 160 },
  };
  assert.equal(
    bannerText(oppForkSoft, { revealMove: false, lang: 'en' }),
    'Opponent slipped — allows a fork. Find the best reply!',
  );
  assert.equal(
    bannerText(oppForkSoft, { revealMove: false, lang: 'ko' }),
    '상대 실수 — 포크 허용. 최선수를 찾아보세요!',
  );
  assert.equal(
    bannerText(oppForkSoft, { revealMove: true, lang: 'en' }),
    'Opponent slipped — allows a fork! Play Nc7+',
  );
  assert.doesNotMatch(bannerText(oppForkSoft, { revealMove: false, lang: 'en' }), /Nc7|c7/);

  // revealMove: false on user hung queen omits 'on g5' square too
  const fenAfterQg5 = applyMove(AFTER_D4_E5_DXE5, 'd8g5');
  const qUser = {
    kind: 'user', severity: 'blunder',
    fen: fenAfterQg5, prevFen: AFTER_D4_E5_DXE5,
    move: { uci: 'd8g5', from: 'd8', to: 'g5', san: 'Qg5' },
    best: { san: 'Nc6' },
    refutation: { uci: 'c1g5', san: 'Bxg5' },
    classification: { level: 'blunder', lossCp: 850, drop: 0.45 },
  };
  assert.equal(bannerText(qUser, { revealMove: true, lang: 'en' }), 'Blunder — hung your queen on g5 (better: Nc6)');
  assert.equal(bannerText(qUser, { revealMove: false, lang: 'en' }), 'Blunder — hung your queen (better: Nc6)');
  assert.doesNotMatch(bannerText(qUser, { revealMove: false, lang: 'en' }), /Bxg5|\bg5\b/);
});

// ---- 3. panel.js MO-idempotency and wrapped banner height in place() ----
test('panel.js: wrapped blunder+reason banner keeps banner plain-text, syncs tooltip, is MO-idempotent, and prevents bottom clipping in place()', () => {
  const dom = createDom();
  const board = dom.makeBoard();
  dom.body.appendChild(board);
  dom.doc.defaultView.innerWidth = 500;
  dom.doc.defaultView.innerHeight = 680;
  dom.rect = () => ({ left: 20, right: 460, top: 500, bottom: 760, width: 440, height: 260 });

  const panel = createPanel({ doc: dom.doc, getBoard: () => board });
  panel.setWarning('Live game vs a person: engine help violates chess.com fair-play policy');
  panel.setBanner({ kind: 'user', text: 'Blunder — gives up a decisive advantage' });
  const shortTop = parseFloat(findPanel(dom.doc).style.top);

  const longText = 'Blunder — hung your queen on g5 while exposing your king to an attack (better: Nc6)';
  panel.setBanner({ kind: 'user', text: longText });

  const root = findPanel(dom.doc);
  const banner = root.querySelector('[data-chessmate-banner]');
  assert.ok(banner);
  assert.equal(banner.children.length, 0, 'banner remains pure text node (XSS safe)');
  assert.equal(banner.textContent, `⚠ ${longText}`);
  assert.equal(banner.getAttribute('title'), `⚠ ${longText}`, 'tooltip synced for clipped/wrapped banners');

  // Re-applying same banner does not duplicate elements or mutate unnecessarily
  const snapshot = banner.textContent;
  panel.setBanner({ kind: 'user', text: longText });
  assert.equal(root.querySelectorAll('[data-chessmate-banner]').length, 1);
  assert.equal(banner.textContent, snapshot);

  // Height estimate accounts for wrapped 2-3 line banner (68px instead of 48px -> 20px higher clamp top)
  const wrappedTop = parseFloat(root.style.top);
  assert.equal(shortTop - wrappedTop, 20, 'place() increases estimated height for wrapped blunder+reason banner');
  assert.ok(wrappedTop + 238 <= 680 - 8 + 1, `wrapped blunder banner top=${wrappedTop} would clip viewport bottom`);
});

// ---- 4. content.js E2E: live Hint Ladder / Point coaching spoiler protection, EN|KO 0ms toggle, defaults preserved ----
test('content.js E2E: user & opp blunder reasons work across Hint Ladder (Piece/Idea/Arrow), Point coaching, and live EN|KO toggle with 0 extra engine calls & defaults preserved', async () => {
  const prevChrome = globalThis.chrome;
  const prevFetch = globalThis.fetch;
  const prevWorker = globalThis.Worker;
  const prevMO = globalThis.MutationObserver;

  const store = { [SETTINGS_KEY]: { useAi: false } };
  let goCalls = 0;

  const evalByFen = new Map();
  const qg5Before = AFTER_D4_E5_DXE5; // Black to move
  const qg5After = applyMove(qg5Before, 'd8g5'); // White to move, Bxg5 wins Q
  const gAfterBxg5 = applyMove(qg5After, 'c1g5');

  evalByFen.set(positionKey(START), { evalCp: 20, best: 'e2e4' });
  evalByFen.set(positionKey(applyMove(START, 'd2d4')), { evalCp: -20, best: 'e7e5' });
  evalByFen.set(positionKey(applyMove(applyMove(START, 'd2d4'), 'e7e5')), { evalCp: 20, best: 'd4e5' });
  evalByFen.set(positionKey(qg5Before), { evalCp: -30, best: 'b8c6' });
  evalByFen.set(positionKey(qg5After), { evalCp: 900, best: 'c1g5', pv: ['c1g5', 'f8e7'] });
  evalByFen.set(positionKey(gAfterBxg5), { evalCp: -900, best: 'f8e7' });

  const storage = {
    get: async (k) => (typeof k === 'string' && k in store ? { [k]: store[k] } : {}),
    set: async (o) => Object.assign(store, o),
  };
  const api = {
    runtime: { getURL: (p) => p, sendMessage: async () => ({ ok: true }) },
    storage: { local: storage, onChanged: { addListener: () => {} } },
  };
  globalThis.chrome = api;
  globalThis.fetch = async () => ({ blob: async () => new Blob(['x']), arrayBuffer: async () => new ArrayBuffer(4) });
  globalThis.Worker = class {
    constructor() { this.fen = ''; }
    postMessage(s) {
      const say = (l) => queueMicrotask(() => this.onmessage && this.onmessage({ data: l }));
      if (s === 'uci') say('uciok');
      else if (s === 'isready') say('readyok');
      else if (s.startsWith('position fen ')) this.fen = s.slice('position fen '.length).trim();
      else if (s.startsWith('go')) {
        goCalls++;
        const r = evalByFen.get(positionKey(this.fen)) || { evalCp: 0, best: 'a7a6' };
        const pv = Array.isArray(r.pv) ? r.pv.join(' ') : r.best;
        say(`info depth 10 multipv 1 score cp ${r.evalCp} pv ${pv}`);
        say(`bestmove ${r.best}`);
      }
    }
    terminate() {}
  };

  const content = await import('../src/content.js');
  content.__resetEngine();

  try {
    // 4a. Default modes preserved ('full' coaching, 'orthodox' play mode, 'full' hint level)
    assert.equal(DEFAULT_COACHING_MODE, 'full');
    assert.equal(DEFAULT_MODE, 'orthodox');
    assert.equal(DEFAULT_HINT_LEVEL, 'full');

    const dom = createDom();
    const clock = createClock();
    globalThis.MutationObserver = dom.MutationObserver;
    const page = dom.makeLivePage({ moveListEmpty: false, moves: ['d4', 'e5', 'dxe5'] });
    dom.movePiece('d2', 'd4'); dom.movePiece('e7', 'e5');
    dom.pieces.e5?.remove?.(); dom.movePiece('d4', 'e5');
    dom.body.appendChild(el(dom, 'button', 'abort-button', 'Abort'));

    const w = content.start(dom.doc, {
      setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now,
      loc: { pathname: '/game/live/8101' }, chromeApi: api, storage,
    });
    await settle(clock, 350);

    const panel = findPanel(dom.doc);
    assert.equal(panel.querySelector('[data-chessmate-coaching]')?.value, 'full', 'default coaching mode is full');
    assert.equal(panel.querySelector('[data-chessmate-vibe="orthodox"]')?.getAttribute('aria-checked'), 'true', 'default play mode is orthodox');

    // Opponent hangs queen on g5 -> shows full reason with : Bxg5
    dom.movePiece('d8', 'g5'); page.addMove('Qg5');
    await settle(clock, 900);
    const banner = panel.querySelector('[data-chessmate-banner]');
    assert.equal(banner?.textContent, '🎯 Opponent blundered — left their queen undefended! Play Bxg5');

    // Live Hint Ladder Piece & Idea modes hide ': Bxg5' AND target square while keeping why reason!
    const callsBeforeToggle = goCalls;
    panel.querySelector('[data-chessmate-hint-level="piece"]').click();
    await tick();
    assert.equal(goCalls, callsBeforeToggle, 'Hint Ladder Piece toggle makes 0 extra engine calls');
    assert.equal(banner?.textContent, '🎯 Opponent blundered — left their queen undefended. Find the winning move!');
    assert.doesNotMatch(banner?.textContent || '', /Bxg5|\bg5\b/);

    panel.querySelector('[data-chessmate-hint-level="principle"]').click();
    await tick();
    assert.equal(goCalls, callsBeforeToggle, 'Hint Ladder Idea toggle makes 0 extra engine calls');
    assert.equal(banner?.textContent, '🎯 Opponent blundered — left their queen undefended. Find the winning move!');

    // Live EN -> KO switch updates reason with 0 extra engine calls!
    panel.querySelector('[data-chessmate-lang-toggle]').click();
    await tick();
    assert.equal(goCalls, callsBeforeToggle, 'EN -> KO toggle makes 0 extra engine calls');
    assert.equal(banner?.textContent, '🎯 상대 블런더 — 퀸을 무방비로 노출. 이기는 수를 찾아보세요!');

    // Restore Arrow -> KO revealed
    panel.querySelector('[data-chessmate-hint-level="full"]').click();
    await tick();
    assert.equal(banner?.textContent, '🎯 상대 블런더 — 퀸을 무방비로 노출! 최선수: Bxg5');

    // Switch to Point coaching mode -> hides ': Bxg5', preserves concise reason
    panel.querySelector('[data-chessmate-coaching]').value = 'point';
    panel.querySelector('[data-chessmate-coaching]').dispatchEvent({ type: 'change', stopPropagation() {} });
    await settle(clock, 150);
    assert.equal(banner?.textContent, '🎯 상대 블런더 — 퀸을 무방비로 노출. 이기는 수를 찾아보세요!');
    w.stop();
  } finally {
    content.__resetEngine();
    globalThis.chrome = prevChrome;
    globalThis.fetch = prevFetch;
    globalThis.Worker = prevWorker;
    globalThis.MutationObserver = prevMO;
  }
});

// ---- 5. Real Stockfish WASM integration tests: allowed mate in 1 & 2, fork refutation, hanging queen/bishop, missed mate ----
test('real Stockfish WASM: allowed mate in 1 & 2, fork refutation, hanging queen/bishop, missed mate, revealMove:false & EN/KO reasons', async () => {
  const MT = 250;
  async function judgeLastMove(startFen, ucis, orient) {
    const sf = realEngine();
    const seen = [];
    const cache = new Map();
    const pending = [];
    const req = async (f) => {
      const k = positionKey(f);
      if (cache.has(k)) return cache.get(k);
      const r = await sf.analyze(f, { movetime: MT, multipv: 5 });
      if (r && (r.evalCp != null || r.mate != null)) cache.set(k, r);
      return r;
    };
    const tr = createBlunderTracker({
      peek: (f) => cache.get(positionKey(f)) || null,
      request: (f) => { const p = req(f); pending.push(p); return p; },
      onVerdict: (v) => { if (v) seen.push(v); },
      setTimer: () => 1, clearTimer: () => {},
      onError: (e) => { throw e; },
    });
    try {
      const g = playMoves(startFen, ucis);
      for (let i = 0; i < g.fens.length; i++) {
        await req(g.fens[i]);
        tr.observe({ fen: g.fens[i], moves: g.sans.slice(0, i), orient });
        await Promise.all(pending.splice(0));
      }
      await new Promise((r) => setTimeout(r, 40));
      await Promise.all(pending.splice(0));
      return seen.at(-1) || null;
    } finally {
      sf.dispose();
    }
  }

  // 5a. Fool's Mate blunder (1. f3 e5 2. g4??) -> allows mate in 1
  const vMate1 = await judgeLastMove('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', ['f2f3', 'e7e5', 'g2g4'], 'w');
  assert.equal(vMate1?.kind, 'user');
  assert.equal(vMate1.reason, 'allows mate in 1');
  assert.equal(explainBlunderReason(vMate1, { lang: 'ko' }), '1수 메이트 허용');
  assert.match(bannerText(vMate1, { revealMove: false, lang: 'en' }), /allows mate in 1/);
  assert.doesNotMatch(bannerText(vMate1, { revealMove: false, lang: 'en' }), /Qh4|h4/);

  // 5b. Back rank mate in 2 allowed (1... Qc7?? allows Qe8+ Rxe8 Rxe8#) -> opp allows mate in 2
  const vMate2 = await judgeLastMove('1q1r2k1/5ppp/8/8/8/8/4QPPP/4R1K1 b - - 0 1', ['b8c7'], 'w');
  assert.equal(vMate2?.kind, 'opp');
  assert.equal(vMate2.best?.san, 'Qe8+');
  assert.equal(vMate2.reason, 'allows mate in 2');
  assert.equal(explainBlunderReason(vMate2, { lang: 'ko', revealMove: false }), '2수 메이트 허용');
  assert.equal(bannerText(vMate2, { revealMove: false, lang: 'en' }), 'Opponent blundered — allows mate in 2. Find the winning move!');
  assert.doesNotMatch(bannerText(vMate2, { revealMove: false, lang: 'en' }), /Qe8|e8/);

  // 5c. Knight fork allowed (1... Ng6?? allows Nc7+ forking King e8 & Rook a8)
  const vFork = await judgeLastMove('r3k3/pp1pnppp/8/1N6/8/8/PPP2PPP/3RK3 b - - 0 1', ['e7g6'], 'b');
  assert.equal(vFork?.kind, 'user');
  assert.equal(vFork.reason, 'allows a fork');
  assert.equal(explainBlunderReason(vFork, { lang: 'ko' }), '포크 허용');
  assert.match(bannerText(vFork, { revealMove: false, lang: 'en' }), /allows a fork/);
  assert.doesNotMatch(bannerText(vFork, { revealMove: false, lang: 'en' }), /Nc7|c7/);

  // 5d. Hanging queen (user Qg5??) -> 'hung your queen on g5' (revealed) vs 'hung your queen' (hidden)
  const vHungQ = await judgeLastMove(AFTER_D4_E5_DXE5, ['d8g5'], 'b');
  assert.equal(vHungQ?.kind, 'user');
  assert.equal(vHungQ.reason, 'hung your queen on g5');
  assert.equal(explainBlunderReason(vHungQ, { lang: 'en', revealMove: false }), 'hung your queen');
  assert.equal(explainBlunderReason(vHungQ, { lang: 'ko', revealMove: true }), 'g5에 퀸을 공짜로 내줌');
  assert.equal(explainBlunderReason(vHungQ, { lang: 'ko', revealMove: false }), '퀸을 공짜로 내줌');
});

test('M7.13 human-language blunder impact: allows_promotion, exposes_king, drops_free_pawn, eval-swing tiers, zero ~pawns, and strict revealMove:false spoiler safety (EN & KO)', async () => {
  // 1. Allows pawn promotion (immediate and multi-ply PV)
  const promoFen2 = '6k1/4P3/8/8/8/8/8/4K2r b - - 0 1';
  const fenAllowPromo = applyMove(promoFen2, 'h1h6'); // White promotes e7e8q next!
  const vPromoUser = { kind: 'user', fen: fenAllowPromo, move: 'h1h6', refutation: { uci: 'e7e8q', san: 'e8=Q+' }, best: { san: 'Re1+' } };
  const vPromoOpp = { kind: 'opp', fen: fenAllowPromo, move: 'h1h6', best: { uci: 'e7e8q', san: 'e8=Q+' } };
  assert.equal(explainBlunderReason(vPromoUser, { lang: 'en', revealMove: true }), 'allows a pawn promotion');
  assert.equal(explainBlunderReason(vPromoUser, { lang: 'ko', revealMove: false }), '폰 승진 허용');
  assert.equal(bannerText(vPromoOpp, { lang: 'en', revealMove: false }), 'Opponent blundered — allows a pawn promotion. Find the winning move!');
  assert.doesNotMatch(bannerText(vPromoOpp, { lang: 'en', revealMove: false }), /e8|e7e8q/);

  // Multi-ply PV promotion
  const pvPromoFen = applyMove('6k1/8/4P3/8/8/8/8/4K3 b - - 0 1', 'g8f8');
  const vPvPromo = {
    kind: 'user',
    fen: pvPromoFen,
    move: 'g8f8',
    refutation: 'e6e7',
    pv: ['e6e7', 'f8g7', 'e7e8q'],
  };
  assert.equal(explainBlunderReason(vPvPromo, { lang: 'en' }), 'allows a pawn promotion');

  // 2. Drops a free pawn (clean SEE === 1 / undefended pawn)
  const freePawnFen = 'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2';
  const fenBadA6 = applyMove(freePawnFen, 'a7a6'); // leaves e5 undefended for Nxe5
  const vFreePawnUser = {
    kind: 'user',
    fen: fenBadA6,
    move: 'a7a6',
    refutation: 'f3e5',
    classification: { level: 'soft_blunder', lossCp: 130 },
    best: { san: 'Nc6' },
  };
  const vFreePawnOpp = {
    kind: 'opp',
    severity: 'soft_blunder',
    fen: fenBadA6,
    move: 'a7a6',
    best: { uci: 'f3e5', san: 'Nxe5' },
    classification: { level: 'soft_blunder', lossCp: 130 },
  };
  assert.equal(explainBlunderReason(vFreePawnUser, { lang: 'en', revealMove: false }), 'drops a free pawn');
  assert.equal(explainBlunderReason(vFreePawnOpp, { lang: 'en', revealMove: false }), 'gives up a free pawn');
  assert.equal(explainBlunderReason(vFreePawnUser, { lang: 'ko', revealMove: false }), '폰을 공짜로 내줌');
  assert.equal(explainBlunderReason(vFreePawnOpp, { lang: 'ko', revealMove: false }), '폰을 무방비로 내줌');
  assert.doesNotMatch(bannerText(vFreePawnOpp, { lang: 'en', revealMove: false }), /Nxe5|e5/);

  // 2b. En passant trade (SEE === 0, e.g. e5d6 recapturable by c7d6) must NOT falsely classify as drops_free_pawn
  const epTradeFen = '4k3/2p5/8/3pP3/8/8/8/4K3 w - d6 0 1';
  const vEpTradeOpp = {
    kind: 'opp',
    severity: 'soft_blunder',
    fen: epTradeFen,
    move: 'd7d5',
    best: { uci: 'e5d6', san: 'exd6' },
    classification: { level: 'soft_blunder', lossCp: 130 },
  };
  const vEpTradeUser = {
    kind: 'user',
    severity: 'soft_blunder',
    fen: epTradeFen,
    move: 'd7d5',
    refutation: { uci: 'e5d6', san: 'exd6' },
    classification: { level: 'soft_blunder', lossCp: 130 },
    best: { san: 'd6' },
  };
  assert.equal(explainBlunderReason(vEpTradeOpp, { lang: 'en', revealMove: false }), 'hands you a clear advantage');
  assert.equal(explainBlunderReason(vEpTradeUser, { lang: 'en', revealMove: false }), 'gives up a clear advantage');
  assert.equal(explainBlunderReason(vEpTradeOpp, { lang: 'ko', revealMove: false }), '분명한 이점을 넘겨줌');
  assert.equal(explainBlunderReason(vEpTradeUser, { lang: 'ko', revealMove: false }), '분명한 이점을 내줌');

  // Contrast: non-recapturable en passant (SEE === 1) STILL classifies as drops_free_pawn
  const epFreeFen = '4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1';
  const vEpFreeOpp = { ...vEpTradeOpp, fen: epFreeFen };
  const vEpFreeUser = { ...vEpTradeUser, fen: epFreeFen };
  assert.equal(explainBlunderReason(vEpFreeOpp, { lang: 'en', revealMove: false }), 'gives up a free pawn');
  assert.equal(explainBlunderReason(vEpFreeUser, { lang: 'en', revealMove: false }), 'drops a free pawn');

  // 3. Exposes king to strong attack (check refutation, king-zone attack, and PV follow-up check e.g. 2... f6?!)
  const afterNf3 = applyMove('rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2', 'g1f3');
  const afterF6 = applyMove(afterNf3, 'f7f6');
  const vKingF6Opp = {
    kind: 'opp',
    severity: 'blunder',
    fen: afterF6,
    move: 'f7f6',
    best: { uci: 'f3e5', san: 'Nxe5' },
    pv: ['f3e5', 'f6e5', 'd1h5'],
    classification: { level: 'blunder', lossCp: 320 },
  };
  assert.equal(explainBlunderReason(vKingF6Opp, { lang: 'en', revealMove: false }), 'exposes their king to a strong attack');
  assert.equal(explainBlunderReason(vKingF6Opp, { lang: 'ko', revealMove: false }), '킹이 강한 공격에 노출됨');
  assert.equal(bannerText(vKingF6Opp, { lang: 'en', revealMove: false }), 'Opponent blundered — exposes their king to a strong attack. Find the winning move!');
  assert.doesNotMatch(bannerText(vKingF6Opp, { lang: 'en', revealMove: false }), /Nxe5|e5|Qh5|h5/);

  const vKingUser = {
    kind: 'user',
    severity: 'blunder',
    fen: afterF6,
    move: 'f7f6',
    refutation: 'f3e5',
    pv: ['f3e5', 'f6e5', 'd1h5'],
    best: { san: 'Nc6' },
    classification: { level: 'blunder', lossCp: 320 },
  };
  assert.equal(explainBlunderReason(vKingUser, { lang: 'en' }), 'exposes your king to a strong attack');
  assert.equal(bannerText(vKingUser, { lang: 'en' }), 'Blunder — exposes your king to a strong attack (better: Nc6)');

  // 4. Human-language eval-swing fallback tiers (never raw ~X.Y pawns)
  const vWinningEdgeUser = {
    kind: 'user',
    severity: 'blunder',
    before: { cp: 260, mate: null },
    after: { cp: 10, mate: null },
    classification: { level: 'blunder', lossCp: 250 },
    best: { san: 'Be2' },
  };
  const vWinningEdgeOpp = { ...vWinningEdgeUser, kind: 'opp', best: { san: 'Qd4' } };
  assert.equal(explainBlunderReason(vWinningEdgeUser, { lang: 'en' }), 'throws away a winning edge');
  assert.equal(explainBlunderReason(vWinningEdgeOpp, { lang: 'en' }), 'throws away their winning edge');
  assert.equal(explainBlunderReason(vWinningEdgeUser, { lang: 'ko' }), '승리할 유리함을 날림');
  assert.equal(explainBlunderReason(vWinningEdgeOpp, { lang: 'ko' }), '유리한 승기를 놓침');

  const vDecisiveUser = {
    kind: 'user',
    before: { cp: 20, mate: null },
    after: { cp: -280, mate: null },
    classification: { level: 'blunder', lossCp: 300 },
    best: { san: 'Nf3' },
  };
  const vDecisiveOpp = { ...vDecisiveUser, kind: 'opp', best: { san: 'Nd5' } };
  assert.equal(explainBlunderReason(vDecisiveUser, { lang: 'en' }), 'gives up a decisive advantage');
  assert.equal(explainBlunderReason(vDecisiveOpp, { lang: 'en' }), 'hands you a winning advantage');
  assert.equal(explainBlunderReason(vDecisiveUser, { lang: 'ko' }), '결정적 우세를 내줌');
  assert.equal(explainBlunderReason(vDecisiveOpp, { lang: 'ko' }), '결정적 승기를 넘겨줌');

  // Hands over the initiative (soft blunder where refutation occupies/targets center or checks mildly)
  const vInitOpp = {
    kind: 'opp',
    severity: 'soft_blunder',
    fen: 'rnbqkbnr/ppp2ppp/3p4/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 0 3',
    best: { uci: 'd2d4', san: 'd4' },
    classification: { level: 'soft_blunder', lossCp: 135 },
  };
  const vInitUser = { ...vInitOpp, kind: 'user', refutation: 'd2d4', best: { san: 'Nc6' } };
  assert.equal(explainBlunderReason(vInitOpp, { lang: 'en', revealMove: false }), 'gives you the initiative');
  assert.equal(explainBlunderReason(vInitUser, { lang: 'en', revealMove: false }), 'hands over the initiative');
  assert.equal(explainBlunderReason(vInitOpp, { lang: 'ko', revealMove: false }), '주도권을 내줌');
  assert.equal(explainBlunderReason(vInitUser, { lang: 'ko', revealMove: false }), '주도권을 넘겨줌');

  const vClearUser = { kind: 'user', severity: 'soft_blunder', classification: { level: 'soft_blunder', lossCp: 140 }, best: { san: 'd5' } };
  const vClearOpp = { kind: 'opp', severity: 'soft_blunder', classification: { level: 'soft_blunder', lossCp: 140 }, best: { san: 'd5' } };
  assert.equal(explainBlunderReason(vClearUser, { lang: 'en' }), 'gives up a clear advantage');
  assert.equal(explainBlunderReason(vClearOpp, { lang: 'en' }), 'hands you a clear advantage');
  assert.equal(bannerText(vClearOpp, { lang: 'en', revealMove: true }), 'Opponent slipped — hands you a clear advantage! Play d5');

  const vWeakUser = { kind: 'user', severity: 'blunder', classification: { level: 'blunder', lossCp: 50 }, best: { san: 'h3' } };
  const vWeakOpp = { kind: 'opp', severity: 'blunder', classification: { level: 'blunder', lossCp: 50 }, best: { san: 'h3' } };
  assert.equal(explainBlunderReason(vWeakUser, { lang: 'en' }), 'creates a serious weakness');
  assert.equal(explainBlunderReason(vWeakOpp, { lang: 'en' }), 'weakens their position');
  assert.equal(explainBlunderReason(vWeakUser, { lang: 'ko' }), '심각한 약점을 만듦');
  assert.equal(explainBlunderReason(vWeakOpp, { lang: 'ko' }), '진영에 약점이 생김');

  // 5. Global zero-~pawns & zero-spoiler audit across all new and classic verdicts
  const allVerdicts = [
    vPromoUser, vPromoOpp, vPvPromo,
    vFreePawnUser, vFreePawnOpp,
    vKingF6Opp, vKingUser,
    vWinningEdgeUser, vWinningEdgeOpp,
    vDecisiveUser, vDecisiveOpp,
    vInitOpp, vInitUser,
    vClearUser, vClearOpp,
    vWeakUser, vWeakOpp,
  ];
  for (const v of allVerdicts) {
    for (const lang of ['en', 'ko']) {
      for (const revealMove of [true, false]) {
        const reason = explainBlunderReason(v, { lang, revealMove });
        const banner = bannerText(v, { lang, revealMove });
        for (const text of [reason, banner]) {
          assert.doesNotMatch(text, /~\d+(?:\.\d+)?\s*pawns/i, `raw decimal pawns found in "${text}"`);
          assert.doesNotMatch(text, /\b(?:you lost|drops)\s*~/i, `raw loss prefix found in "${text}"`);
          assert.doesNotMatch(text, /약\s*\d+(?:\.\d+)?\s*폰/, `raw Korean pawns found in "${text}"`);
        }
        if (!revealMove && (v.kind === 'opp' || v.mover === 'opp')) {
          assert.equal(hasSquareToken(banner), false, `revealMove:false opp banner leaked square: "${banner}"`);
          if (v.best?.san) {
            assert.equal(banner.includes(v.best.san), false, `revealMove:false opp banner leaked best.san: "${banner}"`);
          }
        }
        if (!revealMove) {
          assert.equal(hasSquareToken(reason), false, `revealMove:false reason leaked square: "${reason}"`);
          assert.equal(hasMoveSanToken(reason), false, `revealMove:false reason leaked SAN: "${reason}"`);
        }
      }
    }
  }
});
