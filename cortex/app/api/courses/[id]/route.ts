import { apiError } from "@/lib/i18n/api-error";
import { NextRequest, NextResponse } from "next/server";
import { updateCourseRow, type CoursePatch } from "@/db/courses-store";
import { InvalidCourseError, coursePatchOf } from "@/lib/course-create";
import { ensureCoursesLoaded, listCoursesOf, ownsCourse, reloadCourses } from "@/lib/courses";
import { toDto } from "@/lib/course-dto";
import { useUser } from "@/lib/req";
import { readJson, withBodyLimit } from "@/lib/upload-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * MODIFICATION / RETRAIT d'un cours, scopés au propriétaire.
 *
 * Un cours qui n'appartient pas au demandeur répond 404 (et pas 403) : révéler
 * « ce cours existe mais n'est pas à toi » énumère les matières des autres.
 */

async function guard(req: NextRequest, id: string): Promise<{ user: string } | NextResponse> {
  const u = useUser(req);
  await ensureCoursesLoaded();
  if (!ownsCourse(u, id)) return apiError(req, "course_not_found", 404);
  return { user: u };
}


export const PATCH = withBodyLimit(async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const g = await guard(req, id);
  if (g instanceof NextResponse) return g;
  const body = await readJson(req, null);
  if (!body || typeof body !== "object") return apiError(req, "json_body_expected", 400);
  let patch: CoursePatch;
  try {
    patch = coursePatchOf(body as Record<string, unknown>);
  } catch (e) {
    if (e instanceof InvalidCourseError) return apiError(req, e, e.status);
    throw e;
  }
  if (!Object.keys(patch).length) return apiError(req, "nothing_to_update", 400);
  const n = await updateCourseRow(id, g.user, patch);
  if (!n) return apiError(req, "course_not_found", 404);
  await reloadCourses();
  const updated = listCoursesOf(g.user).find((c) => c.id === id);
  return NextResponse.json({ course: updated ? toDto(updated) : null });
})

/**
 * SUPPRESSION — la fiche ET les données du cours (schéma tenant, fichiers,
 * registre), après confirmation côté interface. Les cours historiques du
 * propriétaire (corpus partagé, cours de référence) sont refusés en 409.
 */
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const g = await guard(req, id);
  if (g instanceof NextResponse) return g;
  const { deleteCourseWithData } = await import("@/lib/course-deletion");
  const r = await deleteCourseWithData(g.user, id);
  if (!r.ok) return apiError(req, r, r.status);
  return NextResponse.json({ ok: true, id, dataDeleted: true, residues: r.residues.length });
}
