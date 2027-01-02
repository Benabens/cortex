import { TEX_ARG } from "@/lib/subq-titles";

/**
 * POINTS DES SOUS-QUESTIONS = POINTS DE L'EXERCICE (déterministe, à l'enregistrement d'un examen).
 * Le modèle écrit les points de chaque `\subq{N.k}{titre}{points}` ; leur somme n'est pas toujours
 * celle de l'exercice (le barème de l'annale, lib/exam-points). L'énoncé les imprime, le corrigé
 * aussi, la garde et la base prennent ceux de l'exercice : ils doivent dire la même chose. Une
 * somme déjà juste, ou des points illisibles, ne changent rien (à l'octet près).
 */

const SUBQ = new RegExp(String.raw`\\subq\s*\{([^{}]*)\}\s*${TEX_ARG}\s*\{\s*(\d+(?:[.,]\d+)?)\s*\}`, "g");

/**
 * `total` partagé en entiers proportionnels à `weights` (plus forts restes), chacun au moins 1
 * point quand le total le permet ; l'ordre des égalités est celui des sous-questions.
 */
export function proportionalPoints(total: number, weights: number[]): number[] {
  const n = weights.length;
  const sum = weights.reduce((s, w) => s + w, 0);
  if (!n || sum <= 0) return weights.slice();
  const floor = total >= n ? 1 : 0;
  const spare = total - floor * n;
  const exact = weights.map((w) => (spare * w) / sum);
  const out = exact.map((e) => Math.floor(e) + floor);
  let rest = total - out.reduce((s, x) => s + x, 0);
  const order = exact.map((e, i) => ({ i, frac: e - Math.floor(e) })).sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (let k = 0; rest > 0; k = (k + 1) % n, rest--) out[order[k].i]++;
  return out;
}

/** L'énoncé dont les points des `\subq` font `points` au total ; tel quel si c'est déjà le cas ou si rien ne se lit. */
export function alignSubqPoints(statement: string, points: number): string {
  if (!(Number.isInteger(points) && points > 0)) return statement;
  const found = [...statement.matchAll(SUBQ)];
  // Une sous-question illisible (points absents) : on ne touche à rien.
  if (!found.length || found.length !== (statement.match(/\\subq(?![a-zA-Z])/g) ?? []).length) return statement;
  const pts = found.map((m) => Number(m[3].replace(",", ".")));
  if (Math.abs(pts.reduce((s, p) => s + p, 0) - points) < 1e-9) return statement;
  const fixed = proportionalPoints(points, pts);
  let k = 0;
  return statement.replace(SUBQ, (_m, label: string, title: string) => String.raw`\subq{${label}}{${title}}{${fixed[k++]}}`);
}

/** Un exercice enregistré : ses sous-questions au total de ses points. */
export function withSubqPoints<Q extends { statement_tex: string; points?: number | null }>(q: Q): Q {
  const statement = alignSubqPoints(q.statement_tex ?? "", Number(q.points));
  return statement === q.statement_tex ? q : { ...q, statement_tex: statement };
}
