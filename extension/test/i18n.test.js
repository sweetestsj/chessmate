import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LANG_KEY, DEFAULT_LANG, LANGUAGES, normalizeLang, langList, loadLang, saveLang,
  josa, pieceName, t, OPENING_NOTES_KO, translateOpeningNote,
} from '../src/i18n.js';
import { explainMove, getIdea, IDEAS, MAX_WORDS, MAX_CHARS } from '../src/explainer.js';
import { detectOpponentThreats, detectPlantedThreats } from '../src/threats.js';
import { hintLevelList, formatPieceHint, formatPrincipleHint } from '../src/hints.js';
import { buildMateSequence } from '../src/mate.js';
import { lossText, bannerText } from '../src/blunder.js';
import { buildRecap } from '../src/recap.js';
import { COACHING_MODE_KEY, FEEDBACK_MODE_KEY, coachingModeList, buildEngineTakeaway, analyzeCompletedGame } from '../src/feedback.js';
import { modeList, applyMode } from '../src/modes.js';
import { OPENINGS, START_FEN, openingList, lookupOpeningMove } from '../src/openings.js';
import { FAIRPLAY_KEY, LIVE_WARNING_KEY, fairplayCopy, createBanner, updateBannerLang } from '../src/fairplay.js';
import { SETTINGS_KEY, buildPrompt, buildPostGamePrompt, explainPostGame } from '../src/rationale.js';
import { handleMessage } from '../src/background.js';
import { BAR_HEIGHT, reasonLine, createPanel, requestRationale, requestPostGameCoaching, findPanel } from '../src/panel.js';
import { LANG_KEY as UI_LANG_KEY, DEFAULT_LANG as UI_DEFAULT_LANG, normalizeLang as uiNormalizeLang, validateSettings } from '../src/settings-ui.js';
import { createDom, createClock } from './fakedom.js';

