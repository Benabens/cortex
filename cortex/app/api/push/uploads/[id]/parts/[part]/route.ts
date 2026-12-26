import { pushJson } from "@/lib/push/error";
import { uploadBody, withPushAccount } from "@/lib/push/http";
import { putPushPart } from "@/lib/push/upload";
import { readBodyBounded } from "@/lib/upload-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Un morceau binaire de l'envoi ; le dernier manquant range le fichier (docs/PUSH.md). */
export async function PUT(req: Request, ctx: { params: Promise<{ id: string; part: string }> }) {
  const { id, part } = await ctx.params;
  return withPushAccount(req, async (userId) => {
    const n = /^\d{1,4}$/.test(part) ? Number(part) : NaN;
    return pushJson(uploadBody(await putPushPart(userId, id, n, (max) => readBodyBounded(req, max))));
  });
}
