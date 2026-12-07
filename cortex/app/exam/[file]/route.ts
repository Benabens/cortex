import { coursePaths } from "@/lib/courses";
import { servedFileHeaders } from "@/lib/security-headers";
import { authEnabled } from "@/lib/auth";
import { requireCourse } from "@/lib/req";
import { q } from "@/db/q";
import { storage } from "@/lib/storage";
import { currentUser } from "@/db/context";
import { serveCounted } from "@/lib/served-bytes";
import path from "node:path";
import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";

const MIME: Record<string, string> = {
  pdf: "application/pdf",
  html: "text/html; charset=utf-8",
};

export async function GET(req: NextRequest, { params }: { params: Promise<{ file: string }> }) {
  // contexte {user, cours} → tenant DB, + garde d'accès au cours (ownership ci-dessous)
  const { course, denied } = requireCourse(req);
  if (denied) return denied;
  const { file } = await params;
  // fiche-<id>.pdf : cheat sheet composée (lib/method/cheat-sheet, B23), PDF seulement.
  const sheet = /^fiche-(\d+)\.pdf$/.exec(file);
  if (!sheet && !/^(exam|qcm)-\d+(-corrige)?\.(pdf|html)$/.test(file)) return new NextResponse("Bad name", { status: 400 });
  // OWNERSHIP : avec l'auth active, un artefact n'est servi
  // que si son id existe dans la table exams du TENANT du demandeur (les ids
  // sont séquentiels → sans ce contrôle, énumération triviale des examens des
  // autres users). Dev sans auth : comportement historique.
  if (authEnabled()) {
    const id = Number(file.match(/-(\d+)/)![1]);
    const owned = sheet
      ? await q.get<{ id: number }>(`SELECT id FROM cheat_sheets WHERE id = ? AND file = ?`, id, file).catch(() => undefined)
      : await q.get<{ id: number }>(`SELECT id FROM exams WHERE id = ?`, id).catch(() => undefined);
    if (!owned) return new NextResponse("Not found", { status: 404 });
  }
  // dossier scopé au cours (cs-202 → data/exams ; autres → data/<id>/exams)
  // Cours VALIDÉ par la garde, jamais le paramètre d'URL relu à part.
  const EXAM_DIR = coursePaths(course).examsDir;
  const abs = path.join(EXAM_DIR, file);
  if (!abs.startsWith(EXAM_DIR + path.sep)) return new NextResponse("Not found", { status: 404 });
  const ext = file.split(".").pop()!.toLowerCase();
  // Relayé par le serveur : borné par compte et par jour (audit fuites I6).
  const res = await serveCounted(currentUser(), () => storage().serve(abs, req, {
    contentType: MIME[ext] ?? "application/octet-stream",
    // Le PDF s'affiche dans la page de l'examen (sortie « PDF », components/exam/ExamFrame).
    headers: servedFileHeaders(MIME[ext] ?? "application/octet-stream", { "content-disposition": `inline; filename="${file}"` }, { sameOriginFrame: ext === "pdf" }),
  }));
  return res ?? new NextResponse("Not found", { status: 404 });
}
