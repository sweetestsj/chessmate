// MV3 service worker: performs the LLM call outside the chess.com page (no page CORS/CSP).
// The API key never leaves this context except in the provider request headers.
import { createRationaleService } from './rationale.js';
import { buildEngineTakeaway } from './feedback.js';
import { normalizeLang } from './i18n.js';

/** Pure handler; deps injectable. Returns a Promise for async messages, or undefined to ignore. */
export function handleMessage(msg, { service, openOptions } = {}) {
  if (msg?.type === 'chessmate:explain') {
    const input = msg.lang != null ? { ...(msg.input || {}), lang: normalizeLang(msg.lang) } : (msg.input || {});
    return Promise.resolve(service.explain(input)).catch(() => ({ text: '', source: 'fallback' }));
  }
  if (msg?.type === 'chessmate:explainPostGame' || msg?.type === 'chessmate.explainPostGame') {
    const recap = msg.recap || msg.input || {};
    const lang = normalizeLang(msg.lang ?? recap.lang);
    const fb = () => ({ text: buildEngineTakeaway(recap, { lang }), source: 'fallback' });
    if (typeof service?.explainPostGame !== 'function') return Promise.resolve(fb());
    return Promise.resolve(msg.lang != null ? service.explainPostGame(recap, { lang }) : service.explainPostGame(recap)).catch(fb);
  }
  if (msg?.type === 'chessmate:openOptions') {
    try { openOptions?.(); } catch { /* ignore */ }
    return Promise.resolve({ ok: true });
  }
  return undefined;
}

export function register(chromeApi = globalThis.chrome, service = createRationaleService()) {
  chromeApi?.runtime?.onMessage?.addListener((msg, _sender, sendResponse) => {
    const p = handleMessage(msg, { service, openOptions: () => chromeApi.runtime.openOptionsPage() });
    if (!p) return false;
    p.then(sendResponse);
    return true; // async response
  });
}

register();
