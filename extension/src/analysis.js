// Analysis scheduler: one engine, many consumers. Caches results per position, de-duplicates identical requests,
// runs 'high' priority jobs (the user's-turn suggestion) before 'low' ones (blunder-detector back-fill) and preempts
// a running low job for a high one (the preempted job is re-queued, never lost). Pure: engine + timers injected.
import { positionKey, legalMoves, parseFen } from './san.js';

function hasExhaustedLegalMoves(fen, res) {
  if (!fen || !Array.isArray(res?.lines) || !res.lines.length) return false;
  if (!parseFen(fen)) return false;
  const legal = legalMoves(fen);
  if (!legal.length) return false;
  const unique = new Set();
  for (const l of res.lines) {
    const b = l?.best;
    if (!b || !b.from || !b.to) continue;
    unique.add(`${b.from}${b.to}${b.promotion || ''}`);
  }
  return unique.size >= legal.length;
}

const requestedMultipvOf = (entry) => entry?.requestedMultipv ?? entry?.multipv ?? 1;

const satisfies = (have, want, fen = null) => {
  if (!have || !want) return false;
  if (have.movetime < want.movetime) return false;
  if (requestedMultipvOf(have) >= want.multipv) return true;
  if (fen && hasExhaustedLegalMoves(fen, have.res)) return true;
  return false;
};

const hasScore = (res) => !!(res && (Number.isFinite(res.evalCp) || Number.isFinite(res.cp) || Number.isFinite(res.mate)));

/**
 * createAnalysisScheduler({ analyze(fen,{movetime,multipv}) -> Promise<res>, cacheSize = 64, maxLow = 8 })
 *  get(fen,{movetime=1000,multipv=1,priority='low'}) -> Promise<res>  (rejects on engine failure / dropped job)
 *  peek(fen, minMultipv=1) -> cached res | null
 *  lookup(fen, minMultipv=1) -> cached entry { res, multipv, requestedMultipv, movetime } | null
 *  clear() -> drop cache + cancel queued & running jobs
 */
