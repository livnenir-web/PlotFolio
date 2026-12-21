import { describe, expect, it } from "vitest";
import { jpegWithDpi, maxRasterDpi, pngWithDpi, rasterBackground, rasterFits } from "./exportGraph";

/** CRC-32 as PNG uses it, written independently of the code under test. */
function crc(bytes: number[]): number {
  let c = ~0;
  for (const b of bytes) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}
function chunk(type: string, data: number[]): number[] {
  const t = [...type].map((ch) => ch.charCodeAt(0));
  const len = data.length;
  const c = crc([...t, ...data]);
  return [len >>> 24, (len >>> 16) & 255, (len >>> 8) & 255, len & 255, ...t, ...data, c >>> 24, (c >>> 16) & 255, (c >>> 8) & 255, c & 255];
}
/** The chunks of a PNG: type, data, and whether the stored CRC is right. */
function chunks(png: Uint8Array): { type: string; data: Uint8Array; crcOk: boolean }[] {
  const out = [];
  const dv = new DataView(png.buffer, png.byteOffset, png.byteLength);
  for (let p = 8; p + 12 <= png.length; ) {
    const len = dv.getUint32(p);
    const type = String.fromCharCode(...png.subarray(p + 4, p + 8));
    const data = png.subarray(p + 8, p + 8 + len);
    out.push({ type, data, crcOk: dv.getUint32(p + 8 + len) === crc([...png.subarray(p + 4, p + 8 + len)]) });
    p += 12 + len;
  }
  return out;
}
const SIG = [137, 80, 78, 71, 13, 10, 26, 10];
const IHDR = chunk("IHDR", [0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]);
const IDAT = chunk("IDAT", [120, 156, 99, 0, 1, 0, 0, 5, 0, 1]);
const IEND = chunk("IEND", []);

describe("resolution in picture files", () => {
  it("writes a pHYs chunk after IHDR (pixels per meter, unit meter)", () => {
    const png = new Uint8Array([...SIG, ...IHDR, ...IDAT, ...IEND]);
    const out = pngWithDpi(png, 300);
    const cs = chunks(out);
    expect(cs.map((c) => c.type)).toEqual(["IHDR", "pHYs", "IDAT", "IEND"]);
    expect(cs.every((c) => c.crcOk)).toBe(true);
    const phys = new DataView(cs[1].data.buffer, cs[1].data.byteOffset, 9);
    expect(phys.getUint32(0)).toBe(11811); // 300 dpi
    expect(phys.getUint32(4)).toBe(11811);
    expect(phys.getUint8(8)).toBe(1);
    // an existing pHYs is replaced, not doubled
    const again = chunks(pngWithDpi(out, 600));
    expect(again.filter((c) => c.type === "pHYs")).toHaveLength(1);
    expect(new DataView(again[1].data.buffer, again[1].data.byteOffset, 9).getUint32(0)).toBe(23622);
  });
  it("sets the JFIF density in dots per inch", () => {
    const jfif = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9]);
    const out = jpegWithDpi(jfif, 300);
    expect([...out.subarray(13, 18)]).toEqual([1, 1, 44, 1, 44]);
    expect(out.length).toBe(jfif.length);
    // without a JFIF header, one is added
    const bare = new Uint8Array([0xff, 0xd8, 0xff, 0xdb, 0, 2, 0xff, 0xd9]);
    const withHeader = jpegWithDpi(bare, 600);
    expect([...withHeader.subarray(0, 4)]).toEqual([0xff, 0xd8, 0xff, 0xe0]);
    expect(String.fromCharCode(...withHeader.subarray(6, 10))).toBe("JFIF");
    expect([...withHeader.subarray(13, 18)]).toEqual([1, 2, 88, 2, 88]);
    expect([...withHeader.subarray(20)]).toEqual([...bare.subarray(2)]);
  });
  it("leaves other bytes alone", () => {
    const junk = new Uint8Array([1, 2, 3]);
    expect(pngWithDpi(junk, 300)).toBe(junk);
    expect(jpegWithDpi(junk, 300)).toBe(junk);
  });
});

describe("raster background", () => {
  const valid = (c: string) => /^#[0-9a-f]{6}$/i.test(c) || c === "white";
  it("is transparent (PNG) or white (JPEG) when the canvas color is none or invalid", () => {
    expect(rasterBackground("none", "png", false, valid)).toBeNull();
    expect(rasterBackground("none", "jpeg", false, valid)).toBe("#ffffff");
    expect(rasterBackground("transparent", "jpeg", false, valid)).toBe("#ffffff");
    expect(rasterBackground("#12345z", "png", false, valid)).toBeNull();
    expect(rasterBackground("#fafafa", "png", false, valid)).toBe("#fafafa");
    expect(rasterBackground("#fafafa", "png", true, valid)).toBeNull();
    expect(rasterBackground("#fafafa", "jpeg", true, valid)).toBe("#fafafa");
  });
});

describe("picture size", () => {
  it("knows what a canvas can hold", () => {
    expect(rasterFits({ width: 16384, height: 100 })).toBe(true);
    expect(rasterFits({ width: 16385, height: 100 })).toBe(false);
    // a 180 mm wide figure: about 2300 dpi at most
    const dpi = maxRasterDpi(180, 60);
    expect(Math.round((180 / 25.4) * dpi)).toBeLessThanOrEqual(16384);
    expect(Math.round((180 / 25.4) * (dpi + 1))).toBeGreaterThan(16384);
  });
});
