import { log } from "@/lib/metrics";
import { coursePrepared, finishBatch } from "@/lib/push/batch";
import { pushJson } from "@/lib/push/error";
import { withPushCourse } from "@/lib/push/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Fin de lot : lance l'indexation gratuite de ce qui est arrivé, une fois pour tout le lot (docs/PUSH.md). */
export async function POST(req: Request, ctx: { params: Promise<{ course: string }> }) {
  const { course } = await ctx.params;
  return withPushCourse(req, course, async (userId, courseId) => {
    const indexing = await finishBatch(userId, courseId);
    log("info", "push.batch_finished", { indexing });
    return pushJson({ indexing, prepared: await coursePrepared() });
  });
}
