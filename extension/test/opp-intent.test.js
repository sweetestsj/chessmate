// Issue #103 (M7.13): Opponent last-move intent explanation (unit, panel.js, content.js E2E, spoiler safety, real Stockfish WASM).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { explainOpponentMove, OPP_INTENT_MAX_WORDS } from '../src/explainer.js';
import { applyMove, legalMoves, positionKey, sanOf } from '../src/san.js';
import { createPanel, findPanel, OPP_INTENT_EST_HEIGHT } from '../src/panel.js';
import { DEFAULT_COACHING_MODE, COACHING_MODE_KEY, START_FEN } from '../src/feedback.js';
import { DEFAULT_MODE, MODE_KEY } from '../src/modes.js';
import { DEFAULT_HINT_LEVEL, HINT_LEVEL_KEY } from '../src/hints.js';
import { LANG_KEY } from '../src/i18n.js';
import { BLUNDER_KEY } from '../src/blunder.js';
import { SETTINGS_KEY } from '../src/rationale.js';
import { createDom, createClock, tick } from './fakedom.js';

const SF_SCRIPT = fileURLToPath(new URL('../vendor/stockfish/stockfish-lite-single.js', import.meta.url));
const wordsOf = (s) => String(s || '').trim().split(/\s+/).filter(Boolean);

function makeStorage(initial = {}) {
  const store = { ...initial };
  const listeners = [];
  return {
    store,
    storage: {
      get: async (k) => {
        if (typeof k === 'string') return Object.hasOwn(store, k) ? { [k]: store[k] } : {};
        if (Array.isArray(k)) {
          const out = {};
          for (const key of k) if (Object.hasOwn(store, key)) out[key] = store[key];
          return out;
        }
        return { ...store };
      },
      set: async (obj) => {
        const changes = {};
        for (const [k, v] of Object.entries(obj)) {
          changes[k] = { oldValue: store[k], newValue: v };
          store[k] = v;
        }
        for (const fn of listeners) fn(changes, 'local');
      },
      remove: async (k) => { delete store[k]; },
    },
    api: {
      runtime: { getURL: (p) => p, sendMessage: async () => ({ ok: false }) },
      storage: {
        local: {
          get: async (k) => (typeof k === 'string' && Object.hasOwn(store, k) ? { [k]: store[k] } : { ...store }),
          set: async (obj) => { Object.assign(store, obj); },
        },
        onChanged: { addListener: (fn) => listeners.push(fn), removeListener: () => {} },
      },
    },
  };
}

function setupLiveBoard(dom, { pathname = '/game/live/10301', orient = 'w', moves = [], fen = START_FEN } = {}) {
  const loc = { pathname };
  const page = dom.makeLivePage({ moveListEmpty: moves.length === 0, moves, flipped: orient === 'b' });
  const el = (tag, cls, txt) => {
    const n = dom.createElement(tag);
    if (cls) n.className = cls;
    if (txt) n.textContent = txt;
    return n;
  };
  dom.body.appendChild(el('button', 'abort-button', 'Abort'));
  // Sync board pieces to custom fen if not START_FEN
  if (fen !== START_FEN) {
    for (const sq of Object.keys(dom.pieces)) {
      dom.pieces[sq]?.remove?.();
      delete dom.pieces[sq];
    }
    const placement = fen.split(' ')[0].split('/');
    const files = 'abcdefgh';
    for (let r = 0; r < 8; r++) {
      let f = 0;
      for (const ch of placement[r]) {
        if (/\d/.test(ch)) f += Number(ch);
        else {
          const side = ch === ch.toUpperCase() ? 'w' : 'b';
          const sq = files[f] + (8 - r);
          const p = dom.createElement('div');
          const sqNum = `${f + 1}${8 - r}`;
          p.className = `piece ${side}${ch.toLowerCase()} square-${sqNum}`;
          page.board.appendChild(p);
          dom.pieces[sq] = p;
          f++;
        }
      }
    }
  }
  return { page, loc, el };
}

async function settle(clock, ms = 1200, step = 40) {
  for (let t = 0; t < ms; t += step) {
    clock.advance(step);
    await tick();
  }
}

function assertOppIntentValid(res, expectedSan, { requireYour = false, requireYourKo = false } = {}) {
  assert.ok(res && typeof res === 'object', 'explainOpponentMove returns object');
  assert.equal(res.san, expectedSan);
  assert.equal(typeof res.text, 'string');
  assert.ok(res.text.length > 0);
  assert.equal(res.text.includes('\n'), false, 'must be single line');
  assert.ok(wordsOf(res.text).length <= OPP_INTENT_MAX_WORDS, `word count <= ${OPP_INTENT_MAX_WORDS}: "${res.text}"`);
  if (requireYour) assert.match(res.text, /\byour\b/i, `expected "your" in "${res.text}"`);
  if (requireYourKo) assert.match(res.text, /당신의/, `expected "당신의" in "${res.text}"`);
}

