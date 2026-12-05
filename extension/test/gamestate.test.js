// Issue #22: active-game gate, fail-closed wiring, SPA navigation, engine/scheduler cleanup & diagnostics tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createDom, createClock, tick } from './fakedom.js';
import { safePathname, classifyUrl, evaluateGameState, isGameActive, formatDiagnostics } from '../src/gamestate.js';
import { createAnalysisScheduler } from '../src/analysis.js';
import { relevantRecords, LIVE_WARNING_TEXT } from '../src/guard.js';
import { findOverlay, showBlunderMarks } from '../src/overlay.js';
import { findBanner } from '../src/fairplay.js';

// ---- harness: fake Stockfish worker + chrome API + fake timers -----------------------------------------------------
let workersCreated = 0;
let workerStops = 0;
let workerMode = 'ok'; // 'ok' | 'hold'
let heldGoResolve = null;
let llmCalls = 0;
let llmMode = 'ok'; // 'ok' | 'hold'
let heldLlmResolve = null;

globalThis.chrome = {
  runtime: {
    getURL: (p) => p,
    sendMessage: async (msg) => {
      if (msg?.type === 'chessmate:explain') {
        llmCalls++;
        if (llmMode === 'hold') return new Promise((r) => { heldLlmResolve = r; });
        return { text: 'Control the center on move one.', source: 'llm' };
      }
      return { ok: true };
    },
  },
};
globalThis.fetch = async () => ({ blob: async () => new Blob(['x']), arrayBuffer: async () => new ArrayBuffer(4) });
globalThis.Worker = class {
  constructor() { workersCreated++; }
  postMessage(s) {
    const say = (l) => queueMicrotask(() => this.onmessage && this.onmessage({ data: l }));
    if (s === 'uci') say('uciok');
    else if (s === 'isready') say('readyok');
    else if (s === 'stop') {
      workerStops++;
      if (heldGoResolve) { const r = heldGoResolve; heldGoResolve = null; r(); }
      say('bestmove e2e4');
    } else if (s.startsWith('go')) {
      if (workerMode === 'hold') {
        heldGoResolve = () => { say('info depth 8 multipv 1 score cp 25 pv e2e4 e7e5'); say('bestmove e2e4'); };
      } else {
        say('info depth 10 multipv 1 score cp 30 pv e2e4 e7e5');
        say('bestmove e2e4');
      }
    }
  }
  terminate() {}
};

const content = await import('../src/content.js');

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

function addGlobalNav(dom) {
  const nav = el(dom, 'nav', 'nav-panel');
  for (const [href, label] of [['/play', 'Play'], ['/puzzles', 'Puzzles'], ['/learn', 'Learn'], ['/watch', 'Watch']]) {
    const a = el(dom, 'a', 'nav-link-component', label, { href });
    nav.appendChild(a);
  }
  dom.body.appendChild(nav);
  return nav;
}

/** Build a DOM shaped like the owner's `/play/online` lobby screenshot. */
function makeLobbyPage(dom, { includeNav = true } = {}) {
  if (includeNav) addGlobalNav(dom);
  const layout = el(dom, 'div', 'board-layout-main');
  const topPlayer = el(dom, 'div', 'player-component');
  topPlayer.append(el(dom, 'span', 'user-username-component', 'Opponent'));
  const topClock = el(dom, 'div', 'clock-component clock-top');
  const topT = el(dom, 'span', 'clock-time-monospace', '10:00');
  topClock.appendChild(topT);
  topPlayer.appendChild(topClock);

  const board = dom.makeBoard();

  const botPlayer = el(dom, 'div', 'player-component');
  botPlayer.append(el(dom, 'span', 'user-username-component', 'Player'));
  const botClock = el(dom, 'div', 'clock-component clock-bottom');
  const botT = el(dom, 'span', 'clock-time-monospace', '10:00');
  botClock.appendChild(botT);
  botPlayer.appendChild(botClock);

  layout.append(topPlayer, board, botPlayer);

  const side = el(dom, 'div', 'sidebar-play-component new-game-index-component');
  const tabs = el(dom, 'div', 'tabs-component');
  tabs.append(
    el(dom, 'div', 'tabs-tab active', 'New Game', { role: 'tab', 'aria-selected': 'true' }),
    el(dom, 'div', 'tabs-tab', 'Games', { role: 'tab', 'aria-selected': 'false' }),
    el(dom, 'div', 'tabs-tab', 'Players', { role: 'tab', 'aria-selected': 'false' }),
  );
  const timeBtn = el(dom, 'button', 'selector-button-button', '10 min (Rapid)');
  const ratedRow = el(dom, 'div', 'rated-toggle', 'Rated');
  const grid = el(dom, 'div', 'time-selector-component');
  grid.append(
    el(dom, 'div', 'time-group-header', 'Bullet'),
    el(dom, 'button', '', '1 min'),
    el(dom, 'div', 'time-group-header', 'Blitz'),
    el(dom, 'button', '', '3 min'),
    el(dom, 'div', 'time-group-header', 'Rapid'),
    el(dom, 'button', '', '10 min'),
  );
  const startBtn = el(dom, 'button', 'cc-button-primary', 'Start Game');
  const customBtn = el(dom, 'button', 'cc-button-secondary', 'Custom Challenge');
  const friendBtn = el(dom, 'button', 'cc-button-secondary', 'Play a Friend');
  const tournBtn = el(dom, 'button', 'cc-button-secondary', 'Tournaments');
  side.append(tabs, timeBtn, ratedRow, grid, startBtn, customBtn, friendBtn, tournBtn);

  const ad = el(dom, 'div', 'ad-slot');
  const adT = el(dom, 'div', '', 'Lexus RZ');
  ad.appendChild(adT);
  dom.body.append(layout, side, ad);
  return { layout, board, side, topT, botT, topClock, botClock };
}

function makeComputerStartPage(dom) {
  addGlobalNav(dom);
  const page = dom.makeLivePage({ moveListEmpty: true });
  const header = el(dom, 'div', 'bot-selection-header', 'Play Bots');
  const speech = el(dom, 'div', 'bot-speech-bubble', 'Choose a bot to play, watch out for checkmate!');
  const bots = el(dom, 'div', 'bot-selection-component');
  const chooseBtn = el(dom, 'button', 'cc-button-primary', 'Choose');
  bots.append(header, speech, chooseBtn);
  dom.body.appendChild(bots);
  return { ...page, bots, chooseBtn };
}

function makeSpaWin(loc) {
  const listeners = new Map();
  const win = {
    innerWidth: 1400,
    innerHeight: 900,
    history: {
      pushState(_st, _t, url) { if (url) loc.pathname = String(url); },
      replaceState(_st, _t, url) { if (url) loc.pathname = String(url); },
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type) {
      for (const fn of [...(listeners.get(type) || [])]) fn({ type });
    },
    listenerCount(type) { return listeners.get(type)?.size || 0; },
  };
  return win;
}

