// LLM rationale (M3). The engine picks the move; the LLM only EXPLAINS it.
// The API key is never logged, thrown, or placed in returned text.

import { moveFacts } from './san.js';

export const PROVIDERS = {
  openai: { label: 'OpenAI-compatible', endpoint: 'https://api.openai.com/v1/chat/completions', model: 'gpt-6-luna' },
  anthropic: { label: 'Anthropic', endpoint: 'https://api.anthropic.com/v1/messages', model: 'claude-haiku-5-5' },
  gemini: { label: 'Google Gemini', endpoint: 'https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent', model: 'gemini-flash-latest' },
};
export const DEFAULT_SETTINGS = { provider: 'openai', endpoint: '', model: '', apiKey: '', timeoutMs: 8000 };
const STORAGE_KEY = 'chessmate.settings';
export const MAX_CHARS = 280;
export const MAX_WORDS = 49; // hard cap: the 'why' is always < 50 words

function defaultStorage() {
  return globalThis.chrome?.storage?.local;
}

export async function getSettings(storage = defaultStorage()) {
  let saved = {};
  try {
    if (storage) saved = (await storage.get(STORAGE_KEY))?.[STORAGE_KEY] || {};
  } catch { /* ignore */ }
  return { ...DEFAULT_SETTINGS, ...saved };
}

export async function saveSettings(settings, storage = defaultStorage()) {
  if (!storage) throw new Error('storage unavailable');
  const clean = {};
  for (const k of Object.keys(DEFAULT_SETTINGS)) if (settings?.[k] !== undefined) clean[k] = settings[k];
  await storage.set({ [STORAGE_KEY]: clean });
  return { ...DEFAULT_SETTINGS, ...clean };
}

