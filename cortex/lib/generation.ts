import { jobSpec, launchGate } from "@/lib/billing/limits";
import { reportFormatRequired } from "@/lib/failure-report";
import { ReservationRefused, activeJob, costForJob, createJobExclusive, startWorker, type JobType } from "@/lib/jobs";
import { log } from "@/lib/metrics";
import { preflightGeneration } from "@/lib/preflight";
import { planMockExam, requestedFormat, resolveExamFormat, targetKind, type ExamFormat, type ExamKind, type MockExamPlan } from "@/lib/exam-format";
import { refusal, refusalFrom, type Refusal } from "@/lib/i18n/user-error";

/**
 * LANCEMENT D'UNE GÉNÉRATION PAR JOB, pour l'utilisateur et le cours COURANTS
 * (contexte installé par l'appelant : route via lib/req, MCP via runWithUser /
 * runWithCourse). Séquence partagée par POST /api/exams/generate et le serveur
 * MCP (les autres routes de génération — qcm, exercices, labs — gardent encore
 * leur propre copie, à rapatrier ici au besoin) :
 *
 *   1. un job actif du même type est RÉUTILISÉ (un seul à la fois, rien n'est débité) ;
 *   2. pré-checks : limites d'usage (lib/billing/limits, le verdict que la
 *      réservation rendra), puis disque, moteur, corpus, LaTeX ;
 *   3. réservation atomique + insertion exclusive (lib/jobs createJobExclusive) ;
 *   4. démarrage du worker détaché.
 *
 * Un refus est une VALEUR (statut HTTP + message pour l'utilisateur), jamais une
 * exception : la route le rend tel quel, le serveur MCP le traduit en erreur d'outil.
 */
export type StartedJob = { ok: true; jobId: number; existing: boolean };
export type StartRefused = { ok: false } & Refusal & { command?: string };

export async function startGenerationJob(type: JobType, target?: string): Promise<StartedJob | StartRefused> {
  return startJob(type, target, async () => {
    // Le paywall précède les contraintes de contenu : à solde nul, toute
    // tentative de génération doit expliquer le coût et proposer l'achat,
    // même si le cours n'est pas encore prêt ou son format encore inconnu.
    const billingIssue = await launchGate(jobSpec(type, costForJob(type, target)));
    if (billingIssue) return { ok: false, ...billingIssue };
    // Un examen blanc suit le format du cours ; inconnu, il n'est jamais inventé (lib/exam-format).
    if (type === "exam") {
      const plan = planMockExam(requestedFormat(await resolveExamFormat(), targetKind(target)), {});
      if (plan.generator === "none") {
        reportFormatRequired("web");
        return { ok: false, ...refusal(409, "course_exam_format_missing") };
      }
    }
    const issue = await preflightGeneration(type, target);
    return issue && { ok: false, ...issue };
  });
}

/**
 * PRÉPARATION D'UN COURS (job « prepare » : ingestion du contenu et des annales →
 * détection du format → plan), partagée par POST /api/prepare et l'outil MCP
 * prepare_course. Même séquence qu'une génération, sans les pré-checks de corpus
 * et de LaTeX (c'est elle qui construit le corpus) : quota du jour et solde, puis
 * la réservation atomique.
 */
export async function startPrepareJob(): Promise<StartedJob | StartRefused> {
  if (process.env.E2E_TEST_AUTH === "1" && process.env.E2E_TEST_RUN === "1") {
    const existing = await activeJob("prepare");
    if (existing) return { ok: true, jobId: existing.id, existing: true };
    const gate = await launchGate(jobSpec("prepare", costForJob("prepare")));
    if (gate) return { ok: false, ...gate };
    const created = await createJobExclusive("prepare");
    const { setJob } = await import("@/lib/jobs");
    await setJob(created.id, { status: "done", progress: 100, currentStep: "Préparation hermétique E2E terminée" });
    return { ok: true, jobId: created.id, existing: created.existing };
  }
  return startJob("prepare", undefined, async () => {
    // La préparation fait de la vision LLM sur les annales (coûteux) → quota + crédits comme toute génération.
    const gate = await launchGate(jobSpec("prepare", costForJob("prepare")));
    return gate && { ok: false, ...gate };
  });
}

