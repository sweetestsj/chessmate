// Internationalization (i18n) for ChessMate (issue #46): English (default) & Korean (한국어).
// Zero imports from other src/*.js modules so the import DAG remains acyclic.

export const LANG_KEY = 'chessmate.lang';
export const DEFAULT_LANG = 'en';

export const LANGUAGES = Object.freeze({
  en: Object.freeze({ id: 'en', label: 'EN', name: 'English' }),
  ko: Object.freeze({ id: 'ko', label: '한국어', name: '한국어' }),
});

/** Prototype-safe language normalizer. Unknown / non-string / prototype keys fall back to DEFAULT_LANG ('en'). */
export function normalizeLang(v) {
  return typeof v === 'string' && Object.hasOwn(LANGUAGES, v) ? v : DEFAULT_LANG;
}

export function langList() {
  return Object.values(LANGUAGES).map(({ id, label, name }) => ({ id, label, name }));
}

const defaultStorage = () => globalThis.chrome?.storage?.local;

export async function loadLang(storage = defaultStorage()) {
  try {
    return normalizeLang(storage ? (await storage.get(LANG_KEY))?.[LANG_KEY] : null);
  } catch {
    return DEFAULT_LANG;
  }
}

export async function saveLang(lang, storage = defaultStorage()) {
  const l = normalizeLang(lang);
  if (!storage) return l;
  try {
    await storage.set({ [LANG_KEY]: l });
  } catch { /* ignore: language still applies for this session */ }
  return l;
}

/** Korean postposition (조사) selector: checks Hangul jongseong (받침) on the last Hangul syllable. */
export function josa(word, pair = '을/를') {
  let s = '';
  try {
    if (word != null && typeof word !== 'symbol') s = String(word).trim();
  } catch { s = ''; }
  const p = typeof pair === 'string' && pair.includes('/') ? pair : '을/를';
  const [withBatchim, withoutBatchim] = p.split('/');
  if (!s) return withoutBatchim || '';
  const code = s.charCodeAt(s.length - 1);
  if (code >= 0xAC00 && code <= 0xD7A3) {
    const jong = (code - 0xAC00) % 28;
    if (p === '으로/로') return jong === 0 || jong === 8 ? '로' : '으로';
    return jong === 0 ? (withoutBatchim || '') : (withBatchim || '');
  }
  return withoutBatchim || '';
}

const PIECE_KEYS = Object.freeze({
  p: 'pawn', pawn: 'pawn',
  n: 'knight', knight: 'knight',
  b: 'bishop', bishop: 'bishop',
  r: 'rook', rook: 'rook',
  q: 'queen', queen: 'queen',
  k: 'king', king: 'king',
});

const PIECE_NAMES_I18N = Object.freeze({
  en: Object.freeze({ king: 'king', queen: 'queen', rook: 'rook', bishop: 'bishop', knight: 'knight', pawn: 'pawn' }),
  ko: Object.freeze({ king: '킹', queen: '퀸', rook: '룩', bishop: '비숍', knight: '나이트', pawn: '폰' }),
});

/** Localized piece name ('king'->'킹', 'queen'->'퀸', 'rook'->'룩', 'bishop'->'비숍', 'knight'->'나이트', 'pawn'->'폰'). */
export function pieceName(piece, lang = DEFAULT_LANG) {
  if (typeof piece !== 'string') return '';
  const norm = piece.trim().toLowerCase();
  const key = Object.hasOwn(PIECE_KEYS, norm) ? PIECE_KEYS[norm] : null;
  if (!key) return piece;
  const l = normalizeLang(lang);
  return PIECE_NAMES_I18N[l][key];
}

