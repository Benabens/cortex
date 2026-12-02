import { completeJson } from "@/lib/llm";
import { courseLanguage } from "@/lib/exam-format";
import { languageName } from "@/lib/profiles/generic-directives";
import { DATA_RULE, dataBlock } from "@/lib/prompt-safety";
import { FORMULA_RULE } from "@/lib/tex-rich";
import { exerciseForServer, guardText, recordAttempt, type SheetRef } from "./exercises";

/**
 * LE TUTEUR (B15) — un indice gradué écrit côté serveur. Le modèle reçoit le corrigé officiel (pour savoir
 * où mène l'exercice) et écrit en plus, dans `answer`, son propre résultat final : ce champ ne sort jamais.
 * L'indice rendu passe par `guardText` contre le corrigé et contre cette réponse (lib/method/exercises) :
 * sans corrigé officiel, la garantie tient encore. La consigne au modèle n'est qu'une première barrière.
 */

export type HintLevel = 1 | 2 | 3;
export type Hint = { sheet: SheetRef; n: number; level: HintLevel; hint: string; withheld_lines: number; attempt_recorded: boolean };

const LEVEL: Record<HintLevel, string> = {
  1: "NIVEAU 1, un indice : une ou deux phrases qui orientent vers l'idée clé (la notion, l'objet à regarder), sans méthode détaillée ni calcul.",
  2: "NIVEAU 2, la méthode : la notion ou le théorème du cours à appliquer et l'enchaînement des étapes, nommées, sans en faire aucune.",
  3: "NIVEAU 3, le schéma de résolution : le squelette, étape par étape, avec des symboles à la place des valeurs ; ni valeur calculée, ni résultat final.",
};
const HINT_SCHEMA = {
  type: "object",
  properties: { hint: { type: "string" }, answer: { type: "string" } },
  required: ["hint", "answer"],
  additionalProperties: false,
} as const;
const MAX_HINT_CHARS = 2500;
const MAX_ATTEMPT_CHARS = 4000;

/**
 * Indice de niveau `level` pour l'exercice `n` de la feuille `sheetRef`, appelé sous une aide réservée
 * (lib/mcp/assist runAssist). `attempt` : le travail de l'étudiant, donné au modèle pour viser son blocage,
 * et noté comme tentative une fois l'indice écrit (il ouvre alors reveal_solution).
 */
export async function hintFor(sheetRef: string | number, n: number, level: HintLevel, attempt?: string): Promise<Hint> {
  const ex = await exerciseForServer(sheetRef, n);
  const work = attempt?.trim().slice(0, MAX_ATTEMPT_CHARS) || "";
  const official = ex.solution ?? ex.guardAgainst;
  const language = await courseLanguage();
  const prompt = [
    `Tu es le tuteur d'un étudiant sur un exercice de série. Tu ne donnes JAMAIS la réponse : ni résultat, ni valeur finale, ni étape du corrigé recopiée.`,
    LEVEL[level],
    official
      ? `Le corrigé officiel${ex.solution ? "" : " de la feuille (trouve la partie de cet exercice)"} est fourni pour que tu saches où mène l'exercice ; il ne doit pas apparaître dans ton indice, même reformulé avec ses valeurs.`
      : `Aucun corrigé officiel : résous l'exercice pour toi, sans rien en montrer dans l'indice.`,
    `Écris dans "answer" le résultat final de l'exercice (valeurs, formules) : ce champ n'est jamais montré à l'étudiant, il sert à vérifier que ton indice ne le contient pas.`,
    work ? `L'étudiant a commencé (son travail est fourni) : vise ce qui le bloque, sans corriger à sa place.` : "",
    FORMULA_RULE,
    `LANGUE : ${languageName(language)[1]}, sauf si le travail de l'étudiant est écrit dans une autre langue.`,
    DATA_RULE,
    dataBlock("ÉNONCÉ DE L'EXERCICE", [{ src: `${ex.sheet.title}, ex. ${n}`, text: ex.statement }]),
    official ? dataBlock("CORRIGÉ OFFICIEL (à ne jamais montrer)", [{ src: "corrigé", text: official }]) : "",
    work ? dataBlock("TRAVAIL DE L'ÉTUDIANT", [{ src: "étudiant", text: work }]) : "",
    `Réponds UNIQUEMENT avec un objet JSON {"hint": "...", "answer": "..."}.`,
  ].filter(Boolean).join("\n");
  const r = await completeJson<{ hint?: unknown; answer?: unknown }>(
    { prompt, model: "sonnet", effort: "low", maxTokens: 2000, timeoutMs: 45_000, json: { schema: HINT_SCHEMA } },
    { check: (v) => (typeof v?.hint === "string" && v.hint.trim() ? null : "hint (texte non vide) est requis") },
  );
  const against = [official, typeof r.answer === "string" ? r.answer : ""].filter(Boolean).join("\n");
  const guarded = guardText(String(r.hint).trim().slice(0, MAX_HINT_CHARS), against || null, ex.statement);
  if (work) await recordAttempt(ex.sheet.id, n, { kind: "attempt", answer: work });
  return { sheet: ex.sheet, n, level, hint: guarded.text.trim(), withheld_lines: guarded.removed, attempt_recorded: !!work };
}
