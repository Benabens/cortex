import { slugify } from "@/lib/course-create";
import { figureSpecPromptBlock, type FigureElement, type FigureSpec } from "@/lib/figure-gen";
import { renderFigureSvg } from "@/lib/figure-svg";
import { completeJson } from "@/lib/llm";
import { LlmError } from "@/lib/llm/types";
import { DATA_RULE, dataBlock } from "@/lib/prompt-safety";
import { exerciseForServer, guardText, type SheetRef } from "./exercises";

/**
 * LES SCHÉMAS (B17) — un schéma SVG d'un exercice de feuille ou d'une notion, par le contrat de figures
 * du moteur (lib/figure-gen : FIGURE SPEC JSON), rendu en SVG sans exécuter de code (lib/figure-svg) : la
 * prod n'a pas de bac à sable noyau, le rendu matplotlib y est désactivé.
 *
 * Le modèle ne voit que l'énoncé (jamais le corrigé). Tout le texte de la spec (titre, axes, étiquettes,
 * annotations) est filtré contre le corrigé officiel avant le rendu : un schéma ne porte pas la réponse
 * (D7). Une spec inutilisable ou un rendu qui échoue est une sortie inutilisable du modèle (BAD_OUTPUT) :
 * l'aide est rendue (lib/billing/reserve).
 */

export type Figure = { svg: string; title: string; file: string; sheet: SheetRef | null; exercise: number | null; withheld_labels: number };

const MAX_SVG_CHARS = 36_000;
const FIG_SCHEMA = { type: "object", properties: { spec: { type: "object" } }, required: ["spec"], additionalProperties: false } as const;

/** Retire de la spec tout texte qui reprend le corrigé (titre, axes, étiquettes, annotations). */
function guardSpec(spec: FigureSpec, solution: string | null, statement: string): { spec: FigureSpec; removed: number } {
  let removed = 0;
  const clean = (s: string | undefined) => {
    if (!s) return s;
    const g = guardText(s, solution, statement);
    if (g.removed) removed++;
    return g.text.trim() || undefined;
  };
  const elements = spec.elements.flatMap((e): FigureElement[] => {
    if (e.type === "annotate") { const text = clean(e.text); return text ? [{ ...e, text }] : []; }
    if (e.type === "bars") return [{ ...e, labels: e.labels.map((l) => clean(l) ?? "") }];
    return "label" in e && e.label ? [{ ...e, label: clean(e.label) } as FigureElement] : [e];
  });
  return { spec: { ...spec, title: clean(spec.title), xlabel: clean(spec.xlabel), ylabel: clean(spec.ylabel), elements, truth: undefined }, removed };
}

/**
 * Le schéma d'un exercice (`sheetRef` + `n`) ou d'une notion (`notion`), sous une aide réservée
 * (lib/mcp/assist runAssist). Lève LlmError BAD_OUTPUT si rien n'est rendable.
 */
export async function figureFor(target: { sheetRef: string; n: number } | { notion: string }): Promise<Figure> {
  const ex = "sheetRef" in target ? await exerciseForServer(target.sheetRef, target.n) : null;
  const subject = ex ? ex.statement : (target as { notion: string }).notion;
  const r = await completeJson<{ spec?: FigureSpec }>(
    {
      prompt: [
        `Tu dessines UN schéma qui aide un étudiant à comprendre ${ex ? "cet exercice avant de le résoudre" : "cette notion du cours"}.`,
        `Il montre la situation (données, objets, allure des courbes), JAMAIS la réponse : aucune valeur calculée, aucun résultat annoté.`,
        `Au plus 30 points par groupe, des étiquettes courtes.`,
        figureSpecPromptBlock(),
        DATA_RULE,
        dataBlock(ex ? "ÉNONCÉ" : "NOTION", [{ src: ex ? `${ex.sheet.title}, ex. ${ex.n}` : "notion", text: subject }]),
        `Réponds UNIQUEMENT avec un objet JSON {"spec": <FIGURE SPEC>}.`,
      ].join("\n"),
      model: "sonnet", effort: "low", maxTokens: 3000, timeoutMs: 45_000, json: { schema: FIG_SCHEMA },
    },
    { check: (v) => (v?.spec?.kind === "plot" && Array.isArray(v.spec.elements) && v.spec.elements.length ? null : "spec.kind = \"plot\" et spec.elements (non vide) sont requis") },
  );
  const guarded = guardSpec(r.spec!, ex?.solution ?? null, ex?.statement ?? "");
  const out = renderFigureSvg(guarded.spec);
  if (!out.ok) throw new LlmError(`Schéma non rendu : ${out.reason}`, "BAD_OUTPUT");
  if (out.svg.length > MAX_SVG_CHARS) throw new LlmError("Schéma trop lourd (trop de points)", "BAD_OUTPUT");
  const title = guarded.spec.title || (ex ? `${ex.sheet.title} ex. ${ex.n}` : subject.slice(0, 60));
  const file = `fiches/schema-${slugify(ex ? `${ex.sheet.title}-ex${ex.n}` : subject.slice(0, 40)) || "notion"}.svg`;
  return { svg: out.svg, title, file, sheet: ex?.sheet ?? null, exercise: ex?.n ?? null, withheld_labels: guarded.removed };
}