const panelOf = (dom) => dom.doc.querySelector('[data-chessmate-panel]');
const warnOf = (dom) => panelOf(dom)?.children.find((c) => c.getAttribute('data-chessmate-warning'));
const bannerOf = (dom) => panelOf(dom)?.children.find((c) => c.getAttribute('data-chessmate-banner'));
const moveOf = (dom) => panelOf(dom)?.children.find((c) => c.getAttribute('data-chessmate-move') !== null);
const bodyOf = (dom) => panelOf(dom)?.children.find((c) => c.getAttribute('data-chessmate-body') !== null);
const statusOf = (dom) => panelOf(dom)?.querySelector?.('[data-chessmate-status]') || null;
const vibesOf = (dom) => panelOf(dom)?.querySelector?.('[role="radiogroup"]') || null;

function assertBarOnly(dom, expectedStatus = 'Ready', { allowWarning = false } = {}) {
  const p = panelOf(dom);
  assert.ok(p && p.style.display !== 'none', 'compact control bar stays visible when a board is present');
  assert.equal(p.getAttribute('data-chessmate-state'), 'bar');
  assert.ok(vibesOf(dom) && vibesOf(dom).style.display === 'flex', 'vibe selector reachable');
  assert.equal(statusOf(dom)?.textContent, expectedStatus);
  assert.equal(moveOf(dom)?.style.display, 'none', 'move heading hidden when bar-only');
  assert.equal(moveOf(dom)?.textContent, '', 'move heading empty when bar-only');
  assert.equal(bodyOf(dom)?.style.display, 'none', 'Why body hidden when bar-only');
  assert.equal(bodyOf(dom)?.children?.[1]?.textContent, '', 'Why text empty');
  assert.equal(bodyOf(dom)?.children?.[3]?.textContent, '', 'Source hint empty');
  if (!allowWarning) {
    assert.ok(!warnOf(dom) || warnOf(dom).style.display === 'none', 'no live warning');
    assert.ok(!bannerOf(dom) || bannerOf(dom).style.display === 'none', 'no blunder banner');
  }
}

function resetHarness(mode = 'ok', lm = 'ok') {
  content.__resetEngine();
  workersCreated = 0;
  workerStops = 0;
  workerMode = mode;
  heldGoResolve = null;
  llmCalls = 0;
  llmMode = lm;
  heldLlmResolve = null;
}

// ---- 1. URL classification & safePathname -------------------------------------------------------------------------
test('safePathname strips query/hash secrets and handles hostile/missing locations', () => {
  assert.equal(safePathname({ pathname: '/Play/Online/?token=sk-123#secret' }), '/play/online');
  assert.equal(safePathname({ pathname: '/game/live/123/' }), '/game/live/123');
  assert.equal(safePathname({ pathname: '/' }), '/');
  assert.equal(safePathname({ get pathname() { throw new Error('boom'); } }), '');
  for (const bad of [null, undefined, {}, { pathname: null }, { pathname: 42 }, { pathname: false }]) {
    assert.equal(safePathname(bad), '');
  }
  assert.deepEqual(classifyUrl('/play/online'), { lobbyUrl: true, computerUrl: false, urlActive: false, isAnalysis: false });
  assert.deepEqual(classifyUrl('/play'), { lobbyUrl: true, computerUrl: false, urlActive: false, isAnalysis: false });
  assert.deepEqual(classifyUrl('/play/computer'), { lobbyUrl: false, computerUrl: true, urlActive: false, isAnalysis: false });
  assert.deepEqual(classifyUrl('/game/live/99'), { lobbyUrl: false, computerUrl: false, urlActive: true, isAnalysis: false });
  assert.deepEqual(classifyUrl('/game/daily/5'), { lobbyUrl: false, computerUrl: false, urlActive: true, isAnalysis: false });
  assert.deepEqual(classifyUrl('/analysis/game/live/9'), { lobbyUrl: false, computerUrl: false, urlActive: true, isAnalysis: true });
  assert.deepEqual(classifyUrl('/puzzles/rated'), { lobbyUrl: false, computerUrl: false, urlActive: true, isAnalysis: false });
});

// ---- 2. Lobby screenshot fixture & fail-closed boot ---------------------------------------------------------------
test('screenshot-like /play/online lobby: gate returns false, compact control bar shown with zero Stockfish/LLM/overlay/banner/suggestion', async () => {
  resetHarness();
  const dom = createDom();
  const clock = createClock();
  globalThis.MutationObserver = dom.MutationObserver;
  const page = makeLobbyPage(dom);
  const loc = { pathname: '/play/online' };

  const ev = evaluateGameState(dom.doc, loc);
  assert.equal(ev.active, false);
  assert.equal(ev.signals.lobbyUrl, true);
  assert.equal(ev.signals.lobbyUi, true);
  assert.ok(ev.reasons.includes('neg:lobby-url'));
  assert.ok(ev.reasons.includes('neg:lobby-setup-ui'));
  assert.ok(ev.reasons.includes('neg:time-control-picker'));
  assert.ok(ev.reasons.includes('neg:lobby-players'));

  const watcher = content.start(dom.doc, { setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now, loc });
  await settle(clock, 1500);

  assert.equal(workersCreated, 0, 'Stockfish MUST NOT load on lobby');
  assert.equal(llmCalls, 0, 'LLM MUST NOT be called on lobby');
  assert.equal(findOverlay(page.board), null, 'no arrow/overlay on lobby board');
  assert.equal(findBanner(dom.doc), null, 'no M4 fair-play banner on lobby');
  assertBarOnly(dom, 'Ready');
  watcher.stop();
});

// ---- 3. Global nav links & unselected New Game tab must not cause false negatives ---------------------------------
test('left global <nav> links (Play, Puzzles, Learn) and unselected New Game tab do not block active sessions', () => {
  for (const pathname of ['/game/live/123456', '/analysis', '/puzzles/rated']) {
    const dom = createDom();
    addGlobalNav(dom);
    const page = dom.makeLivePage({ moveListEmpty: pathname !== '/game/live/123456', moves: ['e4', 'e5'] });
    const tabs = el(dom, 'div', 'tabs-component');
    tabs.append(
      el(dom, 'div', 'tabs-tab active', 'Moves', { role: 'tab', 'aria-selected': 'true' }),
      el(dom, 'div', 'tabs-tab', 'New Game', { role: 'tab', 'aria-selected': 'false' }),
    );
    dom.body.appendChild(tabs);
    assert.equal(isGameActive(dom.doc, { pathname }, { silent: true }), true, pathname);
    void page;
  }
});

