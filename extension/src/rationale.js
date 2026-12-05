// LLM rationale (M3). The engine picks the move; the LLM only EXPLAINS it.
// The API key is never logged, thrown, or placed in returned text.

import { moveFacts } from './san.js';
import { MAX_CHARS, MAX_WORDS, IDEAS, sanitize, explainMove, getIdea, normEval, moveStr, splitSentences, LIST_ITEM_GLOBAL_RE, LIST_ITEM_START_RE } from './explainer.js';
import { buildEngineTakeaway } from './feedback.js';
import { normalizeLang } from './i18n.js';

export { MAX_CHARS, MAX_WORDS, sanitize };
export const fallbackText = explainMove;
export const MAX_POSTGAME_WORDS = 40;
export const MAX_POSTGAME_CHARS = 300;

export const PROVIDERS = {
  openai: { label: 'OpenAI-compatible', endpoint: 'https://api.openai.com/v1/chat/completions', model: 'gpt-6-luna' },
  anthropic: { label: 'Anthropic', endpoint: 'https://api.anthropic.com/v1/messages', model: 'claude-haiku-5-5' },
  gemini: { label: 'Google Gemini', endpoint: 'https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent', model: 'gemini-flash-lite-latest' },
};
export const SETTINGS_KEY = 'chessmate.settings';
export const DEFAULT_SETTINGS = { provider: 'openai', endpoint: '', model: '', apiKey: '', timeoutMs: 8000, useAi: false };

function defaultStorage() {
  return globalThis.chrome?.storage?.local;
}

export async function getSettings(storage = defaultStorage()) {
  let saved = {};
  try {
    if (storage) saved = (await storage.get(SETTINGS_KEY))?.[SETTINGS_KEY] || {};
  } catch { /* ignore */ }
  const merged = { ...DEFAULT_SETTINGS, ...(saved && typeof saved === 'object' ? saved : {}) };
  merged.useAi = Boolean(merged.useAi);
  return merged;
}

export async function saveSettings(settings, storage = defaultStorage()) {
  if (!storage) throw new Error('storage unavailable');
  const clean = {};
  for (const k of Object.keys(DEFAULT_SETTINGS)) {
    if (settings?.[k] !== undefined) clean[k] = k === 'useAi' ? Boolean(settings[k]) : settings[k];
  }
  await storage.set({ [SETTINGS_KEY]: clean });
  return { ...DEFAULT_SETTINGS, ...clean, useAi: Boolean(clean.useAi) };
}

// ---- input normalisation (accepts engine.analyze() result shape) ----
function evalText({ cp, mate }, suppressMate = false) {
  if (mate != null) return mate < 0 ? `getting mated in ${-mate}` : `mate in ${mate}`;
  if (cp == null) return suppressMate ? 'decisively winning (side to move)' : 'unknown';
  return `${cp > 0 ? '+' : ''}${(cp / 100).toFixed(2)} pawns (side to move)`;
}

function factsText(f) {
  if (!f) return '';
  const bits = [`Piece moved: ${f.piece}`];
  if (f.castle) bits.push(`Castles ${f.castle}`);
  if (f.captured) bits.push(`Captures a ${f.captured}`);
  if (f.promotion) bits.push(`Promotes to a ${f.promotion}`);
  if (f.mate) bits.push('Delivers checkmate'); else if (f.check) bits.push('Gives check');
  if (f.develops) bits.push('Develops a minor piece from its starting square');
  if (f.centre) bits.push('Lands on a central square');
  if (f.threatens) bits.push(`Then attacks an enemy ${f.threatens}`);
  bits.push(`Pieces on board: ${f.pieceCount}`);
  return bits.join('; ');
}

// Plain-language aims for offbeat ideas live in explainer.js (`IDEAS`).
void IDEAS;

