// Deterministic, engine-backed move explainer (issue #26).
// Pure board/tactic/principle analysis from { fen, best, pv, eval, evalCp, mate, lines, mode, idea }.
// Every returned explanation passes sanitize(): 1 punchy sentence, <= MAX_WORDS words, <= MAX_CHARS chars.

import { parseFen, moveFacts, legalMoves, applyMove } from './san.js';
import { normalizeLang, pieceName, josa } from './i18n.js';

export const MAX_CHARS = 180;
export const MAX_WORDS = 25; // hard cap: the 'why' is <= 25 words
export const OPP_INTENT_MAX_WORDS = 16; // 1-line opponent last-move intent cap

export const NAMES = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
export const VALUES = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const FILES = 'abcdefgh';
const DIRS = {
  n: [[1, 2], [2, 1], [-1, 2], [-2, 1], [1, -2], [2, -1], [-1, -2], [-2, -1]],
  b: [[1, 1], [1, -1], [-1, 1], [-1, -1]],
  r: [[1, 0], [-1, 0], [0, 1], [0, -1]],
};
DIRS.q = DIRS.k = [...DIRS.b, ...DIRS.r];

const sqName = (f, r) => FILES[f] + (r + 1);
const colorOf = (p) => (p === p.toUpperCase() ? 'w' : 'b');

/** Plain-language aims and concise offline tips for the vibe ideas produced by modes.js (`idea` tags). */
export const IDEAS = {
  'flank-pawn': {
    aim: 'gains flank space for a later break',
    tip: 'Grab flank space to challenge the wing without giving up central control.',
  },
  'pawn-lever': {
    aim: 'challenges the enemy pawn structure with a quiet lever',
    tip: 'Push a quiet pawn lever to undermine the enemy pawn structure safely.',
  },
  'knight-rim': {
    aim: 'takes an unusual knight route toward a better square',
    tip: 'Route the knight along the rim toward an active outpost without losing ground.',
  },
  'knight-hop': {
    aim: 'takes an unexpected knight route to an active square',
    tip: 'Steer the knight onto an unexpected square to reach a stronger outpost.',
  },
  fianchetto: {
    aim: 'places the bishop on the long diagonal to eye the centre',
    tip: 'Fianchetto the bishop onto the long diagonal to pressure the centre safely.',
  },
  'rook-lift': {
    aim: 'swings the rook into play along an open rank or file',
    tip: 'Lift the rook onto an active rank to join the fight safely.',
  },
  'queen-manoeuvre': {
    aim: 'relocates the queen to a more active square',
    tip: 'Reposition the queen to an unexpected square to coordinate your attack safely.',
  },
  'king-walk': {
    aim: 'walks the king to a safer or more active square',
    tip: 'Step the king to a safer square without losing the thread of the position.',
  },
  retreat: {
    aim: 'regroups the piece to keep your position coordinated',
    tip: 'Pull the piece back to regroup and keep your whole position coordinated.',
  },
  edge: {
    aim: 'tucks the piece onto the edge where it stays surprisingly useful',
    tip: 'Slide the piece to the edge where it stays active and hard to challenge.',
  },
  // Aggressive vibe ideas
  check: {
    aim: 'delivers a forcing check to seize the attacking initiative',
    tip: 'Deliver check to force a reply and keep pressing your attack.',
  },
  promotion: {
    aim: 'promotes a pawn to unleash overwhelming attacking force',
    tip: 'Promote the pawn to launch a decisive attacking surge.',
  },
  threat: {
    aim: 'creates a direct attacking threat against an enemy piece',
    tip: 'Launch a direct threat to seize the initiative and force a concession.',
  },
  'king-attack': {
    aim: 'aims firepower directly at the enemy king zone',
    tip: 'Aim your pieces toward the enemy king to build a direct attack.',
  },
  capture: {
    aim: 'opens attacking lines with an active capture',
    tip: 'Capture actively to open attacking lines and maintain the initiative.',
  },
  'pawn-storm': {
    aim: 'storms forward with a pawn to crack open the enemy king',
    tip: 'Storm forward with your pawn to pry open lines against the enemy king.',
  },
  'pawn-break': {
    aim: 'strikes the enemy pawn chain aggressively to open lines',
    tip: 'Challenge the enemy pawn chain immediately to rip open attacking lines.',
  },
  'forward-attack': {
    aim: 'advances actively into enemy territory to build attacking pressure',
    tip: 'Push forward into enemy territory to crank up the attacking pressure.',
  },
  // Defensive vibe ideas
  'castle-safety': {
    aim: 'castles the king safely behind a protective pawn shield',
    tip: 'Castle now to tuck your king safely away from enemy threats.',
  },
  'save-piece': {
    aim: 'rescues a threatened piece to a secure square',
    tip: 'Pull your threatened piece back to safety while keeping your position solid.',
  },
  'defend-piece': {
    aim: 'reinforces a vulnerable piece or blocks an immediate threat',
    tip: 'Reinforce your vulnerable point and neutralize the immediate threat cleanly.',
  },
  'king-shelter': {
    aim: 'strengthens protective cover around your king',
    tip: 'Shore up your king shelter to keep every critical square protected.',
  },
  prophylaxis: {
    aim: 'prevents enemy threats and pins before they take shape',
    tip: 'Play a prophylactic move to shut down enemy attacking ideas early.',
  },
  'retreat-safety': {
    aim: 'withdraws an exposed piece to a well-defended square',
    tip: 'Withdraw the exposed piece to a secure square and consolidate.',
  },
  'eliminate-threat': {
    aim: 'removes a dangerous attacker near your camp',
    tip: 'Remove the dangerous attacker to relieve pressure on your position.',
  },
  // Solid vibe ideas
  'safe-development': {
    aim: 'develops a minor piece calmly onto a safe, active square',
    tip: 'Develop your minor piece smoothly onto a safe square without taking risks.',
  },
  'centre-control': {
    aim: 'stakes a low-risk positional claim in the centre',
    tip: 'Claim central space calmly to anchor your position on solid ground.',
  },
  'solid-structure': {
    aim: 'supports the centre with a sturdy pawn structure',
    tip: 'Fortify your pawn structure to keep the centre rock solid.',
  },
  'castle-solid': {
    aim: 'castles calmly to safeguard the king and connect rooks',
    tip: 'Castle smoothly to safeguard your king and connect your rooks.',
  },
  simplify: {
    aim: 'simplifies cleanly with a low-risk trade',
    tip: 'Trade cleanly to simplify the position and keep risks minimal.',
  },
  coordination: {
    aim: 'coordinates pieces calmly along safe central lines',
    tip: 'Coordinate your pieces calmly along safe central squares without overextending.',
  },
  // Chaotic vibe ideas
  'multi-threat': {
    aim: 'plants multiple concurrent threats to overwhelm the defense',
    tip: 'Plant multiple threats at once so your opponent cannot answer everything cleanly.',
  },
  'chaotic-fork': {
    aim: 'unleashes a tactical fork attacking two targets simultaneously',
    tip: 'Launch a double attack to hit two targets at once and force tactical chaos.',
  },
  'chaotic-pin': {
    aim: 'creates a sharp pin or skewer to tie down enemy defenders',
    tip: 'Pin or skewer enemy pieces along open lines to tangle up their defense.',
  },
  'king-chaos': {
    aim: 'piles forcing pressure onto the enemy king ring',
    tip: 'Swarm the enemy king zone with forcing pressure to spark sharp tactical complications.',
  },
  'sharp-tension': {
    aim: 'injects sharp tactical tension across the board without blundering',
    tip: 'Inject sharp tension into the position so every reply carries tactical danger.',
  },
  // Dominate vibe ideas
  'queen-promotion': {
    aim: 'promotes a pawn into a commanding extra queen',
    tip: 'Promote your pawn to a queen to widen your material lead decisively.',
  },
  'pawn-queening': {
    aim: 'races an advanced pawn to the brink of queening',
    tip: 'Push your advanced pawn toward the back rank to threaten a new queen.',
  },
  'passed-pawn-push': {
    aim: 'advances a passed pawn down an unobstructed file toward promotion',
    tip: 'Drive your passed pawn forward toward promotion to stretch the enemy defense.',
  },
  'material-crush': {
    aim: 'wins material cleanly to widen the point differential',
    tip: 'Capture cleanly or clear blockers to widen your material advantage further.',
  },
};

