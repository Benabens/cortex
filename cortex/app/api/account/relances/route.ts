import { NextRequest, NextResponse } from "next/server";
import { apiError } from "@/lib/i18n/api-error";
import { savePrefs } from "@/lib/relances/store";
import { parseStudentPatch, readStudentPrefs } from "@/lib/relances/student-prefs";
import { isSameOrigin } from "@/lib/request-origin";
import { readJson, withBodyLimit } from "@/lib/upload-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Préférences de relances de l'étudiant (Compte, accueil, fuseau du navigateur). Le compte écrit est
 * celui de la session (en-tête posé par le proxy), jamais un identifiant du corps ; seuls les champs de
 * la liste blanche passent (lib/relances/student-prefs). Effet immédiat : le moteur relit ces lignes
 * avant chaque envoi.
 */
export async function GET(req: NextRequest) {
  const userId = req.headers.get("x-cortex-user");
  if (!userId) return apiError(req, "unauthenticated", 401);
  return NextResponse.json(await readStudentPrefs(userId));
}

export const POST = withBodyLimit(async function POST(req: NextRequest) {
  const userId = req.headers.get("x-cortex-user");
  if (!userId) return apiError(req, "unauthenticated", 401);
  // CSRF : le cookie de session est SameSite ; on refuse en plus toute Origin croisée.
  const origin = req.headers.get("origin");
  if (origin && !isSameOrigin(req, origin)) return apiError(req, "origin_forbidden", 403);
  const patch = parseStudentPatch(await readJson(req, null));
  if (!patch) return apiError(req, "relances_prefs_invalid", 400);
  await savePrefs(userId, patch);
  return NextResponse.json({ ok: true, ...(await readStudentPrefs(userId)) });
});