// ---- 4. Live game start (move 0, user is White) & mid-game -------------------------------------------------------
test('live game start (move 0, user as White): activates and renders move 1 recommendation (default no live warning; opt-in shows warning)', async () => {
  resetHarness();
  const dom = createDom();
  const clock = createClock();
  globalThis.MutationObserver = dom.MutationObserver;
  addGlobalNav(dom);
  const page = dom.makeLivePage({ moveListEmpty: true });
  page.botT.parentNode.className = 'clock-component clock-bottom clock-player-turn';
  dom.body.appendChild(el(dom, 'button', 'abort-button', 'Abort'));
  const loc = { pathname: '/game/live/555123' };

  const ev = evaluateGameState(dom.doc, loc);
  assert.equal(ev.active, true);
  assert.equal(ev.signals.urlActive, true);
  assert.equal(ev.signals.activeControls, true);
  assert.equal(ev.signals.runningClock, true);
  assert.equal(ev.signals.hasMoves, false);

  const watcher = content.start(dom.doc, { setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now, loc });
  await settle(clock, 1200);

  assert.equal(workersCreated, 1, 'Stockfish runs for move 0 of live game');
  assert.ok(findOverlay(page.board), 'move 1 arrow rendered');
  const p = panelOf(dom);
  assert.ok(p && p.style.display !== 'none', 'panel visible on live move 0');
  assert.ok(p.textContent.includes('e4'), 'shows move 1 SAN recommendation');
  assert.ok(p.textContent.includes('Source: Engine'), 'shows Source: Engine by default');
  assert.equal(llmCalls, 0, 'useAi: false default triggers 0 LLM calls');
  assert.ok(!warnOf(dom) || warnOf(dom).style.display === 'none', 'live warning off by default on live vs person');
  watcher.stop();

  // Opt-in ON: live warning shown at move 0
  resetHarness();
  const domOpt = createDom();
  const clockOpt = createClock();
  globalThis.MutationObserver = domOpt.MutationObserver;
  addGlobalNav(domOpt);
  domOpt.makeLivePage({ moveListEmpty: true });
  domOpt.body.appendChild(el(domOpt, 'button', 'abort-button', 'Abort'));
  const optStorage = { get: async () => ({ 'chessmate.liveWarning': true }), set: async () => {} };
  const wOpt = content.start(domOpt.doc, { setTimer: clockOpt.setTimer, clearTimer: clockOpt.clearTimer, now: clockOpt.now, loc, storage: optStorage });
  await settle(clockOpt, 1200);
  assert.equal(warnOf(domOpt).style.display, 'block', 'opt-in live warning shown on live vs person');
  wOpt.stop();
});

test('mid-game live URLs (/game/<id>, /game/daily/<id>, /live/game/<id>, /live) are active', () => {
  for (const pathname of ['/game/188498952154', '/game/daily/77', '/live/game/88', '/live']) {
    const dom = createDom();
    const page = dom.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5'] });
    page.botT.parentNode.className = 'clock-component clock-bottom clock-player-turn';
    dom.body.appendChild(el(dom, 'button', 'resign-button', 'Resign'));
    assert.equal(isGameActive(dom.doc, { pathname }, { silent: true }), true, pathname);
  }
});

// ---- 5. Game over / aborted states & chat false-positive protection -----------------------------------------------
test('game over / aborted / post-game states force inactive even on /game/live/<id>', () => {
  const variants = [
    (dom) => dom.body.appendChild(el(dom, 'div', 'game-over-modal-component', 'White Won by Checkmate')),
    (dom) => dom.body.appendChild(el(dom, 'div', '', 'Game Aborted', { role: 'dialog' })),
    (dom) => dom.body.appendChild(el(dom, 'div', 'game-status', 'Aborted')),
    (dom) => dom.body.appendChild(el(dom, 'div', 'game-status', 'Won by resignation')),
    (dom) => dom.body.appendChild(el(dom, 'div', 'game-status', 'Draw')),
    (dom) => dom.body.appendChild(el(dom, 'div', 'game-result', '1-0')),
    (dom) => dom.body.appendChild(el(dom, 'div', 'game-result', '0-1')),
    (dom) => dom.body.appendChild(el(dom, 'div', 'game-result', '1/2-1/2')),
    (dom) => dom.body.appendChild(el(dom, 'div', 'game-result', '½-½')),
    (dom) => dom.body.appendChild(el(dom, 'button', '', 'Rematch')),
    (dom) => dom.body.appendChild(el(dom, 'button', '', 'New 10 min')),
    (dom) => dom.body.appendChild(el(dom, 'button', '', 'Play Again')),
  ];
  for (let i = 0; i < variants.length; i++) {
    const dom = createDom();
    dom.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5'] });
    variants[i](dom);
    const ev = evaluateGameState(dom.doc, { pathname: '/game/live/123' });
    assert.equal(ev.active, false, `variant ${i}`);
    assert.equal(ev.signals.gameOver, true, `variant ${i} gameOver`);
  }
});

test('chat bubbles and non-result dialogs do not false-positive gameOver', () => {
  const dom = createDom();
  dom.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5'] });
  dom.body.appendChild(el(dom, 'div', 'chat-messages', 'good game, avoid checkmate or draw! rematch next?'));
  dom.body.appendChild(el(dom, 'div', 'settings-modal', 'Board Theme', { role: 'dialog' }));
  assert.equal(isGameActive(dom.doc, { pathname: '/game/live/123' }, { silent: true }), true);
});

// ---- 6. /play/computer start screen vs active bot game -----------------------------------------------------------
test('/play/computer bot-selection start screen is inactive; active bot game is active without live warning', async () => {
  // Start screen with bot picker
  resetHarness();
  const domStart = createDom();
  const clockStart = createClock();
  globalThis.MutationObserver = domStart.MutationObserver;
  makeComputerStartPage(domStart);
  const wStart = content.start(domStart.doc, { setTimer: clockStart.setTimer, clearTimer: clockStart.clearTimer, now: clockStart.now, loc: { pathname: '/play/computer' } });
  await settle(clockStart, 1000);
  assert.equal(isGameActive(domStart.doc, { pathname: '/play/computer' }, { silent: true }), false);
  assert.equal(workersCreated, 0, 'no Stockfish on /play/computer start screen');
  assertBarOnly(domStart, 'Ready');
  wStart.stop();

  // Bare /play/computer without active controls/moves/clock also fails closed
  const domBare = createDom();
  domBare.makeLivePage({ moveListEmpty: true });
  assert.equal(isGameActive(domBare.doc, { pathname: '/play/computer' }, { silent: true }), false);

  // Active vs-computer game at move 0 (with Hint / Takeback / Resign + icon-only New Game button with empty text)
  resetHarness();
  const domActive = createDom();
  const clockActive = createClock();
  globalThis.MutationObserver = domActive.MutationObserver;
  addGlobalNav(domActive);
  domActive.makeLivePage({ moveListEmpty: true });
  domActive.body.append(
    el(domActive, 'button', 'hint-button', 'Hint'),
    el(domActive, 'button', 'takeback-button', 'Takeback'),
    el(domActive, 'button', 'resign-button', 'Resign'),
    el(domActive, 'button', 'icon-btn', '', { 'aria-label': 'New Game' }), // icon-only footer button must not false-trigger lobbyUi
  );
  const wActive = content.start(domActive.doc, { setTimer: clockActive.setTimer, clearTimer: clockActive.clearTimer, now: clockActive.now, loc: { pathname: '/play/computer' } });
  await settle(clockActive, 1200);
  assert.equal(isGameActive(domActive.doc, { pathname: '/play/computer' }, { silent: true }), true);
  assert.equal(workersCreated, 1, 'Stockfish runs on active /play/computer game');
  assert.ok(panelOf(domActive) && panelOf(domActive).style.display !== 'none');
  assert.ok(!warnOf(domActive) || warnOf(domActive).style.display === 'none', 'no live-person warning vs computer');
  wActive.stop();
});

