import { NextRequest, NextResponse } from "next/server";
import { apiError } from "@/lib/i18n/api-error";
import { isIntroEvent, isIntroPath, recordIntro } from "@/lib/onboarding/intro";
import { readJson, withBodyLimit } from "@/lib/upload-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Moments de l'intro du premier login (/bienvenue) : affichée, terminée par un chemin
 * (mcp | app), passée. L'état vit sur le compte (lib/onboarding/intro) ; sans session,
 * il n'y a pas de compte où l'écrire.
 */
export const POST = withBodyLimit(async function POST(req: NextRequest) {
  const userId = req.headers.get("x-cortex-user");
  if (!userId) return apiError(req, "unauthenticated", 401);
  const body = ((await readJson(req, {})) ?? {}) as { event?: unknown; path?: unknown };
  const event = body.event;
  if (!isIntroEvent(event) || (event === "completed" ? !isIntroPath(body.path) : body.path != null)) {
    return apiError(req, "intro_event_invalid", 400);
  }
  await recordIntro(userId, event, event === "completed" && isIntroPath(body.path) ? body.path : null);
  return NextResponse.json({ ok: true });
});
