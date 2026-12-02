import crypto from "node:crypto";
import { nowStr, q } from "@/db/q";
import { normalize, tokenize } from "@/lib/text";
import { NOTE_MAX_BYTES, checkNote, conflictPath, normalizeNotePath, type NoteProblem, type NoteType, noteBody, noteTitle } from "./note-format";

/**
 * COPIE DES NOTES DE L'ÉTUDIANT CHEZ CORTEX (B6-B9, méthode) — dans le schéma du cours (tenant),
 * table `course_notes`. Toutes les fonctions s'exécutent dans le cours courant (runWithCourse).
 *
 * La source de vérité est le dossier sur l'ordinateur de l'étudiant (D3). Chaque copie porte son
 * `origin` :
 *   - « local »  : arrivée par sync_course, l'ordinateur a cette version ;
 *   - « cortex » : écrite ici (write_course_file, session sans fichiers locaux) ou mise de côté par un
 *                  conflit ; l'ordinateur ne l'a PAS encore. start_session la liste dans `to_pull` :
 *                  l'assistant la rapatrie (get_course_file), puis la renvoie par sync_course (accusé).
 * Conflit (B7) : une version « cortex » non rapatriée ET une version locale différente. La plus
 * récente garde le chemin, l'autre est gardée en `<nom>.conflit-<AAAA-MM-JJ>.md` : jamais de perte.
 */

export type NoteOrigin = "local" | "cortex";
export type NoteMeta = {
  path: string; type: NoteType; matiere: string; semaine: number | null; maj: string;
  hash: string; bytes: number; updated_at: string; mtime: string | null; origin: NoteOrigin;
};
export type Note = NoteMeta & { content: string };

/** Bornes d'un cours et d'un appel (le corps d'un appel MCP est lui-même borné à 256 Kio). */
export const NOTES_MAX_FILES = 400;
export const NOTES_MAX_COURSE_BYTES = 20 * 1024 * 1024;
export const SYNC_MAX_FILES = 40;
export const SYNC_MAX_BYTES = 200 * 1024;

export class NotesError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
    this.name = "NotesError";
  }
}

const sha256 = (s: string) => crypto.createHash("sha256").update(s, "utf8").digest("hex");
const COLS = "path, type, matiere, semaine, maj, hash, bytes, updated_at, mtime, origin";
type Row = Omit<NoteMeta, "semaine" | "bytes"> & { semaine: number | null; bytes: number };
const meta = (r: Row): NoteMeta => ({ ...r, semaine: r.semaine == null ? null : Number(r.semaine), bytes: Number(r.bytes) });

/** Date ISO d'un mtime donné par le client, ou null si illisible. */
function isoOrNull(raw: string | undefined): string | null {
  if (!raw) return null;
  const t = Date.parse(raw);
  return Number.isFinite(t) ? new Date(t).toISOString().slice(0, 19).replace("T", " ") : null;
}

async function ready(): Promise<void> {
  await q.ensureTable("course_notes");
  await q.ensureColumns("course_notes", ["text_norm"]);
}

export async function listNotes(): Promise<NoteMeta[]> {
  await ready();
  return (await q.all<Row>(`SELECT ${COLS} FROM course_notes ORDER BY path`)).map(meta);
}

/** Toutes les notes du cours, contenu compris (export). */
export async function readAllNotes(): Promise<Note[]> {
  await ready();
  return (await q.all<Row & { content: string }>(`SELECT ${COLS}, content FROM course_notes ORDER BY path`)).map((r) => ({ ...meta(r), content: r.content }));
}

export async function readNote(rawPath: string): Promise<Note | null> {
  const n = normalizeNotePath(rawPath);
  if ("problem" in n) throw new NotesError(400, n.problem.code, n.problem.message);
  await ready();
  const r = await q.get<Row & { content: string }>(`SELECT ${COLS}, content FROM course_notes WHERE path = ?`, n.path);
  return r ? { ...meta(r), content: r.content } : null;
}

async function put(path: string, content: string, origin: NoteOrigin, mtime: string | null, at: string): Promise<void> {
  const c = checkNote(path, content);
  if ("problem" in c) throw new NotesError(400, c.problem.code, c.problem.message);
  await q.run(
    `INSERT INTO course_notes (path, content, type, matiere, semaine, maj, hash, bytes, updated_at, mtime, origin, text_norm) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT (path) DO UPDATE SET content = excluded.content, type = excluded.type, matiere = excluded.matiere, semaine = excluded.semaine,
         maj = excluded.maj, hash = excluded.hash, bytes = excluded.bytes, updated_at = excluded.updated_at, mtime = excluded.mtime, origin = excluded.origin,
         text_norm = excluded.text_norm`,
    c.path, content, c.header.type, c.header.matiere, c.header.semaine, c.header.maj, sha256(content), Buffer.byteLength(content, "utf8"), at, mtime, origin, normalize(content),
  );
}

