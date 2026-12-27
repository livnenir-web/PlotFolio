// Replicates recognized by name: "WT r1", "WT r2", "WT r3" are the group "WT". Used by Average Curves to propose
// one mean per group; the user sees the groups in the dialog and can change every one.

/** What stands at the end of a replicate's name: a number (with r, rep, n, # … before it, or in brackets) or one letter. */
const MARK = /^(.*?)[\s_\-.,;:]*(?:[([]\s*)?(?:(?<=[\s_\-.,;:([])(?:replicate|repeat|trial|batch|rep|run|exp|no|r|n)\.?|#)?[\s_\-.#]*(\d+)\s*[)\]]?$/i;
const LETTER = /^(.*?)[\s_-]+[([]?([a-h])[)\]]?$/i;

function split(name: string): { stem: string; mark: number } | null {
  const n = name.trim();
  const m = MARK.exec(n);
  if (m && m[1].trim()) return { stem: m[1].trim(), mark: Number(m[2]) };
  const l = LETTER.exec(n);
  if (l && l[1].trim()) return { stem: l[1].trim(), mark: l[2].toLowerCase().charCodeAt(0) - 96 };
  return null;
}

/** The name without its replicate number, or the name itself. */
export const replicateStem = (name: string): string => split(name)?.stem ?? name.trim();

/**
 * The group of every name when the names clearly form groups: two groups or more, each of two names or more, whose
 * members are numbered like replicates (1, 2, 3: not "10 nM", "50 nM") or are named alike. Otherwise null.
 */
export function replicateGroups(names: string[]): string[] | null {
  const parts = names.map((n) => split(n) ?? { stem: n.trim(), mark: 0 });
  const groups = new Map<string, number[]>();
  for (const p of parts) groups.set(p.stem, [...(groups.get(p.stem) ?? []), p.mark]);
  if (groups.size < 2) return null;
  for (const marks of groups.values()) {
    if (marks.length < 2) return null;
    if (marks.every((m) => m === 0)) continue; // one name for all of them
    if (new Set(marks).size !== marks.length || Math.max(...marks) > marks.length + 3) return null;
  }
  return parts.map((p) => p.stem);
}
