// v10 — candidate: v8 + fused tokenize/intern on split parts (no per-line
// '\n' copies) + narrow fast loop (one redundant UNDEF check dropped).
//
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

/** A line as the patch writes it: its op, the line, a newline, and "%" on a line of its own when it had none. */
function written(op, part, hasNL) {
  return hasNL ? op + part + '\n' : op + part + '\n%\n';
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
      for (; at < c.o; at++) out.push(written(KEEP, ap[at], at < aLast));
      for (let i = 0; i < c.dels; i++) out.push(written(DELETE, ap[c.o + i], c.o + i < aLast));
      for (let i = 0; i < c.ins; i++) out.push(written(INSERT, bp[c.p + i], c.p + i < bLast));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written(KEEP, ap[at], at < aLast));
  }
  return out.join('');
}
