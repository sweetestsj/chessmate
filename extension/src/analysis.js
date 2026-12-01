// Analysis scheduler: one engine, many consumers. Caches results per position, de-duplicates identical requests,
// runs 'high' priority jobs (the user's-turn suggestion) before 'low' ones (blunder-detector back-fill) and preempts
// a running low job for a high one (the preempted job is re-queued, never lost). Pure: engine + timers injected.
import { positionKey } from './san.js';

const isAbort = (e) => e && e.name === 'AbortError';
const satisfies = (have, want) => have.multipv >= want.multipv && have.movetime >= want.movetime;

/**
 * createAnalysisScheduler({ analyze(fen,{movetime,multipv}) -> Promise<res>, stop?() , cacheSize = 64, maxLow = 3 })
 *  get(fen,{movetime=1000,multipv=1,priority='low'}) -> Promise<res>  (rejects on engine failure / dropped job)
 *  peek(fen) -> cached res | null (any quality)
 *  clear() -> drop cache + pending low jobs
 */
export function createAnalysisScheduler({ analyze, stop = () => {}, cacheSize = 64, maxLow = 3 } = {}) {
  if (typeof analyze !== 'function') throw new Error('analyze required');
  const cache = new Map(); // key -> {res, multipv, movetime}  (insertion order = LRU order)
  const queue = []; // pending jobs
  let running = null;
  let pumping = false;

  const remember = (fen, res, o) => {
    const k = positionKey(fen) || fen;
    cache.delete(k);
    cache.set(k, { res, multipv: o.multipv, movetime: o.movetime });
    while (cache.size > cacheSize) cache.delete(cache.keys().next().value);
  };
  const lookup = (fen) => cache.get(positionKey(fen) || fen) || null;

  function pickNext() {
    let i = queue.findIndex((j) => j.priority === 'high');
    if (i < 0) i = 0;
    return queue.splice(i, 1)[0];
  }

  async function pump() {
    if (pumping) return;
    pumping = true;
    try {
      while (queue.length) {
        const job = pickNext();
        running = job;
        try {
          const res = await analyze(job.fen, { movetime: job.opts.movetime, multipv: job.opts.multipv });
          if (res && (res.evalCp != null || res.mate != null || res.best)) remember(job.fen, res, job.opts);
          for (const w of job.waiters) w.resolve(res);
        } catch (e) {
          if (job.preempted && isAbort(e)) { job.preempted = false; queue.push(job); } // retry after the high job
          else for (const w of job.waiters) w.reject(e);
        } finally { running = null; }
      }
    } finally { pumping = false; }
  }

  function get(fen, { movetime = 1000, multipv = 1, priority = 'low' } = {}) {
    if (typeof fen !== 'string' || !fen.trim()) return Promise.reject(new Error('fen required'));
    const opts = { movetime, multipv: Math.max(1, multipv | 0) };
    const hit = lookup(fen);
    if (hit && satisfies(hit, opts)) return Promise.resolve(hit.res);
    const key = positionKey(fen) || fen;
    const same = [running, ...queue].find((j) => j && (positionKey(j.fen) || j.fen) === key && satisfies(j.opts, opts));
    return new Promise((resolve, reject) => {
      if (same) {
        same.waiters.push({ resolve, reject });
        if (priority === 'high' && same.priority !== 'high') { same.priority = 'high'; if (same !== running) preemptIfNeeded(); }
        return;
      }
      const job = { fen, opts, priority, waiters: [{ resolve, reject }], preempted: false };
      queue.push(job);
      if (priority === 'low') { // bound the back-fill backlog: drop the oldest low jobs
        const lows = queue.filter((j) => j.priority === 'low');
        while (lows.length > maxLow) {
          const drop = lows.shift();
          queue.splice(queue.indexOf(drop), 1);
          for (const w of drop.waiters) w.reject(Object.assign(new Error('dropped'), { name: 'DroppedError' }));
        }
      } else preemptIfNeeded();
      pump();
    });
  }

  function preemptIfNeeded() {
    if (running && running.priority === 'low' && queue.some((j) => j.priority === 'high')) {
      running.preempted = true;
      try { stop(); } catch { /* ignore */ }
    }
  }

  return {
    get,
    peek: (fen) => lookup(fen)?.res || null,
    clear() {
      cache.clear();
      for (const j of queue.splice(0)) for (const w of j.waiters) w.reject(Object.assign(new Error('dropped'), { name: 'DroppedError' }));
    },
    get size() { return cache.size; },
  };
}