/**
 * PRÉPARATION D'UNE FEUILLE (job « series », méthode B16, lib/method/series-prep) : un appel de modèle,
 * aucun PDF ni LaTeX. Limites d'usage et solde, moteur présent ; une préparation de feuille à la fois
 * par cours (la suivante attend la fin de celle-ci).
 */
export async function startSeriesJob(target: string): Promise<StartedJob | StartRefused> {
  return startJob("series", target, async () => {
    const gate = await launchGate(jobSpec("series", costForJob("series", target)));
    if (gate) return { ok: false, ...gate };
    const { llmUnavailableReason } = await import("@/lib/llm");
    const engine = llmUnavailableReason();
    return engine ? { ok: false, ...refusal(503, "llm_engine_unavailable_reason", { reason: engine }) } : null;
  });
}

/** Séquence commune : job actif réutilisé → pré-checks propres au type → réservation + insertion → worker. */
async function startJob(type: JobType, target: string | undefined, precheck: () => Promise<StartRefused | null>): Promise<StartedJob | StartRefused> {
  const existing = await activeJob(type);
  if (existing) return { ok: true, jobId: existing.id, existing: true };

  const refused = await precheck();
  if (refused) return refused;

  let created: { id: number; existing: boolean };
  try {
    created = await createJobExclusive(type, target);
  } catch (e) {
    if (e instanceof ReservationRefused) return { ok: false, ...refusalFrom(e) };
    throw e;
  }
  try {
    await startWorker(created.id, undefined);
  } catch (e) {
    log("error", "generation.start_worker_failed", { message: e instanceof Error ? e.message.slice(0, 200) : String(e) });
    return { ok: false, ...refusal(500, "generation_start_refused") };
  }
  return { ok: true, jobId: created.id, existing: created.existing };
}

/**
 * EXAMEN BLANC → JOB, une seule résolution pour la route web, le connecteur MCP
 * et le devis (audit fuites I4) : le format du cours (ou celui demandé pour cet
 * examen) choisit le générateur ; un plan QCM devient un job qcm, tarifé comme
 * tel (sa taille réelle), jamais le forfait « exam ». Pour le contexte de cours COURANT.
 */
export type MockExamJob = { format: ExamFormat; plan: MockExamPlan; jobType: "qcm" | "exam"; target?: string; count: number | null };
export async function mockExamJob(req: { count?: number; focus?: string; asked?: ExamKind | null }): Promise<MockExamJob> {
  const format = requestedFormat(await resolveExamFormat(), req.asked ?? null);
  const plan = planMockExam(format, { count: req.count, focus: req.focus });
  if (plan.generator === "qcm") {
    return { format, plan, jobType: "qcm", count: plan.qcmCount, target: JSON.stringify({ count: plan.qcmCount, openCount: plan.openCount, focus: req.focus }) };
  }
  const count = plan.generator === "blocks" ? plan.blockCount : plan.generator === "exercises" ? plan.exerciseCount : null;
  return { format, plan, jobType: "exam", count, target: examTarget(count ?? undefined, req.focus, req.asked ?? undefined) };
}

/** Nombre d'exercices demandé pour un examen : entier 1-12, sinon défaut du moteur (blueprint). */
export function examCount(raw: unknown): number | undefined {
  const n = Number(raw);
  return n > 0 ? Math.min(12, Math.floor(n)) : undefined;
}

/**
 * Cible d'un examen telle que le worker la lit (et que costForJob la tarife) :
 * absente quand rien n'est demandé — les défauts du moteur, au tarif de base.
 * `kind` : format demandé pour CET examen (lib/exam-format requestedFormat).
 */
export function examTarget(count?: number, focus?: string, kind?: ExamKind): string | undefined {
  return count || focus || kind ? JSON.stringify({ count, focus, kind }) : undefined;
}
