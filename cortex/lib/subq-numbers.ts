/**
 * NUMÉROS DES SOUS-QUESTIONS (11/12/2026) : `\subq{N.k}`, où N est la place de l'exercice dans
 * l'examen et k le rang de la sous-question, quoi qu'ait écrit le modèle. Il rédige chaque
 * exercice sans connaître sa place finale (lots générés à part, tri par catégorie) : prod du
 * 11/12, CS-202, l'exercice 4 portait 1.1, 1.2… et l'exercice 5 portait 6.1, 6.2…
 *
 * Appliqué une fois, à l'enregistrement (lib/exam persistExam / persistExercise), sur l'énoncé ET
 * le corrigé avec la même table : le corrigé garde le lien avec ses sous-questions (contrôle de
 * complétude, lib/verify-arith). Hors `\subq{…}`, une étiquette n'est réécrite que là où elle cite
 * une sous-question (« Question 1.2 », `\textbf{1.2}`, « (1.2) », début de ligne) : un nombre du
 * texte (« 1.2 ms », une coordonnée TikZ `(0,-1.1)`) ne bouge pas.
 */

const SUBQ = /\\subq\{\s*(\d+)\s*\.\s*(\d+)\s*\}/g;
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Étiquettes numériques des `\subq` d'un énoncé, dans l'ordre, sans doublon (« 6.1 », « 6.2 »…). */
function labels(statement: string): string[] {
  const out: string[] = [];
  for (const m of statement.matchAll(SUBQ)) {
    const l = `${m[1]}.${m[2]}`;
    if (!out.includes(l)) out.push(l);
  }
  return out;
}

/** Table ancienne étiquette → `N.k` pour l'exercice n° `n`. Vide si tout est déjà juste. */
export function subquestionMap(statement: string, n: number): Map<string, string> {
  const map = new Map(labels(statement ?? "").map((l, k) => [l, `${n}.${k + 1}`] as const));
  return [...map].every(([from, to]) => from === to) ? new Map() : map;
}

function rewrite(text: string, map: Map<string, string>): string {
  if (!text || !map.size) return text;
  const alt = [...map.keys()].sort((a, b) => b.length - a.length).map(escape).join("|");
  // 1) les en-têtes \subq{…} (espaces tolérés dans l'étiquette du modèle)
  let t = text.replace(SUBQ, (m, a: string, b: string) => {
    const to = map.get(`${a}.${b}`);
    return to ? String.raw`\subq{${to}}` : m;
  });
  // 2) les citations, en une passe (une étiquette déjà réécrite n'est jamais relue)
  const cite = new RegExp(
    String.raw`(\\textbf\{\s*|\\paragraph\{\s*|\\emph\{\s*|^[ \t]*(?:\\item(?:\[[^\]]*\])?\s*|\\noindent\s*)?|\b(?:Q|[Qq]uestion|[Ss]ous-question|[Pp]artie|[Ss]ubquestion|[Pp]art)\s*\.?\s*)(${alt})(?![\d])` +
      String.raw`|\((${alt})\)`,
    "gm",
  );
  t = t.replace(cite, (m, pre: string | undefined, label: string | undefined, paren: string | undefined) => {
    if (paren !== undefined) return `(${map.get(paren) ?? paren})`;
    return `${pre ?? ""}${map.get(label ?? "") ?? label}`;
  });
  return t;
}

/** Énoncé et corrigé d'un exercice, sous-questions renumérotées pour sa place `n` dans l'examen. */
export function numberSubquestions<Q extends { statement_tex: string; solution_tex: string }>(q: Q, n: number): Q {
  const map = subquestionMap(q.statement_tex, n);
  if (!map.size) return q;
  return { ...q, statement_tex: rewrite(q.statement_tex, map), solution_tex: rewrite(q.solution_tex, map) };
}
