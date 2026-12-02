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
export const MAX_CHARS = 180;
export const MAX_WORDS = 25; // hard cap: the 'why' is <= 25 words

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

/** Plain-language aims and concise offline tips for the offbeat ideas produced by modes.js (`idea` tags). */
const IDEAS = {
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
};

const getIdea = (id) => (typeof id === 'string' && Object.hasOwn(IDEAS, id) ? IDEAS[id] : null);

export function buildPrompt(input) {
  const { fen, best, pv = [], eval: ev, evalCp, mate } = input || {};
  const bestMove = moveStr(best);
  const e = normEval({ eval: ev, evalCp, mate });
  const f = moveFacts(fen, best);
  const label = f?.san || bestMove;
  const line = (pv || []).slice(1, 4).join(' ');
  const gimmicky = input?.mode === 'gimmicky';
  const idea = getIdea(input?.idea);
  const guardrails =
    'Start directly with the idea: never use generic intros ("This move...", "This follows the principle of...", "Playing X...", "It is important to...") ' +
    'or vague closers ("prepare for action", "improve your position", "set up future play"). ' +
    'Do not just restate the move or evaluation number. ' +
    'Do NOT mention, list or recommend any other move or candidate, and do not write move sequences. ' +
    'Plain text only: no markdown, no lists, no headings, no preamble.';
  const system = gimmicky ?
    'You are a concise chess coach teaching a beginner. Stockfish confirmed this UNUSUAL, offbeat move is still sound (only slightly behind the top choice). ' +
    `Write ONE crisp, scannable sentence (10-20 words, strictly <= ${MAX_WORDS} words) stating the concrete board effect and why this offbeat idea stays sound. ` +
    guardrails + '\n' +
    'Examples (match this direct tone):\n' +
    'Grab flank space to challenge the enemy pawn chain without weakening your king.\n' +
    'Route the knight via the edge toward a strong outpost without dropping material.\n' +
    'Fianchetto the bishop onto the long diagonal to pressure the centre safely from afar.' :
    'You are a concise chess coach teaching a beginner. Stockfish has ALREADY chosen the best move. ' +
    `Write ONE crisp, scannable sentence (10-20 words, strictly <= ${MAX_WORDS} words) stating the concrete board effect or actionable chess principle. ` +
    guardrails + '\n' +
    'Examples (match this direct tone):\n' +
    'Bring your knights and bishops off their starting squares early so they can control important central squares.\n' +
    'Castle early to tuck your king safely behind pawns while swinging a rook toward the centre.\n' +
    'Attack the undefended bishop to win material or force a passive retreat.';
  const user = `Position (FEN): ${fen}\nRecommended move: ${label}${f ? ` (UCI ${f.uci})` : ''}\n` +
    (f ? `Facts: ${factsText(f)}\n` : '') +
    `Engine evaluation: ${evalText(e)}\n` + (line ? `Engine's expected continuation (UCI, for your understanding only, do not quote): ${line}\n` : '') +
    (gimmicky ? `Style: unusual but sound move${idea ? `; its idea: ${idea.aim}` : ''}\n` : '') +
    (gimmicky ? `In ONE crisp sentence (10-20 words, <= ${MAX_WORDS} words, no generic intro), state what ${label} accomplishes on the board and why it stays sound.` :
      `In ONE crisp sentence (10-20 words, <= ${MAX_WORDS} words, no generic intro), state the concrete board effect or chess principle behind ${label}.`);
  return { system, user };
}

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
const LIST_ITEM_GLOBAL_RE = new RegExp(String.raw`^\s*(?:[-+•]|\d+\)|\d+\.(?!\s+(?:\.\.\.|${SAN_TOKEN})))\s+`, 'gm');
const LIST_ITEM_START_RE = new RegExp(String.raw`^(?:[-+•]|\d+\)|\d+\.(?!\s+(?:\.\.\.|${SAN_TOKEN})))\s+(?=\S)`);

function splitSentences(t) {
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

/** Concise principle-based offline text from deterministic position facts (<=25 words). */
export function fallbackText(input) {
  const { fen, best, eval: ev, evalCp, mate } = input || {};
  const f = moveFacts(fen, best);
  const { cp, mate: mt } = normEval({ eval: ev, evalCp, mate });
  let t;
  if (mt != null && mt > 0) t = `Force checkmate in ${mt} by keeping relentless pressure on the enemy king.`;
  else if (f?.mate) t = 'Deliver checkmate because the attacked king has no legal escape.';
  else if (f?.captured && f.capturedValue >= 3) t = `Capture the ${f.captured} to win valuable material and simplify the position in your favour.`;
  else if (f?.captured) t = `Capture the ${f.captured} to gain material, checking first that the capture is safe.`;
  else if (f?.castle) t = 'Castle now to tuck your king behind pawns and bring the rook into play.';
  else if (f?.check) t = `Give check to force a reply and keep the initiative${f.threatens ? ` while attacking the ${f.threatens}` : ''}.`;
  else if (f?.threatens) t = `Attack the enemy ${f.threatens} with your ${f.piece} to force an immediate defensive concession.`;
  else if (f?.develops) t = `Develop your ${f.piece} off its starting square to control central squares and clear space to castle.`;
  else if (f?.type === 'p' && f.centre) t = 'Stake out central space with your pawn to open lines for your minor pieces.';
  else if (f?.promotion) t = `Promote the pawn to a ${f.promotion} for an immediate, decisive surge in material.`;
  else if (f?.centre) t = `Place your ${f.piece} in the centre where it controls far more squares.`;
  else if (f) t = `Reposition your ${f.piece} to a more active square that keeps your pieces coordinated.`;
  else t = 'Claim active squares with your pieces while keeping your king well protected.';
  const idea = getIdea(input?.idea);
  if (input?.mode === 'gimmicky' && !(mt != null && mt !== 0) && !f?.mate) {
    t = idea ? idea.tip : `Play an offbeat ${f ? f.piece + ' ' : ''}line that surprises your opponent while staying sound.`;
  }
  if (mt != null && mt < 0) t = 'Defend your king immediately to avoid getting mated and look for counterplay.';
  else if (cp != null && cp <= -300 && !f?.captured && !f?.check) t = `Stay solid under pressure by shielding weak squares and defending with your ${f?.piece || 'pieces'}.`;
  return sanitize(t) || 'Keep your pieces active on key squares and shield your king.';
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