/** `body` : la note sans son en-tête YAML (un extrait ne montre jamais l'en-tête). */
export type NoteHit = { path: string; type: NoteType; title: string | null; body: string };

/**
 * Recherche dans la copie des notes (B22) : tous les mots, sans accents ni casse, sur l'ombre
 * `text_norm` ; les plus récentes d'abord. Les copies mises de côté par un conflit n'y sont pas
 * (la version gardée au chemin suffit). Une note copiée avant l'ombre la reçoit ici.
 */
export async function searchNotes(query: string, limit = 10): Promise<NoteHit[]> {
  const terms = [...new Set(tokenize(query, 2))].slice(0, 8);
  if (!terms.length) return [];
  await ready();
  for (let i = 0; i < NOTES_MAX_FILES; i += 50) {
    const stale = await q.all<{ path: string; content: string }>(`SELECT path, content FROM course_notes WHERE text_norm IS NULL LIMIT 50`);
    for (const r of stale) await q.run(`UPDATE course_notes SET text_norm = ? WHERE path = ?`, normalize(r.content), r.path);
    if (stale.length < 50) break;
  }
  // Les termes ne gardent que lettres et chiffres : aucun joker de LIKE ne peut s'y glisser.
  const rows = await q.all<{ path: string; type: NoteType; content: string }>(
    `SELECT path, type, content FROM course_notes WHERE type <> 'conflit' AND ${terms.map(() => "text_norm LIKE ?").join(" AND ")} ORDER BY updated_at DESC, path LIMIT ?`,
    ...terms.map((t) => `%${t}%`), limit,
  );
  return rows.map((r) => ({ path: r.path, type: r.type, title: noteTitle(r.content), body: noteBody(r.content) }));
}

/** Place restante dans le cours pour `adding` octets de plus sur `newFiles` fichiers nouveaux. */
async function checkRoom(newFiles: number, addingBytes: number): Promise<void> {
  const t = await q.get<{ n: number; b: number }>(`SELECT count(*) n, coalesce(sum(bytes), 0) b FROM course_notes`);
  if (Number(t?.n ?? 0) + newFiles > NOTES_MAX_FILES) throw new NotesError(413, "notes_full", `A course keeps ${NOTES_MAX_FILES} note files at most.`);
  if (Number(t?.b ?? 0) + addingBytes > NOTES_MAX_COURSE_BYTES) throw new NotesError(413, "notes_full", `A course keeps ${NOTES_MAX_COURSE_BYTES / 1024 / 1024} MB of notes at most.`);
}

/** `base_hash` = empreinte de la copie de Cortex sur laquelle le fichier local repose (rapatriée ou synchronisée) : l'égalité lève le conflit. */
export type SyncFile = { path: string; content: string; hash?: string; mtime?: string; base_hash?: string };
export type SyncReport = {
  stored: string[];
  unchanged: string[];
  conflicts: Array<{ path: string; kept_as: string; winner: "local" | "cortex" }>;
  rejected: NoteProblem[];
  warnings: NoteProblem[];
  to_pull: Array<{ path: string; hash: string; updated_at: string }>;
};

/**
 * B8 : copie des fichiers changés sur l'ordinateur. Idempotente (même contenu = « unchanged »),
 * bornée, refuse les binaires et les chemins hors du format B5. Un fichier refusé n'empêche pas
 * les autres. Renvoie ce que l'ordinateur doit rapatrier (`to_pull`).
 */
