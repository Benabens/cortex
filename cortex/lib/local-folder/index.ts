import { folderEntries, renderNote, type FolderEntry, type RenderedNote } from "@/lib/method/folder-entries";
import { KEY_NOTE_ROLES, USUAL_PATH, pickKeyNote, type KeyNoteRole } from "@/lib/method/key-note-names";
import { NOTE_FOLDERS, NOTE_TYPES, parseHeader, typeForPath, type NoteType } from "@/lib/method/note-format";
import { lastEntry, nextOf } from "@/lib/method/progress-entry";
import { guessCategory, type GuessedCategory } from "@/lib/source-category";
import { safeStem, SOURCE_MAX_BYTES } from "@/lib/source-name";
import { skippedFolder, type DirHandle, type FileHandle } from "@/lib/ux/local-file";

/**
 * LE DOSSIER DU COURS LU DANS LE NAVIGATEUR (local-first, docs/LOCAL-FIRST.md) — module sans serveur, sur un dossier
 * File System Access choisi par l'étudiant :
 *   - le dossier qu'il a relié à CE cours (`readCourseFolder`) : lu tel qu'il l'a rangé, quels que soient son nom
 *     et son contenu ;
 *   - ou la racine commune `Cortex/` (`openLocalCourse`), où le dossier du cours est retrouvé par son code ou son
 *     nom ; aucun ne correspond : les dossiers trouvés sont rendus, seul un choix explicite en relie un.
 * Rien n'est envoyé d'ici : l'envoi d'un PDF est une action explicite de la page (`sendPlan` dit seulement quoi).
 *
 * Même rendu et même règle de nom des fichiers clés que la copie des notes sur Cortex (`folder-entries`,
 * `key-note-names`) ; ici, un fichier clé sous un autre nom est aussi rangé avec les notes clés ; l'en-tête YAML est facultatif pour l'affichage (le type vient sinon du chemin).
 * Bornes : un dossier n'est pas un disque — 2 000 notes et PDF (les images ne comptent pas), 20 000 fichiers
 * parcourus, 8 niveaux, 1 Mo par note. Une borne atteinte rend `truncated`.
 */

export type LocalNote = { path: string; content: string; size: number; modified: string };
export type LocalSource = { path: string; name: string; size: number; modified: string; open(): Promise<File> };
export type LocalCourseFolder = { name: string; notes: LocalNote[]; sources: LocalSource[]; truncated: boolean };
export type CourseRef = { code?: string | null; name: string };
export type OpenResult = { status: "found"; dir: DirHandle; folder: LocalCourseFolder } | { status: "not_found"; folders: DirHandle[] };

export type LocalFile = { path: string; type: NoteType; modified: string } & RenderedNote;
export type LocalFolderView = { notes: FolderEntry[]; file: LocalFile | null };

export type SemesterCourse = { folder: string; matiere: string | null; progress: string | null; next: string | null; modified: string | null };
export type LocalSemester = { plan: string | null; courses: SemesterCourse[] };

/** Notes et PDF gardés. */
export const MAX_FILES = 2_000;
/** Fichiers et dossiers parcourus, images et code compris. */
export const MAX_SEEN = 20_000;
/** Niveaux de sous-dossiers sous le dossier du cours. */
export const MAX_DEPTH = 8;
export const NOTE_READ_MAX = 1024 * 1024;
/** Plafond d'un fichier envoyé : celui du dépôt de l'app (`SOURCE_MAX_BYTES`, lib/course-source). */
export const SEND_MAX_BYTES = SOURCE_MAX_BYTES;

/** Le README d'un dossier (le format écrit `README.md`, mais un `Readme.md` compte aussi). */
const isReadme = (name: string) => name.toLowerCase() === "readme.md";
const iso = (ms: number) => new Date(Number.isFinite(ms) && ms > 0 ? ms : 0).toISOString();
const hidden = (name: string) => name.startsWith(".") || name.startsWith("~$");
const isMd = (name: string) => /\.md$/i.test(name);
const isPdf = (name: string) => /\.pdf$/i.test(name);
/** Clé de comparaison d'un nom de cours : sans accents, casse, espaces ni ponctuation. */
const key = (s: string | null | undefined) => (s ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]/g, "");

