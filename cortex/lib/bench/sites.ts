/**
 * Banc par site (chantier modeles-56, 28/12/2026) : logique pure.
 *
 * La requête d'un site (prompt, système, effort, limite de sortie) est capturée une fois sur un cas
 * du banc, puis envoyée telle quelle à chaque variante (modèle × effort). Les copies sont jugées à
 * l'aveugle, dans un ordre tiré au sort dont la graine est notée. Ce module décrit les variantes,
 * l'ordre et les scores ; la capture et les appels vivent dans scripts/bench-sites.ts.
 */
import type { LlmEffort } from "../llm/types";

/** Sites mesurés : examen écrit (lot d'exercices), lot de QCM, drill, correction, extraction du plan. */
export type BenchSite = "exam" | "qcm" | "drill" | "check" | "plan";

export type SiteVariant = { id: string; model: string; effort: LlmEffort };

const EFFORT_LADDER: LlmEffort[] = ["low", "medium", "high"];

/** Le cran d'effort juste en dessous ; null sous « low ». */
export function lowerEffort(e: LlmEffort): LlmEffort | null {
  const i = EFFORT_LADDER.indexOf(e);
  return i > 0 ? EFFORT_LADDER[i - 1] : null;
}

function variant(model: string, effort: LlmEffort): SiteVariant {
  return { id: `${model.replace(/^claude-/, "")}@${effort}`, model, effort };
}

/**
 * Variantes d'un site, à l'effort que le site prend en prod (`effort`) : la 5.5 de référence, la
 * 5.6 au même réglage, la 5.6 un cran plus bas (sites Opus), et Sonnet 5.6 à la place d'Opus sur
 * drill et correction. L'extraction tourne déjà sur Sonnet : Sonnet 5.5 contre Sonnet 5.6.
 */
export function variantsFor(site: BenchSite, effort: LlmEffort): SiteVariant[] {
  if (site === "plan") return [variant("claude-sonnet-5-5", effort), variant("claude-sonnet-5-6", effort)];
  const out = [variant("claude-opus-5-5", effort), variant("claude-opus-5-6", effort)];
  const lower = lowerEffort(effort);
  if (lower) out.push(variant("claude-opus-5-6", lower));
  if (site === "drill" || site === "check") out.push(variant("claude-sonnet-5-6", effort));
  return out;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Ordre de jugement : permutation de Fisher-Yates, reproductible à graine égale. */
export function shuffledOrder<T>(items: T[], seed: number): T[] {
  const rng = mulberry32(seed);
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

type JudgedItem = { key: string; explanation: string; offCourse: boolean };

/** Ce que le juge du banc dit des questions d'une copie. */
export function verdictScore(v: { items: JudgedItem[] }): { items: number; right: number; wrong: number; unsure: number; offCourse: number; inconsistent: number } {
  const count = (f: (it: JudgedItem) => boolean) => v.items.filter(f).length;
  return {
    items: v.items.length,
    right: count((it) => it.key === "right"),
    wrong: count((it) => it.key === "wrong"),
    unsure: count((it) => it.key === "unsure"),
    offCourse: count((it) => it.offCourse),
    inconsistent: count((it) => it.explanation === "inconsistent"),
  };
}

/** Correction : 1 si le verdict du modèle est la vérité connue, 0,5 pour « partiel » sur une réponse fausse. */
export function checkScore(got: string | undefined, truth: "correct" | "wrong"): number {
  if (got === truth) return 1;
  if (got === "partial" && truth === "wrong") return 0.5;
  return 0;
}

const STOP = new Set(["le", "la", "les", "l", "de", "du", "des", "d", "et", "un", "une", "the", "of", "and", "a", "an", "to", "in"]);

function words(title: string): Set<string> {
  return new Set(
    title.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().split(/[^a-z0-9]+/).filter((w) => w && !STOP.has(w) && !/^\d+$/.test(w)),
  );
}

/** Étiquette d'un titre de chapitre (« Chapitre 3 : », « Chapter 3: », « Lecture 2 — ») : hors du titre lui-même. */
const LABEL = /^\s*(chapitre|chapter|lecture|le[çc]on|partie|part)\s*\d+\s*[:.\-–—]\s*/i;

/**
 * Extraction : part des chapitres attendus retrouvés À LEUR PLACE (le plan est ordonné) : tous les
 * mots utiles du titre attendu, étiquette « Chapitre N : » retirée, figurent dans le titre rendu au même rang.
 */
export function chapterRecall(truth: string[], got: string[]): number {
  if (!truth.length) return 0;
  const found = truth.filter((t, i) => {
    const w = [...words(t.replace(LABEL, ""))];
    const g = got[i] === undefined ? null : words(got[i]);
    return w.length > 0 && g !== null && w.every((x) => g.has(x));
  });
  return found.length / truth.length;
}

export type SiteCopy = { site: BenchSite; variant: string; ok: boolean; quality: number; tokensIn: number; tokensOut: number; costUsd: number; ms: number };

export type SiteRow = { site: BenchSite; variant: string; copies: number; errors: number; quality: number; tokensIn: number; tokensOut: number; costUsd: number; ms: number };

/** Une ligne par site et variante, dans l'ordre d'apparition : sommes, erreurs, qualité moyenne (copies en erreur comptées 0). */
export function summarizeCopies(copies: SiteCopy[]): SiteRow[] {
  const rows = new Map<string, SiteRow>();
  for (const c of copies) {
    const k = `${c.site}\u0000${c.variant}`;
    const r = rows.get(k) ?? { site: c.site, variant: c.variant, copies: 0, errors: 0, quality: 0, tokensIn: 0, tokensOut: 0, costUsd: 0, ms: 0 };
    r.copies += 1;
    if (!c.ok) r.errors += 1;
    r.quality += c.quality;
    r.tokensIn += c.tokensIn;
    r.tokensOut += c.tokensOut;
    r.costUsd += c.costUsd;
    r.ms += c.ms;
    rows.set(k, r);
  }
  return [...rows.values()].map((r) => ({ ...r, quality: Math.round((r.quality / r.copies) * 1000) / 1000, costUsd: Math.round(r.costUsd * 1e6) / 1e6 }));
}