const VIBE_PROMPTS = {
  orthodox: {
    intro: 'Stockfish has ALREADY chosen the best move. Write ONE crisp, scannable sentence (10-20 words, strictly <= ' + MAX_WORDS + ' words) stating the concrete board effect or actionable chess principle. ',
    examples: [
      'Bring your knights and bishops off their starting squares early so they can control important central squares.',
      'Castle early to tuck your king safely behind pawns while swinging a rook toward the centre.',
      'Attack the undefended bishop to win material or force a passive retreat.',
    ],
    styleLine: () => '',
    ask: (label) => `In ONE crisp sentence (10-20 words, <= ${MAX_WORDS} words, no generic intro), state the concrete board effect or chess principle behind ${label}.`,
  },
  gimmicky: {
    intro: 'Stockfish confirmed this UNUSUAL, offbeat move is still sound (only slightly behind the top choice). Write ONE crisp, scannable sentence (10-20 words, strictly <= ' + MAX_WORDS + ' words) stating the concrete board effect and why this offbeat idea stays sound. ',
    examples: [
      'Grab flank space to challenge the enemy pawn chain without weakening your king.',
      'Route the knight via the edge toward a strong outpost without dropping material.',
      'Fianchetto the bishop onto the long diagonal to pressure the centre safely from afar.',
    ],
    styleLine: (idea) => `Style: unusual but sound move${idea ? `; its idea: ${idea.aim}` : ''}\n`,
    ask: (label) => `In ONE crisp sentence (10-20 words, <= ${MAX_WORDS} words, no generic intro), state what ${label} accomplishes on the board and why it stays sound.`,
  },
  aggressive: {
    intro: 'Stockfish confirmed this AGGRESSIVE, attacking move stays sound while maximizing forward pressure. Write ONE crisp, scannable sentence (10-20 words, strictly <= ' + MAX_WORDS + ' words) stating the concrete attacking threat, check, or initiative gained. ',
    examples: [
      'Deliver check to force the enemy king onto a vulnerable square and keep attacking.',
      'Push your pawn forward to crack open files near the enemy king right away.',
      'Aim your pieces toward the enemy king zone to build immediate, forcing tactical pressure.',
    ],
    styleLine: (idea) => `Style: aggressive attacking move${idea ? `; its idea: ${idea.aim}` : ''}\n`,
    ask: (label) => `In ONE crisp sentence (10-20 words, <= ${MAX_WORDS} words, no generic intro), state the concrete threat or attacking pressure created by ${label}.`,
  },
  defensive: {
    intro: 'Stockfish confirmed this DEFENSIVE move protects your king, develops safely, or simplifies cleanly while staying sound. Write ONE crisp, scannable sentence (10-20 words, strictly <= ' + MAX_WORDS + ' words) stating the king safety, defensive, or low-risk positional benefit. ',
    examples: [
      'Castle early to tuck your king safely behind pawns away from enemy attacking lines.',
      'Pull your attacked piece back to safety while defending weak squares around your king.',
      'Develop your minor piece to a safe central square without creating structural pawn weaknesses.',
    ],
    styleLine: (idea) => `Style: defensive and solid positional move${idea ? `; its idea: ${idea.aim}` : ''}\n`,
    ask: (label) => `In ONE crisp sentence (10-20 words, <= ${MAX_WORDS} words, no generic intro), state how ${label} improves king safety, defends threats, or keeps your position solid.`,
  },
  chaotic: {
    intro: 'Stockfish confirmed this CHAOTIC move maximizes tactical complications and concurrent threats while staying sound. Write ONE crisp, scannable sentence (10-20 words, strictly <= ' + MAX_WORDS + ' words) stating the simultaneous threats, pins, forks, or sharp tension created. ',
    examples: [
      'Plant multiple concurrent threats at once so your opponent cannot defend every target cleanly.',
      'Unleash a sharp double attack to hit two targets simultaneously and complicate the defense.',
      'Inject sharp tactical tension into the position so every reply carries immediate danger.',
    ],
    styleLine: (idea) => `Style: chaotic multi-threat tactical move${idea ? `; its idea: ${idea.aim}` : ''}\n`,
    ask: (label) => `In ONE crisp sentence (10-20 words, <= ${MAX_WORDS} words, no generic intro), state the concurrent threats or sharp tactical chaos created by ${label}.`,
  },
  dominate: {
    intro: 'Stockfish confirmed this DOMINATE move maximizes material advantage or pushes toward a new queen while staying decisively sound. Write ONE crisp, scannable sentence (10-20 words, strictly <= ' + MAX_WORDS + ' words) stating the promotion, passed-pawn race, or material gain. ',
    examples: [
      'Promote your pawn to a queen immediately to build an overwhelming material advantage.',
      'Push your passed pawn toward the seventh rank to force a decisive new queen.',
      'Capture the undefended piece cleanly to widen your point differential without risking stalemate.',
    ],
    styleLine: (idea) => `Style: dominate material and queen-promotion move${idea ? `; its idea: ${idea.aim}` : ''}\n`,
    ask: (label) => `In ONE crisp sentence (10-20 words, <= ${MAX_WORDS} words, no generic intro), state how ${label} maximizes material or advances toward a new queen.`,
  },
};

