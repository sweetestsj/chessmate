// MV3 service worker: performs the LLM call outside the chess.com page (no page CORS/CSP).
// The API key never leaves this context except in the provider request headers.
import { createRationaleService } from './rationale.js';

/** Pure handler; deps injectable. Returns a Promise for async messages, or undefined to ignore. */
export function handleMessage(msg, { service, openOptions } = {}) {
  if (msg?.type === 'chessmate:explain') {
    return Promise.resolve(service.explain(msg.input || {})).catch(() => ({ text: '', source: 'fallback' }));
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
