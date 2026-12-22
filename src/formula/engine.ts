import { create, all, type MathNode } from "mathjs";
import type { CellValue, Column, Sheet } from "../model/types";
import { columnLetter } from "../model/defaults";

const math = create(all, { number: "number" });

// Names may use the letters of any alphabet (λ_max, Δρ, Größe, температура): the parser's own list stops at Latin
// and Greek. Accents typed as separate marks count as part of the letter they follow.
const NAME_START = /[\p{L}_]/u;
const NAME_CHAR = /[\p{L}\p{M}\p{N}_]/u;
const parserIsAlpha = math.parse.isAlpha;
math.parse.isAlpha = (c: string, cPrev: string, cNext: string) => parserIsAlpha(c, cPrev, cNext) || /[\p{L}\p{M}]/u.test(c);

math.import(
  {
    /** The natural logarithm, as it is written in most formulas. */
    ln: (x: number) => math.log(x),
    /** if(condition, a, b): a where the condition holds, b elsewhere; an empty condition gives an empty cell. */
    if: (cond: unknown, a: unknown, b: unknown) => (typeof cond === "number" && Number.isNaN(cond) ? NaN : cond ? a : b),
  },
  { override: false },
);

const IDENT = /^[\p{L}_][\p{L}\p{M}\p{N}_]*$/u;
/** Put in a formula in place of a reference to a column that was deleted; such a formula reports DELETED_REF_ERROR. */
export const DELETED_REF = "deleted_column";
export const DELETED_REF_ERROR = "Uses a deleted column";
const RESERVED = new Set(["i", "n", "pi", "e", "true", "false", "null", "Infinity", "NaN", DELETED_REF]);

function finite(xs: number[]): number[] {
  return xs.filter((v) => Number.isFinite(v));
}

const AGGREGATES: Record<string, (xs: number[]) => number> = {
  mean: (xs) => {
    const f = finite(xs);
    return f.length ? f.reduce((a, b) => a + b, 0) / f.length : NaN;
  },
  sum: (xs) => finite(xs).reduce((a, b) => a + b, 0),
  max: (xs) => {
    const f = finite(xs);
    return f.length ? f.reduce((a, b) => (b > a ? b : a), -Infinity) : NaN;
  },
  min: (xs) => {
    const f = finite(xs);
    return f.length ? f.reduce((a, b) => (b < a ? b : a), Infinity) : NaN;
  },
  count: (xs) => finite(xs).length,
  std: (xs) => {
    const f = finite(xs);
    if (f.length < 2) return NaN;
    const m = f.reduce((a, b) => a + b, 0) / f.length;
    return Math.sqrt(f.reduce((a, b) => a + (b - m) ** 2, 0) / (f.length - 1));
  },
  variance: (xs) => {
    const f = finite(xs);
    if (f.length < 2) return NaN;
    const m = f.reduce((a, b) => a + b, 0) / f.length;
    return f.reduce((a, b) => a + (b - m) ** 2, 0) / (f.length - 1);
  },
  median: (xs) => {
    const f = finite(xs).sort((a, b) => a - b);
    if (!f.length) return NaN;
    const mid = Math.floor(f.length / 2);
    return f.length % 2 ? f[mid] : (f[mid - 1] + f[mid]) / 2;
  },
  first: (xs) => {
    const f = finite(xs);
    return f.length ? f[0] : NaN;
  },
  last: (xs) => {
    const f = finite(xs);
    return f.length ? f[f.length - 1] : NaN;
  },
};

/**
 * Functions that read a whole column and give a whole column back (aggregates give one number). Empty cells stay
 * empty and are passed over.
 */
const COLUMN_FUNCTIONS: Record<string, (xs: number[]) => number[]> = {
  /** Running sum down the column: row k holds the sum of rows 1…k. */
  cumsum: (xs) => {
    let sum = 0;
    return xs.map((v) => (Number.isFinite(v) ? (sum += v) : NaN));
  },
  /** Change since the row above: row k holds x[k] − x[k−1]; the first row is empty. `cumsum(diff(A))` + A[1] gives A back. */
  diff: (xs) => xs.map((v, k) => (k === 0 ? NaN : v - xs[k - 1])),
};

