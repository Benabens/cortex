import { coursePrepared, indexingState } from "@/lib/push/batch";
import { pushJson } from "@/lib/push/error";
import { withPushCourse } from "@/lib/push/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Où en est l'indexation de ce qui a été envoyé, sans rien lancer (docs/PUSH.md). */
export async function GET(req: Request, ctx: { params: Promise<{ course: string }> }) {
  const { course } = await ctx.params;
  return withPushCourse(req, course, async (userId, courseId) => pushJson({ indexing: await indexingState(userId, courseId), prepared: await coursePrepared() }));
}