const HANGUL_RE = /[\uAC00-\uD7A3]/;
const tick = () => new Promise((r) => setTimeout(r, 0));
async function settle(clock, totalMs = 500, stepMs = 50) {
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

test('i18n core: normalizeLang (prototype-safe), langList, storage persistence, pieceName, josa, t() interpolation & fallbacks', async () => {
  assert.equal(LANG_KEY, 'chessmate.lang');
  assert.equal(DEFAULT_LANG, 'en');
  assert.equal(LANGUAGES.en.label, 'EN');
  assert.equal(LANGUAGES.ko.label, '한국어');
  assert.deepEqual(langList().map((x) => x.id), ['en', 'ko']);
  assert.equal(UI_LANG_KEY, LANG_KEY);
  assert.equal(UI_DEFAULT_LANG, DEFAULT_LANG);
  assert.equal(uiNormalizeLang('ko'), 'ko');

  for (const bad of ['fr', '', null, undefined, 42, {}, 'constructor', '__proto__', 'toString', 'hasOwnProperty']) {
    assert.equal(normalizeLang(bad), 'en');
    assert.equal(uiNormalizeLang(bad), 'en');
  }
  assert.equal(normalizeLang('ko'), 'ko');

  const mem = {};
  const store = {
    get: async (k) => ({ [k]: mem[k] }),
    set: async (o) => Object.assign(mem, o),
  };
  assert.equal(await loadLang(store), 'en');
  assert.equal(await saveLang('ko', store), 'ko');
  assert.equal(mem[LANG_KEY], 'ko');
  assert.equal(await loadLang(store), 'ko');
  assert.equal(await saveLang('constructor', store), 'en');
  assert.equal(await loadLang({ get: async () => { throw new Error('boom'); } }), 'en');

  assert.deepEqual(
    ['king', 'queen', 'rook', 'bishop', 'knight', 'pawn'].map((p) => pieceName(p, 'ko')),
    ['킹', '퀸', '룩', '비숍', '나이트', '폰'],
  );
  assert.deepEqual(
    ['k', 'q', 'r', 'b', 'n', 'p'].map((p) => pieceName(p, 'en')),
    ['king', 'queen', 'rook', 'bishop', 'knight', 'pawn'],
  );
  assert.equal(pieceName(null, 'ko'), '');

  assert.equal(josa('나이트', '을/를'), '를');
  assert.equal(josa('비숍', '을/를'), '을');
  assert.equal(josa('나이트', '과/와'), '와');
  assert.equal(josa('퀸', '과/와'), '과');
  assert.equal(josa('룩', '으로/로'), '으로');
  assert.equal(josa('나이트', '으로/로'), '로');
  assert.equal(josa('킹', null), '을');
  assert.equal(josa('킹', 123), '을');
  assert.equal(josa('킹', 'badpair'), '을');
  assert.equal(josa(Object.create(null)), '를');
  assert.equal(josa(Symbol('x'), '이/가'), '가');

  assert.equal(t('mate.badge', { n: 3 }, 'en'), 'MATE IN 3');
  assert.equal(t('mate.badge', { n: 3 }, 'ko'), '3수 메이트');
  assert.equal(t('tactic.badge', { n: 5 }, 'en'), 'TACTIC +5');
  assert.equal(t('tactic.badge', { n: 5 }, 'ko'), '전술 +5');
  assert.equal(t('tactic.summary', { n: 5 }, 'en'), 'Tactic +5');
  assert.equal(t('tactic.summary', { n: 5 }, 'ko'), '전술 +5');
  assert.equal(t('panel.modeLabel', {}, 'en'), 'Play mode');
  assert.equal(t('panel.modeLabel', {}, 'ko'), '플레이 모드');
  assert.equal(t('panel.foldControls', {}, 'en'), 'Hide extra controls');
  assert.equal(t('panel.unfoldControls', {}, 'en'), 'Show extra controls');
  assert.equal(t('panel.foldControls', {}, 'ko'), '추가 설정 접기');
  assert.equal(t('panel.unfoldControls', {}, 'ko'), '추가 설정 펼치기');
  assert.equal(t('source.book', 'ko'), '출처: 오프닝 북');
  assert.equal(t('nonexistent.key', {}, 'ko'), 'nonexistent.key');
  assert.equal(t('panel.ready', {}, '__proto__'), 'Ready');
});

test('explainer.js: Korean move explanations and IDEAS_KO across tactical & positional scenarios within word/char caps', () => {
  const cases = [
    // a. immediate checkmate (Scholar's mate Qxf7#)
    { fen: 'r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4', best: 'h5f7', mate: 1 },
    // b. mate in 3
    { fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', best: 'e2e4', mate: 3 },
    // c. getting mated
    { fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', best: 'e2e4', mate: -2 },
    // d. prevents mate
    {
      fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
      best: 'g1f3',
      lines: [{ best: 'g1f3', evalCp: 10 }, { best: 'e2e4', mate: -1 }],
    },
    // g. undefended capture
    { fen: 'rnb1kbnr/pppp1ppp/8/4p2q/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3', best: 'f3h5' },
    // o. castling / development / centre pawn
    { fen: 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 5', best: 'e1g1' },
    { fen: START_FEN, best: 'e2e4' },
    { fen: START_FEN, best: 'g1f3' },
    // vibe fallback
    { fen: START_FEN, best: 'a2a3', mode: 'gimmicky', idea: 'flank-pawn' },
    // invalid FEN fallback
    { fen: 'invalid', best: 'e2e4', evalCp: -400 },
  ];

  for (const c of cases) {
    const ko = explainMove(c, { lang: 'ko' });
    const en = explainMove(c);
    assert.ok(ko.length > 0 && ko.length <= MAX_CHARS, `Korean len <= ${MAX_CHARS}: ${ko}`);
    assert.ok(ko.split(/\s+/).length <= MAX_WORDS, `Korean words <= ${MAX_WORDS}: ${ko}`);
    assert.match(ko, HANGUL_RE, `Expected Hangul in: ${ko}`);
    assert.notEqual(ko, en);
    assert.doesNotMatch(en, HANGUL_RE);
  }

  for (const id of Object.keys(IDEAS)) {
    const koIdea = getIdea(id, 'ko');
    assert.ok(koIdea && HANGUL_RE.test(koIdea.aim) && HANGUL_RE.test(koIdea.tip), `IDEAS_KO missing/untranslated for ${id}`);
  }
});

test('threats, mate, blunder, recap, feedback, modes, openings, hints: Korean phrasing + complete opening-note & hint-redaction sweeps', () => {
  // 1. Opponent threats (check, mate, fork, hanging)
  const forkFen = '4k3/8/8/8/8/5n2/3R4/4K1Q1 w - - 0 1';
  const forkKo = detectOpponentThreats(forkFen, { lang: 'ko' });
  assert.ok(forkKo.length >= 1 && HANGUL_RE.test(forkKo[0].text));
  assert.ok(forkKo[0].text.split(/\s+/).length <= 20);
  const mateThreatFen = 'r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5Q2/PPPP1PPP/RNB1K1NR b KQkq - 0 1';
  // Check mate threat from White's point of view when Black to move isn't mate-in-1, flip via known hanging knight
  const hangFen = 'rnbqkbnr/pppp1ppp/8/4p3/4P2q/8/PPPP1PPP/RNBQKBNR w KQkq - 0 1';
  const hangKo = detectOpponentThreats(hangFen, { lang: 'ko' });
  assert.ok(hangKo.length >= 1 && HANGUL_RE.test(hangKo[0].text));

  // 2. Planted threats
  const plantedFen = 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/8/PPPP1PPP/RNBQK1NR w KQkq - 2 3';
  const plantedKo = detectPlantedThreats(plantedFen, 'd1h5', { max: 2, lang: 'ko' });
  assert.ok(plantedKo.length >= 1 && HANGUL_RE.test(plantedKo[0].text));
  assert.match(plantedKo[0].text, /노림수/);

  // 3. Mate sequence
  const mateSeqFen = '6k1/5ppp/8/8/8/8/8/4R1K1 w - - 0 1';
  const mateSeqKo = buildMateSequence(mateSeqFen, { mate: 1, pv: ['e1e8'], best: 'e1e8' }, { lang: 'ko' });
  assert.equal(mateSeqKo.summary, '1수 메이트');

  // 4. Blunder loss & banners (both full reveal and spoiler-free)
  assert.equal(lossText({ missedMate: true, lossCp: 0 }, 'ko'), '강제 메이트 기회');
  assert.equal(lossText({ allowedMate: true, lossCp: 0 }, 'ko'), '경기 (메이트 허용)');
  const userBannerKo = bannerText({ kind: 'user', classification: { lossCp: 320 }, best: { san: 'Nf3' } }, { lang: 'ko' });
  assert.equal(userBannerKo, '블런더 — 결정적 우세를 내줌 (최선: Nf3)');
  const oppBannerHiddenKo = bannerText({ kind: 'opp', best: { san: 'Qxh5' } }, { revealMove: false, lang: 'ko' });
  assert.ok(HANGUL_RE.test(oppBannerHiddenKo) && !oppBannerHiddenKo.includes('Qxh5'));
  const oppBannerShownKo = bannerText({ kind: 'opp', best: { san: 'Qxh5' } }, { revealMove: true, lang: 'ko' });
  assert.match(oppBannerShownKo, /상대 블런더.*Qxh5/);
  assert.equal(
    bannerText({ kind: 'user', severity: 'soft_blunder', classification: { level: 'soft_blunder', lossCp: 150 }, best: { san: 'Qc2' } }, { lang: 'ko' }),
    '경미한 실수 — 분명한 이점을 내줌 (최선: Qc2)',
  );
  assert.equal(
    bannerText({ kind: 'opp', severity: 'soft_blunder', best: { san: 'Qxb2' } }, { revealMove: true, lang: 'ko' }),
    '상대 실수 — 분명한 이점을 넘겨줌! 최선수: Qxb2',
  );
  assert.equal(
    bannerText({ kind: 'opp', severity: 'soft_blunder', best: { san: 'Qxb2' } }, { revealMove: false, lang: 'ko' }),
    '상대 실수 — 분명한 이점을 넘겨줌. 최선수를 찾아보세요!',
  );
  assert.equal(t('banner.userSoftLabel', {}, 'en'), 'Your soft blunder');
  assert.equal(t('banner.userSoftLabel', {}, 'ko'), '내 경미한 실수');
  assert.equal(t('banner.oppSoftLabel', {}, 'en'), 'Opponent slip');
  assert.equal(t('banner.oppSoftLabel', {}, 'ko'), '상대 경미한 실수');

  // 5. Recap & Feedback takeaway (including allowed forced mate detection in KO)
  const history = [
    { ply: 1, moveNumber: 1, mover: 'user', san: 'e4', uci: 'e2e4', fenBefore: START_FEN, before: { cp: 25, mate: null }, after: { cp: 25, mate: null }, bestSan: 'e4', bestUci: 'e2e4' },
    { ply: 2, moveNumber: 1, mover: 'opp', san: 'Qh4??', uci: 'd8h4', fenBefore: START_FEN, before: { cp: 25, mate: null }, after: { cp: -300, mate: null }, classification: 'blunder', drop: 0.35, lossCp: 325 },
    { ply: 3, moveNumber: 2, mover: 'user', san: 'Ke2', uci: 'e1e2', fenBefore: START_FEN, before: { cp: 300, mate: null }, after: { cp: 25, mate: null }, bestSan: 'g3', bestUci: 'g2g3', drop: 0.27, lossCp: 275 },
    { ply: 5, moveNumber: 3, mover: 'user', san: 'Nf3', uci: 'g1f3', fenBefore: START_FEN, before: { cp: 20, mate: null }, after: { mate: -1, cp: null }, bestSan: 'g3', bestUci: 'g2g3', classification: 'blunder', drop: 0.5, lossCp: 9000 },
  ];
  const recapKo = buildRecap(history, { lang: 'ko' });
  assert.ok(recapKo && recapKo.moments.length >= 2);
  for (const m of recapKo.moments) {
    assert.ok(HANGUL_RE.test(m.title) && HANGUL_RE.test(m.summary), `Moment untranslated: ${JSON.stringify(m)}`);
    assert.ok(m.summary.split(/\s+/).length <= 20, `Recap summary <= 20 words: ${m.summary}`);
  }
  const mateAllowedTakeaway = buildEngineTakeaway({
    blunders: 1, mistakes: 0, moveCount: 3, accuracy: 60,
    moments: [{ kind: 'blunder', summary: '3수: Nf3??에서 강제 메이트를 허용했습니다.' }],
  }, { lang: 'ko' });
  assert.match(mateAllowedTakeaway, /킹 안전/);
  assert.ok(mateAllowedTakeaway.split(/\s+/).length <= 25);

  // 6. Modes & Openings
  assert.deepEqual(modeList('ko').map((m) => m.label), ['정석', '수비적', '공격적', '혼돈', '변칙', '압도']);
  assert.equal(t('mode.chaotic.label', {}, 'en'), 'Chaotic');
  assert.equal(t('mode.chaotic.label', {}, 'ko'), '혼돈');
  assert.equal(t('mode.dominate.label', {}, 'en'), 'Dominate');
  assert.equal(t('mode.dominate.label', {}, 'ko'), '압도');
  const modeFbKo = applyMode('gimmicky', { best: 'e2e4', lines: [{ best: 'e2e4', evalCp: 20 }] }, START_FEN, { lang: 'ko' });
  assert.equal(modeFbKo.fallback, true);
  assert.match(modeFbKo.note, HANGUL_RE);
  const chaoticFbKo = applyMode('chaotic', { best: 'e2e4', lines: [{ best: 'e2e4', evalCp: 20 }, { best: 'd2d4', evalCp: 10 }] }, START_FEN, { lang: 'ko' });
  assert.equal(chaoticFbKo.fallback, true);
  assert.match(chaoticFbKo.note, /혼돈/);
  const solidMigratedKo = applyMode('solid', { best: 'e2e4', lines: [{ best: 'e2e4', evalCp: 20 }, { best: 'd2d4', evalCp: 10 }] }, START_FEN, { lang: 'ko' });
  assert.equal(solidMigratedKo.mode, 'defensive');
  const domFbKo = applyMode('dominate', { best: 'e2e4', lines: [{ best: 'e2e4', evalCp: 20 }, { best: 'd2d4', evalCp: 10 }] }, START_FEN, { lang: 'ko' });
  assert.equal(domFbKo.fallback, true);
  assert.match(domFbKo.note, /압도/);

  const opsKo = openingList('ko');
  assert.equal(opsKo.length, 15);
  assert.equal(opsKo[0].label, '자동 (엔진)');
  assert.ok(opsKo.filter((o) => o.side === 'w').every((o) => o.group === '백'));
  assert.ok(opsKo.filter((o) => o.side === 'b').every((o) => o.group === '흑'));
  const itKo = lookupOpeningMove('italian', START_FEN, null, { lang: 'ko' });
  assert.equal(itKo.openingLabel, '이탈리안 게임');
  assert.match(itKo.note, HANGUL_RE);

  // Every curated opening note must have a valid Korean translation
  const uniqueNotes = new Set();
  for (const def of Object.values(OPENINGS)) {
    for (const entry of def.book.values()) uniqueNotes.add(entry.note);
  }
  for (const enNote of uniqueNotes) {
    assert.ok(Object.hasOwn(OPENING_NOTES_KO, enNote), `Missing OPENING_NOTES_KO entry for: ${enNote}`);
    const koNote = translateOpeningNote(enNote, 'ko');
    assert.match(koNote, HANGUL_RE);
    assert.ok(koNote.length <= MAX_CHARS && koNote.split(/\s+/).length <= MAX_WORDS);
  }

  // 7. Hints: Piece labels & full 147 Korean opening notes spoiler-redaction sweep
  assert.deepEqual(hintLevelList('ko').map((h) => h.label), ['기물', '아이디어', '화살표']);
  assert.deepEqual(formatPieceHint(START_FEN, 'e2e4', { lang: 'ko' }), { heading: '폰을 움직이세요', from: 'e2' });
  assert.deepEqual(formatPieceHint(START_FEN, 'g1f3', { lang: 'ko' }), { heading: '나이트를 움직이세요', from: 'g1' });
  assert.equal(formatPieceHint('r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 5', 'e1g1', { lang: 'ko' }).heading, '캐슬링하세요');

  const badParticleRe = /(핵심 칸|상대 칸|안전한 칸|캐슬링)(?:는|가|를|와|(?<!으)로)(?=$|[\s.,;:!?])/;
  for (const koNote of Object.values(OPENING_NOTES_KO)) {
    const redacted = formatPrincipleHint(koNote, { fen: START_FEN, move: 'e2e4', lang: 'ko' });
    assert.ok(redacted.length >= 6 && redacted.length <= MAX_CHARS, `Bad redacted length: ${redacted}`);
    assert.ok(redacted.split(/\s+/).length <= MAX_WORDS, `Too many words: ${redacted}`);
    assert.doesNotMatch(redacted, /\b[a-h][1-8]\b/i, `Leaked square in Korean Idea hint "${redacted}" from "${koNote}"`);
    assert.doesNotMatch(redacted, /\b(?:Nf3|Bg7|O-O)\b/, `Leaked SAN in Korean Idea hint "${redacted}"`);
    assert.doesNotMatch(redacted, badParticleRe, `Broken Korean particle in "${redacted}" from "${koNote}"`);
  }

  // LAN / omitted-'=' promo / arrow LAN / Korean particles / orphaned conjunctions regression checks
  for (const [raw, hintArgs, forbidRe, expectRe] of [
    ['Qd1-h5로 위협합니다.', {}, /(?:[QN]|=Q|\bh5\b|핵심 칸로)/, /^위협합니다\.$/],
    ['Ng1-f3로 전개합니다.', {}, /(?:[QN]|=Q|\bf3\b)/, /^전개합니다\.$/],
    ['Ng1→f3로 전개하세요.', {}, /(?:[QN]|→|\bf3\b)/, /^전개하세요\.$/],
    ['a7-a8=Q로 승진하세요.', {}, /(?:[QN=]|[a-h][1-8])/, /^승진하세요\.$/],
    ['e8Q로 승진하세요.', {}, /(?:Q|[a-h][1-8])/, /^승진하세요\.$/],
    ['axb8Q로 승진하세요.', {}, /(?:ax|Q|[a-h][1-8])/, /^승진하세요\.$/],
    ['Qd1-h5로 f7을 노립니다.', {}, /(?:Q|핵심 칸로|[a-h][1-8])/, /핵심 칸을 노립니다\.$/],
    ['O-O가 최선입니다.', {}, /캐슬링가|O-O/, /캐슬링이 최선입니다\.$/],
    ['O-O-O로 킹을 보호합니다.', {}, /캐슬링로|O-O-O/, /캐슬링으로 킹을 보호합니다\.$/],
    ['a2-a4로 측면 공간을 잡습니다.', {}, /핵심 칸로|[a-h][1-8]/, /핵심 칸으로 측면 공간을 잡습니다\.$/],
    ['d5를 통제하면서 e4나 d4로 확장합니다.', { fen: START_FEN, move: 'e2e4' }, /핵심 칸를|\s+나\s+|[a-h][1-8]/, /핵심 칸을 통제하면서 핵심 칸으로 확장합니다\.$/],
    ['e4 또는 d4로 확장합니다.', {}, /^(?:또는|이나|나)\s|[a-h][1-8]/, /핵심 칸으로 확장합니다\.$/],
    ['e4 또는 Nf3로 확장합니다.', {}, /또는|[a-h][1-8]|Nf3/, /핵심 칸/],
    ['cxd5를 통해 중앙을 엽니다.', {}, /^통해\s|cxd5/, /^중앙을 엽니다\.$/],
  ]) {
    const out = formatPrincipleHint(raw, { ...hintArgs, lang: 'ko' });
    assert.doesNotMatch(out, forbidRe, `Leaked/broken output "${out}" from "${raw}"`);
    assert.match(out, expectRe, `Unexpected output "${out}" from "${raw}"`);
    assert.doesNotMatch(out, badParticleRe, `Broken Korean particle in "${out}"`);
  }

  // 8. Fair-play banner copy & live language update
  const copyKo = fairplayCopy('ko');
  assert.match(copyKo.title, /페어플레이/);
  assert.match(copyKo.dismiss, /이해했습니다/);
  const fpDom = createDom();
  const fpBanner = createBanner({ doc: fpDom.doc, lang: 'ko' });
  assert.ok(fpBanner.textContent.includes('페어플레이 안내') && fpBanner.textContent.includes('이해했습니다'));
  updateBannerLang(fpDom.doc, 'en');
  assert.ok(fpBanner.textContent.includes('Fair-play reminder') && fpBanner.textContent.includes('I understand'));
});

test('analyzeCompletedGame passes onHistory and builds Korean recap/takeaway when lang === "ko"', async () => {
  let capturedHistory = null;
  const res = await analyzeCompletedGame(['e4', 'e5', 'Nf3', 'Nc6'], 'w', {
    lang: 'ko',
    analyze: async () => ({ best: 'e2e4', evalCp: 35, mate: null, pv: ['e2e4'], lines: [{ best: 'e2e4', evalCp: 35 }] }),
    onHistory: (h) => { capturedHistory = h; },
  });
  assert.ok(Array.isArray(capturedHistory) && capturedHistory.length === 4);
  assert.ok(res && HANGUL_RE.test(res.takeaway));
  assert.ok(res.moments.every((m) => HANGUL_RE.test(m.title) && HANGUL_RE.test(m.summary)));
});

test('rationale.js & background.js: buildPrompt, buildPostGamePrompt, explainPostGame, and handleMessage honor lang === "ko" while preserving SAN', async () => {
  const koPrompt = buildPrompt({ fen: START_FEN, best: 'g1f3', evalCp: 30, lang: 'ko' });
  assert.ok(koPrompt.system.includes('한국어로 간결하게 한 문장으로 답하세요'));
  assert.ok(koPrompt.system.includes('SAN'));
  assert.ok(koPrompt.user.includes('Nf3'));
  const enPrompt = buildPrompt({ fen: START_FEN, best: 'g1f3', evalCp: 30, lang: 'en' });
  assert.doesNotMatch(enPrompt.system, HANGUL_RE);

  const recapSample = {
    accuracy: 85, estimatedRating: 1450, moveCount: 15, blunders: 1, mistakes: 1,
    moments: [{ kind: 'blunder', title: '최대 블런더', moveLabel: '10수: Qh5??', summary: '10수: Qh5??에서 약 3.5폰 손실 (최선: Nf3).' }],
  };
  const koPost = buildPostGamePrompt(recapSample, { lang: 'ko' });
  assert.ok(koPost.system.includes('한국어로 간결하게 한 문장으로 답하세요'));
  assert.ok(koPost.system.includes('SAN'));
  assert.ok(koPost.user.includes('Qh5'));
  const enPost = buildPostGamePrompt(recapSample, { lang: 'en' });
  assert.doesNotMatch(enPost.system, HANGUL_RE);

  let fetchedBody = null;
  const fakeFetch = async (_url, init) => {
    fetchedBody = JSON.parse(init.body);
    return {
      ok: true, status: 200, headers: { get: () => 'application/json' },
      json: async () => ({ choices: [{ message: { content: 'Nf3 전개를 우선하고 킹 안전을 먼저 챙기세요.' } }] }),
    };
  };
  const aiPost = await explainPostGame(recapSample, { provider: 'openai', apiKey: 'sk-123', useAi: true }, fakeFetch, { lang: 'ko' });
  assert.equal(aiPost.source, 'llm');
  assert.match(aiPost.text, HANGUL_RE);
  assert.ok(fetchedBody.messages[0].content.includes('한국어로 간결하게 한 문장으로 답하세요'));

  let seenExplain = null;
  let seenPost = null;
  const service = {
    explain: async (i) => { seenExplain = i; return { text: '중앙을 장악하세요.', source: 'llm' }; },
    explainPostGame: async (r, o) => { seenPost = { r, o }; return { text: '킹 안전부터 확인하세요.', source: 'engine' }; },
  };
  const r1 = await handleMessage({ type: 'chessmate:explain', input: { best: 'e2e4' }, lang: 'ko' }, { service });
  assert.equal(seenExplain.lang, 'ko');
  assert.equal(r1.text, '중앙을 장악하세요.');
  const r2 = await handleMessage({ type: 'chessmate:explainPostGame', recap: recapSample, lang: 'ko' }, { service });
  assert.equal(seenPost.o.lang, 'ko');
  assert.equal(r2.text, '킹 안전부터 확인하세요.');
});

test('panel.js: compact EN | 한국어 header toggle adds 0px height, preserves toggle index, and live-switches all chrome, controls & banners idempotently', () => {
  assert.deepEqual(reasonLine('engine', null, 'ko'), { text: '출처: 엔진', link: null });
  assert.deepEqual(reasonLine('llm', null, 'ko'), { text: '출처: AI', link: null });
  assert.deepEqual(reasonLine('book', null, 'ko'), { text: '출처: 오프닝 북', link: null });
  assert.deepEqual(reasonLine('fallback', 'no key', 'ko'), { text: '출처: 엔진 · API 키 없음 · ', link: '옵션에서 API 키 추가' });

  const dom = createDom();
  const spy = new dom.MutationObserver(() => {});
  spy.observe(dom.body, { childList: true, attributes: true, characterData: true, subtree: true });
  const board = dom.makeBoard();
  dom.body.appendChild(board);

  let fb = false;
  const panel = createPanel({
    doc: dom.doc,
    getBoard: () => board,
    coachingModes: coachingModeList(),
    getCoachingModes: coachingModeList,
    getCoachingMode: () => (fb ? 'post_game' : 'full'),
    onCoachingModeChange: (v) => { fb = v === 'post_game'; panel.setCoachingMode(v); },
    modes: modeList(),
    getModes: modeList,
    getMode: () => 'orthodox',
    openings: openingList(),
    getOpenings: openingList,
    getOpening: () => 'italian',
    hintLevels: hintLevelList(),
    getHintLevels: hintLevelList,
    getHintLevel: () => 'full',
  });

  panel.setBarVisible(true, 'Ready');
  const root = findPanel(dom.doc);
  assert.ok(root);
  const head = root.children[0];
  const toggleBtn = head.children[1]; // preserved index!
  const langBtn = head.children[2];
  assert.equal(toggleBtn.textContent, '–');
  assert.ok(langBtn.getAttribute('data-chessmate-lang-toggle') !== null);
  assert.equal(langBtn.textContent, 'EN | 한국어');
  assert.equal(langBtn.style.height, '22px');
  assert.equal(langBtn.style.order, '1');
  assert.equal(toggleBtn.style.order, '2');
  assert.equal(BAR_HEIGHT, 208, 'BAR_HEIGHT includes coaching row (32px) and mode label (18px) with 0px vertical overhead from lang toggle');
  const modeLabelEl = root.querySelector('[data-chessmate-mode-label]');
  const foldBtn = root.querySelector('[data-chessmate-controls-toggle]');
  assert.ok(modeLabelEl && modeLabelEl.textContent === 'Play mode');
  assert.ok(foldBtn && foldBtn.textContent === '–');
  assert.equal(foldBtn.getAttribute('aria-label'), 'Hide extra controls');
  assert.equal(foldBtn.getAttribute('title'), 'Hide extra controls');
  assert.equal(root.querySelector('[role="radiogroup"]').getAttribute('aria-labelledby'), modeLabelEl.getAttribute('id'));

  // Render active callouts & suggestion
  panel.thinking('e2e4', 'e4');
  assert.ok(root.textContent.includes('Thinking…'));
  langBtn.click();
  assert.equal(panel.getLang(), 'ko');
  assert.equal(modeLabelEl.textContent, '플레이 모드');
  assert.equal(foldBtn.getAttribute('aria-label'), '추가 설정 접기');
  assert.equal(foldBtn.getAttribute('title'), '추가 설정 접기');
  assert.ok(root.textContent.includes('수 분석 중…'));
  assert.ok(root.textContent.includes('이유'));

  panel.result('e2e4', { san: 'e4', text: '중앙을 차지합니다.', source: 'engine' });
  panel.setThreats([{ kind: 'hanging', from: 'b4', to: 'c3', text: '위협: 나이트 공격' }, { kind: 'hanging', from: 'a5', to: 'e1', text: '위협2' }]);
  panel.setPlannedThreats([{ kind: 'fork', from: 'e5', to: 'f7', text: '노림수: 포크' }]);
  panel.setMateSequence({ mateIn: 2, lineText: '1. Qxh7#', steps: [] });
  panel.setRecap({
    accuracy: 88, estimatedRating: 1500, moveCount: 10, blunders: 1, mistakes: 0,
    moments: [{ kind: 'blunder', summary: '10수 실수.' }],
  });

  const txt = root.textContent;
  assert.ok(txt.includes('출처: 엔진'));
  assert.ok(txt.includes('위협') && txt.includes('(+1개 더)'));
  assert.ok(txt.includes('노림수'));
  assert.ok(txt.includes('2수 메이트'));
  assert.ok(txt.includes('경기 요약') && txt.includes('블런더'));
  assert.ok(txt.includes('코칭 모드') && txt.includes('마스터마인드') && txt.includes('전체 오버레이') && txt.includes('포인트 코칭') && txt.includes('경기 후 피드백') && txt.includes('끄기'));
  assert.ok(txt.includes('플레이 모드'));
  assert.ok(txt.includes('정석') && txt.includes('수비적') && txt.includes('공격적') && txt.includes('혼돈') && txt.includes('변칙') && txt.includes('압도'));
  assert.ok(txt.includes('오프닝') && txt.includes('이탈리안 게임'));
  assert.ok(txt.includes('힌트') && txt.includes('기물') && txt.includes('화살표'));

  // Folded controls also translate tooltips live and stay MO-idempotent
  panel.setControlsFolded(true);
  assert.equal(foldBtn.textContent, '+');
  assert.equal(foldBtn.getAttribute('aria-label'), '추가 설정 펼치기');
  assert.equal(foldBtn.getAttribute('title'), '추가 설정 펼치기');

  // MO idempotency: repeated setLang('ko') queues 0 mutations
  spy.takeRecords();
  for (let i = 0; i < 20; i++) panel.setLang('ko');
  assert.equal(spy.takeRecords().length, 0, 'repeated setLang queues 0 DOM mutations');

  // Toggle back to EN restores English chrome & callouts cleanly
  langBtn.click();
  assert.equal(panel.getLang(), 'en');
  assert.equal(modeLabelEl.textContent, 'Play mode');
  assert.equal(foldBtn.getAttribute('aria-label'), 'Show extra controls');
  assert.equal(foldBtn.getAttribute('title'), 'Show extra controls');
  panel.setControlsFolded(false);
  assert.equal(foldBtn.getAttribute('aria-label'), 'Hide extra controls');
  assert.equal(foldBtn.getAttribute('title'), 'Hide extra controls');
  const txtEn = root.textContent;
  assert.ok(txtEn.includes('Why'));
  assert.ok(txtEn.includes('Source: Engine'));
  assert.ok(txtEn.includes('THREAT') && txtEn.includes('(+1 more)'));
  assert.ok(txtEn.includes('PLANTS'));
  assert.ok(txtEn.includes('MATE IN 2'));
  assert.ok(txtEn.includes('POST-GAME RECAP') && txtEn.includes('BLUNDER'));
  assert.ok(txtEn.includes('Play mode') && txtEn.includes('Orthodox') && txtEn.includes('Dominate') && txtEn.includes('Opening') && txtEn.includes('Arrow'));

  // Dominate EN & KO explanations and prompts
  const domPromoKo = explainMove({ fen: '8/4P1k1/8/8/8/8/6K1/8 w - - 0 1', best: 'e7e8q', mode: 'dominate', idea: 'queen-promotion', evalCp: 900 }, { lang: 'ko' });
  assert.match(domPromoKo, HANGUL_RE);
  assert.ok(domPromoKo.length <= MAX_CHARS && domPromoKo.split(/\s+/).length <= MAX_WORDS);
  const domPromptKo = buildPrompt({ fen: '8/4P1k1/8/8/8/8/6K1/8 w - - 0 1', best: 'e7e8q', mode: 'dominate', idea: 'queen-promotion', evalCp: 900, lang: 'ko' });
  assert.ok(domPromptKo.system.includes('한국어로 간결하게 한 문장으로 답하세요'));
});

test('content.js live integration: EN <-> 한국어 toggle re-renders immediately with 0 extra Stockfish calls, preserves #22 gate & feedbackMode, and syncs storage', async () => {
  const prevChrome = globalThis.chrome;
  const prevFetch = globalThis.fetch;
  const prevWorker = globalThis.Worker;
  const prevMO = globalThis.MutationObserver;

  const store = { [SETTINGS_KEY]: { useAi: false } };
  const storageListeners = [];
  let workersCreated = 0;
  let goCalls = 0;
  let evalMode = 'oppBlunder'; // fen has Black to play Qh4?? hanging queen -> on White turn after 1. e4 e5 2. Nf3 Qh4?

  const storage = {
    get: async (k) => (typeof k === 'string' && k in store ? { [k]: store[k] } : {}),
    set: async (o) => Object.assign(store, o),
  };
  const api = {
    runtime: {
      getURL: (p) => p,
      sendMessage: async () => ({ ok: true }),
    },
    storage: {
      local: storage,
      onChanged: { addListener: (fn) => storageListeners.push(fn) },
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
        if (evalMode === 'scholars') {
          say('info depth 10 multipv 1 score cp 35 pv d1h5 g7g6 h5f3');
          say('info depth 10 multipv 2 score cp 20 pv g1f3 g8f6');
          say('bestmove d1h5');
        } else {
          say('info depth 10 multipv 1 score cp 45 pv e2e4 e7e5');
          say('bestmove e2e4');
        }
      }
    }
    terminate() {}
  };

  const content = await import('../src/content.js');
  content.__resetEngine();

  try {
    // Part A: #22 pre-game lobby gate — EN <-> 한국어 translates compact bar + persists while triggering 0 engine loads/calls
    const domLobby = createDom();
    const clockLobby = createClock();
    globalThis.MutationObserver = domLobby.MutationObserver;
    const pageLobby = domLobby.makeLivePage({ moveListEmpty: true });
    const lobbyUi = el(domLobby, 'div', 'sidebar-play-component new-game-index-component');
    lobbyUi.appendChild(el(domLobby, 'button', 'cc-button-primary', 'Start Game'));
    domLobby.body.appendChild(lobbyUi);

    const wLobby = content.start(domLobby.doc, {
      setTimer: clockLobby.setTimer, clearTimer: clockLobby.clearTimer, now: clockLobby.now,
      loc: { pathname: '/play/online' }, chromeApi: api, storage,
    });
    await settle(clockLobby, 400);
    const lobbyPanel = findPanel(domLobby.doc);
    const lobbyLangBtn = lobbyPanel.querySelector('[data-chessmate-lang-toggle]');
    assert.equal(lobbyPanel.querySelector('[data-chessmate-status]').textContent, 'Ready');
    assert.equal(lobbyPanel.querySelector('[data-chessmate-mode-label]').textContent, 'Play mode');

    lobbyLangBtn.click();
    await tick();
    assert.equal(store[LANG_KEY], 'ko');
    assert.equal(lobbyPanel.querySelector('[data-chessmate-status]').textContent, '준비됨');
    assert.equal(lobbyPanel.querySelector('[data-chessmate-mode-label]').textContent, '플레이 모드');
    assert.ok(lobbyPanel.textContent.includes('정석') && lobbyPanel.textContent.includes('오프닝'));
    assert.equal(workersCreated, 0, '#22 gate: 0 workers in lobby');
    assert.equal(goCalls, 0, '#22 gate: 0 engine searches in lobby');
    assert.equal(findOverlay(pageLobby.board), null);
    wLobby.stop();

    // Part B: Active live game vs person (with threat + warning + live explanation) -> toggle EN <-> 한국어 with 0 extra engine calls
    delete store[LANG_KEY];
    content.__resetEngine();
    evalMode = 'scholars';
    workersCreated = 0; goCalls = 0;

    const dom = createDom();
    const clock = createClock();
    globalThis.MutationObserver = dom.MutationObserver;
    dom.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5', 'Bc4', 'Nc6'] });
    dom.movePiece('e2', 'e4');
    dom.movePiece('e7', 'e5');
    dom.movePiece('f1', 'c4');
    dom.movePiece('b8', 'c6');
    // Put an undefended enemy piece attackable or make our e4 undefended vs Nc6 -> actually Scholar's setup plants Qxf7# & attacks e5; add opponent queen attacking b2? Better: place black bishop on a5 -> no, default position already has live warning + suggestion + PLANTS
    dom.body.appendChild(el(dom, 'button', 'abort-button', 'Abort'));

    const watcher = content.start(dom.doc, {
      setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now,
      loc: { pathname: '/game/live/4601' }, chromeApi: api, storage,
    });
    await settle(clock, 800);

    assert.equal(goCalls, 1);
    const panelEl = findPanel(dom.doc);
    const langBtn = panelEl.querySelector('[data-chessmate-lang-toggle]');
    const warnEl = panelEl.querySelector('[data-chessmate-warning]');
    const bodyEl = panelEl.querySelector('[data-chessmate-body]');
    const plannedEl = panelEl.querySelector('[data-chessmate-planned]');
    assert.equal(warnEl.style.display, 'none', 'widget live warning hidden by default');
    assert.equal(warnEl.textContent, '');
    // Opt-in liveWarning via storage.onChanged -> shows EN warning immediately
    for (const fn of storageListeners) fn({ [LIVE_WARNING_KEY]: { newValue: true } }, 'local');
    await tick();
    assert.equal(warnEl.style.display, 'block');
    assert.ok(warnEl.textContent.includes('Live game vs a person'));
    assert.ok(bodyEl.textContent.includes('Source: Engine'));
    assert.equal(plannedEl.style.display, 'flex');
    assert.ok(plannedEl.textContent.includes('PLANTS'));

    // Toggle to Korean -> 0 extra engine calls, warning/body/PLANTS/chrome immediately Korean
    langBtn.click();
    await tick();
    assert.equal(goCalls, 1, 'EN -> KO re-renders immediately with 0 extra Stockfish calls');
    assert.equal(store[LANG_KEY], 'ko');
    assert.ok(warnEl.textContent.includes('사람과의 실시간 대국'));
    assert.ok(bodyEl.textContent.includes('이유'));
    assert.ok(bodyEl.textContent.includes('출처: 엔진'));
    assert.match(bodyEl.textContent, HANGUL_RE);
    assert.ok(plannedEl.textContent.includes('노림수'));
    assert.equal(dom.runaway, false);

    // Toggle back to English -> 0 extra engine calls, exact English restored
    langBtn.click();
    await tick();
    assert.equal(goCalls, 1, 'KO -> EN re-renders immediately with 0 extra Stockfish calls');
    assert.equal(store[LANG_KEY], 'en');
    assert.ok(warnEl.textContent.includes('Live game vs a person'));
    assert.ok(bodyEl.textContent.includes('Source: Engine'));
    assert.ok(plannedEl.textContent.includes('PLANTS'));

    // Cross-tab storage.onChanged sync -> Korean without extra engine calls, and liveWarning false hides it even across lang changes
    for (const fn of storageListeners) fn({ [LANG_KEY]: { newValue: 'ko' } }, 'local');
    await tick();
    assert.equal(goCalls, 1);
    assert.ok(warnEl.textContent.includes('사람과의 실시간 대국'));
    assert.ok(bodyEl.textContent.includes('출처: 엔진'));

    for (const fn of storageListeners) fn({ [LIVE_WARNING_KEY]: { newValue: false } }, 'local');
    await tick();
    assert.equal(warnEl.style.display, 'none');
    langBtn.click();
    await tick();
    assert.equal(warnEl.style.display, 'none', 'disabled live warning stays hidden across lang toggle');

    watcher.stop();

    // Part C: Feedback mode (Self-play) + post-game recap language toggle with 0 extra engine calls
    content.__resetEngine();
    store[LANG_KEY] = 'en';
    store[FEEDBACK_MODE_KEY] = true;
    workersCreated = 0; goCalls = 0;

    const domFb = createDom();
    const clockFb = createClock();
    globalThis.MutationObserver = domFb.MutationObserver;
    const pageFb = domFb.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5', 'Nf3', 'Nc6'] });
    domFb.movePiece('e2', 'e4');
    domFb.movePiece('e7', 'e5');
    domFb.movePiece('g1', 'f3');
    domFb.movePiece('b8', 'c6');
    domFb.body.appendChild(el(domFb, 'button', 'abort-button', 'Abort'));

    const wFb = content.start(domFb.doc, {
      setTimer: clockFb.setTimer, clearTimer: clockFb.clearTimer, now: clockFb.now,
      loc: { pathname: '/game/live/4602' }, chromeApi: api, storage,
    });
    await settle(clockFb, 500);
    const fbPanel = findPanel(domFb.doc);
    assert.ok(goCalls >= 1, 'feedbackMode active play precomputes silently in background');
    assert.equal(findOverlay(pageFb.board), null, 'feedbackMode active play shows 0 board overlays');
    assert.equal(fbPanel.querySelector('[data-chessmate-status]').textContent, 'Post-game · Recording');
    assert.equal(fbPanel.querySelector('[data-chessmate-mode-row]').style.display, 'none');
    assert.equal(fbPanel.querySelector('[data-chessmate-mode-label]').style.display, 'none');

    // Toggle to Korean mid-self-play: stays strictly zero live help, 0 extra Stockfish calls, updates bar status to Korean
    const goBeforeKoFb = goCalls;
    fbPanel.querySelector('[data-chessmate-lang-toggle]').click();
    await tick();
    assert.equal(goCalls, goBeforeKoFb, 'feedbackMode active play KO toggle triggers 0 extra engine calls');
    assert.equal(findOverlay(pageFb.board), null);
    assert.equal(fbPanel.querySelector('[data-chessmate-status]').textContent, '경기 후 피드백 · 기록 중');
    assert.equal(fbPanel.querySelector('[data-chessmate-mode-row]').style.display, 'none');
    assert.equal(fbPanel.querySelector('[data-chessmate-mode-label]').style.display, 'none');

    // Trigger game-over -> post-game feedback runs in KO -> toggle to EN re-renders feedback card with 0 extra Stockfish calls
    domFb.body.appendChild(el(domFb, 'div', 'game-over-modal-component', 'Checkmate'));
    await settle(clockFb, 1200);
    const callsAfterFeedback = goCalls;
    assert.ok(callsAfterFeedback >= 1, 'post-game feedback analyzed completed game');
    const recapEl = fbPanel.querySelector('[data-chessmate-recap]');
    assert.ok(recapEl && recapEl.style.display === 'flex');
    assert.ok(recapEl.textContent.includes('경기 피드백'));
    assert.match(fbPanel.querySelector('[data-chessmate-recap-takeaway]').textContent, HANGUL_RE);

    fbPanel.querySelector('[data-chessmate-lang-toggle]').click();
    await tick();
    assert.equal(goCalls, callsAfterFeedback, 'toggling KO -> EN on completed feedback card performs 0 extra Stockfish calls');
    assert.ok(recapEl.textContent.includes('POST-GAME FEEDBACK'));
    assert.doesNotMatch(fbPanel.querySelector('[data-chessmate-recap-takeaway]').textContent, HANGUL_RE);
    wFb.stop();

    // Part D: langTouched startup race guard prevents slow storage.get from clobbering manual click
    content.__resetEngine();
    let resolveSlowLang;
    const raceStorage = {
      get: (k) => (k === LANG_KEY ? new Promise((r) => { resolveSlowLang = r; }) : Promise.resolve({})),
      set: async (o) => Object.assign(store, o),
    };
    const domRace = createDom();
    const clockRace = createClock();
    globalThis.MutationObserver = domRace.MutationObserver;
    domRace.makeLivePage({ moveListEmpty: true });
    const wRace = content.start(domRace.doc, {
      setTimer: clockRace.setTimer, clearTimer: clockRace.clearTimer, now: clockRace.now,
      loc: { pathname: '/play/online' }, chromeApi: api, storage: raceStorage,
    });
    await settle(clockRace, 200);
    findPanel(domRace.doc).querySelector('[data-chessmate-lang-toggle]').click();
    await tick();
    resolveSlowLang({ [LANG_KEY]: 'en' });
    await settle(clockRace, 300);
    assert.equal(findPanel(domRace.doc).querySelector('[data-chessmate-status]').textContent, '준비됨', 'langTouched keeps manual Korean pick');
    wRace.stop();

    // Part E: syncBanner startup race — loadLang resolves to 'ko' while isDismissed (FAIRPLAY_KEY) is still awaiting
    content.__resetEngine();
    let resolveFairplayGet;
    let resolveBannerLang;
    const bannerStorage = {
      get: (k) => {
        if (k === FAIRPLAY_KEY) return new Promise((r) => { resolveFairplayGet = r; });
        if (k === LANG_KEY) return new Promise((r) => { resolveBannerLang = r; });
        if (k === FEEDBACK_MODE_KEY) return Promise.resolve({ [FEEDBACK_MODE_KEY]: false });
        return Promise.resolve({});
      },
      set: async (o) => Object.assign(store, o),
    };
    const domBan = createDom();
    const clockBan = createClock();
    globalThis.MutationObserver = domBan.MutationObserver;
    domBan.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5'] });
    domBan.movePiece('e2', 'e4');
    domBan.movePiece('e7', 'e5');
    domBan.body.appendChild(el(domBan, 'button', 'abort-button', 'Abort'));

    const wBan = content.start(domBan.doc, {
      setTimer: clockBan.setTimer, clearTimer: clockBan.clearTimer, now: clockBan.now,
      loc: { pathname: '/game/live/4603' }, chromeApi: api, storage: bannerStorage,
    });
    await settle(clockBan, 250);
    assert.equal(typeof resolveFairplayGet, 'function');
    assert.equal(typeof resolveBannerLang, 'function');
    // Language resolves to Korean BEFORE fair-play dismissal check resolves
    resolveBannerLang({ [LANG_KEY]: 'ko' });
    await tick();
    resolveFairplayGet({});
    await tick();
    const mountedBanner = domBan.doc.querySelector('[data-chessmate-fairplay]');
    assert.ok(mountedBanner, 'fair-play banner mounted after isDismissed resolved false');
    assert.ok(mountedBanner.textContent.includes('페어플레이 안내'), 'mounted fair-play banner immediately uses Korean');
    assert.ok(mountedBanner.textContent.includes('이해했습니다'));
    wBan.stop();
  } finally {
    content.__resetEngine();
    globalThis.chrome = prevChrome;
    globalThis.fetch = prevFetch;
    globalThis.Worker = prevWorker;
    globalThis.MutationObserver = prevMO;
  }
});

test('options.js + options.html + settings-ui.js: #lang persists chessmate.lang, localizes UI/errors/warnings/status, and syncs via storage.onChanged', async () => {
  const koBad = validateSettings({ provider: 'bad', endpoint: 'http://evil.com', model: 'a b', apiKey: 'k 1', useAi: true }, { lang: 'ko' });
  assert.equal(koBad.ok, false);
  assert.match(koBad.errors.provider, HANGUL_RE);
  assert.match(koBad.errors.endpoint, HANGUL_RE);
  assert.match(koBad.errors.model, HANGUL_RE);
  assert.match(koBad.errors.apiKey, HANGUL_RE);
  const koWarn = validateSettings({ provider: 'openai', endpoint: '', model: '', apiKey: '', useAi: true }, { lang: 'ko' });
  assert.equal(koWarn.ok, true);
  assert.match(koWarn.warnings[0], HANGUL_RE);

  const prevDoc = globalThis.document;
  const prevChrome = globalThis.chrome;

  const elems = new Map();
  const makeOpt = (value, textContent) => ({ value, textContent });
  for (const id of [
    'optionsHeading', 'fairplayTitle', 'fairplayText', 'learning', 'langLabel', 'lang',
    'introText', 'useAi', 'useAiText', 'providerLabel', 'provider', 'endpointLabel', 'endpoint',
    'modelLabel', 'model', 'apiKeyLabel', 'apiKey', 'blunderAlerts', 'blunderAlertsText',
    'threatAlerts', 'threatAlertsText', 'threatPlanner', 'threatPlannerText',
    'coachingModeLabel', 'coachingMode', 'coachingModeDesc', 'liveWarning', 'liveWarningText', 'save', 'status',
    'err-provider', 'err-endpoint', 'err-model', 'err-apiKey',
  ]) {
    const listeners = {};
    const node = {
      id, value: '', checked: false, textContent: '', placeholder: '', className: '', listeners,
      addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
    };
    if (id === 'provider') {
      node.options = [makeOpt('openai', 'OpenAI-compatible'), makeOpt('anthropic', 'Anthropic'), makeOpt('gemini', 'Google Gemini')];
    }
    if (id === 'coachingMode') {
      node.options = [
        makeOpt('mastermind', 'Mastermind'),
        makeOpt('full', 'Full overlay'),
        makeOpt('point', 'Point coaching'),
        makeOpt('post_game', 'Post-game feedback'),
        makeOpt('disabled', 'Disabled'),
      ];
    }
    if (id === 'lang') {
      node.options = [makeOpt('en', 'English (EN)'), makeOpt('ko', '한국어 (Korean)')];
    }
    elems.set(id, node);
  }

  const mem = { [LANG_KEY]: 'en' };
  const onChangedListeners = [];
  globalThis.document = { getElementById: (id) => elems.get(id) };
  globalThis.chrome = {
    storage: {
      local: { get: async (k) => ({ [k]: mem[k] }), set: async (o) => Object.assign(mem, o) },
      onChanged: { addListener: (fn) => onChangedListeners.push(fn) },
    },
    permissions: { request: async () => true },
  };

  try {
    await import(`../src/options.js?i18n=${Date.now()}`);
    await tick();
    assert.equal(elems.get('lang').value, 'en');
    assert.equal(elems.get('optionsHeading').textContent, 'ChessMate settings');
    assert.equal(elems.get('coachingMode').value, 'full');
    assert.equal(elems.get('coachingModeLabel').textContent, 'Coaching mode');
    assert.equal(elems.get('liveWarning').checked, false);
    assert.match(elems.get('liveWarningText').textContent, /Show live-game fair-play warning in widget/);

    // Switch #lang to 'ko'
    elems.get('lang').value = 'ko';
    for (const fn of elems.get('lang').listeners.change) await fn();
    await tick();
    assert.equal(mem[LANG_KEY], 'ko');
    assert.equal(elems.get('optionsHeading').textContent, 'ChessMate 설정');
    assert.equal(elems.get('coachingModeLabel').textContent, '코칭 모드');
    assert.deepEqual(elems.get('coachingMode').options.map((o) => o.textContent), ['마스터마인드', '전체 오버레이', '포인트 코칭', '경기 후 피드백', '끄기']);
    assert.equal(elems.get('save').textContent, '저장');
    assert.match(elems.get('fairplayTitle').textContent, /페어플레이 안내/);
    assert.match(elems.get('liveWarningText').textContent, /라이브 게임 시 위젯에 페어플레이 경고 표시/);
    assert.equal(elems.get('status').textContent, '언어: 한국어.');

    // Toggle #liveWarning in Korean mode
    elems.get('liveWarning').checked = true;
    for (const fn of elems.get('liveWarning').listeners.change) await fn();
    await tick();
    assert.equal(mem[LIVE_WARNING_KEY], true);
    assert.equal(elems.get('status').textContent, '위젯 내 라이브 게임 페어플레이 경고 켜짐.');
    elems.get('liveWarning').checked = false;
    for (const fn of elems.get('liveWarning').listeners.change) await fn();
    await tick();
    assert.equal(mem[LIVE_WARNING_KEY], false);
    assert.equal(elems.get('status').textContent, '위젯 내 라이브 게임 페어플레이 경고 꺼짐.');

    // Validation errors in Korean mode
    elems.get('endpoint').value = 'http://evil.com';
    for (const fn of elems.get('save').listeners.click) await fn();
    await tick();
    assert.equal(elems.get('status').textContent, '저장 실패: 표시된 입력 항목을 확인하세요.');
    assert.match(elems.get('err-endpoint').textContent, /엔드포인트.*https/);
    elems.get('endpoint').value = '';

    // Save button with useAi && !apiKey shows localized saved + Korean warning (no mixed English)
    elems.get('useAi').checked = true;
    elems.get('apiKey').value = '';
    for (const fn of elems.get('save').listeners.click) await fn();
    await tick();
    assert.ok(elems.get('status').textContent.startsWith('저장되었습니다.'));
    assert.match(elems.get('status').textContent, /API 키 없이 AI 설명/);
    assert.doesNotMatch(elems.get('status').textContent, /AI explanations enabled without an API key/);

    // External storage.onChanged switches Options back to English and syncs liveWarning
    for (const fn of onChangedListeners) fn({ [LANG_KEY]: { newValue: 'en' }, [LIVE_WARNING_KEY]: { newValue: true } }, 'local');
    await tick();
    assert.equal(elems.get('lang').value, 'en');
    assert.equal(elems.get('optionsHeading').textContent, 'ChessMate settings');
    assert.equal(elems.get('coachingModeLabel').textContent, 'Coaching mode');
    assert.deepEqual(elems.get('coachingMode').options.map((o) => o.textContent), ['Mastermind', 'Full overlay', 'Point coaching', 'Post-game feedback', 'Disabled']);
    assert.match(elems.get('liveWarningText').textContent, /Show live-game fair-play warning in widget/);
    assert.equal(elems.get('liveWarning').checked, true);
    assert.equal(elems.get('save').textContent, 'Save');
  } finally {
    globalThis.document = prevDoc;
    globalThis.chrome = prevChrome;
  }
});

test('i18n: Mastermind ENEMY PLAN and Analysis ↗ keys resolve cleanly in EN and KO (issue #92)', () => {
  assert.equal(t('vision.planBadge', {}, 'en'), 'ENEMY PLAN');
  assert.equal(t('vision.planAria', {}, 'en'), "Enemy's presumed next moves");
  assert.equal(t('recap.review', {}, 'en'), 'Analysis ↗');
  assert.equal(t('recap.reviewTitle', {}, 'en'), 'Open position on Chess.com Analysis Board (new tab)');

  assert.equal(t('vision.planBadge', {}, 'ko'), '상대 예상 응수');
  assert.equal(t('vision.planAria', {}, 'ko'), '최선수 이후 상대 예상 응수');
  assert.equal(t('recap.review', {}, 'ko'), '분석 ↗');
  assert.equal(t('recap.reviewTitle', {}, 'ko'), '새 탭에서 Chess.com 분석 보드 열기');
});
