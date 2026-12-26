import { NextRequest, NextResponse } from "next/server";
import { apiError } from "@/lib/i18n/api-error";
import { UserFacingError } from "@/lib/i18n/user-error";
import { log } from "@/lib/metrics";
import { pushEnabled } from "@/lib/push/config";
import { createPushToken, listPushTokens, revokePushToken } from "@/lib/push/tokens";
import { useUser } from "@/lib/req";
import { readJson, withBodyLimit } from "@/lib/upload-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * JETONS PERSONNELS DE `cortex push` : liste, création, révocation. Derrière la session, pour le
 * seul compte posé par le proxy ; un jeton d'un autre compte répond 404, comme un inconnu. Le jeton
 * en clair n'est rendu que par POST, une fois. Sans PUSH_ENABLED, liste et création répondent 404 ;
 * révoquer reste possible.
 */
const NO_STORE = { "cache-control": "no-store" };

export async function GET(req: NextRequest) {
  if (!pushEnabled()) return apiError(req, "push_disabled", 404);
  return NextResponse.json({ tokens: await listPushTokens(useUser(req)) }, { headers: NO_STORE });
}

export const POST = withBodyLimit(async (req: NextRequest) => {
  if (!pushEnabled()) return apiError(req, "push_disabled", 404);
  const userId = useUser(req);
  const body = (await readJson(req, {}, 4096)) as { name?: unknown } | null;
  try {
    const created = await createPushToken(userId, body?.name);
    log("info", "push.token_created", {});
    return NextResponse.json(created, { status: 201, headers: NO_STORE });
  } catch (e) {
    if (e instanceof UserFacingError) return apiError(req, e, e.status);
    throw e;
  }
});

export async function DELETE(req: NextRequest) {
  const userId = useUser(req);
  const id = req.nextUrl.searchParams.get("id") ?? "";
  if (!id || !(await revokePushToken(userId, id))) return apiError(req, "push_token_not_found", 404);
  log("info", "push.token_revoked", {});
  return NextResponse.json({ ok: true });
}
