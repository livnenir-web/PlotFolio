// Marching squares: isolines of a gridded function z[row][col] at x[col], y[row].

export type Polyline = [number, number][];

function interp(a: number, b: number, za: number, zb: number, level: number): number {
  if (!Number.isFinite(za) || !Number.isFinite(zb) || zb === za) return (a + b) / 2;
  return a + ((level - za) / (zb - za)) * (b - a);
}

/** Line segments for one level, joined into polylines (in data coordinates). */
const isoCache = new WeakMap<number[][], Map<number, Polyline[]>>();

/** Marching-squares isolines for one level. Cached per (z matrix identity, level). */
export function isolines(x: number[], y: number[], z: number[][], level: number): Polyline[] {
  let byLevel = isoCache.get(z);
  const hit = byLevel?.get(level);
  if (hit) return hit;
  const r = computeIsolines(x, y, z, level);
  if (!byLevel) isoCache.set(z, (byLevel = new Map()));
  if (byLevel.size > 200) byLevel.clear();
  byLevel.set(level, r);
  return r;
}

function computeIsolines(x: number[], y: number[], z: number[][], level: number): Polyline[] {
  const ny = y.length;
  const nx = x.length;
  const segs: [number, number, number, number][] = [];
  for (let r = 0; r < ny - 1; r++) {
    for (let c = 0; c < nx - 1; c++) {
      const z00 = z[r][c];
      const z10 = z[r][c + 1];
      const z11 = z[r + 1][c + 1];
      const z01 = z[r + 1][c];
      if (![z00, z10, z11, z01].every(Number.isFinite)) continue;
      const idx = (z00 >= level ? 1 : 0) | (z10 >= level ? 2 : 0) | (z11 >= level ? 4 : 0) | (z01 >= level ? 8 : 0);
      if (idx === 0 || idx === 15) continue;
      const x0 = x[c];
      const x1 = x[c + 1];
      const y0 = y[r];
      const y1 = y[r + 1];
      // edge midpoints: bottom (00-10), right (10-11), top (01-11), left (00-01)
      const B: [number, number] = [interp(x0, x1, z00, z10, level), y0];
      const R: [number, number] = [x1, interp(y0, y1, z10, z11, level)];
      const T: [number, number] = [interp(x0, x1, z01, z11, level), y1];
      const L: [number, number] = [x0, interp(y0, y1, z00, z01, level)];
      const add = (p: [number, number], q: [number, number]) => segs.push([p[0], p[1], q[0], q[1]]);
      switch (idx) {
        case 1:
        case 14:
          add(L, B);
          break;
        case 2:
        case 13:
          add(B, R);
          break;
        case 3:
        case 12:
          add(L, R);
          break;
        case 4:
        case 11:
          add(R, T);
          break;
        case 5: {
          const center = (z00 + z10 + z11 + z01) / 4;
          if (center >= level) {
            add(L, T);
            add(B, R);
          } else {
            add(L, B);
            add(R, T);
          }
          break;
        }
        case 6:
        case 9:
          add(B, T);
          break;
        case 7:
        case 8:
          add(L, T);
          break;
        case 10: {
          const center = (z00 + z10 + z11 + z01) / 4;
          if (center >= level) {
            add(L, B);
            add(R, T);
          } else {
            add(L, T);
            add(B, R);
          }
          break;
        }
      }
    }
  }
  return joinSegments(segs);
}

function key(px: number, py: number): string {
  return `${px.toPrecision(10)},${py.toPrecision(10)}`;
}

/** Chain segments sharing endpoints into polylines. */
function joinSegments(segs: [number, number, number, number][]): Polyline[] {
  const byPoint = new Map<string, number[]>();
  segs.forEach((s, i) => {
    for (const k of [key(s[0], s[1]), key(s[2], s[3])]) {
      const arr = byPoint.get(k);
      if (arr) arr.push(i);
      else byPoint.set(k, [i]);
    }
  });
  const used = new Array(segs.length).fill(false);
  const out: Polyline[] = [];
  const next = (px: number, py: number): number => {
    const arr = byPoint.get(key(px, py));
    if (!arr) return -1;
    for (const i of arr) if (!used[i]) return i;
    return -1;
  };
  for (let i = 0; i < segs.length; i++) {
    if (used[i]) continue;
    used[i] = true;
    const s = segs[i];
    const line: Polyline = [
      [s[0], s[1]],
      [s[2], s[3]],
    ];
    // extend forward
    for (;;) {
      const [ex, ey] = line[line.length - 1];
      const j = next(ex, ey);
      if (j < 0) break;
      used[j] = true;
      const t = segs[j];
      line.push(key(t[0], t[1]) === key(ex, ey) ? [t[2], t[3]] : [t[0], t[1]]);
    }
    // extend backward
    for (;;) {
      const [sx, sy] = line[0];
      const j = next(sx, sy);
      if (j < 0) break;
      used[j] = true;
      const t = segs[j];
      line.unshift(key(t[0], t[1]) === key(sx, sy) ? [t[2], t[3]] : [t[0], t[1]]);
    }
    out.push(line);
  }
  return out;
}

/** Evenly spaced contour levels strictly inside [min, max]. */
export function autoLevels(min: number, max: number, count: number): number[] {
  const n = Math.max(1, Math.round(count));
  if (!(max > min)) return [min];
  return Array.from({ length: n }, (_, i) => min + ((max - min) * (i + 1)) / (n + 1));
}

interface Grid {
  x: number[];
  y: number[];
  z: number[][];
  zMin: number;
  zMax: number;
}
const paddedCache = new WeakMap<object, Map<string, Grid | null>>();

