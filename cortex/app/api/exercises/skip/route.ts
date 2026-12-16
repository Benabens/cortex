import { NextRequest, NextResponse } from "next/server";
import { currentUser } from "@/db/context";
import { apiError } from "@/lib/i18n/api-error";
import { methodAccess } from "@/lib/method/access";
import { ExerciseError, setExerciseSkipped } from "@/lib/method/exercises";
import { useCourseOr404 } from "@/lib/req";
import { readJson, withBodyLimit } from "@/lib/upload-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Sauter un exercice d'une série, ou le remettre à faire (`skip: false`) — le même geste que l'outil MCP
 * skip_exercise. Gratuit, réservé à Pro comme toute la méthode (D9). Rend l'état qui en résulte.
 */
export const POST = withBodyLimit(async function POST(req: NextRequest) {
  const denied = useCourseOr404(req);
  if (denied) return denied;
  const body = (await readJson(req, null)) as { sheet?: unknown; exercise?: unknown; skip?: unknown } | null;
  const id = (v: unknown, max: number) => (Number.isInteger(v) && (v as number) >= 1 && (v as number) <= max ? (v as number) : null);
  const sheet = id(body?.sheet, 1e9);
  const exercise = id(body?.exercise, 200);
  const skip = body?.skip ?? true;
  if (sheet === null || exercise === null || typeof skip !== "boolean") return apiError(req, "exercise_skip_invalid", 400);
  if (!(await methodAccess(currentUser())).allowed) return apiError(req, "method_pro_required", 403);
  try {
    const r = await setExerciseSkipped(sheet, exercise, skip);
    return NextResponse.json({ sheet: r.sheet.id, exercise: r.n, status: r.status });
  } catch (e) {
    if (e instanceof ExerciseError && e.status === 404) return apiError(req, "sheet_exercise_not_found", 404);
    throw e;
  }
});