const DICT = Object.freeze({
  en: Object.freeze({
    // Panel chrome & status
    'panel.title': 'ChessMate',
    'panel.ready': 'Ready',
    'panel.waiting': 'Waiting for opponent…',
    'panel.coachingLabel': 'Coaching',
    'panel.disabled': 'Disabled',
    'panel.pointCoaching': 'Point coaching',
    'panel.pointHintBtn': 'Hint next move',
    'panel.pointHintLoading': 'Analyzing…',
    'panel.postGameRecording': 'Post-game · Recording',
    'panel.postGameReady': 'Post-game · Ready',
    'panel.postGameTag': 'Post-game',
    'panel.selfPlayRecording': 'Self-play · Recording',
    'panel.selfPlayReady': 'Self-play · Ready',
    'panel.selfPlayTag': 'Self-play',
    'panel.thinking': 'Thinking…',
    'panel.why': 'Why',
    'panel.modeLabel': 'Play mode',
    'panel.foldControls': 'Hide extra controls',
    'panel.unfoldControls': 'Show extra controls',
    'panel.expandAria': 'Expand ChessMate panel',
    'panel.collapseAria': 'Collapse ChessMate panel',
    'panel.langAria': 'Toggle language (EN / 한국어)',
    'panel.langTitle': 'Switch language: English / 한국어',
    'panel.dragTitle': 'Drag to move · Double-click to reset position',
    'panel.liveWarning': 'Live game vs a person: engine help violates chess.com fair-play policy',
    'evalbar.aria': 'Position evaluation bar',

    // Source line
    'source.book': 'Source: Opening Book',
    'source.llm': 'Source: AI',
    'source.engine': 'Source: Engine',
    'source.noKeyPrefix': 'Source: Engine · no API key · ',
    'source.noKeyLink': 'add an API key in options',
    'source.aiErrorPrefix': 'Source: Engine · AI error: {reason} · ',
    'source.checkOptionsLink': 'check options',

    // Callouts & badges
    'threat.badge': 'THREAT',
    'threat.aria': 'Opponent threat',
    'threat.more': ' (+{n} more)',
    'planted.badge': 'PLANTS',
    'planted.aria': 'Planted threat',
    'mate.badge': 'MATE IN {n}',
    'mate.summary': 'Mate in {n}',
    'banner.userLabel': 'Your blunder',
    'banner.oppLabel': 'Opponent blunder',
    'banner.userSoftLabel': 'Your soft blunder',
    'banner.oppSoftLabel': 'Opponent slip',
    'banner.okLabel': 'Move feedback',
    'banner.altGoodLabel': 'Alternative move appraisal',
    'banner.altInaccuracyLabel': 'Alternative move appraisal',
    'banner.userSoft': 'Soft blunder: lost {loss}{better}',
    'banner.userSoftNoLoss': 'Soft blunder{better}',
    'banner.userSoftBetter': ', better was {san}',
    'banner.oppSoftReveal': 'Opponent slipped! Press the edge{san}',
    'banner.oppSoftHidden': 'Opponent slipped! Look for the best reply.',
    'point.userOk': 'Okay move ({san})',
    'point.userOkFallback': 'Okay move',
    'point.oppOk': 'Opponent played okay ({san})',
    'point.oppOkFallback': 'Opponent played okay',
    'alt.good': 'Alternative ({san}): strong choice — on par with {bestSan}!',
    'alt.goodNoBest': 'Alternative ({san}): strong choice!',
    'alt.goodFallback': 'Alternative move: strong choice!',
    'alt.inaccuracy': 'Alternative ({san}): playable, slightly less accurate than {bestSan}.',
    'alt.inaccuracyNoBest': 'Alternative ({san}): playable, slightly inaccurate.',
    'alt.inaccuracyFallback': 'Alternative move: playable, slightly inaccurate.',
    'book.badge': 'Book · {name}',

    // Controls
    'controls.coachingAria': 'Coaching mode',
    'controls.vibeAria': 'Suggestion vibe',
    'controls.openingLabel': 'Opening',
    'controls.openingAria': 'Opening pattern',
    'controls.openingGroupWhite': 'White',
    'controls.openingGroupBlack': 'Black',
    'controls.hintLabel': 'Hint',
    'controls.hintAria': 'Hint level',
    'controls.selfPlayLabel': "I'll play myself",
    'controls.selfPlayOn': 'Self-play ON',
    'controls.selfPlayOff': 'Off',
    'controls.selfPlayTitle': "I'll play myself (Feedback Mode): zero live help during the game, post-game review & perceived rating after",

    // Coaching modes
    'coaching.full.label': 'Full overlay',
    'coaching.full.title': 'Full guidance for every move (arrows, Why, threats, hints)',
    'coaching.point.label': 'Point coaching',
    'coaching.point.title': 'Play independently with per-move feedback',
    'coaching.post_game.label': 'Post-game feedback',
    'coaching.post_game.title': 'Zero live help during play; post-game review & perceived rating after',
    'coaching.disabled.label': 'Disabled',
    'coaching.disabled.title': 'Completely off (zero engine, zero overlays, zero LLM, zero recap)',

    // Vibes
    'mode.orthodox.label': 'Orthodox',
    'mode.orthodox.title': 'Classical: the engine’s top move',
    'mode.defensive.label': 'Defensive',
    'mode.defensive.title': 'Solid king safety and prophylaxis: castling, saving pieces, safe development, centre control, and sound simplification',
    'mode.aggressive.label': 'Aggressive',
    'mode.aggressive.title': 'Attacking and forcing: checks, captures, threats, and forward pressure',
    'mode.chaotic.label': 'Chaotic',
    'mode.chaotic.title': 'Maximum tactical chaos: concurrent threats, forks, pins, checks, and sharp tension while staying sound',
    'mode.gimmicky.label': 'Gimmicky',
    'mode.gimmicky.title': 'Unusual but still sound: an offbeat move close to the best',
    'mode.dominate.label': 'Dominate',
    'mode.dominate.title': 'Maximize material advantage: promote pawns to Queens and widen the point differential',
    'mode.fb.noAlternatives': 'No alternatives analysed — showing the best move.',
    'mode.fb.forcedMate': 'Forced mate in the position — showing the best move.',
    'mode.fb.singleMove': 'Only one legal move here — showing the best move.',
    'mode.fb.singleReasonable': 'Only one reasonable move here — showing the best move.',
    'mode.fb.defensive': 'No sound defensive alternative here — showing the best move.',
    'mode.fb.aggressive': 'No sound aggressive alternative here — showing the best move.',
    'mode.fb.chaotic': 'No sound chaotic alternative here — showing the best move.',
    'mode.fb.gimmicky': 'No sound offbeat alternative here — showing the best move.',
    'mode.fb.dominate': 'No sound dominating alternative here — showing the best move.',
    'mode.fb.unavailable': 'Mode unavailable — showing the best move.',

    // Hint Ladder
    'hint.piece.label': 'Piece',
    'hint.piece.title': 'Step 1: Highlight only the piece to move (no destination or explanation)',
    'hint.principle.label': 'Idea',
    'hint.principle.title': 'Step 2: Show only the spoiler-free chess idea (no square or arrow)',
    'hint.full.label': 'Arrow',
    'hint.full.title': 'Step 3: Full move arrow, SAN notation, and explanation',
    'hint.ideaHeading': 'Hint · Idea',
    'hint.castle': 'Castle',
    'hint.moveGeneric': 'Move this piece',
    'hint.genericPrinciple': 'Claim active squares with your pieces while keeping your king well protected.',

    // Openings
    'opening.any.label': 'Any (Engine)',
    'opening.any.title': 'Let the engine and active Vibe choose every move',
    'opening.italian.label': 'Italian Game',
    'opening.italian.title': '1. e4 e5 2. Nf3 Nc6 3. Bc4 — classic central control and quick kingside play',
    'opening.queens-gambit.label': "Queen's Gambit",
    'opening.queens-gambit.title': "1. d4 d5 2. c4 — challenge Black's centre from the queenside flank",
    'opening.london.label': 'London System',
    'opening.london.title': '1. d4 and 2. Bf4 — sturdy, universal pawn pyramid setup',
    'opening.kings-gambit.label': "King's Gambit",
    'opening.kings-gambit.title': '1. e4 e5 2. f4 — sacrifice a flank pawn for a fierce kingside attack',
    'opening.fried-liver.label': 'Fried Liver / Knight Attack',
    'opening.fried-liver.title': '1. e4 e5 2. Nf3 Nc6 3. Bc4 Nf6 4. Ng5 — tactical strike on f7',
    'opening.ruy-lopez.label': 'Ruy Lopez',
    'opening.ruy-lopez.title': '1. e4 e5 2. Nf3 Nc6 3. Bb5 — pressure the c6 knight and central e5 pawn',
    'opening.vienna.label': 'Vienna Game',
    'opening.vienna.title': '1. e4 e5 2. Nc3 — flexible development keeping a sharp f4 break ready',
    'opening.english.label': 'English Opening',
    'opening.english.title': '1. c4 — clamp down on d5 from the flank for rich positional play',
    'opening.sicilian.label': 'Sicilian Defense',
    'opening.sicilian.title': '1. e4 c5 — fight for d4 asymmetrically with dynamic queenside counterplay',
    'opening.caro-kann.label': 'Caro-Kann Defense',
    'opening.caro-kann.title': '1. e4 c6 2. d4 d5 — rock-solid centre with a free light-squared bishop',
    'opening.french.label': 'French Defense',
    'opening.french.title': '1. e4 e6 2. d4 d5 — counterattack White’s pawn chain with c5',
    'opening.kings-indian.label': "King's Indian Defense",
    'opening.kings-indian.title': '1. d4 Nf6 2. c4 g6 3. Nc3 Bg7 — hypermodern fianchetto and kingside counterattack',
    'opening.petrov.label': 'Petrov / Stafford',
    'opening.petrov.title': '1. e4 e5 2. Nf3 Nf6 — active counterattack (with Stafford Gambit lines)',
    'opening.scandinavian.label': 'Scandinavian Defense',
    'opening.scandinavian.title': '1. e4 d5 — strike White’s centre immediately on move one',

    // Post-game recap & feedback
    'recap.title': 'POST-GAME RECAP',
    'recap.feedbackTitle': 'POST-GAME FEEDBACK',
    'recap.aria': 'Post-game recap',
    'recap.dismissAria': 'Dismiss post-game recap',
    'recap.dismissTitle': 'Dismiss',
    'recap.analyzing': 'Analyzing game…',
    'recap.analyzingProgress': 'Analyzing game… ({completed}/{total})',
    'recap.cleanEmpty': 'Clean game — no major turning points.',
    'recap.badge.blunder': 'BLUNDER',
    'recap.badge.missed': 'MISSED',
    'recap.badge.best': 'BEST',
    'recap.review': 'Review',
    'recap.reviewTitle': 'Open position on Chess.com Analysis Board',
    'recap.copyFen': 'Copy FEN',
    'recap.copyFenTitle': 'Copy FEN to clipboard',
    'recap.copied': 'Copied!',

    // Fair-play & watchdog notices
    'fairplay.title': 'Fair-play reminder',
    'fairplay.text': "Chess.com's fair-play policy prohibits using engine or AI help in rated games, and accounts that do can be closed. Use ChessMate to learn: on unrated/practice games, puzzles and game review. Do not use it to cheat.",
    'fairplay.learning': "Learning mode: use the engine and AI explanations to understand why a move is good, then try to find the ideas yourself. They're a study aid, not a way to win games you didn't earn.",
    'fairplay.dismiss': 'I understand',
    'notice.paused': 'ChessMate paused on this tab: it was slowing the page down ({why}). Reload the page to try again.',

    // Options page
    'options.heading': 'ChessMate settings',
    'options.langLabel': 'Language',
    'options.intro': 'Instant engine-backed explanations are used by default and shown immediately with every suggested move. Optionally enable AI (LLM) explanations below (slower, requires your own API key). Keys are stored locally in this browser only.',
    'options.useAi': 'Use AI (LLM) for explanations (optional — slower, requires API key). Instant engine explanations still appear immediately while AI loads.',
    'options.provider': 'Provider',
    'options.providerOpenai': 'OpenAI-compatible',
    'options.providerAnthropic': 'Anthropic',
    'options.providerGemini': 'Google Gemini',
    'options.endpoint': 'Custom endpoint (optional; https only, or http://localhost)',
    'options.endpointPlaceholder': 'leave empty for the provider default',
    'options.model': 'Model (optional; blank = provider default, Gemini: gemini-flash-lite-latest. If you get "model no longer available", type e.g. gemini-3.8-flash)',
    'options.apiKey': 'API key',
    'options.blunderAlerts': "Blunder alerts: flag your blunders (red ?? / amber ?) and your opponent's blunders (green ! / teal ?!) on the board and in the panel. Uses a little extra engine time. Applies immediately.",
    'options.threatAlerts': 'Opponent threat alerts: highlight mate-in-1 threats, forks, and hanging or attacked pieces with dashed red arrows and a panel callout. Instant (zero engine time). Applies immediately.',
    'options.threatPlanner': 'Threat planner (show planted future threats): visualize follow-up mate threats, forks, and attacked pieces of the suggested move with dashed violet arrows and a panel note. Instant (zero engine time). Applies immediately.',
    'options.evalBar': "Show eval bar: display a thin vertical evaluation bar beside the board using Stockfish's cached evaluation (zero extra engine time). Applies immediately.",
    'options.feedbackMode': '"I\'ll play myself" (Feedback Mode): zero live suggestions, arrows, threats, blunder marks, or live warnings during play; analyzes the completed game after game over with perceived rating & takeaway. Applies immediately.',
    'options.coachingModeLabel': 'Coaching mode',
    'options.coachingModeDesc': 'Full overlay (live guidance per move), Point coaching (play independently with per-move feedback), Post-game feedback (zero live help, post-game analysis & rating), or Disabled (completely off). Applies immediately.',
    'options.liveWarning': 'Show live-game fair-play warning in widget: display the red policy reminder inside the ChessMate panel during live games against a person. Applies immediately.',
    'options.save': 'Save',
    'options.saved': 'Saved.',
    'options.notSaved': 'Not saved: fix the highlighted fields.',
    'options.storageError': 'Could not save settings (storage unavailable).',
    'options.permDenied': 'Saved, but permission for the custom endpoint was denied, so AI calls to it will fail. Save again to re-request.',
    'options.langChanged': 'Language: {name}.',
    'options.blunderOn': 'Blunder alerts on.',
    'options.blunderOff': 'Blunder alerts off.',
    'options.threatOn': 'Opponent threat alerts on.',
    'options.threatOff': 'Opponent threat alerts off.',
    'options.plannerOn': 'Threat planner on.',
    'options.plannerOff': 'Threat planner off.',
    'options.evalBarOn': 'Eval bar on.',
    'options.evalBarOff': 'Eval bar off.',
    'options.feedbackOn': 'Self-play feedback mode on.',
    'options.feedbackOff': 'Self-play feedback mode off.',
    'options.coachingChanged': 'Coaching mode: {name}.',
    'options.liveWarningOn': 'Live-game fair-play warning in widget on.',
    'options.liveWarningOff': 'Live-game fair-play warning in widget off.',
    'options.errProvider': 'Choose a provider.',
    'options.errEndpoint': 'Endpoint must be a valid https:// URL (http:// is allowed only for localhost).',
    'options.errModel': 'Model name must not contain spaces.',
    'options.errApiKey': 'API key must not contain spaces or line breaks.',
    'options.warnNoKey': 'AI explanations enabled without an API key: ChessMate will use instant engine explanations until you add a key.',
  }),

  ko: Object.freeze({
    // Panel chrome & status
    'panel.title': 'ChessMate',
    'panel.ready': '준비됨',
    'panel.waiting': '상대 수 대기 중…',
    'panel.coachingLabel': '코칭 모드',
    'panel.disabled': '꺼짐',
    'panel.pointCoaching': '포인트 코칭',
    'panel.pointHintBtn': '다음 수 힌트',
    'panel.pointHintLoading': '분석 중…',
    'panel.postGameRecording': '경기 후 피드백 · 기록 중',
    'panel.postGameReady': '경기 후 피드백 · 준비됨',
    'panel.postGameTag': '경기 후 피드백',
    'panel.selfPlayRecording': '혼자 두기 · 기록 중',
    'panel.selfPlayReady': '혼자 두기 · 준비됨',
    'panel.selfPlayTag': '혼자 두기',
    'panel.thinking': '수 분석 중…',
    'panel.why': '이유',
    'panel.modeLabel': '플레이 모드',
    'panel.foldControls': '추가 설정 접기',
    'panel.unfoldControls': '추가 설정 펼치기',
    'panel.expandAria': 'ChessMate 패널 펼치기',
    'panel.collapseAria': 'ChessMate 패널 접기',
    'panel.langAria': '언어 전환 (EN / 한국어)',
    'panel.langTitle': '언어 전환: English / 한국어',
    'panel.dragTitle': '드래그하여 이동 · 더블클릭하여 위치 초기화',
    'panel.liveWarning': '사람과의 실시간 대국: 엔진 도움은 chess.com 페어플레이 규정에 위배됩니다',
    'evalbar.aria': '형세 평가 막대',

    // Source line
    'source.book': '출처: 오프닝 북',
    'source.llm': '출처: AI',
    'source.engine': '출처: 엔진',
    'source.noKeyPrefix': '출처: 엔진 · API 키 없음 · ',
    'source.noKeyLink': '옵션에서 API 키 추가',
    'source.aiErrorPrefix': '출처: 엔진 · AI 오류: {reason} · ',
    'source.checkOptionsLink': '옵션 확인',

    // Callouts & badges
    'threat.badge': '위협',
    'threat.aria': '상대 위협',
    'threat.more': ' (+{n}개 더)',
    'planted.badge': '노림수',
    'planted.aria': '노림수 위협',
    'mate.badge': '{n}수 메이트',
    'mate.summary': '{n}수 메이트',
    'banner.userLabel': '내 블런더',
    'banner.oppLabel': '상대 블런더',
    'banner.userSoftLabel': '내 경미한 실수',
    'banner.oppSoftLabel': '상대 경미한 실수',
    'banner.okLabel': '수 피드백',
    'banner.altGoodLabel': '대안 수 평가',
    'banner.altInaccuracyLabel': '대안 수 평가',
    'banner.userSoft': '경미한 실수: {loss} 손실{better}',
    'banner.userSoftNoLoss': '경미한 실수{better}',
    'banner.userSoftBetter': ', 최선수는 {san}',
    'banner.oppSoftReveal': '상대 실수! 이점을 잡으세요{san}',
    'banner.oppSoftHidden': '상대 실수! 최선수를 찾아보세요.',
    'point.userOk': '무난한 수 ({san})',
    'point.userOkFallback': '무난한 수',
    'point.oppOk': '상대 무난한 수 ({san})',
    'point.oppOkFallback': '상대 무난한 수',
    'alt.good': '대안 수 ({san}): 좋은 선택 — {bestSan}에 버금가는 수입니다!',
    'alt.goodNoBest': '대안 수 ({san}): 좋은 선택입니다!',
    'alt.goodFallback': '대안 수: 좋은 선택입니다!',
    'alt.inaccuracy': '대안 수 ({san}): 둘 만한 수이지만 {bestSan}보다 정확도가 약간 떨어집니다.',
    'alt.inaccuracyNoBest': '대안 수 ({san}): 둘 만한 수이지만 정확도가 약간 떨어집니다.',
    'alt.inaccuracyFallback': '대안 수: 둘 만한 수이지만 정확도가 약간 떨어집니다.',
    'book.badge': '북 · {name}',

    // Controls
    'controls.coachingAria': '코칭 모드',
    'controls.vibeAria': '추천 스타일',
    'controls.openingLabel': '오프닝',
    'controls.openingAria': '오프닝 패턴',
    'controls.openingGroupWhite': '백',
    'controls.openingGroupBlack': '흑',
    'controls.hintLabel': '힌트',
    'controls.hintAria': '힌트 단계',
    'controls.selfPlayLabel': '혼자 두기',
    'controls.selfPlayOn': '켜짐',
    'controls.selfPlayOff': '꺼짐',
    'controls.selfPlayTitle': '혼자 두기 (피드백 모드): 대국 중 실시간 도움 없이 진행하고, 경기 후 분석과 예상 레이팅을 제공합니다',

    // Coaching modes
    'coaching.full.label': '전체 오버레이',
    'coaching.full.title': '매 수마다 화살표, 이유 설명, 위협 알림, 힌트를 모두 표시합니다',
    'coaching.point.label': '포인트 코칭',
    'coaching.point.title': '혼자 두면서 매 수마다 간단한 피드백을 받습니다',
    'coaching.post_game.label': '경기 후 피드백',
    'coaching.post_game.title': '대국 중 실시간 도움 없이 진행하고, 경기 후 분석과 예상 레이팅을 제공합니다',
    'coaching.disabled.label': '끄기',
    'coaching.disabled.title': '완전히 끄기 (엔진, 오버레이, AI, 경기 요약 모두 중지)',

    // Vibes
    'mode.orthodox.label': '정석',
    'mode.orthodox.title': '정석: 엔진이 고른 최선의 수',
    'mode.defensive.label': '수비적',
    'mode.defensive.title': '수비적: 캐슬링, 기물 보호, 안전한 전개, 중앙 장악 및 유리할 때 단순화 위주',
    'mode.aggressive.label': '공격적',
    'mode.aggressive.title': '공격적: 체크, 잡기, 위협 및 전진 압박 위주',
    'mode.chaotic.label': '혼돈',
    'mode.chaotic.title': '혼돈: 동시 다발 위협, 포크, 핀, 체크 및 날카로운 긴장으로 상대를 흔듭니다',
    'mode.gimmicky.label': '변칙',
    'mode.gimmicky.title': '변칙: 최선수에 가까운 의외의 건전한 수',
    'mode.dominate.label': '압도',
    'mode.dominate.title': '압도: 기물 차이를 극대화하고 폰을 퀸으로 승진시켜 완승을 노립니다',
    'mode.fb.noAlternatives': '대안 분석이 없어 최선의 수를 표시합니다.',
    'mode.fb.forcedMate': '강제 메이트가 있어 최선의 수를 표시합니다.',
    'mode.fb.singleMove': '합법적인 수가 하나뿐이라 최선의 수를 표시합니다.',
    'mode.fb.singleReasonable': '무난한 수가 하나뿐이라 최선의 수를 표시합니다.',
    'mode.fb.defensive': '적합한 수비 수가 없어 최선의 수를 표시합니다.',
    'mode.fb.aggressive': '안전한 공격 수가 없어 최선의 수를 표시합니다.',
    'mode.fb.chaotic': '건전한 혼돈 수가 없어 최선의 수를 표시합니다.',
    'mode.fb.gimmicky': '건전한 변칙 수가 없어 최선의 수를 표시합니다.',
    'mode.fb.dominate': '적합한 압도 수가 없어 최선의 수를 표시합니다.',
    'mode.fb.unavailable': '해당 스타일을 적용할 수 없어 최선의 수를 표시합니다.',

    // Hint Ladder
    'hint.piece.label': '기물',
    'hint.piece.title': '1단계: 움직일 기물만 표시 (도착 칸·설명 숨김)',
    'hint.principle.label': '아이디어',
    'hint.principle.title': '2단계: 칸·화살표 없이 핵심 아이디어만 표시',
    'hint.full.label': '화살표',
    'hint.full.title': '3단계: 전체 화살표, 기보(SAN), 설명 표시',
    'hint.ideaHeading': '힌트 · 아이디어',
    'hint.castle': '캐슬링하세요',
    'hint.moveGeneric': '이 기물을 움직이세요',
    'hint.genericPrinciple': '킹을 안전하게 지키면서 기물을 유리한 칸에 배치하세요.',

    // Openings
    'opening.any.label': '자동 (엔진)',
    'opening.any.title': '엔진과 선택한 스타일이 모든 수를 결정합니다',
    'opening.italian.label': '이탈리안 게임',
    'opening.italian.title': '1. e4 e5 2. Nf3 Nc6 3. Bc4 — 정통 중앙 장악과 빠른 킹사이드 전개',
    'opening.queens-gambit.label': '퀸스 갬빗',
    'opening.queens-gambit.title': '1. d4 d5 2. c4 — 퀸사이드 측면에서 흑의 중앙을 압박',
    'opening.london.label': '런던 시스템',
    'opening.london.title': '1. d4 & 2. Bf4 — 튼튼하고 범용적인 폰 피라미드 포진',
    'opening.kings-gambit.label': '킹스 갬빗',
    'opening.kings-gambit.title': '1. e4 e5 2. f4 — 측면 폰을 희생해 날카로운 킹사이드 공격 전개',
    'opening.fried-liver.label': '프라이드 리버',
    'opening.fried-liver.title': '1. e4 e5 2. Nf3 Nc6 3. Bc4 Nf6 4. Ng5 — f7 급소를 노리는 전술 공격',
    'opening.ruy-lopez.label': '루이 로페즈',
    'opening.ruy-lopez.title': '1. e4 e5 2. Nf3 Nc6 3. Bb5 — c6 나이트를 압박해 e5 장악력을 흔듦',
    'opening.vienna.label': '비엔나 게임',
    'opening.vienna.title': '1. e4 e5 2. Nc3 — 유연한 전개로 f4 브레이크 기회를 유지',
    'opening.english.label': '잉글리시 오프닝',
    'opening.english.title': '1. c4 — 측면에서 d5를 통제하며 유연한 포지션 플레이 전개',
    'opening.sicilian.label': '시실리안 디펜스',
    'opening.sicilian.title': '1. e4 c5 — 비대칭 구조로 d4를 견제하며 퀸사이드 역습 노림',
    'opening.caro-kann.label': '카로-칸 디펜스',
    'opening.caro-kann.title': '1. e4 c6 2. d4 d5 — 밝은 칸 비숍 길을 열어두는 탄탄한 방어',
    'opening.french.label': '프렌치 디펜스',
    'opening.french.title': '1. e4 e6 2. d4 d5 — c5로 백의 중앙 폰 사슬을 역공',
    'opening.kings-indian.label': '킹스 인디언 디펜스',
    'opening.kings-indian.title': '1. d4 Nf6 2. c4 g6 3. Nc3 Bg7 — 피앙케토 기반의 하이퍼모던 역습',
    'opening.petrov.label': '페트로프 / 스태포드',
    'opening.petrov.title': '1. e4 e5 2. Nf3 Nf6 — e4를 맞공격하는 능동적 방어 (스태포드 갬빗 포함)',
    'opening.scandinavian.label': '스칸디나비안 디펜스',
    'opening.scandinavian.title': '1. e4 d5 — 첫 수부터 백의 중앙을 직접 타격',

    // Post-game recap & feedback
    'recap.title': '경기 요약',
    'recap.feedbackTitle': '경기 피드백',
    'recap.aria': '경기 요약',
    'recap.dismissAria': '경기 요약 닫기',
    'recap.dismissTitle': '닫기',
    'recap.analyzing': '경기 분석 중…',
    'recap.analyzingProgress': '경기 분석 중… ({completed}/{total})',
    'recap.cleanEmpty': '큰 실수 없는 깔끔한 경기였습니다.',
    'recap.badge.blunder': '블런더',
    'recap.badge.missed': '놓침',
    'recap.badge.best': '최선',
    'recap.review': '분석',
    'recap.reviewTitle': 'Chess.com 분석 보드에서 이 국면 열기',
    'recap.copyFen': 'FEN 복사',
    'recap.copyFenTitle': '클립보드에 FEN 복사',
    'recap.copied': '복사됨!',

    // Fair-play & watchdog notices
    'fairplay.title': '페어플레이 안내',
    'fairplay.text': 'chess.com 페어플레이 규정상 레이팅 대국 중 엔진이나 AI 도움 사용은 금지되며 계정이 정지될 수 있습니다. ChessMate는 비레이팅/연습 대국, 퍼즐, 복기 학습용으로만 사용하세요.',
    'fairplay.learning': '학습 모드: 엔진과 AI 설명을 통해 왜 좋은 수인지 이해하고 스스로 아이디어를 찾는 연습을 하세요. 공정한 실력 향상을 위한 학습 도구입니다.',
    'fairplay.dismiss': '이해했습니다',
    'notice.paused': '이 탭에서 페이지 지연({why})으로 ChessMate가 일시 중지되었습니다. 다시 시도하려면 새로고침하세요.',

    // Options page
    'options.heading': 'ChessMate 설정',
    'options.langLabel': '언어 (Language)',
    'options.intro': '기본적으로 엔진 기반 즉각 설명이 모든 추천 수와 함께 바로 표시됩니다. 아래에서 AI(LLM) 설명을 선택적으로 켤 수 있으며(다소 느리며 개인 API 키 필요), 키는 이 브라우저 로컬에만 저장됩니다.',
    'options.useAi': '설명에 AI(LLM) 사용 (선택 사항 — 느림, API 키 필요). AI가 응답하는 동안 엔진 설명이 먼저 표시됩니다.',
    'options.provider': 'AI 제공자',
    'options.providerOpenai': 'OpenAI 호환',
    'options.providerAnthropic': 'Anthropic',
    'options.providerGemini': 'Google Gemini',
    'options.endpoint': '사용자 지정 엔드포인트 (선택; https 또는 http://localhost만 허용)',
    'options.endpointPlaceholder': '비워 두면 제공자 기본값 사용',
    'options.model': '모델 (선택; 빈칸 = 기본값, Gemini: gemini-flash-lite-latest. 오류 시 예: gemini-3.8-flash 입력)',
    'options.apiKey': 'API 키',
    'options.blunderAlerts': '블런더 알림: 내 블런더(빨간 ?? / 주황 ?)와 상대 블런더(초록 ! / 청록 ?!)를 보드와 패널에 표시합니다. 약간의 엔진 시간이 추가되며 즉시 적용됩니다.',
    'options.threatAlerts': '상대 위협 알림: 1수 메이트 위협, 포크, 방어 없는 기물 공격을 빨간 점선 화살표와 패널로 즉시 표시합니다(엔진 부하 0). 즉시 적용됩니다.',
    'options.threatPlanner': '노림수 플래너 (미래 위협 표시): 추천 수가 만드는 후속 메이트, 포크, 기물 공격을 보라색 점선 화살표와 패널로 표시합니다(엔진 부하 0). 즉시 적용됩니다.',
    'options.evalBar': '평가 막대 표시: 이미 캐시된 Stockfish 평가값으로 보드 옆에 얇은 세로 평가 막대를 표시합니다(추가 엔진 부하 0). 즉시 적용됩니다.',
    'options.feedbackMode': '"혼자 두기" (피드백 모드): 대국 중 추천, 화살표, 위협, 블런더 표시 및 경고를 모두 끄고, 경기 종료 후 전체 분석과 예상 레이팅·피드백을 제공합니다. 즉시 적용됩니다.',
    'options.coachingModeLabel': '코칭 모드',
    'options.coachingModeDesc': '전체 오버레이(매 수 실시간 안내), 포인트 코칭(혼자 두며 매 수 피드백), 경기 후 피드백(실시간 도움 없이 경기 후 분석), 또는 끄기(완전 중지) 중 선택합니다. 즉시 적용됩니다.',
    'options.liveWarning': '라이브 게임 시 위젯에 페어플레이 경고 표시: 사람과의 실시간 대국 중 ChessMate 패널에 빨간 페어플레이 경고 문구를 표시합니다. 즉시 적용됩니다.',
    'options.save': '저장',
    'options.saved': '저장되었습니다.',
    'options.notSaved': '저장 실패: 표시된 입력 항목을 확인하세요.',
    'options.storageError': '설정을 저장할 수 없습니다 (스토리지 사용 불가).',
    'options.permDenied': '저장되었지만 사용자 지정 엔드포인트 권한이 거부되어 AI 호출이 실패할 수 있습니다. 다시 저장해 권한을 허용하세요.',
    'options.langChanged': '언어: {name}.',
    'options.blunderOn': '블런더 알림 켜짐.',
    'options.blunderOff': '블런더 알림 꺼짐.',
    'options.threatOn': '상대 위협 알림 켜짐.',
    'options.threatOff': '상대 위협 알림 꺼짐.',
    'options.plannerOn': '노림수 플래너 켜짐.',
    'options.plannerOff': '노림수 플래너 꺼짐.',
    'options.evalBarOn': '평가 막대 켜짐.',
    'options.evalBarOff': '평가 막대 꺼짐.',
    'options.feedbackOn': '혼자 두기 피드백 모드 켜짐.',
    'options.feedbackOff': '혼자 두기 피드백 모드 꺼짐.',
    'options.coachingChanged': '코칭 모드: {name}.',
    'options.liveWarningOn': '위젯 내 라이브 게임 페어플레이 경고 켜짐.',
    'options.liveWarningOff': '위젯 내 라이브 게임 페어플레이 경고 꺼짐.',
    'options.errProvider': 'AI 제공자를 선택하세요.',
    'options.errEndpoint': '엔드포인트는 올바른 https:// URL이어야 합니다 (http://는 localhost만 허용).',
    'options.errModel': '모델 이름에는 공백을 넣을 수 없습니다.',
    'options.errApiKey': 'API 키에는 공백이나 줄바꿈을 넣을 수 없습니다.',
    'options.warnNoKey': 'API 키 없이 AI 설명이 켜져 있어 키를 입력할 때까지 즉각 엔진 설명이 사용됩니다.',
  }),
});