export function createAnalysisScheduler({ analyze, cacheSize = 64, maxLow = 8 } = {}) {
  if (typeof analyze !== 'function') throw new Error('analyze required');
  const cache = new Map(); // key -> {res, multipv, requestedMultipv, movetime}  (insertion order = LRU order)
  const queue = []; // pending jobs
  let running = null;
  let pumping = false;

  const remember = (fen, res, o) => {
    const k = positionKey(fen) || fen;
    const prev = cache.get(k);
    const reqM = Math.max(1, o.multipv | 0);
    const prevM = prev ? requestedMultipvOf(prev) : 0;
    if (prev && (prevM > reqM || satisfies(prev, { multipv: reqM, movetime: o.movetime }, fen))) {
      cache.delete(k);
      cache.set(k, prev);
      return;
    }
    cache.delete(k);
    cache.set(k, { res, multipv: reqM, requestedMultipv: reqM, movetime: o.movetime });
    while (cache.size > cacheSize) cache.delete(cache.keys().next().value);
  };
  const lookup = (fen, minMultipv = 1) => {
    const entry = cache.get(positionKey(fen) || fen) || null;
    if (!entry) return null;
    const minM = Math.max(1, minMultipv | 0);
    if (minM > 1 && !satisfies(entry, { multipv: minM, movetime: 0 }, fen)) return null;
    return entry;
  };

  function pickNext() {
    let i = queue.findIndex((j) => j.priority === 'high');
    if (i < 0) i = 0;
    const k = positionKey(queue[i].fen) || queue[i].fen;
    for (let idx = i + 1; idx < queue.length; idx++) {
      const cand = queue[idx];
      if (cand.priority === queue[i].priority && (positionKey(cand.fen) || cand.fen) === k && !satisfies(queue[i].opts, cand.opts)) {
        i = idx;
      }
    }
    return queue.splice(i, 1)[0];
  }

  async function pump() {
    if (pumping) return;
    pumping = true;
    try {
      while (queue.length) {
        const job = pickNext();
        if (job.cancelled) continue;
        const hit = lookup(job.fen, job.opts.multipv);
        if (hit && satisfies(hit, job.opts, job.fen)) {
          for (const w of job.waiters) w.resolve(hit.res);
          continue;
        }
        running = job;
        try {
          // Preemption never calls the engine's stop (async => it could kill the *next* job): we just stop waiting
          // and start the next analyze(), which makes the engine cancel the previous search itself.
          const mine = analyze(job.fen, { movetime: job.opts.movetime, multipv: job.opts.multipv });
          mine.catch(() => {});
          const res = await Promise.race([
            mine,
            new Promise((_, rej) => {
              job.abort = () => rej(Object.assign(new Error('preempted'), { name: 'AbortError', preempt: true }));
              job.cancel = () => rej(Object.assign(new Error('dropped'), { name: 'DroppedError' }));
            }),
          ]);
          if (job.cancelled) throw Object.assign(new Error('dropped'), { name: 'DroppedError' });
          if (hasScore(res)) remember(job.fen, res, job.opts);
          for (const w of job.waiters) w.resolve(res);
        } catch (e) {
          if (e && e.preempt && !job.cancelled) {
            const dropWaiters = job.waiters.filter((w) => w.dropOnPreempt);
            const keepWaiters = job.waiters.filter((w) => !w.dropOnPreempt);
            for (const w of dropWaiters) w.reject(Object.assign(new Error('dropped'), { name: 'DroppedError' }));
            if (keepWaiters.length > 0) {
              job.waiters = keepWaiters;
              job.preserve = keepWaiters.some((w) => w.preserve);
              job.aborted = false;
              job.priority = 'low';
              queue.push(job); // a stale/low job is retried after the newer high one (result still cached)
            }
          } else {
            for (const w of job.waiters) w.reject(e);
          }
        } finally { if (running === job) running = null; }
      }
    } finally {
      pumping = false;
      if (queue.length && !running) pump();
    }
  }

  function get(fen, { movetime = 1000, multipv = 1, priority = 'low', tag = null, dropOnPreempt = false } = {}) {
    if (typeof fen !== 'string' || !fen.trim()) return Promise.reject(new Error('fen required'));
    const opts = { movetime, multipv: Math.max(1, multipv | 0) };
    const hit = lookup(fen, opts.multipv);
    if (hit && satisfies(hit, opts, fen)) return Promise.resolve(hit.res);
    const key = positionKey(fen) || fen;
    const same = [running, ...queue].find((j) => j && !j.cancelled && !j.aborted && (positionKey(j.fen) || j.fen) === key && satisfies(j.opts, opts));
    return new Promise((resolve, reject) => {
      const waiter = { resolve, reject, tag, dropOnPreempt: Boolean(dropOnPreempt), preserve: priority === 'high' };
      if (same) {
        same.waiters.push(waiter);
        if (priority === 'high') {
          same.preserve = true;
          if (same.priority !== 'high') { same.priority = 'high'; if (same !== running) preemptIfNeeded(); }
        }
        return;
      }
      const job = { fen, opts, priority, preserve: priority === 'high', waiters: [waiter] };
      queue.push(job);
      if (priority === 'low') { // bound the back-fill backlog: drop the oldest low jobs
        const lows = queue.filter((j) => j.priority === 'low' && !j.preserve);
        while (lows.length > maxLow) {
          const drop = lows.shift();
          queue.splice(queue.indexOf(drop), 1);
          for (const w of drop.waiters) w.reject(Object.assign(new Error('dropped'), { name: 'DroppedError' }));
        }
      } else preemptIfNeeded();
      pump();
    });
  }

  function cancelTag(tag) {
    if (!tag) return;
    const dropErr = () => Object.assign(new Error('dropped'), { name: 'DroppedError' });
    if (running) {
      const r = running;
      const dropped = r.waiters.filter((w) => w.tag === tag);
      if (dropped.length) {
        r.waiters = r.waiters.filter((w) => w.tag !== tag);
        r.preserve = r.waiters.some((w) => w.preserve);
        for (const w of dropped) w.reject(dropErr());
        if (r.waiters.length === 0) {
          running = null;
          r.cancelled = true;
          if (r.cancel) r.cancel();
        }
      }
    }
    for (let i = queue.length - 1; i >= 0; i--) {
      const j = queue[i];
      const dropped = j.waiters.filter((w) => w.tag === tag);
      if (!dropped.length) continue;
      j.waiters = j.waiters.filter((w) => w.tag !== tag);
      j.preserve = j.waiters.some((w) => w.preserve);
      for (const w of dropped) w.reject(dropErr());
      if (j.waiters.length === 0) {
        j.cancelled = true;
        queue.splice(i, 1);
      }
    }
    if (queue.length && !running) pump();
  }

  function preemptIfNeeded() {
    // any running job yields to a newer high job (unless already running a high job for the same position that satisfies it)
    if (!running || running.aborted || !running.abort) return;
    const runKey = positionKey(running.fen) || running.fen;
    if (queue.some((j) => j.priority === 'high' && (running.priority !== 'high' || (positionKey(j.fen) || j.fen) !== runKey || !satisfies(running.opts, j.opts)))) {
      running.aborted = true;
      running.abort();
    }
  }

  return {
    get,
    peek: (fen, minMultipv = 1) => lookup(fen, minMultipv)?.res || null,
    lookup,
    cancelTag,
    clear() {
      cache.clear();
      if (running) {
        const r = running;
        running = null;
        r.cancelled = true;
        if (r.cancel) r.cancel();
      }
      for (const j of queue.splice(0)) {
        j.cancelled = true;
        for (const w of j.waiters) w.reject(Object.assign(new Error('dropped'), { name: 'DroppedError' }));
      }
    },
    get size() { return cache.size; },
  };
}