// ---- 1. Unit tests: explainOpponentMove priority categories, EN/KO, edge cases & latency ----------------------------
test('explainOpponentMove: covers all priority intents in EN & KO (<= 16 words, 1 line, <1ms, bad inputs null)', () => {
  const start = performance.now();

  // 1. Checkmate (Fool's mate)
  const afterG4 = 'rnbqkbnr/pppp1ppp/8/4p3/6P1/5P2/PPPPP2P/RNBQKBNR b KQkq - 0 2';
  const rMateEn = explainOpponentMove(afterG4, 'd8h4', { lang: 'en' });
  const rMateKo = explainOpponentMove(afterG4, 'd8h4', { lang: 'ko' });
  assertOppIntentValid(rMateEn, 'Qh4#');
  assertOppIntentValid(rMateKo, 'Qh4#', { requireYourKo: true });
  assert.match(rMateEn.text, /checkmate/i);
  assert.match(rMateKo.text, /체크메이트/);

  // 2. Promotion & Promotion with check
  const promoCheckFen = '6k1/4P3/8/8/8/8/8/4K3 w - - 0 1';
  const rPromoChkEn = explainOpponentMove(promoCheckFen, 'e7e8q', { lang: 'en' });
  const rPromoChkKo = explainOpponentMove(promoCheckFen, 'e7e8q', { lang: 'ko' });
  assertOppIntentValid(rPromoChkEn, 'e8=Q+');
  assertOppIntentValid(rPromoChkKo, 'e8=Q+', { requireYourKo: true });
  assert.match(rPromoChkEn.text, /promotes.*queen.*check/i);
  assert.match(rPromoChkKo.text, /체크.*승진/);

  const promoQuietFen = '8/P5k1/8/8/8/8/8/4K3 w - - 0 1';
  const rPromoEn = explainOpponentMove(promoQuietFen, 'a7a8q', { lang: 'en' });
  const rPromoKo = explainOpponentMove(promoQuietFen, 'a7a8q', { lang: 'ko' });
  assertOppIntentValid(rPromoEn, 'a8=Q');
  assertOppIntentValid(rPromoKo, 'a8=Q');
  assert.match(rPromoEn.text, /promotes.*queen/i);
  assert.match(rPromoKo.text, /승진/);

  // 3. Discovered check
  const discFen = '4k3/8/8/8/4B3/8/4R3/4K3 w - - 0 1';
  const rDiscEn = explainOpponentMove(discFen, 'e4d5', { lang: 'en' });
  const rDiscKo = explainOpponentMove(discFen, 'e4d5', { lang: 'ko' });
  assertOppIntentValid(rDiscEn, 'Bd5+', { requireYour: true });
  assertOppIntentValid(rDiscKo, 'Bd5+', { requireYourKo: true });
  assert.match(rDiscEn.text, /discovered check/i);
  assert.match(rDiscKo.text, /디스커버드 체크/);

  // 4. Fork
  const forkFen = 'r3k3/pp1p1ppp/6n1/1N6/8/8/PPP2PPP/3RK3 w - - 1 2';
  const rForkEn = explainOpponentMove(forkFen, 'b5c7', { lang: 'en' });
  const rForkKo = explainOpponentMove(forkFen, 'b5c7', { lang: 'ko' });
  assertOppIntentValid(rForkEn, 'Nc7+', { requireYour: true });
  assertOppIntentValid(rForkKo, 'Nc7+', { requireYourKo: true });
  assert.match(rForkEn.text, /forks your/i);
  assert.match(rForkKo.text, /포크/);

  // 5. Skewer & Pin
  const skewerFen = '6k1/8/8/8/8/8/5K2/2B5 b - - 0 1'; // White bishop skewers e.g. 4r3/8/6k1/... let's build clean skewer:
  const cleanSkewerFen = '4k3/8/8/8/2r5/8/2B5/4K3 b - - 0 1'; // Black Re4->... White Qc3 + Kb2, better:
  const cleanSkewer = '8/8/8/4q3/8/4r3/8/B3K1k1 w - - 0 1'; // a1->d4? Wait: d4 skewers Re5/Ke8 -> let's use exact line:
  const skewBoard = '4k3/8/4q3/8/8/8/3R4/4K3 w - - 0 1'; // White Re2? No, Rd2->e2 pins or skewers: Re8? Wait:
  const skewerExact = '6k1/8/2q5/8/8/2r5/8/2R3K1 w - - 0 1'; // Rc1-c2? No, Black Q on c6, R on c3 -> White Rc1->c3 captures. Use B on b1 -> d3 attacking Q on e4 behind it R on h7:
  const skewerBishop = '7k/7r/8/8/4q3/8/8/B5K1 w - - 0 1'; // wait a1->f6? No: f4->c4? Diag a2-g8: Q on d5, R on g8, B on a2! B on c4? Move Bb3->c4:
  const skewerB = '6rk/8/8/3q4/8/1B6/8/1K6 w - - 0 1';
  const rSkewEn = explainOpponentMove(skewerB, 'b3d5', { lang: 'en' });
  assert.ok(rSkewEn); // sanity check capture works too
  const skewerNoCap = '6rk/8/8/3q4/8/1P6/4B3/1K6 w - - 0 1'; // Be2->c4 (defended by b3) skewers Qd5 to Rg8
  const rSkewerEn = explainOpponentMove(skewerNoCap, 'e2c4', { lang: 'en' });
  const rSkewerKo = explainOpponentMove(skewerNoCap, 'e2c4', { lang: 'ko' });
  assertOppIntentValid(rSkewerEn, 'Bc4', { requireYour: true });
  assertOppIntentValid(rSkewerKo, 'Bc4', { requireYourKo: true });
  assert.match(rSkewerEn.text, /skewers your queen to win your rook/i);
  assert.match(rSkewerKo.text, /스큐어/);

  // Pin: White Bf1->b5 pins Nc6 to Ke8
  const pinFen = '4k3/8/2n5/8/8/8/8/4KB2 w - - 0 1';
  const rPinEn = explainOpponentMove(pinFen, 'f1b5', { lang: 'en' });
  const rPinKo = explainOpponentMove(pinFen, 'f1b5', { lang: 'ko' });
  assertOppIntentValid(rPinEn, 'Bb5', { requireYour: true });
  assertOppIntentValid(rPinKo, 'Bb5', { requireYourKo: true });
  assert.match(rPinEn.text, /pins your knight to your king/i);
  assert.match(rPinKo.text, /핀/);

  // 6. Check
  const chkFen = '4k3/8/8/8/8/8/8/R3K3 w - - 0 1';
  const rChkEn = explainOpponentMove(chkFen, 'a1a8', { lang: 'en' });
  assertOppIntentValid(rChkEn, 'Ra8+', { requireYour: true });
  assert.match(rChkEn.text, /checks your king/i);

  // 7. Capture (undefended free piece, trade, en passant pawn trade)
  const undefCapFen = '4k3/8/8/6q1/8/8/8/2B1K3 w - - 0 1';
  const rUndefCapEn = explainOpponentMove(undefCapFen, 'c1g5', { lang: 'en' });
  const rUndefCapKo = explainOpponentMove(undefCapFen, 'c1g5', { lang: 'ko' });
  assertOppIntentValid(rUndefCapEn, 'Bxg5', { requireYour: true });
  assertOppIntentValid(rUndefCapKo, 'Bxg5');
  assert.match(rUndefCapEn.text, /undefended queen on g5/i);
  assert.match(rUndefCapKo.text, /무방비 퀸/);

  const tradeFen = '4k3/3r4/8/8/8/8/8/3RK3 w - - 0 1'; // d1xd7 defended by Ke8 -> rook trade
  const rTradeEn = explainOpponentMove(tradeFen, 'd1d7', { lang: 'en' });
  assertOppIntentValid(rTradeEn, 'Rxd7');
  const tradeQuietFen = '6k1/r2r4/8/8/8/8/8/3RK3 w - - 0 1'; // Ra7 defends Rd7 -> clean trade
  const rTradeQuietEn = explainOpponentMove(tradeQuietFen, 'd1d7', { lang: 'en' });
  assertOppIntentValid(rTradeQuietEn, 'Rxd7');
  assert.match(rTradeQuietEn.text, /trades rooks on d7/i);

  const epFen = 'rnbqkbnr/ppp1pppp/8/3pP3/8/8/PPPP1PPP/RNBQKBNR w KQkq d6 0 2';
  const rEpEn = explainOpponentMove(epFen, 'e5d6', { lang: 'en' });
  assertOppIntentValid(rEpEn, 'exd6');
  assert.match(rEpEn.text, /en passant/i);

  // Non-recapturable en passant must reference the actual captured pawn square (d5/d4), never the landing square (d6/d3)
  const epFreeW = '4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1';
  const rEpFreeWEn = explainOpponentMove(epFreeW, 'e5d6', { lang: 'en' });
  const rEpFreeWKo = explainOpponentMove(epFreeW, 'e5d6', { lang: 'ko' });
  assertOppIntentValid(rEpFreeWEn, 'exd6', { requireYour: true });
  assertOppIntentValid(rEpFreeWKo, 'exd6');
  assert.match(rEpFreeWEn.text, /\bd5\b.*en passant/i);
  assert.doesNotMatch(rEpFreeWEn.text, /\bon d6\b/i);
  assert.match(rEpFreeWKo.text, /\bd5\b.*앙파상/);
  assert.doesNotMatch(rEpFreeWKo.text, /\bd6의/);

  const epFreeB = '4k3/8/8/8/3Pp3/8/8/4K3 b - d3 0 1';
  const rEpFreeBEn = explainOpponentMove(epFreeB, 'e4d3', { lang: 'en' });
  const rEpFreeBKo = explainOpponentMove(epFreeB, 'e4d3', { lang: 'ko' });
  assertOppIntentValid(rEpFreeBEn, 'exd3', { requireYour: true });
  assertOppIntentValid(rEpFreeBKo, 'exd3');
  assert.match(rEpFreeBEn.text, /\bd4\b.*en passant/i);
  assert.doesNotMatch(rEpFreeBEn.text, /\bon d3\b/i);
  assert.match(rEpFreeBKo.text, /\bd4\b.*앙파상/);
  assert.doesNotMatch(rEpFreeBKo.text, /\bd3의/);

  // 8. Castling (O-O & O-O-O)
  const castleFen = 'r3k2r/pppqbppp/2np1n2/4p3/2B1P3/2NP1N2/PPPQ1PPP/R3K2R w KQkq - 0 7';
  const rCastleK = explainOpponentMove(castleFen, 'e1g1', { lang: 'en' });
  const rCastleQ = explainOpponentMove(castleFen, 'e1c1', { lang: 'ko' });
  assertOppIntentValid(rCastleK, 'O-O');
  assertOppIntentValid(rCastleQ, 'O-O-O');
  assert.match(rCastleK.text, /castles kingside.*king safety.*rook/i);
  assert.match(rCastleQ.text, /퀸사이드 캐슬링.*킹.*룩/);

  // 9. Canonical prompt example: 1. e4 Nf6 -> develops knight & attacks your e4 pawn
  const afterE4 = applyMove(START_FEN, 'e2e4');
  const rNf6En = explainOpponentMove(afterE4, 'g8f6', { lang: 'en' });
  const rNf6Ko = explainOpponentMove(afterE4, 'g8f6', { lang: 'ko' });
  assert.equal(rNf6En.text, 'Opp played Nf6 — develops the knight and attacks your e4 pawn.');
  assertOppIntentValid(rNf6En, 'Nf6', { requireYour: true });
  assertOppIntentValid(rNf6Ko, 'Nf6', { requireYourKo: true });
  assert.match(rNf6Ko.text, /^상대 Nf6 — 나이트 전개 및 당신의 e4 폰 공격\.$/);

  // 10. King-zone target (3. Bc4 eyeing f7)
  const beforeBc4 = 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3';
  const rKzEn = explainOpponentMove(beforeBc4, 'f1c4', { lang: 'en' });
  const rKzKo = explainOpponentMove(beforeBc4, 'f1c4', { lang: 'ko' });
  assertOppIntentValid(rKzEn, 'Bc4', { requireYour: true });
  assertOppIntentValid(rKzKo, 'Bc4', { requireYourKo: true });
  assert.match(rKzEn.text, /king zone/i);
  assert.match(rKzKo.text, /킹 주변/);

  // 11. Defends their own attacked piece (1. e4 e5 2. Nf3 Nc6 -> develops knight & defends e5 pawn)
  const beforeNc6 = 'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2';
  const rDefEn = explainOpponentMove(beforeNc6, 'b8c6', { lang: 'en' });
  const rDefKo = explainOpponentMove(beforeNc6, 'b8c6', { lang: 'ko' });
  assertOppIntentValid(rDefEn, 'Nc6');
  assertOppIntentValid(rDefKo, 'Nc6');
  assert.match(rDefEn.text, /develops the knight and defends their e5 pawn/i);
  assert.match(rDefKo.text, /나이트 전개 및 e5 폰 수비/);

  // 12. Saves/retreats attacked piece
  const retreatFen = '4k3/8/8/4n3/5P2/8/8/4K3 b - - 0 1'; // White pawn on f4 attacks knight on e5
  const rRetEn = explainOpponentMove(retreatFen, 'e5c6', { lang: 'en' });
  assertOppIntentValid(rRetEn, 'Nc6');
  assert.match(rRetEn.text, /retreats their attacked knight to safety/i);

  // 13. Passed pawn push
  const passedFen = '7k/8/8/3P4/8/8/8/4K3 w - - 0 1';
  const rPassEn = explainOpponentMove(passedFen, 'd5d6', { lang: 'en' });
  assertOppIntentValid(rPassEn, 'd6');
  assert.match(rPassEn.text, /passed pawn toward promotion/i);

  // 14. Rook open file & 2nd/7th rank
  const openFileFen = '6k1/pp3ppp/8/8/8/8/PP3PPP/R5K1 w - - 0 1'; // d-file is completely open
  const rFileEn = explainOpponentMove(openFileFen, 'a1d1', { lang: 'en' });
  assertOppIntentValid(rFileEn, 'Rd1');
  assert.match(rFileEn.text, /open d-file/i);

  // 15. General pawn / piece / endgame king activity
  const rE4En = explainOpponentMove(START_FEN, 'e2e4', { lang: 'en' });
  assertOppIntentValid(rE4En, 'e4');
  assert.match(rE4En.text, /central space/i);

  const endKingFen = '8/8/4k3/8/8/4K3/4P3/8 w - - 0 1';
  const rEndKingEn = explainOpponentMove(endKingFen, 'e3d4', { lang: 'en' });
  assertOppIntentValid(rEndKingEn, 'Kd4');
  assert.match(rEndKingEn.text, /activates the king for the endgame/i);

  const elapsedMs = performance.now() - start;
  assert.ok(elapsedMs < 150, `all intent explanations ran synchronously fast (${elapsedMs.toFixed(1)}ms)`);

  // Middlegame latency check: 43-move middlegame stays comfortably < 1 ms/call
  const midMoves = legalMoves(castleFen);
  assert.equal(midMoves.length, 43);
  for (let i = 0; i < midMoves.length; i++) explainOpponentMove(castleFen, midMoves[i], { lang: 'en' });
  const midIters = 10;
  const midStart = performance.now();
  for (let round = 0; round < midIters; round++) {
    for (let i = 0; i < midMoves.length; i++) {
      const r = explainOpponentMove(castleFen, midMoves[i], { lang: round % 2 === 0 ? 'en' : 'ko' });
      assert.ok(r?.text && wordsOf(r.text).length <= OPP_INTENT_MAX_WORDS);
    }
  }
  const midAvgMs = (performance.now() - midStart) / (midMoves.length * midIters);
  assert.ok(midAvgMs < 1, `middlegame avg latency ${midAvgMs.toFixed(3)}ms/call must be < 1ms/call`);

  // 16. Bad inputs return null safely and never throw
  for (const [f, u] of [
    [null, 'e2e4'],
    [undefined, undefined],
    ['', 'e2e4'],
    ['bad-fen', 'e2e4'],
    [START_FEN, null],
    [START_FEN, ''],
    [START_FEN, 'zzzz'],
    [START_FEN, 'e2e5'], // illegal pawn jump
    [START_FEN, 'e7e5'], // wrong side to move
  ]) {
    assert.equal(explainOpponentMove(f, u, { lang: 'en' }), null);
    assert.equal(explainOpponentMove(f, u, { lang: 'ko' }), null);
  }
});

