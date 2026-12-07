import { describe, expect, it } from "vitest";
import { insertionIndex, landingIndex, moveItem, moveItems, stepItems } from "./reorder";

describe("drag to reorder", () => {
  const rows = [0, 20, 40].map((start) => ({ start, end: start + 20 }));
  it("inserts before the row whose middle the pointer has not passed", () => {
    expect(insertionIndex(rows, -5)).toBe(0);
    expect(insertionIndex(rows, 9)).toBe(0);
    expect(insertionIndex(rows, 11)).toBe(1);
    expect(insertionIndex(rows, 49)).toBe(2);
    expect(insertionIndex(rows, 51)).toBe(3);
    expect(insertionIndex([], 5)).toBe(0);
  });
  it("lands where the row was dropped, counting without the row itself", () => {
    // dropping just above or just below itself changes nothing
    expect(landingIndex(1, 1)).toBe(1);
    expect(landingIndex(1, 2)).toBe(1);
    expect(landingIndex(0, 3)).toBe(2);
    expect(landingIndex(2, 0)).toBe(0);
    expect(moveItem(["a", "b", "c"], 0, landingIndex(0, 3))).toEqual(["b", "c", "a"]);
    expect(moveItem(["a", "b", "c"], 2, landingIndex(2, 1))).toEqual(["a", "c", "b"]);
    expect(moveItem(["a", "b", "c"], 7, 0)).toEqual(["a", "b", "c"]);
  });
});

describe("several selected rows", () => {
  const pick = (...sel: string[]) => (x: string) => sel.includes(x);
  it("drag one of them and the others come along, as one block in their order", () => {
    const list = ["a", "b", "c", "d", "e"];
    // b dragged to the end (landing index 4), with d selected too
    expect(moveItems(list, 1, 4, pick("b", "d"))).toEqual(["a", "c", "e", "b", "d"]);
    // d dragged to the start, with b
    expect(moveItems(list, 3, 0, pick("b", "d"))).toEqual(["b", "d", "a", "c", "e"]);
    // d dropped between a and b... the block lands after a
    expect(moveItems(list, 3, 1, pick("b", "d"))).toEqual(["a", "b", "d", "c", "e"]);
    // dropped at its own place: the others are gathered next to it
    expect(moveItems(list, 1, 1, pick("b", "e"))).toEqual(["a", "b", "e", "c", "d"]);
    // nothing else picked: the plain move
    expect(moveItems(list, 0, 2, pick())).toEqual(["b", "c", "a", "d", "e"]);
    expect(moveItems(list, 9, 0, pick("a"))).toEqual(list);
  });
  it("steps them together and stops at the end of the list", () => {
    const list = ["a", "b", "c", "d"];
    expect(stepItems(list, pick("a", "c"), 1)).toEqual(["b", "a", "d", "c"]);
    expect(stepItems(list, pick("a", "b"), 1)).toEqual(["c", "a", "b", "d"]);
    expect(stepItems(list, pick("c", "d"), 1)).toEqual(list);
    expect(stepItems(list, pick("b", "d"), 1)).toEqual(["a", "c", "b", "d"]);
    expect(stepItems(list, pick("b", "d"), -1)).toEqual(["b", "a", "d", "c"]);
    expect(stepItems(list, pick("a", "b"), -1)).toEqual(list);
    expect(stepItems(list, pick("a", "c"), "front")).toEqual(["b", "d", "a", "c"]);
    expect(stepItems(list, pick("b", "d"), "back")).toEqual(["b", "d", "a", "c"]);
  });
});
