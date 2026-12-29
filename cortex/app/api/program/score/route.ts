import { apiError } from "@/lib/i18n/api-error";
import { recordScore } from "@/lib/program";
import { useCourseOr404 } from "@/lib/req";
import { NextRequest, NextResponse } from "next/server";
import { readJson, withBodyLimit } from "@/lib/upload-limit";
import { LlmError, llmUserError } from "@/lib/llm";
import { UserFacingError } from "@/lib/i18n/user-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Un vrai nombre : un nombre fini, ou une chaîne numérique non vide. `Number(null)`, `Number("")`,
 * `Number([])` et `Number(false)` valent 0 : une note absente devenait un 0 enregistré.
 */
function numberOf(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v !== "string" || !v.trim()) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * Note 0-10 sur un type : met à jour la maîtrise lissée + la répétition espacée
 * (courbe de l'oubli). Score ≤ 3 → renforce une faiblesse. Renvoie le type + les stats à jour.
 */
export const POST = withBodyLimit(async function POST(req: NextRequest) {
  const denied = useCourseOr404(req);
  if (denied) return denied;
  const body = await readJson(req, ({}));
  const topicId = numberOf(body.topicId);
  const score = numberOf(body.score);
  // examId est facultatif : absent ou null = pas d'examen lié ; présent, c'est un identifiant valide ou un refus.
  const examId = body.examId == null ? undefined : numberOf(body.examId);
  if (topicId === null || !Number.isInteger(topicId) || topicId <= 0 || score === null || score < 0 || score > 10
    || (examId !== undefined && (examId === null || !Number.isInteger(examId) || examId <= 0)))
    return apiError(req, "topic_and_score_required", 400);
  try {
    const res = await recordScore(topicId, score, examId ?? undefined);
    return NextResponse.json({ ok: true, ...res });
  } catch (e) {
    if (e instanceof UserFacingError) return apiError(req, e, 400);
    if (e instanceof LlmError) return apiError(req, llmUserError(e), 400);
    const detail = e instanceof Error ? e.message : String(e);
    return apiError(req, { code: "score_record_failed", params: { detail } }, 400);
  }
})
