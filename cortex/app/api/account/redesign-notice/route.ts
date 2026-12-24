import { NextRequest, NextResponse } from "next/server";
import { apiError } from "@/lib/i18n/api-error";
import { isRedesignNoticeEvent, recordRedesignNotice } from "@/lib/onboarding/redesign-notice";
import { readJson, withBodyLimit } from "@/lib/upload-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Moments de la visite du nouveau design : affichée, terminée, passée. L'état vit sur le compte
 * (lib/onboarding/redesign-notice) ; sans session, il n'y a pas de compte où l'écrire.
 */
export const POST = withBodyLimit(async function POST(req: NextRequest) {
  const userId = req.headers.get("x-cortex-user");
  if (!userId) return apiError(req, "unauthenticated", 401);
  const body = ((await readJson(req, {})) ?? {}) as { event?: unknown };
  if (!isRedesignNoticeEvent(body.event)) return apiError(req, "redesign_notice_event_invalid", 400);
  await recordRedesignNotice(userId, body.event);
  return NextResponse.json({ ok: true });
});
