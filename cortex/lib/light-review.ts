import { completeJson } from "@/lib/llm";
import { reportDegraded } from "@/lib/failure-report";
import { benchTrace } from "@/lib/bench/trace";
import { repairExerciseClosers, repairMarkdownClosers } from "@/lib/tex-closers";
import { arithmeticSlips, missingSubquestions, subquestionLabels } from "@/lib/verify-arith";
import { verifyDeterministic } from "@/lib/verify-deterministic";
import type { ExamQuestion } from "@/lib/exam";
import type { ResultRow, VerifyReport } from "@/lib/verify";

/**
 * GÉNÉRATION SEULE — passe légère d'un lot d'exercices (CORTEX_GEN_MODE=light, décision de Ben du
 * 05/12/2026). Opus a rédigé l'énoncé et le corrigé : on ne les re-résout pas. Trois temps :
 *  1. contrôles sans modèle : accolades LaTeX réparées, égalités recalculées et sous-questions sans
 *     réponse (lib/verify-arith), réponse confrontée à la vérité d'une figure ;
 *  2. UN appel léger (Sonnet, effort low) pour tout le lot : une hypothèse manquante ou une lecture
 *     alternative donne-t-elle une 2e réponse défendable ? oui/non + l'hypothèse en une phrase ;
 *  3. si un exercice est signalé (ou relevé au 1) : UN appel Opus (effort medium) pour tout le lot,
 *     qui écrit l'hypothèse dans l'énoncé et n'ajuste le corrigé que si elle change la réponse.
 * Jamais de retrait, de régénération ni de deuxième passe. Une réécriture qui perd une sous-question
 * ou laisse une sous-question sans réponse n'est pas gardée : l'exercice part tel qu'Opus l'a écrit.
 */

const AMBIGUITY_SCHEMA = {
  type: "object",
  properties: {
    results: {
      type: "array",
      items: {
        type: "object",
        properties: {
          index: { type: "integer" },
          ambiguous: { type: "boolean", description: "true si une hypothèse manquante ou une autre lecture de l'énoncé donne une 2e réponse défendable à une sous-question." },
          hypothesis: { type: "string", description: "L'hypothèse à ajouter à l'énoncé pour qu'il n'admette que la réponse du corrigé, en une phrase. Vide si ambiguous=false." },
        },
        required: ["index", "ambiguous", "hypothesis"],
        additionalProperties: false,
      },
    },
  },
  required: ["results"],
  additionalProperties: false,
} as const;

const FIX_SCHEMA = {
  type: "object",
  properties: {
    fixes: {
      type: "array",
      items: {
        type: "object",
        properties: {
          index: { type: "integer" },
          statement_tex: { type: "string", description: "L'énoncé LaTeX COMPLET, identique sauf l'hypothèse écrite (mêmes \\subq, mêmes points)." },
          answer_changed: { type: "boolean", description: "true seulement si l'hypothèse écrite change une réponse du corrigé." },
          solution_tex: { type: "string", description: "Si answer_changed ou si une égalité du corrigé était vraiment fausse : le corrigé LaTeX COMPLET, toutes les sous-questions. Sinon vide." },
        },
        required: ["index", "statement_tex", "answer_changed", "solution_tex"],
        additionalProperties: false,
      },
    },
  },
  required: ["fixes"],
  additionalProperties: false,
} as const;

/** Bilan de la passe légère d'un lot (journal du job, banc). */
export type LightStats = { checked: number; flagged: number; fixed: number; reviewFailed: boolean };

type Finding = { ambiguous: boolean; hypothesis: string; auto: string[] };

/** Dernière égalité « = X » d'un texte (réponse finale, comme lib/verify). */
function lastExpr(s: string): string {
  const eqs = [...(s || "").matchAll(/=\s*([^=\n;]{1,64}?)\s*(?:[.;]|\\\\|$)/g)];
  return eqs.length ? eqs[eqs.length - 1][1].trim() : "";
}

/** Contrôles sans modèle d'un exercice : ce qu'ils relèvent, écrit pour la réécriture (vide si rien). */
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

