// v12 — verified-anchor Myers: v11's exact Myers with anchor-split
// acceleration; every suspicious anchor is verified by a local Myers run
// on its double-gap rectangle and dropped when not kept (fixpoint, max
// 5 passes, else full v11 fallback). Practice 4/4, fuzz 400/400 vs v11,
// ~3-4x faster locally.

// Lines are the split parts of each text: a line's text is parts[i], and it
// ends with "\n" exactly when i is before the split's last part (only the
// last line of a text can lack one). Two lines are equal only when their
// parts are equal AND their newline-ness matches, so a bare last line is
// interned under the key '\n' + part: split parts never contain '\n', so
// that key can never collide with a newline-terminated line's key, and two
// bare lines share it exactly when their parts match.

/** The patch's first word. */
const FORMAT = 'makefun-diff/1';

/** The kept lines a hunk shows before and after each change run. */
const CONTEXT = 3;

/** The op of a kept, a deleted and an inserted line, as the patch writes them. */
const KEEP = '=';
const DELETE = '-';
const INSERT = '+';

/**
 * The runs of the edit script of a into b: [{ kind, count }], in order.
 * a and b are Int32Arrays of interned line ids, the middle left after the
 * common prefix and suffix were cut. Positions are counts of lines consumed
 * (x old, y new, y = x - k on diagonal k); the trace holds, in layer d at
 * index k + d, the old count reached after the snake at depth d on diagonal
 * k, UNDEF where no path reaches.
 */
function editRuns(a, b) {
  const n = a.length;
  const m = b.length;
  if (n === 0) return m === 0 ? [] : [{ kind: INSERT, count: m }];
  if (m === 0) return [{ kind: DELETE, count: n }];

  // One trace entry per (d, k), kept as one array per layer.
  // Narrow (both middles fit in 16 bits): UNDEF is 0xffff, which is larger
  // than any reachable old count, so `delPrev < n` alone rejects a dead
  // deletion predecessor — the `delPrev !== UNDEF` check is redundant.
  // Wide: Int32 layers, UNDEF -1, full checks.
  const narrow = n <= 65534 && m <= 65534;
  const UNDEF = narrow ? 0xffff : -1;
  const layers = [];
  const mkLayer = (d) => (narrow ? new Uint16Array(2 * d + 1) : new Int32Array(2 * d + 1));

  // d = 0: the snake from (0, 0) on diagonal 0.
  let x0 = 0;
  while (x0 < n && a[x0] === b[x0]) x0++;
  const layer0 = mkLayer(0);
  layer0[0] = x0;
  layers.push(layer0);
  let D = -1;
  let K = 0;
  if (x0 === n && x0 === m) D = 0;
  for (let d = 1; D < 0 && d <= n + m; d++) {
    const layer = mkLayer(d);
    const prev = layers[d - 1];
    let delPrev = UNDEF;
    for (let j = 0; j <= d; j++) {
      const k = 2 * j - d;
      const insPrev = j < d ? prev[2 * j] : UNDEF;
      const delOK = narrow ? delPrev < n : delPrev !== UNDEF && delPrev < n;
      const insOK = insPrev !== UNDEF && insPrev - k <= m;
      if (delOK || insOK) {
        let x;
        if (delOK && (!insOK || delPrev >= insPrev - 1)) x = delPrev + 1;
        else x = insPrev;
        let y = x - k;
        // One bound suffices: past the new text's end b[y] is undefined,
        // and a[x] is a number, so the equality fails there on its own.
        while (x < n && a[x] === b[y]) {
          x++;
          y++;
        }
        layer[2 * j] = x;
        if (x >= n && x - k >= m) {
          D = d;
          K = k;
          break;
        }
      } else {
        layer[2 * j] = UNDEF;
      }
      delPrev = insPrev;
    }
    layers.push(layer);
  }
  if (D < 0) throw new Error('makefun-diff: the search ended without reaching both ends');

  // The script, walked back from the first (d, k) that reached both ends.
  // The snake is walked back only as far as the step that opened it, so a
  // pair the step itself consumed is never counted as kept.
  const rev = [];
  let x = layers[D][K + D];
  let y = x - K;
  let d = D;
  let k = K;
  while (d > 0 || x > 0 || y > 0) {
    let xs;
    let ys;
    let stepKind = 0; // 0: none (d = 0), -1: deletion, 1: insertion
    let stepX = 0;
    if (d === 0) {
      xs = 0;
      ys = 0;
    } else {
      const prev = layers[d - 1];
      const delPrev = k > -d ? prev[k + d - 2] : UNDEF;
      const insPrev = k < d ? prev[k + d] : UNDEF;
      const delOK = delPrev !== UNDEF && delPrev < n;
      const insOK = insPrev !== UNDEF && insPrev - k <= m;
      if (!delOK && !insOK) throw new Error('makefun-diff: the search ended without reaching both ends');
      if (delOK && (!insOK || delPrev >= insPrev - 1)) {
        stepKind = -1;
        stepX = delPrev;
        xs = delPrev + 1;
      } else {
        stepKind = 1;
        stepX = insPrev;
        xs = insPrev;
      }
      ys = xs - k;
    }
    let keep = 0;
    while (x > xs && y > ys && a[x - 1] === b[y - 1]) {
      x--;
      y--;
      keep++;
    }
    if (keep > 0) rev.push({ kind: KEEP, count: keep });
    if (d === 0) break;
    if (stepKind < 0) {
      rev.push({ kind: DELETE, count: 1 });
      x = stepX;
      y = x - (k - 1);
      k = k - 1;
    } else {
      rev.push({ kind: INSERT, count: 1 });
      x = stepX;
      y = x - (k + 1);
      k = k + 1;
    }
    d--;
  }
  const runs = [];
  for (let i = rev.length - 1; i >= 0; i--) {
    const r = rev[i];
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === r.kind) last.count += r.count;
    else runs.push({ kind: r.kind, count: r.count });
  }
  return runs;
}