// ---- 7. /analysis and /puzzles -------------------------------------------------------------------------------------
test('/analysis (incl. PGN ending 1-0 and playback icon) and /puzzles are active; /puzzles/rush pre-start is inactive', () => {
  // Analysis with PGN result and playback icon button
  const domA = createDom();
  addGlobalNav(domA);
  const pageA = domA.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5'] });
  pageA.ml.appendChild(el(domA, 'div', 'game-result', '1-0'));
  domA.body.appendChild(el(domA, 'button', 'analysis-controls-play', '', { 'aria-label': 'Play', title: 'Play' }));
  assert.equal(isGameActive(domA.doc, { pathname: '/analysis/game/live/1' }, { silent: true }), true);

  // Puzzles active
  const domP = createDom();
  addGlobalNav(domP);
  domP.makeLivePage({ moveListEmpty: true });
  domP.body.appendChild(el(domP, 'button', 'hint-button', 'Hint'));
  assert.equal(isGameActive(domP.doc, { pathname: '/puzzles/rated' }, { silent: true }), true);

  // Puzzle rush pre-start screen with visible Play button
  const domPr = createDom();
  domPr.makeLivePage({ moveListEmpty: true });
  domPr.body.appendChild(el(domPr, 'button', 'cc-button-primary', 'Play'));
  assert.equal(isGameActive(domPr.doc, { pathname: '/puzzles/rush' }, { silent: true }), false);
});

// ---- 8. Conflicting signals & clock tracking -----------------------------------------------------------------------
test('conflicting signals always fail closed; clock text changes set runningClock', () => {
  // /game/<id> + lobby UI -> false
  const dom1 = createDom();
  makeLobbyPage(dom1);
  assert.equal(isGameActive(dom1.doc, { pathname: '/game/live/999' }, { silent: true }), false);

  // /live + New Game setup -> false
  const dom2 = createDom();
  dom2.makeLivePage({ moveListEmpty: false, moves: ['e4'] });
  dom2.body.appendChild(el(dom2, 'button', '', 'Start Game'));
  assert.equal(isGameActive(dom2.doc, { pathname: '/live' }, { silent: true }), false);

  // Clock text changing across evaluations on unknown URL
  let t = 1000;
  const dom3 = createDom();
  const page3 = dom3.makeLivePage({ moveListEmpty: true });
  assert.equal(isGameActive(dom3.doc, { pathname: '/' }, { now: () => t, silent: true }), false);
  page3.botT.textContent = '4:59';
  t = 2000;
  const ev2 = evaluateGameState(dom3.doc, { pathname: '/' }, { now: () => t });
  assert.equal(ev2.signals.runningClock, true);
  assert.equal(ev2.active, true);
  // Persists briefly, then expires if clock stops changing
  t = 8000;
  const ev3 = evaluateGameState(dom3.doc, { pathname: '/' }, { now: () => t });
  assert.equal(ev3.signals.runningClock, false);
  assert.equal(ev3.active, false);
});