/** Appel léger du lot : un drapeau d'ambiguïté par exercice. Null si l'appel échoue. */
async function lightAmbiguityPass(qs: ExamQuestion[]): Promise<Map<number, { ambiguous: boolean; hypothesis: string }> | null> {
  const body = qs.map((q, i) => [
    `EXERCICE ${i} — ${q.concept ?? ""}`,
    `ÉNONCÉ :`, q.statement_tex ?? "",
    `CORRIGÉ DE L'AUTEUR :`, q.solution_tex ?? "",
  ].join("\n")).join("\n\n");
  try {
    const r = await completeJson<{ results: { index: number; ambiguous: boolean; hypothesis?: string }[] }>({
      model: "sonnet", effort: "low", timeoutMs: 240_000, maxTokens: 4000, json: { schema: AMBIGUITY_SCHEMA },
      system: [
        `Relecture RAPIDE d'énoncés d'examen avant leur envoi. Pour CHAQUE exercice, une seule question : une hypothèse manquante ou une lecture alternative de l'énoncé donne-t-elle une 2e réponse défendable à une sous-question ?`,
        `Ne résous pas l'exercice, ne refais aucun calcul, ne juge ni la difficulté ni le style : le corrigé de l'auteur est supposé juste sous SA lecture.`,
        `ambiguous = true seulement si un étudiant compétent, avec l'énoncé SEUL, pourrait défendre une autre réponse que celle du corrigé : paramètre non donné (taille, délai, état initial, contenu d'une table), convention non nommée (unités, arrondi, départage, ordre), comportement laissé ouvert (un appel qui peut rendre moins que demandé, un ordonnancement non spécifié), terme qui a deux sens dans la matière. Un détail pédant qui ne change aucune réponse n'en est pas un.`,
        `hypothesis : la phrase à ajouter à l'énoncé pour qu'il n'admette que la réponse du corrigé. Vide si ambiguous = false.`,
        `Réponds UNIQUEMENT avec l'objet JSON {"results": [{"index": 0, "ambiguous": false, "hypothesis": ""}]}, une entrée par exercice.`,
      ].join("\n"),
      prompt: body,
    }, { check: (v) => (Array.isArray(v?.results) ? null : "le champ « results » (tableau) manque") });
    const out = new Map<number, { ambiguous: boolean; hypothesis: string }>();
    for (const x of r.results) {
      if (!Number.isInteger(x?.index) || x.index < 0 || x.index >= qs.length) continue;
      const hypothesis = typeof x.hypothesis === "string" ? x.hypothesis.trim() : "";
      out.set(x.index, { ambiguous: x.ambiguous === true && hypothesis.length > 0, hypothesis });
    }
    return out;
  } catch (e) {
    reportDegraded("light_review", e);
    return null;
  }
}

/**
 * Appel Opus du lot : l'hypothèse écrite dans chaque énoncé signalé. Rend les réécritures par index
 * du lot. Les exercices reçus sont numérotés 0..k-1 : avec l'index du lot (« EXERCICE 2 » seul),
 * Opus répondait « index 0 », et la réécriture était perdue (banc du 05/12, QCM ML).
 */
async function lightFixPass(qs: ExamQuestion[], findings: Map<number, Finding>): Promise<Map<number, { statement_tex: string; solution_tex: string; answer_changed: boolean }>> {
  const sent = [...findings.entries()];
  const body = sent.map(([i, f], j) => [
    `EXERCICE ${j} — ${qs[i].concept ?? ""}`,
    `ÉNONCÉ :`, qs[i].statement_tex ?? "",
    `CORRIGÉ :`, qs[i].solution_tex ?? "",
    ...(f.ambiguous ? [`HYPOTHÈSE MANQUANTE SIGNALÉE : ${f.hypothesis}`] : []),
    ...(f.auto.length ? [`CONTRÔLES AUTOMATIQUES (à confirmer, ils peuvent se tromper) :`, ...f.auto.map((a) => `- ${a}`)] : []),
  ].join("\n")).join("\n\n");
  const out = new Map<number, { statement_tex: string; solution_tex: string; answer_changed: boolean }>();
  try {
    const r = await completeJson<{ fixes: { index: number; statement_tex: string; answer_changed: boolean; solution_tex: string }[] }>({
      model: "opus", effort: "medium", timeoutMs: 600_000, maxTokens: 32_000, json: { schema: FIX_SCHEMA },
      system: [
        `Tu es l'auteur de ces exercices d'examen. Une relecture a signalé, pour chacun, une hypothèse manquante (une 2e réponse défendable) ou un point relevé par un contrôle automatique.`,
        `Pour chaque exercice : écris l'hypothèse dans l'énoncé, en une phrase claire, à l'endroit où elle sert ; ne change rien d'autre (mêmes \\subq, mêmes points, mêmes données, même difficulté).`,
        `Ne recalcule pas le corrigé. Si l'hypothèse écrite change une réponse (answer_changed = true), rends le corrigé COMPLET ajusté ; un contrôle automatique d'égalité n'impose une correction que si l'égalité est vraiment fausse. Sinon solution_tex vide.`,
        `Si un signalement est infondé, rends l'énoncé tel quel.`,
        `Réponds UNIQUEMENT avec l'objet JSON {"fixes": [{"index": 0, "statement_tex": "…", "answer_changed": false, "solution_tex": ""}]}, une entrée par exercice reçu.`,
      ].join("\n"),
      prompt: body,
    }, { check: (v) => (Array.isArray(v?.fixes) ? null : "le champ « fixes » (tableau) manque") });
    for (const f of r.fixes) {
      const i = Number.isInteger(f?.index) ? sent[f.index]?.[0] : undefined;
      if (i === undefined || out.has(i)) continue;
      out.set(i, { statement_tex: typeof f.statement_tex === "string" ? f.statement_tex : "", solution_tex: typeof f.solution_tex === "string" ? f.solution_tex : "", answer_changed: f.answer_changed === true });
    }
  } catch (e) {
    reportDegraded("light_fix", e);
  }
  return out;
}

