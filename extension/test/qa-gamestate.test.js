// QA (issue #22, PR #23): adversarial tests for active-game gate, SPA lifecycle, cleanup, freeze-guard & diagnostics.
// Tests marked `todo` document confirmed defects in src/ (reported on PR #23, not fixed in QA) so npm test stays runnable.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createDom, createClock, tick } from './fakedom.js';
import { safePathname, classifyUrl, evaluateGameState, isGameActive, formatDiagnostics } from '../src/gamestate.js';
import { createAnalysisScheduler } from '../src/analysis.js';
import { relevantRecords, isLiveGameVsPerson, LIVE_WARNING_TEXT } from '../src/guard.js';
import { watchBoard } from '../src/turn.js';
import { findOverlay, showBlunderMarks } from '../src/overlay.js';
import { findBanner } from '../src/fairplay.js';

// ---- harness: fake Stockfish worker + chrome API + fake SPA window -------------------------------------------------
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
        return { text: 'Control the center and develop pieces.', source: 'llm' };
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

function addGlobalNav(dom, variant = 'nav') {
  let nav;
  if (variant === 'nav') nav = el(dom, 'nav', 'nav-panel');
  else if (variant === 'role') nav = el(dom, 'div', 'left-bar', '', { role: 'navigation' });
  else if (variant === 'data-nav') nav = el(dom, 'div', 'left-bar', '', { 'data-nav': '1' });
  else if (variant === 'sb') nav = el(dom, 'div', '', '', { id: 'sb' });
  else nav = el(dom, 'div', 'sidebar-nav global-nav');
  for (const [href, label] of [['/play', 'Play'], ['/puzzles', 'Puzzles'], ['/learn', 'Learn'], ['/watch', 'Watch']]) {
    nav.appendChild(el(dom, 'a', 'nav-link-component', label, { href }));
  }
  nav.appendChild(el(dom, 'button', 'nav-link-component', 'New Game'));
  dom.body.appendChild(nav);
  return nav;
}

function makeLobbyDom(dom) {
  addGlobalNav(dom);
  const page = dom.makeLivePage({ moveListEmpty: true });
  const side = el(dom, 'div', 'sidebar-play-component new-game-index-component');
  const tabs = el(dom, 'div', 'tabs-component');
  tabs.append(
    el(dom, 'div', 'tabs-tab active', 'New Game', { role: 'tab', 'aria-selected': 'true' }),
    el(dom, 'div', 'tabs-tab', 'Games', { role: 'tab', 'aria-selected': 'false' }),
  );
  side.append(
    tabs,
    el(dom, 'button', 'selector-button-button', '10 min (Rapid)'),
    el(dom, 'div', 'rated-toggle', 'Rated'),
    el(dom, 'button', 'cc-button-primary', 'Start Game'),
    el(dom, 'button', 'cc-button-secondary', 'Custom Challenge'),
    el(dom, 'button', 'cc-button-secondary', 'Play a Friend'),
  );
  dom.body.appendChild(side);
  return { ...page, side };
}