// ---- 9. Debug logging dedupe ---------------------------------------------------------------------------------------
test('isGameActive logs `[ChessMate] game-active: <bool> reasons=[...]` on changes without spamming', () => {
  const logs = [];
  const dom = createDom();
  const page = dom.makeLivePage({ moveListEmpty: true });
  const loc = { pathname: '/play/online' };
  for (let i = 0; i < 5; i++) isGameActive(dom.doc, loc, { log: (m) => logs.push(m) });
  assert.equal(logs.length, 1);
  assert.match(logs[0], /^\[ChessMate\] game-active: false reasons=\[/);

  loc.pathname = '/game/live/42';
  for (let i = 0; i < 5; i++) isGameActive(dom.doc, loc, { log: (m) => logs.push(m) });
  assert.equal(logs.length, 2);
  assert.match(logs[1], /^\[ChessMate\] game-active: true reasons=\[pos:url-active\]$/);

  page.addMove('e4');
  isGameActive(dom.doc, loc, { log: (m) => logs.push(m) });
  assert.equal(logs.length, 3);
  assert.match(logs[2], /pos:moves-present/);
});

// ---- 10. analysis.js clear() aborts running job --------------------------------------------------------------------
test('scheduler.clear() aborts running job and prevents cache poisoning', async () => {
  let resolveJob;
  const s = createAnalysisScheduler({
    analyze: () => new Promise((r) => { resolveJob = r; }),
  });
  const p = s.get('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', { priority: 'high', multipv: 5, movetime: 1000 });
  await tick();
  s.clear();
  await assert.rejects(p, { name: 'DroppedError' });
  resolveJob({ best: { from: 'e2', to: 'e4' }, evalCp: 30, lines: [] });
  await tick();
  assert.equal(s.size, 0, 'cancelled running job must not populate cache');
  assert.equal(s.peek('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'), null);
});

// ---- 11. SPA transitions + full fail-closed cleanup + engine.stop + late LLM drop + listener cleanup ---------------
test('SPA lifecycle: lobby -> live game -> game over -> lobby with reused board cleans up arrow/marks/panel/engine/LLM and watcher.stop() removes nav listeners', async () => {
  resetHarness('ok', 'ok');
  const dom = createDom();
  const clock = createClock();
  globalThis.MutationObserver = dom.MutationObserver;
  const loc = { pathname: '/play/online' };
  const win = makeSpaWin(loc);
  dom.doc.defaultView = win;

  const page = makeLobbyPage(dom);
  const aiStorage = { get: async () => ({ 'chessmate.settings': { useAi: true } }), set: async () => {} };
  const watcher = content.start(dom.doc, { setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now, loc, win, storage: aiStorage });
  await settle(clock, 1000);

  // Lobby state: compact control bar visible, zero Stockfish/overlay/banner/suggestions
  assert.equal(workersCreated, 0);
  assert.equal(findOverlay(page.board), null);
  assert.equal(findBanner(dom.doc), null);
  assertBarOnly(dom, 'Ready');
  assert.equal(win.listenerCount('popstate'), 1);
  assert.equal(win.listenerCount('hashchange'), 1);

  // 1) Lobby -> Live game via pushState (board element reused, no board mutation!)
  page.side.remove();
  const ml = el(dom, 'wc-simple-move-list', 'move-list-wrapper-component');
  const abortBtn = el(dom, 'button', 'abort-button', 'Abort');
  dom.body.append(ml, abortBtn);
  win.history.pushState({}, '', '/game/live/777');
  await tick();
  await settle(clock, 1200);

  assert.equal(workersCreated, 1, 'Stockfish lazily loaded only after game became active');
  assert.ok(findOverlay(page.board), 'move 1 arrow shown');
  assert.equal(panelOf(dom).style.display, 'block', 'panel shown without live warning by default');
  assert.ok(!warnOf(dom) || warnOf(dom).style.display === 'none', 'live warning off by default');
  assert.ok(findBanner(dom.doc), 'M4 banner shown once active');

  // Add blunder mark + start slow engine search + slow LLM rationale before game over hits
  showBlunderMarks(page.board, { kind: 'user', square: 'e4' }, dom.doc, { setTimer: clock.setTimer, clearTimer: clock.clearTimer });
  workerMode = 'hold';
  llmMode = 'hold';
  const row1 = el(dom, 'div', 'move'); row1.appendChild(el(dom, 'div', 'node node-highlight-content', 'e4'));
  const row2 = el(dom, 'div', 'move'); row2.appendChild(el(dom, 'div', 'node node-highlight-content', 'e5'));
  ml.append(row1, row2);
  dom.movePiece('e2', 'e4'); dom.movePiece('e7', 'e5');
  await tick();
  await settle(clock, 450); // debounce fires -> analyze() in flight (workerMode='hold')

  // 2) Game over modal appears (without mutating board!) -> relevantRecords catches modal -> full cleanup to bar-only
  const stopsBefore = workerStops;
  const modal = el(dom, 'div', 'game-over-modal-component', 'Checkmate');
  modal.appendChild(el(dom, 'button', '', 'Rematch'));
  dom.body.appendChild(modal);
  await tick();
  await settle(clock, 500);

  assert.ok(workerStops > stopsBefore, 'loaded engine.stop() called on transition to inactive');
  assertBarOnly(dom, 'Ready');
  assert.equal(findOverlay(page.board), null, 'arrow and blunder marks cleared on game over');
  assert.equal(findBanner(dom.doc), null, 'un-dismissed M4 banner removed when inactive');

  // If late LLM or held worker settles after deactivation, suggestion/body must remain empty & hidden
  if (heldLlmResolve) heldLlmResolve({ text: 'Late stale answer', source: 'llm' });
  await tick(); await settle(clock, 500);
  assertBarOnly(dom, 'Ready');
  assert.ok(!panelOf(dom).textContent.includes('Late stale answer'), 'late rationale does not resurrect suggestion');
  assert.equal(findOverlay(page.board), null);

  // 3) popstate to another live game -> reactivates cleanly
  workerMode = 'ok';
  llmMode = 'ok';
  modal.remove();
  loc.pathname = '/game/live/888';
  win.dispatch('popstate');
  await tick(); await settle(clock, 1200);
  assert.ok(findOverlay(page.board), 're-activates on popstate to live game');
  assert.equal(panelOf(dom).style.display, 'block');

  // 4) replaceState back to lobby -> deactivates cleanly to compact bar
  win.history.replaceState({}, '', '/play/online');
  await tick(); await settle(clock, 500);
  assertBarOnly(dom, 'Ready');
  assert.equal(findOverlay(page.board), null);

  // 5) watcher.stop() restores history methods & removes listeners
  const origPush = win.history.pushState;
  const origReplace = win.history.replaceState;
  watcher.stop();
  assert.notEqual(win.history.pushState, origPush, 'history.pushState restored');
  assert.notEqual(win.history.replaceState, origReplace, 'history.replaceState restored');
  assert.equal(win.listenerCount('popstate'), 0);
  assert.equal(win.listenerCount('hashchange'), 0);
  // Subsequent pushState / popstate after stop() does nothing
  win.history.pushState({}, '', '/game/live/999');
  win.dispatch('popstate');
  await tick(); await settle(clock, 300);
  assert.equal(panelOf(dom).style.display, 'none');
});

// ---- 12. guard.js relevantRecords freeze-guard check ---------------------------------------------------------------
test('relevantRecords catches game-state modals/setup/buttons while still ignoring clocks & ads with 0 queries', () => {
  const dom = createDom();
  const page = dom.makeLivePage();
  const board = page.board;
  const rec = (type, target, extra = {}) => ({ type, target, addedNodes: [], removedNodes: [], ...extra });

  // Relevant: game-over modal added outside board
  const modal = el(dom, 'div', 'game-over-modal-component', 'Checkmate');
  assert.equal(relevantRecords([rec('childList', dom.body, { addedNodes: [modal] })], { board }), true);

  // Relevant: Start Game button added inside wrapper
  const wrap = el(dom, 'div', 'wrapper');
  wrap.appendChild(el(dom, 'button', '', 'Start Game'));
  assert.equal(relevantRecords([rec('childList', dom.body, { addedNodes: [wrap] })], { board }), true);

  // Relevant: tab aria-selected changed
  const tab = el(dom, 'div', 'tabs-tab', 'New Game', { role: 'tab', 'aria-selected': 'true' });
  assert.equal(relevantRecords([rec('attributes', tab)], { board }), true);

  // Irrelevant: nav links, clocks, and ad churn with 0 dom.queries
  const nav = addGlobalNav(dom);
  const q0 = dom.queries;
  assert.equal(relevantRecords([
    rec('attributes', dom.ticks.ad),
    rec('characterData', dom.ticks.adT),
    rec('childList', dom.ticks.ad, { addedNodes: [el(dom, 'button', '', 'Ad CTA')] }),
    rec('characterData', dom.ticks.topT),
    rec('childList', nav, { addedNodes: [el(dom, 'a', '', 'Play')] }),
  ], { board }), false);
  assert.equal(dom.queries, q0, 'relevantRecords made zero queries for ads/clocks/nav');
});

// ---- 13. window.__chessmateDiag() non-sensitive diagnostics --------------------------------------------------------
test('window.__chessmateDiag() returns sanitized non-sensitive diagnostics without secrets or full page text', async () => {
  resetHarness();
  const dom = createDom();
  const clock = createClock();
  globalThis.MutationObserver = dom.MutationObserver;
  const page = makeLobbyPage(dom);
  dom.body.appendChild(el(dom, 'div', 'secret-holder', 'SUPER_LONG_UNRELATED_CHAT_PARAGRAPH '.repeat(20) + ' AIzaSyDummySecretKey1234567890'));
  const loc = { pathname: '/play/online', search: '?token=sk-secret-abc', hash: '#leak' };

  const watcher = content.start(dom.doc, {
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    now: clock.now,
    loc,
    storage: { get: async () => ({ 'chessmate.settings': { apiKey: 'sk-super-secret-key-999999' } }) },
  });
  await settle(clock, 300);

  assert.equal(typeof dom.doc.defaultView.__chessmateDiag, 'function');
  assert.equal(typeof globalThis.__chessmateDiag, 'function');
  const d = dom.doc.defaultView.__chessmateDiag();
  const raw = JSON.stringify(d);

  assert.equal(d.pathname, '/play/online');
  assert.equal(d.active, false);
  assert.ok(Array.isArray(d.reasons) && d.reasons.includes('neg:lobby-url'));
  assert.equal(typeof d.signals.lobbyUrl, 'boolean');
  assert.equal(typeof d.signals.lobbyUi, 'boolean');
  assert.equal(typeof d.signals.gameOver, 'boolean');
  assert.equal(typeof d.signals.urlActive, 'boolean');
  assert.equal(typeof d.signals.activeControls, 'boolean');
  assert.equal(typeof d.signals.hasMoves, 'boolean');
  assert.equal(typeof d.signals.runningClock, 'boolean');
  assert.deepEqual(d.board, { found: true, tag: 'wc-chess-board', className: 'board' });
  assert.ok(Array.isArray(d.candidates) && d.candidates.length > 0);
  for (const c of d.candidates) {
    assert.equal(typeof c.tag, 'string');
    assert.equal(typeof c.className, 'string');
    assert.equal(typeof c.label, 'string');
    assert.ok(c.label.length <= 40);
  }
  assert.ok(!raw.includes('sk-secret-abc'), 'must not leak query secrets');
  assert.ok(!raw.includes('#leak'), 'must not leak hash');
  assert.ok(!raw.includes('sk-super-secret-key'), 'must not leak storage API key');
  assert.ok(!raw.includes('AIzaSyDummySecretKey'), 'must not leak unrelated page text or keys');
  assert.ok(!raw.includes('SUPER_LONG_UNRELATED_CHAT_PARAGRAPH'), 'must not include full page text');

  const direct = formatDiagnostics(dom.doc, loc, { board: page.board, disabled: true });
  assert.equal(direct.active, false);
  assert.ok(direct.reasons.includes('neg:watchdog-disabled'));
  watcher.stop();
});

// ---- 14. PR #23 review fixes coverage ------------------------------------------------------------------------------
test('unselected New Game tab (without aria-selected) next to active Moves tab stays active; lone New Game tab blocks', () => {
  const domLive = createDom();
  domLive.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5'] });
  const tabs = el(domLive, 'div', 'tabs-component');
  tabs.append(el(domLive, 'div', 'tabs-tab active', 'Moves', { role: 'tab' }), el(domLive, 'div', 'tabs-tab', 'New Game', { role: 'tab' }));
  domLive.body.appendChild(tabs);
  assert.equal(isGameActive(domLive.doc, { pathname: '/game/live/123' }, { silent: true }), true);

  const domLone = createDom();
  domLone.makeLivePage({ moveListEmpty: true });
  domLone.body.appendChild(el(domLone, 'div', 'tabs-tab', 'New Game', { role: 'tab' }));
  assert.equal(isGameActive(domLone.doc, { pathname: '/live' }, { silent: true }), false);
});

test('rated live game badges (Rapid + Rated) stay active; genuine time-control grid blocks', () => {
  const domRated = createDom();
  domRated.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5'] });
  const info = el(domRated, 'div', 'game-info-header');
  info.append(el(domRated, 'span', 'time-badge', 'Rapid'), el(domRated, 'span', 'rated-badge', 'Rated'));
  domRated.body.appendChild(info);
  assert.equal(isGameActive(domRated.doc, { pathname: '/game/live/123' }, { silent: true }), true);

  const domGrid = createDom();
  domGrid.makeLivePage({ moveListEmpty: true });
  domGrid.body.append(el(domGrid, 'button', '', '1 min'), el(domGrid, 'button', '', '3 min'));
  assert.equal(isGameActive(domGrid.doc, { pathname: '/live' }, { silent: true }), false);
});

test('wrapped move-list game-result deactivates live game; /analysis external .game-result stays active', () => {
  const dom = createDom();
  const layout = el(dom, 'div', 'board-layout-main');
  layout.appendChild(dom.makeBoard());
  const wrap = el(dom, 'div', 'move-list-wrapper-component');
  const ml = el(dom, 'wc-simple-move-list');
  const r1 = el(dom, 'div', 'move'); r1.appendChild(el(dom, 'div', 'node node-highlight-content', 'e4'));
  ml.append(r1, el(dom, 'div', 'game-result', '1-0'), el(dom, 'div', 'scroll-anchor', ''));
  wrap.appendChild(ml);
  dom.body.append(layout, wrap);
  const ev = evaluateGameState(dom.doc, { pathname: '/game/live/123' });
  assert.equal(ev.active, false);
  assert.equal(ev.signals.gameOver, true);

  // /analysis with external .game-result outside move-list stays active
  const domA = createDom();
  domA.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5'] });
  domA.body.appendChild(el(domA, 'div', 'game-result', '1-0'));
  assert.equal(isGameActive(domA.doc, { pathname: '/analysis/game/live/123' }, { silent: true }), true);
});

test('getComputedStyle calls are bounded on large DOMs while still hiding CSS-hidden ancestors', () => {
  const dom = createDom();
  dom.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5'] });
  dom.body.appendChild(el(dom, 'button', 'resign-button', 'Resign'));
  const noise = el(dom, 'div', 'misc');
  for (let i = 0; i < 2000; i++) noise.appendChild(el(dom, 'span', '', 'x'));
  const hiddenWrap = el(dom, 'div', 'css-hidden-wrap', '', { 'data-hide': '1' });
  hiddenWrap.appendChild(el(dom, 'button', 'cc-button-primary', 'Start Game'));
  dom.body.append(noise, hiddenWrap);

  let csCalls = 0;
  const win = {
    getComputedStyle(node) {
      csCalls++;
      return node?.getAttribute?.('data-hide') === '1'
        ? { display: 'none', visibility: 'visible', opacity: '1' }
        : { display: 'block', visibility: 'visible', opacity: '1' };
    },
  };
  const ev = evaluateGameState(dom.doc, { pathname: '/game/live/123' }, { win });
  assert.equal(ev.active, true, 'CSS-hidden Start Game wrapper must not block');
  assert.ok(csCalls < 50, `expected bounded getComputedStyle calls (<50), got ${csCalls}`);
});

test('sync tick-0 watchdog trip stops observer and cleans up SPA listeners & history wrappers', () => {
  resetHarness();
  const dom = createDom();
  const clock = createClock();
  globalThis.MutationObserver = dom.MutationObserver;
  const loc = { pathname: '/game/live/123' };
  const win = makeSpaWin(loc);
  const origPush = win.history.pushState;
  const origReplace = win.history.replaceState;
  dom.doc.defaultView = win;
  dom.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5'] });

  let t = 0;
  const watcher = content.start(dom.doc, {
    setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now, loc, win,
    watchdog: { now: () => (t += 100), budgetMs: 50, strikes: 1 },
  });
  assert.equal(dom.observers.size, 0, 'observer disconnected after sync tick-0 trip');
  assert.equal(win.listenerCount('popstate'), 0, 'popstate listener removed');
  assert.equal(win.listenerCount('hashchange'), 0, 'hashchange listener removed');
  assert.equal(win.history.pushState, origPush, 'history.pushState restored');
  assert.equal(win.history.replaceState, origReplace, 'history.replaceState restored');
  assert.ok(dom.doc.querySelector('[data-chessmate-notice]'), 'pause notice shown');
  watcher.stop();
});

test('formatDiagnostics is side-effect-free on clockStore and detects aria/title/cy draw/undo controls', () => {
  let t = 1000;
  const dom = createDom();
  const page = dom.makeLivePage({ moveListEmpty: true });
  dom.body.appendChild(el(dom, 'button', 'ctrl', '', { 'aria-label': 'Draw button', title: 'draw', 'data-cy': 'undo' }));
  const evInit = evaluateGameState(dom.doc, { pathname: '/' }, { now: () => t });
  assert.equal(evInit.signals.activeControls, true);
  assert.equal(evInit.signals.runningClock, false);

  // Clock changes after initial eval: calling formatDiagnostics multiple times must not mutate clockStore
  page.botT.textContent = '4:59';
  t = 1500;
  const diag1 = formatDiagnostics(dom.doc, { pathname: '/' }, { now: () => t });
  assert.equal(diag1.signals.runningClock, true);
  // Revert clock back? No, even keeping clock changed, next evaluateGameState still observes the transition from 5:00 -> 4:59
  const evNext = evaluateGameState(dom.doc, { pathname: '/' }, { now: () => t });
  assert.equal(evNext.signals.runningClock, true);
  // Advance past 5s window without any new change: verify lastChangedAt was set at t=1500, not earlier
  t = 6400;
  assert.equal(evaluateGameState(dom.doc, { pathname: '/' }, { now: () => t }).signals.runningClock, true);
  t = 6600;
  assert.equal(evaluateGameState(dom.doc, { pathname: '/' }, { now: () => t }).signals.runningClock, false);
});

test('<wc-simple-move-list class="move-list-wrapper-component"> prunes 1500 moves, records candidate, and catches trailing game-over modal', () => {
  const dom = createDom();
  dom.makeLivePage({ moveListEmpty: false, moves: Array.from({ length: 1500 }, (_, i) => (i % 2 ? 'Nf6' : 'Nf3')) });
  dom.body.appendChild(el(dom, 'div', 'game-over-modal-component', 'Checkmate'));
  const ev = evaluateGameState(dom.doc, { pathname: '/game/live/123' });
  const mlCand = ev.candidates.find((c) => c.tag === 'wc-simple-move-list');
  assert.ok(mlCand, 'wc-simple-move-list recorded in diagnostics candidates');
  assert.equal(mlCand.label, 'moves: 1500');
  assert.equal(ev.active, false);
  assert.equal(ev.signals.gameOver, true);
});

test('lobby Vibe selector persists choice with zero engine/LLM/arrows and applies automatically when game starts; cached re-render switches on user turn', async () => {
  resetHarness();
  const store = {};
  const storage = {
    get: async (keys) => {
      if (typeof keys === 'string') return keys in store ? { [keys]: store[keys] } : {};
      const out = {};
      for (const k of Array.isArray(keys) ? keys : Object.keys(keys || {})) if (k in store) out[k] = store[k];
      return out;
    },
    set: async (obj) => { Object.assign(store, obj); },
  };
  let goCalls = 0;
  const multipvOpts = [];
  const OrigWorker = globalThis.Worker;
  globalThis.Worker = class {
    constructor() { workersCreated++; }
    postMessage(s) {
      const say = (l) => queueMicrotask(() => this.onmessage && this.onmessage({ data: l }));
      if (s === 'uci') say('uciok');
      else if (s === 'isready') say('readyok');
      else if (s === 'stop') { workerStops++; say('bestmove b1c3'); }
      else if (s.startsWith('setoption name MultiPV value ')) {
        multipvOpts.push(Number(s.slice('setoption name MultiPV value '.length).trim()));
      } else if (s.startsWith('go')) {
        goCalls++;
        say('info depth 12 multipv 1 score cp 35 pv b1c3 d7d6');
        say('info depth 12 multipv 2 score cp 28 pv f3g5 g8h6');
        say('info depth 12 multipv 3 score cp 24 pv e1g1 g8f6');
        say('info depth 12 multipv 4 score cp 22 pv d2d3 g8f6');
        say('info depth 12 multipv 5 score cp 10 pv a2a3 g8f6');
        say('bestmove b1c3');
      }
    }
    terminate() {}
  };

  try {
    const dom = createDom();
    const clock = createClock();
    globalThis.MutationObserver = dom.MutationObserver;
    const loc = { pathname: '/play/online' };
    const win = makeSpaWin(loc);
    dom.doc.defaultView = win;
    const page = makeLobbyPage(dom);

    const watcher = content.start(dom.doc, { setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now, loc, win, storage });
    await settle(clock, 1000);

    // Pre-game lobby: 6 Vibe pills visible (3x2), default Orthodox checked, zero Stockfish/LLM/arrows
    assertBarOnly(dom, 'Ready');
    const radios = [...vibesOf(dom).children];
    assert.deepEqual(radios.map((r) => r.textContent), ['Orthodox', 'Defensive', 'Aggressive', 'Chaotic', 'Gimmicky', 'Dominate']);
    assert.equal(radios[0].getAttribute('aria-checked'), 'true');
    assert.equal(workersCreated, 0);
    assert.equal(llmCalls, 0);
    assert.equal(findOverlay(page.board), null);

    // Pick Aggressive while still in lobby -> persists to storage, keeps zero-engine invariant
    radios[2].click();
    await tick();
    await settle(clock, 400);
    assert.equal(radios[2].getAttribute('aria-checked'), 'true');
    assert.equal(radios[0].getAttribute('aria-checked'), 'false');
    assert.equal(store['chessmate.mode'], 'aggressive');
    assert.equal(workersCreated, 0, 'choosing Vibe pre-game MUST NOT load Stockfish');
    assert.equal(goCalls, 0, 'choosing Vibe pre-game MUST NOT run engine search');
    assert.equal(llmCalls, 0, 'choosing Vibe pre-game MUST NOT call LLM');
    assert.equal(findOverlay(page.board), null);
    assertBarOnly(dom, 'Ready');

    // Game starts (Italian Opening, White to move): pre-selected Aggressive Vibe is applied immediately
    page.side.remove();
    dom.movePiece('e2', 'e4'); dom.movePiece('e7', 'e5');
    dom.movePiece('g1', 'f3'); dom.movePiece('b8', 'c6');
    dom.movePiece('f1', 'c4'); dom.movePiece('f8', 'c5');
    const ml = el(dom, 'wc-simple-move-list', 'move-list-wrapper-component');
    for (const san of ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5']) {
      const row = el(dom, 'div', 'move');
      row.appendChild(el(dom, 'div', 'node node-highlight-content', san));
      ml.appendChild(row);
    }
    dom.body.append(ml, el(dom, 'button', 'abort-button', 'Abort'));
    win.history.pushState({}, '', '/game/live/1001');
    await tick();
    await settle(clock, 1200);

    assert.equal(workersCreated, 1);
    assert.equal(goCalls, 1);
    assert.match(moveOf(dom).textContent, /Ng5/, 'pre-selected Aggressive vibe recommends Ng5');

    // Switching to Defensive during user turn re-renders immediately (0 ms) AND triggers MultiPV=10 upgrade search
    radios[1].click();
    assert.equal(store['chessmate.mode'], 'defensive');
    assert.equal(radios[1].getAttribute('aria-checked'), 'true');
    assert.match(moveOf(dom).textContent, /O-O/, 'Defensive vibe re-renders O-O immediately from cache');
    await settle(clock, 100);
    assert.equal(goCalls, 2, 'non-Orthodox switch on same turn upgrades search to MultiPV=10 once');
    assert.deepEqual(multipvOpts, [5, 10]);

    // Switching back to Orthodox or Chaotic on the same turn triggers ZERO extra searches
    radios[0].click();
    await settle(clock, 100);
    radios[3].click();
    await settle(clock, 100);
    assert.equal(store['chessmate.mode'], 'chaotic');
    assert.equal(radios[3].getAttribute('aria-checked'), 'true');
    assert.equal(goCalls, 2, 'subsequent same-turn switches reuse cached MultiPV=10 with 0 extra engine calls');

    watcher.stop();
  } finally {
    globalThis.Worker = OrigWorker;
  }
});

test('opponent turn keeps control bar + Vibe selector + active user blunder banner visible, hides suggestion/arrow, persists Vibe switch without engine call', async () => {
  resetHarness();
  const store = {};
  const storage = {
    get: async (keys) => (typeof keys === 'string' && keys in store ? { [keys]: store[keys] } : {}),
    set: async (obj) => { Object.assign(store, obj); },
  };
  let goCalls = 0;
  const OrigWorker = globalThis.Worker;
  globalThis.Worker = class {
    constructor() { workersCreated++; }
    postMessage(s) {
      const say = (l) => queueMicrotask(() => this.onmessage && this.onmessage({ data: l }));
      if (s === 'uci') say('uciok');
      else if (s === 'isready') say('readyok');
      else if (s === 'stop') { workerStops++; say('bestmove e2e4'); }
      else if (s.startsWith('go')) {
        goCalls++;
        say('info depth 10 multipv 1 score cp 35 pv e2e4 e7e5');
        say('info depth 10 multipv 2 score cp -280 pv g2g4 d7d5');
        say('bestmove e2e4');
      }
    }
    terminate() {}
  };

  try {
    const dom = createDom();
    const clock = createClock();
    globalThis.MutationObserver = dom.MutationObserver;
    const loc = { pathname: '/game/live/1002' };
    const win = makeSpaWin(loc);
    dom.doc.defaultView = win;
    const page = dom.makeLivePage({ moveListEmpty: true });
    dom.body.appendChild(el(dom, 'button', 'abort-button', 'Abort'));

    const watcher = content.start(dom.doc, { setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now, loc, win, storage });
    await settle(clock, 1200);
    assert.equal(goCalls, 1);
    assert.ok(findOverlay(page.board)?.querySelector('[data-chessmate-arrow]'), 'arrow shown on user turn');

    // User plays blunder g2g4 -> opponent's turn
    dom.movePiece('g2', 'g4');
    page.addMove('g4');
    await tick();
    await settle(clock, 800);

    assertBarOnly(dom, 'Waiting for opponent…', { allowWarning: true });
    assert.ok(!warnOf(dom) || warnOf(dom).style.display === 'none', 'live warning off by default on opponent turn');
    assert.equal(bannerOf(dom)?.getAttribute('data-chessmate-banner'), 'user', 'user blunder banner remains visible on opponent turn');
    assert.equal(bannerOf(dom)?.style.display, 'block');
    assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-arrow]'), null, 'best-move arrow hidden on opponent turn');
    assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-marks]')?.getAttribute('data-chessmate-marks'), 'user', 'user blunder mark kept on opponent turn');

    // Switch Vibe to Chaotic while waiting for opponent -> persists without running engine or LLM
    const goBeforeSwitch = goCalls;
    const llmBeforeSwitch = llmCalls;
    const chaoticBtn = [...vibesOf(dom).children].find((r) => r.getAttribute('data-chessmate-vibe') === 'chaotic');
    chaoticBtn.click();
    await tick();
    await settle(clock, 300);

    assert.equal(chaoticBtn.getAttribute('aria-checked'), 'true');
    assert.equal(store['chessmate.mode'], 'chaotic');
    assert.equal(goCalls, goBeforeSwitch, 'switching Vibe on opponent turn does not run Stockfish');
    assert.equal(llmCalls, llmBeforeSwitch, 'switching Vibe on opponent turn does not call LLM');
    assertBarOnly(dom, 'Waiting for opponent…', { allowWarning: true });
    assert.equal(bannerOf(dom)?.style.display, 'block', 'user blunder banner remains visible after Vibe click');

    watcher.stop();

    // When chessmate.liveWarning is enabled, live warning stays visible on opponent turn
    store['chessmate.liveWarning'] = true;
    const domWarn = createDom();
    const clockWarn = createClock();
    globalThis.MutationObserver = domWarn.MutationObserver;
    const locWarn = { pathname: '/game/live/1002b' };
    const winWarn = makeSpaWin(locWarn);
    domWarn.doc.defaultView = winWarn;
    const pageWarn = domWarn.makeLivePage({ moveListEmpty: true });
    domWarn.body.appendChild(el(domWarn, 'button', 'abort-button', 'Abort'));
    const wWarn = content.start(domWarn.doc, { setTimer: clockWarn.setTimer, clearTimer: clockWarn.clearTimer, now: clockWarn.now, loc: locWarn, win: winWarn, storage });
    await settle(clockWarn, 1200);
    domWarn.movePiece('g2', 'g4');
    pageWarn.addMove('g4');
    await tick();
    await settle(clockWarn, 800);
    assert.equal(warnOf(domWarn)?.style.display, 'block', 'opt-in live warning remains visible on opponent turn');
    wWarn.stop();
  } finally {
    globalThis.Worker = OrigWorker;
  }
});

