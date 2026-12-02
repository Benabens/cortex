import { getCourse } from "@/lib/courses";
import { slugify } from "@/lib/course-create";
import { courseLanguage } from "@/lib/exam-format";
import { completeJson } from "@/lib/llm";
import { languageName } from "@/lib/profiles/generic-directives";
import { DATA_RULE, dataBlock } from "@/lib/prompt-safety";
import { rankedHits } from "@/lib/search";
import { FORMULA_RULE } from "@/lib/tex-rich";
import type { Verdict } from "./compare";
import { guardText, sheetForServer, type SheetRef } from "./exercises";
import { cortexFooter, stampGenerated, writeGenerated } from "./generated-note";
import { today } from "./note-format";
import { compareWithPrevious } from "./previous";

/**
 * LE PRÉPARATEUR (B16) — la fiche de préparation d'une feuille d'exercices, écrite dans la copie des
 * notes (`series/<feuille>-preparation.md`, note de Cortex à rapatrier, jamais par-dessus une fiche
 * retouchée : lib/method/generated-note) par le job « series »
 * (scripts/run-job.ts). Pour chaque exercice : le cours nécessaire (passages du cours trouvés par la
 * recherche, déterministe), la méthode attendue SANS les résultats, les pièges, un schéma proposé ; en
 * tête, ce qui change par rapport à l'an dernier (lib/method/previous, déterministe).
 *
 * Un seul appel de modèle pour la feuille, sous la preuve de paiement du job. Le corrigé officiel entre
 * dans le prompt (pour viser juste), jamais dans la fiche : chaque texte du modèle passe par `guardText`.
 */

type Lang = "fr" | "en";
type Prep = { n: number; notions: string[]; method: string; traps: string[]; figure: string };
const PREP_SCHEMA = {
  type: "object",
  properties: {
    exercises: {
      type: "array",
      items: {
        type: "object",
        properties: { n: { type: "integer" }, notions: { type: "array", items: { type: "string" } }, method: { type: "string" }, traps: { type: "array", items: { type: "string" } }, figure: { type: "string" } },
        required: ["n", "notions", "method", "traps", "figure"],
        additionalProperties: false,
      },
    },
  },
  required: ["exercises"],
  additionalProperties: false,
} as const;
/** Types de documents de cours (lib/import-folder, lib/search) : le cours nécessaire en vient, jamais d'une feuille ni d'une annale. */
const LECTURE_TYPES: ReadonlySet<string> = new Set(["course_pdf", "course", "cours", "note", "review", "cheatsheet", "site"]);

const T = {
  fr: {
    title: "Préparation", vsLast: "Par rapport à l'an dernier", ex: "Exercice", course: "Cours nécessaire", method: "Méthode attendue",
    traps: "Pièges", figure: "Schéma proposé", none: "—",
    verdict: (v: Verdict, n: number, nums: string) => v === "identical" ? "Identique à la version précédente : les corrigés de l'an dernier s'appliquent tels quels."
      : v === "edited" ? `Retouchée : ${n} différence(s)${nums ? `, nombres changés ${nums}` : ""}. Refaire les calculs, la méthode ne change pas.`
      : "Nouvelle : aucune version précédente proche parmi les feuilles du cours.",
    footer: "Méthode sans résultats : les valeurs se trouvent en faisant l'exercice.",
  },
  en: {
    title: "Preparation", vsLast: "Compared with last year", ex: "Exercise", course: "Course material needed", method: "Expected method",
    traps: "Traps", figure: "Suggested diagram", none: "—",
    verdict: (v: Verdict, n: number, nums: string) => v === "identical" ? "Same as the previous version: last year's solutions apply as they are."
      : v === "edited" ? `Edited: ${n} difference(s)${nums ? `, changed numbers ${nums}` : ""}. Redo the computations, the method does not change.`
      : "New: no close previous version among the course's sheets.",
    footer: "Method without results: the values come from doing the exercise.",
  },
};

export const seriesPrepPath = (sheet: SheetRef) => `series/${slugify(sheet.title.replace(/\.[a-z0-9]{2,4}$/i, "")) || `feuille-${sheet.id}`}-preparation.md`;

/** Les passages du cours les plus proches d'un énoncé : « titre (ancre) », trois au plus, sans feuilles ni annales. */
async function courseSections(statement: string): Promise<string[]> {
  const hits = await rankedHits(statement.slice(0, 300), 12, "or").catch(() => []);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const h of hits) {
    if (!LECTURE_TYPES.has(h.sourceType)) continue;
    const label = `${h.sourceTitle}${h.anchor ? ` (${h.anchor})` : ""}`;
    if (seen.has(label)) continue;
    seen.add(label);
    out.push(label);
    if (out.length === 3) break;
  }
  return out;
}

