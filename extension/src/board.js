// Convert chess.com piece class lists (e.g. "piece wp square-52") to a FEN piece-placement string.
const TYPE = { p: 'p', n: 'n', b: 'b', r: 'r', q: 'q', k: 'k' };

export function piecesToPlacement(classLists) {
  const grid = Array.from({ length: 8 }, () => Array(8).fill(null));
  for (const cls of classLists) {
    const parts = cls.split(/\s+/);
    const pc = parts.find((p) => /^[wb][pnbrqk]$/.test(p));
    const sq = parts.find((p) => /^square-[1-8][1-8]$/.test(p));
    if (!pc || !sq) continue;
    const file = Number(sq[7]) - 1;
    const rank = Number(sq[8]) - 1;
    const ch = TYPE[pc[1]];
    grid[rank][file] = pc[0] === 'w' ? ch.toUpperCase() : ch;
  }
  return grid
    .map((_, i) => grid[7 - i])
    .map((row) => {
      let out = '', empty = 0;
      for (const c of row) {
        if (c) { if (empty) out += empty; empty = 0; out += c; } else empty++;
      }
      return out + (empty || '');
    })
    .join('/');
}
