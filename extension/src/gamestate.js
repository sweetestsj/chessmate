// Active-game gate & page-state diagnostics (issue #22).
// Pure-ish DOM/URL evaluator + per-document clock-change & debug-log tracking.
// Fail-closed: any negative signal (lobby, setup UI, bot picker, game-over/aborted) OR zero positive signals -> false.
import { isOwnNode } from './guard.js';
import { BOARD_SELECTOR, MOVE_SELECTOR } from './turn.js';

const WALK_NODE_LIMIT = 2500;
const ANCESTOR_LIMIT = 24;

const attrOf = (el, k) => {
  try { return el?.getAttribute ? el.getAttribute(k) : el?.attrs?.[k] ?? null; } catch { return null; }
};
const hasAttr = (el, k) => {
  try { return el?.hasAttribute ? el.hasAttribute(k) : !!el?.attrs && k in el.attrs; } catch { return false; }
};
const tagOf = (el) => {
  try { return String(el?.tagName || el?.tag || '').toLowerCase(); } catch { return ''; }
};
const classOf = (el) => {
  try {
    const a = attrOf(el, 'class');
    if (typeof a === 'string') return a;
    const c = el?.className;
    if (typeof c === 'string') return c;
    if (c && typeof c.baseVal === 'string') return c.baseVal;
  } catch { /* ignore */ }
  return '';
};
const textOf = (el) => {
  try { return String(el?.textContent || '').replace(/\s+/g, ' ').trim(); } catch { return ''; }
};
const kidsOf = (el) => {
  try {
    if (el?.children) return [...el.children];
    if (el?.childNodes) return [...el.childNodes].filter((c) => c && c.nodeType === 1);
  } catch { /* ignore */ }
  return [];
};

const NAV_CLASS_RE = /(?:^|[\s_-])(nav-menu|nav-panel|nav-link|sidebar-nav|left-nav|global-nav)(?:$|[\s_-])/i;
const AD_RE = /(?:^|[\s_-])(ad|ads|ad-slot|ad-banner|advertisement|ad-container|gpt-ad|google_ads)(?:$|[\s_-])/i;
const CHAT_RE = /(?:^|[\s_-])(chat|comment|bot-speech|speech-bubble|dialogue|conversation)(?:$|[\s_-])/i;
const CLOCK_EL_RE = /(?:^|[\s_-])clock([\s_-]|$)|clock-/i;
const CLOCK_ACTIVE_RE = /(?:^|[\s_-])(clock-player-turn|clock-active|clock-running|player-turn|active-clock)(?:$|[\s_-])/i;
const CLOCK_TIME_RE = /^\d{1,3}:\d{2}(?:\.\d)?$/;

const SETUP_CONTAINER_RE = /(?:^|[\s_-])(new-game-index|new-game-component|new-game-buttons|create-game|lobby-setup|game-setup|challenge-setup|direct-menu)(?:$|[\s_-])/i;
const BOT_CONTAINER_RE = /(?:^|[\s_-])(bot-selection|select-bot|computer-selection|bot-list|choose-bot|play-computer-lobby)(?:$|[\s_-])/i;
const TIME_PICKER_RE = /(?:^|[\s_-])(time-selector|time-control|rated-toggle)(?:$|[\s_-])/i;
const GAMEOVER_MODAL_CLASS_RE = /(?:^|[\s_-])(game-over|gameover|game-end|modal-game-over)(?:$|[\s_-])/i;
const GAME_RESULT_CLASS_RE = /(?:^|[\s_-])game-result(?:$|[\s_-])/i;
const STATUS_RESULT_RE = /(?:^|[\s_-])(game-over|gameover|game-result|game-status|game-end|termination|result|status|modal)(?:$|[\s_-])/i;
const PLAYBACK_RE = /(?:^|[\s_-])(playback|move-controls|analysis-controls|board-controls-playback)(?:$|[\s_-])/i;

