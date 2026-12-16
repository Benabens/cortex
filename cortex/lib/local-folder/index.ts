import { folderEntries, renderNote, type FolderEntry, type RenderedNote } from "@/lib/method/folder-entries";
import { NOTE_FOLDERS, NOTE_TYPES, parseHeader, typeForPath, type NoteType } from "@/lib/method/note-format";
import { lastEntry, nextOf } from "@/lib/method/progress-entry";
import { safeStem, SOURCE_MAX_BYTES } from "@/lib/source-name";
import type { DirHandle, FileHandle } from "@/lib/ux/local-file";

/**
 * LE DOSSIER CORTEX LU DANS LE NAVIGATEUR (local-first, docs/LOCAL-FIRST.md) — module sans serveur : à partir
 * d'un dossier File System Access choisi par l'étudiant (la racine `Cortex/` ou un dossier de cours), il
 * retrouve le dossier du cours, en lit les notes .md pour les afficher, liste les PDF qui peuvent partir sur
 * Cortex, et lit le plan du jour et l'avancement de chaque cours pour le semestre. Rien n'est envoyé d'ici :
 * l'envoi d'un PDF est une action explicite de la page, par la route du dépôt (`sendPlan` dit seulement quoi).
 *
 * Mêmes tri et rendu que la copie des notes sur Cortex (`folder-entries`) ; l'en-tête YAML est facultatif pour
 * l'affichage (le type vient sinon du chemin) — c'est `sync_course` qui l'exige, pas la lecture.
 * Bornes : un dossier n'est pas un disque — 2 000 entrées, 4 niveaux sous le dossier du cours, 1 Mo par note.
 */

export type LocalNote = { path: string; content: string; modified: string };
export type LocalSource = { path: string; name: string; size: number; modified: string; open(): Promise<File> };
export type LocalCourseFolder = { name: string; notes: LocalNote[]; sources: LocalSource[]; truncated: boolean };
export type CourseRef = { code?: string | null; name: string };
export type OpenResult = { status: "found"; folder: LocalCourseFolder } | { status: "not_found"; folders: string[] };

export type LocalFile = { path: string; type: NoteType; modified: string } & RenderedNote;
export type LocalFolderView = { notes: FolderEntry[]; file: LocalFile | null };

export type SemesterCourse = { folder: string; matiere: string | null; progress: string | null; next: string | null; modified: string | null };
export type LocalSemester = { plan: string | null; courses: SemesterCourse[] };

export const MAX_ENTRIES = 2_000;
export const MAX_DEPTH = 4;
export const NOTE_READ_MAX = 1024 * 1024;
/** Plafond d'un fichier envoyé : celui du dépôt de l'app (`SOURCE_MAX_BYTES`, lib/course-source). */
export const SEND_MAX_BYTES = SOURCE_MAX_BYTES;

/** Dossier d'un PDF → catégorie du dépôt (`/api/sources/add`). Les fiches et les notes restent sur l'ordinateur. */
export const SEND_CATEGORY = { annales: "past_exam", series: "exercises", cours: "lecture" } as const;
type SendFolder = keyof typeof SEND_CATEGORY;

/** Le README d'un dossier (le format écrit `README.md`, mais un `Readme.md` compte aussi). */
const isReadme = (name: string) => name.toLowerCase() === "readme.md";
const iso = (ms: number) => new Date(Number.isFinite(ms) && ms > 0 ? ms : 0).toISOString();
const hidden = (name: string) => name.startsWith(".") || name.startsWith("~$");
const isMd = (name: string) => /\.md$/i.test(name);
const isPdf = (name: string) => /\.pdf$/i.test(name);
/** Clé de comparaison d'un nom de cours : sans accents, casse, espaces ni ponctuation. */
const key = (s: string | null | undefined) => (s ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]/g, "");