/** Shown when a formula gives a list, a matrix or another thing that cannot be written into a cell. */
export const NOT_A_VALUE_ERROR = "This formula does not give one value per row. Use a function that works on single numbers, or mean, sum, cumsum, diff for whole columns.";

export interface NameMap {
  /** symbol name → column index */
  byName: Map<string, number>;
}

/** Builds the symbol table: column letters always, long names when they are valid identifiers. */
export function buildNameMap(columns: readonly Column[]): NameMap {
  const byName = new Map<string, number>();
  columns.forEach((_, idx) => byName.set(columnLetter(idx), idx));
  columns.forEach((c, idx) => {
    const name = c.longName.trim();
    if (IDENT.test(name) && !byName.has(name) && !RESERVED.has(name)) byName.set(name, idx);
  });
  return { byName };
}

const parseCache = new Map<string, MathNode>();
/** Parse an expression; parsed trees are cached by text (syntax errors are thrown and not cached). */
export function parseFormula(expr: string): MathNode {
  const hit = parseCache.get(expr);
  if (hit) return hit;
  const node = math.parse(expr);
  if (parseCache.size > 500) parseCache.clear();
  parseCache.set(expr, node);
  return node;
}
const compiledCache = new WeakMap<MathNode, { evaluate: (scope: Record<string, unknown>) => unknown }>();
function compileNode(node: MathNode): { evaluate: (scope: Record<string, unknown>) => unknown } {
  let c = compiledCache.get(node);
  if (!c) {
    c = node.compile();
    compiledCache.set(node, c);
  }
  return c;
}

/** Column indices referenced by the expression. Throws on syntax error. */
export function referencedColumnIndices(expr: string, names: NameMap): Set<number> {
  const node = parseFormula(expr);
  return collectRefs(node, names);
}

/**
 * The names of the symbols of an expression that are values, i.e. not the name of a called function (`log10` in
 * `log10(A)`). This is what the engine treats as a column reference when the name is in the sheet's name map.
 */
function valueSymbols(node: MathNode): string[] {
  const out: string[] = [];
  node.traverse((n, path, parent) => {
    if (n.type !== "SymbolNode") return;
    if (parent?.type === "FunctionNode" && path === "fn") return;
    out.push((n as unknown as { name: string }).name);
  });
  return out;
}

function collectRefs(node: MathNode, names: NameMap): Set<number> {
  const refs = new Set<number>();
  for (const name of valueSymbols(node)) {
    const idx = names.byName.get(name);
    if (idx !== undefined) refs.add(idx);
  }
  return refs;
}

interface IdentToken {
  start: number;
  end: number;
  name: string;
  /** a function name (`log10` in `log10(A)`) or a property (`.x`): never a column reference */
  notValue: boolean;
}

/** The identifiers of a formula with their places in the text, outside quoted strings, numbers and comments. */
function identifierTokens(expr: string): IdentToken[] {
  const out: IdentToken[] = [];
  const len = expr.length;
  let i = 0;
  while (i < len) {
    const ch = expr[i];
    if (ch === '"' || ch === "'") {
      i++;
      while (i < len && expr[i] !== ch) i += expr[i] === "\\" ? 2 : 1;
      i++;
      continue;
    }
    if (ch === "#") {
      // a comment runs to the end of the line
      while (i < len && expr[i] !== "\n") i++;
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === "." && /[0-9]/.test(expr[i + 1] ?? ""))) {
      const m = /^(?:0[xX][0-9a-fA-F]+|0[bB][01]+|0[oO][0-7]+|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)/.exec(expr.slice(i));
      i += m ? m[0].length : 1;
      continue;
    }
    if (ch === "$" || NAME_START.test(ch)) {
      let j = i + 1;
      while (j < len && (expr[j] === "$" || NAME_CHAR.test(expr[j]))) j++;
      let before = i - 1;
      while (before >= 0 && /\s/.test(expr[before])) before--;
      let after = j;
      while (after < len && /\s/.test(expr[after])) after++;
      const notValue = expr[before] === "." || expr[after] === "(";
      out.push({ start: i, end: j, name: expr.slice(i, j), notValue });
      i = j;
      continue;
    }
    i++;
  }
  return out;
}