export function buildPrompt(input) {
  const { fen, best, pv = [], eval: ev, evalCp, mate } = input || {};
  const lang = normalizeLang(input?.lang);
  const bestMove = moveStr(best);
  const suppressMate = Boolean(input?.suppressMate);
  const e = normEval({ eval: ev, evalCp, mate });
  if (suppressMate && e.mate != null && e.mate > 0) e.mate = null;
  const f = moveFacts(fen, best);
  const label = f?.san || bestMove;
  const line = (pv || []).slice(1, 4).join(' ');
  const rawMode = input?.mode === 'solid' ? 'defensive' : input?.mode;
  const vibe = typeof rawMode === 'string' && Object.hasOwn(VIBE_PROMPTS, rawMode) ? rawMode : 'orthodox';
  const vp = VIBE_PROMPTS[vibe];
  const idea = getIdea(input?.idea);
  const guardrails =
    'Start directly with the idea: never use generic intros ("This move...", "This follows the principle of...", "Playing X...", "It is important to...") ' +
    'or vague closers ("prepare for action", "improve your position", "set up future play"). ' +
    'Do not just restate the move or evaluation number. ' +
    'Do NOT mention, list or recommend any other move or candidate, and do not write move sequences. ' +
    'Plain text only: no markdown, no lists, no headings, no preamble.';
  const langInstruction = lang === 'ko'
    ? '\nLanguage: Reply in concise, natural Korean (한국어로 간결하게 한 문장으로 답하세요). Keep chess notation (SAN, e.g., Nf3, O-O, e5) intact.'
    : '';
  const system =
    'You are a concise chess coach teaching a beginner. ' + vp.intro +
    guardrails + '\n' +
    'Examples (match this direct tone):\n' +
    vp.examples.join('\n') + langInstruction;
  const user = `Position (FEN): ${fen}\nRecommended move: ${label}${f ? ` (UCI ${f.uci})` : ''}\n` +
    (f ? `Facts: ${factsText(f)}\n` : '') +
    `Engine evaluation: ${evalText(e, suppressMate)}\n` + (line ? `Engine's expected continuation (UCI, for your understanding only, do not quote): ${line}\n` : '') +
    vp.styleLine(idea) +
    vp.ask(label) +
    (lang === 'ko' ? '\n한국어로 간결하게 한 문장으로 답하세요. 체스 기보(SAN)는 원문 그대로 유지하세요.' : '');
  return { system, user };
}

// Sanitization (`sanitize`) and deterministic explanation (`explainMove` / `fallbackText`) live in explainer.js.