export const IDEAS_KO = {
  'flank-pawn': {
    aim: '측면 공간을 확보해 후속 돌파를 준비합니다',
    tip: '중앙 주도권을 내주지 않으면서 측면 공간을 넓혀 상대 측면을 견제합니다.',
  },
  'pawn-lever': {
    aim: '조용한 폰 레버로 상대 폰 구조를 흔듭니다',
    tip: '무리 없이 폰 레버를 밀어 상대 폰 구조의 균형을 흔듭니다.',
  },
  'knight-rim': {
    aim: '측면 경로를 거쳐 더 나은 요충지로 나이트를 보냅니다',
    tip: '기물 손실 없이 가장자리를 돌아 유리한 전초기지로 나이트를 이동합니다.',
  },
  'knight-hop': {
    aim: '의외의 경로로 나이트를 활발한 칸에 배치합니다',
    tip: '예상 밖의 칸을 경유해 더 강력한 전초기지로 나이트를 보냅니다.',
  },
  fianchetto: {
    aim: '긴 대각선에 비숍을 배치해 중앙을 겨냥합니다',
    tip: '비숍을 긴 대각선에 피앙케토해 안전하게 중앙 압박을 높입니다.',
  },
  'rook-lift': {
    aim: '열린 랭크나 파일로 룩을 끌어올려 공격에 가담시킵니다',
    tip: '룩을 활발한 랭크로 끌어올려 안전하게 전투에 합류시킵니다.',
  },
  'queen-manoeuvre': {
    aim: '퀸을 더 활발한 칸으로 재배치합니다',
    tip: '의외의 칸으로 퀸을 옮겨 공격 조화를 매끄럽게 맞춥니다.',
  },
  'king-walk': {
    aim: '킹을 더 안전하거나 활발한 칸으로 옮깁니다',
    tip: '전황의 흐름을 놓치지 않으면서 킹을 더 안전한 칸으로 옮깁니다.',
  },
  retreat: {
    aim: '기물을 뒤로 물려 전체 포지션의 조화를 지킵니다',
    tip: '기물을 정돈해 전체 진영의 연결과 균형을 유지합니다.',
  },
  edge: {
    aim: '가장자리 칸에서 상대 견제를 피하며 의외의 활약을 노립니다',
    tip: '상대가 몰아내기 어려운 가장자리에서 꾸준히 영향력을 유지합니다.',
  },
  check: {
    aim: '강제 체크로 공격 주도권을 쥡니다',
    tip: '체크로 상대 응수를 강제하며 공격 흐름을 계속 이어갑니다.',
  },
  promotion: {
    aim: '폰을 승진시켜 압도적인 공격력을 발휘합니다',
    tip: '폰을 승진시켜 단숨에 결정적인 공격 공세를 펼칩니다.',
  },
  threat: {
    aim: '상대 기물을 직접 노리는 공격 위협을 만듭니다',
    tip: '직접 위협을 가해 주도권을 쥐고 상대의 양보를 이끌어냅니다.',
  },
  'king-attack': {
    aim: '상대 킹 주변을 직접 겨냥해 화력을 집중합니다',
    tip: '상대 킹 방향으로 화력을 모아 직접적인 공격을 전개합니다.',
  },
  capture: {
    aim: '적극적인 교환으로 공격 라인을 엽니다',
    tip: '적극적으로 기물을 잡아 공격 라인을 열고 주도권을 유지합니다.',
  },
  'pawn-storm': {
    aim: '폰을 거세게 밀어 상대 킹의 수비벽을 엽니다',
    tip: '폰을 전진시켜 상대 킹을 둘러싼 방어선 틈을 엽니다.',
  },
  'pawn-break': {
    aim: '상대 폰 사슬을 강하게 타격해 라인을 엽니다',
    tip: '상대 폰 사슬을 곧바로 흔들어 날카로운 공격 길을 엽니다.',
  },
  'forward-attack': {
    aim: '상대 진영으로 적극 전진해 압박을 키웁니다',
    tip: '상대 진영 깊숙이 밀고 들어가 공격 압박을 끌어올립니다.',
  },
  'castle-safety': {
    aim: '폰 방패 뒤로 안전하게 캐슬링해 킹을 보호합니다',
    tip: '지금 캐슬링해 상대의 위협으로부터 킹을 안전하게 대피시킵니다.',
  },
  'save-piece': {
    aim: '위협받는 기물을 안전한 칸으로 피신시킵니다',
    tip: '포지션 균형을 유지하면서 위협받는 기물을 안전하게 뒤로 뺍니다.',
  },
  'defend-piece': {
    aim: '약점을 보강하거나 즉각적인 위협을 차단합니다',
    tip: '취약한 지점을 보강해 상대의 즉각적인 위협을 깔끔히 막아냅니다.',
  },
  'king-shelter': {
    aim: '킹 주변의 보호막을 한층 튼튼하게 보강합니다',
    tip: '킹 주변 방어를 다져 핵심 칸들을 빈틈없이 보호합니다.',
  },
  prophylaxis: {
    aim: '상대의 위협과 핀 노림수를 미리 차단합니다',
    tip: '예방적 수로 상대의 공격 아이디어를 사전에 봉쇄합니다.',
  },
  'retreat-safety': {
    aim: '노출된 기물을 든든한 칸으로 물려 진영을 정돈합니다',
    tip: '노출된 기물을 안전한 칸으로 물려 수비를 굳건히 합니다.',
  },
  'eliminate-threat': {
    aim: '진영 근처의 위험한 공격 기물을 제거합니다',
    tip: '위협적인 공격 기물을 제거해 수비 부담을 덜어냅니다.',
  },
  'safe-development': {
    aim: '무리 없이 안전한 칸으로 마이너 기물을 전개합니다',
    tip: '위험을 감수하지 않고 안전한 칸으로 기물을 매끄럽게 전개합니다.',
  },
  'centre-control': {
    aim: '낮은 리스크로 중앙 공간을 차분히 확보합니다',
    tip: '중앙 공간을 차분히 장악해 탄탄한 기반을 다집니다.',
  },
  'solid-structure': {
    aim: '튼튼한 폰 구조로 중앙을 안정적으로 뒷받침합니다',
    tip: '폰 구조를 단단히 다져 중앙을 흔들림 없이 지킵니다.',
  },
  'castle-solid': {
    aim: '안정적으로 캐슬링해 킹을 지키고 룩을 연결합니다',
    tip: '부드럽게 캐슬링해 킹을 보호하고 양 룩을 연결합니다.',
  },
  simplify: {
    aim: '부담 없는 교환으로 국면을 깔끔하게 단순화합니다',
    tip: '깔끔한 교환으로 판을 단순화하고 변수를 최소화합니다.',
  },
  coordination: {
    aim: '안전한 중앙 라인을 따라 기물 조화를 높입니다',
    tip: '무리한 전진 없이 안전한 중앙 칸에서 기물 간 협력을 높입니다.',
  },
  'multi-threat': {
    aim: '여러 위협을 동시에 심어 상대의 수비를 흔듭니다',
    tip: '한 번에 여러 위협을 걸어 상대가 모든 공격을 깔끔히 막지 못하게 합니다.',
  },
  'chaotic-fork': {
    aim: '두 표적을 동시에 노리는 날카로운 양수 포크를 둡니다',
    tip: '두 기물을 동시에 겨냥하는 양수 포크로 복잡한 전술 혼전을 일으킵니다.',
  },
  'chaotic-pin': {
    aim: '열린 줄에서 핀이나 스큐어로 상대 수비를 묶습니다',
    tip: '열린 라인에 핀이나 스큐어를 걸어 상대 수비 진형을 엉키게 만듭니다.',
  },
  'king-chaos': {
    aim: '상대 킹 주변에 강제 압박을 쏟아 전술 혼전을 만듭니다',
    tip: '적 킹 주변을 강하게 압박해 날카로운 전술 변수를 쏟아냅니다.',
  },
  'sharp-tension': {
    aim: '악수 없이 판 전체에 날카로운 전술 긴장감을 불어넣습니다',
    tip: '판 전체에 날카로운 긴장을 불어넣어 상대의 모든 응수에 전술 변수를 둡니다.',
  },
  'queen-promotion': {
    aim: '폰을 강력한 퀸으로 승진시켜 압도적인 기물 우위를 만듭니다',
    tip: '폰을 퀸으로 승진시켜 기물 차이를 결정적으로 벌립니다.',
  },
  'pawn-queening': {
    aim: '전진한 폰을 승진 직전 칸까지 밀어붙여 퀸 승진을 노립니다',
    tip: '전진한 폰을 승진 칸 바로 앞까지 밀어 새 퀸 위협을 만듭니다.',
  },
  'passed-pawn-push': {
    aim: '패스트 폰을 막힘없이 전진시켜 퀸 승진을 압박합니다',
    tip: '패스트 폰을 승진 칸으로 전진시켜 상대 수비를 무너뜨립니다.',
  },
  'material-crush': {
    aim: '기물을 깔끔히 획득해 점수 차이를 크게 벌립니다',
    tip: '유리한 기물을 잡거나 방해물을 치워 점수 격차를 더 벌립니다.',
  },
};

export const getIdea = (id, lang = 'en') => {
  if (typeof id !== 'string') return null;
  if (normalizeLang(lang) === 'ko' && Object.hasOwn(IDEAS_KO, id)) return IDEAS_KO[id];
  return Object.hasOwn(IDEAS, id) ? IDEAS[id] : null;
};

export function moveStr(m) {
  if (!m) return '';
  if (typeof m === 'string') return m;
  return `${m.from || ''}${m.to || ''}${m.promotion || ''}`;
}

export function normEval(input) {
  const e = input?.eval;
  let cp = input?.evalCp ?? null, mate = input?.mate ?? null;
  if (typeof e === 'number') cp = e;
  else if (e && typeof e === 'object') { cp = e.evalCp ?? e.cp ?? cp; mate = e.mate ?? mate; }
  if (cp !== null && !Number.isFinite(cp)) cp = null;
  if (mate !== null && !Number.isFinite(mate)) mate = null;
  return { cp, mate };
}

// ---- Sanitization (1 crisp sentence, <= MAX_WORDS words, <= MAX_CHARS chars) ----
const wordCount = (s) => (s.trim() ? s.trim().split(/\s+/).length : 0);