const sameLabels = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * La réécriture d'un exercice, si elle est utilisable : énoncé complet aux mêmes sous-questions, ni
 * tronqué ni gonflé ; corrigé neuf seulement complet. Null sinon (l'original part).
 */
export function acceptFix(q: ExamQuestion, f: { statement_tex: string; solution_tex: string; answer_changed: boolean }): ExamQuestion | null {
  const st = repairMarkdownClosers(f.statement_tex.trim());
  const old = q.statement_tex ?? "";
  if (!st || st.length < old.length * 0.8 || st.length > old.length * 2 + 1500) return null;
  if (!sameLabels(subquestionLabels(st), subquestionLabels(old))) return null;
  const solNew = repairMarkdownClosers(f.solution_tex.trim());
  if (f.answer_changed && !solNew) return null;
  const solution = solNew || q.solution_tex;
  if (solNew && missingSubquestions(st, solNew).length > missingSubquestions(old, q.solution_tex ?? "").length) return null;
  if (st === old.trim() && !solNew) return null;
  return { ...q, statement_tex: st, solution_tex: solution };
}

/**
 * Passe légère d'un lot d'exercices : rend les exercices (réécrits si signalés) et un rapport au
 * format de la vérification (verify_method « light »). Un exercice non signalé, ou signalé puis
 * réécrit, compte comme relu (verified 1) ; signalé sans réécriture utilisable, il part tel quel,
 * marqué (verified 0, l'hypothèse en issue). Passe légère indisponible : non relus (null). Ne lève jamais.
 */
export async function lightReviewExercises(input: ExamQuestion[], onStep: (m: string) => void = () => {}): Promise<{ questions: ExamQuestion[]; report: VerifyReport; stats: LightStats }> {
  const qs = input.map((q) => repairExerciseClosers(q));
  const empty: VerifyReport = { results: [], ok: 0, fixed: 0, regenerated: 0, removed: 0, unverified: 0, flagged: 0 };
  if (!qs.length) return { questions: qs, report: empty, stats: { checked: 0, flagged: 0, fixed: 0, reviewFailed: false } };
  const auto = await Promise.all(qs.map((q) => automaticFindings(q).catch(() => [] as string[])));
  const flags = await lightAmbiguityPass(qs);
  const findings = new Map<number, Finding>();
  qs.forEach((_, i) => {
    const f = flags?.get(i);
    const ambiguous = !!f?.ambiguous;
    if (ambiguous || auto[i].length) findings.set(i, { ambiguous, hypothesis: f?.hypothesis ?? "", auto: auto[i] });
  });
  const fixes = findings.size ? await lightFixPass(qs, findings) : new Map();
  const out = qs.slice();
  const results: ResultRow[] = [];
  let fixed = 0;
  qs.forEach((q, i) => {
    const f = findings.get(i);
    if (!f) {
      results.push({ index: i, verdict: flags ? "ok" : "unverified", verified: flags ? 1 : null, method: "light" });
      return;
    }
    const rewrite = fixes.get(i);
    const done = rewrite ? acceptFix(q, rewrite) : null;
    const issue = [f.ambiguous ? `hypothèse manquante : ${f.hypothesis}` : "", ...f.auto].filter(Boolean).join(" · ").slice(0, 600);
    benchTrace("light.exercise", { concept: q.concept, hypothesis: f.hypothesis, auto: f.auto, fixed: !!done, before: q.statement_tex, after: done?.statement_tex ?? null, solutionChanged: !!done && done.solution_tex !== q.solution_tex });
    if (done) {
      out[i] = done;
      fixed++;
      results.push({ index: i, verdict: "ok", issue: `réécrit · ${issue}`, verified: 1, method: "light" });
    } else {
      results.push({ index: i, verdict: f.ambiguous ? "ambiguous" : "wrong", issue, verified: 0, method: "light" });
    }
  });
  const ok = results.filter((r) => r.verified === 1).length - fixed;
  const unverified = results.filter((r) => r.verified === null).length;
  const weak = results.filter((r) => r.verified === 0).length;
  // Sans mot de vérification (ni « relu », ni « vérifié ») : décision de Ben du 06/12/2026.
  onStep(`Énoncés mis au point : ${qs.length} exercice(s), ${fixed} précisé(s)`);
  return {
    questions: out,
    report: { results, ok, fixed, regenerated: 0, removed: 0, unverified, flagged: weak + unverified },
    stats: { checked: qs.length, flagged: findings.size, fixed, reviewFailed: !flags },
  };
}