/** Le contenu d'un dossier, sans ce qui n'est pas du cours, borné. */
async function children(dir: DirHandle): Promise<Array<DirHandle | FileHandle>> {
  const out: Array<DirHandle | FileHandle> = [];
  let seen = 0;
  for await (const h of dir.values()) {
    if (++seen > MAX_SEEN) break;
    if (!hidden(h.name) && !(h.kind === "directory" && skippedFolder(h.name))) out.push(h);
  }
  return out;
}

async function readText(h: FileHandle): Promise<{ content: string; modified: string } | null> {
  const f = await h.getFile();
  if (f.size > NOTE_READ_MAX) return null;
  return { content: await f.text(), modified: iso(f.lastModified) };
}

/** Un dossier de cours a un README.md ou un sous-dossier notes/ (format du dossier matière, B5). */
const looksLikeCourse = (entries: Array<DirHandle | FileHandle>) =>
  entries.some((h) => (h.kind === "file" && isReadme(h.name)) || (h.kind === "directory" && h.name === "notes"));

async function matiereOf(entries: Array<DirHandle | FileHandle>): Promise<string | null> {
  const readme = entries.find((h): h is FileHandle => h.kind === "file" && isReadme(h.name));
  // Un README en cours d'enregistrement ne dit rien cette fois-ci ; il n'arrête pas la lecture.
  const text = readme ? await readText(readme).catch(() => null) : null;
  return (text && parseHeader(text.content)?.matiere) || null;
}

type Candidate = { dir: DirHandle; entries: Array<DirHandle | FileHandle> };

/** Les dossiers de cours sous la racine choisie (ou la racine elle-même si c'est un dossier de cours). */
async function courseDirs(root: DirHandle): Promise<{ rootEntries: Array<DirHandle | FileHandle>; courses: Candidate[]; rootIsCourse: boolean }> {
  const rootEntries = await children(root);
  // Un sous-dossier libre avec son README ressemble à un cours : une racine qui a elle-même un dossier du format en est un.
  const hasFormatFolder = rootEntries.some((h) => h.kind === "directory" && (NOTE_FOLDERS as readonly string[]).includes(h.name));
  if (looksLikeCourse(rootEntries) && (hasFormatFolder || !(await hasCourseChildren(rootEntries)))) {
    return { rootEntries, courses: [{ dir: root, entries: rootEntries }], rootIsCourse: true };
  }
  const courses: Candidate[] = [];
  for (const h of rootEntries) {
    if (h.kind !== "directory") continue;
    const entries = await children(h).catch(() => []);
    if (looksLikeCourse(entries)) courses.push({ dir: h, entries });
  }
  return { rootEntries, courses, rootIsCourse: false };
}

/** La racine `Cortex/` a elle aussi un README (le plan du jour) : elle n'est un cours que sans sous-dossier de cours. */
async function hasCourseChildren(entries: Array<DirHandle | FileHandle>): Promise<boolean> {
  for (const h of entries) {
    if (h.kind === "directory" && !(NOTE_FOLDERS as readonly string[]).includes(h.name) && looksLikeCourse(await children(h).catch(() => []))) return true;
  }
  return false;
}

type Listed = { path: string; handle: FileHandle };

