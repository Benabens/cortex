import { q } from "@/db/q";
import type { ExamQuestion, ExamSpec } from "@/lib/exam";
import { loadJobCheckpoint, ownJobId, saveJobCheckpoint } from "@/lib/jobs";
import type { ShortfallCause } from "@/lib/shortfall-cause";

/**
 * EXAMEN DÉJÀ ENREGISTRÉ PAR UN JOB. « done » s'écrit après l'envoi des fichiers au seau
 * (scripts/run-job.ts) : un worker tué entre les deux est repris, et refaisait un examen entier,
 * payé une seconde fois et enregistré en double. Le point de reprise passe donc à « livré » dans la
 * transaction qui enregistre l'examen ; la reprise ne refait que son PDF, sans le modèle. Il part
 * avec « done ». Les examens QCM ont leur propre point de reprise (lib/qcm-checkpoint).
 */
export type Counts = { produced?: number; requested?: number; shortfallCause?: ShortfallCause };
export type Delivered = { id: number; summary: string | null; counts: Counts } & (
  | { kind: "exam"; spec: ExamSpec; dateLabel: string }
  | { kind: "exercise"; question: ExamQuestion; dateLabel: string }
  | { kind: "blocks" }
);
export type DeliveredResult = { id: number; url: string; texError?: string } & Counts;

/** À appeler DANS la transaction qui enregistre l'examen. Sans worker (script, test) : aucun effet. */
export async function markDelivered(d: Delivered): Promise<void> {
  const job = ownJobId();
  if (job === null) return;
  // Annule la transaction : un worker dépossédé n'ajoute pas un second examen à celui du repreneur.
  if (!(await saveJobCheckpoint(job, { delivered: d }))) throw new Error("Job annulé ou repris ailleurs : examen non enregistré.");
}

/** L'examen déjà enregistré par une tentative précédente, son PDF refait ; null s'il n'y en a pas (ou plus). */
export async function resumeDelivered(jobId: number): Promise<DeliveredResult | null> {
  const d = (await loadJobCheckpoint<{ delivered?: Delivered }>(jobId))?.delivered;
  if (!d || !(await q.get(`SELECT id FROM exams WHERE id = ?`, d.id))) return null;
  if (d.kind === "blocks") return (await import("@/lib/blocks")).finishBlockExam(d.id, d.counts);
  return (await import("@/lib/exam")).finishWritten(d);
}