/**
 * Écrit la fiche de préparation de la feuille `sheetId` dans le cours COURANT. Rend le chemin de la fiche
 * de Cortex (à côté, ou datée, si l'étudiant a retouché la sienne : toujours livrée). Appelé par le worker
 * (preuve de paiement du job) ; `onStep` suit la progression.
 */
export async function prepareSeries(courseId: string, sheetId: number, onStep: (s: string, pct: number) => Promise<void> = async () => {}, day = today()): Promise<string> {
  const { sheet, parts } = await sheetForServer(sheetId);
  const lang: Lang = (await courseLanguage()) === "fr" ? "fr" : "en";
  const t = T[lang];
  await onStep("comparaison avec l'an dernier", 10);
  const diff = await compareWithPrevious(String(sheet.id)).catch(() => null);
  await onStep("passages du cours", 20);
  const sections = new Map<number, string[]>();
  for (const p of parts) sections.set(p.n, await courseSections(p.statement));
  await onStep("méthode et pièges", 35);
  const prompt = [
    `Tu prépares un étudiant à une feuille d'exercices AVANT qu'il la fasse. Pour chaque exercice : les notions du cours à revoir, la méthode attendue (l'enchaînement des étapes, nommées, sans en faire aucune), les pièges classiques, et un schéma utile à tracer (vide s'il n'y en a pas).`,
    `INTERDIT : tout résultat, valeur calculée, réponse finale ou étape recopiée du corrigé. Le corrigé officiel, quand il est fourni, sert seulement à viser la bonne méthode.`,
    FORMULA_RULE,
    `LANGUE : ${languageName(lang)[1]}.`,
    DATA_RULE,
    ...parts.map((p) => [
      dataBlock(`ÉNONCÉ — exercice ${p.n}`, [{ src: `${sheet.title}, ex. ${p.n}`, text: p.statement }]),
      p.solution ? dataBlock(`CORRIGÉ OFFICIEL — exercice ${p.n} (à ne jamais recopier)`, [{ src: "corrigé", text: p.solution }]) : "",
    ].filter(Boolean).join("\n")),
    `Réponds UNIQUEMENT avec un objet JSON {"exercises":[{"n","notions","method","traps","figure"}]}, un élément par exercice (${parts.map((p) => p.n).join(", ")}).`,
  ].join("\n");
  const r = await completeJson<{ exercises?: Prep[] }>(
    { prompt, model: "sonnet", effort: "medium", maxTokens: 8000, timeoutMs: 240_000, json: { schema: PREP_SCHEMA } },
    { check: (v) => (Array.isArray(v?.exercises) && v.exercises.length ? null : "exercises (un élément par exercice) est requis") },
  );
  await onStep("écriture de la fiche", 85);
  const byN = new Map((r.exercises ?? []).map((e) => [Number(e.n), e]));
  const matiere = (() => { const c = getCourse(courseId); return c.examCode || c.name || c.id; })();
  const outLines = [`# ${t.title} — ${sheet.title}`, ""];
  if (diff) {
    const nums = diff.differences.flatMap((d) => d.numbers).slice(0, 8).join(", ");
    outLines.push(`## ${t.vsLast}`, "", t.verdict(diff.verdict, diff.differences_total, nums), "");
  }
  for (const p of parts) {
    const e = byN.get(p.n);
    const clean = (s: string) => guardText(String(s ?? "").trim(), p.guardAgainst, p.statement).text.trim();
    const list = (xs: unknown) => (Array.isArray(xs) ? xs : []).map((x) => clean(String(x))).filter(Boolean);
    const notions = [...(sections.get(p.n) ?? []), ...list(e?.notions)];
    outLines.push(`## ${t.ex} ${p.n}${p.label && !/^\S+\s*\d+$/.test(p.label) ? ` — ${p.label.replace(/^\S+\s*\d+\s*[:.)-]?\s*/, "").slice(0, 80)}` : ""}`, "");
    outLines.push(`- **${t.course}** : ${notions.join(" · ") || t.none}`);
    outLines.push(`- **${t.method}** : ${clean(e?.method ?? "") || t.none}`);
    const traps = list(e?.traps);
    outLines.push(`- **${t.traps}** : ${traps.join(" ; ") || t.none}`);
    const fig = clean(e?.figure ?? "");
    if (fig) outLines.push(`- **${t.figure}** : ${fig}`);
    outLines.push("");
  }
  outLines.push(cortexFooter(lang, day, t.footer));
  const text = stampGenerated([`matiere: ${matiere}`, "type: preparation", "semaine: -", `maj: ${day}`], outLines.join("\n"));
  return (await writeGenerated(seriesPrepPath(sheet), text)).path;
}
