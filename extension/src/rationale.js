// LLM rationale (M3). The engine picks the move; the LLM only EXPLAINS it.
// The API key is never logged, thrown, or placed in returned text.

export const PROVIDERS = {
  openai: { label: 'OpenAI-compatible', endpoint: 'https://api.openai.com/v1/chat/completions', model: 'gpt-4o-mini' },
  anthropic: { label: 'Anthropic', endpoint: 'https://api.anthropic.com/v1/messages', model: 'claude-3-5-haiku-latest' },
  gemini: { label: 'Google Gemini', endpoint: 'https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent', model: 'gemini-1.5-flash' },
};
export const DEFAULT_SETTINGS = { provider: 'openai', endpoint: '', model: '', apiKey: '', timeoutMs: 8000 };
const STORAGE_KEY = 'chessmate.settings';
export const MAX_CHARS = 280;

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

export function buildPrompt({ fen, best, pv = [], eval: ev, evalCp, mate } = {}) {
  const bestMove = moveStr(best);
  const e = normEval({ eval: ev, evalCp, mate });
  const line = (pv || []).slice(0, 6).join(' ');
  const system = 'You are a friendly chess coach for beginners. The chess engine Stockfish has ALREADY chosen the best move. ' +
    'Your only job is to EXPLAIN why that move is good in 1-2 short, plain-English sentences. ' +
    'Do NOT suggest, mention or recommend any other move. No markdown, no lists, no jargon.';
  const user = `Position (FEN): ${fen}\nEngine's best move (UCI): ${bestMove}\nMain line (UCI): ${line || bestMove}\n` +
    `Evaluation: ${evalText(e)}\nExplain in 1-2 beginner-friendly sentences why ${bestMove} is the move. Do not suggest any other move.`;
  return { system, user };
}

export function sanitize(text) {
  if (typeof text !== 'string') return '';
  let t = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`#>~]+/g, '')
    .replace(/^\s*[-+]\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!t) return '';
  const sentences = t.match(/[^.!?]+[.!?]+(?=\s|$)|[^.!?]+$/g) || [t];
  t = sentences.slice(0, 2).map((s) => s.trim()).join(' ');
  if (t.length > MAX_CHARS) {
    t = t.slice(0, MAX_CHARS - 1);
    const sp = t.lastIndexOf(' ');
    t = (sp > 150 ? t.slice(0, sp) : t).replace(/[,;:\s]+$/, '') + '…';
  }
  return t;
}

export function fallbackText({ best, eval: ev, evalCp, mate } = {}) {
  const m = moveStr(best);
  const { cp, mate: mt } = normEval({ eval: ev, evalCp, mate });
  const move = m ? `Stockfish likes ${m}` : 'Stockfish has a suggestion';
  if (mt != null) return mt > 0 ? `${move}; it leads to checkmate in ${mt}.` : `${move}; you are in danger of being mated, so it is the best defence.`;
  if (cp == null) return `${move}.`;
  const a = Math.abs(cp);
  let d;
  if (a < 30) d = 'the position is about equal';
  else if (a < 100) d = cp > 0 ? "you're slightly better" : "you're slightly worse";
  else if (a < 300) d = cp > 0 ? "you're clearly better" : "you're clearly worse";
  else d = cp > 0 ? "you're winning" : "you're losing";
  return `${move}; ${d}.`;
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
    body = { model, max_tokens: 150, system, messages: [{ role: 'user', content: user }] };
  } else if (provider === 'gemini') {
    h['x-goog-api-key'] = settings.apiKey;
    body = { systemInstruction: { parts: [{ text: system }] }, contents: [{ role: 'user', parts: [{ text: user }] }],
      generationConfig: { maxOutputTokens: 150, temperature: 0.3 } };
  } else {
    h.authorization = `Bearer ${settings.apiKey}`;
    body = { model, max_tokens: 150, temperature: 0.3, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] };
  }
  return { provider, endpoint, init: { method: 'POST', headers: h, body: JSON.stringify(body) } };
}

export function extractText(provider, json) {
  if (provider === 'anthropic') return json?.content?.map((c) => c.text || '').join(' ');
  if (provider === 'gemini') return json?.candidates?.[0]?.content?.parts?.map((c) => c.text || '').join(' ');
  return json?.choices?.[0]?.message?.content;
}

/** createRationaleService({getSettings, fetchImpl}).explain({fen,best,pv,eval}) -> {text, source:'llm'|'fallback'} */
export function createRationaleService({ getSettings: gs = getSettings, fetchImpl = globalThis.fetch?.bind(globalThis) } = {}) {
  async function explain(input = {}) {
    const fb = () => ({ text: fallbackText(input), source: 'fallback' });
    let settings;
    try { settings = await gs(); } catch { return fb(); }
    if (!settings?.apiKey || !fetchImpl) return fb();
    const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    let timer;
    try {
      const req = buildRequest(settings, buildPrompt(input));
      const init = { ...req.init, signal: ctl?.signal };
      const timeout = new Promise((_, rej) => { timer = setTimeout(() => { ctl?.abort(); rej(new Error('timeout')); }, settings.timeoutMs || 8000); });
      const call = (async () => {
        const res = await fetchImpl(req.endpoint, init);
        if (!res.ok) throw new Error(`http ${res.status}`);
        return extractText(req.provider, await res.json());
      })();
      const text = sanitize(await Promise.race([call, timeout]));
      if (!text) return fb();
      return { text, source: 'llm' };
    } catch {
      return fb(); // errors deliberately swallowed: never surface/log anything that could contain the key
    } finally { clearTimeout(timer); }
  }
  return { explain };
}
