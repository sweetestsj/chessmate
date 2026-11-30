// Stockfish UCI wrapper. Pure helpers + an injectable-worker engine (unit-testable with a fake worker).
// Worker contract: { postMessage(string), onmessage = (ev) => ev.data is a string line, terminate() }.

const MOVE_RE = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/;

/** Parse a UCI "info ..." line. Returns null if it carries no score/depth. Score is from the side to move's view. */
export function parseInfoLine(line) {
  if (typeof line !== 'string' || !line.startsWith('info ')) return null;
  const t = line.trim().split(/\s+/);
  const out = { depth: null, scoreCp: null, mate: null, pv: [] };
  for (let i = 1; i < t.length; i++) {
    if (t[i] === 'depth') out.depth = parseInt(t[++i], 10);
    else if (t[i] === 'multipv') out.multipv = parseInt(t[++i], 10);
    else if (t[i] === 'score') {
      const kind = t[++i];
      const v = parseInt(t[++i], 10);
      if (kind === 'cp') out.scoreCp = v;
      else if (kind === 'mate') out.mate = v;
    } else if (t[i] === 'pv') { out.pv = t.slice(i + 1); break; }
  }
  if (out.depth == null && out.scoreCp == null && out.mate == null) return null;
  return out;
}

/** Parse "bestmove e2e4 [ponder ...]" -> {from,to,promotion} or null ("(none)", non-bestmove). */
export function parseBestMove(line) {
  if (typeof line !== 'string') return null;
  const m = line.trim().match(/^bestmove\s+(\S+)/);
  if (!m) return null;
  const mm = m[1].match(MOVE_RE);
  return mm ? { from: mm[1], to: mm[2], promotion: mm[3] || null } : null;
}

/** Human-readable eval: "+0.35", "-1.20", "M3", "-M2". */
export function formatEval({ evalCp = null, mate = null } = {}) {
  if (mate != null) return mate < 0 ? `-M${-mate}` : `M${mate}`;
  if (evalCp == null) return '?';
  const v = evalCp / 100;
  return (v > 0 ? '+' : '') + v.toFixed(2);
}

export function cancelledError() {
  const e = new Error('search cancelled');
  e.name = 'AbortError';
  return e;
}

/**
 * createEngine({ workerFactory, options? }) -> { analyze, stop, dispose }
 * analyze(fen, {depth|movetime}) -> Promise<{best, evalCp, mate, pv, depth}> (eval is side-to-move relative).
 * A new analyze() cancels the running one (its promise rejects with AbortError).
 */
export function createEngine({ workerFactory, options = {} } = {}) {
  if (typeof workerFactory !== 'function') throw new Error('workerFactory required');
  let worker = null;
  let listener = null; // current line consumer
  let disposed = false;
  let ready = null;
  let current = null; // {cancel, done: Promise}

  const send = (s) => worker.postMessage(s);
  const waitFor = (pred) => new Promise((resolve) => {
    const prev = listener;
    listener = (line) => { if (pred(line)) { listener = prev; resolve(line); } };
  });

  function init() {
    if (ready) return ready;
    worker = workerFactory();
    worker.onmessage = (ev) => {
      const line = typeof ev === 'string' ? ev : ev && ev.data;
      if (typeof line === 'string' && listener) listener(line.trim());
    };
    ready = (async () => {
      const uciok = waitFor((l) => l === 'uciok');
      send('uci');
      await uciok;
      for (const [k, v] of Object.entries({ Threads: 1, Hash: 16, ...options })) send(`setoption name ${k} value ${v}`);
      const rok = waitFor((l) => l === 'readyok');
      send('isready');
      await rok;
    })();
    return ready;
  }

  async function analyze(fen, { depth, movetime } = {}) {
    if (disposed) throw new Error('engine disposed');
    if (typeof fen !== 'string' || !fen.trim()) throw new Error('fen required');
    const prior = current;
    if (prior) prior.cancel();
    const mine = {};
    current = mine;
    let cancelled = false;
    let rejectMe;
    const cancelP = new Promise((_, rej) => { rejectMe = rej; });
    mine.cancel = () => { if (!cancelled) { cancelled = true; rejectMe(cancelledError()); } };

    const run = (async () => {
      await init();
      if (prior) await prior.done.catch(() => {}); // wait for stale bestmove so it can't pollute this search
      if (cancelled || disposed) throw cancelledError();
      let info = { depth: null, scoreCp: null, mate: null, pv: [] };
      const finished = new Promise((resolve) => {
        listener = (line) => {
          if (line.startsWith('info ')) {
            const p = parseInfoLine(line);
            if (p && p.pv.length && (p.multipv == null || p.multipv === 1)) info = p;
          } else if (line.startsWith('bestmove')) { listener = null; resolve(line); }
        };
      });
      mine.stop = () => send('stop');
      send(`position fen ${fen}`);
      send(movetime ? `go movetime ${movetime}` : `go depth ${depth || 12}`);
      const line = await finished;
      if (cancelled) throw cancelledError();
      return { best: parseBestMove(line), evalCp: info.scoreCp, mate: info.mate, pv: info.pv, depth: info.depth };
    })();
    mine.done = run.catch(() => {});
    if (prior) prior.stop && prior.stop();
    return Promise.race([run, cancelP]);
  }

  function stop() {
    if (current) { current.cancel(); current.stop && current.stop(); }
  }

  function dispose() {
    disposed = true;
    stop();
    if (worker) { try { worker.terminate(); } catch {} worker = null; }
  }

  return { analyze, stop, dispose };
}

/**
 * Worker factory for a MV3 content script. Content scripts cannot `new Worker(chrome-extension://...)` from an
 * https page (cross-origin), so we fetch the script + wasm via the extension origin, wrap them in same-origin
 * blob: URLs and pass the wasm blob URL in the location hash (Stockfish.js reads it from there).
 * Requires the vendor files in manifest web_accessible_resources. Returns a sync factory after async prepare.
 */
export async function prepareBlobWorkerFactory(getURL = (p) => chrome.runtime.getURL(p), fetchFn = fetch) {
  const [js, wasm] = await Promise.all([
    fetchFn(getURL('vendor/stockfish/stockfish-lite-single.js')).then((r) => r.blob()),
    fetchFn(getURL('vendor/stockfish/stockfish-lite-single.wasm')).then((r) => r.arrayBuffer()),
  ]);
  const jsUrl = URL.createObjectURL(new Blob([js], { type: 'text/javascript' }));
  const wasmUrl = URL.createObjectURL(new Blob([wasm], { type: 'application/wasm' }));
  return () => new Worker(`${jsUrl}#${encodeURIComponent(wasmUrl)}`);
}
