import { NextRequest, NextResponse } from "next/server";
import { currentUser } from "@/db/context";
import { apiError } from "@/lib/i18n/api-error";
import { methodAccess } from "@/lib/method/access";
import { ExerciseError, sheetPage } from "@/lib/method/exercises";
import { useCourseOr404 } from "@/lib/req";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "private, no-store" };

/**
 * Page série (décision de Ben du 16/12) : les séries du cours et une série — `sheet` (son numéro de document),
 * sinon la première pas finie — avec l'état de chaque exercice. Lire son travail reste permis à tous (D9) ;
 * `method.allowed` dit si l'étudiant peut sauter un exercice (POST /api/exercises/skip).
 */
export async function GET(req: NextRequest) {
  const denied = useCourseOr404(req);
  if (denied) return denied;
  const raw = new URL(req.url).searchParams.get("sheet");
  const sheet = raw && /^\d{1,9}$/.test(raw) ? Number(raw) : null;
  try {
    const [page, access] = await Promise.all([sheetPage(sheet), methodAccess(currentUser())]);
    const short = ({ id, title }: { id: number; title: string }) => ({ id, title });
    return NextResponse.json({
      method: { allowed: access.allowed },
      sheets: page.sheets.map((s) => ({ ...short(s), finished: s.finished })),
      sheet: page.sheet && short(page.sheet),
      exercises: page.exercises,
    }, { headers: NO_STORE });
  } catch (e) {
    if (e instanceof ExerciseError && e.status === 404) return apiError(req, "sheet_exercise_not_found", 404);
    throw e;
  }
}
