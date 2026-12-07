import { NextRequest, NextResponse } from "next/server";
import { folderView } from "@/lib/method/folder-view";
import { NOTE_PATH_MAX } from "@/lib/method/note-format";
import { useCourseOr404 } from "@/lib/req";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Vue du dossier matière (B24) : la copie des notes .md du cours, en lecture seule (D8). `path` choisit la
 * note rendue (sinon la première note clé). Lire ses notes reste permis à tous (D9 : seule la synchro est Pro).
 */
export async function GET(req: NextRequest) {
  const denied = useCourseOr404(req);
  if (denied) return denied;
  const path = new URL(req.url).searchParams.get("path");
  return NextResponse.json(await folderView(path && path.length <= NOTE_PATH_MAX ? path : null), { headers: { "cache-control": "private, no-store" } });
}