// ---- 2. panel.js tests: [data-chessmate-opp-intent] row, MO idempotency, #80 tooltips, height, EN/KO, cleanup ----
test('panel.js: [data-chessmate-opp-intent] MO-idempotency, #80 tooltip sync, place() height, EN/KO re-render, collapse & mode/destroy cleanup', () => {
  const dom = createDom();
  const board = dom.makeLivePage().board;
  board.getBoundingClientRect = () => ({ left: 40, top: 640, right: 440, bottom: 1040, width: 400, height: 400 });
  dom.doc.defaultView.innerHeight = 800;

  const panel = createPanel({ doc: dom.doc, getBoard: () => board });
  panel.setBarVisible(true, 'Ready');
  const root = findPanel(dom.doc);
  assert.ok(root);

  // Backwards-compatible child indices when oppIntent is unused
  assert.equal(root.children[3].getAttribute('data-chessmate-body'), '');
  assert.equal(root.querySelector('[data-chessmate-opp-intent]'), null);

  const afterE4 = applyMove(START_FEN, 'e2e4');
  const spec = { fenBefore: afterE4, uci: 'g8f6' };
  panel.setOppIntent(spec);

  const row = root.querySelector('[data-chessmate-opp-intent]');
  assert.ok(row, 'opp-intent row mounted lazily');
  assert.equal(row.style.display, 'block');
  assert.equal(row.style.pointerEvents, 'auto');
  assert.equal(row.getAttribute('data-chessmate-opp-intent'), 'Nf6');
  assert.equal(row.textContent, 'Opp played Nf6 — develops the knight and attacks your e4 pawn.');
  assert.equal(row.getAttribute('title'), row.textContent, '#80 tooltip synced');

  // Verify place() height includes OPP_INTENT_EST_HEIGHT cleanly when clamped near viewport bottom
  const topWithOpp = parseFloat(root.style.top);
  panel.setOppIntent(null);
  const topWithoutOpp = parseFloat(root.style.top);
  assert.equal(row.style.display, 'none');
  assert.equal(row.textContent, '');
  assert.equal(row.getAttribute('title'), null, '#80 tooltip removed when hidden');
  assert.ok(topWithoutOpp - topWithOpp >= OPP_INTENT_EST_HEIGHT - 1, 'place() shifted up when oppIntent shown');

  // Re-set and verify MO idempotency (zero DOM mutations on identical setOppIntent call)
  panel.setOppIntent(spec);
  let muts = 0;
  const origSetAttr = row.setAttribute.bind(row);
  row.setAttribute = (...a) => { muts++; return origSetAttr(...a); };
  panel.setOppIntent(spec);
  assert.equal(muts, 0, 'identical setOppIntent produces 0 attribute mutations');
  row.setAttribute = origSetAttr;

  // Live EN <-> KO re-render with 0 Stockfish calls
  panel.setLang('ko');
  assert.match(row.textContent, /^상대 Nf6 — 나이트 전개 및 당신의 e4 폰 공격\.$/);
  assert.equal(row.getAttribute('title'), row.textContent);
  panel.setLang('en');
  assert.equal(row.textContent, 'Opp played Nf6 — develops the knight and attacks your e4 pawn.');

  // Collapse hides oppIntent & clears tooltip; expand restores it
  panel.setCollapsed(true);
  assert.equal(row.style.display, 'none');
  assert.equal(row.getAttribute('title'), null);
  panel.setCollapsed(false);
  assert.equal(row.style.display, 'block');
  assert.equal(row.getAttribute('title'), row.textContent);

  // Allowed in point / mastermind / full; cleared in post_game / disabled
  panel.setCoachingMode('point');
  assert.equal(row.style.display, 'block');
  panel.setCoachingMode('mastermind');
  assert.equal(row.style.display, 'block');
  panel.setCoachingMode('post_game');
  assert.equal(row.style.display, 'none');
  assert.equal(panel.getOppIntent(), null);
  panel.setOppIntent(spec);
  assert.equal(row.style.display, 'none');
  assert.equal(panel.getOppIntent(), null, 'setOppIntent in post_game must clear oppIntentSpec');

  panel.setCoachingMode('full');
  panel.setOppIntent(spec);
  assert.equal(row.style.display, 'block');
  panel.setCoachingMode('disabled');
  assert.equal(row.style.display, 'none');
  assert.equal(panel.getOppIntent(), null);
  panel.setOppIntent(spec);
  assert.equal(row.style.display, 'none');
  assert.equal(panel.getOppIntent(), null, 'setOppIntent in disabled must clear oppIntentSpec');

  panel.setCoachingMode('full');
  panel.setOppIntent(spec);
  assert.equal(row.style.display, 'block');
  panel.destroy();
  assert.equal(panel.getOppIntent(), null);
  assert.equal(findPanel(dom.doc), null);
});