// ---- provider requests ----
export function buildRequest(settings, { system, user }) {
  const provider = Object.hasOwn(PROVIDERS, settings.provider) ? settings.provider : 'openai';
  const p = PROVIDERS[provider];
  const model = settings.model || p.model;
  const endpoint = (settings.endpoint || p.endpoint).replace('{model}', encodeURIComponent(model));
  const h = { 'content-type': 'application/json' };
  let body;
  if (provider === 'anthropic') {
    h['x-api-key'] = settings.apiKey; h['anthropic-version'] = '2023-06-01';
    h['anthropic-dangerous-direct-browser-access'] = 'true';
    body = { model, max_tokens: 120, system, messages: [{ role: 'user', content: user }] };
  } else if (provider === 'gemini') {
    h['x-goog-api-key'] = settings.apiKey;
    // Thinking models spend output tokens on hidden thoughts; with a small cap the visible text comes back empty.
    // - Gemini 2.5 flash/flash-lite: thinkingBudget 0 disables thinking (pro rejects 0, so it is left alone).
    // - Gemini 3.x flash + the *-latest aliases: use thinkingLevel 'low' (3.8 Flash rejects 'minimal' with HTTP 400, and
    //   thinkingBudget must not be sent alongside a level). Google advises leaving temperature at its default (1.0) on
    //   Gemini 3, so it is omitted there.
    // Thought parts are still filtered in extractText and maxOutputTokens leaves generous headroom.
    const generationConfig = { maxOutputTokens: 1024 };
    if (/gemini-3[\w.-]*|gemini-(flash|flash-lite)-latest/i.test(model)) generationConfig.thinkingConfig = { thinkingLevel: 'low' };
    else {
      generationConfig.temperature = 0.3;
      if (/gemini-2\.5-(flash|flash-lite)/i.test(model)) generationConfig.thinkingConfig = { thinkingBudget: 0 };
    }
    body = { systemInstruction: { parts: [{ text: system }] }, contents: [{ role: 'user', parts: [{ text: user }] }], generationConfig };
  } else {
    h.authorization = `Bearer ${settings.apiKey}`;
    body = { model, max_tokens: 120, temperature: 0.3, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] };
  }
  return { provider, endpoint, init: { method: 'POST', headers: h, body: JSON.stringify(body) } };
}

export function extractText(provider, json) {
  if (provider === 'anthropic') return json?.content?.map((c) => c.text || '').join(' ');
  if (provider === 'gemini') return json?.candidates?.[0]?.content?.parts?.filter((c) => c && !c.thought).map((c) => c.text || '').join('');
  return json?.choices?.[0]?.message?.content;
}

/** Short, key-free reason string for the UI. Never contains the API key. */
export function safeReason(msg, key, max = 80) {
  let r = String(msg ?? '').replace(/\s+/g, ' ').trim();
  if (key) r = r.split(String(key)).join('***');
  r = r.replace(/AIza[\w-]{10,}|sk-[\w-]{8,}/g, '***');
  return r.length > max ? r.slice(0, max - 1) + '…' : r;
}
const STATUS_TEXT = { 400: 'bad request', 401: 'bad key', 403: 'key not allowed', 404: 'model not found', 429: 'rate limited' };

class AiError extends Error { constructor(m, max) { super(m); this.max = max; } }

function wordCount(s) {
  return s && s.trim() ? s.trim().split(/\s+/).length : 0;
}

export function sanitizePostGame(text, maxWords = MAX_POSTGAME_WORDS, maxChars = MAX_POSTGAME_CHARS) {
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
  t = t.replace(/^(?:takeaway|summary|coaching(?:\s+tip)?|feedback|advice|focus)\s*:\s+/i, '').trim();
  if (!t) return '';

  const sentences = splitSentences(t)
    .map((s) => ({ ...s, text: s.text.replace(LIST_ITEM_START_RE, '').trim() }))
    .filter((s) => s.text && !/^(?:[-+•]|\d+[.)])$/.test(s.text));
  if (!sentences.length) return '';

  let picked = sentences[0].text;
  if (sentences.length >= 2) {
    const sep = (!sentences[0].spacedAfter && sentences[0].cjkEnded) ? '' : ' ';
    const two = `${sentences[0].text}${sep}${sentences[1].text}`.trim();
    if (wordCount(two) <= maxWords && two.length <= maxChars) picked = two;
  }
  if (wordCount(picked) > maxWords || picked.length > maxChars) {
    const words = picked.split(/\s+/);
    let out = '';
    for (const w of words.slice(0, maxWords)) {
      if ((out + ' ' + w).trim().length > maxChars - 1) break;
      out = (out + ' ' + w).trim();
    }
    picked = (out || picked.slice(0, maxChars - 1)).replace(/[,;:\s]+$/, '');
    if (!/[.!?。！？]$/.test(picked)) picked += '…';
  }
  return picked;
}