const LEAD_INS = [
  /^(?:here(?:'s| is)\s+why|why|explanation|rationale|reason|principle|tip|note|answer)\s*:\s+/i,
  /^(?:it\s+is|it's)\s+(?:important|good|best|helpful|wise|useful|worth\s+noting)\s+(?:to\s+(?:note|remember)\s+)?that\s+/i,
  /^(?:it\s+is|it's)\s+(?:important|good|best|helpful|wise|useful)\s+to\s+(?!(?:your|the|a|an|my|our|their|his|her|its|this|that|these|those|you|me|us|him|them|know|note|remember)\b)/i,
  /^(?:this\s+move|this|playing\s+\S+)\s+follows\s+(?:the\s+)?(?:important\s+)?principle\s+of\s+[^.:;!?]{1,40}:\s+/i,
  /^(?:this\s+move|this|playing\s+\S+)\s+(?:allows|enables|helps)\s+you\s+to\s+/i,
  /^(?:this\s+move|this|playing\s+\S+)\s+lets\s+you\s+/i,
  /^(?:this\s+move|this)\s+means\s+that\s+/i,
];

function stripLeadIn(s) {
  let out = s;
  let stripped = false;
  for (let pass = 0; pass < 2; pass++) {
    let changed = false;
    for (const re of LEAD_INS) {
      const m = re.exec(out);
      if (!m) continue;
      const rest = out.slice(m[0].length).trim();
      if (wordCount(rest) >= 2 && /^[A-Za-z]/.test(rest)) {
        out = rest;
        stripped = true;
        changed = true;
        break;
      }
    }
    if (!changed) break;
  }
  return stripped ? out[0].toUpperCase() + out.slice(1) : out;
}

const isTermPunct = (c) => c === '.' || c === '!' || c === '?' || c === '。' || c === '！' || c === '？';
const isCjkTermPunct = (c) => c === '。' || c === '！' || c === '？';
const isCloser = (c) => `"')]”’»」』】〉》〕）］`.includes(c);

const SAN_TOKEN = String.raw`(?:(?:[a-h]x)?[a-h][1-8](?:=[QRBN])?[+#]?|[KQRBN](?:[a-h][1-8]?|[1-8])?x?[a-h][1-8][+#]?|(?:O-O(?:-O)?|0-0(?:-0)?)[+#]?)(?![A-Za-z0-9])`;
const SAN_START_RE = new RegExp(`^${SAN_TOKEN}`);
export const LIST_ITEM_GLOBAL_RE = new RegExp(String.raw`^\s*(?:[-+•]|\d+\)|\d+\.(?!\s+(?:\.\.\.|${SAN_TOKEN})))\s+`, 'gm');
export const LIST_ITEM_START_RE = new RegExp(String.raw`^(?:[-+•]|\d+\)|\d+\.(?!\s+(?:\.\.\.|${SAN_TOKEN})))\s+(?=\S)`);

export function splitSentences(t) {
  const sentences = [];
  let start = 0;
  let i = 0;
  while (i < t.length) {
    if (!isTermPunct(t[i])) {
      i++;
      continue;
    }
    let j = i;
    let lastPunctEnd = i;
    let hasCjk = false;
    let hasNonDot = false;
    let punctCount = 0;
    while (j < t.length && (isTermPunct(t[j]) || isCloser(t[j]))) {
      if (isTermPunct(t[j])) {
        punctCount++;
        lastPunctEnd = j + 1;
        if (isCjkTermPunct(t[j])) hasCjk = true;
        if (t[j] !== '.') hasNonDot = true;
      }
      j++;
    }
    if (j === t.length) {
      const s = t.slice(start, j).trim();
      if (s) sentences.push({ text: s, spacedAfter: false, cjkEnded: hasCjk });
      start = j;
      break;
    }
    const nextIsSpace = t[j] === ' ';
    if (!hasCjk && !nextIsSpace) {
      i = j;
      continue;
    }
    if (!hasCjk && nextIsSpace) {
      const restTrimmed = t.slice(j + 1);
      const beforeFirstPunct = t.slice(start, i);
      if (!hasNonDot && punctCount >= 2) {
        if (!/^(?:["'(“‘\[]\s*)?[A-Z]/.test(restTrimmed)) {
          i = j;
          continue;
        }
        if (punctCount === 3 && j === lastPunctEnd && /(?:^|[\s(\["'“‘:,;])\d{1,3}(?:\.\s*)?$/.test(beforeFirstPunct) && /^(?:["'(“‘\[]\s*)?[A-Za-z]/.test(restTrimmed)) {
          i = j;
          continue;
        }
      }
      if (!hasNonDot && punctCount === 1 && t[lastPunctEnd - 1] === '.') {
        if (/^(?:.*:\s*)?(?:move\s+)?\d+$/i.test(t.slice(start, lastPunctEnd - 1)) && restTrimmed) {
          i = j;
          continue;
        }
        if (j === lastPunctEnd && /(?:^|[\s(\["'“‘:,;])\d{1,3}$/.test(beforeFirstPunct) && (/^\.\.\./.test(restTrimmed) || SAN_START_RE.test(restTrimmed))) {
          i = j;
          continue;
        }
        const beforeDot = t.slice(Math.max(start, lastPunctEnd - 16), lastPunctEnd);
        if (/(?:^|[\s(\["'“‘«,;:])(?:e\.g|i\.e|vs|cf|approx|fig|dr|mr|mrs|ms|prof)\.$/i.test(beforeDot)) {
          i = j;
          continue;
        }
        if (/(?:^|[\s(\["'“‘«,;:])(?:etc|(?:[a-z]\.){1,}[a-z])\.$/i.test(beforeDot) && !/^(?:["'(“‘\[]\s*)?[A-Z]/.test(restTrimmed)) {
          i = j;
          continue;
        }
      }
    }
    const s = t.slice(start, j).trim();
    if (s) sentences.push({ text: s, spacedAfter: nextIsSpace, cjkEnded: hasCjk });
    start = nextIsSpace ? j + 1 : j;
    i = start;
  }
  if (start < t.length) {
    const s = t.slice(start).trim();
    if (s) sentences.push({ text: s, spacedAfter: false, cjkEnded: false });
  }
  return sentences;
}

/** Hard cap: 1 crisp sentence (or 2 very short ones within caps), <= MAX_WORDS words and <= MAX_CHARS chars. */
export function sanitize(text) {
  if (typeof text !== 'string') return '';
  let t = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`#>~]+/g, '')
    .replace(LIST_ITEM_GLOBAL_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!t) return '';
  t = stripLeadIn(t);
  const sentences = splitSentences(t)
    .map((s) => ({ ...s, text: s.text.replace(LIST_ITEM_START_RE, '').trim() }))
    .filter((s) => s.text && !/^(?:[-+•]|\d+[.)])$/.test(s.text));
  if (!sentences.length) return '';
  const first = sentences[0].text;
  if (sentences.length > 1) {
    const sep = (!sentences[0].spacedAfter && sentences[0].cjkEnded) ? '' : ' ';
    const two = first + sep + sentences[1].text;
    if (wordCount(first) <= 8 && wordCount(two) <= 18 && wordCount(two) <= MAX_WORDS && two.length <= MAX_CHARS) {
      t = two;
    } else {
      t = first;
    }
  } else {
    t = first;
  }
  if (wordCount(t) > MAX_WORDS || t.length > MAX_CHARS) {
    const words = t.split(' ');
    let out = '';
    for (const w of words.slice(0, MAX_WORDS)) {
      if ((out + ' ' + w).trim().length > MAX_CHARS - 1) break;
      out = (out + ' ' + w).trim();
    }
    // a long unbroken token (no spaces, e.g. CJK or emoji): cut along Unicode code-point boundaries
    if (!out) {
      for (const ch of t) {
        if ((out + ch).length > MAX_CHARS - 1) break;
        out += ch;
      }
    }
    t = out.replace(/[,;:\s]+$/, '').replace(/[\uD800-\uDBFF]$/, '');
    if (!/[.!?。！？]$/.test(t)) t += '…';
  }
  return t;
}

// ---- Board geometry & tactical analysis helpers ----
export function attacks(board, f, r, p) {
  const t = p.toLowerCase(), out = [];
  if (t === 'p') {
    const dr = colorOf(p) === 'w' ? 1 : -1;
    for (const df of [-1, 1]) if (f + df >= 0 && f + df < 8 && r + dr >= 0 && r + dr < 8) out.push([f + df, r + dr]);
    return out;
  }
  const slide = t === 'b' || t === 'r' || t === 'q';
  for (const [df, dr] of DIRS[t]) {
    let x = f + df, y = r + dr;
    while (x >= 0 && x < 8 && y >= 0 && y < 8) {
      out.push([x, y]);
      if (!slide || board[y][x]) break;
      x += df; y += dr;
    }
  }
  return out;
}

export function findKing(board, color) {
  const want = color === 'w' ? 'K' : 'k';
  for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) if (board[r][f] === want) return [f, r];
  return null;
}

export function squareAttackers(board, tx, ty, byColor) {
  const out = [];
  for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) {
    const p = board[r][f];
    if (!p || colorOf(p) !== byColor) continue;
    if (attacks(board, f, r, p).some(([x, y]) => x === tx && y === ty)) out.push({ f, r, type: p.toLowerCase(), piece: p });
  }
  return out;
}

export function inCheck(board, color) {
  const k = findKing(board, color);
  if (!k) return false;
  return squareAttackers(board, k[0], k[1], color === 'w' ? 'b' : 'w').length > 0;
}

export function canLegallyDefend(board, tx, ty, defenderColor, attackerSq = null) {
  for (const d of squareAttackers(board, tx, ty, defenderColor)) {
    const b = board.map((row) => row.slice());
    if (attackerSq) b[attackerSq[1]][attackerSq[0]] = null;
    b[ty][tx] = b[d.r][d.f];
    b[d.r][d.f] = null;
    if (!inCheck(b, defenderColor)) return true;
  }
  return false;
}

export function makeAfterBoard(board, f) {
  const b = board.map((row) => row.slice());
  const promoName = f.promotion ? Object.entries(NAMES).find(([, n]) => n === f.promotion)?.[0] : null;
  const piece = b[f.fromRank][f.fromFile];
  b[f.toRank][f.toFile] = promoName ? (f.color === 'w' ? promoName.toUpperCase() : promoName) : piece;
  b[f.fromRank][f.fromFile] = null;
  if (f.enPassant) b[f.fromRank][f.toFile] = null;
  if (f.castle) {
    const rf = f.toFile > f.fromFile ? 7 : 0;
    b[f.toRank][f.toFile > f.fromFile ? 5 : 3] = b[f.toRank][rf];
    b[f.toRank][rf] = null;
  }
  return b;
}

export function pvMaterialGain(fen, pv, moverColor) {
  if (!fen || !Array.isArray(pv) || pv.length < 2) return 0;
  let cur = fen, net = 0;
  for (const u of pv.slice(0, 6)) {
    if (typeof u !== 'string') break;
    const mf = moveFacts(cur, u);
    if (!mf) break;
    const promoBonus = mf.promotion ? (VALUES[Object.entries(NAMES).find(([, n]) => n === mf.promotion)?.[0] || 'q'] - 1) : 0;
    const delta = mf.capturedValue + promoBonus;
    net += mf.color === moverColor ? delta : -delta;
    const next = applyMove(cur, mf.uci);
    if (!next) break;
    cur = next;
  }
  return net;
}

export function detectDiscoveredCheck(beforeBoard, afterBoard, f, color, enemy) {
  if (f.castle || !f.check || inCheck(beforeBoard, enemy)) return null;
  const k = findKing(afterBoard, enemy);
  if (!k) return null;
  const checkers = squareAttackers(afterBoard, k[0], k[1], color);
  const uncovered = checkers.some((c) => (c.f !== f.toFile || c.r !== f.toRank) && (c.type === 'b' || c.type === 'r' || c.type === 'q'));
  if (!uncovered) return null;
  const doubleCheck = checkers.some((c) => c.f === f.toFile && c.r === f.toRank);
  return { doubleCheck };
}

export function detectPinOrSkewer(afterBoard, f, color, enemy, toSq, recaptures, moverVal = VALUES[f.type]) {
  const effectiveType = f.promotion ? Object.entries(NAMES).find(([, n]) => n === f.promotion)?.[0] || f.type : f.type;
  if (f.castle || (effectiveType !== 'b' && effectiveType !== 'r' && effectiveType !== 'q')) return null;
  const attackerSq = [f.toFile, f.toRank];
  let bestSkewer = null, bestPin = null;
  for (const [df, dr] of DIRS[effectiveType]) {
    let x = f.toFile + df, y = f.toRank + dr;
    let first = null, firstPos = null;
    while (x >= 0 && x < 8 && y >= 0 && y < 8) {
      const p = afterBoard[y][x];
      if (p) {
        if (colorOf(p) === color) break;
        const pt = p.toLowerCase();
        if (!first) { first = pt; firstPos = [x, y]; }
        else {
          const second = pt;
          const firstSq = sqName(firstPos[0], firstPos[1]);
          const firstCanCaptureSafely = recaptures.some((u) => u.slice(0, 2) === firstSq) && VALUES[first] <= moverVal;
          if (!firstCanCaptureSafely) {
            if ((first === 'k' || (VALUES[first] >= 5 && VALUES[first] > VALUES[second])) && second !== 'k' && VALUES[second] >= 3 &&
              (VALUES[second] > moverVal || !canLegallyDefend(afterBoard, x, y, enemy, attackerSq))) {
              const score = (first === 'k' ? 100 : VALUES[first]) + VALUES[second];
              if (!bestSkewer || score > bestSkewer.score) bestSkewer = { kind: 'skewer', first, second, score };
            } else if (first !== 'k' && first !== 'p' && (second === 'k' || VALUES[second] > VALUES[first]) &&
              (second === 'k' || VALUES[second] > moverVal || !canLegallyDefend(afterBoard, x, y, enemy, attackerSq))) {
              const score = (second === 'k' ? 100 : VALUES[second]) + VALUES[first];
              if (!bestPin || score > bestPin.score) bestPin = { kind: 'pin', first, second, score };
            }
          }
          break;
        }
      }
      x += df; y += dr;
    }
  }
  return bestSkewer || bestPin;
}

export function detectFork(afterBoard, f, color, enemy, recaptures = [], afterMoves = null) {
  if (!afterBoard || !f || f.castle) return null;
  const promoType = f.promotion ? Object.entries(NAMES).find(([, n]) => n === f.promotion)?.[0] || null : null;
  const effectiveType = promoType || f.type;
  const moverVal = VALUES[effectiveType] ?? 0;
  const pieceAt = (b, sq) => b[+sq[1] - 1]?.[FILES.indexOf(sq[0])] || null;
  const kingCanTakeMover = recaptures.some((u) => pieceAt(afterBoard, u.slice(0, 2))?.toLowerCase() === 'k') ||
    (!afterMoves && squareAttackers(afterBoard, f.toFile, f.toRank, enemy).some((a) => a.type === 'k') && !squareAttackers(afterBoard, f.toFile, f.toRank, color).length);
  const attackerSq = [f.toFile, f.toRank];
  const targets = [];
  const seenSq = new Set();
  const atkPiece = afterBoard[f.toRank]?.[f.toFile];
  if (!atkPiece) return null;
  for (const [tx, ty] of attacks(afterBoard, f.toFile, f.toRank, atkPiece)) {
    const key = tx + ty * 8;
    if (seenSq.has(key)) continue;
    seenSq.add(key);
    const p = afterBoard[ty][tx];
    if (!p || colorOf(p) !== enemy) continue;
    const tt = p.toLowerCase();
    if (tt === 'k') {
      if (!kingCanTakeMover) targets.push({ tt, sq: sqName(tx, ty), rank: 100 });
    } else if (effectiveType !== 'k' && VALUES[tt] > moverVal) {
      targets.push({ tt, sq: sqName(tx, ty), rank: VALUES[tt] });
    } else if (VALUES[tt] >= 3 && !canLegallyDefend(afterBoard, tx, ty, enemy, attackerSq)) {
      targets.push({ tt, sq: sqName(tx, ty), rank: VALUES[tt] });
    }
  }
  if (targets.length < 2) return null;
  targets.sort((a, b) => b.rank - a.rank);
  return { targets, attacker: effectiveType };
}

export function seeMoveGain(board, f) {
  if (!board || !f || !f.captured || f.castle) return 0;
  const tx = f.toFile, ty = f.toRank;
  const b = board.map((row) => row.slice());
  const color = f.color;
  const enemy = color === 'w' ? 'b' : 'w';
  const piece = b[f.fromRank]?.[f.fromFile];
  if (!piece) return 0;
  const promoType = f.promotion ? Object.entries(NAMES).find(([, n]) => n === f.promotion)?.[0] || null : null;
  const firstVal = f.capturedValue || 0;
  let occupantVal = (promoType || f.type) === 'k' ? 100 : (VALUES[promoType || f.type] || 1);
  const promoBonus = promoType ? (VALUES[promoType] - 1) : 0;

  if (f.enPassant) b[f.fromRank][tx] = null;
  b[ty][tx] = promoType ? (color === 'w' ? promoType.toUpperCase() : promoType) : piece;
  b[f.fromRank][f.fromFile] = null;

  const valOf = (t) => (t === 'k' ? 100 : (VALUES[t] || 0));
  const gains = [firstVal + promoBonus];
  let side = enemy;
  for (let ply = 0; ply < 16; ply++) {
    const attackers = squareAttackers(b, tx, ty, side).sort((a, c) => valOf(a.type) - valOf(c.type));
    let picked = null;
    for (const a of attackers) {
      const next = b.map((row) => row.slice());
      const ap = next[a.r][a.f];
      const promo = a.type === 'p' && (ty === 7 || ty === 0) ? (side === 'w' ? 'Q' : 'q') : null;
      next[ty][tx] = promo || ap;
      next[a.r][a.f] = null;
      if (!inCheck(next, side)) {
        picked = { a, next, nextType: promo ? 'q' : a.type };
        break;
      }
    }
    if (!picked) break;
    const capGain = occupantVal + (picked.a.type === 'p' && picked.nextType === 'q' ? 8 : 0);
    gains.push(capGain - gains[gains.length - 1]);
    occupantVal = picked.nextType === 'k' ? 100 : VALUES[picked.nextType];
    for (let r = 0; r < 8; r++) b[r] = picked.next[r];
    side = side === 'w' ? 'b' : 'w';
  }
  for (let d = gains.length - 1; d > 0; d--) {
    gains[d - 1] = -Math.max(-gains[d - 1], gains[d]);
  }
  return gains[0];
}

function isPassedPawnPush(afterBoard, f, enemy) {
  if (f.type !== 'p' || f.promotion) return false;
  const relRank = f.color === 'w' ? f.toRank : 7 - f.toRank;
  if (relRank < 4) return false; // rank >= 5 (1-indexed: rank 5 = index 4)
  const enemyPawn = enemy === 'w' ? 'P' : 'p';
  const step = f.color === 'w' ? 1 : -1;
  for (let r = f.toRank + step; r >= 0 && r < 8; r += step) {
    for (let ff = Math.max(0, f.toFile - 1); ff <= Math.min(7, f.toFile + 1); ff++) {
      if (afterBoard[r][ff] === enemyPawn) return false;
    }
  }
  return true;
}

function filePawnCounts(board, fileIdx, color) {
  const myP = color === 'w' ? 'P' : 'p', oppP = color === 'w' ? 'p' : 'P';
  let mine = 0, opp = 0;
  for (let r = 0; r < 8; r++) {
    if (board[r][fileIdx] === myP) mine++;
    else if (board[r][fileIdx] === oppP) opp++;
  }
  return { mine, opp };
}

/** Concise, deterministic, engine-backed 1-sentence explanation (<= MAX_WORDS words, <= MAX_CHARS chars). */
export function explainMove(input, opts = {}) {
  const { fen, best, pv, eval: ev, evalCp, mate, lines, mode, idea, suppressMate } = input || {};
  const lang = normalizeLang(opts?.lang ?? input?.lang);
  const ko = lang === 'ko';
  const kp = (p) => pieceName(p, 'ko');
  const f = moveFacts(fen, best);
  const { cp, mate: mt } = normEval({ eval: ev, evalCp, mate });
  const lineList = Array.isArray(lines) ? lines : [];
  const out = (s) => sanitize(s) || (ko
    ? '킹을 안전하게 지키면서 기물을 유리한 칸에 배치하세요.'
    : 'Keep your pieces active on key squares and shield your king.');

  // a. Immediate checkmate
  if (f?.mate) return out(ko ? '즉시 체크메이트를 만듭니다.' : 'Delivers checkmate immediately.');

  // b. Mate in N (suppressed in Dominate mode while enemy pieces / friendly pawns remain)
  if (mt != null && mt > 0 && !suppressMate) {
    return out(ko
      ? `${mt}수 안에 강제 체크메이트입니다.`
      : `Forces checkmate in ${mt} move${mt === 1 ? '' : 's'}.`);
  }

  // c. Getting mated
  if (mt != null && mt < 0) {
    return out(ko
      ? '체크메이트를 피하려면 즉시 킹을 방어하고 역습을 노려야 합니다.'
      : 'Defend your king immediately to avoid getting mated and look for counterplay.');
  }

  // d. Prevents mate (rank-1 safe, rank-2 gets mated)
  const rank1Uci = moveStr(lineList[0]?.best);
  const isTopLine = !f || !rank1Uci || rank1Uci === f.uci;
  if (isTopLine && lineList.length >= 2 && (lineList[0]?.mate == null || lineList[0].mate > 0) && lineList[1]?.mate != null && lineList[1].mate < 0) {
    return out(ko
      ? '유일한 방어 수입니다—다른 수는 체크메이트를 허용합니다.'
      : 'Only move—alternatives allow checkmate.');
  }

  let t = null;
  if (f) {
    const pos = parseFen(fen);
    const beforeBoard = pos.board;
    const afterFen = applyMove(fen, f.uci);
    const afterBoard = afterFen ? parseFen(afterFen).board : makeAfterBoard(beforeBoard, f);
    const color = f.color, enemy = color === 'w' ? 'b' : 'w';
    const toSq = sqName(f.toFile, f.toRank);
    const promoType = f.promotion ? Object.entries(NAMES).find(([, n]) => n === f.promotion)?.[0] || null : null;
    const effectiveType = promoType || f.type;
    const moverVal = VALUES[effectiveType];
    const movKo = kp(f.piece);
    const capKo = f.captured ? kp(f.captured) : '';
    const proKo = f.promotion ? kp(f.promotion) : '';
    const thrKo = f.threatens ? kp(f.threatens) : '';

    // Lazy legal-reply / safety analysis on afterFen
    let afterMovesMemo;
    const getAfterMoves = () => (afterMovesMemo !== undefined ? afterMovesMemo : (afterMovesMemo = afterFen ? legalMoves(afterFen) : null));
    const afterMoves = getAfterMoves();
    const recaptures = afterMoves ? afterMoves.filter((u) => u.slice(2, 4) === toSq) : [];

    const pieceAt = (b, sq) => b[+sq[1] - 1]?.[FILES.indexOf(sq[0])] || null;
    const hasFriendlyRecap = (recapUci) => {
      if (!afterFen) return squareAttackers(afterBoard, f.toFile, f.toRank, color).length > 0;
      const next = applyMove(afterFen, recapUci);
      return next ? legalMoves(next).some((u) => u.slice(2, 4) === toSq) : false;
    };

    let lostToLower = false, lostToEqual = false, hangingFree = false, minRecapVal = Infinity;
    if (afterMoves) {
      for (const u of recaptures) {
        const rp = pieceAt(afterBoard, u.slice(0, 2));
        const rt = rp ? rp.toLowerCase() : null;
        if (!rt) continue;
        if (rt !== 'k' && VALUES[rt] < minRecapVal) minRecapVal = VALUES[rt];
        if (!hasFriendlyRecap(u)) hangingFree = true;
        if (rt !== 'k' && VALUES[rt] < moverVal) lostToLower = true;
        if (rt !== 'k' && VALUES[rt] <= moverVal) lostToEqual = true;
      }
    } else {
      const atks = squareAttackers(afterBoard, f.toFile, f.toRank, enemy);
      const defs = squareAttackers(afterBoard, f.toFile, f.toRank, color).length;
      for (const a of atks) {
        if (a.type !== 'k' && VALUES[a.type] < minRecapVal) minRecapVal = VALUES[a.type];
        if (!defs) hangingFree = true;
        if (a.type !== 'k' && VALUES[a.type] < moverVal) lostToLower = true;
        if (a.type !== 'k' && VALUES[a.type] <= moverVal) lostToEqual = true;
      }
    }
    const canRecapture = afterMoves ? recaptures.length > 0 : squareAttackers(afterBoard, f.toFile, f.toRank, enemy).length > 0;
    const moverNoEqualLoss = !hangingFree && !lostToEqual;
    const moverSafeNotHung = !hangingFree && (!lostToLower || (cp != null && cp >= 300));
    const moverStrictlySafe = !hangingFree && !lostToLower;
    const attackerSq = [f.toFile, f.toRank];

    // e. Discovered check / double check
    const disc = detectDiscoveredCheck(beforeBoard, afterBoard, f, color, enemy);
    if (disc) {
      if (disc.doubleCheck) {
        if (ko) {
          t = f.promotion
            ? `${proKo}${josa(proKo, '으로/로')} 승진하며 더블 체크를 걸어 상대 킹을 강제로 움직이게 합니다.`
            : '더블 체크를 걸어 상대 킹이 반드시 움직이게 합니다.';
        } else {
          t = f.promotion
            ? `Deliver a double check by promoting to a ${f.promotion} so the enemy king is forced to move.`
            : 'Deliver a double check so the enemy king is forced to move.';
        }
      } else if (f.promotion && f.captured) {
        t = ko
          ? `${capKo}${josa(capKo, '을/를')} 잡고 ${proKo}${josa(proKo, '으로/로')} 승진하며 디스커버드 체크를 겁니다.`
          : `Capture the ${f.captured} and promote to a ${f.promotion} to unleash a discovered check on the enemy king.`;
      } else if (f.promotion && f.threatens) {
        t = ko
          ? `${proKo}${josa(proKo, '으로/로')} 승진해 디스커버드 체크를 걸면서 상대 ${thrKo}${josa(thrKo, '을/를')} 공격합니다.`
          : `Promote to a ${f.promotion} to unleash a discovered check while attacking the enemy ${f.threatens}.`;
      } else if (f.promotion) {
        t = ko
          ? `폰을 ${proKo}${josa(proKo, '으로/로')} 승진시키며 상대 킹에 디스커버드 체크를 겁니다.`
          : `Promote the pawn to a ${f.promotion} and unleash a discovered check on the enemy king.`;
      } else if (f.captured) {
        t = ko
          ? `${capKo}${josa(capKo, '을/를')} 잡으면서 상대 킹에 디스커버드 체크를 겁니다.`
          : `Capture the ${f.captured} while unleashing a discovered check on the enemy king.`;
      } else if (f.threatens) {
        t = ko
          ? `디스커버드 체크를 걸면서 ${movKo}${josa(movKo, '으로/로')} 상대 ${thrKo}${josa(thrKo, '을/를')} 공격합니다.`
          : `Unleash a discovered check while your ${f.piece} attacks the enemy ${f.threatens}.`;
      } else {
        t = ko
          ? `${movKo}${josa(movKo, '을/를')} 옮겨 상대 킹에 디스커버드 체크를 겁니다.`
          : `Move your ${f.piece} to unleash a discovered check against the enemy king.`;
      }
    }

    // f. Fork (>=2 qualifying enemy targets; avoid false-positive hangs)
    if (!t && !f.castle && moverNoEqualLoss) {
      const fork = detectFork(afterBoard, f, color, enemy, recaptures, afterMoves);
      if (fork) {
        const p1 = NAMES[fork.targets[0].tt], p2 = NAMES[fork.targets[1].tt];
        if (ko) {
          const kp1 = kp(p1), kp2 = kp(p2);
          t = kp1 === kp2
            ? `상대 ${kp1} 둘을 동시에 포크해 기물 이득을 노립니다.`
            : `상대 ${kp1}${josa(kp1, '과/와')} ${kp2}${josa(kp2, '을/를')} 동시에 포크해 기물 이득을 노립니다.`;
        } else {
          t = p1 === p2 ? `Fork the enemy ${p1}s to win material.` : `Fork the enemy ${p1} and ${p2} to win material.`;
        }
      }
    }

    // g. Winning / free capture
    if (!t && f.captured) {
      const pvGain = pvMaterialGain(fen, pv, color);
      const downHeavy = cp != null && cp <= -150;
      if (!canRecapture) {
        if (ko) {
          t = downHeavy
            ? `${toSq}의 ${capKo}${josa(capKo, '을/를')} 잡아 기물 열세를 만회합니다.`
            : `${toSq}에 있는 무방비 ${capKo}${josa(capKo, '을/를')} 잡습니다.`;
        } else {
          t = downHeavy
            ? `Capture the ${f.captured} on ${toSq} to win back material.`
            : `Win the undefended ${f.captured} on ${toSq}.`;
        }
      } else if (f.capturedValue > moverVal && effectiveType !== 'k') {
        if (ko) {
          t = downHeavy
            ? `${toSq}의 ${capKo}${josa(capKo, '을/를')} 잡아 기물을 되찾습니다.`
            : `${toSq}의 ${capKo}${josa(capKo, '을/를')} 잡아 기물 이득을 봅니다.`;
        } else {
          t = downHeavy
            ? `Capture the ${f.captured} on ${toSq} to win back material.`
            : `Capture the ${f.captured} on ${toSq} to win material.`;
        }
      } else if (pvGain > 0) {
        if (ko) {
          t = downHeavy
            ? `${capKo}${josa(capKo, '을/를')} 잡아 기물 차이를 좁힙니다.`
            : `${capKo}${josa(capKo, '을/를')} 잡아 기물 이득을 얻습니다.`;
        } else {
          t = downHeavy
            ? `Capture the ${f.captured} to win back material.`
            : `Capture the ${f.captured} to gain material.`;
        }
      } else if (f.capturedValue === moverVal && pvGain <= 0) {
        if (f.capturedValue >= 3) {
          t = ko
            ? `${capKo}${josa(capKo, '을/를')} 교환해 판을 단순화합니다.`
            : `Capture the ${f.captured} to trade pieces and simplify.`;
        } else {
          if (ko) {
            t = f.enPassant
              ? '앙파상으로 폰을 교환해 열린 라인을 만듭니다.'
              : '폰을 교환해 공격 라인을 엽니다.';
          } else {
            t = f.enPassant
              ? 'Capture the pawn en passant to trade pawns and open lines.'
              : 'Capture the pawn to trade pawns and open lines.';
          }
        }
      } else if (f.capturedValue >= moverVal) {
        t = ko
          ? `${capKo}${josa(capKo, '을/를')} 잡아 기물 우위를 얻습니다.`
          : `Capture the ${f.captured} to gain material.`;
      } else if (f.check) {
        t = ko
          ? `체크와 함께 ${capKo}${josa(capKo, '을/를')} 잡아 상대 킹을 노출시킵니다.`
          : `Capture the ${f.captured} with check to expose the enemy king.`;
      } else {
        t = ko
          ? `${capKo}${josa(capKo, '을/를')} 잡아 상대 진영을 흔듭니다.`
          : `Capture the ${f.captured} to disrupt the enemy position.`;
      }
    }

    // h. Pin / Skewer
    if (!t && moverNoEqualLoss) {
      const ps = detectPinOrSkewer(afterBoard, f, color, enemy, toSq, recaptures, moverVal);
      if (ps?.kind === 'skewer') {
        if (ko) {
          const p1 = kp(NAMES[ps.first]), p2 = kp(NAMES[ps.second]);
          t = `상대 ${p1}${josa(p1, '을/를')} 스큐어로 겨냥해 뒤의 ${p2}${josa(p2, '을/를')} 노립니다.`;
        } else {
          t = `Skewer the enemy ${NAMES[ps.first]} to win the ${NAMES[ps.second]} behind it.`;
        }
      } else if (ps?.kind === 'pin') {
        if (ko) {
          const p1 = kp(NAMES[ps.first]), p2 = kp(NAMES[ps.second]);
          t = `상대 ${p1}${josa(p1, '을/를')} ${p2} 앞에 핀으로 묶어 움직임을 제한합니다.`;
        } else {
          t = `Pin the ${NAMES[ps.first]} to the ${NAMES[ps.second]} to restrict its movement.`;
        }
      }
    }

    // i. Saves an attacked piece (non-pawn, non-king attacked dangerously before move, strictly safe after)
    if (!t && !f.castle && f.type !== 'p' && f.type !== 'k' && moverStrictlySafe) {
      const beforeAtks = squareAttackers(beforeBoard, f.fromFile, f.fromRank, enemy).filter((a) => {
        const b = beforeBoard.map((row) => row.slice());
        b[f.fromRank][f.fromFile] = b[a.r][a.f];
        b[a.r][a.f] = null;
        return !inCheck(b, enemy);
      });
      const defendedBefore = squareAttackers(beforeBoard, f.fromFile, f.fromRank, color).length > 0;
      const dangerouslyAttacked = beforeAtks.some((a) => (a.type !== 'k' && VALUES[a.type] < moverVal) || !defendedBefore);
      if (dangerouslyAttacked) {
        t = ko
          ? `공격받는 ${movKo}${josa(movKo, '을/를')} 안전한 ${toSq} 칸으로 피합니다.`
          : `Save your attacked ${f.piece} by moving it to safety on ${toSq}.`;
      }
    }

    // j. Promotion with check / Castling with check / Check with threat / Check
    if (!t && f.check) {
      if (f.promotion) {
        t = ko
          ? `체크와 함께 폰을 ${proKo}${josa(proKo, '으로/로')} 승진시켜 큰 기물 우위를 얻습니다.`
          : `Promote the pawn to a ${f.promotion} with check for a decisive surge in material.`;
      } else if (f.castle) {
        t = ko
          ? `체크를 걸며 ${f.castle === 'kingside' ? '킹사이드' : '퀸사이드'} 캐슬링으로 킹을 지키고 주도권을 잡습니다.`
          : `Castle ${f.castle} with check to tuck your king safely and seize the initiative.`;
      } else if (f.threatens && moverSafeNotHung) {
        t = ko
          ? `체크로 응수를 강제하면서 상대 ${thrKo}${josa(thrKo, '을/를')} 동시에 공격합니다.`
          : `Give check to force a reply while attacking the ${f.threatens}.`;
      } else {
        t = ko
          ? '체크를 걸어 상대 응수를 강제하며 주도권을 유지합니다.'
          : 'Give check to force a reply and keep the initiative.';
      }
    }

    // k. Promotion / Passed pawn push
    if (!t && f.promotion) {
      t = ko
        ? `폰을 ${proKo}${josa(proKo, '으로/로')} 승진시켜 결정적인 기물 우위를 확보합니다.`
        : `Promote the pawn to a ${f.promotion} for an immediate, decisive surge in material.`;
    }
    if (!t && isPassedPawnPush(afterBoard, f, enemy) && (!hangingFree || (cp != null && cp >= 150))) {
      t = ko
        ? `${FILES[f.toFile]}열의 패스트 폰을 승진 칸으로 전진시킵니다.`
        : `Advance your passed pawn toward promotion on the ${FILES[f.toFile]}-file.`;
    }

    // l. Direct threat
    if (!t && f.threatens && moverSafeNotHung) {
      t = ko
        ? `${movKo}${josa(movKo, '으로/로')} 상대 ${thrKo}${josa(thrKo, '을/를')} 공격해 후퇴를 강요합니다.`
        : `Attack the enemy ${f.threatens} with your ${f.piece} to force a retreat.`;
    }

    // m. Only move / forcing move (rank-1 >= 150cp better than rank-2)
    if (!t && isTopLine && lineList.length >= 2 && typeof lineList[0]?.evalCp === 'number' && typeof lineList[1]?.evalCp === 'number' &&
      lineList[0].evalCp - lineList[1].evalCp >= 150) {
      t = ko
        ? '유일하게 건전한 수입니다—다른 수는 큰 손실을 봅니다.'
        : 'Only sound move—alternatives lose significant ground.';
    }

    // n. Vibe-aware explanations (gimmicky, aggressive, defensive, chaotic, dominate)
    const vibeMode = mode === 'solid' ? 'defensive' : mode;
    const underPressure = cp != null && cp <= -300 && !f.captured && !f.check;
    const g = getIdea(idea, lang);
    if (!t && vibeMode === 'gimmicky' && !underPressure) {
      t = g ? g.tip : (ko
        ? `상대의 허를 찌르면서도 건전한 ${movKo} 변칙 수를 둡니다.`
        : `Play an offbeat ${f.piece} line that surprises your opponent while staying sound.`);
    } else if (!t && vibeMode === 'aggressive' && !underPressure) {
      t = g ? g.tip : (ko
        ? `${movKo}${josa(movKo, '으로/로')} 적극 전진해 공격 압박을 높입니다.`
        : `Press forward actively with your ${f.piece} to build attacking pressure.`);
    } else if (!t && vibeMode === 'defensive') {
      if (g) t = g.tip;
      else if (f.castle) t = ko
        ? '캐슬링으로 킹을 상대 위협에서 안전하게 피신시킵니다.'
        : 'Castle now to tuck your king safely away from enemy threats.';
      else if (underPressure) t = ko
        ? `압박 속에서도 약한 칸을 가리고 ${movKo}${josa(movKo, '으로/로')} 탄탄히 수비합니다.`
        : `Stay solid under pressure by shielding weak squares and defending with your ${f.piece}.`;
      else if (f.develops) t = ko
        ? `무리 없이 ${movKo}${josa(movKo, '을/를')} 안전한 칸으로 전개해 수비를 굳힙니다.`
        : `Develop your ${f.piece} smoothly onto a safe square to reinforce your defense.`;
      else t = ko
        ? `${movKo}${josa(movKo, '으로/로')} 핵심 칸을 지키며 킹과 진영을 보호합니다.`
        : `Keep your ${f.piece} guarding key squares to protect your king and structure.`;
    } else if (!t && vibeMode === 'chaotic' && !underPressure) {
      if (g) t = g.tip;
      else if (f.check) t = ko
        ? `${movKo} 체크로 판을 흔들어 복합적인 전술 변수를 만듭니다.`
        : `Deliver check with your ${f.piece} to spark sharp tactical complications.`;
      else t = ko
        ? `${movKo}${josa(movKo, '으로/로')} 다중 위협을 걸어 치열한 혼전을 만듭니다.`
        : `Create overlapping threats with your ${f.piece} to drive sharp tactical chaos.`;
    } else if (!t && (vibeMode === 'dominate' || suppressMate) && !underPressure) {
      if (f.type !== 'p' && idea === 'passed-pawn-push') t = ko
        ? '패스트 폰의 승진 경로를 열어 새 퀸 승진을 준비합니다.'
        : 'Clear the promotion path so your passed pawn can race toward a new queen.';
      else if (g) t = g.tip;
      else if (f.promotion === 'queen') t = ko
        ? '폰을 퀸으로 승진시켜 기물 차이를 결정적으로 벌립니다.'
        : 'Promote your pawn to a queen to widen your material lead decisively.';
      else if (f.captured) t = ko
        ? `${capKo}${josa(capKo, '을/를')} 잡아 기물 격차를 더 벌립니다.`
        : `Capture the ${f.captured} to widen your material advantage.`;
      else if (f.type === 'p') t = ko
        ? '폰을 전진시켜 새 퀸 승진을 준비합니다.'
        : 'Push your pawn forward toward promotion to build toward extra queens.';
      else t = ko
        ? `${movKo}${josa(movKo, '으로/로')} 기물 차이를 벌리고 퀸 승진을 준비합니다.`
        : `Press your advantage with your ${f.piece} to build toward extra queens.`;
    }

    // o. Opening & positional principles
    if (!t) {
      if (f.castle) {
        t = ko
          ? '캐슬링으로 킹을 폰 방패 뒤에 숨기고 룩을 경기에 투입합니다.'
          : 'Castle now to tuck your king safely behind pawns and bring the rook into play.';
      } else if (underPressure) {
        t = ko
          ? `압박 속에서도 약한 칸을 가리고 ${movKo}${josa(movKo, '으로/로')} 탄탄히 수비합니다.`
          : `Stay solid under pressure by shielding weak squares and defending with your ${f.piece}.`;
      } else if (f.develops) {
        t = ko
          ? `${movKo}${josa(movKo, '을/를')} 전개해 중앙 칸을 장악하고 캐슬링 공간을 확보합니다.`
          : `Develop your ${f.piece} off its starting square to control central squares and clear space to castle.`;
      } else if (f.type === 'p' && f.centre) {
        t = ko
          ? '폰으로 중앙 공간을 확보해 기물들의 전개 길을 엽니다.'
          : 'Stake out central space with your pawn to open lines for your minor pieces.';
      } else if (f.type === 'r') {
        const { mine, opp } = filePawnCounts(afterBoard, f.toFile, color);
        const fileChar = FILES[f.toFile];
        const relRank = color === 'w' ? f.toRank : 7 - f.toRank;
        if (f.fromFile !== f.toFile && mine === 0 && opp === 0) {
          t = ko
            ? `열린 ${fileChar}열에 룩을 배치해 핵심 라인을 장악합니다.`
            : `Place your rook on the open ${fileChar}-file to control key squares.`;
        } else if (f.fromFile !== f.toFile && mine === 0 && opp > 0) {
          t = ko
            ? `반열린 ${fileChar}열에 룩을 두어 상대 폰을 압박합니다.`
            : `Place your rook on the semi-open ${fileChar}-file to target the enemy pawn.`;
        } else if (relRank === 6) {
          t = ko
            ? '7랭크로 룩을 침투시켜 상대 기물들을 묶어둡니다.'
            : 'Invade the seventh rank with your rook to tie down the enemy pieces.';
        } else {
          t = ko
            ? '기물 조화를 유지하며 룩을 더 활발한 칸으로 재배치합니다.'
            : 'Reposition your rook to a more active square that keeps your pieces coordinated.';
        }
      } else if (f.type === 'k' && f.pieceCount <= 12) {
        t = ko
          ? '엔드게임에서 킹을 전선으로 올려 폰을 지원하고 핵심 칸을 장악합니다.'
          : 'Activate your king in the endgame to support your pawns and control key squares.';
      } else if (f.type === 'k') {
        t = ko
          ? '상대 위협에서 벗어나 킹을 더 안전한 칸으로 옮깁니다.'
          : 'Step your king to a safer square away from enemy threats.';
      } else if (f.centre) {
        t = ko
          ? `${movKo}${josa(movKo, '을/를')} 중앙에 배치해 훨씬 많은 칸을 통제합니다.`
          : `Place your ${f.piece} in the centre where it controls far more squares.`;
      } else if (f.type === 'p') {
        const centralBand = f.toFile >= 2 && f.toFile <= 5 && ((color === 'w' && f.toRank >= 2 && f.toRank <= 4) || (color === 'b' && f.toRank >= 3 && f.toRank <= 5));
        if (ko) {
          t = centralBand
            ? '폰을 전진시켜 공간을 넓히고 아군 기물을 지원합니다.'
            : '폰을 전진시켜 공간을 확보하고 상대 기물의 움직임을 제한합니다.';
        } else {
          t = centralBand
            ? 'Advance your pawn to claim space and support your pieces.'
            : 'Push your pawn to gain space and restrict the enemy pieces.';
        }
      } else {
        t = ko
          ? `${movKo}${josa(movKo, '을/를')} 더 활발한 칸으로 옮겨 기물 조화를 높입니다.`
          : `Reposition your ${f.piece} to a more active square that keeps your pieces coordinated.`;
      }
    }
  } else {
    // No valid moveFacts (missing/invalid FEN or move)
    const vibeMode = mode === 'solid' ? 'defensive' : mode;
    const g = getIdea(idea, lang);
    if (isTopLine && lineList.length >= 2 && typeof lineList[0]?.evalCp === 'number' && typeof lineList[1]?.evalCp === 'number' &&
      lineList[0].evalCp - lineList[1].evalCp >= 150) {
      t = ko
        ? '유일하게 건전한 수입니다—다른 수는 큰 손실을 봅니다.'
        : 'Only sound move—alternatives lose significant ground.';
    } else if (vibeMode === 'gimmicky' && !(cp != null && cp <= -300)) {
      t = g ? g.tip : (ko
        ? '건전함을 유지하면서 상대의 허를 찌르는 변칙적인 수를 둡니다.'
        : 'Play an offbeat line that surprises your opponent while staying sound.');
    } else if (vibeMode === 'aggressive' && !(cp != null && cp <= -300)) {
      t = g ? g.tip : (ko
        ? '적극적으로 전진해 주도권을 쥐고 상대 킹을 압박합니다.'
        : 'Press forward actively to seize the initiative and challenge the enemy king.');
    } else if (vibeMode === 'defensive') {
      t = g ? g.tip : (ko
        ? '약한 칸과 킹을 보호하고 기물 조화를 탄탄히 유지합니다.'
        : 'Protect weak squares, shield your king, and keep pieces solidly coordinated.');
    } else if (vibeMode === 'chaotic' && !(cp != null && cp <= -300)) {
      t = g ? g.tip : (ko
        ? '건전한 범위에서 다중 위협을 심어 치열한 전술 혼전을 엽니다.'
        : 'Plant overlapping threats to spark sharp tactical chaos while staying sound.');
    } else if ((vibeMode === 'dominate' || suppressMate) && !(cp != null && cp <= -300)) {
      t = g ? g.tip : (ko
        ? '기물 차이를 최대한 벌리고 폰을 퀸으로 승진시켜 압도합니다.'
        : 'Widen your material lead and push pawns toward extra queens.');
    } else if (cp != null && cp <= -300) {
      t = ko
        ? '압박 속에서도 약한 칸을 가리고 기물들로 탄탄히 수비합니다.'
        : 'Stay solid under pressure by shielding weak squares and defending with your pieces.';
    } else {
      t = ko
        ? '킹을 안전하게 지키면서 기물을 유리한 칸에 배치하세요.'
        : 'Claim active squares with your pieces while keeping your king well protected.';
    }
  }

  return out(t);
}

function clampOppIntent(text, maxWords = OPP_INTENT_MAX_WORDS) {
  if (typeof text !== 'string') return '';
  let t = text.replace(/\s+/g, ' ').trim();
  if (!t) return '';
  const words = t.split(' ').filter(Boolean);
  if (words.length > maxWords) {
    t = words.slice(0, maxWords).join(' ').replace(/[,;:\s—-]+$/, '');
    if (!/[.!?。！？]$/.test(t)) t += '.';
  }
  return t;
}

function canPieceReach(board, f1, r1, f2, r2, t) {
  const df = f2 - f1, dr = r2 - r1;
  if (!df && !dr) return false;
  if (t === 'n') return df * df + dr * dr === 5;
  if (t === 'k') return Math.abs(df) <= 1 && Math.abs(dr) <= 1;
  const adf = Math.abs(df), adr = Math.abs(dr);
  if (t === 'b' && adf !== adr) return false;
  if (t === 'r' && df !== 0 && dr !== 0) return false;
  if (t === 'q' && adf !== adr && df !== 0 && dr !== 0) return false;
  const sf = Math.sign(df), sr = Math.sign(dr);
  for (let x = f1 + sf, y = r1 + sr; x !== f2 || y !== r2; x += sf, y += sr) {
    if (board[y][x]) return false;
  }
  return true;
}

function applyLegalUciFast(pos, u) {
  if (!pos) return null;
  const f1 = u.charCodeAt(0) - 97;
  const r1 = u.charCodeAt(1) - 49;
  const f2 = u.charCodeAt(2) - 97;
  const r2 = u.charCodeAt(3) - 49;
  const promoChar = u[4] || null;
  const { board, turn: color, castling, ep } = pos;
  const piece = board[r1]?.[f1];
  if (!piece || colorOf(piece) !== color) return null;
  const t = piece.toLowerCase();
  const promoting = t === 'p' && (r2 === 7 || r2 === 0);
  if (!promoting && promoChar) return null;
  const promo = promoting ? (promoChar || 'q') : null;
  const target = board[r2][f2];
  if (target && colorOf(target) === color) return null;

  let isEp = false;
  let isCastle = false;
  if (t === 'p') {
    const dr = color === 'w' ? 1 : -1;
    if (f1 === f2) {
      if (target) return null;
      if (r2 === r1 + dr) { /* single push */ }
      else if (r1 === (color === 'w' ? 1 : 6) && r2 === r1 + 2 * dr && board[r1 + dr][f1] === null) { /* double push */ }
      else return null;
    } else if (Math.abs(f2 - f1) === 1 && r2 === r1 + dr) {
      if (target) { /* normal pawn capture */ }
      else if (sqName(f2, r2) === ep && r2 === (color === 'w' ? 5 : 2)) isEp = true;
      else return null;
    } else {
      return null;
    }
  } else if (t === 'k' && Math.abs(f2 - f1) === 2 && r1 === r2) {
    const homeR = color === 'w' ? 0 : 7;
    if (f1 !== 4 || r1 !== homeR || inCheck(board, color)) return null;
    const dir = f2 > f1 ? 1 : -1;
    const right = color === 'w' ? (dir === 1 ? 'K' : 'Q') : (dir === 1 ? 'k' : 'q');
    const rookF = dir === 1 ? 7 : 0;
    if (!castling.includes(right) || board[r1][rookF] !== (color === 'w' ? 'R' : 'r')) return null;
    const between = dir === 1 ? [5, 6] : [1, 2, 3];
    for (let i = 0; i < between.length; i++) if (board[r1][between[i]]) return null;
    for (const x of [f1 + dir, f2]) {
      const b = board.map((row) => row.slice());
      b[r1][x] = piece;
      b[r1][f1] = null;
      if (inCheck(b, color)) return null;
    }
    isCastle = true;
  } else if (!canPieceReach(board, f1, r1, f2, r2, t)) {
    return null;
  }

  const afterBoard = board.map((row) => row.slice());
  if (isEp) afterBoard[r1][f2] = null;
  afterBoard[r2][f2] = promo ? (color === 'w' ? promo.toUpperCase() : promo) : piece;
  afterBoard[r1][f1] = null;
  if (isCastle) {
    const rf = f2 > f1 ? 7 : 0;
    afterBoard[r2][f2 > f1 ? 5 : 3] = afterBoard[r2][rf];
    afterBoard[r2][rf] = null;
  } else if (inCheck(afterBoard, color)) {
    return null;
  }
  return afterBoard;
}

function legalRecaptures(board, tx, ty, moverColor) {
  const out = [];
  const toSq = sqName(tx, ty);
  for (const a of squareAttackers(board, tx, ty, moverColor)) {
    const p = board[a.r][a.f];
    const b = board.map((row) => row.slice());
    const promoting = a.type === 'p' && (ty === 7 || ty === 0);
    b[ty][tx] = promoting ? (moverColor === 'w' ? 'Q' : 'q') : p;
    b[a.r][a.f] = null;
    if (inCheck(b, moverColor)) continue;
    const base = sqName(a.f, a.r) + toSq;
    if (promoting) {
      for (const pr of ['q', 'r', 'b', 'n']) out.push(base + pr);
    } else {
      out.push(base);
    }
  }
  return out;
}

/**
 * Pure 0ms opponent last-move intent explanation (0 Stockfish calls, <= 16 words, 1 line).
 * Returns `{ san, text }` or `null` on invalid FEN / UCI / illegal move. Never throws.
 */
export function explainOpponentMove(fenBefore, uci, opts = {}) {
  try {
    if (typeof fenBefore !== 'string' || typeof uci !== 'string') return null;
    const u = uci.trim().toLowerCase();
    if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(u)) return null;
    const pos = parseFen(fenBefore);
    if (!pos) return null;
    const afterBoard = applyLegalUciFast(pos, u);
    if (!afterBoard) return null;
    const f = moveFacts(fenBefore, u);
    if (!f) return null;

    const lang = normalizeLang(opts?.lang);
    const ko = lang === 'ko';
    const kp = (p) => pieceName(p, 'ko');
    const isMate = f.check && (
      f.mate && f.type === 'p' && Math.abs(f.toRank - f.fromRank) === 2
        ? legalMoves(applyMove(fenBefore, u)).length === 0
        : f.mate
    );
    const san = isMate && !f.san.endsWith('#')
      ? f.san.replace(/\+?$/, '#')
      : (!isMate && f.san.endsWith('#') ? f.san.slice(0, -1) + (f.check ? '+' : '') : f.san);

    const beforeBoard = pos.board;
    const oppColor = f.color;
    const userColor = oppColor === 'w' ? 'b' : 'w';
    const toSq = sqName(f.toFile, f.toRank);
    const promoType = f.promotion ? Object.entries(NAMES).find(([, n]) => n === f.promotion)?.[0] || null : null;
    const effectiveType = promoType || f.type;
    const moverVal = VALUES[effectiveType] ?? 0;
    const movKo = kp(f.piece);
    const capKo = f.captured ? kp(f.captured) : '';
    const proKo = f.promotion ? kp(f.promotion) : '';

    const prefix = (clause) => clampOppIntent(ko ? `상대 ${san} — ${clause}` : `Opp played ${san} — ${clause}`);

    // 1. Checkmate
    if (isMate) {
      return {
        san,
        text: prefix(ko ? '당신의 킹을 체크메이트합니다.' : 'delivers checkmate.'),
      };
    }

    // 2. Promotion
    if (f.promotion) {
      const clause = f.check
        ? (ko ? `당신의 킹을 체크하며 ${proKo}${josa(proKo, '으로/로')} 승진합니다.` : `promotes to a ${f.promotion} with check.`)
        : (ko ? `폰을 ${proKo}${josa(proKo, '으로/로')} 승진시킵니다.` : `promotes a pawn to a ${f.promotion}.`);
      return { san, text: prefix(clause) };
    }

    // Safety & tactical context on afterBoard
    const recaptures = legalRecaptures(afterBoard, f.toFile, f.toRank, userColor);
    const hasOppRecap = (rUci) => {
      const ff = rUci.charCodeAt(0) - 97;
      const fr = rUci.charCodeAt(1) - 49;
      const rp = afterBoard[fr]?.[ff];
      if (!rp) return false;
      const b = afterBoard.map((row) => row.slice());
      const pr = rUci[4];
      b[f.toRank][f.toFile] = pr ? (userColor === 'w' ? pr.toUpperCase() : pr) : rp;
      b[fr][ff] = null;
      for (const oa of squareAttackers(b, f.toFile, f.toRank, oppColor)) {
        const b2 = b.map((row) => row.slice());
        const op = b2[oa.r][oa.f];
        b2[f.toRank][f.toFile] = (oa.type === 'p' && (f.toRank === 0 || f.toRank === 7))
          ? (oppColor === 'w' ? 'Q' : 'q')
          : op;
        b2[oa.r][oa.f] = null;
        if (!inCheck(b2, oppColor)) return true;
      }
      return false;
    };
    let hangingFree = false, lostToLower = false, lostToEqual = false;
    const seenRecapFrom = new Set();
    for (const rUci of recaptures) {
      const fromSq = rUci.slice(0, 2);
      if (seenRecapFrom.has(fromSq)) continue;
      seenRecapFrom.add(fromSq);
      const rp = afterBoard[rUci.charCodeAt(1) - 49]?.[rUci.charCodeAt(0) - 97];
      const rt = rp ? rp.toLowerCase() : null;
      if (!rt) continue;
      if (!hasOppRecap(rUci)) hangingFree = true;
      if (rt !== 'k' && VALUES[rt] < moverVal) lostToLower = true;
      if (rt !== 'k' && VALUES[rt] <= moverVal) lostToEqual = true;
    }
    const canRecapture = recaptures.length > 0;
    const moverSafe = !hangingFree && !lostToLower;
    const moverNoEqualLoss = !hangingFree && !lostToEqual;

    // Best attacked user piece from the landing square
    const movedPieceAfter = afterBoard[f.toRank]?.[f.toFile];
    let bestTarget = null;
    if (!f.castle && movedPieceAfter) {
      for (const [tx, ty] of attacks(afterBoard, f.toFile, f.toRank, movedPieceAfter)) {
        const tp = afterBoard[ty][tx];
        if (!tp || colorOf(tp) !== userColor) continue;
        const tType = tp.toLowerCase();
        if (tType === 'k') continue;
        const tVal = VALUES[tType];
        const undef = squareAttackers(afterBoard, tx, ty, userColor).length === 0;
        if (!undef && tVal <= moverVal && !(moverSafe && tVal >= 3)) continue;
        const prio = (undef && tVal >= 3 ? 120 : tVal > moverVal ? 100 : undef ? 70 : 35) + tVal * 5;
        if (!bestTarget || prio > bestTarget.prio) {
          bestTarget = { type: tType, name: NAMES[tType], sq: sqName(tx, ty), val: tVal, undef, prio };
        }
      }
    }

    // 3. Discovered check / Fork / Skewer / Pin
    const disc = detectDiscoveredCheck(beforeBoard, afterBoard, f, oppColor, userColor);
    if (disc) {
      const clause = disc.doubleCheck
        ? (ko ? '당신의 킹에 더블 체크를 겁니다.' : 'delivers a double check on your king.')
        : (ko ? '당신의 킹에 디스커버드 체크를 겁니다.' : 'unleashes a discovered check on your king.');
      return { san, text: prefix(clause) };
    }

    if (!f.castle && moverNoEqualLoss) {
      const fork = detectFork(afterBoard, f, oppColor, userColor, recaptures, true);
      if (fork) {
        const p1 = NAMES[fork.targets[0].tt];
        const p2 = NAMES[fork.targets[1].tt];
        const kp1 = kp(p1);
        const kp2 = kp(p2);
        const clause = p1 === p2
          ? (ko ? `당신의 ${kp1} 둘을 동시에 포크합니다.` : `forks two of your ${p1}s.`)
          : (ko ? `당신의 ${kp1}${josa(kp1, '과/와')} ${kp2}${josa(kp2, '을/를')} 동시에 포크합니다.` : `forks your ${p1} and ${p2}.`);
        return { san, text: prefix(clause) };
      }

      const ps = detectPinOrSkewer(afterBoard, f, oppColor, userColor, toSq, recaptures, moverVal);
      if (ps?.kind === 'skewer') {
        const p1 = NAMES[ps.first], p2 = NAMES[ps.second];
        const kp1 = kp(p1), kp2 = kp(p2);
        return {
          san,
          text: prefix(ko
            ? `당신의 ${kp1}${josa(kp1, '을/를')} 스큐어해 뒤의 ${kp2}${josa(kp2, '을/를')} 노립니다.`
            : `skewers your ${p1} to win your ${p2}.`),
        };
      }
      if (ps?.kind === 'pin') {
        const p1 = NAMES[ps.first], p2 = NAMES[ps.second];
        const kp1 = kp(p1), kp2 = kp(p2);
        return {
          san,
          text: prefix(ko
            ? `당신의 ${kp1}${josa(kp1, '을/를')} ${kp2}에 핀으로 묶습니다.`
            : `pins your ${p1} to your ${p2}.`),
        };
      }
    }

    // 4. Check (with capture, secondary target, development, or pure check)
    if (f.check) {
      let clause;
      if (f.captured) {
        clause = ko
          ? `당신의 ${capKo}${josa(capKo, '을/를')} 잡으며 체크합니다.`
          : `takes your ${f.captured} with check.`;
      } else if (bestTarget && bestTarget.val >= 3) {
        const tKo = kp(bestTarget.name);
        clause = ko
          ? `당신의 킹을 체크하며 ${bestTarget.sq} ${tKo}${josa(tKo, '을/를')} 노립니다.`
          : `checks your king and targets your ${bestTarget.sq} ${bestTarget.name}.`;
      } else if (f.develops) {
        clause = ko
          ? '기물을 전개하며 당신의 킹에 체크합니다.'
          : 'develops with check to seize the initiative.';
      } else {
        clause = ko
          ? '당신의 킹에 체크를 걸어 응수를 강제합니다.'
          : 'checks your king to force a reply.';
      }
      return { san, text: prefix(clause) };
    }

    // 5. Capture (noting undefended / winning / trades / en passant / secondary threats)
    if (f.captured) {
      const see = canRecapture ? seeMoveGain(beforeBoard, f) : f.capturedValue;
      let clause;
      if (!canRecapture) {
        if (bestTarget && bestTarget.val >= 3 && moverSafe) {
          const tKo = kp(bestTarget.name);
          clause = ko
            ? `무방비 ${capKo}${josa(capKo, '을/를')} 잡고 당신의 ${bestTarget.sq} ${tKo}${josa(tKo, '을/를')} 겨냥합니다.`
            : `takes your free ${f.captured} and threatens your ${bestTarget.sq} ${bestTarget.name}.`;
        } else if (f.enPassant) {
          const capSq = sqName(f.toFile, f.fromRank);
          clause = ko
            ? `${capSq}의 무방비 폰을 앙파상으로 잡습니다.`
            : `takes your undefended ${capSq} pawn en passant.`;
        } else {
          clause = ko
            ? `${toSq}의 무방비 ${capKo}${josa(capKo, '을/를')} 공짜로 잡습니다.`
            : `takes your undefended ${f.captured} on ${toSq}.`;
        }
      } else if (see > 0 || f.capturedValue > moverVal) {
        if (f.captured === 'rook' && moverVal === 3 && see === 2) {
          clause = ko
            ? `${toSq}에서 익스체인지 이득을 거둡니다.`
            : `wins the exchange on ${toSq}.`;
        } else {
          clause = ko
            ? `당신의 ${capKo}${josa(capKo, '을/를')} 잡아 기물 이득을 봅니다.`
            : `wins material by capturing your ${f.captured}.`;
        }
      } else if (f.capturedValue === moverVal && f.capturedValue >= 3) {
        if (bestTarget && bestTarget.val >= 3 && moverSafe) {
          const tKo = kp(bestTarget.name);
          clause = ko
            ? `${capKo} 맞교환 후 당신의 ${bestTarget.sq} ${tKo}${josa(tKo, '을/를')} 압박합니다.`
            : `trades ${f.captured}s and attacks your ${bestTarget.sq} ${bestTarget.name}.`;
        } else {
          clause = ko
            ? `${toSq}에서 ${capKo}${josa(capKo, '을/를')} 맞교환합니다.`
            : `trades ${f.captured}s on ${toSq}.`;
        }
      } else if (f.captured === 'pawn' && f.type === 'p') {
        clause = ko
          ? `${f.enPassant ? '앙파상 ' : ''}폰 교환으로 라인을 엽니다.`
          : `exchanges pawns${f.enPassant ? ' en passant' : ''} to open lines.`;
      } else if (bestTarget && bestTarget.val >= 3 && (see === 0 || moverSafe)) {
        const tKo = kp(bestTarget.name);
        clause = ko
          ? `당신의 ${capKo}${josa(capKo, '을/를')} 잡고 ${bestTarget.sq} ${tKo}${josa(tKo, '을/를')} 노립니다.`
          : `takes your ${f.captured} and threatens your ${bestTarget.sq} ${bestTarget.name}.`;
      } else if (see < 0) {
        clause = ko
          ? `${toSq}에서 희생하며 당신의 진영을 흔듭니다.`
          : `sacrifices on ${toSq} to crack open your camp.`;
      } else {
        clause = ko
          ? `${toSq}에서 당신의 ${capKo}${josa(capKo, '을/를')} 잡습니다.`
          : `captures your ${f.captured} on ${toSq}.`;
      }
      return { san, text: prefix(clause) };
    }

    // 6. Castling
    if (f.castle) {
      return {
        san,
        text: prefix(ko
          ? `${f.castle === 'kingside' ? '킹사이드' : '퀸사이드'} 캐슬링으로 킹을 지키고 룩을 투입합니다.`
          : `castles ${f.castle} for king safety and rook activation.`),
      };
    }

    // 7. Direct attack on an undefended/valuable user piece or user king-zone target
    if (bestTarget) {
      const tKo = kp(bestTarget.name);
      let clause;
      if (f.develops) {
        clause = ko
          ? `${movKo} 전개 및 당신의 ${bestTarget.sq} ${tKo} 공격.`
          : `develops the ${f.piece} and attacks your ${bestTarget.sq} ${bestTarget.name}.`;
      } else if (bestTarget.undef && bestTarget.val >= 3) {
        clause = ko
          ? `당신의 무방비 ${bestTarget.sq} ${tKo}${josa(tKo, '을/를')} 노립니다.`
          : `attacks your undefended ${bestTarget.sq} ${bestTarget.name}.`;
      } else {
        clause = ko
          ? `당신의 ${bestTarget.sq} ${tKo}${josa(tKo, '을/를')} 직접 공격합니다.`
          : `attacks your ${bestTarget.sq} ${bestTarget.name}.`;
      }
      return { san, text: prefix(clause) };
    }

    const userKing = findKing(afterBoard, userColor);
    if (userKing && f.type !== 'p' && moverSafe && movedPieceAfter) {
      const [ukx, uky] = userKing;
      const kingCampMaxR = userColor === 'w' ? 2 : 7;
      const kingCampMinR = userColor === 'w' ? 0 : 5;
      const kzSquares = attacks(afterBoard, f.toFile, f.toRank, movedPieceAfter).filter(([kx, ky]) => (
        Math.max(Math.abs(kx - ukx), Math.abs(ky - uky)) <= 1
        && (kx !== ukx || ky !== uky)
        && ky >= kingCampMinR && ky <= kingCampMaxR
      ));
      const targetsWeakF = kzSquares.some(([kx, ky]) => (
        kx === 5 && ky === (userColor === 'w' ? 1 : 6) && afterBoard[ky][kx]?.toLowerCase() === 'p'
      ));
      if (kzSquares.length >= 2 || targetsWeakF) {
        const clause = f.develops
          ? (ko ? `${movKo} 전개로 당신의 킹 주변을 겨냥합니다.` : `develops the ${f.piece} and eyes your king zone.`)
          : (ko ? '당신의 킹 주변을 직접 압박합니다.' : 'targets your king zone for an attack.');
        return { san, text: prefix(clause) };
      }
    }

    // 8. Retreat / saving an attacked piece OR defending their own piece
    if (f.type !== 'p' && f.type !== 'k' && moverSafe) {
      const beforeAtks = squareAttackers(beforeBoard, f.fromFile, f.fromRank, userColor).filter((a) => {
        const b = beforeBoard.map((row) => row.slice());
        b[f.fromRank][f.fromFile] = b[a.r][a.f];
        b[a.r][a.f] = null;
        return !inCheck(b, userColor);
      });
      const defendedBefore = squareAttackers(beforeBoard, f.fromFile, f.fromRank, oppColor).length > 0;
      const dangerouslyAttacked = beforeAtks.some((a) => (a.type !== 'k' && VALUES[a.type] < moverVal) || !defendedBefore);
      if (dangerouslyAttacked) {
        const steppedBack = oppColor === 'w' ? f.toRank < f.fromRank : f.toRank > f.fromRank;
        const clause = steppedBack
          ? (ko ? `공격받던 ${movKo}${josa(movKo, '을/를')} 안전한 칸으로 뺍니다.` : `retreats their attacked ${f.piece} to safety.`)
          : (ko ? `위협받던 ${movKo}${josa(movKo, '을/를')} 안전한 칸으로 피합니다.` : `moves their threatened ${f.piece} to safety.`);
        return { san, text: prefix(clause) };
      }
    }

    // Check newly defended friendly piece (prioritize pieces under user attack or undefended before)
    if (movedPieceAfter && !f.castle) {
      const fromPieceBefore = beforeBoard[f.fromRank]?.[f.fromFile];
      const defendedNow = attacks(afterBoard, f.toFile, f.toRank, movedPieceAfter);
      let bestDef = null;
      for (const [dx, dy] of defendedNow) {
        if (dx === f.toFile && dy === f.toRank) continue;
        const dp = afterBoard[dy][dx];
        if (!dp || colorOf(dp) !== oppColor) continue;
        const dt = dp.toLowerCase();
        if (dt === 'k') continue;
        const wasAttacked = squareAttackers(beforeBoard, dx, dy, userColor).length > 0;
        const oppDefsBefore = squareAttackers(beforeBoard, dx, dy, oppColor).length;
        const wasAlreadyDefendedByMover = fromPieceBefore
          ? attacks(beforeBoard, f.fromFile, f.fromRank, fromPieceBefore).some(([ax, ay]) => ax === dx && ay === dy)
          : false;
        if (wasAlreadyDefendedByMover) continue;
        if (!wasAttacked && oppDefsBefore > 0) continue;
        const prio = (wasAttacked ? 100 : 20) + VALUES[dt] * 5 + (oppDefsBefore === 0 ? 15 : 0);
        if (!bestDef || prio > bestDef.prio) {
          bestDef = { type: dt, name: NAMES[dt], sq: sqName(dx, dy), wasAttacked, prio };
        }
      }
      if (bestDef && (bestDef.wasAttacked || (!f.develops && !f.centre && bestDef.prio >= 30))) {
        const dKo = kp(bestDef.name);
        let clause;
        if (f.develops) {
          clause = ko
            ? `${movKo} 전개 및 ${bestDef.sq} ${dKo} 수비.`
            : `develops the ${f.piece} and defends their ${bestDef.sq} ${bestDef.name}.`;
        } else if (bestDef.wasAttacked) {
          clause = ko
            ? `공격받는 ${bestDef.sq} ${dKo}${josa(dKo, '을/를')} 방어합니다.`
            : `defends their attacked ${bestDef.name} on ${bestDef.sq}.`;
        } else {
          clause = ko
            ? `무방비였던 ${bestDef.sq} ${dKo}${josa(dKo, '을/를')} 지켜줍니다.`
            : `defends their ${bestDef.name} on ${bestDef.sq}.`;
        }
        return { san, text: prefix(clause) };
      }
    }

    // 9. Passed pawn push
    if (isPassedPawnPush(afterBoard, f, userColor)) {
      return {
        san,
        text: prefix(ko ? '패스트 폰을 승진 쪽으로 전진시킵니다.' : 'pushes a passed pawn toward promotion.'),
      };
    }

    // 10. Development + center control
    if (f.develops) {
      const centerControl = movedPieceAfter
        ? attacks(afterBoard, f.toFile, f.toRank, movedPieceAfter).some(([x, y]) => (x === 3 || x === 4) && (y === 3 || y === 4))
        : false;
      const clause = (centerControl || f.centre)
        ? (ko ? `${movKo} 전개로 중앙 주도권을 다툽니다.` : `develops the ${f.piece} and fights for the center.`)
        : (ko ? `${movKo}${josa(movKo, '을/를')} 활발한 칸으로 전개합니다.` : `develops the ${f.piece} into active play.`);
      return { san, text: prefix(clause) };
    }

    if (f.type === 'p' && f.centre) {
      return {
        san,
        text: prefix(ko ? '중앙 폰 전진으로 공간을 확보합니다.' : 'stakes out central space with a pawn.'),
      };
    }

    // 11. Claiming an open / semi-open file or 7th rank (rook)
    if (f.type === 'r') {
      const { mine, opp } = filePawnCounts(afterBoard, f.toFile, oppColor);
      const fileChar = FILES[f.toFile];
      const relRank = oppColor === 'w' ? f.toRank : 7 - f.toRank;
      let clause;
      if (f.fromFile !== f.toFile && mine === 0 && opp === 0) {
        clause = ko
          ? `열린 ${fileChar}열에 룩을 배치해 라인을 장악합니다.`
          : `places a rook on the open ${fileChar}-file.`;
      } else if (f.fromFile !== f.toFile && mine === 0 && opp > 0) {
        clause = ko
          ? `반열린 ${fileChar}열에 룩을 두어 압박합니다.`
          : `puts a rook on the semi-open ${fileChar}-file.`;
      } else if (relRank === 6) {
        clause = ko
          ? '당신의 2랭크로 룩을 침투시킵니다.'
          : 'invades your second rank with a rook.';
      } else {
        clause = ko
          ? '룩을 더 활발한 칸으로 재배치합니다.'
          : 'improves the rook to a more active square.';
      }
      return { san, text: prefix(clause) };
    }

    // 12. General piece / pawn / king activity
    if (f.type === 'k') {
      const clause = f.pieceCount <= 12
        ? (ko ? '엔드게임에서 킹을 전선으로 활성화합니다.' : 'activates the king for the endgame.')
        : (ko ? '킹을 더 안전한 칸으로 옮깁니다.' : 'steps the king toward safer ground.');
      return { san, text: prefix(clause) };
    }

    if (f.type === 'p') {
      const challengesCenter = movedPieceAfter
        ? attacks(afterBoard, f.toFile, f.toRank, movedPieceAfter).some(([x, y]) => (x === 3 || x === 4) && (y === 3 || y === 4))
        : false;
      const clause = challengesCenter
        ? (ko ? '측면 폰 전진으로 당신의 중앙에 도전합니다.' : 'challenges your central control with a pawn push.')
        : (ko ? '폰을 전진시켜 공간을 넓힙니다.' : 'advances a pawn to claim more space.');
      return { san, text: prefix(clause) };
    }

    const clause = f.centre
      ? (ko ? `${movKo}${josa(movKo, '을/를')} 중앙으로 옮겨 영향력을 높입니다.` : `centralizes the ${f.piece} for greater influence.`)
      : (ko ? `${movKo}${josa(movKo, '을/를')} 더 활발한 칸으로 배치합니다.` : `repositions the ${f.piece} to an active square.`);
    return { san, text: prefix(clause) };
  } catch {
    return null;
  }
}
