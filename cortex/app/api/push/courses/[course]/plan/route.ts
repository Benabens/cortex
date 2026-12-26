import { requestLocale } from "@/lib/i18n/api-error";
import { errorText } from "@/lib/i18n/user-error";
import { indexingPending } from "@/lib/push/batch";
import { pushJson } from "@/lib/push/error";
import { withPushCourse } from "@/lib/push/http";
import { planPush } from "@/lib/push/plan";
import { readJson } from "@/lib/upload-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Plan d'un envoi : `{ files: [{ path, size, sha256, category?, only_if? }] }` → quoi envoyer (docs/PUSH.md). N'écrit rien dans le cours. */
export async function POST(req: Request, ctx: { params: Promise<{ course: string }> }) {
  const { course } = await ctx.params;
  return withPushCourse(req, course, async (userId, courseId) => {
    const body = (await readJson(req, null)) as { files?: unknown } | null;
    const { lines, sendBytes } = await planPush(userId, courseId, body?.files);
    const locale = requestLocale(req);
    const count = (a: string) => lines.filter((l) => l.action === a).length;
    return pushJson({
      files: lines.map((l) => (l.action === "refused"
        ? { path: l.path, ...(l.category ? { category: l.category } : {}), action: l.action, error: l.refusal.code, message: errorText(locale, l.refusal), ...(l.refusal.params ? { params: l.refusal.params } : {}) }
        : l)),
      send: count("send"), unchanged: count("unchanged"), refused: count("refused"), skipped: count("skipped"),
      send_bytes: sendBytes,
      indexing_pending: await indexingPending(userId, courseId),
    });
  });
}