function makeSpaWin(loc) {
  const listeners = new Map();
  return {
    innerWidth: 1400,
    innerHeight: 900,
    history: {
      pushState(_st, _t, url) { if (url) { const [p, rest] = String(url).split(/[?#]/); loc.pathname = p; void rest; } },
      replaceState(_st, _t, url) { if (url) { const [p, rest] = String(url).split(/[?#]/); loc.pathname = p; void rest; } },
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
    dispatch(type) { for (const fn of [...(listeners.get(type) || [])]) fn({ type }); },
    listenerCount(type) { return listeners.get(type)?.size || 0; },
  };
}

// ---- 1. Lobby URLs, preview DOMs, case variations, hidden vs visible setup UI --------------------------------------
test('QA lobby URLs & case variations fail closed even with a static starting board', () => {
  const lobbyPaths = [
    '/play/online', '/play', '/play/', '/PLAY/ONLINE', '/Play/',
    '/play/online?foo=1&token=secret', '/play/tournaments', '/play/arena',
    '/play/variants', '/play/friend', '/play/custom', '/play/4-player-chess',
  ];
  for (const raw of lobbyPaths) {
    const dom = createDom();
    dom.makeLivePage({ moveListEmpty: true });
    const ev = evaluateGameState(dom.doc, { pathname: raw });
    assert.equal(ev.active, false, raw);
    assert.equal(ev.signals.lobbyUrl, true, raw);
  }
  assert.equal(safePathname({ pathname: '/Play/Online/?foo=1#bar' }), '/play/online');
  assert.equal(classifyUrl('/play/online/123').lobbyUrl, false);
});

test('QA /live with lobby UI fails closed across individual setup triggers & case variations', () => {
  const triggers = [
    (dom) => dom.body.appendChild(el(dom, 'button', '', 'START GAME')),
    (dom) => dom.body.appendChild(el(dom, 'button', '', 'Play')),
    (dom) => dom.body.appendChild(el(dom, 'button', '', 'new game')),
    (dom) => dom.body.appendChild(el(dom, 'button', '', 'Custom Challenge')),
    (dom) => dom.body.appendChild(el(dom, 'button', '', 'Play a Friend')),
    (dom) => dom.body.appendChild(el(dom, 'input', '', '', { type: 'submit', value: 'Start Game' })),
    (dom) => dom.body.appendChild(el(dom, 'a', 'cc-button-primary', 'Start Game', { href: '#' })),
    (dom) => dom.body.appendChild(el(dom, 'div', '', 'Play Now', { role: 'button' })),
    (dom) => dom.body.appendChild(el(dom, 'button', '', '10 min (Rapid)')),
    (dom) => {
      const p1 = el(dom, 'span', 'user-username-component', 'Opponent');
      const p2 = el(dom, 'span', 'user-username-component', 'Player');
      dom.body.append(p1, p2);
    },
  ];
  for (let i = 0; i < triggers.length; i++) {
    const dom = createDom();
    dom.makeLivePage({ moveListEmpty: true });
    triggers[i](dom);
    const ev = evaluateGameState(dom.doc, { pathname: '/live' });
    assert.equal(ev.active, false, `trigger ${i}`);
    assert.equal(ev.signals.lobbyUi, true, `trigger ${i} lobbyUi`);
  }
});

test('QA hidden lobby UI (display:none, hidden, aria-hidden, visibility, opacity, getComputedStyle) does NOT block active game', () => {
  const hidings = [
    (n) => { n.style.display = 'none'; },
    (n) => { n.style.visibility = 'hidden'; },
    (n) => { n.style.opacity = '0'; },
    (n) => { n.setAttribute('hidden', ''); },
    (n) => { n.setAttribute('aria-hidden', 'true'); },
    (n) => { n.setAttribute('data-computed-hide', 'display'); },
    (n) => { n.setAttribute('data-computed-hide', 'visibility'); },
  ];
  for (let i = 0; i < hidings.length; i++) {
    const dom = createDom();
    dom.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5'] });
    dom.body.appendChild(el(dom, 'button', 'resign-button', 'Resign'));
    const hiddenLobby = el(dom, 'div', 'new-game-index-component');
    hiddenLobby.append(
      el(dom, 'button', 'cc-button-primary', 'Start Game'),
      el(dom, 'button', '', '10 min (Rapid)'),
      el(dom, 'div', 'tabs-tab active', 'New Game', { role: 'tab', 'aria-selected': 'true' }),
    );
    hidings[i](hiddenLobby);
    dom.body.appendChild(hiddenLobby);

    const win = {
      getComputedStyle: (elNode) => {
        const h = elNode.getAttribute?.('data-computed-hide');
        if (h === 'display') return { display: 'none', visibility: 'visible' };
        if (h === 'visibility') return { display: 'block', visibility: 'hidden' };
        return { display: 'block', visibility: 'visible' };
      },
    };
    const ev = evaluateGameState(dom.doc, { pathname: '/game/live/123' }, { win });
    assert.equal(ev.active, true, `hidden variant ${i} must not block active game`);
    assert.equal(ev.signals.lobbyUi, false, `hidden variant ${i} lobbyUi`);
  }
});

// ---- 2. Global <nav> links across active sessions ------------------------------------------------------------------
test('QA global nav variants (<nav>, role=navigation, data-nav, #sb, .sidebar-nav, bare <a>) never false-trigger lobbyUi', () => {
  const paths = ['/game/999', '/analysis', '/puzzles/rated', '/play/computer'];
  for (const variant of ['nav', 'role', 'data-nav', 'sb', 'cls']) {
    for (const pathname of paths) {
      const dom = createDom();
      addGlobalNav(dom, variant);
      dom.makeLivePage({ moveListEmpty: false, moves: ['e4'] });
      dom.body.appendChild(el(dom, 'a', '', 'Play', { href: '/play' })); // bare <a> outside nav
      dom.body.appendChild(el(dom, 'button', 'resign-button', 'Resign'));
      assert.equal(isGameActive(dom.doc, { pathname }, { silent: true }), true, `${variant} on ${pathname}`);
    }
  }
});

// ---- 3. Move 0 live game, flipped board & Black at move 0 ----------------------------------------------------------
test('QA Black at move 0 (flipped board, waiting for White) on live game & /play/computer: active=true, 0 Stockfish until move 1', async () => {
  // Live game as Black at move 0: active + live warning shown, but 0 Stockfish / 0 LLM / 0 arrow until White plays e4
  resetHarness();
  const dom = createDom();
  const clock = createClock();
  globalThis.MutationObserver = dom.MutationObserver;
  const page = dom.makeLivePage({ moveListEmpty: true });
  page.board.className = 'board flipped';
  page.topT.parentNode.className = 'clock-component clock-top clock-player-turn';
  dom.body.appendChild(el(dom, 'button', 'abort-button', 'Abort'));
  const loc = { pathname: '/game/live/321' };

  const watcher = content.start(dom.doc, { setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now, loc });
  await settle(clock, 1200);

  assert.equal(isGameActive(dom.doc, loc, { silent: true }), true);
  assert.equal(workersCreated, 0, 'Black at move 0 waits for White — no Stockfish yet');
  assert.equal(llmCalls, 0);
  assert.equal(findOverlay(page.board), null, 'no arrow while waiting for White');
  assert.ok(!warnOf(dom) || warnOf(dom).style.display === 'none', 'fair-play live warning off by default');

  // White plays e4 -> now Black's turn -> Stockfish activates & shows recommendation
  dom.movePiece('e2', 'e4');
  page.addMove('e4');
  await tick();
  await settle(clock, 1200);
  assert.equal(workersCreated, 1, 'Stockfish starts once White plays e4');
  assert.ok(findOverlay(page.board), 'Black move 1 arrow drawn');
  watcher.stop();

  // Opt-in ON as Black at move 0: live warning shows even while waiting for White
  resetHarness();
  const domWarn = createDom();
  const clockWarn = createClock();
  globalThis.MutationObserver = domWarn.MutationObserver;
  const pageWarn = domWarn.makeLivePage({ moveListEmpty: true });
  pageWarn.board.className = 'board flipped';
  domWarn.body.appendChild(el(domWarn, 'button', 'abort-button', 'Abort'));
  const wWarn = content.start(domWarn.doc, {
    setTimer: clockWarn.setTimer, clearTimer: clockWarn.clearTimer, now: clockWarn.now, loc,
    storage: { get: async () => ({ 'chessmate.liveWarning': true }), set: async () => {} },
  });
  await settle(clockWarn, 1200);
  assert.equal(workersCreated, 0);
  assert.equal(warnOf(domWarn).style.display, 'block', 'opt-in fair-play live warning shown at move 0');
  wWarn.stop();

  // /play/computer as Black at move 0: active=true, no warning, 0 Stockfish until bot plays e4
  resetHarness();
  const domBot = createDom();
  const clockBot = createClock();
  globalThis.MutationObserver = domBot.MutationObserver;
  const pageBot = domBot.makeLivePage({ moveListEmpty: true });
  pageBot.board.className = 'board flipped';
  domBot.body.append(el(domBot, 'button', 'resign-button', 'Resign'), el(domBot, 'button', 'hint-button', 'Hint'));
  const wBot = content.start(domBot.doc, { setTimer: clockBot.setTimer, clearTimer: clockBot.clearTimer, now: clockBot.now, loc: { pathname: '/play/computer' } });
  await settle(clockBot, 1000);
  assert.equal(workersCreated, 0, 'no Stockfish before bot plays e4');
  assertBarOnly(domBot, 'Waiting for opponent…');
  domBot.movePiece('e2', 'e4');
  pageBot.addMove('e4');
  await tick();
  await settle(clockBot, 1200);
  assert.equal(workersCreated, 1);
  assert.ok(findOverlay(pageBot.board));
  assert.ok(!warnOf(domBot) || warnOf(domBot).style.display === 'none');
  wBot.stop();
});

// ---- 4. Game over / aborted / chat false-positive checks -----------------------------------------------------------
test('QA game-over & post-game variants deactivate; empty modal containers & non-result statuses do not', () => {
  const ends = [
    (dom) => dom.body.appendChild(el(dom, 'div', 'game-over-modal-component', 'Stalemate')),
    (dom) => dom.body.appendChild(el(dom, 'div', 'board-modal-container', 'White won on time')),
    (dom) => dom.body.appendChild(el(dom, 'div', 'game-status', 'Agreed to a draw')),
    (dom) => dom.body.appendChild(el(dom, 'div', 'game-status', 'Draw by insufficient material')),
    (dom) => dom.body.appendChild(el(dom, 'div', 'termination', 'Lost by resignation')),
    (dom) => dom.body.appendChild(el(dom, 'div', 'board-modal-container', '', { role: 'dialog' })).appendChild(el(dom, 'button', '', 'Game Review')),
    (dom) => dom.body.appendChild(el(dom, 'button', '', 'New 3 + 2')),
  ];
  for (let i = 0; i < ends.length; i++) {
    const dom = createDom();
    dom.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5'] });
    dom.body.appendChild(el(dom, 'button', 'resign-button', 'Resign'));
    ends[i](dom);
    assert.equal(isGameActive(dom.doc, { pathname: '/game/live/123' }, { silent: true }), false, `end ${i}`);
  }

  // Empty placeholder modals + in-progress statuses must NOT deactivate
  const domOk = createDom();
  domOk.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5'] });
  domOk.body.append(
    el(domOk, 'div', 'game-over-modal-component', ''),
    el(domOk, 'div', 'board-modal-container', ''),
    el(domOk, 'div', 'game-status', 'In Progress'),
    el(domOk, 'div', 'game-status', 'Draw offered'),
    el(domOk, 'div', 'game-status', 'White is in check'),
  );
  assert.equal(isGameActive(domOk.doc, { pathname: '/game/live/123' }, { silent: true }), true);
});

test('QA chat messages containing 1-0, Checkmate, Resign, New Game, Rematch, 10 min (Rapid) do NOT deactivate active games', () => {
  const chatClasses = ['chat-messages', 'chat-room-component', 'bot-speech-bubble', 'speech-bubble', 'dialogue-box', 'conversation-panel', 'comment-list'];
  for (const cls of chatClasses) {
    const dom = createDom();
    dom.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5'] });
    const chat = el(dom, 'div', cls);
    chat.append(
      el(dom, 'div', 'game-status', '1-0'),
      el(dom, 'div', 'result', 'Checkmate'),
      el(dom, 'span', '', 'Resign'),
      el(dom, 'span', '', 'New Game'),
      el(dom, 'span', '', 'Rematch'),
      el(dom, 'span', '', '10 min (Rapid)'),
      el(dom, 'span', 'user-username-component', 'Opponent'),
      el(dom, 'span', 'user-username-component', 'Player'),
    );
    dom.body.appendChild(chat);
    assert.equal(isGameActive(dom.doc, { pathname: '/game/live/123' }, { silent: true }), true, `chat class ${cls}`);
  }
});

// ---- 5. /play/computer lifecycle (start -> active -> game over) ----------------------------------------------------
test('QA /play/computer lifecycle: bot picker inactive -> active bot game (no live warning) -> post-game inactive', async () => {
  resetHarness();
  const dom = createDom();
  const clock = createClock();
  globalThis.MutationObserver = dom.MutationObserver;
  addGlobalNav(dom);
  const page = dom.makeLivePage({ moveListEmpty: true });
  const picker = el(dom, 'div', 'bot-selection-component');
  picker.append(el(dom, 'button', 'cc-button-primary', 'Choose'), el(dom, 'button', '', 'Play'));
  dom.body.appendChild(picker);

  const loc = { pathname: '/play/computer' };
  const watcher = content.start(dom.doc, { setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now, loc });
  await settle(clock, 1000);
  assert.equal(workersCreated, 0, 'no Stockfish on bot picker');
  assertBarOnly(dom, 'Ready');

  // Bot game starts
  picker.remove();
  const controls = el(dom, 'div', 'game-controls-component');
  controls.append(el(dom, 'button', 'resign-button', 'Resign'), el(dom, 'button', 'hint-button', 'Hint'));
  dom.body.appendChild(controls);
  await tick();
  await settle(clock, 1200);
  assert.equal(workersCreated, 1, 'Stockfish activates for bot game');
  assert.ok(findOverlay(page.board));
  assert.equal(panelOf(dom).style.display, 'block');
  assert.ok(panelOf(dom).textContent.includes('Source: Engine'));
  assert.equal(llmCalls, 0, 'default useAi: false triggers 0 LLM calls');
  assert.ok(!warnOf(dom) || warnOf(dom).style.display === 'none');

  // Post-game against bot (even while Hint/Resign remain behind modal) -> must deactivate
  const modal = el(dom, 'div', 'game-over-modal-component', 'You Won by Checkmate');
  modal.appendChild(el(dom, 'button', '', 'Play Again'));
  dom.body.appendChild(modal);
  await tick();
  await settle(clock, 500);
  assertBarOnly(dom, 'Ready');
  assert.equal(findOverlay(page.board), null, 'arrow cleared on bot post-game');
  watcher.stop();
});

// ---- 6. /analysis, /puzzles, /puzzles/battle, /game/review ---------------------------------------------------------
test('QA /analysis and /puzzles variations behave sensibly', () => {
  // /analysis with PGN score & playback Play button -> active
  const domA = createDom();
  addGlobalNav(domA);
  const pageA = domA.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5'] });
  pageA.ml.appendChild(el(domA, 'div', 'game-result', '1/2-1/2'));
  const pb = el(domA, 'div', 'playback-controls');
  pb.appendChild(el(domA, 'button', '', 'Play'));
  domA.body.appendChild(pb);
  assert.equal(isGameActive(domA.doc, { pathname: '/analysis' }, { silent: true }), true);
  assert.equal(isGameActive(domA.doc, { pathname: '/game/live/123/analysis' }, { silent: true }), true);

  // /puzzles & /puzzles/battle active vs pre-start & post-game
  const domP = createDom();
  domP.makeLivePage({ moveListEmpty: true });
  assert.equal(isGameActive(domP.doc, { pathname: '/puzzles' }, { silent: true }), true);

  const domBattleStart = createDom();
  domBattleStart.makeLivePage({ moveListEmpty: true });
  domBattleStart.body.appendChild(el(domBattleStart, 'button', 'cc-button-primary', 'Play'));
  assert.equal(isGameActive(domBattleStart.doc, { pathname: '/puzzles/battle' }, { silent: true }), false);

  const domBattleEnd = createDom();
  domBattleEnd.makeLivePage({ moveListEmpty: false, moves: ['e4'] });
  domBattleEnd.body.appendChild(el(domBattleEnd, 'div', 'game-over-modal-component', 'You Won'));
  assert.equal(isGameActive(domBattleEnd.doc, { pathname: '/puzzles/battle' }, { silent: true }), false);
});

// ---- 7. Conflicting signals & hostile DOM / throwing getters -------------------------------------------------------
test('QA conflicting signals fail closed; hostile doc/location/getComputedStyle/elements never throw', () => {
  // /game/<id> with both moves AND lobby UI -> false
  const dom1 = createDom();
  dom1.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5'] });
  dom1.body.appendChild(el(dom1, 'button', 'resign-button', 'Resign'));
  dom1.body.appendChild(el(dom1, 'button', 'cc-button-primary', 'Start Game'));
  assert.equal(isGameActive(dom1.doc, { pathname: '/game/123456' }, { silent: true }), false);

  // /game/<id> with active controls AND game-over modal -> false
  const dom2 = createDom();
  dom2.makeLivePage({ moveListEmpty: false, moves: ['e4'] });
  dom2.body.appendChild(el(dom2, 'button', 'resign-button', 'Resign'));
  dom2.body.appendChild(el(dom2, 'div', 'game-over-modal-component', 'Game Aborted'));
  assert.equal(isGameActive(dom2.doc, { pathname: '/game/123456' }, { silent: true }), false);

  // Missing/invalid docs & throwing locations
  for (const badDoc of [null, undefined, {}]) {
    const ev = evaluateGameState(badDoc, { pathname: '/game/123' });
    assert.equal(ev.active, false);
  }
  const throwingLoc = { get pathname() { throw new Error('loc boom'); } };
  const badToStringLoc = { pathname: { toString() { throw new Error('str boom'); } } };
  assert.equal(safePathname(throwingLoc), '');
  assert.equal(safePathname(badToStringLoc), '');

  // Throwing element getters, SVGAnimatedString className, throwing getComputedStyle
  const dom3 = createDom();
  dom3.makeLivePage({ moveListEmpty: false, moves: ['e4'] });
  const hostileEl = dom3.createElement('div');
  Object.defineProperty(hostileEl, 'textContent', { get() { throw new Error('txt'); } });
  Object.defineProperty(hostileEl, 'className', { get() { return { baseVal: 'custom-svg-wrap' }; } });
  hostileEl.getAttribute = () => { throw new Error('attr'); };
  hostileEl.hasAttribute = () => { throw new Error('has'); };
  dom3.body.appendChild(hostileEl);

  const throwingWin = { getComputedStyle() { throw new Error('cs boom'); } };
  assert.doesNotThrow(() => evaluateGameState(dom3.doc, { pathname: '/game/123' }, { win: throwingWin }));
  assert.equal(evaluateGameState(dom3.doc, { pathname: '/game/123' }, { win: throwingWin }).active, true);
});

// ---- 8. Fail-closed cleanup: hashchange, debounce cancel, late M4 banner, pushState wrapper preservation -----------
test('QA active->inactive cancels pending debounce (0 workers), late M4 banner, hashchange & preserves external pushState', async () => {
  // 1) Active -> inactive BEFORE 300ms turn debounce fires: 0 Stockfish workers ever created, slow M4 banner removed
  resetHarness();
  const dom = createDom();
  const clock = createClock();
  globalThis.MutationObserver = dom.MutationObserver;
  const loc = { pathname: '/game/live/700', hash: '' };
  const win = makeSpaWin(loc);
  dom.doc.defaultView = win;
  dom.makeLivePage({ moveListEmpty: true });
  dom.body.appendChild(el(dom, 'button', 'abort-button', 'Abort'));

  let resolveStorage;
  const slowStorage = { get: () => new Promise((r) => { resolveStorage = r; }), set: async () => {} };
  const watcher = content.start(dom.doc, { setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now, loc, win, storage: slowStorage });
  await settle(clock, 150); // watcher notify ran (120ms), turn debounce (300ms) still pending!
  assert.equal(workersCreated, 0);

  // hashchange + transition to lobby before 300ms turn debounce completes
  loc.pathname = '/play/online';
  loc.hash = '#lobby';
  win.dispatch('hashchange');
  await tick();
  await settle(clock, 1000);
  assert.equal(workersCreated, 0, 'Stockfish never loaded after early deactivation');
  assertBarOnly(dom, 'Ready');

  // Slow storage resolves AFTER deactivation -> banner must NOT remain visible
  if (resolveStorage) resolveStorage({});
  await tick();
  assert.equal(findBanner(dom.doc), null, 'late M4 banner removed when already inactive');

  // 2) Active -> active (/game/live/701 -> /analysis): default stays hidden, and opt-in live warning clears without dropping active state
  loc.pathname = '/game/live/701';
  win.history.pushState({}, '', '/game/live/701');
  await tick(); await settle(clock, 1200);
  assert.ok(!warnOf(dom) || warnOf(dom).style.display === 'none');
  win.history.pushState({}, '', '/analysis');
  await tick(); await settle(clock, 500);
  assert.ok(!warnOf(dom) || warnOf(dom).style.display === 'none', 'live warning clears on SPA transition to /analysis');
  assert.equal(panelOf(dom).style.display, 'block', 'panel remains active on /analysis');

  // 3) External pushState wrapper installed on top is NOT clobbered by watcher.stop()
  const extWrap = function (...a) { return a; };
  win.history.pushState = extWrap;
  watcher.stop();
  assert.equal(win.history.pushState, extWrap, 'watcher.stop() does not clobber external pushState wrapper');
  assert.equal(win.listenerCount('popstate'), 0);
  assert.equal(win.listenerCount('hashchange'), 0);

  // Opt-in live warning also clears cleanly on /game/live/701 -> /analysis
  resetHarness();
  const domOpt = createDom();
  const clockOpt = createClock();
  globalThis.MutationObserver = domOpt.MutationObserver;
  const locOpt = { pathname: '/game/live/701' };
  const winOpt = makeSpaWin(locOpt);
  domOpt.doc.defaultView = winOpt;
  domOpt.makeLivePage({ moveListEmpty: true });
  domOpt.body.appendChild(el(domOpt, 'button', 'abort-button', 'Abort'));
  const wOpt = content.start(domOpt.doc, {
    setTimer: clockOpt.setTimer, clearTimer: clockOpt.clearTimer, now: clockOpt.now, loc: locOpt, win: winOpt,
    storage: { get: async () => ({ 'chessmate.liveWarning': true }), set: async () => {} },
  });
  await settle(clockOpt, 1200);
  assert.equal(warnOf(domOpt).style.display, 'block');
  winOpt.history.pushState({}, '', '/analysis');
  await tick(); await settle(clockOpt, 500);
  assert.equal(warnOf(domOpt).style.display, 'none', 'opt-in live warning clears on SPA transition to /analysis');
  assert.equal(panelOf(domOpt).style.display, 'block', 'panel remains active on /analysis');
  wOpt.stop();
});

test('QA active->inactive during in-flight engine & LLM cancels scheduler running+queued jobs, stops engine, drops late LLM', async () => {
  resetHarness('hold', 'hold');
  const dom = createDom();
  const clock = createClock();
  globalThis.MutationObserver = dom.MutationObserver;
  const loc = { pathname: '/game/live/808' };
  const win = makeSpaWin(loc);
  dom.doc.defaultView = win;
  const page = dom.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5'] });
  dom.body.appendChild(el(dom, 'button', 'resign-button', 'Resign'));

  const aiStorage = { get: async () => ({ 'chessmate.settings': { useAi: true } }), set: async () => {} };
  const watcher = content.start(dom.doc, { setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now, loc, win, storage: aiStorage });
  await settle(clock, 500); // engine analyze() in flight (held)
  assert.equal(workersCreated, 1);

  // Also test late LLM: let worker finish first suggestion so LLM is in flight
  workerMode = 'ok';
  if (heldGoResolve) { const r = heldGoResolve; heldGoResolve = null; r(); }
  await tick(); await settle(clock, 200);
  assert.equal(llmCalls, 1, 'LLM in flight');
  showBlunderMarks(page.board, { kind: 'user', square: 'e4' }, dom.doc, { setTimer: clock.setTimer, clearTimer: clock.clearTimer });

  // Transition inactive via pathname mutation paired ONLY with a clock tick (bypasses relevantRecords via urlChanged)
  const stopsBefore = workerStops;
  loc.pathname = '/play/online';
  dom.ticks.topT.textContent = '4:59';
  await tick(); await settle(clock, 500);

  assert.ok(workerStops > stopsBefore, 'loaded engine.stop() called');
  assertBarOnly(dom, 'Ready');
  assert.equal(findOverlay(page.board), null);
  assert.equal(findBanner(dom.doc), null);

  if (heldLlmResolve) heldLlmResolve({ text: 'Late stale LLM text', source: 'llm' });
  await tick(); await settle(clock, 500);
  assertBarOnly(dom, 'Ready');
  assert.ok(!panelOf(dom).textContent.includes('Late stale LLM text'), 'late LLM must not resurrect suggestion');
  watcher.stop();
});

// ---- 9. Performance / freeze guard bounds & watchdog diagnostics ----------------------------------------------------
test('QA perf: ad/clock/nav churn causes 0 dom.queries; 3000-node ad subtree & 5000-node DOM stay bounded; watchdog updates diag', async () => {
  // A) 30s of 100ms clock churn + ad churn while INACTIVE on /play/online -> 0 Stockfish, 0 queries from churn
  resetHarness();
  const dom = createDom();
  const clock = createClock();
  globalThis.MutationObserver = dom.MutationObserver;
  makeLobbyDom(dom);
  const watcher = content.start(dom.doc, { setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now, loc: { pathname: '/play/online' } });
  await settle(clock, 300);
  const q0 = dom.queries;
  for (let i = 0; i < 300; i++) {
    dom.ticks.topT.textContent = `9:${59 - (i % 60)}`;
    dom.ticks.botT.textContent = `9:${58 - (i % 60)}`;
    dom.ticks.adT.textContent = `ad-${i}`;
    clock.advance(100);
    await tick();
  }
  assert.equal(dom.queries, q0, 'clock/ad churn on lobby makes 0 dom.queries');
  assert.equal(workersCreated, 0);
  watcher.stop();

  // B) relevantRecords on 500-record ad/clock/nav storm makes 0 dom.queries
  const domR = createDom();
  const pageR = domR.makeLivePage();
  const nav = addGlobalNav(domR);
  const deepAd = el(domR, 'div', 'ad-container');
  let cur = deepAd;
  for (let i = 0; i < 50; i++) { const c = el(domR, 'div', '', 'x'); cur.appendChild(c); cur = c; }
  domR.body.appendChild(deepAd);
  const qR = domR.queries;
  const recs = [
    ...Array.from({ length: 200 }, () => ({ type: 'characterData', target: domR.ticks.topT, addedNodes: [], removedNodes: [] })),
    ...Array.from({ length: 200 }, () => ({ type: 'childList', target: deepAd, addedNodes: [el(domR, 'button', '', 'Ad CTA')], removedNodes: [] })),
    ...Array.from({ length: 100 }, () => ({ type: 'childList', target: nav, addedNodes: [el(domR, 'a', '', 'Play')], removedNodes: [] })),
  ];
  assert.equal(relevantRecords(recs, { board: pageR.board }), false);
  assert.equal(domR.queries, qR);

  // C) 3000-node ad subtree BEFORE game-over modal does NOT exhaust WALK_NODE_LIMIT
  const domBig = createDom();
  domBig.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5'] });
  const adBox = el(domBig, 'div', 'gpt-ad');
  for (let i = 0; i < 3000; i++) adBox.appendChild(el(domBig, 'span', '', 'ad'));
  domBig.body.appendChild(adBox);
  domBig.body.appendChild(el(domBig, 'div', 'game-over-modal-component', 'Checkmate'));
  const t0 = performance.now();
  const evBig = evaluateGameState(domBig.doc, { pathname: '/game/live/1' });
  assert.ok(performance.now() - t0 < 200, `ad-skipping walk took ${performance.now() - t0}ms`);
  assert.equal(evBig.active, false, 'ad subtree skipped so modal at end of body is still found');

  // D) 5000 non-ad nodes hit WALK_NODE_LIMIT cleanly without hanging
  const domHuge = createDom();
  domHuge.makeLivePage({ moveListEmpty: false, moves: ['e4'] });
  const noise = el(domHuge, 'div', 'misc');
  for (let i = 0; i < 5000; i++) noise.appendChild(el(domHuge, 'span', '', 'n'));
  domHuge.body.appendChild(noise);
  const t1 = performance.now();
  evaluateGameState(domHuge.doc, { pathname: '/game/live/1' });
  assert.ok(performance.now() - t1 < 200, `bounded walk took ${performance.now() - t1}ms`);

  // E) Watchdog trip updates window.__chessmateDiag() to inactive with neg:watchdog-disabled
  let cost = 0;
  const domW = createDom({ onQuery: () => { cost += 200; } });
  const clockW = createClock();
  globalThis.MutationObserver = domW.MutationObserver;
  const pageW = domW.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5'] });
  const wW = content.start(domW.doc, { setTimer: clockW.setTimer, clearTimer: clockW.clearTimer, now: clockW.now, loc: { pathname: '/game/live/1' }, watchdog: { now: () => cost, budgetMs: 100, strikes: 1 } });
  pageW.board.className = 'board x';
  await tick(); await settle(clockW, 300);
  const diag = domW.doc.defaultView.__chessmateDiag();
  assert.equal(diag.active, false);
  assert.ok(diag.reasons.includes('neg:watchdog-disabled'));
  wW.stop();
});

// ---- 10. Diagnostics safety & manifest WAR consistency -------------------------------------------------------------
test('QA __chessmateDiag() redacts keys in candidate labels, caps sizes, never leaks storage/cookies/full text', async () => {
  resetHarness();
  const dom = createDom();
  const clock = createClock();
  globalThis.MutationObserver = dom.MutationObserver;
  dom.makeLivePage({ moveListEmpty: true });
  const hugeLabel = 'Start Game ' + 'AIzaSy1234567890abcdef sk-ant-secret12345 Bearer mySecretToken999 ' + 'Z'.repeat(200);
  dom.body.appendChild(el(dom, 'button', 'c '.repeat(100), hugeLabel));
  const loc = { pathname: '/play/online?auth=super-secret-query-param', search: '?apiKey=sk-123456789', hash: '#token=xyz' };

  const watcher = content.start(dom.doc, {
    setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now, loc,
    storage: { get: async () => ({ 'chessmate.settings': { apiKey: 'sk-real-key-must-never-leak' } }) },
  });
  await settle(clock, 300);

  const d = dom.doc.defaultView.__chessmateDiag();
  const raw = JSON.stringify(d);
  assert.equal(d.pathname, '/play/online');
  assert.ok(!raw.includes('super-secret-query-param'));
  assert.ok(!raw.includes('sk-123456789'));
  assert.ok(!raw.includes('#token=xyz'));
  assert.ok(!raw.includes('sk-real-key-must-never-leak'));
  assert.ok(!raw.includes('AIzaSy1234567890abcdef'));
  assert.ok(!raw.includes('sk-ant-secret12345'));
  assert.ok(!raw.includes('mySecretToken999'));
  assert.ok(d.candidates.length <= 30);
  for (const c of d.candidates) {
    assert.ok(c.label.length <= 40);
    assert.ok(c.className.length <= 80);
  }
  assert.ok(d.board.className.length <= 80);
  watcher.stop();
});

test('QA manifest WAR includes gamestate.js and all modules imported by gamestate/guard/turn/content', () => {
  const m = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url)));
  const war = new Set(m.web_accessible_resources.flatMap((r) => r.resources));
  assert.ok(war.has('src/gamestate.js'));
  for (const f of ['gamestate', 'guard', 'turn', 'analysis', 'content', 'panel']) {
    const src = readFileSync(new URL(`../src/${f}.js`, import.meta.url), 'utf8');
    for (const x of src.matchAll(/(?:from|import\()\s*'\.\/([\w-]+\.js)'/g)) {
      assert.ok(war.has(`src/${x[1]}`), `${f}.js imports ${x[1]} which must be in WAR`);
    }
  }
});

test('QA scheduler.clear() + synchronous get() in same tick drops old running+queued jobs without wedging new job', async () => {
  const calls = [];
  const s = createAnalysisScheduler({
    analyze: (fen) => new Promise((resolve) => calls.push({ fen, resolve })),
  });
  const fenA = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
  const fenB = 'rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq - 0 1';
  const fenC = 'rnbqkbnr/pppppppp/8/8/2P5/8/PP1PPPPP/RNBQKBNR b KQkq - 0 1';
  const pA = s.get(fenA, { priority: 'high' });
  const pB = s.get(fenB, { priority: 'low' });
  await tick();
  assert.equal(calls.length, 1);

  s.clear();
  const pC = s.get(fenC, { priority: 'high' });
  await assert.rejects(pA, { name: 'DroppedError' });
  await assert.rejects(pB, { name: 'DroppedError' });
  calls[0].resolve({ best: { from: 'e7', to: 'e5' }, evalCp: 10, lines: [] }); // late dead job
  await tick();
  assert.equal(s.peek(fenA), null, 'dead job must not cache');
  assert.equal(calls.length, 2);
  assert.equal(calls[1].fen, fenC);
  calls[1].resolve({ best: { from: 'e7', to: 'e5' }, evalCp: 20, lines: [] });
  assert.equal((await pC).evalCp, 20);
});

test('QA blunder banner + marks clear on game over and do not bleed into reactivated game', async () => {
  resetHarness();
  const dom = createDom();
  const clock = createClock();
  globalThis.MutationObserver = dom.MutationObserver;
  const loc = { pathname: '/game/live/909' };
  const win = makeSpaWin(loc);
  dom.doc.defaultView = win;
  const page = dom.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5'] });
  dom.body.appendChild(el(dom, 'button', 'resign-button', 'Resign'));

  const watcher = content.start(dom.doc, { setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now, loc, win });
  await settle(clock, 1200);
  showBlunderMarks(page.board, { kind: 'opp', square: 'e5' }, dom.doc, { setTimer: clock.setTimer, clearTimer: clock.clearTimer });
  assert.ok(findOverlay(page.board));

  const modal = el(dom, 'div', 'game-over-modal-component', 'Checkmate');
  dom.body.appendChild(modal);
  await tick(); await settle(clock, 500);
  assert.equal(findOverlay(page.board), null);
  assertBarOnly(dom, 'Ready');

  modal.remove();
  win.history.pushState({}, '', '/game/live/910');
  await tick(); await settle(clock, 1200);
  assert.ok(findOverlay(page.board));
  assert.equal(panelOf(dom).style.display, 'block');
  watcher.stop();
});

// ---- 11. Enforced regression tests for PR #23 QA findings (1-6) --------------------------------------------------------
test('QA regression 1: unselected New Game tab omitting aria-selected="false" next to active sibling does NOT block live game; lone New Game tab still blocks', () => {
  const dom = createDom();
  addGlobalNav(dom);
  dom.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5'] });
  dom.body.appendChild(el(dom, 'button', 'resign-button', 'Resign'));
  const tabs = el(dom, 'div', 'tabs-component');
  tabs.append(
    el(dom, 'div', 'tabs-tab active', 'Moves', { role: 'tab' }),
    el(dom, 'div', 'tabs-tab', 'New Game', { role: 'tab' }),
  );
  dom.body.appendChild(tabs);
  const ev = evaluateGameState(dom.doc, { pathname: '/game/live/123456' });
  assert.equal(ev.active, true, `unexpected block: ${ev.reasons.join(',')}`);

  const domLone = createDom();
  domLone.makeLivePage({ moveListEmpty: true });
  domLone.body.appendChild(el(domLone, 'div', 'tabs-tab', 'New Game', { role: 'tab' }));
  assert.equal(evaluateGameState(domLone.doc, { pathname: '/live' }).active, false);
});

test('QA regression 2: active rated live game displaying Rapid + Rated badges stays active; multi-preset time grid still blocks', () => {
  const dom = createDom();
  addGlobalNav(dom);
  dom.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5'] });
  dom.body.appendChild(el(dom, 'button', 'resign-button', 'Resign'));
  const info = el(dom, 'div', 'game-info-header');
  info.append(el(dom, 'span', 'time-badge', 'Rapid'), el(dom, 'span', 'rated-badge', 'Rated'));
  dom.body.appendChild(info);
  const ev = evaluateGameState(dom.doc, { pathname: '/game/live/123456' });
  assert.equal(ev.active, true, `unexpected block: ${ev.reasons.join(',')}`);

  const domGrid = createDom();
  domGrid.makeLivePage({ moveListEmpty: true });
  domGrid.body.append(el(domGrid, 'button', '', '1 min'), el(domGrid, 'button', '', '3 min'));
  assert.equal(evaluateGameState(domGrid.doc, { pathname: '/live' }).active, false);
});

test('QA regression 3: .move-list-wrapper-component wrapping <wc-simple-move-list> catches game-result 1-0 child (including with scroll anchor)', () => {
  const dom = createDom();
  const layout = el(dom, 'div', 'board-layout-main');
  layout.appendChild(dom.makeBoard());
  const wrap = el(dom, 'div', 'move-list-wrapper-component');
  const ml = el(dom, 'wc-simple-move-list');
  for (let i = 0; i < 400; i++) {
    const r = el(dom, 'div', 'move');
    r.appendChild(el(dom, 'div', 'node node-highlight-content', i % 2 ? 'e5' : 'e4'));
    ml.appendChild(r);
  }
  ml.append(el(dom, 'div', 'game-result', '1-0'), el(dom, 'div', 'scroll-anchor', ''));
  wrap.appendChild(ml);
  dom.body.append(layout, wrap);
  const ev = evaluateGameState(dom.doc, { pathname: '/game/live/123456' });
  assert.equal(ev.active, false, 'finished game with wrapped move-list result must deactivate');
  assert.equal(ev.signals.gameOver, true);
});

test('QA regression 4: relevantRecords catches .termination, .result, wc-new-game, .lobby-setup, .time-control, and [data-game-active] outside sidebar-play', () => {
  const dom = createDom();
  const page = dom.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5'] });
  const nodes = [
    el(dom, 'div', 'termination', 'White won by resignation'),
    el(dom, 'div', 'result-banner', '1-0'),
    el(dom, 'wc-new-game', ''),
    el(dom, 'div', 'lobby-setup', ''),
    el(dom, 'div', 'time-control', ''),
    el(dom, 'div', '', '', { 'data-game-active': 'true' }),
  ];
  for (const n of nodes) {
    const rec = { type: 'childList', target: dom.body, addedNodes: [n], removedNodes: [] };
    assert.equal(relevantRecords([rec], { board: page.board }), true, `relevantRecords should catch ${n.tag}.${n.className}`);
  }
});

test('QA regression 5: clock-change tracker works when now() === 0', () => {
  let t = 0;
  const dom = createDom();
  const page = dom.makeLivePage({ moveListEmpty: true });
  evaluateGameState(dom.doc, { pathname: '/' }, { now: () => t });
  page.botT.textContent = '4:59';
  const ev = evaluateGameState(dom.doc, { pathname: '/' }, { now: () => t });
  assert.equal(ev.signals.runningClock, true);
  assert.equal(ev.active, true);
});

test('QA regression 6: evaluateGameState with body-less/throwing-querySelector doc fails closed and throwing doc.body does not throw', () => {
  const throwingQsDoc = { querySelector() { throw new Error('qs'); } };
  const ev1 = evaluateGameState(throwingQsDoc, { pathname: '/game/123' });
  assert.equal(ev1.active, false);
  assert.ok(ev1.reasons.includes('neg:invalid-doc'));

  const emptyDoc = { querySelector() { return null; } };
  const ev2 = evaluateGameState(emptyDoc, { pathname: '/game/123' });
  assert.equal(ev2.active, false);
  assert.ok(ev2.reasons.includes('neg:invalid-doc'));

  const throwingBodyDoc = { querySelector() { return null; }, get body() { throw new Error('body'); } };
  assert.doesNotThrow(() => {
    const ev3 = evaluateGameState(throwingBodyDoc, { pathname: '/game/123' });
    assert.equal(ev3.active, false);
  });
});

// ---- 12. Adversarial tests for def3cbd / Reviewer findings ---------------------------------------------------------
test('QA isVisible / getComputedStyle bound on 2500-node DOM: catches CSS-hidden ancestors (display/visibility/opacity) without spamming getComputedStyle', () => {
  for (const hideProp of ['display', 'visibility', 'opacity']) {
    const dom = createDom();
    dom.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5'] });
    dom.body.appendChild(el(dom, 'button', 'resign-button', 'Resign'));

    // 2400 irrelevant visible nodes before the hidden setup wrapper
    const noise = el(dom, 'div', 'misc-container');
    for (let i = 0; i < 2400; i++) noise.appendChild(el(dom, 'span', '', 'item'));

    const deepHidden = el(dom, 'div', 'outer-css-hide', '', { 'data-hide-prop': hideProp });
    const inner = el(dom, 'div', 'inner-wrap');
    inner.append(
      el(dom, 'button', 'cc-button-primary', 'Start Game'),
      el(dom, 'div', 'game-over-modal-component', 'Checkmate'),
    );
    deepHidden.appendChild(inner);
    dom.body.append(noise, deepHidden);

    let csCalls = 0;
    const win = {
      getComputedStyle(node) {
        csCalls++;
        const p = node?.getAttribute?.('data-hide-prop');
        if (p === 'display') return { display: 'none', visibility: 'visible', opacity: '1' };
        if (p === 'visibility') return { display: 'block', visibility: 'hidden', opacity: '1' };
        if (p === 'opacity') return { display: 'block', visibility: 'visible', opacity: '0' };
        return { display: 'block', visibility: 'visible', opacity: '1' };
      },
    };
    const ev = evaluateGameState(dom.doc, { pathname: '/game/live/555' }, { win });
    assert.equal(ev.active, true, `${hideProp}: CSS-hidden ancestor must hide Start Game and Checkmate modal`);
    assert.ok(csCalls < 60, `${hideProp}: expected bounded getComputedStyle calls (<60), got ${csCalls}`);
  }
});

test('QA /analysis with PGN .game-result 1-0 (inside & outside move list) stays active; actual modal deactivates; live /game/123 .game-result deactivates', () => {
  // /analysis with .game-result outside move list -> stays active
  const domA = createDom();
  addGlobalNav(domA);
  domA.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5'] });
  domA.body.appendChild(el(domA, 'div', 'game-result', '1-0'));
  assert.equal(isGameActive(domA.doc, { pathname: '/analysis' }, { silent: true }), true);
  assert.equal(isGameActive(domA.doc, { pathname: '/game/live/123/analysis' }, { silent: true }), true);

  // /analysis with actual .game-over-modal-component -> deactivates
  const domAModal = createDom();
  domAModal.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5'] });
  domAModal.body.appendChild(el(domAModal, 'div', 'game-over-modal-component', 'Checkmate'));
  assert.equal(isGameActive(domAModal.doc, { pathname: '/analysis' }, { silent: true }), false);

  // Live /game/123 with external .game-result 1-0 -> deactivates
  const domLive = createDom();
  domLive.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5'] });
  domLive.body.appendChild(el(domLive, 'div', 'game-result', '1-0'));
  assert.equal(isGameActive(domLive.doc, { pathname: '/game/123' }, { silent: true }), false);
});

test('QA sync tick-0 watchdog trip (strikes: 1) disconnects observer, cleans up SPA listeners/history, updates diag, and ignores future events', async () => {
  resetHarness();
  const dom = createDom();
  const clock = createClock();
  globalThis.MutationObserver = dom.MutationObserver;
  const loc = { pathname: '/game/live/777' };
  const win = makeSpaWin(loc);
  const origPush = win.history.pushState;
  const origReplace = win.history.replaceState;
  dom.doc.defaultView = win;
  const page = dom.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5'] });

  let t = 0;
  const watcher = content.start(dom.doc, {
    setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now, loc, win,
    watchdog: { now: () => (t += 100), budgetMs: 50, strikes: 1 },
  });

  assert.equal(dom.observers.size, 0, 'MutationObserver disconnected on sync tick-0 trip');
  assert.equal(win.listenerCount('popstate'), 0, 'popstate listener removed');
  assert.equal(win.listenerCount('hashchange'), 0, 'hashchange listener removed');
  assert.equal(win.history.pushState, origPush, 'history.pushState restored');
  assert.equal(win.history.replaceState, origReplace, 'history.replaceState restored');
  assert.ok(dom.doc.querySelector('[data-chessmate-notice]'), 'pause notice shown');
  assert.equal(workersCreated, 0, 'no Stockfish loaded on tripped tick 0');

  const diag = win.__chessmateDiag();
  assert.equal(diag.active, false);
  assert.ok(diag.reasons.includes('neg:watchdog-disabled'));

  // Subsequent SPA nav and board mutations do zero work
  const q0 = dom.queries;
  win.history.pushState({}, '', '/game/live/888');
  win.dispatch('popstate');
  page.board.className = 'board mutated';
  await tick();
  await settle(clock, 500);
  assert.equal(dom.queries, q0, 'no further DOM queries after tick-0 watchdog trip');
  watcher.stop();
});

test('QA formatDiagnostics is side-effect-free on clockStore (before & during clock ticks) and detects title/data-cy draw/undo behind unrelated aria-label', () => {
  // 1) Calling formatDiagnostics BEFORE any evaluateGameState must not create/pollute clockStore
  let t = 1000;
  const dom = createDom();
  const page = dom.makeLivePage({ moveListEmpty: true });
  const d0 = formatDiagnostics(dom.doc, { pathname: '/' }, { now: () => t });
  assert.equal(d0.signals.runningClock, false);

  // Now run initial evaluateGameState -> baseline clockSig '5:00|5:00' recorded
  const ev0 = evaluateGameState(dom.doc, { pathname: '/' }, { now: () => t });
  assert.equal(ev0.signals.runningClock, false);

  // Clock ticks: calling formatDiagnostics multiple times must report runningClock=true without consuming the transition or mutating lastChangedAt
  page.botT.textContent = '4:59';
  t = 1200;
  assert.equal(formatDiagnostics(dom.doc, { pathname: '/' }, { now: () => t }).signals.runningClock, true);
  t = 2000;
  assert.equal(formatDiagnostics(dom.doc, { pathname: '/' }, { now: () => t }).signals.runningClock, true);

  // Now evaluateGameState sees the transition at t=2000 (proving formatDiagnostics did not overwrite lastSig)
  assert.equal(evaluateGameState(dom.doc, { pathname: '/' }, { now: () => t }).signals.runningClock, true);
  t = 6900; // 4900ms since t=2000 -> still within 5000ms window
  assert.equal(formatDiagnostics(dom.doc, { pathname: '/' }, { now: () => t }).signals.runningClock, true);
  t = 7100; // 5100ms since t=2000 -> expired
  assert.equal(evaluateGameState(dom.doc, { pathname: '/' }, { now: () => t }).signals.runningClock, false);

  // 2) [aria, title, cy] checks title & data-cy even when aria-label is a non-empty unrelated label
  const domBtn1 = createDom();
  domBtn1.makeLivePage({ moveListEmpty: true });
  domBtn1.body.appendChild(el(domBtn1, 'button', 'ctrl', '', { 'aria-label': 'Secondary action', title: 'Offer Draw' }));
  const evBtn1 = evaluateGameState(domBtn1.doc, { pathname: '/' });
  assert.equal(evBtn1.signals.activeControls, true);
  assert.equal(evBtn1.active, true);

  const domBtn2 = createDom();
  domBtn2.makeLivePage({ moveListEmpty: true });
  domBtn2.body.appendChild(el(domBtn2, 'button', 'ctrl', '', { 'aria-label': 'Secondary action', 'data-cy': 'undo' }));
  const evBtn2 = evaluateGameState(domBtn2.doc, { pathname: '/' });
  assert.equal(evBtn2.signals.activeControls, true);
  assert.equal(evBtn2.active, true);
});

// ---- 13. Enforced regression for move-list-wrapper pruning ---------------------------------------------------------
test('QA regression 7: <wc-simple-move-list class="move-list-wrapper-component"> and wrapped .move-list-wrapper > wc-simple-move-list prune 1400 moves, record candidate, and detect game-over', () => {
  const dom = createDom();
  dom.makeLivePage({ moveListEmpty: false, moves: Array.from({ length: 1400 }, (_, i) => (i % 2 ? 'Nf6' : 'Nf3')) });
  dom.body.appendChild(el(dom, 'div', 'game-over-modal-component', 'Checkmate'));
  const ev = evaluateGameState(dom.doc, { pathname: '/game/live/123' });
  assert.ok(ev.candidates.some((c) => c.tag === 'wc-simple-move-list'), 'wc-simple-move-list must be recorded as a move-list candidate');
  assert.equal(ev.active, false, 'finished game with 1400 moves and trailing game-over modal must deactivate');
  assert.equal(ev.signals.gameOver, true);

  // Outer div.move-list-wrapper-component wrapping <wc-simple-move-list> with 1400 moves + game-result 1-0
  const domWrap = createDom();
  const layout = el(domWrap, 'div', 'board-layout-main');
  layout.appendChild(domWrap.makeBoard());
  const wrap = el(domWrap, 'div', 'move-list-wrapper-component');
  const ml = el(domWrap, 'wc-simple-move-list');
  for (let i = 0; i < 1400; i++) {
    const r = el(domWrap, 'div', 'move');
    r.appendChild(el(domWrap, 'div', 'node node-highlight-content', i % 2 ? 'Nf6' : 'Nf3'));
    ml.appendChild(r);
  }
  ml.appendChild(el(domWrap, 'div', 'game-result', '1-0'));
  wrap.appendChild(ml);
  domWrap.body.append(layout, wrap, el(domWrap, 'div', 'game-over-modal-component', 'Checkmate'));
  const evWrap = evaluateGameState(domWrap.doc, { pathname: '/game/live/123' });
  assert.ok(evWrap.candidates.some((c) => c.tag === 'wc-simple-move-list'));
  assert.equal(evWrap.active, false);
  assert.equal(evWrap.signals.gameOver, true);
});