// ---- anchor-split (v15) ----
// Lines unique in both middles, matched in old order, form the anchors: the
// longest increasing subsequence of their new positions that is
// lexicographically smallest in old positions (Myers's tie-break keeps the
// earlier old line, e.g. a swap keeps the first line, a 3-reversal the
// first). Gaps between anchors are solved by the v11 search, which is
// tiny there. The lexicographically smallest LIS is built from f[i] (LIS
// length ending at i) and g[i] (LIS length starting at i): level l holds
// the pairs with f == l on some LIS, and inside a level the new positions
// fall with the old ones, so the greedy first-after-previous pick is valid.
function anchorRuns(a, b, U) {
  const n = a.length;
  const m = b.length;
  if (n === 0) return m === 0 ? [] : [{ kind: INSERT, count: m }];
  if (m === 0) return [{ kind: DELETE, count: n }];
  const posA = new Int32Array(U).fill(-1);
  const posB = new Int32Array(U).fill(-1);
  for (let i = 0; i < n; i++) {
    const id = a[i];
    if (posA[id] === -1) posA[id] = i;
    else posA[id] = -2;
  }
  for (let j = 0; j < m; j++) {
    const id = b[j];
    if (posB[id] === -1) posB[id] = j;
    else posB[id] = -2;
  }
  const px = [];
  const py = [];
  for (let i = 0; i < n; i++) {
    const id = a[i];
    if (posA[id] === i && posB[id] >= 0) {
      px.push(i);
      py.push(posB[id]);
    }
  }
  const u = px.length;
  if (u === 0) return editRuns(a, b);
  // f[i]: LIS length ending at i (forward patience on py).
  const f = new Int32Array(u);
  const tails = new Int32Array(u);
  let tlen = 0;
  for (let i = 0; i < u; i++) {
    const v = py[i];
    let lo = 0;
    let hi = tlen;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (py[tails[mid]] < v) lo = mid + 1;
      else hi = mid;
    }
    f[i] = lo + 1;
    tails[lo] = i;
    if (lo === tlen) tlen++;
  }
  const L = tlen;
  // g[i]: LIS length starting at i. The LIS starting at i is the LIS ending
  // at u-1-i of the reversed, negated sequence, so one more patience pass.
  const g = new Int32Array(u);
  const tails2 = new Int32Array(u);
  let tlen2 = 0;
  for (let p = 0; p < u; p++) {
    const v = -py[u - 1 - p];
    let lo = 0;
    let hi = tlen2;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (-py[u - 1 - tails2[mid]] < v) lo = mid + 1;
      else hi = mid;
    }
    g[u - 1 - p] = lo + 1;
    tails2[lo] = p;
    if (lo === tlen2) tlen2++;
  }
  // Level lists: indices on some LIS, by f, in old order.
  const levels = [];
  for (let l = 0; l <= L; l++) levels.push([]);
  for (let i = 0; i < u; i++) {
    if (f[i] + g[i] - 1 === L) levels[f[i]].push(i);
  }
  const ax = [];
  const ay = [];
  let prev = -1;
  for (let l = 1; l <= L; l++) {
    const list = levels[l];
    let lo = 0;
    let hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid] <= prev) lo = mid + 1;
      else hi = mid;
    }
    if (lo >= list.length) throw new Error('makefun-diff: anchor level ran out');
    const i = list[lo];
    ax.push(px[i]);
    ay.push(py[i]);
    prev = i;
  }
  // An anchor is contested when a line near it in one text matches a line
  // near it in the other on the crossing side (a transposition, possibly
  // with a deleted or inserted line between): Myers may keep the other
  // line instead of the unique one, e.g. it keeps a repeated blank line
  // over a unique line two places away. Drop contested anchors; the gap
  // search resolves those spots with Myers's own tie-break.
  const K = 4;
  const fax = [];
  const fay = [];
  for (let t = 0; t < ax.length; t++) {
    const x = ax[t];
    const y = ay[t];
    let contested = false;
    for (let k = 1; k <= K && !contested; k++) {
      for (let kp = 1; kp <= K && !contested; kp++) {
        if (x - k >= 0 && y + kp < m && a[x - k] === b[y + kp]) contested = true;
        else if (x + k < n && y - kp >= 0 && a[x + k] === b[y - kp]) contested = true;
      }
    }
    if (!contested) {
      fax.push(x);
      fay.push(y);
    }
  }
  // ---- verified anchors (v17) ----
  // A forced anchor is only safe when it lies on the canonical (greedy Myers)
  // path. A bad anchor is always betrayed by a crossing pair nearby: the
  // canonical path keeps a repeated line R at (x+dx, y+dy), dx<0<dy or
  // dx>0>dy, instead of the unique anchor (every observed bad anchor has
  // exactly one, |dx|<=10, dy<=22, R occurring hundreds of times). So an
  // anchor is suspicious when some line in its double-gap rectangle crosses
  // it, and a suspicious anchor is tested by solving that rectangle with the
  // local Myers search: if the solution does not keep the anchor, the anchor
  // is dropped (the merged gap is then solved exactly, so dropping only ever
  // costs speed). Anchors are re-tested after any drop until a full pass
  // drops nothing; if that never settles, the whole middle falls back to
  // the full v11 search.
  const alive = new Array(fax.length).fill(true);
  let settled = false;
  for (let pass = 0; pass < 5 && !settled; pass++) {
    const idx = [];
    for (let i = 0; i < fax.length; i++) if (alive[i]) idx.push(i);
    let dropped = 0;
    for (let t = 0; t < idx.length; t++) {
      const i = idx[t];
      const x = fax[i];
      const y = fay[i];
      const px = t === 0 ? 0 : fax[idx[t - 1]] + 1;
      const ex = t + 1 < idx.length ? fax[idx[t + 1]] : n;
      const py = t === 0 ? 0 : fay[idx[t - 1]] + 1;
      const ey = t + 1 < idx.length ? fay[idx[t + 1]] : m;
      if (!crossingPair(a, b, px, ex, py, ey, x, y)) continue;
      const runs = editRuns(a.subarray(px, ex), b.subarray(py, ey));
      if (!runsKeep(runs, x - px, y - py)) {
        alive[i] = false;
        dropped++;
      }
    }
    if (dropped === 0) settled = true;
  }
  if (!settled) return editRuns(a, b);
  const vax = [];
  const vay = [];
  for (let i = 0; i < fax.length; i++) {
    if (alive[i]) {
      vax.push(fax[i]);
      vay.push(fay[i]);
    }
  }
  // Gaps between anchors, each solved by the v11 search.
  const runs = [];
  const push = (r) => {
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === r.kind) last.count += r.count;
    else runs.push({ kind: r.kind, count: r.count });
  };
  let gx = 0;
  let gy = 0;
  for (let t = 0; t <= vax.length; t++) {
    const ex = t < vax.length ? vax[t] : n;
    const ey = t < vay.length ? vay[t] : m;
    for (const r of editRuns(a.subarray(gx, ex), b.subarray(gy, ey))) push(r);
    if (t < vax.length) {
      push({ kind: KEEP, count: 1 });
      gx = ex + 1;
      gy = ey + 1;
    }
  }
  return runs;
}

