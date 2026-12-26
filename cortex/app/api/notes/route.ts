import { NextRequest, NextResponse } from "next/server";
import { currentUser } from "@/db/context";
import type { KeyFiles } from "@/lib/local-folder";
import { folderView, type FolderView } from "@/lib/method/folder-view";
import { KEY_NOTE_ROLES, resolveKeyNote } from "@/lib/method/key-notes";
import { NOTE_PATH_MAX } from "@/lib/method/note-format";
import { getProfile } from "@/lib/method/profile";
import { useCourseOr404 } from "@/lib/req";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** `key_files` : les noms que la fiche donne au journal d'erreurs et à « à revoir » de ce cours, ou null. */
export type NotesResp = FolderView & { key_files: Required<KeyFiles> };

/**
 * Vue du dossier matière (B24) : la copie des notes .md du cours, en lecture seule (D8). `path` choisit la
 * note rendue (sinon la première note clé). Lire ses notes reste permis à tous (D9 : seule la synchro est Pro).
 * `key_files` sert au dossier de l'ordinateur, lu dans le navigateur (lib/local-folder) : il y applique la même règle
 * de nom que le serveur (key-note-names), et seule la fiche n'est connue que d'ici.
 */
export async function GET(req: NextRequest) {
  const denied = useCourseOr404(req);
  if (denied) return denied;
  const path = new URL(req.url).searchParams.get("path");
  const view = await folderView(path && path.length <= NOTE_PATH_MAX ? path : null);
  const profile = await getProfile(currentUser()).catch(() => null);
  const [error_log, to_review] = await Promise.all(KEY_NOTE_ROLES.map(async (role) => {
    const k = await resolveKeyNote(role, { profile });
    return k.source === "profile" ? k.path : null;
  }));
  return NextResponse.json({ ...view, key_files: { error_log, to_review } } satisfies NotesResp, { headers: { "cache-control": "private, no-store" } });
}
