import { q } from "@/db/q";
import { toReviewView } from "@/lib/method/folder-view";
import { bankQuestions, bankStats, ensureRevisionSchema, loadRevisionJson, planQuestions, planStats, withoutVerifyLabels } from "@/lib/revision";
import { courseOf, useCourseOr404 } from "@/lib/req";
import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Révision — banque exhaustive (QCM/ouvertes triées) + parcours généré. Source de vérité : la DB du
 * cours si elle est peuplée, SINON le JSON committé `data/<course>/revision-<course>.json` (portable :
 * un simple `git pull` sur une autre machine affiche la page déjà remplie, sans rebuild).
 * `to_review` (additif, dans les trois cas) : la liste « à revoir » de l'étudiant, copiée par la synchro légère, ou null.
 */
export async function GET(req: NextRequest) {
  const denied = useCourseOr404(req);
  if (denied) return denied;
  const course = courseOf(req);
  await ensureRevisionSchema();
  const to_review = await toReviewView().catch(() => null);
  const n = ((await q.get<{ n: number }>(`SELECT count(*) n FROM bank_questions`)) as { n: number }).n;
  if (n > 0) {
    return NextResponse.json({
      course, source: "db", to_review,
      bank: { stats: await bankStats(), qcm: await bankQuestions("qcm"), open: await bankQuestions("open") },
      plan: { stats: await planStats(), questions: await planQuestions() },
    });
  }
  const json = await loadRevisionJson(course);
  if (json) return NextResponse.json({ ...json, to_review, plan: { ...json.plan, questions: withoutVerifyLabels(json.plan?.questions ?? []) }, source: "json" });
  return NextResponse.json({ course, source: "empty", to_review, bank: { stats: { qcm: 0, open: 0, byTopic: [] }, qcm: [], open: [] }, plan: { stats: { qcm: 0, open: 0, topics: 0 }, questions: [] } });
}