const SETUP_BTN_RE = /^(?:start\s+game|play|play\s+online|play\s+a\s+friend|custom\s+challenge|play\s+now|find\s+opponent|new\s+game|choose|choose\s+bot|play\s+bot)$/i;
const BOT_BTN_RE = /^(?:choose|choose\s+bot|play\s+bot)$/i;
const POSTGAME_BTN_RE = /^(?:rematch|play\s+again|new\s+\d+(?:\s*\+\s*\d+)?\s*(?:min|sec|hr|day)?s?)$/i;
const ACTIVE_CTRL_TEXT_RE = /^(?:resign|abort|draw|offer\s+draw|takeback|undo|hint)$/i;
const ACTIVE_CTRL_ATTR_RE = /\b(?:resign|abort|offer[-_\s]?draw|takeback|hint)\b/i;
const ACTIVE_CTRL_CLASS_RE = /(?:^|[\s_-])(resign-button|abort-button|draw-button|offer-draw|takeback-button|hint-button)(?:$|[\s_-])/i;
const TAB_ACTIVE_RE = /(?:^|[\s_-])(active|selected|is-active)(?:$|[\s_-])/i;

const RESULT_PHRASE_RE = /\b(?:game\s+aborted|aborted|checkmate|stalemate|won\s+by\s+resignation|lost\s+by\s+resignation|won\s+on\s+time|lost\s+on\s+time|resignation|draw\s+by\s+\w+|agreed\s+to\s+a\s+draw|threefold\s+repetition|insufficient\s+material|white\s+won|black\s+won|you\s+won|you\s+lost|game\s+drawn)\b/i;
const RESULT_SCORE_RE = /^(?:draw|1-0|0-1|1\/2-1\/2|½-½)$/i;
const TIME_LABEL_RE = /^\d+\s*min\s*\((?:Bullet|Blitz|Rapid|Daily)\)$/i;

function sanitizeLabel(s, max = 40) {
  let out = String(s || '').replace(/\s+/g, ' ').trim();
  out = out.replace(/AIza[\w-]{10,}|sk-[\w-]{8,}|Bearer\s+\S+/gi, '***');
  return out.length > max ? out.slice(0, max - 1) + '…' : out;
}
function sanitizeClass(s, max = 80) {
  const out = String(s || '').replace(/\s+/g, ' ').trim();
  return out.length > max ? out.slice(0, max - 1) + '…' : out;
}