export async function syncNotes(files: SyncFile[]): Promise<SyncReport> {
  if (files.length > SYNC_MAX_FILES) throw new NotesError(413, "sync_too_many", `Send ${SYNC_MAX_FILES} files per call at most; split the rest into further calls.`);
  const total = files.reduce((s, f) => s + Buffer.byteLength(f.content ?? "", "utf8"), 0);
  if (total > SYNC_MAX_BYTES) throw new NotesError(413, "sync_too_large", `Send ${SYNC_MAX_BYTES / 1024} KB per call at most; split into further calls.`);
  await ready();
  const report: SyncReport = { stored: [], unchanged: [], conflicts: [], rejected: [], warnings: [], to_pull: [] };
  const seen = new Set<string>();
  for (const f of files) {
    const c = checkNote(f.path, f.content ?? "");
    if ("problem" in c) { report.rejected.push(c.problem); continue; }
    if (seen.has(c.path)) { report.rejected.push({ path: c.path, code: "path_invalid", message: "Same path sent twice in one call." }); continue; }
    seen.add(c.path);
    report.warnings.push(...c.warnings);
    const hash = sha256(f.content);
    if (f.hash && f.hash.toLowerCase() !== hash) {
      report.warnings.push({ path: c.path, code: "header_invalid", message: "The hash sent does not match the content received; the content received was kept." });
    }
    const mtime = isoOrNull(f.mtime);
    const now = nowStr();
    await q.tx(async () => {
      const cur = await q.get<{ hash: string; origin: NoteOrigin; updated_at: string; content: string; bytes: number }>(
        `SELECT hash, origin, updated_at, content, bytes FROM course_notes WHERE path = ?`, c.path,
      );
      if (cur && cur.hash === hash) {
        // L'ordinateur a cette version : une copie « cortex » est désormais rapatriée.
        if (cur.origin === "cortex") await q.run(`UPDATE course_notes SET origin = 'local', mtime = coalesce(?, mtime) WHERE path = ?`, mtime, c.path);
        report.unchanged.push(c.path);
        return;
      }
      // Version locale faite À PARTIR de la copie d'ici (rapatriée puis modifiée) : pas de conflit.
      if (!cur || cur.origin === "local" || (f.base_hash && f.base_hash.toLowerCase() === cur.hash)) {
        await checkRoom(cur ? 0 : 1, Buffer.byteLength(f.content, "utf8") - Number(cur?.bytes ?? 0));
        await put(c.path, f.content, "local", mtime, now);
        report.stored.push(c.path);
        return;
      }
      // Conflit : la copie d'ici n'a jamais été rapatriée et l'ordinateur a autre chose.
      const taken = new Set((await q.all<{ path: string }>(`SELECT path FROM course_notes`)).map((r) => r.path));
      const keptAs = conflictPath(c.path, now.slice(0, 10), (p) => taken.has(p) || seen.has(p));
      seen.add(keptAs);
      await checkRoom(1, Buffer.byteLength(f.content, "utf8"));
      const localWins = (mtime ?? now) >= cur.updated_at;
      if (localWins) {
        await put(keptAs, cur.content, "cortex", null, now);
        await put(c.path, f.content, "local", mtime, now);
      } else {
        await put(keptAs, f.content, "cortex", mtime, now);
      }
      report.conflicts.push({ path: c.path, kept_as: keptAs, winner: localWins ? "local" : "cortex" });
    });
  }
  const accepted = files.length - report.rejected.length;
  if (accepted > 0) {
    await q.ensureTable("notes_syncs");
    await q.insert(`INSERT INTO notes_syncs (at, files) VALUES (?, ?)`, nowStr(), accepted);
  }
  report.to_pull = await toPull();
  return report;
}

/**
 * Date de la dernière synchro depuis l'ordinateur (B24) : le dernier appel qui a accepté un fichier ; pour une
 * copie d'avant ce journal des appels, la dernière note reçue de l'ordinateur.
 */
export async function lastSync(): Promise<string | null> {
  await ready();
  await q.ensureTable("notes_syncs");
  const call = await q.get<{ at: string | null }>(`SELECT max(at) at FROM notes_syncs`);
  if (call?.at) return call.at;
  const note = await q.get<{ at: string | null }>(`SELECT max(updated_at) at FROM course_notes WHERE origin = 'local' AND type <> 'conflit'`);
  return note?.at ?? null;
}

/** Copies que l'ordinateur n'a pas encore (écrites ici ou mises de côté par un conflit). */
export async function toPull(): Promise<SyncReport["to_pull"]> {
  await ready();
  return q.all(`SELECT path, hash, updated_at FROM course_notes WHERE origin = 'cortex' ORDER BY path`);
}

/** B7 : écriture depuis une session sans fichiers locaux. La copie devient « à rapatrier ». */
export async function writeNote(rawPath: string, content: string): Promise<{ note: NoteMeta; warnings: NoteProblem[]; created: boolean }> {
  const c = checkNote(rawPath, content);
  if ("problem" in c) throw new NotesError(400, c.problem.code, c.problem.message);
  if (Buffer.byteLength(content, "utf8") > NOTE_MAX_BYTES) throw new NotesError(413, "too_large", `Notes are limited to ${NOTE_MAX_BYTES / 1024} KB per file.`);
  await ready();
  return q.tx(async () => {
    const cur = await q.get<{ bytes: number }>(`SELECT bytes FROM course_notes WHERE path = ?`, c.path);
    await checkRoom(cur ? 0 : 1, Buffer.byteLength(content, "utf8") - Number(cur?.bytes ?? 0));
    await put(c.path, content, "cortex", null, nowStr());
    const note = (await readNote(c.path))!;
    return { note, warnings: c.warnings, created: !cur };
  });
}
