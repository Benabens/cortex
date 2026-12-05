import path from "node:path";
import { trackServerEvent } from "@/lib/analytics/posthog";
import { authAll, authGet, authRun, authTx } from "@/db/auth-store";
import { runWithCourse } from "@/db/client";
import { runWithUser } from "@/db/context";
import { nowStr } from "@/db/q";
import { SOURCE_CATEGORIES, SOURCE_FILE_EXTENSIONS, SOURCE_MAX_BYTES, SourceError, addFileSource, type SavedSource, type SourceCategory } from "@/lib/course-source";
import { ensureCoursesLoaded, ownsCourse } from "@/lib/courses";
import { digest, newSecret } from "@/lib/oauth/secrets";
import { checkIndexQuota } from "@/lib/originals/index-quota";
import { transitHours } from "@/lib/originals/intake";
import type { OriginalsHome } from "@/lib/originals/policy";
import { checkStorage } from "@/lib/storage-quota";
import { UserFacingError, errorText } from "@/lib/i18n/user-error";

/**
 * UPLOAD PAR L'ASSISTANT (B10) — les supports d'un cours sont souvent derrière une connexion
 * (plateforme de cours) : le serveur ne peut pas les lire, l'assistant de l'étudiant si, depuis
 * son shell (Claude Code, Codex) ou le navigateur de l'étudiant. Il demande un ticket par
 * l'outil MCP request_upload, puis envoie le fichier à l'URL rendue :
 *
 *   curl -T cours.pdf <url>                 (PUT, corps brut)
 *   curl -F file=@cours.pdf <url>           (POST multipart)
 *   fetch(url, { method: "PUT", body })     (navigateur, CORS ouvert : aucun cookie n'y sert)
 *
 * Le ticket est l'autorisation : un secret opaque à usage unique (seule son empreinte est en
 * base), lié au compte, au cours, au nom du fichier et à sa catégorie, valable UPLOAD_TTL_S.
 * Le fichier suit ensuite EXACTEMENT le chemin d'un dépôt dans l'app (addFileSource : formats,
 * signature PDF, plafond, dédoublonnage, originaux d'un compte gratuit en transit), précédé des
 * mêmes contrôles de stockage que la route /api/sources/add.
 */

/** 30 min : l'assistant télécharge souvent le fichier depuis la plateforme de cours entre les deux. */
export const UPLOAD_TTL_S = 30 * 60;
/** Envois en attente (ticket ouvert) par compte. */
export const MAX_OPEN_UPLOADS = 20;
/** Chemin public de la route (proxy.ts le laisse passer sans session : le ticket fait foi). */
export const UPLOAD_PATH = "/api/upload/";

/** Forme d'un ticket (`newSecret("up")`) : tout autre chemin est refusé avant la base. */
const TICKET_RE = /cx_up_[A-Za-z0-9_-]{20,80}/;
const TICKET_INVALID = "This upload link is invalid, expired or already used. Ask for a new one with request_upload.";

/** Refus adressé à l'assistant (anglais, comme les textes des outils MCP). */
export class UploadError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
    this.name = "UploadError";
  }
}

export type UploadTicket = { token: string; url: string; expiresAt: string; maxBytes: number; filename: string; category: SourceCategory | null };

/** Nom de fichier gardé tel quel s'il est sain ; l'extension décide du format accepté. */
export function cleanUploadName(raw: string): string {
  const base = path.basename(raw.normalize("NFC").replace(/\\/g, "/")).replace(/[\u0000-\u001f]/g, "").trim();
  const ext = path.extname(base).toLowerCase();
  if (!base || base.startsWith(".") || base.length > 160) throw new UploadError(400, "invalid_name", "Give a file name such as \"serie-3.pdf\" (160 characters at most).");
  if (!(SOURCE_FILE_EXTENSIONS as readonly string[]).includes(ext)) throw new UploadError(415, "unsupported_type", `Unsupported file type “${ext || "none"}”: PDF, Markdown, text or HTML only.`);
  return base;
}

