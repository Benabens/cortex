import { ERROR_LOG_PATH, rankedRules, type ErrorRule } from "./error-log";
import { parseMarkdown, type Block } from "./md-blocks";
import { KEY_NOTES, NOTE_FOLDERS, type NoteType } from "./note-format";
import { lastSync, listNotes, readNote, type NoteMeta } from "./notes";

/**
 * LA VUE DU DOSSIER MATIÈRE (B24, D8) — ce que l'app montre de la copie des notes du cours COURANT,
 * en lecture seule : la liste (notes clés d'abord, dans l'ordre du dossier B5, puis par dossier), la date
 * de la dernière synchro depuis l'ordinateur de l'étudiant, et une note rendue en blocs (md-blocks : jamais
 * de HTML brut, le rendu React n'a rien à assainir). Le journal d'erreurs arrive avec ses règles classées.
 * L'édition future passera par ce module (D8 : prévoir, pas faire).
 */

export type NoteFolder = (typeof NOTE_FOLDERS)[number];
/** `folder` vide : un fichier à la racine du dossier matière (README.md). */
export type FolderEntry = { path: string; type: NoteType; folder: NoteFolder | ""; semaine: number | null; updated_at: string; key: boolean };
export type FolderFile = { path: string; type: NoteType; updated_at: string; origin: NoteMeta["origin"]; blocks: Block[]; rules: ErrorRule[] | null };
export type FolderView = { notes: FolderEntry[]; last_sync: string | null; file: FolderFile | null };

const KEY_ORDER = Object.keys(KEY_NOTES);
/** Ordre d'affichage : les autres notes de `notes/` juste après les notes clés, puis l'ordre du dossier B5. */
export const FOLDER_ORDER: readonly NoteFolder[] = ["notes", ...NOTE_FOLDERS.filter((f) => f !== "notes")];
const folderOf = (p: string): NoteFolder | "" => {
  const top = p.includes("/") ? p.split("/")[0] : "";
  return (NOTE_FOLDERS as readonly string[]).includes(top) ? (top as NoteFolder) : "";
};
const rank = (folder: NoteFolder | "") => (folder ? FOLDER_ORDER.indexOf(folder) : FOLDER_ORDER.length);

/** La liste du dossier et, si `path` est donné (sinon la première note clé présente), cette note rendue. */
export async function folderView(path?: string | null): Promise<FolderView> {
  const metas = (await listNotes()).filter((m) => m.type !== "conflit");
  const notes: FolderEntry[] = metas
    .map((m) => ({ path: m.path, type: m.type, folder: folderOf(m.path), semaine: m.semaine, updated_at: m.updated_at, key: m.path in KEY_NOTES }))
    .sort((a, b) =>
      Number(b.key) - Number(a.key)
      || (a.key ? KEY_ORDER.indexOf(a.path) - KEY_ORDER.indexOf(b.path) : 0)
      || rank(a.folder) - rank(b.folder)
      || a.path.localeCompare(b.path));
  const wanted = path?.trim() || notes[0]?.path || null;
  const note = wanted && notes.some((n) => n.path === wanted) ? await readNote(wanted) : null;
  return {
    notes,
    last_sync: await lastSync(),
    file: note && {
      path: note.path, type: note.type, updated_at: note.updated_at, origin: note.origin,
      blocks: parseMarkdown(note.content),
      rules: note.path === ERROR_LOG_PATH ? rankedRules(note.content) : null,
    },
  };
}
