import type { NextResponse } from "next/server";
import { runWithCourse } from "@/db/client";
import { runWithUser } from "@/db/context";
import { ensureCoursesLoaded, ownsCourse } from "@/lib/courses";
import { requestLocale } from "@/lib/i18n/api-error";
import { enterLocale } from "@/lib/i18n/context";
import { UserFacingError, isUserError, userError, type UserError } from "@/lib/i18n/user-error";
import { pushEnabled } from "@/lib/push/config";
import { pushError } from "@/lib/push/error";
import { pushTokenUser } from "@/lib/push/tokens";
import { PART_BYTES, type PushUpload } from "@/lib/push/upload";

/**
 * ENVELOPPE DES ROUTES /api/push/ (contrat : docs/PUSH.md) — jeton personnel vérifié avant tout le
 * reste, contexte du compte (et du cours), refus dans la forme de lib/push/error. Sans CORS : ces
 * routes servent une commande locale, jamais une page web.
 */

/** État d'un envoi dans la forme du contrat. */
export function uploadBody(u: PushUpload) {
  return { id: u.id, status: u.status, part_bytes: PART_BYTES, parts: u.parts, received: u.received, missing: u.missing, expires_at: u.expiresAt, stored: u.stored };
}

const statusOf = (e: object): number | null => ("status" in e && typeof e.status === "number" ? e.status : null);

/** Exécute `fn` pour le compte du jeton ; un refus de lib/ (UserFacingError, SourceError…) devient la réponse. */
export async function withPushAccount(req: Request, fn: (userId: string) => Promise<NextResponse>): Promise<NextResponse> {
  if (!pushEnabled()) return pushError(req, { code: "push_disabled" }, 404);
  enterLocale(requestLocale(req));
  const userId = await pushTokenUser(req.headers.get("authorization"));
  if (!userId) return pushError(req, { code: "push_token_invalid" }, 401);
  try {
    await ensureCoursesLoaded();
    return await runWithUser(userId, () => fn(userId));
  } catch (e) {
    const status = e instanceof Error && isUserError(e) ? statusOf(e) : null;
    if (status === null) throw e;
    return pushError(req, e as unknown as UserError, status);
  }
}

/** Même chose dans un cours du compte ; inconnu ou d'un autre compte : 404, sans distinguer. */
export function withPushCourse(req: Request, course: string, fn: (userId: string, courseId: string) => Promise<NextResponse>): Promise<NextResponse> {
  return withPushAccount(req, (userId) => inOwnCourse(userId, course, () => fn(userId, course)));
}

export function inOwnCourse<T>(userId: string, course: string, fn: () => Promise<T>): Promise<T> {
  if (!ownsCourse(userId, course)) throw new UserFacingError(userError("course_unknown", { course: course.slice(0, 80) }), 404);
  return runWithCourse(course, fn);
}
