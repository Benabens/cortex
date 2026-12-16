import { NextRequest, NextResponse } from "next/server";
import { apiError } from "@/lib/i18n/api-error";
import { LOCAL_READ_MAX_FILES, localFolderEnabled, recordLocalRead } from "@/lib/method/local-reads";
import { useCourseOr404 } from "@/lib/req";
import { readJson, withBodyLimit } from "@/lib/upload-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** `{ files: n }` exactement (entier borné), sinon null. */
function filesOf(body: unknown): number | null {
  if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length !== 1) return null;
  const files = (body as { files?: unknown }).files;
  return typeof files === "number" && Number.isInteger(files) && files >= 0 && files <= LOCAL_READ_MAX_FILES ? files : null;
}

/**
 * L'app a lu le dossier de ce cours sur l'ordinateur (local-first, docs/LOCAL-FIRST.md). Corps : `{ files }`,
 * le nombre de notes lues — et RIEN d'autre : un corps qui porte une autre clé (un contenu de note) est refusé,
 * pour que cette route ne devienne jamais une synchro. Drapeau coupé : 404.
 */
export const POST = withBodyLimit(async function POST(req: NextRequest) {
  if (!localFolderEnabled()) return apiError(req, "not_found", 404);
  const denied = useCourseOr404(req);
  if (denied) return denied;
  const files = filesOf(await readJson(req, null, 1024));
  if (files === null) return apiError(req, "local_read_invalid", 400);
  return NextResponse.json({ read_at: await recordLocalRead(files) }, { headers: { "cache-control": "private, no-store" } });
});