/**
 * Compact prompt for post-game feedback. Sends ONLY Stockfish's numeric summary and top <=3 moments (never raw PGNs).
 */
export function buildPostGamePrompt(recap = {}, opts = {}) {
  const r = recap && typeof recap === 'object' ? recap : {};
  const lang = normalizeLang(opts?.lang ?? r.lang);
  const accuracy = Number.isFinite(r.accuracy) ? `${Math.round(r.accuracy * 10) / 10}%` : 'unknown';
  const est = Number.isFinite(r.estimatedRating) ? `~${Math.round(r.estimatedRating)}` : 'unknown';
  const moveCount = Number.isFinite(r.moveCount) ? Math.max(0, Math.floor(r.moveCount)) : 0;
  const blunders = Number.isFinite(r.blunders) ? Math.max(0, Math.floor(r.blunders)) : 0;
  const mistakes = Number.isFinite(r.mistakes) ? Math.max(0, Math.floor(r.mistakes)) : 0;
  const moments = Array.isArray(r.moments)
    ? r.moments
        .filter((m) => m && typeof m === 'object' && typeof m.summary === 'string' && m.summary.trim())
        .slice(0, 3)
        .map((m) => {
          const title = typeof m.title === 'string' && m.title.trim() ? m.title.trim().slice(0, 40) : (m.kind || 'Moment');
          const sum = m.summary.replace(/\s+/g, ' ').trim().slice(0, 160);
          return `- ${title}: ${sum}`;
        })
    : [];

  const langInstruction = lang === 'ko'
    ? '\nLanguage: Reply in concise, natural Korean (한국어로 간결하게 한 문장으로 답하세요, 최대 2문장). Keep chess notation (SAN) intact.'
    : '';

  const system =
    'You are a concise chess coach giving post-game feedback. ' +
    'Write 1-2 concise, actionable coaching sentences (strictly <= ' + MAX_POSTGAME_WORDS + ' words total) grounded ONLY in the Stockfish summary below. ' +
    'Focus on the highest-leverage practical habit or lesson for the player\'s next game. ' +
    'Plain text only: no markdown, no bullet lists, no headings, no preamble, no invented stats or extra moves.' +
    langInstruction;

  const user =
    `Stockfish summary:\n` +
    `Accuracy: ${accuracy}\n` +
    `Estimated performance rating: ${est}\n` +
    `User moves analyzed: ${moveCount}\n` +
    `Blunders: ${blunders}, Mistakes: ${mistakes}\n` +
    (moments.length ? `Top moments:\n${moments.join('\n')}\n` : 'Top moments: Clean game with no major errors.\n') +
    `In 1-2 concise actionable coaching sentences (<= ${MAX_POSTGAME_WORDS} words, plain text), what should the player focus on next game?` +
    (lang === 'ko' ? '\n한국어로 간결하게 한 문장으로 답하세요(최대 2문장). 체스 기보(SAN)는 원문 그대로 유지하세요.' : '');

  return { system, user };
}