/**
 * Rewrite the column references of a formula: `rename(name)` gives the new text for a reference, or undefined to
 * keep it. Which identifiers are references is decided as the engine does (parsed symbols that are values and are
 * in `names`); quoted strings, function names and the formatting of the formula are left as they are.
 */
export function rewriteFormulaRefs(expr: string, names: NameMap, rename: (name: string) => string | undefined): string {
  let refNames: Set<string>;
  try {
    refNames = new Set(valueSymbols(parseFormula(expr)).filter((n) => names.byName.has(n)));
  } catch {
    // a formula with a syntax error: every identifier that names a column counts
    refNames = new Set(identifierTokens(expr).filter((t) => !t.notValue && names.byName.has(t.name)).map((t) => t.name));
  }
  if (refNames.size === 0) return expr;
  let out = "";
  let last = 0;
  for (const t of identifierTokens(expr)) {
    if (t.notValue || !refNames.has(t.name)) continue;
    const next = rename(t.name);
    if (next === undefined || next === t.name) continue;
    out += expr.slice(last, t.start) + next;
    last = t.end;
  }
  return last === 0 ? expr : out + expr.slice(last);
}

/**
 * Keep the references of a sheet's formulas on the same columns when columns are inserted, deleted, moved or
 * duplicated. `before` is the column order before the change and `after` the order after it (columns are matched
 * by id; a copy is new and its formula is read in the old order like every other). A reference to a column that
 * is gone becomes DELETED_REF, so the formula reports DELETED_REF_ERROR instead of reading another column.
 * Rewrites the formulas of `after` in place.
 */
export function remapFormulaReferences(before: readonly Column[], after: Column[]): void {
  if (!after.some((c) => c.formula?.trim())) return;
  const oldNames = buildNameMap(before);
  const newNames = buildNameMap(after);
  const newIndex = new Map(after.map((c, i) => [c.id, i]));
  const rename = (name: string): string | undefined => {
    const oldIdx = oldNames.byName.get(name);
    if (oldIdx === undefined) return undefined;
    const ni = newIndex.get(before[oldIdx].id);
    if (ni === undefined) return DELETED_REF;
    if (newNames.byName.get(name) === ni) return name;
    // the column was renamed: a formula that called it by its old name now uses the new one, if a formula can
    const renamed = after[ni].longName.trim();
    if (before[oldIdx].longName.trim() === name && renamed && newNames.byName.get(renamed) === ni) return renamed;
    return columnLetter(ni);
  };
  for (const col of after) {
    if (!col.formula?.trim()) continue;
    const next = rewriteFormulaRefs(col.formula, oldNames, rename);
    if (next !== col.formula) col.formula = next;
  }
}

function usesDeletedColumn(node: MathNode): boolean {
  return valueSymbols(node).includes(DELETED_REF);
}

function cellToScope(v: CellValue): number | string {
  if (v === null || v === undefined) return NaN;
  if (typeof v === "number") return v;
  const t = v.trim();
  if (t === "") return NaN;
  const num = Number(t);
  return Number.isFinite(num) ? num : v;
}

interface EvalContext {
  columns: readonly Column[];
  names: NameMap;
  rows: number;
  /** results of column functions (cumsum …), read per row under a made-up symbol name */
  computed?: Map<string, number[]>;
}

