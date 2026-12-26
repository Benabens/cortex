import { activeCoursesOf } from "@/lib/courses";
import { pushJson } from "@/lib/push/error";
import { withPushAccount } from "@/lib/push/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Cours du compte, pour choisir où envoyer : identifiant, code et nom, rien d'autre (docs/PUSH.md). */
export async function GET(req: Request) {
  return withPushAccount(req, async (userId) => pushJson({ courses: activeCoursesOf(userId).map((c) => ({ id: c.id, code: c.examCode || c.short, name: c.name })) }));
}
