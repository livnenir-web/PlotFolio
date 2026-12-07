import { useEffect, useState } from "react";
import type { Theme } from "@glideapps/glide-data-grid";
import { useAppearance } from "../app/appearance";

function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/**
 * A "#rrggbb" color at an opacity, as rgba(): the grid mixes the selection tint into cell backgrounds itself and
 * cannot read the page's color-mix() value of --accent-bg (the cells came out black).
 */
function tint(hex: string, alpha: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return `rgba(43,111,214,${alpha})`;
  const n = parseInt(m[1], 16);
  return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${alpha})`;
}

export function computeGridTheme(): Partial<Theme> {
  const dark = useAppearance.getState().dark;
  const accentBg = tint(cssVar("--accent") || "#2b6fd6", 0.13); // --accent-bg in styles.css
  return {
    accentColor: cssVar("--accent") || "#2b6fd6",
    accentLight: accentBg,
    textDark: cssVar("--text") || "#1d1d1f",
    textMedium: cssVar("--text-2") || "#6e6e73",
    textLight: cssVar("--text-3") || "#a8a8ad",
    textHeader: cssVar("--text-2") || "#6e6e73",
    textHeaderSelected: cssVar("--accent-text") || "#ffffff",
    bgCell: cssVar("--bg") || "#ffffff",
    bgCellMedium: cssVar("--bg-2") || "#f5f5f7",
    bgHeader: cssVar("--bg-2") || "#f5f5f7",
    bgHeaderHasFocus: cssVar("--bg-3") || "#ebebed",
    bgHeaderHovered: cssVar("--bg-3") || "#ebebed",
    bgIconHeader: cssVar("--text-2"),
    fgIconHeader: cssVar("--bg"),
    borderColor: dark ? "rgba(255,255,255,0.10)" : "rgba(0,0,0,0.09)",
    horizontalBorderColor: dark ? "rgba(255,255,255,0.07)" : "rgba(0,0,0,0.06)",
    bgBubble: cssVar("--bg-2"),
    bgBubbleSelected: accentBg,
    linkColor: cssVar("--accent"),
    cellHorizontalPadding: 6,
    cellVerticalPadding: 2,
    headerFontStyle: "600 11.5px",
    baseFontStyle: "12px",
    fontFamily: cssVar("--font") || "-apple-system, sans-serif",
    editorFontSize: "12px",
    lineHeight: 1.3,
  };
}

export function useGridTheme(): Partial<Theme> {
  // the colors come from the page's CSS variables: read them again whenever the appearance changes
  const dark = useAppearance((s) => s.dark);
  const accent = useAppearance((s) => s.accent);
  const [theme, setTheme] = useState<Partial<Theme>>(() => computeGridTheme());
  useEffect(() => setTheme(computeGridTheme()), [dark, accent]);
  return theme;
}
