/**
 * COMPARAISON DE TEXTES (méthode) — repère les changements entre deux années d'une série.
 *
 * Module pur : normalisation des lignes, mesure de similarité et différences ordonnées, sans accès
 * disque. Différences ligne à ligne sur les MAX_LINES premières lignes de chaque texte (`truncated`).
 */
import { normalize } from "@/lib/text";

export type Verdict = "identical" | "edited" | "new";
export type Difference = { kind: "added" | "removed" | "changed"; before: string | null; after: string | null; numbers: string[] };
export type Comparison = { verdict: Verdict; similarity: number; differences: Difference[]; differences_total: number; truncated: boolean };

type Line = { text: string; key: string };

const PAGE_NUMBER_RE = /^(?:page\s+)?\d+(?:\s+(?:of|sur)\s+\d+|\s*\/\s*\d+)?$/i;
const NUMBER_RE = /-?\d+(?:[.,]\d+)?/g;

const MAX_LINES = 2000;

function normalizeKey(value: string): string {
  return normalize(value).replace(/\s+/g, " ").trim();
}

function normalizeLines(value: string): Line[] {
  const lines: Line[] = [];
  for (const rawLine of value.normalize("NFC").split(/\r?\n/)) {
    const text = rawLine.replace(/\s+/g, " ").trim();
    if (!text || PAGE_NUMBER_RE.test(text)) continue;
    lines.push({ text, key: normalizeKey(text) });
  }
  return lines;
}

function words(value: string): string[] {
  return normalizeKey(value).match(/[a-z0-9]+/g) ?? [];
}

function tokens(value: string): Set<string> {
  const items = words(value);
  if (items.length < 3) return new Set(items);
  const trigrams = new Set<string>();
  for (let index = 0; index <= items.length - 3; index++) {
    trigrams.add(items.slice(index, index + 3).join(" "));
  }
  return trigrams;
}

export function similarity(a: string, b: string): number {
  const left = tokens(a);
  const right = tokens(b);
  if (left.size === 0 && right.size === 0) return 1;
  if (left.size === 0 || right.size === 0) return 0;
  let intersection = 0;
  for (const token of left) {
    if (right.has(token)) intersection++;
  }
  return Math.round((intersection / (left.size + right.size - intersection)) * 1000) / 1000;
}

function truncate(value: string): string {
  return value.length <= 300 ? value : `${value.slice(0, 299)}…`;
}

function changedNumbers(before: string, after: string): string[] {
  const left = before.match(NUMBER_RE) ?? [];
  const right = after.match(NUMBER_RE) ?? [];
  const changes: string[] = [];
  for (let index = 0; index < Math.min(left.length, right.length) && changes.length < 10; index++) {
    if (left[index] !== right[index]) changes.push(`${left[index]} → ${right[index]}`);
  }
  return changes;
}

function appendBlock(output: Difference[], removed: Line[], added: Line[]): void {
  const paired = Math.min(removed.length, added.length);
  for (let index = 0; index < paired; index++) {
    output.push({
      kind: "changed",
      before: truncate(removed[index].text),
      after: truncate(added[index].text),
      numbers: changedNumbers(removed[index].text, added[index].text),
    });
  }
  for (let index = paired; index < removed.length; index++) {
    output.push({ kind: "removed", before: truncate(removed[index].text), after: null, numbers: [] });
  }
  for (let index = paired; index < added.length; index++) {
    output.push({ kind: "added", before: null, after: truncate(added[index].text), numbers: [] });
  }
}

function lineDifferences(before: Line[], after: Line[]): Difference[] {
  const left = before.slice(0, MAX_LINES);
  const right = after.slice(0, MAX_LINES);
  const width = right.length + 1;
  const table = new Uint16Array((left.length + 1) * width);
  for (let leftIndex = left.length - 1; leftIndex >= 0; leftIndex--) {
    for (let rightIndex = right.length - 1; rightIndex >= 0; rightIndex--) {
      const position = leftIndex * width + rightIndex;
      table[position] = left[leftIndex].key === right[rightIndex].key
        ? table[(leftIndex + 1) * width + rightIndex + 1] + 1
        : Math.max(table[(leftIndex + 1) * width + rightIndex], table[position + 1]);
    }
  }

  const output: Difference[] = [];
  let leftIndex = 0;
  let rightIndex = 0;
  while (leftIndex < left.length || rightIndex < right.length) {
    if (leftIndex < left.length && rightIndex < right.length && left[leftIndex].key === right[rightIndex].key) {
      leftIndex++;
      rightIndex++;
      continue;
    }
    const removed: Line[] = [];
    const added: Line[] = [];
    while (leftIndex < left.length || rightIndex < right.length) {
      if (leftIndex < left.length && rightIndex < right.length && left[leftIndex].key === right[rightIndex].key) break;
      if (rightIndex >= right.length || (leftIndex < left.length && table[(leftIndex + 1) * width + rightIndex] >= table[leftIndex * width + rightIndex + 1])) {
        removed.push(left[leftIndex++]);
      } else {
        added.push(right[rightIndex++]);
      }
    }
    appendBlock(output, removed, added);
  }
  return output;
}

export function compareTexts(before: string, after: string, opts?: { maxDifferences?: number }): Comparison {
  const left = normalizeLines(before);
  const right = normalizeLines(after);
  const identical = left.length === right.length && left.every((line, index) => line.key === right[index].key);
  if (identical) return { verdict: "identical", similarity: 1, differences: [], differences_total: 0, truncated: false };

  const score = similarity(left.map((line) => line.text).join("\n"), right.map((line) => line.text).join("\n"));
  const allDifferences = lineDifferences(left, right);
  const maxDifferences = opts?.maxDifferences ?? 40;
  return {
    verdict: score >= 0.5 ? "edited" : "new",
    similarity: score,
    differences: allDifferences.slice(0, Math.max(0, maxDifferences)),
    differences_total: allDifferences.length,
    truncated: Math.max(left.length, right.length) > MAX_LINES,
  };
}