/**
 * Émet un ticket pour un cours DU COMPTE (vérifié par l'appelant : outil MCP sous inCourse).
 * `category` absente : devinée du nom du fichier à la réception, comme un dépôt de dossier dans l'app.
 */
export async function issueUpload(a: { userId: string; courseId: string; filename: string; category?: SourceCategory; origin: string }): Promise<UploadTicket> {
  const filename = cleanUploadName(a.filename);
  if (a.category && !(SOURCE_CATEGORIES as readonly string[]).includes(a.category)) throw new UploadError(400, "invalid_category", "Unknown category.");
  await purgeStale();
  // Borne ce qu'un compte peut garder en attente (tickets, et morceaux base64 en base) : de quoi
  // demander d'un coup les fichiers d'une collecte, pas de quoi remplir la base.
  const open = await authGet<{ n: number }>(`SELECT count(*) n FROM upload_tickets WHERE user_id = ? AND used_at IS NULL AND expires_at > ?`, a.userId, nowStr());
  if (Number(open?.n ?? 0) >= MAX_OPEN_UPLOADS) {
    throw new UploadError(429, "too_many_uploads", `${MAX_OPEN_UPLOADS} uploads at most can be pending at once: send the files already requested, or wait for their URLs to expire (${UPLOAD_TTL_S / 60} minutes).`);
  }
  const token = newSecret("up");
  const expiresAt = nowStr(UPLOAD_TTL_S * 1000);
  await authRun(
    `INSERT INTO upload_tickets (token_hash, user_id, course, filename, category, created_at, expires_at) VALUES (?,?,?,?,?,?,?)`,
    digest(token), a.userId, a.courseId, filename, a.category ?? null, nowStr(), expiresAt,
  );
  return { token, url: `${a.origin.replace(/\/$/, "")}${UPLOAD_PATH}${token}`, expiresAt, maxBytes: SOURCE_MAX_BYTES, filename, category: a.category ?? null };
}

/** Tickets expirés depuis un jour et morceaux abandonnés (purge au fil des envois). */
async function purgeStale(): Promise<void> {
  // Morceaux d'un ticket qui n'est plus ouvert (utilisé, expiré, effacé) : rien ne les assemblera plus.
  await authRun(`DELETE FROM upload_chunks WHERE token_hash NOT IN (SELECT token_hash FROM upload_tickets WHERE used_at IS NULL AND expires_at > ?)`, nowStr());
  await authRun(`DELETE FROM upload_tickets WHERE expires_at < ?`, nowStr(-86400_000));
}

type TicketRow = { user_id: string; course: string; filename: string; category: SourceCategory | null };

/**
 * Réserve le ticket (usage unique) : deux envois simultanés ne passent pas tous les deux.
 * Un refus du fichier lui-même (format, PDF invalide, trop gros) le rend : l'assistant
 * corrige et renvoie à la même URL tant qu'elle n'a pas expiré.
 */
async function claim(token: string): Promise<TicketRow> {
  if (TICKET_RE.exec(token)?.[0] !== token) throw new UploadError(404, "ticket_invalid", TICKET_INVALID);
  const now = nowStr();
  const row = await authTx((tx) => tx.get<TicketRow>(
    `UPDATE upload_tickets SET used_at = ? WHERE token_hash = ? AND used_at IS NULL AND expires_at > ? RETURNING user_id, course, filename, category`,
    now, digest(token), now,
  ));
  if (!row) throw new UploadError(404, "ticket_invalid", TICKET_INVALID);
  return row;
}

async function release(token: string): Promise<void> {
  await authRun(`UPDATE upload_tickets SET used_at = NULL WHERE token_hash = ? AND stored_as IS NULL`, digest(token));
}

export type UploadReceipt = SavedSource & { course: string; indexing: "started" | "running" | "not_started" };

/** Ingestion du cours, comme après un dépôt dans l'app (démarre un process enfant). */
async function startCourseIngest(courseId: string): Promise<UploadReceipt["indexing"]> {
  const { startIngest } = await import("@/lib/jobs");
  return startIngest(courseId);
}