/** Les notes et les PDF d'un dossier, par niveaux (les notes du haut passent avant un fond sans fin). */
async function listFiles(root: DirHandle): Promise<{ notes: Listed[]; pdfs: Listed[]; truncated: boolean }> {
  const notes: Listed[] = [];
  const pdfs: Listed[] = [];
  let truncated = false;
  let seen = 0;
  const queue: Array<{ dir: DirHandle; prefix: string; depth: number }> = [{ dir: root, prefix: "", depth: 0 }];
  for (let level = queue.shift(); level; level = queue.shift()) {
    try {
      for await (const h of level.dir.values()) {
        if (++seen > MAX_SEEN) return { notes, pdfs, truncated: true };
        if (hidden(h.name)) continue;
        // macOS écrit les accents décomposés ; les chemins de Cortex sont composés (note-format).
        const path = `${level.prefix}${h.name}`.normalize("NFC");
        if (h.kind === "directory") {
          if (skippedFolder(h.name)) continue;
          if (level.depth >= MAX_DEPTH) truncated = true;
          else queue.push({ dir: h, prefix: `${path}/`, depth: level.depth + 1 });
          continue;
        }
        const list = isMd(h.name) ? notes : isPdf(h.name) ? pdfs : null;
        if (!list) continue;
        if (notes.length + pdfs.length >= MAX_FILES) return { notes, pdfs, truncated: true };
        list.push({ path, handle: h });
      }
    } catch (e) {
      // Le dossier choisi lui-même illisible (déplacé, accès retiré) : une erreur. Un sous-dossier : une partie non lue.
      if (level.depth === 0) throw e;
      truncated = true;
    }
  }
  return { notes, pdfs, truncated };
}

const byPath = (a: { path: string }, b: { path: string }) => a.path.localeCompare(b.path);

const unchanged = (f: File, before: { size: number; modified: string }) => f.size === before.size && iso(f.lastModified) === before.modified;

/** Une note : la version d'avant si sa date et sa taille n'ont pas bougé, ou si le fichier est remplacé à l'instant. */
async function readNote({ path, handle }: Listed, before: LocalNote | undefined): Promise<LocalNote | null> {
  try {
    const f = await handle.getFile();
    if (f.size > NOTE_READ_MAX) return null;
    if (before && unchanged(f, before)) return before;
    return { path, size: f.size, modified: iso(f.lastModified), content: await f.text() };
  } catch {
    return before ?? null;
  }
}

async function statSource({ path, handle }: Listed, before: LocalSource | undefined): Promise<LocalSource | null> {
  try {
    const f = await handle.getFile();
    if (before && unchanged(f, before)) return before;
    return { path, name: handle.name, size: f.size, modified: iso(f.lastModified), open: () => handle.getFile() };
  } catch {
    return before ?? null;
  }
}

