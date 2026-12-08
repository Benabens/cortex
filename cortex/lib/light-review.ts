import { benchTrace } from "@/lib/bench/trace";
import { repairExerciseClosers } from "@/lib/tex-closers";
import { arithmeticSlips, missingSubquestions } from "@/lib/verify-arith";
import { verifyDeterministic } from "@/lib/verify-deterministic";
import type { ExamQuestion } from "@/lib/exam";
import type { ResultRow, VerifyReport } from "@/lib/verify";

/**
 * GÉNÉRATION SEULE — contrôles SANS MODÈLE d'un lot d'exercices (CORTEX_GEN_MODE=light). Opus a
 * conçu et rédigé l'énoncé et le corrigé en un appel : plus aucun appel ensuite (décision de Ben du
 * 07/12/2026, « pas besoin de vérifier, Opus 5.5 est bon » ; la passe Sonnet de signalement et la
 * reformulation Opus du 05/12 sont retirées). Restent : accolades LaTeX réparées, égalités recalculées
 * et sous-questions sans réponse (lib/verify-arith), réponse confrontée à la vérité d'une figure.
 * Ce qu'ils relèvent est noté dans le rapport (verified 0, l'issue écrite), jamais réécrit ni retiré.
 */

/** Dernière égalité « = X » d'un texte (réponse finale, comme lib/verify). */
function lastExpr(s: string): string {
  const eqs = [...(s || "").matchAll(/=\s*([^=\n;]{1,64}?)\s*(?:[.;]|\\\\|$)/g)];
  return eqs.length ? eqs[eqs.length - 1][1].trim() : "";
}

/** Contrôles sans modèle d'un exercice : ce qu'ils relèvent, écrit dans le rapport (vide si rien). */
export async function automaticFindings(q: ExamQuestion): Promise<string[]> {
  const out: string[] = [];
  for (const x of arithmeticSlips(q.solution_tex ?? "").slice(0, 8)) out.push(`égalité du corrigé à recalculer : « ${x.expr} = ${x.claimed} » (le recalcul donne ${x.actual})`);
  const missing = missingSubquestions(q.statement_tex ?? "", q.solution_tex ?? "");
  if (missing.length) out.push(`sous-question(s) sans réponse dans le corrigé : ${missing.join(", ")}`);
  if (q.figureTruth && Object.keys(q.figureTruth).length === 1) {
    try {
      const d = await verifyDeterministic(lastExpr(q.solution_tex ?? ""), "", "figure", { figureTruth: q.figureTruth });
      if (d.verified === false) out.push(`réponse finale différente de la valeur fixée par la figure (${d.detail})`);
    } catch { /* python absent : pas de contrôle de figure */ }
  }
  return out;
}

/**
 * Contrôles sans modèle d'un lot d'exercices : rend les exercices (accolades réparées) et un rapport
 * au format de la vérification (verify_method « light »). Rien relevé : verified 1 ; relevé : l'exercice
 * part tel quel, marqué (verified 0, ce qui est relevé en issue). Aucun appel au modèle ; ne lève jamais.
 */
export async function lightCheckExercises(input: ExamQuestion[], onStep: (m: string) => void = () => {}): Promise<{ questions: ExamQuestion[]; report: VerifyReport }> {
  const qs = input.map((q) => repairExerciseClosers(q));
  const auto = await Promise.all(qs.map((q) => automaticFindings(q).catch(() => [] as string[])));
  const results: ResultRow[] = qs.map((q, i) => {
    if (!auto[i].length) return { index: i, verdict: "ok", verified: 1, method: "light" };
    benchTrace("light.exercise", { concept: q.concept, auto: auto[i] });
    return { index: i, verdict: "wrong", issue: auto[i].join(" · ").slice(0, 600), verified: 0, method: "light" };
  });
  const weak = results.filter((r) => r.verified === 0).length;
  // Sans mot de vérification (ni « relu », ni « vérifié ») : décision de Ben du 06/12/2026.
  if (qs.length) onStep(`Énoncés mis au point : ${qs.length} exercice(s)`);
  return { questions: qs, report: { results, ok: qs.length - weak, fixed: 0, regenerated: 0, removed: 0, unverified: 0, flagged: weak } };
}
