import { ERROR_LOG_PATH, rankedRules, type ErrorRule } from "./error-log";
import { parseMarkdown, type Block } from "./md-blocks";
import { KEY_NOTES, type NoteType } from "./note-format";
import { listNotes, readNote, type NoteMeta } from "./notes";

/**
 * LA VUE DU DOSSIER MATIÈRE (B24, D8) — ce que l'app montre de la copie des notes du cours COURANT,
 * en lecture seule : la liste (notes clés d'abord, dans l'ordre du dossier B5, puis par dossier), la date
 * de la dernière synchro depuis l'ordinateur de l'étudiant, et une note rendue en blocs (md-blocks : jamais
 * de HTML brut, le rendu React n'a rien à assainir). Le journal d'erreurs arrive avec ses règles classées.
 * L'édition future passera par ce module (D8 : prévoir, pas faire).
 */

export type FolderEntry = { path: string; type: NoteType; folder: string; semaine: number | null; updated_at: string; key: boolean };
export type FolderFile = { path: string; type: NoteType; updated_at: string; origin: NoteMeta["origin"]; blocks: Block[]; rules: ErrorRule[] | null };
export type FolderView = { notes: FolderEntry[]; last_sync: string | null; file: FolderFile | null };

const KEY_ORDER = Object.keys(KEY_NOTES);
const FOLDER_ORDER = ["notes", "cours", "series", "annales", "fiches"];
const rank = (folder: string) => {
  const i = FOLDER_ORDER.indexOf(folder);
  return i < 0 ? FOLDER_ORDER.length : i;
};

/** La liste du dossier et, si `path` est donné (sinon la première note clé présente), cette note rendue. */
export async function folderView(path?: string | null): Promise<FolderView> {
  const metas = (await listNotes()).filter((m) => m.type !== "conflit");
  const notes: FolderEntry[] = metas
    .map((m) => ({ path: m.path, type: m.type, folder: m.path.includes("/") ? m.path.split("/")[0] : "", semaine: m.semaine, updated_at: m.updated_at, key: m.path in KEY_NOTES }))
    .sort((a, b) =>
      Number(b.key) - Number(a.key)
      || (a.key ? KEY_ORDER.indexOf(a.path) - KEY_ORDER.indexOf(b.path) : 0)
      || rank(a.folder) - rank(b.folder)
      || a.path.localeCompare(b.path));
  const synced = metas.filter((m) => m.origin === "local").map((m) => m.updated_at).sort();
  const wanted = path?.trim() || notes[0]?.path || null;
  const note = wanted && notes.some((n) => n.path === wanted) ? await readNote(wanted) : null;
  return {
    notes,
    last_sync: synced.at(-1) ?? null,
    file: note && {
      path: note.path, type: note.type, updated_at: note.updated_at, origin: note.origin,
      blocks: parseMarkdown(note.content),
      rules: note.path === ERROR_LOG_PATH ? rankedRules(note.content) : null,
    },
  };
}
