import { describe, expect, it } from "vitest";
import { levelAreas, paddedMatrix } from "./contour";

const signed = (l: [number, number][]) => l.reduce((s, [x, y], i) => s + x * l[(i + 1) % l.length][1] - l[(i + 1) % l.length][0] * y, 0) / 2;
const total = (loops: [number, number][][]) => loops.reduce((s, l) => s + signed(l), 0);
const axis = Array.from({ length: 41 }, (_, i) => -2 + i * 0.1);
const grid = (f: (x: number, y: number) => number) => axis.map((y) => axis.map((x) => f(x, y)));

describe("areas of a filled contour plot", () => {
  it("covers the whole grid below every value, and nothing above", () => {
    const z = grid((x, y) => x + y);
    expect(total(levelAreas(axis, axis, z, -Infinity))).toBeCloseTo(16, 8);
    expect(levelAreas(axis, axis, z, -Infinity)).toHaveLength(1);
    expect(levelAreas(axis, axis, z, 99)).toEqual([]);
  });

  it("follows a circle, and cuts a hole where the values are lower", () => {
    const disc = levelAreas(axis, axis, grid((x, y) => -(x * x + y * y)), -1);
    expect(disc).toHaveLength(1);
    expect(total(disc)).toBeCloseTo(Math.PI, 1);
    const ring = levelAreas(axis, axis, grid((x, y) => x * x + y * y), 1);
    expect(ring).toHaveLength(2);
    expect(total(ring)).toBeCloseTo(16 - Math.PI, 1);
  });

  it("closes both ways through a saddle", () => {
    const xy = [0, 1];
    // the middle is at 0.5: below 0.6 the high corners stay apart, at 0.4 they join
    expect(levelAreas(xy, xy, [[1, 0], [0, 1]], 0.6)).toHaveLength(2);
    const joined = levelAreas(xy, xy, [[1, 0], [0, 1]], 0.4);
    expect(joined).toHaveLength(1);
    expect(total(joined)).toBeCloseTo(1 - 2 * (0.4 * 0.4) / 2, 8);
  });

  it("leaves missing values out", () => {
    const z = grid(() => 1);
    z[20][20] = NaN;
    expect(total(levelAreas(axis, axis, z, 0))).toBeCloseTo(16 - 4 * 0.01, 8);
  });

  it("continues the grid by half a cell", () => {
    const m = { x: [0, 1, 2], y: [10, 20], z: [[1, 2, 3], [4, 5, 6]], zMin: 1, zMax: 6 };
    const p = paddedMatrix(m, () => true, () => true)!;
    expect(p.x).toEqual([-0.5, 0, 1, 2, 2.5]);
    expect(p.y).toEqual([5, 10, 20, 25]);
    expect(p.z[0]).toEqual([1, 1, 2, 3, 3]);
    expect(paddedMatrix({ ...m, x: [0, 2, 1] }, () => true, () => true)).toBeNull();
    expect(paddedMatrix(m, (v) => v > 0, () => true)!.x).toEqual([0, 1, 2, 2.5]);
  });
});