function evalPerRow(node: MathNode, ctx: EvalContext): { values: CellValue[]; error?: string } {
  const refs = [...collectRefs(node, ctx.names)];
  const symbolNames: { name: string; idx: number }[] = [];
  for (const [name, idx] of ctx.names.byName) if (refs.includes(idx)) symbolNames.push({ name, idx });
  const compiled = compileNode(node);
  const out: CellValue[] = new Array(ctx.rows);
  let error: string | undefined;
  const scope: Record<string, unknown> = { n: ctx.rows };
  for (let r = 0; r < ctx.rows; r++) {
    scope.i = r + 1;
    for (const s of symbolNames) scope[s.name] = cellToScope(ctx.columns[s.idx].values[r] ?? null);
    if (ctx.computed) for (const [name, vals] of ctx.computed) scope[name] = vals[r] ?? NaN;
    try {
      const v = compiled.evaluate(scope);
      out[r] = normalizeResult(v);
      if (!error && !isCellResult(v)) error = NOT_A_VALUE_ERROR;
    } catch (e) {
      out[r] = null;
      if (!error) error = (e as Error).message;
    }
  }
  return { values: out, error };
}

/** A result that is a value (a complex number, e.g. sqrt(-1), is one: its cell stays empty without a message). */
function isCellResult(v: unknown): boolean {
  const t = typeof v;
  if (t === "number" || t === "boolean" || t === "string" || t === "bigint") return true;
  return !!v && (v as { isComplex?: boolean }).isComplex === true;
}

function normalizeResult(v: unknown): CellValue {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "string") return v;
  if (typeof v === "bigint") return Number(v);
  return null;
}

function hasAggregate(node: MathNode, ctx: EvalContext): boolean {
  let found = false;
  node.traverse((n) => {
    if (found || n.type !== "FunctionNode") return;
    const fn = n as unknown as { fn: { name: string }; args: MathNode[] };
    if (AGGREGATES[fn.fn.name] && fn.args.length === 1 && collectRefs(fn.args[0], ctx.names).size > 0) found = true;
    if (COLUMN_FUNCTIONS[fn.fn.name] && fn.args.length === 1) found = true;
  });
  return found;
}

/**
 * Replace aggregate calls over columns (mean(B), max(A*2) …) with constants, and column functions (cumsum(A),
 * diff(A)) with a symbol that reads their result per row. Returns the same node when there are none.
 */
function foldAggregates(node: MathNode, ctx: EvalContext): MathNode {
  if (!hasAggregate(node, ctx)) return node;
  return node.transform((n) => {
    if (n.type === "FunctionNode") {
      const fn = n as unknown as { fn: { name: string }; args: MathNode[] };
      const agg = AGGREGATES[fn.fn.name];
      if (agg && fn.args.length === 1 && collectRefs(fn.args[0], ctx.names).size > 0) {
        const inner = foldAggregates(fn.args[0], ctx);
        const { values } = evalPerRow(inner, ctx);
        const nums = values.map((v) => (typeof v === "number" ? v : NaN));
        return new math.ConstantNode(agg(nums));
      }
      const colFn = COLUMN_FUNCTIONS[fn.fn.name];
      if (colFn && fn.args.length === 1) {
        // cumsum(A), diff(B*2), cumsum(i): work the argument out for every row, then read the result row by row
        const { values } = evalPerRow(foldAggregates(fn.args[0], ctx), ctx);
        const computed = (ctx.computed ??= new Map());
        const name = `__column_result_${computed.size}`;
        computed.set(name, colFn(values.map((v) => (typeof v === "number" ? v : NaN))));
        return new math.SymbolNode(name);
      }
    }
    return n;
  });
}

export interface FormulaResult {
  values: CellValue[];
  error?: string;
}

/**
 * Evaluate a column formula against the sheet's columns.
 * `rows` is the number of rows to produce (normally the sheet's row count).
 */
