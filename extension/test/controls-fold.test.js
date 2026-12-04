// End-to-end integration tests for secondary controls auto-fold, manual -/+ toggle, and auto-expand on game end (issue #56).
import test from 'node:test';
import assert from 'node:assert/strict';
import { OPENING_KEY } from '../src/openings.js';
import { COACHING_MODE_KEY, FEEDBACK_MODE_KEY } from '../src/feedback.js';
import { findOverlay } from '../src/overlay.js';
import { createDom, createClock, tick } from './fakedom.js';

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
const modeRowOf = (dom) => panelOf(dom)?.querySelector('[data-chessmate-mode-row]') || null;
const modeLabelOf = (dom) => panelOf(dom)?.querySelector('[data-chessmate-mode-label]') || null;
const vibesOf = (dom) => panelOf(dom)?.querySelector('[role="radiogroup"]') || null;
const foldBtnOf = (dom) => panelOf(dom)?.querySelector('[data-chessmate-controls-toggle]') || null;
const openingRowOf = (dom) => panelOf(dom)?.querySelector('[data-chessmate-opening-row]') || null;
const hintRowOf = (dom) => panelOf(dom)?.querySelector('[data-chessmate-hint-row]') || null;
const coachingRowOf = (dom) => panelOf(dom)?.querySelector('[data-chessmate-coaching-row]') || null;
const coachingSelectOf = (dom) => panelOf(dom)?.querySelector('[data-chessmate-coaching]') || null;
const langBtnOf = (dom) => panelOf(dom)?.querySelector('[data-chessmate-lang-toggle]') || null;