const sameItems = <T,>(a: readonly T[], b: readonly T[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * Le dossier que l'étudiant a relié à ce cours, lu entier, quels que soient son nom et son contenu. `before` : la
 * lecture précédente du même dossier ; seuls les fichiers dont la date ou la taille a changé sont rouverts, et
 * `before` lui-même est rendu si rien n'a changé (rien à redessiner). Échoue si le dossier n'est plus lisible.
 */
export async function readCourseFolder(dir: DirHandle, before: LocalCourseFolder | null = null): Promise<LocalCourseFolder> {
  const listed = await listFiles(dir);
  const noteBefore = new Map(before?.notes.map((n) => [n.path, n]));
  const sourceBefore = new Map(before?.sources.map((s) => [s.path, s]));
  const read = await Promise.all(listed.notes.map((l) => readNote(l, noteBefore.get(l.path))));
  const stat = await Promise.all(listed.pdfs.map((l) => statSource(l, sourceBefore.get(l.path))));
  const notes = read.filter((n) => n !== null).sort(byPath);
  const sources = stat.filter((s) => s !== null).sort(byPath);
  const truncated = listed.truncated || notes.length < read.length || sources.length < stat.length;
  if (before && before.name === dir.name && before.truncated === truncated && sameItems(before.notes, notes) && sameItems(before.sources, sources)) return before;
  return { name: dir.name, notes, sources, truncated };
}

/** Dossiers proposés au plus, quand aucun ne correspond au cours. */
const MAX_OFFERED = 12;

/** Un nom (dossier, ou `matiere:` d'un README) désigne-t-il ce cours ? Son code, son nom, ou un nom qui commence par le code. */
function namesCourse(s: string | null, course: CourseRef): boolean {
  const k = key(s);
  const code = key(course.code);
  return !!k && (k === code || k === key(course.name) || (code.length >= 3 && k.startsWith(code)));
}

/**
 * Le dossier du cours dans le dossier choisi (la racine si c'est elle-même un dossier de cours, sinon ses
 * sous-dossiers) : celui dont le nom — ou le `matiere:` de son README — correspond au code ou au nom du cours
 * Cortex ouvert (un nom de dossier qui commence par le code compte aussi : « CS-202 Systèmes »). Jamais un autre :
 * le dossier choisi est gardé pour tous les cours, il ne doit pas montrer ni envoyer les fichiers d'un cours
 * dans un autre. Sinon, les dossiers de cours trouvés (à défaut, les sous-dossiers), à relier par un choix explicite.
 * `dir` : le dossier du cours, à relire seul ensuite (`readCourseFolder`).
 */
export async function openLocalCourse(root: DirHandle, course: CourseRef, before: LocalCourseFolder | null = null): Promise<OpenResult> {
  const { rootEntries, courses, rootIsCourse } = await courseDirs(root);
  const found = async (dir: DirHandle): Promise<OpenResult> => ({ status: "found", dir, folder: await readCourseFolder(dir, before) });
  for (const c of courses) {
    if (namesCourse(c.dir.name, course) || namesCourse(await matiereOf(c.entries), course)) return found(c.dir);
  }
  // Un dossier au nom du cours l'est aussi sans README ni notes/ (des PDF seulement).
  const dirs = rootIsCourse ? [] : rootEntries.filter((h) => h.kind === "directory");
  const named = dirs.find((d) => namesCourse(d.name, course));
  if (named) return found(named);
  return { status: "not_found", folders: (courses.length ? courses.map((c) => c.dir) : dirs).slice(0, MAX_OFFERED) };
}

const typeOf = (n: LocalNote): NoteType => {
  const t = parseHeader(n.content)?.type;
  return t && t !== "conflit" && (NOTE_TYPES as readonly string[]).includes(t) ? (t as NoteType) : typeForPath(n.path);
};
const weekOf = (n: LocalNote): number | null => {
  const s = parseHeader(n.content)?.semaine;
  return s && /^\d{1,2}$/.test(s) ? Number(s) : null;
};

/** Les noms que la fiche de l'étudiant donne à ses fichiers clés (`courses.<id>.files.*`), relatifs au dossier du cours. */
export type KeyFiles = Partial<Record<KeyNoteRole, string | null>>;

/**
 * La liste des notes (ordre du dossier matière) et, si `path` est donné (sinon la première), cette note rendue. Le
 * journal d'erreurs et « à revoir » sont reconnus sous le nom de l'étudiant (fiche > habituel > deviné), comme sur
 * le serveur ; les règles classées viennent du journal, texte libre compris.
 */
export function localFolderView(folder: Pick<LocalCourseFolder, "notes">, path?: string | null, keyFiles: KeyFiles = {}): LocalFolderView {
  const paths = folder.notes.map((n) => n.path);
  const picked = KEY_NOTE_ROLES.map((role) => ({ usual: USUAL_PATH[role], path: pickKeyNote(role, { alias: keyFiles[role], paths }).path }));
  const named = new Map(picked.filter((p) => p.path !== p.usual).map((p) => [p.path, p.usual]));
  const notes = folderEntries(folder.notes.map((n) => ({ path: n.path, type: typeOf(n), semaine: weekOf(n), updated_at: n.modified })), named);
  const entry = notes.find((e) => e.path === path) ?? notes[0];
  const note = entry && folder.notes.find((n) => n.path === entry.path);
  const errorLog = picked[KEY_NOTE_ROLES.indexOf("error_log")].path;
  return {
    notes,
    file: note ? { path: note.path, type: entry.type, modified: note.modified, ...renderNote(note.path, note.content, errorLog) } : null,
  };
}

/** Un cours de l'app et le dossier que l'étudiant lui a relié. */
export type LinkedCourse = { course: CourseRef; dir: DirHandle };

async function semesterCourse(c: Candidate, course: CourseRef | null): Promise<SemesterCourse> {
  const notesDir = c.entries.find((h): h is DirHandle => h.kind === "directory" && h.name === "notes");
  const progressFile = notesDir && (await children(notesDir)).find((h): h is FileHandle => h.kind === "file" && h.name === "avancement.md");
  const progress = progressFile ? await readText(progressFile).catch(() => null) : null;
  const entry = progress ? lastEntry(progress.content) : null;
  const matiere = (await matiereOf(c.entries)) ?? (course && (course.code || course.name));
  return { folder: c.dir.name, matiere, progress: entry, next: nextOf(entry), modified: progress?.modified ?? null };
}

/**
 * Le semestre depuis l'ordinateur : le plan du jour (README de la racine `Cortex/`) et l'avancement de chaque cours —
 * ceux reliés par leur propre dossier d'abord, puis ceux de la racine commune qui ne sont pas déjà comptés.
 */
export async function readLocalSemester(root: DirHandle | null, linked: readonly LinkedCourse[] = []): Promise<LocalSemester> {
  const out: SemesterCourse[] = [];
  const read: LinkedCourse[] = [];
  for (const l of linked) {
    // Un dossier relié déplacé ou supprimé n'empêche pas de lire les autres, ni sa copie dans la racine.
    const c = await children(l.dir).then((entries) => semesterCourse({ dir: l.dir, entries }, l.course), () => null);
    if (c) { out.push(c); read.push(l); }
  }
  const common = root && await courseDirs(root).catch(() => null);
  if (!common) return { plan: null, courses: out };
  const { rootEntries, courses, rootIsCourse } = common;
  const rootReadme = rootIsCourse ? undefined : rootEntries.find((h): h is FileHandle => h.kind === "file" && isReadme(h.name));
  const plan = rootReadme ? (await readText(rootReadme).catch(() => null))?.content.trim() || null : null;
  for (const c of courses) {
    const matiere = await matiereOf(c.entries);
    const counted = await Promise.all(read.map(async (l) =>
      namesCourse(c.dir.name, l.course) || namesCourse(matiere, l.course) || !!(await l.dir.isSameEntry?.(c.dir))));
    if (!counted.includes(true)) out.push(await semesterCourse(c, null));
  }
  return { plan, courses: out };
}

export type SendItem = {
  path: string; name: string; size: number;
  /** Devinée du nom et du dossier (lib/source-category) ; l'étudiant peut la changer avant l'envoi. */
  category: GuessedCategory;
  /** `same_name` : ce nom est déjà sur Cortex, mais plusieurs PDF du dossier le portent ; lequel, seul l'étudiant le sait. */
  status: "new" | "same_name" | "on_cortex" | "too_large";
};

/** Le nom sous lequel le dépôt range un fichier (lib/source-name), sans extension ni casse. */
const storedStem = (name: string) => safeStem(name).toLowerCase();

/**
 * Les PDF du dossier qui peuvent partir sur Cortex, avec leur catégorie devinée et leur état : déjà sur Cortex
 * (même nom une fois assaini comme au dépôt, casse ignorée), trop gros pour le dépôt, ou nouveau.
 */
export function sendPlan(sources: Array<Pick<LocalSource, "path" | "name" | "size">>, onCortex: readonly string[]): SendItem[] {
  const known = new Set(onCortex.map((n) => storedStem(n.split("/").pop()!)));
  const count = new Map<string, number>();
  for (const s of sources) count.set(storedStem(s.name), (count.get(storedStem(s.name)) ?? 0) + 1);
  const status = (s: { name: string; size: number }): SendItem["status"] => {
    const stem = storedStem(s.name);
    if (known.has(stem) && count.get(stem) === 1) return "on_cortex";
    return s.size > SEND_MAX_BYTES ? "too_large" : known.has(stem) ? "same_name" : "new";
  };
  return sources.map((s): SendItem => ({
    path: s.path, name: s.name, size: s.size,
    category: guessCategory(s.path),
    status: status(s),
  })).sort(byPath);
}