let startIngest = startCourseIngest;
/** (tests) remplace le lancement de l'ingestion. */
export function setIngestStarterForTests(fn: ((courseId: string) => Promise<UploadReceipt["indexing"]>) | null): void {
  startIngest = fn ?? startCourseIngest;
}

/**
 * Un support vient d'arriver hors de l'app (ticket ou add_course_source) : son texte est indexé tout de
 * suite, gratuitement (aucun modèle), quel que soit le compte, pour que les outils de la méthode (énoncés,
 * recherche, indices) le lisent sans attendre prepare_course, qui reste l'analyse payante du cours.
 */
export function indexNewMaterial(courseId: string): Promise<UploadReceipt["indexing"]> {
  return startIngest(courseId);
}

/** Réponse lisible par l'assistant après un dépôt (anglais, comme les outils MCP). */
export function receiptMessage(r: UploadReceipt): string {
  return `Stored in the course (${r.folder}/${r.name}). ${indexingNote(r.indexing, r.home)}`;
}

/**
 * Ce que l'assistant doit savoir de l'indexation d'un fichier déposé hors de l'app (ticket ou
 * add_course_source). Compte gratuit : l'original n'est gardé qu'en transit, le temps d'indexer.
 */
export function indexingNote(state: UploadReceipt["indexing"], home: OriginalsHome): string {
  const free = home === "local";
  const head = free ? "Free account: Cortex keeps only the text index of this material, not the file (Premium keeps originals in the cloud). " : "";
  if (state === "running") return `${head}It will be indexed by the ingestion already running.`;
  if (state === "started") return `${head}Its indexing has started (free).`;
  return free
    ? `${head}Indexing could not start now: call prepare_course within ${transitHours()} hours, or the material will have to be added again.`
    : "Indexing could not start now; it will run when the course is prepared (prepare_course).";
}

/**
 * Reçoit le fichier d'un ticket. `read(maxBytes)` lit le corps (borné) ; il n'est appelé
 * qu'une fois le ticket réservé et le stockage vérifié, pour ne rien lire d'un envoi refusé.
 */
export async function receiveUpload(
  token: string,
  read: (maxBytes: number) => Promise<{ data: Buffer; contentType: string } | null>,
): Promise<UploadReceipt> {
  const t = await claim(token);
  try {
    await ensureCoursesLoaded();
    if (!ownsCourse(t.user_id, t.course)) throw new UploadError(404, "course_gone", "The course of this upload link no longer exists.");
    return await runWithUser(t.user_id, () => runWithCourse(t.course, async () => {
      // Refus avant de lire le corps (comme /api/sources/add) ; addFileSource revérifie avec la vraie taille.
      const storage = await checkStorage(t.user_id, 1);
      if (storage) throw new UploadError(storage.status, storage.code, errorText("en", storage));
      const indexFull = await checkIndexQuota(t.user_id);
      if (indexFull) throw new UploadError(indexFull.status, indexFull.code, errorText("en", indexFull));
      const body = await read(SOURCE_MAX_BYTES);
      if (!body || !body.data.length) throw new UploadError(400, "no_file", "The request carried no file: send the bytes as the body (PUT) or as the multipart field “file” (POST).");
      const saved = await addFileSource(t.course, { name: t.filename, data: body.data, category: t.category ?? undefined, contentType: body.contentType });
      await authRun(`UPDATE upload_tickets SET stored_as = ? WHERE token_hash = ?`, `${saved.folder}/${saved.name}`, digest(token));
      trackServerEvent("source_uploaded", t.user_id, { count: 1, via: "mcp" });
      return { ...saved, course: t.course, indexing: await indexNewMaterial(t.course) };
    }));
  } catch (e) {
    // Le fichier lui-même est refusé (format, taille, quota, corps illisible) : le ticket reste valable.
    const refusedFile = e instanceof SourceError || e instanceof UserFacingError || (e instanceof UploadError && e.code !== "course_gone");
    if (refusedFile) await release(token).catch(() => {});
    throw e;
  }
}

