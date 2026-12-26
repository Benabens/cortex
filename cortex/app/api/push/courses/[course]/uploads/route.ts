import { UserFacingError, userError } from "@/lib/i18n/user-error";
import { checkPushFile, isRefusal } from "@/lib/push/files";
import { pushJson } from "@/lib/push/error";
import { uploadBody, withPushCourse } from "@/lib/push/http";
import { openPushUpload } from "@/lib/push/upload";
import { readJson } from "@/lib/upload-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Ouvre l'envoi d'un fichier (201), reprend celui déjà commencé ou le range aussitôt si son contenu est déjà là (200) : docs/PUSH.md. */
export async function POST(req: Request, ctx: { params: Promise<{ course: string }> }) {
  const { course } = await ctx.params;
  return withPushCourse(req, course, async (userId, courseId) => {
    const file = checkPushFile(courseId, await readJson(req, null, 16 * 1024));
    if (isRefusal(file)) throw new UserFacingError(file, file.status);
    if ("aside" in file) throw new UserFacingError(userError("push_category_invalid"), 400);
    const u = await openPushUpload(userId, courseId, file);
    return pushJson(uploadBody(u), u.opened ? 201 : 200);
  });
}