/**
 * The grid continued by half a cell on every side with its outermost values: heatmap cells and automatic axis ranges
 * reach that far, the values themselves end half a cell earlier. A side whose new edge cannot be shown (zero on a
 * log axis) stays as it is. null when the coordinates do not run in one direction.
 */
export function paddedMatrix<T extends Grid>(m: T, showsX: (v: number) => boolean, showsY: (v: number) => boolean): T | null {
  const ends = (v: number[]) => {
    const n = v.length;
    const h0 = n > 1 ? (v[1] - v[0]) / 2 : 0.5;
    const h1 = n > 1 ? (v[n - 1] - v[n - 2]) / 2 : 0.5;
    return [v[0] - h0, v[n - 1] + h1];
  };
  const oneWay = (v: number[]) => v.length > 0 && v.every((a, i) => Number.isFinite(a) && (i === 0 || (v[1] > v[0] ? a > v[i - 1] : a < v[i - 1])));
  if (!oneWay(m.x) || !oneWay(m.y)) return null;
  const [x0, x1] = ends(m.x);
  const [y0, y1] = ends(m.y);
  const pads = [showsX(x0), showsX(x1), showsY(y0), showsY(y1)];
  let byPads = paddedCache.get(m);
  if (!byPads) paddedCache.set(m, (byPads = new Map()));
  const key = pads.map(Number).join("");
  const hit = byPads.get(key);
  if (hit) return hit as T;
  const wide = <V,>(v: V[], a: V, b: V, left: boolean, right: boolean): V[] => [...(left ? [a] : []), ...v, ...(right ? [b] : [])];
  const rows = m.z.map((r) => wide(r, r[0], r[r.length - 1], pads[0], pads[1]));
  const out: T = { ...m, x: wide(m.x, x0, x1, pads[0], pads[1]), y: wide(m.y, y0, y1, pads[2], pads[3]), z: wide(rows, rows[0], rows[rows.length - 1], pads[2], pads[3]) };
  byPads.set(key, out);
  return out;
}

/**
 * The areas where the grid is at or above `level`, as closed loops (holes included: fill with the even-odd rule).
 * Their edges are the isolines of that level, plus the border of the grid and of missing values.
 */
export function levelAreas(x: number[], y: number[], z: number[][], level: number): Polyline[] {
  const ny = y.length;
  const nx = x.length;
  const whole = (r: number, c: number) => r >= 0 && c >= 0 && r < ny - 1 && c < nx - 1 && Number.isFinite(z[r][c]) && Number.isFinite(z[r][c + 1]) && Number.isFinite(z[r + 1][c]) && Number.isFinite(z[r + 1][c + 1]);
  const from = new Map<string, [number, number][]>();
  const starts: [number, number][] = [];
  const add = (p: [number, number], q: [number, number]) => {
    const k = key(p[0], p[1]);
    if (k === key(q[0], q[1])) return;
    const list = from.get(k);
    if (list) list.push(q);
    else from.set(k, [q]);
    starts.push(p);
  };
  for (let r = 0; r < ny - 1; r++) {
    for (let c = 0; c < nx - 1; c++) {
      if (!whole(r, c)) continue;
      // once around the cell; a side shared with another cell is no edge of the area
      const corners: [number, number, number][] = [
        [x[c], y[r], z[r][c]],
        [x[c + 1], y[r], z[r][c + 1]],
        [x[c + 1], y[r + 1], z[r + 1][c + 1]],
        [x[c], y[r + 1], z[r + 1][c]],
      ];
      const open = [!whole(r - 1, c), !whole(r, c + 1), !whole(r + 1, c), !whole(r, c - 1)];
      const crossings: { p: [number, number]; leaves: boolean }[] = [];
      for (let s = 0; s < 4; s++) {
        const a = corners[s];
        const b = corners[(s + 1) % 4];
        const inA = a[2] >= level;
        const inB = b[2] >= level;
        if (inA && inB) {
          if (open[s]) add([a[0], a[1]], [b[0], b[1]]);
          continue;
        }
        if (!inA && !inB) continue;
        // from the lower to the higher index, so both cells of a side find exactly the same point
        const [lo, hi] = s < 2 ? [a, b] : [b, a];
        const p: [number, number] = s % 2 === 0 ? [interp(lo[0], hi[0], lo[2], hi[2], level), a[1]] : [a[0], interp(lo[1], hi[1], lo[2], hi[2], level)];
        crossings.push({ p, leaves: inA });
        if (open[s]) {
          if (inA) add([a[0], a[1]], p);
          else add(p, [b[0], b[1]]);
        }
      }
      const n = crossings.length;
      if (!n) continue;
      // two corners apart: joined through the middle or not, as the isolines decide it
      const joined = n === 4 && (corners[0][2] + corners[1][2] + corners[2][2] + corners[3][2]) / 4 >= level;
      crossings.forEach((e, i) => {
        if (e.leaves) add(e.p, crossings[(i + (joined ? 1 : n - 1)) % n].p);
      });
    }
  }
  const loops: Polyline[] = [];
  for (const s of starts) {
    const loop: Polyline = [];
    let p = s;
    for (;;) {
      const next = from.get(key(p[0], p[1]))?.pop();
      if (!next) break;
      loop.push(p);
      p = next;
    }
    // points in the middle of a straight run along the border say nothing
    const slim = loop.filter((q, i) => {
      const a = loop[(i + loop.length - 1) % loop.length];
      const b = loop[(i + 1) % loop.length];
      return !((a[0] === q[0] && q[0] === b[0]) || (a[1] === q[1] && q[1] === b[1]));
    });
    if (slim.length > 2) loops.push(slim);
  }
  return loops;
}
