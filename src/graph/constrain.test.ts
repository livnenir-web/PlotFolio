import { describe, expect, it } from "vitest";
import { axisLock, resizeFrame, snapDirection, wheelZoom, zoomedRange } from "./constrain";

describe("Shift constraints", () => {
  it("keeps the larger displacement when moving", () => {
    expect(axisLock(5, 2)).toEqual([5, 0]);
    expect(axisLock(-1, 3)).toEqual([0, 3]);
  });

  it("snaps a line end to 45° steps about the fixed end", () => {
    const [x, y] = snapDirection(0, 0, 10, 1);
    expect(x).toBeCloseTo(10, 10);
    expect(y).toBeCloseTo(0, 10);
    const [u, v] = snapDirection(1, 1, 5, 6); // nearly diagonal
    expect(u - 1).toBeCloseTo(v - 1, 10);
    expect(u).toBeCloseTo(5.5, 10);
  });

  it("lets a line grow along its own direction", () => {
    const keep = Math.atan2(1, 3); // about 18°, not a 45° step
    const [x, y] = snapDirection(0, 0, 6.1, 1.9, keep);
    expect(y / x).toBeCloseTo(1 / 3, 10);
    // far from the line's direction the 45° steps still apply
    const [a, b] = snapDirection(0, 0, 0.2, 7, keep);
    expect(a).toBeCloseTo(0, 10);
    expect(b).toBeCloseTo(7, 10);
  });
});

describe("resizing a layer by a corner", () => {
  const f = { xMm: 10, yMm: 20, wMm: 40, hMm: 30 };
  const right = (g: typeof f) => g.xMm + g.wMm;
  const bottom = (g: typeof f) => g.yMm + g.hMm;

  it("keeps the opposite corner when squaring from the top left", () => {
    const g = resizeFrame(f, "nw", -5, 2, true);
    expect(g.wMm).toBe(45);
    expect(g.hMm).toBe(45);
    expect(right(g)).toBeCloseTo(50, 10);
    expect(bottom(g)).toBeCloseTo(50, 10);
  });

  it("keeps the opposite corner when squaring from the other corners", () => {
    const ne = resizeFrame(f, "ne", 0, -20, true); // 40 × 50 → 50 × 50
    expect([ne.xMm, bottom(ne), ne.wMm, ne.hMm]).toEqual([10, 50, 50, 50]);
    const sw = resizeFrame(f, "sw", -2, 0, true); // 42 × 30 → 42 × 42
    expect([right(sw), sw.yMm, sw.wMm, sw.hMm]).toEqual([50, 20, 42, 42]);
    const se = resizeFrame(f, "se", 0, 0, true);
    expect([se.xMm, se.yMm, se.wMm, se.hMm]).toEqual([10, 20, 40, 40]);
  });

  it("resizes freely without Shift and keeps a minimum size", () => {
    expect(resizeFrame(f, "nw", 5, 5, false)).toEqual({ xMm: 15, yMm: 25, wMm: 35, hMm: 25 });
    const tiny = resizeFrame(f, "nw", 100, 100, false);
    expect([tiny.wMm, tiny.hMm, right(tiny), bottom(tiny)]).toEqual([8, 8, 50, 50]);
  });
});

describe("zooming into a rectangle", () => {
  // an axis drawn from 0 (at 10 mm) to 100 (at 110 mm)
  const invert = (mm: number) => mm - 10;
  it("gives the values at the near and far edges", () => {
    expect(zoomedRange(invert, 30, 60, false)).toEqual({ from: 20, to: 50 });
  });
  it("keeps a range typed high to low that way", () => {
    // drawn from 100 (at 10 mm) to 0 (at 110 mm)
    const inv = (mm: number) => 110 - mm;
    expect(zoomedRange(inv, 30, 60, false)).toEqual({ from: 80, to: 50 });
  });
  it("flips the stored range of a reversed axis, so it stays reversed", () => {
    // reversed: the stored range 0…100 is drawn from 100 to 0
    const inv = (mm: number) => 110 - mm;
    expect(zoomedRange(inv, 30, 60, true)).toEqual({ from: 50, to: 80 });
  });
});

describe("wheel zoom", () => {
  it("adds up steps smaller than the rounding", () => {
    let acc: number | null = null;
    let stored = 1;
    for (let i = 0; i < 10; i++) {
      const r = wheelZoom(acc, stored, 0.999, 0.3, 10);
      acc = r.acc;
      stored = r.zoom;
    }
    expect(stored).toBe(0.99);
    expect(acc).toBeCloseTo(0.999 ** 10, 12);
  });
  it("starts from the stored zoom when it was changed elsewhere", () => {
    expect(wheelZoom(0.991, 2, 1.1, 0.3, 10)).toEqual({ acc: 2.2, zoom: 2.2 });
  });
  it("stays within the limits", () => {
    expect(wheelZoom(null, 0.3, 0.5, 0.3, 10).zoom).toBe(0.3);
  });
});