// ---- input normalisation (accepts engine.analyze() result shape) ----
function moveStr(m) {
  if (!m) return '';
  if (typeof m === 'string') return m;
  return `${m.from || ''}${m.to || ''}${m.promotion || ''}`;
}
function normEval(input) {
  const e = input.eval;
  let cp = input.evalCp ?? null, mate = input.mate ?? null;
  if (typeof e === 'number') cp = e;
  else if (e && typeof e === 'object') { cp = e.evalCp ?? e.cp ?? cp; mate = e.mate ?? mate; }
  return { cp, mate };
}
function evalText({ cp, mate }) {
  if (mate != null) return mate < 0 ? `getting mated in ${-mate}` : `mate in ${mate}`;
  if (cp == null) return 'unknown';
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

/** Plain-language aims of the offbeat ideas produced by modes.js (`idea` tags). */
const IDEAS = {
  'flank-pawn': { aim: 'gains space on the wing and prepares a later break' },
  'pawn-lever': { aim: 'a quiet pawn lever that challenges the enemy pawn structure' },
  'knight-rim': { aim: 'an unusual knight route that heads for a better square' },
  'knight-hop': { aim: 'an unexpected knight route to a more active square' },
  fianchetto: { aim: 'the bishop on the long diagonal eyes the centre from afar' },
  'rook-lift': { aim: 'the rook swings into the game along an open path' },
  'queen-manoeuvre': { aim: 'the queen relocates to a more useful post' },
  'king-walk': { aim: 'the king steps to a safer or more useful square' },
  retreat: { aim: 'a regrouping step back that keeps the pieces coordinated' },
  edge: { aim: 'the piece slides to the edge where it is surprisingly useful' },
};

export function buildPrompt(input) {
  const { fen, best, pv = [], eval: ev, evalCp, mate } = input || {};
  const bestMove = moveStr(best);
  const e = normEval({ eval: ev, evalCp, mate });
  const f = moveFacts(fen, best);
  const label = f?.san || bestMove;
  const line = (pv || []).slice(1, 4).join(' ');
  const gimmicky = input?.mode === 'gimmicky';
  const idea = IDEAS[input?.idea];
  const system = gimmicky ? 'You are a friendly chess coach teaching a beginner. The engine Stockfish confirmed this UNUSUAL, offbeat move is still sound ' +
    '(only a hair worse than its top choice), and the player chose to try something different. ' +
    `Write the "why": ONE or TWO sentences, strictly under ${MAX_WORDS + 1} words, saying why this offbeat idea is still sound (no tactical or positional problem) ` +
    'and what it aims for (for example space on the flank, a pawn lever, a rook lift, an unexpected knight route, a fianchetto, surprising the opponent). ' +
    'Do NOT mention, list or recommend any other move or candidate, and do not write move sequences. ' +
    'Plain text only: no markdown, no lists, no headings, no preamble.' :
    'You are a friendly chess coach teaching a beginner. The engine Stockfish has ALREADY chosen the best move. ' +
    `Write the "why": ONE or TWO sentences, strictly under ${MAX_WORDS + 1} words, that TEACH the underlying chess principle ` +
    '(for example development, centre control, king safety, a tactic or threat, winning material, pawn structure, activity). ' +
    'Name the principle in plain words and say how it applies here. Do NOT just restate the move or the evaluation number. ' +
    'Do NOT mention, list or recommend any other move or candidate, and do not write move sequences. ' +
    'Plain text only: no markdown, no lists, no headings, no preamble.';
  const user = `Position (FEN): ${fen}\nRecommended move: ${label}${f ? ` (UCI ${f.uci})` : ''}\n` +
    (f ? `Facts: ${factsText(f)}\n` : '') +
    `Engine evaluation: ${evalText(e)}\n` + (line ? `Engine's expected continuation (UCI, for your understanding only, do not quote): ${line}\n` : '') +
    (gimmicky ? `Style: unusual but sound move${idea ? `; its idea: ${idea.aim}` : ''}\n` : '') +
    (gimmicky ? `In under ${MAX_WORDS + 1} words, explain why ${label} is still sound and what it aims for.` :
      `Teach, in under ${MAX_WORDS + 1} words, the principle behind ${label}.`);
  return { system, user };
}

const wordCount = (s) => (s.trim() ? s.trim().split(/\s+/).length : 0);

/** Hard cap: result never has more than MAX_WORDS words (and MAX_CHARS chars). */
export function sanitize(text) {
  if (typeof text !== 'string') return '';
  let t = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`#>~]+/g, '')
    .replace(/^\s*(?:[-+•]|\d+[.)])\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!t) return '';
  const sentences = (t.match(/[^.!?。！？]+[.!?。！？]+(?=\s|$)|[^.!?。！？]+$/g) || [t]).map((s) => s.trim()).filter(Boolean);
  t = sentences.slice(0, 2).join(' ');
  if (wordCount(t) > MAX_WORDS || t.length > MAX_CHARS) {
    // prefer whole sentences within the cap
    const first = sentences[0] || t;
    if (sentences.length > 1 && wordCount(first) <= MAX_WORDS && first.length <= MAX_CHARS) t = first;
    else {
      const words = first.split(' ');
      let out = '';
      for (const w of words.slice(0, MAX_WORDS)) {
        if ((out + ' ' + w).trim().length > MAX_CHARS - 1) break;
        out = (out + ' ' + w).trim();
      }
      // a long unbroken token (no spaces, e.g. CJK): cut by characters
      if (!out) out = first.slice(0, MAX_CHARS - 1);
      t = out.replace(/[,;:\s]+$/, '');
      if (!/[.!?。！？]$/.test(t)) t += '…';
    }
  }
  return t;
}

/** Principle-based offline text from deterministic position facts (<50 words). */
export function fallbackText(input) {
  const { fen, best, eval: ev, evalCp, mate } = input || {};
  const f = moveFacts(fen, best);
  const { cp, mate: mt } = normEval({ eval: ev, evalCp, mate });
  const m = f?.san || moveStr(best);
  let t;
  if (mt != null && mt > 0) t = `This leads to checkmate in ${mt}: keep making threats the enemy king cannot escape.`;
  else if (f?.mate) t = 'This delivers checkmate: the king is attacked and has no escape.';
  else if (f?.captured && f.capturedValue >= 3) t = `Winning material: capturing the ${f.captured} gives you an advantage, since extra pieces make every later plan easier.`;
  else if (f?.captured) t = `Winning material: capturing the ${f.captured} keeps you ahead. Always check a capture is safe first.`;
  else if (f?.castle) t = 'King safety: castling tucks your king away behind pawns and brings the rook into play.';
  else if (f?.check) t = `This check forces your opponent to respond, so you keep the initiative${f.threatens ? ` and also hit a ${f.threatens}` : ''}.`;
  else if (f?.threatens) t = `Tactics: the ${f.piece} now attacks an enemy ${f.threatens}, creating a threat your opponent must deal with.`;
  else if (f?.develops) t = `Development: the ${f.piece} comes out toward the centre, where it controls more squares, and helps you get ready to castle.`;
  else if (f?.type === 'p' && f.centre) t = 'Centre control: a pawn in the middle gives your pieces space and room to develop.';
  else if (f?.promotion) t = `Promotion: the pawn becomes a ${f.promotion}, a huge boost in material and power.`;
  else if (f?.centre) t = `Centre control: the ${f.piece} is stronger in the middle, where it reaches more squares.`;
  else if (f) t = `Activity: this ${f.piece} move improves your pieces' placement and keeps your position safe and coordinated.`;
  else t = `${m ? m + ' is' : 'This is'} the engine's choice because it improves your position.`;
  const idea = IDEAS[input?.idea];
  if (input?.mode === 'gimmicky' && !(mt != null && mt !== 0) && !f?.mate) {
    t = `Offbeat but sound: ${f ? 'this ' + f.piece + ' move' : 'this move'} ${idea ? idea.aim : 'sidesteps the usual choice'}, and the engine finds it costs almost nothing compared with the main line.`;
  }
  if (mt != null && mt < 0) t = 'You are in danger of being mated, so this is the best defence: protect your king first.';
  else if (cp != null && cp <= -300 && !f?.captured && !f?.check) t = `Defence: you are under pressure, so this ${f?.piece || 'move'} limits the damage and protects what matters most.`;
  return sanitize(t) || 'Improve your pieces and keep your king safe.';
}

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

/** createRationaleService({getSettings, fetchImpl}).explain({fen,best,pv,eval}) -> {text, source:'llm'|'fallback', reason?} */
export function createRationaleService({ getSettings: gs = getSettings, fetchImpl = globalThis.fetch?.bind(globalThis) } = {}) {
  async function explain(input) {
    input = input || {};
    const fb = (reason) => ({ text: fallbackText(input), source: 'fallback', reason });
    let settings;
    try { settings = await gs(); } catch { return fb('settings unavailable'); }
    if (!settings?.apiKey || !String(settings.apiKey).trim()) return fb('no key');
    if (!fetchImpl) return fb('fetch unavailable');
    const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    let timer;
    try {
      const req = buildRequest(settings, buildPrompt(input));
      const init = { ...req.init, signal: ctl?.signal };
      const timeout = new Promise((_, rej) => { timer = setTimeout(() => { ctl?.abort(); rej(new AiError('timeout')); }, settings.timeoutMs || 8000); });
      const call = (async () => {
        const res = await fetchImpl(req.endpoint, init);
        if (!res.ok) {
          let detail = '';
          try { const j = await res.json(); detail = j?.error?.message || (typeof j?.error === 'string' ? j.error : ''); } catch { /* ignore */ }
          const word = STATUS_TEXT[res.status] || '';
          if (res.status === 404) {
            // The provider message says why (e.g. "model no longer available"); show a short, key-free snippet.
            const snip = safeReason(detail, settings.apiKey, 120);
            throw new AiError(`HTTP 404 ${snip || word} - set Model in options`, 160);
          }
          throw new AiError(`HTTP ${res.status}${word ? ' ' + word : ''}${detail && !word ? ' ' + detail : ''}`);
        }
        let json;
        try { json = await res.json(); } catch { throw new AiError('bad response'); }
        const raw = extractText(req.provider, json);
        if (!sanitize(raw)) {
          const why = json?.promptFeedback?.blockReason || json?.candidates?.[0]?.finishReason;
          throw new AiError(`empty response${why ? ' (' + why + ')' : ''}`);
        }
        return raw;
      })();
      const text = sanitize(await Promise.race([call, timeout]));
      if (!text) return fb('empty response');
      return { text, source: 'llm' };
    } catch (e) {
      // never surface/log anything that could contain the key: only our own short messages, redacted
      return fb(e instanceof AiError ? safeReason(e.message, settings.apiKey, e.max || 80) : 'network error');
    } finally { clearTimeout(timer); }
  }
  return { explain };
}
