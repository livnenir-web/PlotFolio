// Shift held during a drag: movement stays on a line, as in other drawing programs.

/** Moving an object: only the larger of the two displacements counts, so it travels level or upright. */
export function axisLock(dx: number, dy: number): [number, number] {
  return Math.abs(dx) >= Math.abs(dy) ? [dx, 0] : [0, dy];
}

/**
 * Turning a line about its fixed end (ax, ay): the pointer (px, py) is put on the nearest allowed direction — the
 * multiples of 45°, and `keep` (radians), the direction the line had before the drag, so it can also just be made
 * longer or shorter along itself. `keep` is left out when it is within 5° of a 45° direction, which would win anyway.
 */
export function snapDirection(ax: number, ay: number, px: number, py: number, keep?: number): [number, number] {
  const dx = px - ax;
  const dy = py - ay;
  if (!dx && !dy) return [px, py];
  const step = Math.PI / 4;
  const dirs = Array.from({ length: 8 }, (_, i) => i * step);
  if (keep !== undefined && Number.isFinite(keep)) {
    const off = Math.abs(keep / step - Math.round(keep / step)) * 45;
    if (off > 5) dirs.push(keep, keep + Math.PI);
  }
  const at = Math.atan2(dy, dx);
  const gap = (a: number) => Math.abs(Math.atan2(Math.sin(a - at), Math.cos(a - at)));
  const best = dirs.reduce((a, b) => (gap(b) < gap(a) ? b : a));
  // the foot of the pointer on that direction: the end follows the pointer along the line
  const len = Math.max(0, dx * Math.cos(best) + dy * Math.sin(best));
  return [ax + Math.cos(best) * len, ay + Math.sin(best) * len];
}

// Other geometry of canvas gestures, kept here as pure functions so they can be tested.

export interface FrameMm {
  xMm: number;
  yMm: number;
  wMm: number;
  hMm: number;
}

/**
 * Resize a layer frame by dragging one corner by (dx, dy) mm. The opposite corner stays where it is, also with
 * `square` (Shift), which gives both sides the larger of the two lengths. Sizes are kept at `min` mm or more and
 * rounded to 0.1 mm.
 */
export function resizeFrame<F extends FrameMm>(frame: F, corner: "nw" | "ne" | "sw" | "se", dx: number, dy: number, square: boolean, min = 8): F {
  const r = (v: number) => Math.round(v * 10) / 10;
  const west = corner.includes("w");
  const north = corner.includes("n");
  let w = Math.max(min, r(frame.wMm + (west ? -dx : dx)));
  let h = Math.max(min, r(frame.hMm + (north ? -dy : dy)));
  if (square) w = h = Math.max(w, h);
  return { ...frame, xMm: west ? r(frame.xMm + frame.wMm - w) : frame.xMm, yMm: north ? r(frame.yMm + frame.hMm - h) : frame.yMm, wMm: w, hMm: h };
}

/**
 * The stored range of an axis after a zoom into a rectangle. `nearMm` is the rectangle's edge at the start of the
 * axis (left for X, bottom for Y), `farMm` the other; `invert` turns a canvas position into an axis value. The axis
 * keeps the direction it is shown in: a range typed high to low stays high to low, and with `reversed` (which flips
 * the stored range when drawing) the stored range is flipped as well.
 */
export function zoomedRange(invert: (mm: number) => number, nearMm: number, farMm: number, reversed: boolean): { from: number; to: number } {
  const a = invert(nearMm);
  const b = invert(farMm);
  return reversed ? { from: b, to: a } : { from: a, to: b };
}

/**
 * ⌘-scroll and pinch zoom: steps are multiplied up without rounding, so that many small trackpad steps add up.
 * `acc` is the unrounded zoom of the previous step; it is used while the stored (rounded) zoom is still the one that
 * step produced, otherwise the stored zoom is the start. Returns the new unrounded zoom and the rounded one to store.
 */
export function wheelZoom(acc: number | null, stored: number, factor: number, min: number, max: number): { acc: number; zoom: number } {
  const round = (z: number) => Number(z.toFixed(2));
  const start = acc !== null && round(acc) === stored ? acc : stored;
  const next = Math.max(min, Math.min(max, start * factor));
  return { acc: next, zoom: round(next) };
}