/** Look up translated string by key with `{name}` interpolation and safe English fallback. Never throws or returns undefined. */
export function t(key, vars, lang) {
  let resolvedVars = vars;
  let resolvedLang = lang;
  if (typeof vars === 'string' && lang === undefined) {
    resolvedLang = vars;
    resolvedVars = {};
  }
  const l = normalizeLang(resolvedLang);
  const k = typeof key === 'string' ? key : '';
  const dict = DICT[l];
  const raw = (k && Object.hasOwn(dict, k))
    ? dict[k]
    : ((k && Object.hasOwn(DICT.en, k)) ? DICT.en[k] : k);
  const vObj = resolvedVars && typeof resolvedVars === 'object' ? resolvedVars : null;
  if (!vObj) return raw;
  return raw.replace(/\{(\w+)\}/g, (m, name) => (
    Object.hasOwn(vObj, name) && vObj[name] !== undefined && vObj[name] !== null ? String(vObj[name]) : m
  ));
}

/** Korean translations for all 147 curated opening book plan notes (<= 25 words, <= 180 chars, 1 sentence). */
export const OPENING_NOTES_KO = Object.freeze({
  'Claim the centre and open lines for your bishop toward the Italian setup.': '중앙을 차지하고 이탈리안 전개를 위한 비숍 대각선을 여세요.',
  'Develop your knight with tempo against Black’s central e5 pawn.': '흑의 중앙 e5 폰을 공격하며 템포 있게 나이트를 전개하세요.',
  'Aim your bishop at Black’s vulnerable f7 square and clear space to castle.': '비숍으로 흑의 약점 f7을 겨냥하고 캐슬링 공간을 확보하세요.',
  'Prepare d4 to build a strong central pawn duo against Black’s bishop.': 'd4 전진을 준비해 흑 비숍에 맞서는 강한 중앙 폰을 세우세요.',
  'Fortify e4 solidly so you can finish development before opening the centre.': '중앙을 열기 전에 e4를 단단히 지켜 전개를 마무리하세요.',
  'Seize central space immediately against Black’s passive bishop development.': '흑의 소극적인 비숍 전개에 맞서 즉시 중앙 공간을 장악하세요.',
  'Support a timely d4 push while giving your bishop a safe retreat square.': '적절한 d4 전진을 지원하면서 비숍의 안전한 후퇴 칸을 만드세요.',
  'Target f7 early against the Philidor and keep rapid castling ready.': '필리도어에 맞서 초반부터 f7을 노리며 빠른 캐슬링을 준비하세요.',
  'Win the undefended e5 pawn while keeping active central development.': '활발한 중앙 전개를 유지하면서 무방비인 e5 폰을 잡으세요.',
  'Develop naturally toward the centre while keeping Italian plans ready.': '이탈리안 전개를 유지하면서 중앙을 향해 자연스럽게 기물을 전개하세요.',
  'Stake out central space with your queen’s pawn and control dark squares.': '퀸 폰으로 중앙 공간을 확보하고 어두운 칸을 장악하세요.',
  'Challenge Black’s d5 pawn from the flank to seize central control.': '측면에서 흑의 d5 폰을 압박해 중앙 주도권을 쥐세요.',
  'Increase pressure on d5 while preparing natural kingside development.': '자연스러운 킹사이드 전개를 준비하며 d5 압박을 높이세요.',
  'Pin the f6 knight to undermine Black’s hold on the central d5 square.': 'f6 나이트를 핀으로 묶어 흑의 d5 지배력을 약화시키세요.',
  'Develop cleanly and prevent e5 counterplay against the Slav structure.': '슬라브 구조에 맞서 깔끔하게 전개하며 e5 반격을 막으세요.',
  'Pile pressure onto d5 while keeping your central pawn tension flexible.': '중앙 폰 긴장을 유연하게 유지하며 d5에 압박을 집중하세요.',
  'Stop Black’s e5 break and prepare to win back the c4 pawn cleanly.': '흑의 e5 돌파를 막고 c4 폰을 깔끔하게 회수할 준비를 하세요.',
  'Open the bishop diagonal to recapture c4 immediately and castle fast.': '비숍 대각선을 열어 c4를 바로 되잡고 빠르게 캐슬링하세요.',
  'Trade off the flank pawn immediately to gain an undisputed central majority.': '측면 폰을 즉시 교환해 확실한 중앙 폰 우위를 확보하세요.',
  'Claim queenside space early before Black establishes a pawn in the centre.': '흑이 중앙 폰을 세우기 전에 퀸사이드 공간을 먼저 차지하세요.',
  'Control e4 and stay ready for Queen’s Gambit or Nimzo-Indian setups.': 'e4를 장악하며 퀸스 갬빗이나 님조-인디언 포진을 준비하세요.',
  'Contest the e4 square to build a broad central pawn front.': 'e4 칸을 견제해 넓은 중앙 폰 전선을 구축하세요.',
  'Claim queenside space early and invite transpositions to Queen’s Gambit lines.': '퀸사이드 공간을 먼저 넓혀 퀸스 갬빗 수순으로 전환하세요.',
  'Anchor the centre with d4 to launch a solid, universal London setup.': 'd4로 중앙 중심을 잡고 탄탄한 런던 포진을 시작하세요.',
  'Plant your dark-squared bishop outside the pawn chain on its signature diagonal.': '어두운 칸 비숍을 폰 사슬 밖의 핵심 대각선에 배치하세요.',
  'Support d4 solidly and clear the diagonal for your light-squared bishop.': 'd4를 단단히 받치고 밝은 칸 비숍의 대각선을 여세요.',
  'Control the e5 outpost and prepare smooth kingside castling.': 'e5 요충지를 장악하고 안정적인 킹사이드 캐슬링을 준비하세요.',
  'Complete the rock-solid London pawn pyramid to absorb queenside pressure.': '퀸사이드 압박을 버티는 견고한 런던 폰 피라미드를 완성하세요.',
  'Defend d4 securely and open lines for your kingside pieces.': 'd4를 안전하게 지키고 킹사이드 기물들의 전개 길을 여세요.',
  'Reinforce the central d4 anchor before developing your knights and light bishop.': '나이트와 밝은 비숍을 전개하기 전에 중앙 d4를 보강하세요.',
  'Deploy the dark-squared bishop before locking in your e3 pawn chain.': 'e3 폰 사슬을 닫기 전에 어두운 칸 비숍을 먼저 내보내세요.',
  'Build a sturdy central triangle to blunt Black’s fianchettoed bishop.': '견고한 중앙 삼각 구조를 세워 흑의 피앙케토 비숍을 막으세요.',
  'Support d4 calmly while keeping control over the key e5 square.': '주요 e5 칸을 통제하면서 차분하게 d4를 지원하세요.',
  'Hold the d4 anchor steady before supporting it further with c3.': 'c3로 보강하기 전에 중앙 d4 거점을 안정적으로 지키세요.',
  'Activate your c1 bishop outside the pawn chain before pushing e3.': 'e3를 밀기 전에 c1 비숍을 폰 사슬 밖으로 전개하세요.',
  'Develop the bishop outside the pawn chain against Black’s Slav-style setup.': '흑의 슬라브식 포진에 맞서 비숍을 폰 사슬 밖으로 전개하세요.',
  'Support d4 with c3 so cxd4 keeps a central pawn and leaves f4 open.': 'c3로 d4를 받쳐 cxd4 이후에도 중앙 폰과 f4 칸을 유지하세요.',
  'Plant your dark-squared bishop on f4 outside the pawn chain.': '어두운 칸 비숍을 폰 사슬 밖 f4 칸에 탄탄히 배치하세요.',
  'Develop the bishop actively to f4 toward your standard London structure.': '표준 런던 포진에 맞춰 비숍을 f4로 활발히 전개하세요.',
  'Plant the dark-squared bishop on f4 before closing the chain with e3.': 'e3로 폰 사슬을 닫기 전에 어두운 칸 비숍을 f4에 두세요.',
  'Recapture with the c-pawn to preserve your central d4 anchor and open c-file.': 'c폰으로 되잡아 중앙 d4 거점을 지키고 c열을 여세요.',
  'Open central lines immediately to set up the aggressive King’s Gambit.': '즉시 중앙 라인을 열어 공격적인 킹스 갬빗을 준비하세요.',
  'Offer the f4 pawn to deflect Black’s centre and pry open the f-file.': 'f4 폰을 내주어 흑의 중앙을 흔들고 f열을 열어젖히세요.',
  'Develop with tempo to stop Qh4+ and target the advanced f4 pawn.': '템포 있게 전개해 Qh4+를 막고 전진한 f4 폰을 노리세요.',
  'Aim straight at Black’s vulnerable f7 pawn for a rapid kingside assault.': '흑의 취약한 f7 폰을 곧장 겨냥해 빠른 킹사이드 공격을 펼치세요.',
  'Clear the centre so your pieces can seize active open files.': '기물들이 열린 파일을 장악할 수 있도록 중앙을 정리하세요.',
  'Drive Black’s knight away immediately and grab attacking space.': '흑 나이트를 즉시 몰아내고 공격 공간을 넓히세요.',
  'Open the e-file immediately against the Falkbeer Countergambit.': '팔크베어 카운터갬빗에 맞서 즉시 e열을 여세요.',
  'Develop naturally to fight for the centre and cover early queen checks.': '자연스럽게 전개해 중앙을 다투고 초반 퀸 체크를 막으세요.',
  'Develop the knight and guard against early queen checks on h4.': '나이트를 전개하고 h4로 오는 초반 퀸 체크를 방어하세요.',
  'Open the e-file and bishop diagonal to hunt Black’s f7 square.': '흑의 f7을 노리기 위해 e열과 비숍 대각선을 여세요.',
  'Attack e5 immediately while steering toward the sharp Knight Attack.': '날카로운 나이트 어택으로 이어가며 즉시 e5를 공격하세요.',
  'Target f7 directly to invite Black’s knight to f6.': 'f7을 직접 압박해 흑 나이트의 f6 응수를 유도하세요.',
  'Double-attack f7 right away with knight and bishop to spark tactics.': '나이트와 비숍으로 f7을 이중 공격해 전술적 기회를 만드세요.',
  'Break open the centre toward f7 before Black finishes consolidating.': '흑이 수비를 굳히기 전에 f7을 향해 중앙을 돌파하세요.',
  'Sacrifice the knight on f7 to drag Black’s king into the crossfire.': 'f7에 나이트를 희생해 흑 킹을 위험한 중앙으로 끌어내세요.',
  'Deliver check to disrupt Black’s coordination while holding the extra pawn.': '추가 폰을 지키면서 체크로 흑의 기물 조화를 무너뜨리세요.',
  'Capture f7 with check to strip Black’s castling rights cleanly.': '체크와 함께 f7을 잡아 흑의 캐슬링 권리를 빼앗으세요.',
  'Attack the centre with development while keeping Knight Attack lines open.': '나이트 어택 경로를 열어둔 채 전개하며 중앙을 압박하세요.',
  'Claim central space and open the diagonal for the Spanish bishop.': '중앙 공간을 확보하고 스패니시 비숍의 대각선을 여세요.',
  'Attack Black’s e5 pawn while developing your kingside knight.': '킹사이드 나이트를 전개하며 흑의 e5 폰을 공격하세요.',
  'Pressure the c6 defender to challenge Black’s grip on e5.': 'e5를 지키는 c6 나이트를 압박해 흑의 중앙 지배를 흔드세요.',
  'Keep your Spanish bishop active along the dangerous a4-e8 diagonal.': '위협적인 a4-e8 대각선에 스패니시 비숍을 활발히 유지하세요.',
  'Castle safely and prepare Re1 to fortify the e4 centre.': '안전하게 캐슬링하고 Re1로 중앙 e4를 보강할 준비를 하세요.',
  'Castle quickly against the Berlin Defense and prepare Re1.': '베를린 디펜스에 맞서 빠르게 캐슬링하고 Re1을 준비하세요.',
  'Open central lines immediately against Black’s cramped Steinitz setup.': '좁은 슈타이니츠 포진을 상대로 즉시 중앙 라인을 여세요.',
  'Prepare d4 with tempo against Black’s exposed bishop on c5.': 'c5에 노출된 흑 비숍을 상대로 템포 있게 d4를 준비하세요.',
  'Develop cleanly toward the centre so Ruy Lopez lines remain ready.': '루이 로페즈 수순을 유지하며 중앙을 향해 깔끔하게 전개하세요.',
  'Control central squares and keep the f-pawn free for an early Vienna attack.': '중앙 칸을 장악하고 초반 비엔나 공격을 위해 f폰을 열어두세요.',
  'Guard e4 flexibly with your knight while preparing a timely f4 break.': '나이트로 e4를 유연하게 지키며 적절한 f4 돌파를 준비하세요.',
  'Launch the Vienna Gambit to undermine Black’s central pawn immediately.': '비엔나 갬빗을 펼쳐 흑의 중앙 폰을 즉시 무너뜨리세요.',
  'Open the f-file and attack Black’s central knight with tempo.': 'f열을 열고 템포 있게 흑의 중앙 나이트를 공격하세요.',
  'Push e5 to chase Black’s knight backward and seize central space.': 'e5를 전진해 흑 나이트를 몰아내고 중앙 공간을 차지하세요.',
  'Aim the bishop at f7 while saving f4 for a kingside storm.': '킹사이드 공격을 위해 f4를 아껴두고 비숍으로 f7을 겨냥하세요.',
  'Consolidate e4 solidly before launching f4 or developing the dark bishop.': 'f4를 밀거나 어두운 비숍을 전개하기 전에 e4를 먼저 굳히세요.',
  'Develop actively to cover h4 and prepare a strong d4 central strike.': 'h4를 막고 강력한 d4 중앙 타격을 준비하며 적극 전개하세요.',
  'Clamp down on the d5 square from the flank for a flexible English setup.': '측면에서 d5를 통제하며 유연한 잉글리시 포진을 구축하세요.',
  'Reinforce d5 with your knight and prepare a kingside fianchetto.': '나이트로 d5 지배력을 강화하고 킹사이드 피앙케토를 준비하세요.',
  'Contest e5 and d4 actively while keeping castling ready.': '캐슬링을 준비하면서 e5와 d4를 활발히 견제하세요.',
  'Prepare to fianchetto your bishop onto the powerful h1-a8 diagonal.': '강력한 h1-a8 대각선에 비숍을 피앙케토할 준비를 하세요.',
  'Tighten your grip on d5 in the Symmetrical English.': '대칭 잉글리시에서 d5 칸에 대한 장악력을 더욱 높이세요.',
  'Aim your light-squared bishop straight down the long diagonal toward d5.': '밝은 칸 비숍을 d5를 향한 긴 대각선에 곧장 배치하세요.',
  'Develop cleanly and maintain flexible control over the d4 break.': '깔끔하게 전개하며 d4 돌파 여부를 유연하게 유지하세요.',
  'Control d5 and keep options open to expand centrally with e4 or d4.': 'd5를 통제하면서 e4나 d4로 중앙 확장 기회를 열어두세요.',
  'Claim a broad central footprint against Black’s restrained setup.': '흑의 신중한 포진에 맞서 넓은 중앙 영역을 선점하세요.',
  'Seize central space before Black completes the kingside fianchetto.': '흑이 킹사이드 피앙케토를 마치기 전에 중앙 공간을 장악하세요.',
  'Press d5 early while inviting central transpositions.': '초반부터 d5를 압박하며 중앙 변화로 자연스럽게 유도하세요.',
  'Challenge Black’s central d5 pawn directly with your d-pawn.': 'd폰으로 흑의 중앙 d5 폰에 직접 맞서세요.',
  'Fight for d4 asymmetrically to create dynamic counterplay and an open c-file.': '비대칭으로 d4를 다투며 역동적인 반격과 열린 c열을 만드세요.',
  'Shield e5 and keep your pawn structure flexible for sharp Sicilian play.': 'e5를 제어하며 날카로운 시실리안 전개를 위해 폰 구조를 유연하게 유지하세요.',
  'Trade your wing c-pawn for White’s central d-pawn to open the c-file.': '측면 c폰과 백의 중앙 d폰을 교환해 c열을 여세요.',
  'Develop naturally while attacking White’s central e4 pawn with tempo.': '백의 중앙 e4 폰을 공격하며 자연스럽게 기물을 전개하세요.',
  'Block the check cleanly and challenge White’s active bishop.': '체크를 깔끔하게 막고 백의 활발한 비숍을 견제하세요.',
  'Control d4 and prepare a dark-square fianchetto against the Closed Sicilian.': '클로즈드 시실리안에 맞서 d4를 제어하고 어두운 칸 피앙케토를 준비하세요.',
  'Fianchetto your bishop onto g7 to pressure the long dark-square diagonal.': '비숍을 g7에 피앙케토해 긴 어두운 대각선을 압박하세요.',
  'Strike the centre immediately against the Alapin since c3 blocks Nc3.': 'c3가 Nc3를 막은 알라핀에 맞서 즉시 중앙을 타격하세요.',
  'Recapture centrally with the queen to maintain active piece pressure.': '퀸으로 중앙을 되잡아 활발한 기물 압박을 이어가세요.',
  'Capture on d4 immediately to win a central pawn and open the c-file.': 'd4를 즉시 잡아 중앙 폰을 얻고 c열을 여세요.',
  'Blunt White’s c4 bishop diagonal and prepare an easy d5 push.': '백 c4 비숍의 대각선을 막고 손쉬운 d5 전진을 준비하세요.',
  'Support a sturdy d5 strike without blocking your light-squared bishop.': '밝은 칸 비숍을 막지 않으면서 탄탄한 d5 전진을 준비하세요.',
  'Challenge White’s e4 pawn right away from a rock-solid pawn base.': '튼튼한 폰 기반 위에서 즉시 백의 e4 폰에 맞서세요.',
  'Trade central pawns to clear an active diagonal for your c8 bishop.': '중앙 폰을 교환해 c8 비숍이 나아갈 대각선을 여세요.',
  'Develop your light-squared bishop outside the pawn chain before playing e6.': 'e6를 두기 전에 밝은 칸 비숍을 폰 사슬 밖으로 전개하세요.',
  'Trade pawns in the centre to clear a diagonal for your c8 bishop.': '중앙 폰을 교환해 c8 비숍의 활동 대각선을 확보하세요.',
  'Plant your bishop actively outside the pawn chain before playing e6 and c5.': 'e6와 c5를 두기 전에 비숍을 폰 사슬 밖에 활발히 배치하세요.',
  'Recapture toward the centre to open the c-file for queenside play.': '중앙 쪽으로 되잡아 퀸사이드 플레이를 위한 c열을 여세요.',
  'Claim central space with d5 immediately as planned.': '계획대로 즉시 d5로 중앙 공간을 차지하세요.',
  'Push d5 into the centre to challenge White’s e4 pawn right away.': '중앙에 d5를 밀어 백의 e4 폰에 곧바로 도전하세요.',
  'Prepare a sturdy d5 central counterattack while shielding f7.': 'f7을 보호하면서 탄탄한 d5 중앙 반격을 준비하세요.',
  'Strike White’s e4 pawn immediately to contest the centre.': '즉시 백의 e4 폰을 타격해 중앙 주도권을 다투세요.',
  'Attack the base of White’s d4-e5 pawn chain right away.': '백의 d4-e5 폰 사슬 기저를 곧바로 공격하세요.',
  'Pile pressure onto White’s d4 anchor with active queenside development.': '활발한 퀸사이드 전개로 백의 d4 거점에 압박을 가하세요.',
  'Attack e4 directly to force White’s centre to declare itself.': 'e4를 직접 공격해 백이 중앙 입장을 정하도록 강요하세요.',
  'Challenge d4 immediately against the Tarrasch to create open counterplay.': '타라시에 맞서 즉시 d4를 흔들어 열린 반격을 만드세요.',
  'Open the e-file cleanly and free your light-squared bishop.': 'e열을 깔끔하게 열고 밝은 칸 비숍의 길을 트세요.',
  'Strike e4 immediately with d5 to enter healthy French structures.': 'd5로 즉시 e4를 타격해 건전한 프렌치 구조로 진입하세요.',
  'Push d5 into the centre to challenge White’s e4 pawn.': '중앙으로 d5를 전진해 백의 e4 폰을 압박하세요.',
  'Control e4 flexibly without committing your central pawns yet.': '중앙 폰을 성급히 밀지 않고 e4를 유연하게 통제하세요.',
  'Prepare to fianchetto your dark-squared bishop onto the long diagonal.': '어두운 칸 비숍을 긴 대각선에 피앙케토할 준비를 하세요.',
  'Plant your bishop on g7 to target the central dark squares.': '비숍을 g7에 배치해 중앙의 어두운 칸들을 겨냥하세요.',
  'Prevent e5 while setting up a timely e5 or c5 central break.': '백의 e5를 막고 적절한 e5 또는 c5 중앙 돌파를 준비하세요.',
  'Castle safely behind your fianchetto before striking the centre.': '중앙을 타격하기 전에 피앙케토 뒤로 안전하게 캐슬링하세요.',
  'Fianchetto your bishop to g7 and stay ready to castle kingside.': '비숍을 g7에 피앙케토하고 킹사이드 캐슬링을 준비하세요.',
  'Fianchetto early against Nf3 setups to eye the central dark squares.': 'Nf3 포진에 맞서 일찍 피앙케토해 중앙 어두운 칸을 노리세요.',
  'Prepare Bg7 to contest White’s London bishop on the dark squares.': 'Bg7을 준비해 어두운 칸에서 백의 런던 비숍과 맞서세요.',
  'Place the bishop on g7 to target d4 and prepare quick castling.': 'g7에 비숍을 두어 d4를 겨냥하고 빠른 캐슬링을 준비하세요.',
  'Prevent e4 immediately while keeping King’s Indian setups ready.': '킹스 인디언 구상을 유지하며 백의 e4를 즉시 차단하세요.',
  'Prepare Bg7 to challenge the long dark-square diagonal.': 'Bg7을 준비해 긴 어두운 칸 대각선 주도권을 다투세요.',
  'Match White’s flexible knight move while keeping King’s Indian plans open.': '킹스 인디언 계획을 열어둔 채 백의 유연한 나이트 수에 대응하세요.',
  'Prepare to fianchetto your dark-squared bishop onto g7.': '어두운 칸 비숍을 g7에 피앙케토할 준비를 하세요.',
  'Plant the bishop on g7 to pressure the centre from the flank.': '측면 g7에 비숍을 배치해 중앙을 압박하세요.',
  'Claim equal central space symmetrically right from move one.': '첫 수부터 대칭적으로 중앙 공간을 똑같이 확보하세요.',
  'Counterattack e4 directly instead of passively defending your e5 pawn.': 'e5 폰을 수동적으로 지키는 대신 e4를 직접 역공하세요.',
  'Launch the sharp Stafford Gambit to target f2 with rapid piece play.': '빠른 기물 전개로 f2를 노리는 날카로운 스태포드 갬빗을 펼치세요.',
  'Open both bishop diagonals to unleash fast tactical pressure on e4 and f2.': '양쪽 비숍 대각선을 열어 e4와 f2에 빠른 전술 압박을 가하세요.',
  'Develop symmetrically into a solid, active Four Knights structure.': '탄탄하고 활발한 포 나이트 포진으로 대칭 전개하세요.',
  'Capture the undefended e4 pawn immediately to seize central initiative.': '무방비인 e4 폰을 즉시 잡아 중앙 주도권을 쥐세요.',
  'Open the e-file while challenging White’s early d4 advance.': '백의 이른 d4 전진에 맞서 e열을 여세요.',
  'Attack White’s e4 pawn with tempo against the Bishop’s Opening.': '비숍 오프닝에 맞서 템포 있게 백의 e4 폰을 공격하세요.',
  'Develop your knight actively toward e4 against the Vienna.': '비엔나 오프닝에 맞서 e4를 겨냥해 나이트를 적극 전개하세요.',
  'Challenge White’s e4 pawn on move one to open central lines immediately.': '첫 수부터 백의 e4 폰을 타격해 즉시 중앙 라인을 여세요.',
  'Recapture centrally right away to open space for smooth development.': '중앙을 즉시 되잡아 매끄러운 기물 전개 공간을 여세요.',
  'Step the queen to a5 to keep pinning c3 and eyeing the queenside.': '퀸을 a5로 옮겨 c3 핀을 유지하고 퀸사이드를 압박하세요.',
  'Pin the f3 knight actively and speed up queenside development.': 'f3 나이트를 적극 핀으로 묶고 퀸사이드 전개를 앞당기세요.',
  'Advance d4 with tempo to push White’s knight off its active square.': '템포 있게 d4로 전진해 백 나이트를 유리한 칸에서 쫓아내세요.',
  'Attack the base of White’s extended pawn chain right away.': '전진한 백 폰 사슬의 기저를 곧바로 공격하세요.',
  'Capture the undefended e4 pawn immediately to gain central space.': '무방비인 e4 폰을 즉시 잡아 중앙 공간을 확보하세요.',
});

export function translateOpeningNote(note, lang = DEFAULT_LANG) {
  if (typeof note !== 'string') return '';
  if (normalizeLang(lang) !== 'ko') return note;
  return Object.hasOwn(OPENING_NOTES_KO, note) ? OPENING_NOTES_KO[note] : note;
}