test('content.js integration: auto-fold after opening phase, manual -/+ override persistence, game-over / lobby / detach reset, and <24 pieces folding (issue #56)', async () => {
  const prevChrome = globalThis.chrome;
  const prevFetch = globalThis.fetch;
  const prevWorker = globalThis.Worker;
  const prevMO = globalThis.MutationObserver;

  let workersCreated = 0;
  let goCalls = 0;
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
    constructor() { workersCreated++; }
    postMessage(s) {
      const say = (l) => queueMicrotask(() => this.onmessage && this.onmessage({ data: l }));
      if (s === 'uci') say('uciok');
      else if (s === 'isready') say('readyok');
      else if (s.startsWith('go')) {
        goCalls++;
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

    // 1. Pre-game lobby: full box expanded (Play mode + Opening + Hint + Self-play), zero engine/overlay
    assert.equal(workersCreated, 0);
    assert.equal(goCalls, 0);
    assert.equal(findOverlay(page.board), null);
    assert.equal(foldBtnOf(dom)?.textContent, '–');
    assert.equal(foldBtnOf(dom)?.getAttribute('aria-expanded'), 'true');
    assert.equal(foldBtnOf(dom)?.getAttribute('title'), 'Hide extra controls');
    assert.equal(modeRowOf(dom)?.style.display, 'flex');
    assert.equal(openingRowOf(dom)?.style.display, 'flex');
    assert.equal(hintRowOf(dom)?.style.display, 'flex');
    assert.equal(coachingRowOf(dom)?.style.display, 'flex');

    // 2. Active game starts at move 0 -> moves 1-5 & deep in-book ply 10 stay expanded
    lobby.remove();
    const abortBtn = el(dom, 'button', 'abort-button', 'Abort');
    dom.body.appendChild(abortBtn);
    win.history.pushState({}, '', '/game/live/5601');
    await tick();
    await settle(clock, 600);
    assert.equal(foldBtnOf(dom)?.textContent, '–');
    assert.equal(foldBtnOf(dom)?.getAttribute('aria-expanded'), 'true');
    assert.equal(openingRowOf(dom)?.style.display, 'flex');
    assert.equal(hintRowOf(dom)?.style.display, 'flex');
    assert.equal(coachingRowOf(dom)?.style.display, 'flex');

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
      ['f6', 'd5', 'Nxd5'],
    ];
    for (const [f, t, san] of friedLiverSteps) {
      capMove(f, t);
      page.addMove(san);
      await tick();
      await settle(clock, 300);
      assert.equal(foldBtnOf(dom)?.textContent, '–', `opening/book move ${san} stays unfolded`);
      assert.equal(foldBtnOf(dom)?.getAttribute('aria-expanded'), 'true');
      assert.equal(openingRowOf(dom)?.style.display, 'flex');
      assert.equal(hintRowOf(dom)?.style.display, 'flex');
      assert.equal(coachingRowOf(dom)?.style.display, 'flex');
    }

    // 3. Move 6+ out of book (6. Nxf7 on opponent turn, then 6...Kxf7 on user turn) -> auto-folds!
    capMove('g5', 'f7');
    page.addMove('Nxf7');
    await tick();
    await settle(clock, 300);
    assert.equal(foldBtnOf(dom)?.textContent, '+', 'auto-folds immediately on opponent turn past opening');
    assert.equal(foldBtnOf(dom)?.getAttribute('aria-expanded'), 'false');
    assert.equal(foldBtnOf(dom)?.getAttribute('title'), 'Show extra controls');
    assert.equal(modeRowOf(dom)?.style.display, 'flex');
    assert.equal(modeLabelOf(dom)?.style.display, 'block');
    assert.equal(vibesOf(dom)?.style.display, 'flex');
    assert.equal(coachingRowOf(dom)?.style.display, 'flex');
    assert.equal(openingRowOf(dom)?.style.display, 'none');
    assert.equal(hintRowOf(dom)?.style.display, 'none');

    capMove('e8', 'f7');
    page.addMove('Kxf7');
    await tick();
    await settle(clock, 800);
    assert.equal(foldBtnOf(dom)?.textContent, '+', 'stays auto-folded on user turn in middlegame');
    assert.equal(foldBtnOf(dom)?.getAttribute('aria-expanded'), 'false');
    assert.equal(coachingRowOf(dom)?.style.display, 'flex');
    assert.equal(openingRowOf(dom)?.style.display, 'none');
    assert.equal(hintRowOf(dom)?.style.display, 'none');
    assert.equal(dom.runaway, false);

    // 4. Manual click on '+' unfolds Hint (while Opening stays hidden per #44) and does NOT snap back on next moves!
    foldBtnOf(dom).click();
    await tick();
    assert.equal(foldBtnOf(dom)?.textContent, '–');
    assert.equal(foldBtnOf(dom)?.getAttribute('aria-expanded'), 'true');
    assert.equal(openingRowOf(dom)?.style.display, 'none', '#44 Opening stays hidden past opening phase even when manually unfolded');
    assert.equal(hintRowOf(dom)?.style.display, 'flex', 'Hint Ladder becomes reachable on + click');
    assert.equal(coachingRowOf(dom)?.style.display, 'flex');

    // Play 7. Qf3+ (opp turn) and 7...Kg8 (user turn) -> manual unfold MUST persist (no snap back!)
    capMove('d1', 'f3');
    page.addMove('Qf3+');
    await tick();
    await settle(clock, 300);
    assert.equal(foldBtnOf(dom)?.textContent, '–', 'manual unfold persists on opponent turn');
    assert.equal(hintRowOf(dom)?.style.display, 'flex');

    capMove('f7', 'g8');
    page.addMove('Kg8');
    await tick();
    await settle(clock, 500);
    assert.equal(foldBtnOf(dom)?.textContent, '–', 'manual unfold persists on subsequent user turn');
    assert.equal(hintRowOf(dom)?.style.display, 'flex');

    // 5. Manual click on '–' folds Hint again and persists on next move
    foldBtnOf(dom).click();
    await tick();
    assert.equal(foldBtnOf(dom)?.textContent, '+');
    assert.equal(foldBtnOf(dom)?.getAttribute('aria-expanded'), 'false');
    assert.equal(hintRowOf(dom)?.style.display, 'none');
    assert.equal(coachingRowOf(dom)?.style.display, 'flex');

    // 6. Game finishes (neg:game-over) -> resets controlsFoldManual and auto-expands FULL box (Play mode + Opening + Hint)!
    const gameOver = el(dom, 'div', 'game-over-modal-component', 'Checkmate');
    dom.body.appendChild(gameOver);
    await tick();
    await settle(clock, 300);
    assert.equal(foldBtnOf(dom)?.textContent, '–', 'game-over resets toggle to expanded');
    assert.equal(foldBtnOf(dom)?.getAttribute('aria-expanded'), 'true');
    assert.equal(modeRowOf(dom)?.style.display, 'flex');
    assert.equal(openingRowOf(dom)?.style.display, 'flex', 'game-over restores Opening row');
    assert.equal(hintRowOf(dom)?.style.display, 'flex', 'game-over restores Hint row');
    assert.equal(coachingRowOf(dom)?.style.display, 'flex');

    // 7. New game starts clean (controlsFoldManual cleared), then returns directly to lobby from middlegame -> resets to full box
    gameOver.remove();
    abortBtn.remove();
    for (const c of [...page.ml.children]) c.remove();
    for (const c of [...page.board.children]) c.remove();
    const freshBoard = dom.makeBoard();
    for (const c of [...freshBoard.children]) page.board.appendChild(c);
    dom.body.appendChild(abortBtn);
    win.history.pushState({}, '', '/game/live/5602');
    await tick();
    await settle(clock, 400);
    assert.equal(foldBtnOf(dom)?.textContent, '–', 'new game starts unfolded');
    assert.equal(openingRowOf(dom)?.style.display, 'flex');

    // Play out-of-book moves past move 5 -> auto-folds again (proving controlsFoldManual was reset!)
    const earlyOutOfBook = [
      ['e2', 'e4', 'e4'], ['a7', 'a6', 'a6'],
      ['d2', 'd4', 'd4'], ['h7', 'h6', 'h6'],
      ['g1', 'f3', 'Nf3'], ['a6', 'a5', 'a5'],
      ['b1', 'c3', 'Nc3'], ['h6', 'h5', 'h5'],
      ['f1', 'c4', 'Bc4'],
    ];
    for (const [f, t, san] of earlyOutOfBook) {
      capMove(f, t);
      page.addMove(san);
      await tick();
      await settle(clock, 200);
      assert.equal(foldBtnOf(dom)?.textContent, '–', `move ${san} (<10 plies) stays unfolded`);
    }
    capMove('c7', 'c6');
    page.addMove('c6');
    await tick();
    await settle(clock, 400);
    assert.equal(foldBtnOf(dom)?.textContent, '+', 'ply 10 out of book auto-folds in new game');
    assert.equal(openingRowOf(dom)?.style.display, 'none');
    assert.equal(hintRowOf(dom)?.style.display, 'none');
    assert.equal(coachingRowOf(dom)?.style.display, 'flex');

    // Manually click '+' then return directly to lobby without game-over modal -> resets controlsFoldManual & expands full box!
    foldBtnOf(dom).click();
    await tick();
    assert.equal(foldBtnOf(dom)?.textContent, '–');
    abortBtn.remove();
    dom.body.appendChild(lobby);
    win.history.pushState({}, '', '/play/online');
    await tick();
    await settle(clock, 300);
    assert.equal(foldBtnOf(dom)?.textContent, '–', 'returning to lobby expands full box');
    assert.equal(openingRowOf(dom)?.style.display, 'flex');
    assert.equal(hintRowOf(dom)?.style.display, 'flex');
    assert.equal(coachingRowOf(dom)?.style.display, 'flex');

    // 8. Endgame (< 24 pieces) on /analysis even with 0 moves auto-folds, and restoring 32 pieces auto-expands
    lobby.remove();
    for (const c of [...page.ml.children]) c.remove();
    let removed = 0;
    for (const sq of Object.keys(dom.pieces)) {
      if (sq === 'e1' || sq === 'e8' || sq === 'g8' || sq === 'g1') continue;
      dom.pieces[sq].remove();
      delete dom.pieces[sq];
      if (++removed >= 10) break;
    }
    assert.equal(Object.keys(dom.pieces).length, 22);
    win.history.pushState({}, '', '/analysis');
    await tick();
    await settle(clock, 300);
    assert.equal(foldBtnOf(dom)?.textContent, '+', '< 24 pieces auto-folds secondary controls');
    assert.equal(foldBtnOf(dom)?.getAttribute('aria-expanded'), 'false');
    assert.equal(openingRowOf(dom)?.style.display, 'none');
    assert.equal(hintRowOf(dom)?.style.display, 'none');
    assert.equal(coachingRowOf(dom)?.style.display, 'flex');

    for (const c of [...page.board.children]) c.remove();
    const restoredBoard = dom.makeBoard();
    for (const c of [...restoredBoard.children]) page.board.appendChild(c);
    await tick();
    await settle(clock, 300);
    assert.equal(foldBtnOf(dom)?.textContent, '–', 'resetting analysis to 32 pieces auto-expands full box');
    assert.equal(openingRowOf(dom)?.style.display, 'flex');
    assert.equal(hintRowOf(dom)?.style.display, 'flex');
    assert.equal(coachingRowOf(dom)?.style.display, 'flex');

    // 9. Board element replacement (detach -> attach) resets controlsFoldManual cleanly
    foldBtnOf(dom).click(); // manual fold in opening
    await tick();
    assert.equal(foldBtnOf(dom)?.textContent, '+');
    page.board.remove();
    await tick();
    await settle(clock, 200);
    const replacedBoard = dom.makeBoard();
    page.layout.appendChild(replacedBoard);
    await tick();
    await settle(clock, 300);
    assert.equal(foldBtnOf(dom)?.textContent, '–', 'board detach/re-attach resets manual fold to expanded');
    assert.equal(openingRowOf(dom)?.style.display, 'flex');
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

test('content.js integration: manual fold during opening, feedbackMode always keeps Self-play reachable, EN/KO live tooltips, and lobby fold stability (issue #56)', async () => {
  const prevChrome = globalThis.chrome;
  const prevFetch = globalThis.fetch;
  const prevWorker = globalThis.Worker;
  const prevMO = globalThis.MutationObserver;

  let goCalls = 0;
  const storageListeners = [];
  const store = { 'chessmate.settings': { useAi: false } };
  const api = {
    runtime: { getURL: (p) => p, sendMessage: async () => ({ ok: true }) },
    storage: {
      local: { get: async (k) => (typeof k === 'string' && k in store ? { [k]: store[k] } : {}), set: async (o) => Object.assign(store, o) },
      onChanged: { addListener: (fn) => storageListeners.push(fn) },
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
        goCalls++;
        say('info depth 10 multipv 1 score cp 25 pv e2e4 e7e5');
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
    await settle(clock, 400);

    // 1. Lobby manual fold stays folded across unrelated lobby DOM churn, then resets when game starts
    foldBtnOf(dom).click();
    await tick();
    assert.equal(foldBtnOf(dom)?.textContent, '+');
    lobby.appendChild(el(dom, 'div', 'extra-lobby-note', 'Rated'));
    await settle(clock, 300);
    assert.equal(foldBtnOf(dom)?.textContent, '+', 'manual lobby fold does not snap open on lobby DOM updates');

    // Start active game -> resets manual fold to expanded for opening phase
    lobby.remove();
    const abortBtn = el(dom, 'button', 'abort-button', 'Abort');
    dom.body.appendChild(abortBtn);
    win.history.pushState({}, '', '/game/live/5603');
    await tick();
    await settle(clock, 600);
    assert.equal(foldBtnOf(dom)?.textContent, '–');
    assert.equal(openingRowOf(dom)?.style.display, 'flex');

    // 2. Manual fold during opening (move 1) keeps all 3 secondary rows folded on moves 1-5
    foldBtnOf(dom).click();
    await tick();
    assert.equal(foldBtnOf(dom)?.textContent, '+');
    assert.equal(openingRowOf(dom)?.style.display, 'none');
    assert.equal(hintRowOf(dom)?.style.display, 'none');
    assert.equal(coachingRowOf(dom)?.style.display, 'flex');

    capMove('e2', 'e4');
    page.addMove('e4');
    await tick();
    await settle(clock, 300);
    assert.equal(foldBtnOf(dom)?.textContent, '+', 'manual fold during opening does not auto-unfold on next opening move');
    assert.equal(openingRowOf(dom)?.style.display, 'none');

    // Unfold manually during opening -> restores Opening + Hint while top-level Coaching remains flex
    foldBtnOf(dom).click();
    await tick();
    assert.equal(foldBtnOf(dom)?.textContent, '–');
    assert.equal(openingRowOf(dom)?.style.display, 'flex');
    assert.equal(hintRowOf(dom)?.style.display, 'flex');
    assert.equal(coachingRowOf(dom)?.style.display, 'flex');

    // 3. EN <-> Korean toggle updates fold button title/aria-label with 0 extra engine calls
    const goBeforeLang = goCalls;
    langBtnOf(dom).click();
    await tick();
    assert.equal(goCalls, goBeforeLang, 'EN -> KO causes 0 extra Stockfish calls');
    assert.equal(foldBtnOf(dom)?.getAttribute('title'), '추가 설정 접기');
    assert.equal(foldBtnOf(dom)?.getAttribute('aria-label'), '추가 설정 접기');
    foldBtnOf(dom).click();
    await tick();
    assert.equal(foldBtnOf(dom)?.getAttribute('title'), '추가 설정 펼치기');
    assert.equal(foldBtnOf(dom)?.getAttribute('aria-label'), '추가 설정 펼치기');
    langBtnOf(dom).click();
    await tick();
    assert.equal(goCalls, goBeforeLang, 'KO -> EN causes 0 extra Stockfish calls');
    assert.equal(foldBtnOf(dom)?.getAttribute('title'), 'Show extra controls');

    // 4. Switching to post_game via legacy FEEDBACK_MODE_KEY keeps top-level Coaching selector visible even when folded;
    //    toggling back to full mid-game respects manual fold (stays folded since user manually clicked above)
    for (const fn of storageListeners) fn({ [FEEDBACK_MODE_KEY]: { newValue: true } }, 'local');
    await settle(clock, 200);
    assert.equal(coachingRowOf(dom)?.style.display, 'flex', 'top-level Coaching selector stays visible in post_game even when folded');
    assert.equal(coachingSelectOf(dom)?.value, 'post_game');
    assert.equal(foldBtnOf(dom)?.style.display, 'none');
    assert.equal(modeRowOf(dom)?.style.display, 'none');
    assert.equal(openingRowOf(dom)?.style.display, 'none');
    assert.equal(hintRowOf(dom)?.style.display, 'none');

    for (const fn of storageListeners) fn({ [FEEDBACK_MODE_KEY]: { newValue: false } }, 'local');
    await settle(clock, 200);
    assert.equal(coachingSelectOf(dom)?.value, 'full');
    assert.equal(foldBtnOf(dom)?.style.display, 'block');
    assert.equal(foldBtnOf(dom)?.textContent, '+', 'manual fold preserved after returning to full mode mid-game');

    // Click '+' then switch Coaching selector on panel to post_game, end game via modal, then switch back to full -> full box restored!
    foldBtnOf(dom).click();
    await tick();
    const sel = coachingSelectOf(dom);
    sel.value = 'post_game';
    sel.dispatchEvent({ type: 'change', stopPropagation() {} });
    await settle(clock, 300);
    assert.equal(coachingRowOf(dom)?.style.display, 'flex');
    assert.equal(foldBtnOf(dom)?.style.display, 'none');

    // End game while in post_game, then switch back to full -> full box shown unfolded!
    const modal = el(dom, 'div', 'game-over-modal-component', 'Checkmate');
    dom.body.appendChild(modal);
    await tick();
    await settle(clock, 300);
    assert.equal(coachingRowOf(dom)?.style.display, 'flex');

    sel.value = 'full';
    sel.dispatchEvent({ type: 'change', stopPropagation() {} });
    await settle(clock, 300);
    assert.equal(store[COACHING_MODE_KEY], 'full');
    assert.equal(store[FEEDBACK_MODE_KEY], false);
    assert.equal(foldBtnOf(dom)?.style.display, 'block');
    assert.equal(foldBtnOf(dom)?.textContent, '–', 'returning to full after game-over shows full unfolded box');
    assert.equal(openingRowOf(dom)?.style.display, 'flex');
    assert.equal(hintRowOf(dom)?.style.display, 'flex');
    assert.equal(coachingRowOf(dom)?.style.display, 'flex');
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