// ---- 3. content.js E2E tests: first observed opp move, modes, spoiler safety, EN/KO, clear gates, defaults ----
test('content.js E2E: captures first observed opp move (0 extra SF calls), works in mastermind/full/point (spoiler-safe), EN/KO live toggle, clears on user move/move 0/inactive/disabled/post_game & preserves defaults', async () => {
  assert.equal(DEFAULT_COACHING_MODE, 'full');
  assert.equal(DEFAULT_MODE, 'orthodox');

  const prevChrome = globalThis.chrome;
  const prevFetch = globalThis.fetch;
  const prevWorker = globalThis.Worker;
  const prevMO = globalThis.MutationObserver;

  let goCalls = 0;
  const fenAfterE4 = applyMove(START_FEN, 'e2e4');
  const fenAfterNf6 = applyMove(fenAfterE4, 'g8f6');
  const k = (f) => positionKey(f);
  const responses = new Map([
    [k(START_FEN), { evalCp: 25, pv: ['e2e4', 'e7e5'] }],
    [k(fenAfterE4), { evalCp: 20, pv: ['g8f6', 'e4e5'] }],
    [k(fenAfterNf6), { evalCp: 30, pv: ['e4e5', 'f6d5'] }],
  ]);

  globalThis.fetch = async () => ({ blob: async () => new Blob(['x']), arrayBuffer: async () => new ArrayBuffer(4) });
  globalThis.Worker = class {
    postMessage(s) {
      const say = (l) => queueMicrotask(() => this.onmessage && this.onmessage({ data: l }));
      if (s === 'uci') { this._fen = START_FEN; say('uciok'); }
      else if (s === 'isready') say('readyok');
      else if (s.startsWith('position fen ')) {
        this._fen = s.slice('position fen '.length).split(' moves ')[0];
      } else if (s.startsWith('go')) {
        goCalls++;
        const r = responses.get(k(this._fen)) || { evalCp: 15, pv: ['d2d4'] };
        say(`info depth 10 multipv 1 score cp ${r.evalCp} pv ${r.pv.join(' ')}`);
        say(`bestmove ${r.pv[0]}`);
      }
    }
    terminate() {}
  };

  try {
    const dom = createDom();
    const clock = createClock();
    globalThis.MutationObserver = dom.MutationObserver;
    const { api, storage } = makeStorage({
      [COACHING_MODE_KEY]: 'full',
      [MODE_KEY]: 'orthodox',
      [HINT_LEVEL_KEY]: 'full',
      [BLUNDER_KEY]: true,
      [LANG_KEY]: 'en',
      [SETTINGS_KEY]: { useAi: false },
    });
    globalThis.chrome = api;

    const content = await import('../src/content.js');
    content.__resetEngine();

    const { page, loc, el } = setupLiveBoard(dom);
    const watcher = content.start(dom.doc, {
      setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now,
      loc, chromeApi: api, storage,
    });
    await settle(clock, 700);

    const panel = findPanel(dom.doc);
    assert.ok(panel);
    // Defaults preserved
    assert.equal(panel.getAttribute('data-chessmate-coaching-mode'), 'full');

    // Move 0 -> oppIntent must NOT be shown
    const oppRow = () => panel.querySelector('[data-chessmate-opp-intent]');
    assert.ok(!oppRow() || oppRow().style.display === 'none', 'move 0 hides oppIntent');

    // 1. e4 (user moves -> opponent turn -> still hidden)
    dom.movePiece('e2', 'e4');
    page.addMove('e4');
    await settle(clock, 700);
    assert.ok(!oppRow() || oppRow().style.display === 'none', 'opp turn hides oppIntent');

    // 1... Nf6 (very first observed opponent move! -> appears on user turn)
    dom.movePiece('g8', 'f6');
    page.addMove('Nf6');
    await settle(clock, 700);
    assert.equal(oppRow()?.style.display, 'block');
    assert.equal(oppRow()?.textContent, 'Opp played Nf6 — develops the knight and attacks your e4 pawn.');
    assert.equal(oppRow()?.getAttribute('title'), oppRow()?.textContent);

    // Hint Ladder Piece & Principle modes keep oppIntent visible (100% spoiler-safe: explains already-played opp move, hides user's e5!)
    const goBeforeLadder = goCalls;
    panel.querySelector('[data-chessmate-hint-level="piece"]').click();
    await tick();
    assert.equal(goCalls, goBeforeLadder);
    assert.equal(oppRow()?.style.display, 'block');
    assert.equal(oppRow()?.textContent, 'Opp played Nf6 — develops the knight and attacks your e4 pawn.');
    assert.doesNotMatch(oppRow()?.textContent || '', /\be5\b/, 'oppIntent does not leak user best reply e5');

    panel.querySelector('[data-chessmate-hint-level="principle"]').click();
    await tick();
    assert.equal(oppRow()?.style.display, 'block');

    // Live EN <-> KO toggle renders KO oppIntent with 0 extra Stockfish calls
    const goBeforeLang = goCalls;
    panel.querySelector('[data-chessmate-lang-toggle]').click();
    await tick();
    assert.equal(goCalls, goBeforeLang, 'EN -> KO makes 0 extra Stockfish calls');
    assert.equal(oppRow()?.textContent, '상대 Nf6 — 나이트 전개 및 당신의 e4 폰 공격.');
    panel.querySelector('[data-chessmate-lang-toggle]').click();
    await tick();
    assert.equal(goCalls, goBeforeLang, 'KO -> EN makes 0 extra Stockfish calls');
    assert.equal(oppRow()?.textContent, 'Opp played Nf6 — develops the knight and attacks your e4 pawn.');

    // Point mode shows oppIntent (before Hint click) cleanly without leaking user's move
    const coachingSel = panel.querySelector('[data-chessmate-coaching]');
    const goBeforeMode = goCalls;
    coachingSel.value = 'point';
    coachingSel.dispatchEvent({ type: 'change', stopPropagation() {} });
    await settle(clock, 300);
    assert.equal(oppRow()?.style.display, 'block');
    assert.equal(oppRow()?.textContent, 'Opp played Nf6 — develops the knight and attacks your e4 pawn.');
    assert.equal(panel.querySelector('[data-chessmate-move]').style.display, 'none', 'Point mode hides user hint before click');

    // Mastermind mode also displays oppIntent cleanly
    coachingSel.value = 'mastermind';
    coachingSel.dispatchEvent({ type: 'change', stopPropagation() {} });
    await settle(clock, 300);
    assert.equal(oppRow()?.style.display, 'block');
    assert.equal(goCalls >= goBeforeMode, true);

    // Disabled & Post-game clear oppIntent cleanly
    coachingSel.value = 'post_game';
    coachingSel.dispatchEvent({ type: 'change', stopPropagation() {} });
    await settle(clock, 200);
    assert.equal(oppRow()?.style.display, 'none');

    coachingSel.value = 'disabled';
    coachingSel.dispatchEvent({ type: 'change', stopPropagation() {} });
    await settle(clock, 200);
    assert.equal(oppRow()?.style.display, 'none');

    coachingSel.value = 'full';
    coachingSel.dispatchEvent({ type: 'change', stopPropagation() {} });
    await settle(clock, 300);
    assert.equal(oppRow()?.style.display, 'block');

    // User plays 2. e5 (opponent turn) -> oppIntent clears cleanly
    dom.movePiece('e4', 'e5');
    page.addMove('e5');
    await settle(clock, 500);
    assert.equal(oppRow()?.style.display, 'none');

    // Opp plays 2... Ng8 (retreats attacked knight -> oppIntent updates)
    dom.movePiece('f6', 'g8');
    page.addMove('Ng8');
    await settle(clock, 500);
    assert.equal(oppRow()?.style.display, 'block');
    assert.match(oppRow()?.textContent || '', /^Opp played Ng8 — retreats their attacked knight to safety\.$/);

    // #22 Game Over modal deactivates & clears oppIntent
    const modal = el('div', 'game-over-modal-component', 'Checkmate');
    dom.body.appendChild(modal);
    await settle(clock, 400);
    assert.equal(oppRow()?.style.display, 'none');
    watcher.stop();

    // Custom mid-game position: very first observed opponent move renders instantaneously even with 0 Stockfish responses!
    content.__resetEngine();
    const dom2 = createDom();
    const clock2 = createClock();
    globalThis.MutationObserver = dom2.MutationObserver;
    globalThis.Worker = class {
      postMessage(s) {
        const say = (l) => queueMicrotask(() => this.onmessage && this.onmessage({ data: l }));
        if (s === 'uci') say('uciok');
        else if (s === 'isready') say('readyok');
        // Never responds to `go`: proves oppIntent uses 0 Stockfish calls/answers!
      }
      terminate() {}
    };
    const s2 = makeStorage({ [COACHING_MODE_KEY]: 'point', [MODE_KEY]: 'orthodox', [BLUNDER_KEY]: false });
    globalThis.chrome = s2.api;
    const customBeforeOpp = '4k2r/8/8/8/8/8/4P3/4K3 b - - 0 1'; // Black to move (opp!)
    const { page: page2, loc: loc2 } = setupLiveBoard(dom2, {
      pathname: '/game/live/10302',
      orient: 'w',
      moves: ['Ke1'], // custom mid-game, opp turn
      fen: customBeforeOpp,
    });
    const w2 = content.start(dom2.doc, {
      setTimer: clock2.setTimer, clearTimer: clock2.clearTimer, now: clock2.now,
      loc: loc2, chromeApi: s2.api, storage: s2.storage,
    });
    await settle(clock2, 400);
    const panel2 = findPanel(dom2.doc);
    assert.equal(panel2.querySelector('[data-chessmate-opp-intent]') || null, null);

    // Very first observed opponent move in custom position: Rh8->h1! (0 Stockfish answers!)
    dom2.movePiece('h8', 'h1');
    page2.addMove('Rh1+');
    await settle(clock2, 200);
    const row2 = panel2.querySelector('[data-chessmate-opp-intent]');
    assert.equal(row2?.style.display, 'block');
    assert.match(row2?.textContent || '', /^Opp played Rh1\+ — checks your king/);
    w2.stop();

    // Regression: 1-tick board-before-movelist DOM lag on custom mid-game FEN must not drop oppIntent
    content.__resetEngine();
    const dom3 = createDom();
    const clock3 = createClock();
    globalThis.MutationObserver = dom3.MutationObserver;
    const s3 = makeStorage({ [COACHING_MODE_KEY]: 'point', [MODE_KEY]: 'orthodox', [BLUNDER_KEY]: false });
    globalThis.chrome = s3.api;
    const { page: page3, loc: loc3 } = setupLiveBoard(dom3, {
      pathname: '/game/live/10303',
      orient: 'w',
      moves: ['Ke1'],
      fen: customBeforeOpp,
    });
    const w3 = content.start(dom3.doc, {
      setTimer: clock3.setTimer, clearTimer: clock3.clearTimer, now: clock3.now,
      loc: loc3, chromeApi: s3.api, storage: s3.storage,
    });
    await settle(clock3, 400);
    const panel3 = findPanel(dom3.doc);

    // Tick 1: board updates 1 tick BEFORE move list (gap === 0, placement changed)
    dom3.movePiece('h8', 'h1');
    await settle(clock3, 200);
    const oppRow3 = () => panel3.querySelector('[data-chessmate-opp-intent]');
    assert.ok(!oppRow3() || oppRow3().style.display === 'none', 'half-updated tick keeps oppIntent hidden');

    // Tick 2: move list catches up (gap === 1) -> oppIntent must attribute Rh1+ cleanly!
    page3.addMove('Rh1+');
    await settle(clock3, 200);
    assert.equal(oppRow3()?.style.display, 'block');
    assert.match(oppRow3()?.textContent || '', /^Opp played Rh1\+ — checks your king/);

    // Subsequent user move with board-before-movelist lag clears oppIntent, then movelist-before-board lag on opp reply attributes cleanly
    dom3.movePiece('e1', 'd2');
    await settle(clock3, 200);
    assert.equal(oppRow3()?.style.display, 'none', 'user move on board clears oppIntent immediately');
    page3.addMove('Kd2');
    await settle(clock3, 200);
    assert.equal(oppRow3()?.style.display, 'none');

    page3.addMove('Rf1'); // movelist updates 1 tick before board
    await settle(clock3, 200);
    assert.equal(oppRow3()?.style.display, 'none');
    dom3.movePiece('h1', 'f1');
    await settle(clock3, 200);
    assert.equal(oppRow3()?.style.display, 'block');
    assert.match(oppRow3()?.textContent || '', /^Opp played Rf1 — /);
    w3.stop();
  } finally {
    globalThis.chrome = prevChrome;
    globalThis.fetch = prevFetch;
    globalThis.Worker = prevWorker;
    globalThis.MutationObserver = prevMO;
  }
});

