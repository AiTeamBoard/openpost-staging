/*
 * Word-level text diff without dependencies: tokenise into words + whitespace runs, trim the common
 * prefix/suffix, then LCS on the middle. Inputs that would make the LCS table too large fall back
 * to a line-level LCS, and past that to a plain «removed block / added block».
 */

export type DiffOp = "equal" | "insert" | "delete";

export interface DiffPart {
  op: DiffOp;
  text: string;
}

const MAX_CELLS = 4_000_000;

export function tokenizeWords(text: string): string[] {
  return text.match(/\s+|[^\s]+/g) ?? [];
}

function tokenizeLines(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

function lcsDiff(a: string[], b: string[]): DiffPart[] {
  const n = a.length;
  const m = b.length;
  // dp[i][j] = LCS length of a[i..] and b[j..], stored row-major in a flat typed array.
  const width = m + 1;
  const dp = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * width + j] =
        a[i] === b[j] ? dp[(i + 1) * width + j + 1] + 1 : Math.max(dp[(i + 1) * width + j], dp[i * width + j + 1]);
    }
  }
  const parts: DiffPart[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      parts.push({ op: "equal", text: a[i] });
      i++;
      j++;
    } else if (dp[(i + 1) * width + j] >= dp[i * width + j + 1]) {
      parts.push({ op: "delete", text: a[i++] });
    } else {
      parts.push({ op: "insert", text: b[j++] });
    }
  }
  while (i < n) parts.push({ op: "delete", text: a[i++] });
  while (j < m) parts.push({ op: "insert", text: b[j++] });
  return parts;
}

function diffTokens(a: string[], b: string[], fallback: ((x: string, y: string) => DiffPart[]) | null): DiffPart[] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const head: DiffPart[] = start > 0 ? [{ op: "equal", text: a.slice(0, start).join("") }] : [];
  const tail: DiffPart[] = endA < a.length ? [{ op: "equal", text: a.slice(endA).join("") }] : [];
  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);

  let middle: DiffPart[];
  if ((midA.length + 1) * (midB.length + 1) <= MAX_CELLS) {
    middle = lcsDiff(midA, midB);
  } else if (fallback) {
    middle = fallback(midA.join(""), midB.join(""));
  } else {
    middle = [
      { op: "delete", text: midA.join("") },
      { op: "insert", text: midB.join("") },
    ];
  }
  return [...head, ...middle, ...tail];
}

/** Merges neighbours with the same op and drops empty parts. */
export function compactDiff(parts: DiffPart[]): DiffPart[] {
  const out: DiffPart[] = [];
  for (const p of parts) {
    if (!p.text) continue;
    const last = out[out.length - 1];
    if (last && last.op === p.op) last.text += p.text;
    else out.push({ ...p });
  }
  return out;
}

export function diffWords(before: string, after: string): DiffPart[] {
  const lineFallback = (x: string, y: string) => diffTokens(tokenizeLines(x), tokenizeLines(y), null);
  return compactDiff(diffTokens(tokenizeWords(before), tokenizeWords(after), lineFallback));
}

export interface DiffStats {
  insertedWords: number;
  deletedWords: number;
}

export function diffStats(parts: DiffPart[]): DiffStats {
  const words = (t: string) => (t.match(/[^\s]+/g) ?? []).length;
  return parts.reduce<DiffStats>(
    (acc, p) => {
      if (p.op === "insert") acc.insertedWords += words(p.text);
      if (p.op === "delete") acc.deletedWords += words(p.text);
      return acc;
    },
    { insertedWords: 0, deletedWords: 0 },
  );
}
