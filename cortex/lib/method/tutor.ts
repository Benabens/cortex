import { completeJson } from "@/lib/llm";
import { courseLanguage } from "@/lib/exam-format";
import { languageName } from "@/lib/profiles/generic-directives";
import { DATA_RULE, dataBlock } from "@/lib/prompt-safety";
import { FORMULA_RULE } from "@/lib/tex-rich";
import { exerciseForServer, guardText, recordAttempt, type SheetRef } from "./exercises";

/**
 * LE TUTEUR (B15) — ce qui demande le corrigé officiel, côté serveur : un indice gradué et l'entrée du
 * journal d'erreurs. Le corrigé entre dans le prompt (le modèle doit savoir où mène l'exercice), jamais
 * dans une sortie : tout texte rendu passe par `guardText` (lib/method/exercises), qui retire les lignes
 * qui le reprennent. La consigne au modèle n'est qu'une première barrière.
 */

export type HintLevel = 1 | 2 | 3;
export type Hint = { sheet: SheetRef; n: number; level: HintLevel; hint: string; withheld_lines: number; attempt_recorded: boolean };

const LEVEL: Record<HintLevel, string> = {
  1: "NIVEAU 1, un indice : une ou deux phrases qui orientent vers l'idée clé (la notion, l'objet à regarder), sans méthode détaillée ni calcul.",
  2: "NIVEAU 2, la méthode : la notion ou le théorème du cours à appliquer et l'enchaînement des étapes, nommées, sans en faire aucune.",
  3: "NIVEAU 3, le schéma : le squelette de la résolution, étape par étape, avec des symboles à la place des valeurs ; ni valeur calculée, ni résultat final.",
};
const HINT_SCHEMA = { type: "object", properties: { hint: { type: "string" } }, required: ["hint"], additionalProperties: false } as const;
const MAX_HINT_CHARS = 2500;
const MAX_ATTEMPT_CHARS = 4000;

/**
 * Indice de niveau `level` pour l'exercice `n` de la feuille `sheetRef`, appelé sous une aide réservée
 * (lib/mcp/assist runAssist). `attempt` : le travail de l'étudiant, enregistré comme tentative AVANT
 * l'appel (il ouvre reveal_solution) et donné au modèle pour viser son blocage.
 */
export async function hintFor(sheetRef: string, n: number, level: HintLevel, attempt?: string): Promise<Hint> {
  const ex = await exerciseForServer(sheetRef, n);
  const work = attempt?.trim().slice(0, MAX_ATTEMPT_CHARS) || "";
  if (work) await recordAttempt(ex.sheet.id, n, { kind: "attempt", answer: work });
  const language = await courseLanguage();
  const prompt = [
    `Tu es le tuteur d'un étudiant sur un exercice de série. Tu ne donnes JAMAIS la réponse : ni résultat, ni valeur finale, ni étape du corrigé recopiée.`,
    LEVEL[level],
    ex.solution
      ? `Le corrigé officiel est fourni pour que tu saches où mène l'exercice ; il ne doit pas apparaître dans ta réponse, même reformulé avec ses valeurs.`
      : `Aucun corrigé officiel : résous l'exercice pour toi, sans rien en montrer.`,
    work ? `L'étudiant a commencé (son travail est fourni) : vise ce qui le bloque, sans corriger à sa place.` : "",
    FORMULA_RULE,
    `LANGUE : ${languageName(language)[1]}, sauf si le travail de l'étudiant est écrit dans une autre langue.`,
    DATA_RULE,
    dataBlock("ÉNONCÉ DE L'EXERCICE", [{ src: `${ex.sheet.title}, ex. ${n}`, text: ex.statement }]),
    ex.solution ? dataBlock("CORRIGÉ OFFICIEL (à ne jamais montrer)", [{ src: "corrigé", text: ex.solution }]) : "",
    work ? dataBlock("TRAVAIL DE L'ÉTUDIANT", [{ src: "étudiant", text: work }]) : "",
    `Réponds UNIQUEMENT avec un objet JSON {"hint": "..."}.`,
  ].filter(Boolean).join("\n");
  const r = await completeJson<{ hint?: unknown }>(
    { prompt, model: "sonnet", effort: "low", maxTokens: 2000, timeoutMs: 45_000, json: { schema: HINT_SCHEMA } },
    { check: (v) => (typeof v?.hint === "string" && v.hint.trim() ? null : "hint (texte non vide) est requis") },
  );
  const guarded = guardText(String(r.hint).trim().slice(0, MAX_HINT_CHARS), ex.solution, ex.statement);
  return { sheet: ex.sheet, n, level, hint: guarded.text.trim(), withheld_lines: guarded.removed, attempt_recorded: !!work };
}

/**
 * Entrée prête pour `notes/journal-erreurs.md` (✗ écrit · ✓ attendu · règle), sans langue imposée.
 * `expected` absent (corrigé pas encore révélé) : l'attendu renvoie à reveal_solution.
 */
export function journalEntry(e: { day: string; sheet: SheetRef; n: number; wrote: string; expected?: string | null; rule: string }): string {
  const one = (s: string, max: number) => s.replace(/\s+/g, " ").trim().slice(0, max);
  const expected = e.expected?.trim() ? one(e.expected, 300) : "(reveal_solution)";
  return `- ${e.day} · ${one(e.sheet.title, 80)}, ex. ${e.n} — ✗ ${one(e.wrote, 300) || "?"} · ✓ ${expected} · ⇒ ${one(e.rule, 300) || "?"} (×1)`;
}