async function callProviderPrompt(settings, promptFn, fetchImpl, sanitizeFn) {
  const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  let timer;
  try {
    const prompt = typeof promptFn === 'function' ? promptFn() : promptFn;
    const req = buildRequest(settings, prompt);
    const init = { ...req.init, signal: ctl?.signal };
    const timeout = new Promise((_, rej) => {
      timer = setTimeout(() => { ctl?.abort(); rej(new AiError('timeout')); }, settings.timeoutMs || 8000);
    });
    const call = (async () => {
      const res = await fetchImpl(req.endpoint, init);
      if (!res.ok) {
        let detail = '';
        try { const j = await res.json(); detail = j?.error?.message || (typeof j?.error === 'string' ? j.error : ''); } catch { /* ignore */ }
        const word = STATUS_TEXT[res.status] || '';
        if (res.status === 404) {
          const snip = safeReason(detail, settings.apiKey, 120);
          throw new AiError(`HTTP 404 ${snip || word} - set Model in options`, 160);
        }
        throw new AiError(`HTTP ${res.status}${word ? ' ' + word : ''}${detail && !word ? ' ' + detail : ''}`);
      }
      let json;
      try { json = await res.json(); } catch { throw new AiError('bad response'); }
      const raw = extractText(req.provider, json);
      if (!sanitizeFn(raw)) {
        const why = json?.promptFeedback?.blockReason || json?.candidates?.[0]?.finishReason;
        throw new AiError(`empty response${why ? ' (' + why + ')' : ''}`);
      }
      return raw;
    })();
    const text = sanitizeFn(await Promise.race([call, timeout]));
    if (!text) return { ok: false, reason: 'empty response' };
    return { ok: true, text };
  } catch (e) {
    return {
      ok: false,
      reason: e instanceof AiError ? safeReason(e.message, settings.apiKey, e.max || 80) : 'network error',
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Optional hybrid post-game coaching takeaway. Falls back cleanly to buildEngineTakeaway(recap)
 * when useAi is false, no key is configured, or on HTTP/network/timeout error. Never leaks API keys.
 */
export async function explainPostGame(recap, settings, fetchImpl = globalThis.fetch?.bind(globalThis), opts = {}) {
  const lang = normalizeLang(opts?.lang ?? recap?.lang);
  const engineText = buildEngineTakeaway(recap, { lang });
  let resolved = settings;
  if (!resolved) {
    try { resolved = await getSettings(); } catch { return { text: engineText, source: 'fallback', reason: 'settings unavailable' }; }
  } else if (typeof resolved.get === 'function') {
    try { resolved = await getSettings(resolved); } catch { return { text: engineText, source: 'fallback', reason: 'settings unavailable' }; }
  } else if (typeof resolved === 'object') {
    resolved = { ...DEFAULT_SETTINGS, ...resolved, useAi: Boolean(resolved.useAi) };
  } else {
    return { text: engineText, source: 'fallback', reason: 'settings unavailable' };
  }

  if (!resolved?.useAi) return { text: engineText, source: 'engine' };
  if (!resolved.apiKey || !String(resolved.apiKey).trim()) return { text: engineText, source: 'fallback', reason: 'no key' };
  if (!fetchImpl) return { text: engineText, source: 'fallback', reason: 'fetch unavailable' };

  const res = await callProviderPrompt(resolved, () => buildPostGamePrompt(recap, { lang }), fetchImpl, sanitizePostGame);
  if (res.ok) return { text: res.text, source: 'llm' };
  return { text: engineText, source: 'fallback', reason: res.reason };
}

/** createRationaleService({getSettings, fetchImpl}).explain({fen,best,pv,eval}) -> {text, source:'engine'|'llm'|'fallback', reason?} */
export function createRationaleService({ getSettings: gs = getSettings, fetchImpl = globalThis.fetch?.bind(globalThis) } = {}) {
  async function explain(input) {
    input = input || {};
    const fb = (reason) => ({ text: explainMove(input), source: 'fallback', reason });
    let settings;
    try { settings = await gs(); } catch { return fb('settings unavailable'); }
    if (!settings?.useAi) return { text: explainMove(input), source: 'engine' };
    if (!settings.apiKey || !String(settings.apiKey).trim()) return fb('no key');
    if (!fetchImpl) return fb('fetch unavailable');
    const res = await callProviderPrompt(settings, () => buildPrompt(input), fetchImpl, sanitize);
    if (res.ok) return { text: res.text, source: 'llm' };
    return fb(res.reason);
  }

  async function explainPostGameWithService(recap, opts = {}) {
    const lang = normalizeLang(opts?.lang ?? recap?.lang);
    let settings;
    try { settings = await gs(); } catch { return { text: buildEngineTakeaway(recap, { lang }), source: 'fallback', reason: 'settings unavailable' }; }
    return explainPostGame(recap, settings, fetchImpl, { lang });
  }

  return { explain, explainPostGame: explainPostGameWithService };
}