async function children(dir: DirHandle): Promise<Array<DirHandle | FileHandle>> {
  const out: Array<DirHandle | FileHandle> = [];
  for await (const h of dir.values()) {
    if (hidden(h.name)) continue;
    out.push(h);
    if (out.length >= MAX_ENTRIES) break;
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
  const text = readme ? await readText(readme) : null;
  return (text && parseHeader(text.content)?.matiere) || null;
}

type Candidate = { dir: DirHandle; entries: Array<DirHandle | FileHandle> };

/** Les dossiers de cours sous la racine choisie (ou la racine elle-même si c'est un dossier de cours). */
async function courseDirs(root: DirHandle): Promise<{ rootEntries: Array<DirHandle | FileHandle>; courses: Candidate[]; rootIsCourse: boolean }> {
  const rootEntries = await children(root);
  if (looksLikeCourse(rootEntries) && !(await hasCourseChildren(rootEntries))) {
    return { rootEntries, courses: [{ dir: root, entries: rootEntries }], rootIsCourse: true };
  }
  const courses: Candidate[] = [];
  for (const h of rootEntries) {
    if (h.kind !== "directory") continue;
    const entries = await children(h);
    if (looksLikeCourse(entries)) courses.push({ dir: h, entries });
  }
  return { rootEntries, courses, rootIsCourse: false };
}

/** La racine `Cortex/` a elle aussi un README (le plan du jour) : elle n'est un cours que sans sous-dossier de cours. */
async function hasCourseChildren(entries: Array<DirHandle | FileHandle>): Promise<boolean> {
  for (const h of entries) {
    if (h.kind === "directory" && !(NOTE_FOLDERS as readonly string[]).includes(h.name) && looksLikeCourse(await children(h))) return true;
  }
  return false;
}

async function readCourse(c: Candidate): Promise<LocalCourseFolder> {
  const notes: LocalNote[] = [];
  const sources: LocalSource[] = [];
  let seen = 0;
  let truncated = false;
  const walk = async (entries: Array<DirHandle | FileHandle>, prefix: string, depth: number) => {
    for (const h of entries) {
      if (++seen > MAX_ENTRIES) { truncated = true; return; }
      const path = `${prefix}${h.name}`;
      if (h.kind === "directory") {
        // À la racine du cours, seuls les dossiers du format (B5) ; dessous, tout sous-dossier borné.
        if (depth === 0 && !(NOTE_FOLDERS as readonly string[]).includes(h.name)) continue;
        if (depth + 1 >= MAX_DEPTH) { truncated = true; continue; }
        await walk(await children(h), `${path}/`, depth + 1);
        continue;
      }
      if (depth === 0 && !isReadme(h.name)) continue;
      if (isMd(h.name)) {
        const text = await readText(h);
        if (text) notes.push({ path, ...text });
        else truncated = true;
      } else if (isPdf(h.name) && depth > 0) {
        const f = await h.getFile();
        sources.push({ path, name: h.name, size: f.size, modified: iso(f.lastModified), open: () => h.getFile() });
      }
    }
  };
  await walk(c.entries, "", 0);
  return { name: c.dir.name, notes, sources, truncated };
}

/**
 * Le dossier du cours dans le dossier choisi (la racine si c'est elle-même un dossier de cours, sinon ses
 * sous-dossiers) : celui dont le nom — ou le `matiere:` de son README — correspond au code ou au nom du cours
 * Cortex ouvert (un nom de dossier qui commence par le code compte aussi : « CS-202 Systèmes »). Jamais un autre :
 * le dossier choisi est gardé pour tous les cours, il ne doit pas montrer ni envoyer les fichiers d'un cours
 * dans un autre. Sinon, la liste des dossiers trouvés.
 */
export async function openLocalCourse(root: DirHandle, course: CourseRef): Promise<OpenResult> {
  const { courses } = await courseDirs(root);
  const code = key(course.code);
  const name = key(course.name);
  const wanted = (s: string | null) => {
    const k = key(s);
    return !!k && (k === code || k === name || (code.length >= 3 && k.startsWith(code)));
  };
  for (const c of courses) {
    if (wanted(c.dir.name) || wanted(await matiereOf(c.entries))) return { status: "found", folder: await readCourse(c) };
  }
  return { status: "not_found", folders: courses.map((c) => c.dir.name) };
}

const typeOf = (n: LocalNote): NoteType => {
  const t = parseHeader(n.content)?.type;
  return t && t !== "conflit" && (NOTE_TYPES as readonly string[]).includes(t) ? (t as NoteType) : typeForPath(n.path);
};
const weekOf = (n: LocalNote): number | null => {
  const s = parseHeader(n.content)?.semaine;
  return s && /^\d{1,2}$/.test(s) ? Number(s) : null;
};

/** La liste des notes (ordre du dossier matière) et, si `path` est donné (sinon la première), cette note rendue. */
export function localFolderView(folder: Pick<LocalCourseFolder, "notes">, path?: string | null): LocalFolderView {
  const byPath = new Map(folder.notes.map((n) => [n.path, n]));
  const notes = folderEntries(folder.notes.map((n) => ({ path: n.path, type: typeOf(n), semaine: weekOf(n), updated_at: n.modified })));
  const wanted = path && notes.some((e) => e.path === path) ? path : notes[0]?.path;
  const note = wanted ? byPath.get(wanted) : undefined;
  return {
    notes,
    file: note ? { path: note.path, type: typeOf(note), modified: note.modified, ...renderNote(note.path, note.content) } : null,
  };
}

/** Le semestre depuis le dossier : le plan du jour (README de la racine `Cortex/`) et l'avancement de chaque cours. */
export async function readLocalSemester(root: DirHandle): Promise<LocalSemester> {
  const { rootEntries, courses, rootIsCourse } = await courseDirs(root);
  const rootReadme = rootIsCourse ? undefined : rootEntries.find((h): h is FileHandle => h.kind === "file" && isReadme(h.name));
  const plan = rootReadme ? (await readText(rootReadme))?.content.trim() || null : null;
  const out: SemesterCourse[] = [];
  for (const c of courses) {
    const notesDir = c.entries.find((h): h is DirHandle => h.kind === "directory" && h.name === "notes");
    const progressFile = notesDir && (await children(notesDir)).find((h): h is FileHandle => h.kind === "file" && h.name === "avancement.md");
    const progress = progressFile ? await readText(progressFile) : null;
    const entry = progress ? lastEntry(progress.content) : null;
    out.push({ folder: c.dir.name, matiere: await matiereOf(c.entries), progress: entry, next: nextOf(entry), modified: progress?.modified ?? null });
  }
  return { plan, courses: out };
}

export type SendItem = {
  path: string; name: string; size: number;
  category: (typeof SEND_CATEGORY)[SendFolder];
  status: "new" | "on_cortex" | "too_large";
};

/** Le nom sous lequel le dépôt range un fichier (lib/source-name), sans extension ni casse. */
const storedStem = (name: string) => safeStem(name).toLowerCase();

/**
 * Les PDF du dossier qui peuvent partir sur Cortex, avec leur catégorie de dépôt et leur état : déjà sur Cortex
 * (même nom une fois assaini comme au dépôt, casse ignorée), trop gros pour le dépôt, ou nouveau. Les PDF de `fiches/` restent sur l'ordinateur.
 */
export function sendPlan(sources: Array<Pick<LocalSource, "path" | "name" | "size">>, onCortex: readonly string[]): SendItem[] {
  const known = new Set(onCortex.map((n) => storedStem(n.split("/").pop()!)));
  const items: SendItem[] = [];
  for (const s of sources) {
    const top = s.path.split("/")[0];
    if (!(top in SEND_CATEGORY)) continue;
    items.push({
      path: s.path, name: s.name, size: s.size,
      category: SEND_CATEGORY[top as SendFolder],
      status: known.has(storedStem(s.name)) ? "on_cortex" : s.size > SEND_MAX_BYTES ? "too_large" : "new",
    });
  }
  return items.sort((a, b) => a.path.localeCompare(b.path));
}
