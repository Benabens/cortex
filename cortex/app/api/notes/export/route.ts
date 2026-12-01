import { NextRequest, NextResponse } from "next/server";
import { slugify } from "@/lib/course-create";
import { getCourse } from "@/lib/courses";
import { contactEmail } from "@/lib/contact";
import { apiError } from "@/lib/i18n/api-error";
import { exportFolderName, exportNotes } from "@/lib/method/export";
import { log } from "@/lib/metrics";
import { requireCourse } from "@/lib/req";
import { servedFileHeaders } from "@/lib/security-headers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Export de la copie des notes d'un cours (B9) : une archive .zip pour l'étudiant connecté.
 * Le lien rendu par l'outil MCP export_course mène ici ; la session de l'app est la seule
 * autorisation (aucun secret dans l'URL, rien à réclamer pour un tiers qui la lirait).
 */
export async function GET(req: NextRequest) {
  const { course, denied } = requireCourse(req);
  if (denied) return denied;
  try {
    const ex = await exportNotes(exportFolderName(getCourse(course)));
    const filename = `cortex-notes-${slugify(ex.folder) || "cours"}-${new Date().toISOString().slice(0, 10)}.zip`;
    return new NextResponse(Buffer.from(ex.zip), {
      headers: servedFileHeaders("application/zip", { "content-disposition": `attachment; filename="${filename}"`, "cache-control": "private, no-store" }),
    });
  } catch (e) {
    log("error", "notes.export_failed", { course, message: e instanceof Error ? e.message.slice(0, 200) : String(e) });
    return apiError(req, { code: "notes_export_failed", params: { email: contactEmail() } }, 500);
  }
}
