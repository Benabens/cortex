import { pushJson } from "@/lib/push/error";
import { uploadBody, withPushAccount } from "@/lib/push/http";
import { pushUploadState } from "@/lib/push/upload";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Où en est un envoi : morceaux reçus et manquants, ou où le fichier est rangé (docs/PUSH.md). */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  return withPushAccount(req, async (userId) => pushJson(uploadBody(await pushUploadState(userId, id))));
}
