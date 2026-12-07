import { apiError } from "@/lib/i18n/api-error";
import { trackServerEvent } from "@/lib/analytics/posthog";
import { NextRequest, NextResponse } from "next/server";
import { CourseCreationLimitError, insertCourse } from "@/db/courses-store";
import { buildCourseRow, InvalidCourseError } from "@/lib/course-create";
import { ensureCoursesLoaded, listCoursesOf, reloadCourses } from "@/lib/courses";
import { toDto } from "@/lib/course-dto";
import { trackLoopsEvent } from "@/lib/loops";
import { useUser } from "@/lib/req";
import { readJson, withBodyLimit } from "@/lib/upload-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * LES COURS DE L'UTILISATEUR CONNECTÉ.
 *
 * Scopé au compte : la liste ne contient JAMAIS le cours d'un autre. C'est cette
 * route qui alimente le sélecteur — il n'y a plus de catalogue en dur côté client.
 * L'identité vient du header interne `x-cortex-user` (posé par proxy.ts, strippé
 * des requêtes entrantes) ; sans authentification, c'est « owner » (dev mono-user).
 */

/** Installe l'utilisateur de la requête et garantit un cache de cours à jour. */
async function user(req: NextRequest): Promise<string> {
  const u = useUser(req);
  await ensureCoursesLoaded();
  return u;
}

export async function GET(req: NextRequest) {
  const u = await user(req);
  const courses = listCoursesOf(u).map(toDto);
  return NextResponse.json({ courses });
}

export const POST = withBodyLimit(async function POST(req: NextRequest) {
  const u = await user(req);
  const body = await readJson(req, null);
  if (!body || typeof body !== "object") {
    return apiError(req, "json_body_expected", 400);
  }
  let row;
  try {
    row = buildCourseRow(body, u);
  } catch (e) {
    if (e instanceof InvalidCourseError) return apiError(req, e, e.status);
    throw e;
  }
  try {
    await insertCourse(row);
  } catch (e) {
    if (e instanceof CourseCreationLimitError) {
      return apiError(req, e, e.status);
    }
    throw e;
  }
  // Le cache est la source de lecture du moteur : il doit voir le cours neuf
  // AVANT que l'interface ne bascule dessus.
  await reloadCourses();
  const created = listCoursesOf(u).find((c) => c.id === row.id);
  void trackLoopsEvent({ userId: u }, "course_created", { courseId: row.id }).catch(() => {});
  trackServerEvent("course_created", u, { via: "web" });
  return NextResponse.json({ course: created ? toDto(created) : null }, { status: 201 });
}
)