test('regression: slow initial loadMode resolving stale orthodox does not overwrite user pre-game Vibe click', async () => {
  resetHarness();
  let resolveGet;
  const saved = [];
  const slowStorage = {
    get: (k) => new Promise((r) => { if (k === 'chessmate.mode') resolveGet = () => r({ 'chessmate.mode': 'orthodox' }); else r({}); }),
    set: async (o) => { saved.push(o); },
  };
  const OrigWorker = globalThis.Worker;
  globalThis.Worker = class {
    constructor() { workersCreated++; }
    postMessage(s) {
      const say = (l) => queueMicrotask(() => this.onmessage && this.onmessage({ data: l }));
      if (s === 'uci') say('uciok');
      else if (s === 'isready') say('readyok');
      else if (s === 'stop') { workerStops++; say('bestmove b1c3'); }
      else if (s.startsWith('go')) {
        say('info depth 12 multipv 1 score cp 35 pv b1c3 d7d6');
        say('info depth 12 multipv 2 score cp 28 pv f3g5 g8h6');
        say('bestmove b1c3');
      }
    }
    terminate() {}
  };

  try {
    const dom = createDom();
    const clock = createClock();
    globalThis.MutationObserver = dom.MutationObserver;
    const loc = { pathname: '/play/online' };
    const win = makeSpaWin(loc);
    dom.doc.defaultView = win;
    const page = makeLobbyPage(dom);

    const watcher = content.start(dom.doc, { setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now, loc, win, storage: slowStorage });
    await settle(clock, 1000);
    assert.equal(typeof resolveGet, 'function', 'initial loadMode is still pending');

    // User clicks Aggressive before initial loadMode settles
    const radios = [...vibesOf(dom).children];
    radios[2].click();
    await tick();
    assert.equal(radios[2].getAttribute('aria-checked'), 'true');
    assert.deepEqual(saved, [{ 'chessmate.mode': 'aggressive' }]);

    // Stale initial loadMode resolves with 'orthodox' -> must NOT overwrite 'aggressive'
    resolveGet();
    await tick();
    await settle(clock, 200);
    assert.equal(radios[2].getAttribute('aria-checked'), 'true', 'Aggressive stays selected');
    assert.equal(radios[0].getAttribute('aria-checked'), 'false', 'stale loadMode must not revert to Orthodox');
    assert.equal(workersCreated, 0);

    // Transition to live Italian game -> Aggressive move Ng5 is shown
    page.side.remove();
    dom.movePiece('e2', 'e4'); dom.movePiece('e7', 'e5');
    dom.movePiece('g1', 'f3'); dom.movePiece('b8', 'c6');
    dom.movePiece('f1', 'c4'); dom.movePiece('f8', 'c5');
    const ml = el(dom, 'wc-simple-move-list', 'move-list-wrapper-component');
    for (const san of ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5']) {
      const row = el(dom, 'div', 'move');
      row.appendChild(el(dom, 'div', 'node node-highlight-content', san));
      ml.appendChild(row);
    }
    dom.body.append(ml, el(dom, 'button', 'abort-button', 'Abort'));
    win.history.pushState({}, '', '/game/live/1003');
    await tick();
    await settle(clock, 1200);
    assert.match(moveOf(dom).textContent, /Ng5/, 'user Aggressive choice preserved when game starts');

    watcher.stop();
  } finally {
    globalThis.Worker = OrigWorker;
  }
});