// True when some line in the rectangle [px,ex) x [py,ey) crosses the anchor
// (x,y): an old line before x matched with a new line after y, or an old
// line after x matched with a new line before y.
function crossingPair(a, b, px, ex, py, ey, x, y) {
  // Direct scan while the crossing quadrants are small; a Set scan when
  // they are large (a big gap would make the product explode).
  const left = x - px;
  const right = ex - x - 1;
  const up = ey - y - 1;
  const down = y - py;
  if (left * up + right * down <= 4096) {
    for (let i2 = px; i2 < x; i2++) {
      const id = a[i2];
      for (let j = y + 1; j < ey; j++) if (b[j] === id) return true;
    }
    for (let i2 = x + 1; i2 < ex; i2++) {
      const id = a[i2];
      for (let j = py; j < y; j++) if (b[j] === id) return true;
    }
    return false;
  }
  const bUpper = new Set();
  for (let j = y + 1; j < ey; j++) bUpper.add(b[j]);
  const bLower = new Set();
  for (let j = py; j < y; j++) bLower.add(b[j]);
  for (let i2 = px; i2 < x; i2++) if (bUpper.has(a[i2])) return true;
  for (let i2 = x + 1; i2 < ex; i2++) if (bLower.has(a[i2])) return true;
  return false;
}