/**
 * Secours sans shell ni navigateur : le fichier arrive en base64, par morceaux, dans les appels d'outil.
 * Le modèle recopie chaque caractère (≈ 3 caractères par jeton) : réservé aux PETITS fichiers, un
 * corrigé d'une ou deux pages. 16 000 caractères ≈ 5 000 jetons par appel, 256 Ko ≈ 22 appels.
 */
export const CHUNK_MAX_CHARS = 16_000;
export const CHUNKED_MAX_BYTES = 256 * 1024;
const CHUNK_MAX_PARTS = Math.ceil((CHUNKED_MAX_BYTES * 4) / 3 / CHUNK_MAX_CHARS) + 1;

/** Le secret d'un ticket, tiré de l'URL rendue par request_upload (ou donné seul). */
export function tokenOfUploadUrl(urlOrToken: string): string {
  const m = TICKET_RE.exec(urlOrToken);
  if (!m) throw new UploadError(400, "ticket_invalid", "Pass the upload_url returned by request_upload.");
  return m[0];
}

export type ChunkOutcome = { received: number; parts: number; receipt: UploadReceipt | null };

/**
 * Range un morceau ; quand tous sont là, assemble et dépose comme un envoi normal (receiveUpload).
 * Le ticket doit appartenir au compte de l'appel : une URL d'un autre compte est « introuvable ».
 */
export async function putChunk(
  userId: string, urlOrToken: string, part: number, parts: number, dataB64: string,
): Promise<ChunkOutcome> {
  const token = tokenOfUploadUrl(urlOrToken);
  const data = dataB64.replace(/\s+/g, "");
  if (!Number.isInteger(parts) || parts < 1 || parts > CHUNK_MAX_PARTS) throw new UploadError(400, "chunk_invalid", `parts must be between 1 and ${CHUNK_MAX_PARTS} (files of ${CHUNKED_MAX_BYTES / 1024} KB at most this way).`);
  if (!Number.isInteger(part) || part < 0 || part >= parts) throw new UploadError(400, "chunk_invalid", "part must be between 0 and parts − 1.");
  if (!data || data.length > CHUNK_MAX_CHARS || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) throw new UploadError(400, "chunk_invalid", `data_base64 must be standard base64, ${CHUNK_MAX_CHARS} characters at most per part.`);
  const now = nowStr();
  const ticket = await authGet<{ n: number }>(
    `SELECT count(*) n FROM upload_tickets WHERE token_hash = ? AND user_id = ? AND used_at IS NULL AND expires_at > ?`, digest(token), userId, now,
  );
  if (!Number(ticket?.n)) throw new UploadError(404, "ticket_invalid", TICKET_INVALID);
  await authRun(
    `INSERT INTO upload_chunks (token_hash, part, parts, data, created_at) VALUES (?,?,?,?,?)
       ON CONFLICT (token_hash, part) DO UPDATE SET parts = excluded.parts, data = excluded.data, created_at = excluded.created_at`,
    digest(token), part, parts, data, now,
  );
  await purgeStale();
  const rows = await authAll<{ part: number; parts: number; data: string }>(
    `SELECT part, parts, data FROM upload_chunks WHERE token_hash = ? ORDER BY part`, digest(token),
  );
  const mine = rows.filter((r) => Number(r.parts) === parts);
  if (mine.length < parts) return { received: mine.length, parts, receipt: null };
  const bytes = Buffer.concat(mine.map((r) => Buffer.from(r.data, "base64")));
  if (bytes.length > CHUNKED_MAX_BYTES) {
    await authRun(`DELETE FROM upload_chunks WHERE token_hash = ?`, digest(token));
    throw new UploadError(413, "too_large", `Files sent in parts are limited to ${CHUNKED_MAX_BYTES / 1024} KB: use the upload URL from a shell or a browser, or ask the student to drop the file in the Cortex app.`);
  }
  try {
    const receipt = await receiveUpload(token, async () => ({ data: bytes, contentType: "application/octet-stream" }));
    return { received: parts, parts, receipt };
  } finally {
    await authRun(`DELETE FROM upload_chunks WHERE token_hash = ?`, digest(token));
  }
}
