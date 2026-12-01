import { strToU8, zipSync } from "fflate";
import { readAllNotes } from "./notes";

/**
 * EXPORT DES NOTES (B9, méthode) — « Tes notes t'appartiennent. » Toute la copie des notes du
 * cours courant en une archive .zip rangée comme le dossier matière (`<matière>/notes/avancement.md`…),
 * copies de conflit comprises. Lecture seule, sur tous les plans (lib/method/access).
 */

export type NotesExport = { zip: Uint8Array; folder: string; files: number; bytes: number };

/** Nom du dossier racine de l'archive : le code du cours, sinon son nom, sans caractère interdit dans un nom de fichier. */
export function exportFolderName(course: { id: string; name?: string | null; examCode?: string | null }): string {
  const raw = (course.examCode || course.name || "").normalize("NFC")
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().replace(/^\.+/, "").slice(0, 60).trim();
  return raw || course.id;
}

export async function exportNotes(folder: string): Promise<NotesExport> {
  const entries: Record<string, Uint8Array> = {};
  let bytes = 0;
  for (const n of await readAllNotes()) {
    const data = strToU8(n.content);
    entries[`${folder}/${n.path}`] = data;
    bytes += data.length;
  }
  return { zip: zipSync(entries, { level: 6 }), folder, files: Object.keys(entries).length, bytes };
}