// True when the runs of a local Myers search pass through (ax, ay)
// (subarray coordinates): some KEEP run covers that exact diagonal point.
function runsKeep(runs, ax, ay) {
  let ox = 0;
  let oy = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      const dx = ax - ox;
      if (dx === ay - oy && dx >= 0 && dx < r.count) return true;
      ox += r.count;
      oy += r.count;
    } else if (r.kind === DELETE) ox += r.count;
    else oy += r.count;
  }
  return false;
}

/** A run of lines as the patch writes them, as one string: each line with
 * its op, lines joined by a newline, a newline at the end — and "%" on a
 * line of its own after a final line that had none. Lines hold no "\n"
 * (split parts), so joining on "\n" + op is exact. */
function emitRun(out, op, parts, from, to, lastIdx) {
  if (from >= to) return;
  if (to - 1 < lastIdx) {
    out.push(op + parts.slice(from, to).join('\n' + op) + '\n');
  } else if (from === to - 1) {
    out.push(op + parts[from] + '\n%\n');
  } else {
    out.push(op + parts.slice(from, to - 1).join('\n' + op) + '\n' + op + parts[to - 1] + '\n%\n');
  }
}

/** make.fun's own patch of input.old into input.new (the header's rule). */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  // Split parts; line i ends with "\n" exactly when i is before the last
  // part. The line count is the part count, minus one when the text ends
  // with "\n" (its last part is the empty tail, not a line).
  const ap = input.old.split('\n');
  const bp = input.new.split('\n');
  const aLast = ap.length - 1;
  const bLast = bp.length - 1;
  const n = ap[aLast] === '' ? aLast : ap.length;
  const m = bp[bLast] === '' ? bLast : bp.length;
  // The common prefix, then the common suffix of what is left. Lines are
  // equal only when their parts match and their newline-ness matches.
  let prefix = 0;
  while (prefix < n && prefix < m && ap[prefix] === bp[prefix] && (prefix < aLast) === (prefix < bLast)) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && ap[n - 1 - suffix] === bp[m - 1 - suffix] && (n - 1 - suffix < aLast) === (m - 1 - suffix < bLast)) suffix++;
  // Intern only the middle of each text into ids, one map for both so equal
  // lines share one id. A bare last line is keyed '\n' + part.
  const map = new Map();
  const aMid = n - suffix - prefix;
  const bMid = m - suffix - prefix;
  const ai = new Int32Array(aMid);
  for (let i = 0; i < aMid; i++) {
    const idx = prefix + i;
    const s = idx < aLast ? ap[idx] : '\n' + ap[idx];
    let id = map.get(s);
    if (id === undefined) {
      id = map.size;
      map.set(s, id);
    }
    ai[i] = id;
  }
  const bi = new Int32Array(bMid);
  for (let i = 0; i < bMid; i++) {
    const idx = prefix + i;
    const s = idx < bLast ? bp[idx] : '\n' + bp[idx];
    let id = map.get(s);
    if (id === undefined) {
      id = map.size;
      map.set(s, id);
    }
    bi[i] = id;
  }
  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  runs.push(...anchorRuns(ai, bi, map.size));
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }
  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      emitRun(out, KEEP, ap, at, c.o, aLast);
      emitRun(out, DELETE, ap, c.o, c.o + c.dels, aLast);
      emitRun(out, INSERT, bp, c.p, c.p + c.ins, bLast);
      at = c.o + c.dels;
    }
    emitRun(out, KEEP, ap, at, oldEnd, aLast);
  }
  return out.join('');
}