// ---- 4. Real Stockfish WASM E2E test: full/point/mastermind opp intent + human-language blunders + EN/KO ----
test('real Stockfish WASM E2E: opponent last-move intent (full/point/mastermind), human blunder impact (zero ~pawns, revealMove:false safe), EN/KO live switch & defaults preserved', { timeout: 45000 }, async () => {
  const prevChrome = globalThis.chrome;
  const prevFetch = globalThis.fetch;
  const prevWorker = globalThis.Worker;
  const prevMO = globalThis.MutationObserver;

  const procs = new Set();
  let goCalls = 0;
  globalThis.fetch = async () => ({ blob: async () => new Blob(['x']), arrayBuffer: async () => new ArrayBuffer(4) });
  globalThis.Worker = class {
    constructor() {
      const p = spawn(process.execPath, [SF_SCRIPT], { stdio: ['pipe', 'pipe', 'inherit'] });
      procs.add(p);
      this.proc = p;
      let buf = '';
      p.stdout.on('data', (chunk) => {
        buf += chunk;
        const lines = buf.split('\n');
        buf = lines.pop();
        for (const l of lines) {
          if (this.onmessage) this.onmessage({ data: l });
        }
      });
    }
    postMessage(s) {
      if (typeof s === 'string' && s.startsWith('go')) goCalls++;
      this.proc.stdin.write(s + '\n');
    }
    terminate() {
      procs.delete(this.proc);
      try { this.proc.kill(); } catch { /* ignore */ }
    }
  };

  try {
    const dom = createDom();
    const clock = createClock();
    globalThis.MutationObserver = dom.MutationObserver;
    const { api, storage } = makeStorage({
      [COACHING_MODE_KEY]: 'full',
      [MODE_KEY]: 'orthodox',
      [HINT_LEVEL_KEY]: 'full',
      [BLUNDER_KEY]: true,
      [LANG_KEY]: 'en',
      [SETTINGS_KEY]: { useAi: false },
    });
    globalThis.chrome = api;

    const content = await import('../src/content.js');
    content.__resetEngine();

    const { page, loc } = setupLiveBoard(dom, { pathname: '/game/live/10399' });
    const w = content.start(dom.doc, {
      setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now,
      loc, chromeApi: api, storage,
    });
    for (let i = 0; i < 40; i++) {
      clock.advance(40);
      await tick();
      await new Promise((r) => setTimeout(r, 40));
      if (findPanel(dom.doc)?.querySelector('[data-chessmate-move]')?.textContent) break;
    }

    const panel = findPanel(dom.doc);
    assert.equal(panel.getAttribute('data-chessmate-coaching-mode'), 'full');
    const oppRow = () => panel.querySelector('[data-chessmate-opp-intent]');

    // 1. d4 (opp turn -> oppIntent empty)
    dom.movePiece('d2', 'd4');
    page.addMove('d4');
    await settle(clock, 300);
    await new Promise((r) => setTimeout(r, 600));
    assert.ok(!oppRow() || oppRow().style.display === 'none');

    // 1... Nf6 -> oppIntent appears immediately ("develops the knight and fights for the center")
    dom.movePiece('g8', 'f6');
    page.addMove('Nf6');
    await settle(clock, 300);
    await new Promise((r) => setTimeout(r, 800));
    assert.equal(oppRow()?.style.display, 'block');
    assert.match(oppRow()?.textContent || '', /^Opp played Nf6 — develops the knight and fights for the center\.$/);

    // EN <-> KO toggle -> 0 extra WASM calls
    const goBeforeLang = goCalls;
    panel.querySelector('[data-chessmate-lang-toggle]').click();
    await tick();
    assert.equal(goCalls, goBeforeLang, 'real WASM EN -> KO makes 0 extra Stockfish calls');
    assert.match(oppRow()?.textContent || '', /^상대 Nf6 — 나이트 전개로 중앙 주도권을 다툽니다\.$/);
    panel.querySelector('[data-chessmate-lang-toggle]').click();
    await tick();

    // 2. c4 g6 3. Nc3 Bh6?? (from ~0.00 position -> leaves bishop undefended to Bxh6) in Point coaching mode
    dom.movePiece('c2', 'c4');
    page.addMove('c4');
    await settle(clock, 300);
    await new Promise((r) => setTimeout(r, 700));

    // Switch to Point coaching mode while playing -> oppIntent persists on opp->user transitions
    const coachingSel = panel.querySelector('[data-chessmate-coaching]');
    coachingSel.value = 'point';
    coachingSel.dispatchEvent({ type: 'change', stopPropagation() {} });
    await settle(clock, 250);

    dom.movePiece('g7', 'g6');
    page.addMove('g6');
    for (let i = 0; i < 120; i++) {
      clock.advance(40);
      await tick();
      await new Promise((r) => setTimeout(r, 40));
      if (panel.querySelector('[data-chessmate-banner]')?.textContent?.includes('g6')) break;
    }
    assert.equal(oppRow()?.style.display, 'block');
    assert.match(oppRow()?.textContent || '', /^Opp played g6 — /);
    assert.equal(panel.querySelector('[data-chessmate-move]').style.display, 'none');

    // 3. Nc3 (user) -> oppIntent clears -> wait for Nc3 evaluation before 3... Bh6??
    dom.movePiece('b1', 'c3');
    page.addMove('Nc3');
    for (let i = 0; i < 120; i++) {
      clock.advance(40);
      await tick();
      await new Promise((r) => setTimeout(r, 40));
      if (panel.querySelector('[data-chessmate-banner]')?.textContent?.includes('Nc3')) break;
    }
    assert.equal(oppRow()?.style.display, 'none');

    dom.movePiece('f8', 'h6');
    page.addMove('Bh6');
    for (let i = 0; i < 240; i++) {
      clock.advance(40);
      await tick();
      await new Promise((r) => setTimeout(r, 50));
      if (panel.querySelector('[data-chessmate-banner]')?.getAttribute('data-chessmate-banner') === 'opp') break;
    }

    const banner = panel.querySelector('[data-chessmate-banner]');
    assert.equal(banner?.getAttribute('data-chessmate-banner'), 'opp');
    assert.equal(banner?.textContent, '🎯 Opponent blundered — left their bishop undefended. Find the winning move!');
    assert.doesNotMatch(banner?.textContent || '', /Bxh6|h6|pawns/i, 'spoiler-free and decimal-pawn-free');
    assert.equal(oppRow()?.style.display, 'block');
    assert.match(oppRow()?.textContent || '', /^Opp played Bh6 — /);

    // Mastermind mode check
    coachingSel.value = 'mastermind';
    coachingSel.dispatchEvent({ type: 'change', stopPropagation() {} });
    await settle(clock, 300);
    assert.equal(oppRow()?.style.display, 'block');

    w.stop();
  } finally {
    for (const p of procs) { try { p.kill(); } catch { /* ignore */ } }
    globalThis.chrome = prevChrome;
    globalThis.fetch = prevFetch;
    globalThis.Worker = prevWorker;
    globalThis.MutationObserver = prevMO;
  }
});
