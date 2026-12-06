// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
/**
 * CONSOLE ADMIN — mise en forme des chiffres, côté serveur : les chaînes partent toutes formatées
 * vers les composants client (même rendu au serveur et au navigateur, pas d'écart d'hydratation).
 */
import { fmt } from "@/lib/i18n/format";
import { bucketEnd, type Bucket, type Period } from "./period";

export const f = fmt("fr");
export type ValueKind = "money" | "count" | "rate";

export function formatValue(kind: ValueKind, v: number | null, compact = false): string {
  if (v === null || !Number.isFinite(v)) return "—";
  if (kind === "rate") return `${f.number(v * 100, compact || v === 0 || v === 1 ? 0 : 1)} %`;
  // Au centime près, deux décimales fixes (colonnes alignées) ; compact (graduations) : sans centimes
  // dès que la graduation est ronde ou grande.
  if (kind === "money") return compact && (Number.isInteger(v) || Math.abs(v) >= 1000) ? `${f.number(v, 0)} $` : `${f.number(v, 2, 2)} $`;
  return f.number(v, 0);
}

/** « 1 génération », « 10 générations » : singulier jusqu'à 1 (règle française), jamais « génération(s) ». */
export const isPlural = (n: number) => n >= 2;
export const counted = (n: number, one: string, many: string) => `${f.number(n, 0)} ${isPlural(n) ? many : one}`;

export type Delta = { text: string; tone: "up" | "down" | "flat" | "new"; aria: string };

/** Écart avec la période précédente : en points pour un taux, en % sinon. */
export function formatDelta(kind: ValueKind, v: number | null, prev: number | null): Delta | null {
  if (v === null || prev === null) return null;
  if (kind === "rate") {
    const pts = Math.round((v - prev) * 1000) / 10;
    if (Math.abs(pts) < 0.05) return { text: "±0 pt", tone: "flat", aria: "stable" };
    const text = `${pts > 0 ? "+" : "−"}${f.number(Math.abs(pts), Math.abs(pts) < 10 ? 1 : 0)} pt${Math.abs(pts) >= 2 ? "s" : ""}`;
    return { text, tone: pts > 0 ? "up" : "down", aria: `${pts > 0 ? "hausse" : "baisse"} de ${text.slice(1)}` };
  }
  if (prev === 0) return v === 0 ? { text: "±0 %", tone: "flat", aria: "stable" } : { text: "nouveau", tone: "new", aria: "rien sur la période précédente" };
  const r = (v - prev) / Math.abs(prev);
  if (Math.abs(r) < 0.0005) return { text: "±0 %", tone: "flat", aria: "stable" };
  const pct = Math.abs(r * 100);
  const text = `${r > 0 ? "+" : "−"}${f.number(pct, pct < 10 ? 1 : 0)} %`;
  return { text, tone: r > 0 ? "up" : "down", aria: `${r > 0 ? "hausse" : "baisse"} de ${text.slice(1)}` };
}

const day = (t: number) => f.date(t, "short");
const hm = (t: number) => f.time(t);

/** Durée lisible (bloqué depuis, démarré il y a, sauvegarde) : une seule unité, arrondie. */
export function formatDuration(ms: number): string {
  const s = Math.max(0, ms) / 1000;
  if (s < 60) return `${f.number(Math.round(s), 0)} s`;
  if (s < 3600) return `${f.number(Math.round(s / 60), 0)} min`;
  if (s < 86_400) return `${f.number(s / 3600, s < 36_000 ? 1 : 0)} h`;
  return `${f.number(Math.floor(s / 86_400), 0)} j`;
}

/** « par heure », « par jour », « par semaine » : la tranche des graphiques, dite dans les titres. */
export const perBucket = (bucket: Bucket) => (bucket === "hour" ? "par heure" : bucket === "week" ? "par semaine" : "par jour");

/** La dernière tranche n'est pas finie : elle est dessinée comme une estimation. */
export const lastBucketPartial = (p: Period, now: number) => {
  const last = p.buckets.at(-1);
  return last !== undefined && bucketEnd(last, p.bucket) > now;
};

/** Étiquette courte (axe) et longue (info-bulle) d'une tranche. */
export function bucketLabels(t: number, bucket: Bucket): { short: string; full: string } {
  if (bucket === "hour") return { short: `${hm(t)}`, full: `${day(t)} · ${hm(t)}–${hm(bucketEnd(t, bucket))}` };
  if (bucket === "week") return { short: day(t), full: `Semaine du ${day(t)}` };
  return { short: day(t), full: f.date(t, "weekday") };
}

/** « du 6 nov. au 5 déc. » ; 24 h : « depuis hier 14:00 ». */
export function rangeLabel(p: Period, now: number): string {
  if (p.key === "24h") return `depuis ${day(p.start)} ${hm(p.start)}`;
  return `du ${day(p.start)} au ${day(now)}`;
}

/**
 * Graduations « rondes » de 0 (ou du minimum négatif) au maximum : 1, 2, 2,5 ou 5 × 10^n.
 * `integer` (un axe de comptes) : ni 2,5 ni pas sous 1, sinon « 2,5 » s'afficherait « 3 ».
 */
export function niceTicks(values: number[], { count = 4, integer = false }: { count?: number; integer?: boolean } = {}): number[] {
  const finite = values.filter((v) => Number.isFinite(v));
  const lo = Math.min(0, ...finite);
  const hi = Math.max(0, ...finite);
  if (hi === lo) return hi === 0 ? [0, 1] : [Math.min(0, lo), Math.max(0, hi)];
  const raw = (hi - lo) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const steps = (integer ? [1, 2, 5, 10] : [1, 2, 2.5, 5, 10]).map((m) => m * mag);
  const step = Math.max(integer ? 1 : 0, steps.find((s) => s >= raw) ?? 10 * mag);
  const start = Math.floor(lo / step) * step;
  const out: number[] = [];
  // `|| 0` : le cumul des pas peut finir à -0, que Intl affiche « -0 ».
  for (let v = start; v < hi + step * 0.999; v += step) out.push(Math.round(v * 1e6) / 1e6 || 0);
  return out;
}
