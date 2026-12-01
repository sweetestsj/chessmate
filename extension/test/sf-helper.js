// Real Stockfish (vendored WASM build) under node, as a worker-like object for createEngine.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createEngine } from '../src/engine.js';

const script = fileURLToPath(new URL('../vendor/stockfish/stockfish-lite-single.js', import.meta.url));
export function realEngine() {
  const factory = () => {
    const p = spawn(process.execPath, [script], { stdio: ['pipe', 'pipe', 'inherit'] });
    let buf = '';
    const w = { postMessage: (s) => p.stdin.write(s + '\n'), terminate: () => p.kill() };
    p.stdout.on('data', (d) => { buf += d; const lines = buf.split('\n'); buf = lines.pop(); for (const l of lines) w.onmessage({ data: l }); });
    return w;
  };
  return createEngine({ workerFactory: factory });
}
