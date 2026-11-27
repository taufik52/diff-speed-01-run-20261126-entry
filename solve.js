// solve.js — a fast drop-in for makefun-diff 1.0.0.
//
// Returns exactly makefun-diff 1.0.0's answer for every input: its patch of
// { old, new }, two texts, as one JSON string. The rule (the house
// baseline's index.js states it in its header): lines are cut after every
// "\n"; the common prefix of lines is kept, then the common suffix of what
// is left; between them Myers's greedy search from the first lines, which
// keeps on each diagonal the path reaching furthest into the old text and,
// when a deletion and an insertion reach the same point, the deletion's,
// never moves past either text's end, prunes no edge diagonal, and follows
// every run of lines equal in both as far as it goes; the first path to
// reach both ends is the script.
//
// The reference search keeps a linked list of path components per diagonal
// and allocates a path object per (d, k) visit, which is where its CPU time
// goes. This file runs the same search, the same tie-break, the same
// no-pruning rule and the same snake rule, but on flat integer arrays: lines
// are interned to ids once, and one integer per (d, k) — one small array per
// depth — holds the furthest old-line count reached after the snake, so the
// search is a tight integer loop — one trace read per visit, the snake
// inlined — and the script is rebuilt by walking that trace back. Nothing
// is cached from one case to the next: every run() call interns and
// searches fresh.

/** The patch's first word. */
const FORMAT = 'makefun-diff/1';

/** The kept lines a hunk shows before and after each change run. */
const CONTEXT = 3;

/** The op of a kept, a deleted and an inserted line, as the patch writes them. */
const KEEP = '=';
const DELETE = '-';
const INSERT = '+';

/** A text's lines, each with its "\n" (the last one without, when the text does not end in one). */
function tokenize(text) {
  const parts = text.split('\n');
  const lines = [];
  const last = parts.length - 1;
  for (let i = 0; i < last; i++) lines.push(parts[i] + '\n');
  if (parts[last] !== '') lines.push(parts[last]);
  return lines;
}

/** Each line's integer id, equal lines sharing one id (one map for both texts). */
function intern(lines, map) {
  const ids = new Int32Array(lines.length);
  for (let i = 0; i < lines.length; i++) {
    const s = lines[i];
    let id = map.get(s);
    if (id === undefined) {
      id = map.size;
      map.set(s, id);
    }
    ids[i] = id;
  }
  return ids;
}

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
  const wide = n > 65534;
  const UNDEF = wide ? -1 : 0xffff;
  const layers = [];
  const mkLayer = (d) => (wide ? new Int32Array(2 * d + 1) : new Uint16Array(2 * d + 1));

  // d = 0: the snake from (0, 0) on diagonal 0.
  let x0 = 0;
  while (x0 < n && x0 < m && a[x0] === b[x0]) x0++;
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
      const delOK = delPrev !== UNDEF && delPrev < n;
      const insOK = insPrev !== UNDEF && insPrev - k <= m;
      if (delOK || insOK) {
        let x;
        if (delOK && (!insOK || delPrev >= insPrev - 1)) x = delPrev + 1;
        else x = insPrev;
        let y = x - k;
        while (x < n && y < m && a[x] === b[y]) {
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

/** make.fun's own patch of input.old into input.new (the header's rule). */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const a = tokenize(input.old);
  const b = tokenize(input.new);
  const n = a.length;
  const m = b.length;
  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;
  const map = new Map();
  const ai = intern(a, map).subarray(prefix, n - suffix);
  const bi = intern(b, map).subarray(prefix, m - suffix);
  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  runs.push(...editRuns(ai, bi));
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
      for (; at < c.o; at++) { const l = a[at]; out.push(l.endsWith('\n') ? KEEP + l : KEEP + l + '\n%\n'); }
      for (let i = 0; i < c.dels; i++) { const l = a[c.o + i]; out.push(l.endsWith('\n') ? DELETE + l : DELETE + l + '\n%\n'); }
      for (let i = 0; i < c.ins; i++) { const l = b[c.p + i]; out.push(l.endsWith('\n') ? INSERT + l : INSERT + l + '\n%\n'); }
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) { const l = a[at]; out.push(l.endsWith('\n') ? KEEP + l : KEEP + l + '\n%\n'); }
  }
  return out.join('');
}