export function evaluateFormula(expr: string, columns: Column[], rows: number): FormulaResult {
  const names = buildNameMap(columns);
  let node: MathNode;
  try {
    node = parseFormula(expr);
  } catch (e) {
    return { values: new Array(rows).fill(null), error: (e as Error).message };
  }
  const ctx: EvalContext = { columns, names, rows };
  try {
    const folded = foldAggregates(node, ctx);
    return evalPerRow(folded, ctx);
  } catch (e) {
    return { values: new Array(rows).fill(null), error: (e as Error).message };
  }
}

export function sheetRowCount(sheet: Sheet): number {
  return sheet.columns.reduce((m, c) => Math.max(m, c.values.length), 0);
}

/**
 * Recalculate the formula columns of the sheet in dependency order.
 * Mutates the columns in place (intended for use inside an immer producer).
 * With `changed` (column indices whose values or formula were edited) only the formulas that depend on
 * them, transitively, are re-evaluated; the other columns keep their values and their error message untouched.
 */
export function recalculateSheet(sheet: Sheet, changed?: Set<number>): void {
  const cols = sheet.columns;
  const names = buildNameMap(cols);
  const formulaIdx = cols.map((c, i) => (c.formula?.trim() ? i : -1)).filter((i) => i >= 0);
  if (formulaIdx.length === 0) return;

  const deps = new Map<number, Set<number>>();
  // formulas that cannot be evaluated: a syntax error, or a reference to a deleted column
  const fixedError = new Map<number, string>();
  for (const i of formulaIdx) {
    try {
      const node = parseFormula(cols[i].formula!);
      deps.set(i, collectRefs(node, names));
      if (usesDeletedColumn(node)) fixedError.set(i, DELETED_REF_ERROR);
    } catch (e) {
      deps.set(i, new Set());
      fixedError.set(i, (e as Error).message);
    }
  }

  // Topological order (Kahn) among formula columns only.
  const formulaSet = new Set(formulaIdx);
  const indeg = new Map<number, number>();
  for (const i of formulaIdx) indeg.set(i, [...deps.get(i)!].filter((d) => formulaSet.has(d)).length);
  const queue = formulaIdx.filter((i) => indeg.get(i) === 0);
  const order: number[] = [];
  while (queue.length) {
    const i = queue.shift()!;
    order.push(i);
    for (const j of formulaIdx) {
      if (deps.get(j)!.has(i)) {
        indeg.set(j, indeg.get(j)! - 1);
        if (indeg.get(j) === 0) queue.push(j);
      }
    }
  }
  const ordered = new Set(order);
  // which formula columns need re-evaluation
  let dirty: Set<number>;
  if (!changed) dirty = new Set(formulaIdx);
  else {
    // edited formulas, formulas without column references (they depend on the row count), and dependents
    dirty = new Set(formulaIdx.filter((i) => changed.has(i) || deps.get(i)!.size === 0));
    let grew = true;
    while (grew) {
      grew = false;
      for (const i of formulaIdx) {
        if (dirty.has(i)) continue;
        for (const d of deps.get(i)!) {
          if (changed.has(d) || dirty.has(d)) {
            dirty.add(i);
            grew = true;
            break;
          }
        }
      }
    }
  }
  const rows = sheetRowCount(sheet);
  for (const i of order) {
    // a column that is not re-evaluated keeps its values and its message
    if (!dirty.has(i)) continue;
    const col = cols[i];
    const err = fixedError.get(i);
    if (err !== undefined) {
      if (err === DELETED_REF_ERROR && col.values.length) col.values = [];
      col.formulaError = err;
      continue;
    }
    const refs = deps.get(i)!;
    const refRows = [...refs].reduce((m, r) => Math.max(m, cols[r].values.length), 0);
    const n = refs.size ? refRows : rows;
    const res = evaluateFormula(col.formula!, cols, n);
    col.values = res.values;
    col.formulaError = res.error;
  }
  for (const i of formulaIdx) {
    if (ordered.has(i) || !dirty.has(i)) continue;
    // a circular reference has no values: stale ones would look valid
    if (cols[i].values.length) cols[i].values = [];
    cols[i].formulaError = "Circular reference";
  }
}