/** Extract pathname only (never query/hash/cookies/secrets); returns '' if missing or throwing. */
export function safePathname(loc = globalThis.location) {
  try {
    const p = loc?.pathname;
    if (p == null || typeof p === 'number' || typeof p === 'boolean' || typeof p === 'symbol') return '';
    if (typeof p === 'object' && typeof p.toString === 'function' && p.toString === Object.prototype.toString) return '';
    const raw = String(p).split(/[?#]/)[0].trim();
    if (!raw) return '';
    const norm = raw.toLowerCase().replace(/\/+$/, '');
    return (norm || '/').slice(0, 160);
  } catch {
    return '';
  }
}

/** Classify a normalized lowercase pathname into URL-level signals. */
export function classifyUrl(pathname) {
  const path = String(pathname || '').toLowerCase().replace(/\/+$/, '');
  if (!path) return { lobbyUrl: false, computerUrl: false, urlActive: false, isAnalysis: false };
  const computerUrl = /^\/play\/computer(?:\/|$)/.test(path);
  const lobbyUrl = !computerUrl && (
    path === '/play' ||
    path === '/play/online' ||
    (/^\/play\/(?:online|tournaments?|arena|variants?|friend|custom|4-player-chess)(?:\/|$)/.test(path) && !/\/\d+(?:\/|$)/.test(path))
  );
  const isAnalysis = /^\/analysis(?:\/|$)/.test(path) || /^\/game\/(?:live\/|daily\/)?\d+\/analysis(?:\/|$)/.test(path);
  const isReview = /^\/game\/review(?:\/|$)/.test(path) || /\/review(?:\/|$)/.test(path);
  const urlActive = !lobbyUrl && !computerUrl && !isReview && (
    /^\/game\/(?:live\/|daily\/)?\d+(?:\/|$)/.test(path) ||
    /^\/live(?:\/game\/\d+)?$/.test(path) ||
    /^\/analysis(?:\/|$)/.test(path) ||
    /^\/puzzles?(?:\/|$)/.test(path)
  );
  return { lobbyUrl, computerUrl, urlActive, isAnalysis };
}

function isAdOrChat(el, checkChat = false) {
  for (let n = el, i = 0; n && i < 10; i++, n = n.parentNode) {
    if (n.nodeType !== 1) continue;
    const cls = classOf(n);
    const id = attrOf(n, 'id') || '';
    if (AD_RE.test(cls) || AD_RE.test(id)) return true;
    if (checkChat && CHAT_RE.test(cls)) return true;
  }
  return false;
}

function isSelfAttrStyleHidden(el) {
  try {
    if (!el || el.nodeType !== 1) return false;
    if (el.hidden === true || hasAttr(el, 'hidden') || attrOf(el, 'aria-hidden') === 'true') return true;
    const st = el.style;
    if (st && (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0')) return true;
  } catch { /* ignore */ }
  return false;
}

/** Lazy memoized computed visibility check: walks ancestors at most once per unique node, avoiding getComputedStyle spam in DFS. */
function isComputedVisible(el, win, memo) {
  if (!win || typeof win.getComputedStyle !== 'function') return true;
  const chain = [];
  for (let n = el, i = 0; n && i < ANCESTOR_LIMIT; i++, n = n.parentNode) {
    if (n.nodeType !== 1) continue;
    if (memo.has(n)) {
      const cached = memo.get(n);
      for (const c of chain) memo.set(c, cached);
      return cached;
    }
    if (isSelfAttrStyleHidden(n)) {
      memo.set(n, false);
      for (const c of chain) memo.set(c, false);
      return false;
    }
    let hidden = false;
    try {
      const cs = win.getComputedStyle(n);
      if (cs && (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0')) hidden = true;
    } catch { /* ignore */ }
    if (hidden) {
      memo.set(n, false);
      for (const c of chain) memo.set(c, false);
      return false;
    }
    chain.push(n);
  }
  for (const c of chain) memo.set(c, true);
  return true;
}

function hasAncestorMatching(el, re, limit = 8) {
  for (let n = el, i = 0; n && i < limit; i++, n = n.parentNode) {
    if (n.nodeType !== 1) continue;
    if (re.test(classOf(n)) || re.test(attrOf(n, 'data-cy') || '')) return true;
  }
  return false;
}

function isInModalOrDialog(el) {
  for (let n = el, i = 0; n && i < 10; i++, n = n.parentNode) {
    if (n.nodeType !== 1) continue;
    const r = attrOf(n, 'role');
    if (r === 'dialog' || r === 'alertdialog') return true;
    if (/(?:modal|game-over|gameover|game-result)/i.test(classOf(n))) return true;
  }
  return false;
}

// Per-document clock state and debug-log dedupe cache.
const clockStore = new WeakMap();
const logStore = new WeakMap();

function getClockEntry(doc, customStore, readOnly = false) {
  if (customStore) return customStore;
  if (!doc || typeof doc !== 'object') return null;
  let e = clockStore.get(doc);
  if (!e && !readOnly) {
    e = { lastSig: null, lastChangedAt: null };
    clockStore.set(doc, e);
  }
  return e || null;
}

/**
 * Evaluate whether an active chess game / analysis / puzzle session is in progress.
 * Returns { pathname, active, reasons, signals, board, candidates }.
 */
export function evaluateGameState(doc, location = globalThis.location, opts = {}) {
  const pathname = safePathname(location);
  const url = classifyUrl(pathname);
  const now = typeof opts.now === 'function' ? opts.now : () => Date.now();
  let win = null;
  try { win = opts.win || doc?.defaultView || null; } catch { win = opts.win || null; }

  const emptySignals = {
    lobbyUrl: url.lobbyUrl,
    lobbyUi: false,
    computerStart: false,
    gameOver: false,
    urlActive: url.urlActive,
    activeControls: false,
    hasMoves: false,
    runningClock: false,
  };

  const failInvalid = () => ({
    pathname,
    active: false,
    reasons: ['neg:invalid-doc'],
    signals: emptySignals,
    board: { found: false, tag: null, className: null },
    candidates: [],
  });

  if (!doc || typeof doc.querySelector !== 'function') return failInvalid();

  let qsThrew = false;
  let boardEl = opts.board !== undefined ? opts.board : null;
  if (boardEl === null && opts.board === undefined) {
    try { boardEl = doc.querySelector(BOARD_SELECTOR); } catch { boardEl = null; qsThrew = true; }
  }

  let root = null;
  try { root = doc.body || null; } catch { root = null; }
  if (!root) {
    try { root = doc.documentElement || null; } catch { root = null; }
  }

  if (qsThrew || (!root && !boardEl)) return failInvalid();

  const boardInfo = {
    found: !!boardEl,
    tag: boardEl ? tagOf(boardEl) || null : null,
    className: boardEl ? sanitizeClass(classOf(boardEl)) : null,
  };

  const candidates = [];
  const pushCand = (kind, el, label) => {
    if (candidates.length >= 30) return;
    candidates.push({
      kind,
      tag: tagOf(el) || 'div',
      className: sanitizeClass(classOf(el)),
      label: sanitizeLabel(label),
    });
  };

  // 1. Move list inspection (1 query; avoid per-move querySelector calls for freeze-guard budget)
  let moveCount = 0;
  let moveListResult = false;
  let moveNodes = [];
  try { moveNodes = [...(doc.querySelectorAll?.(MOVE_SELECTOR) || [])]; } catch { moveNodes = []; }
  for (const mn of moveNodes) {
    if (isOwnNode(mn)) continue;
    const mt = textOf(mn).replace(/^\d*(\.|…)+/, '').replace(/[!?]+$/, '').trim();
    if (!mt) continue;
    if (RESULT_SCORE_RE.test(mt)) { moveListResult = true; continue; }
    if (!/^(?:\*|\d+)$/.test(mt)) moveCount++;
  }
  const hasMoves = moveCount > 0;

  // 2. Single bounded top-down DFS for controls, tabs, modals, setup UI, clocks, players, move-list container
  let sawNewGameContainer = false;
  let sawNewGameTab = false;
  let sawSetupBtn = false;
  let sawBotUi = false;
  let sawTimePicker = false;
  let sawTimeCategory = 0;
  let sawTimePresetBtns = 0;
  let sawOpponent = false;
  let sawPlayer = false;
  let sawGameOverModal = false;
  let sawPostGameBtn = false;
  let sawResultText = false;
  let activeControls = false;
  let activeGameMarker = false;
  let clockClassActive = false;
  const clockTimes = [];
  let sawMoveListEl = false;

  const visMemo = new Map();
  const rootVisible = root && !isSelfAttrStyleHidden(root) && isComputedVisible(root, win, visMemo);
  const stack = rootVisible ? [root] : [];
  let visited = 0;

  while (stack.length && visited < WALK_NODE_LIMIT) {
    const el = stack.pop();
    if (!el || el.nodeType !== 1) continue;
    visited++;

    if (isOwnNode(el)) continue;
    const tag = tagOf(el);
    if (tag === 'script' || tag === 'style' || tag === 'svg' || tag === 'noscript') continue;
    if (el === boardEl || tag === 'wc-chess-board' || tag === 'chess-board') continue;

    const cls = classOf(el);
    const id = attrOf(el, 'id') || '';
    const role = attrOf(el, 'role') || '';
    const cy = attrOf(el, 'data-cy') || '';
    const dte = attrOf(el, 'data-test-element') || '';

    if (tag === 'nav' || role === 'navigation' || hasAttr(el, 'data-nav') || NAV_CLASS_RE.test(cls) || id === 'sb') continue;
    if (AD_RE.test(cls) || AD_RE.test(id)) continue;
    if (isSelfAttrStyleHidden(el)) continue; // skip subtree immediately without getComputedStyle

    const kids = kidsOf(el);

    // Inner move-list element: record candidate & inspect trailing/result children without walking 5000 .move rows.
    // Non-move-list outer `.move-list-wrapper-*` containers are descended normally so inner `<wc-simple-move-list>` & sibling results are checked.
    const isMoveListTag = tag === 'wc-simple-move-list' || tag === 'wc-move-list';
    const isMoveListWrapper = !isMoveListTag && /move-list-wrapper/i.test(cls);
    const isInnerMoveList = isMoveListTag || (!isMoveListWrapper && /(?:^|\s)move-list(?:-component)?(?:\s|$)/i.test(cls));
    if (isInnerMoveList) {
      if (!isComputedVisible(el, win, visMemo)) continue;
      if (!sawMoveListEl) {
        sawMoveListEl = true;
        pushCand('move-list', el, `moves: ${moveCount}`);
      }
      if (!url.isAnalysis && kids.length) {
        const scanAll = kids.length <= 300;
        const start = scanAll ? 0 : Math.max(0, kids.length - 10);
        for (let i = kids.length - 1; i >= start; i--) {
          const ch = kids[i];
          const ccls = classOf(ch);
          if (scanAll && /(?:^|\s)(?:move|node)(?:\s|$)/i.test(ccls) && !/(?:result|game-result|game-over|termination)/i.test(ccls)) continue;
          if (isSelfAttrStyleHidden(ch)) continue;
          const ctxt = textOf(ch);
          if (!ctxt) continue;
          if ((/(?:result|game-result|game-over|termination)/i.test(ccls) && (RESULT_SCORE_RE.test(ctxt) || RESULT_PHRASE_RE.test(ctxt))) ||
              RESULT_SCORE_RE.test(ctxt)) {
            if (isComputedVisible(ch, win, visMemo)) {
              sawResultText = true;
              pushCand('modal', ch, ctxt);
              break;
            }
          }
        }
      }
      continue;
    }

    const txt = textOf(el);

    // Active-game explicit marker attribute
    if (attrOf(el, 'data-game-active') === 'true' && isComputedVisible(el, win, visMemo)) activeGameMarker = true;

    // Clocks
    if (CLOCK_EL_RE.test(cls) || /clock/i.test(tag) || /clock/i.test(cy)) {
      if (isComputedVisible(el, win, visMemo)) {
        if (CLOCK_ACTIVE_RE.test(cls) || attrOf(el, 'data-active') === 'true') clockClassActive = true;
        if (CLOCK_TIME_RE.test(txt)) {
          clockTimes.push(txt);
          pushCand('clock', el, txt);
        } else if (/(?:clock-component|clock-top|clock-bottom)/i.test(cls) || tag === 'wc-clock') {
          const m = txt.match(/\b\d{1,3}:\d{2}(?:\.\d)?\b/);
          if (m) {
            clockTimes.push(m[0]);
            pushCand('clock', el, m[0]);
          }
        }
      }
    }

    // Containers (check computed visibility; if hidden by CSS class, skip entire subtree)
    if (SETUP_CONTAINER_RE.test(cls) || tag === 'wc-new-game' || /new-game|setup/i.test(cy)) {
      if (!isComputedVisible(el, win, visMemo)) continue;
      sawNewGameContainer = true;
      pushCand('setup', el, cy || cls || tag);
    }
    if (BOT_CONTAINER_RE.test(cls) || /bot-select/i.test(cy)) {
      if (!isComputedVisible(el, win, visMemo)) continue;
      sawBotUi = true;
      pushCand('setup', el, cy || cls || tag);
    }
    if (TIME_PICKER_RE.test(cls) || /time-control/i.test(cy)) {
      if (!isComputedVisible(el, win, visMemo)) continue;
      sawTimePicker = true;
      pushCand('setup', el, txt || cy || 'time-picker');
    }

    // Game-over modals / dialogs / result elements
    const isGameOverModalCls = GAMEOVER_MODAL_CLASS_RE.test(cls) || /game-over/i.test(cy);
    const isGameResultCls = !url.isAnalysis && (GAME_RESULT_CLASS_RE.test(cls) || /game-result/i.test(cy));
    if (isGameOverModalCls || isGameResultCls) {
      if (txt || kids.length) {
        if (!isComputedVisible(el, win, visMemo)) continue;
        sawGameOverModal = true;
        pushCand('modal', el, txt || cy || 'game-over');
      }
    } else if (role === 'dialog' || role === 'alertdialog' || /board-modal-container/i.test(cls)) {
      if (txt && (RESULT_PHRASE_RE.test(txt) || /\b(?:rematch|game\s+aborted|play\s+again|new\s+\d+\s*min)\b/i.test(txt))) {
        if (!isComputedVisible(el, win, visMemo)) continue;
        sawGameOverModal = true;
        pushCand('modal', el, txt);
      }
    }

    // Tabs: only treat New Game tab as lobby when selected/active OR when no non-lobby sibling tab is active
    if (role === 'tab' || /(?:^|[\s_-])tabs-tab(?:$|[\s_-])/i.test(cls)) {
      if (/^new\s+game$/i.test(txt) && isComputedVisible(el, win, visMemo)) {
        const sel = attrOf(el, 'aria-selected');
        const activeTab = sel === 'true' || TAB_ACTIVE_RE.test(cls);
        let hasActiveSiblingTab = false;
        if (!activeTab && sel !== 'false' && el.parentNode) {
          for (const sib of kidsOf(el.parentNode)) {
            if (sib === el) continue;
            const sRole = attrOf(sib, 'role');
            const sCls = classOf(sib);
            if (sRole === 'tab' || /(?:^|[\s_-])tabs-tab(?:$|[\s_-])/i.test(sCls)) {
              if (attrOf(sib, 'aria-selected') === 'true' || TAB_ACTIVE_RE.test(sCls)) {
                hasActiveSiblingTab = true;
                break;
              }
            }
          }
        }
        if (activeTab || (sel !== 'false' && !hasActiveSiblingTab)) {
          sawNewGameTab = true;
          pushCand('setup', el, txt);
        }
      }
    }

    // Buttons & interactive controls (skip bare <a> unless inside setup container or styled as cc-button)
    const isBtn = tag === 'button' || role === 'button' || (tag === 'input' && /^(?:button|submit)$/i.test(attrOf(el, 'type') || '')) ||
      /(?:^|[\s_-])(?:cc-button|btn-primary)(?:$|[\s_-])/i.test(cls) ||
      (tag === 'a' && hasAncestorMatching(el, SETUP_CONTAINER_RE, 4));
    if (isBtn && isComputedVisible(el, win, visMemo)) {
      const rawTxt = tag === 'input' ? (attrOf(el, 'value') || '') : txt;
      const aria = attrOf(el, 'aria-label') || '';
      const title = attrOf(el, 'title') || '';
      const inModal = isInModalOrDialog(el);
      const inPlayback = PLAYBACK_RE.test(cls) || hasAncestorMatching(el, PLAYBACK_RE, 5);

      if (!inModal && (ACTIVE_CTRL_TEXT_RE.test(rawTxt) || ACTIVE_CTRL_ATTR_RE.test(aria) || ACTIVE_CTRL_ATTR_RE.test(title) ||
          ACTIVE_CTRL_ATTR_RE.test(cy) || [aria, title, cy].some((s) => /^(?:draw|undo)$/i.test(s)) || ACTIVE_CTRL_CLASS_RE.test(cls))) {
        activeControls = true;
        pushCand('control', el, rawTxt || aria || title || cy || 'control');
      } else if (POSTGAME_BTN_RE.test(rawTxt) || (inModal && !url.isAnalysis && /^game\s+review$/i.test(rawTxt))) {
        sawPostGameBtn = true;
        pushCand('modal', el, rawTxt);
      } else if (!inPlayback && SETUP_BTN_RE.test(rawTxt)) {
        if (BOT_BTN_RE.test(rawTxt)) sawBotUi = true;
        else sawSetupBtn = true;
        pushCand('setup', el, rawTxt);
      } else if (/^\d+\s*(?:min|\+\s*\d+)$/i.test(rawTxt)) {
        sawTimePresetBtns++;
      }
    }

    // Leaf / label inspection for time-control picker, players, and game status/result text
    if (txt && txt.length <= 160 && !isAdOrChat(el, true)) {
      if (TIME_LABEL_RE.test(txt) && isComputedVisible(el, win, visMemo)) {
        sawTimePicker = true;
        pushCand('setup', el, txt);
      }
      if (kids.length <= 2 && /^(?:bullet|blitz|rapid)$/i.test(txt) && isComputedVisible(el, win, visMemo)) {
        sawTimeCategory++;
      }
      if ((/^opponent$/i.test(txt) || /^player$/i.test(txt)) &&
          (!kids.length || /(?:user-username|player-tagline|user-tagline|player-name)/i.test(cls) || /user|player/i.test(dte + ' ' + cy)) &&
          isComputedVisible(el, win, visMemo)) {
        if (/^opponent$/i.test(txt)) { sawOpponent = true; pushCand('player', el, 'Opponent'); }
        else { sawPlayer = true; pushCand('player', el, 'Player'); }
      }
      if (!url.isAnalysis && (STATUS_RESULT_RE.test(cls) || STATUS_RESULT_RE.test(cy) || isInModalOrDialog(el))) {
        if ((RESULT_PHRASE_RE.test(txt) || RESULT_SCORE_RE.test(txt)) && isComputedVisible(el, win, visMemo)) {
          sawResultText = true;
          pushCand('modal', el, txt);
        }
      }
    }

    // Push children in reverse for document-order DFS
    for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
  }

  if (moveListResult && !url.isAnalysis) sawResultText = true;
  if (sawTimeCategory >= 2 || sawTimePresetBtns >= 2 || (sawTimeCategory >= 1 && sawTimePresetBtns >= 1)) sawTimePicker = true;

  // 3. Running clock (active class OR changing time values across evaluations)
  const readOnlyClock = !!opts.readOnlyClock;
  const ce = getClockEntry(doc, opts.clockState, readOnlyClock);
  const clockSig = clockTimes.join('|');
  const tNow = now();
  let clockChanging = false;
  const rawNegativeUi = sawNewGameContainer || sawNewGameTab || sawSetupBtn || sawTimePicker || sawGameOverModal || sawPostGameBtn || sawResultText || sawBotUi;
  if (ce) {
    if (readOnlyClock) {
      if (!rawNegativeUi && !url.lobbyUrl && clockSig) {
        if ((ce.lastSig && ce.lastSig !== clockSig && !opts.disabled) ||
            (ce.lastChangedAt != null && (tNow - ce.lastChangedAt) <= 5000)) {
          clockChanging = true;
        }
      }
    } else if (rawNegativeUi || url.lobbyUrl) {
      ce.lastChangedAt = null;
      ce.lastSig = clockSig || null;
    } else if (clockSig) {
      if (ce.lastSig && ce.lastSig !== clockSig) ce.lastChangedAt = tNow;
      ce.lastSig = clockSig;
      if (ce.lastChangedAt != null && (tNow - ce.lastChangedAt) <= 5000) clockChanging = true;
    }
  }
  const runningClock = clockClassActive || clockChanging;

  // 4. Aggregate negative & positive signals
  const lobbyPlayers = sawOpponent && sawPlayer && (rawNegativeUi || (!activeControls && !hasMoves && !runningClock));
  const lobbyUi = sawNewGameContainer || sawNewGameTab || sawSetupBtn || sawTimePicker || lobbyPlayers || (!url.computerUrl && sawBotUi);
  const gameOver = sawGameOverModal || sawPostGameBtn || sawResultText;
  const computerHasProgress = activeControls || hasMoves || runningClock || activeGameMarker;
  const computerStart = url.computerUrl && (sawBotUi || lobbyUi || !computerHasProgress);

  const reasons = [];
  if (url.lobbyUrl) reasons.push('neg:lobby-url');
  if (sawNewGameContainer || sawNewGameTab || sawSetupBtn) reasons.push('neg:lobby-setup-ui');
  if (sawTimePicker) reasons.push('neg:time-control-picker');
  if (lobbyPlayers) reasons.push('neg:lobby-players');
  if (sawBotUi && !url.computerUrl) reasons.push('neg:bot-selection-ui');
  if (computerStart) reasons.push(sawBotUi || lobbyUi ? 'neg:computer-start-ui' : 'neg:computer-no-active-game');
  if (gameOver) reasons.push('neg:game-over');

  if (url.urlActive) reasons.push('pos:url-active');
  if (url.computerUrl && !computerStart && computerHasProgress) reasons.push('pos:computer-active');
  if (activeControls) reasons.push('pos:active-controls');
  if (hasMoves) reasons.push('pos:moves-present');
  if (runningClock) reasons.push('pos:running-clock');
  if (activeGameMarker) reasons.push('pos:active-marker');

  const hasNegative = url.lobbyUrl || lobbyUi || computerStart || gameOver;
  const hasPositive = url.urlActive || activeControls || hasMoves || runningClock || (url.computerUrl && activeGameMarker);
  if (!hasNegative && !hasPositive) reasons.push('neg:no-active-signals');

  const active = !hasNegative && hasPositive;

  return {
    pathname,
    active,
    reasons,
    signals: {
      lobbyUrl: url.lobbyUrl,
      lobbyUi,
      computerStart,
      gameOver,
      urlActive: url.urlActive,
      activeControls,
      hasMoves,
      runningClock,
    },
    board: boardInfo,
    candidates,
  };
}

/** Log `[ChessMate] game-active: <bool> reasons=[...]` when decision or reasons change. */
export function logGameState(doc, evalResult, opts = {}) {
  if (!evalResult || opts.silent) return;
  const log = typeof opts.log === 'function' ? opts.log : (...a) => console.debug(...a);
  const sig = `${evalResult.active}|${evalResult.reasons.join(',')}`;
  const store = opts.logCache || logStore;
  if (doc && typeof doc === 'object' && typeof store?.get === 'function') {
    if (store.get(doc) === sig) return;
    store.set(doc, sig);
  }
  try {
    log(`[ChessMate] game-active: ${evalResult.active} reasons=[${evalResult.reasons.join(', ')}]`);
  } catch { /* ignore */ }
}

/** Deterministic boolean gate: evaluates state, logs transition/change at debug level, returns boolean. */
export function isGameActive(doc, location = globalThis.location, opts = {}) {
  const res = evaluateGameState(doc, location, opts);
  logGameState(doc, res, opts);
  return res.active;
}

/** Build non-sensitive diagnostics payload for `window.__chessmateDiag()` (side-effect-free on clockStore). */
export function formatDiagnostics(doc, location = globalThis.location, opts = {}) {
  const res = evaluateGameState(doc, location, { ...opts, silent: true, readOnlyClock: true });
  const extraReasons = opts.disabled ? [...res.reasons, 'neg:watchdog-disabled'] : res.reasons;
  return {
    pathname: res.pathname,
    active: opts.disabled ? false : res.active,
    reasons: extraReasons,
    signals: { ...res.signals },
    board: { ...res.board },
    candidates: res.candidates.map((c) => ({ tag: c.tag, className: c.className, label: c.label })),
  };
}
