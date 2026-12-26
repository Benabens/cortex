import path from "node:path";
import { authAll, authGet, authRun } from "@/db/auth-store";
import { nowStr } from "@/db/q";
import { trackServerEvent } from "@/lib/analytics/posthog";
import { SourceError } from "@/lib/course-source";
import { UserFacingError, userError, type ErrorCode, type UserError } from "@/lib/i18n/user-error";
import {
  ASSEMBLY_GRACE_S, MAX_OPEN_UPLOADS, MAX_PENDING_CHUNK_BYTES, UPLOAD_TTL_S, UploadError,
  deliverTicket, dropUploadParts, purgeStaleUploads, receivePart, releaseUpload, uploadPartsState,
} from "@/lib/method/upload";
import { log } from "@/lib/metrics";
import { digest, newSecret } from "@/lib/oauth/secrets";
import { checkIndexQuota } from "@/lib/originals/index-quota";
import type { PushFile } from "@/lib/push/files";
import { freedBy, linkPushed, pushedFiles, storePushed, type StoredPush } from "@/lib/push/store";
import { MiB } from "@/lib/upload-limit";
import { checkStorage } from "@/lib/storage-quota";

/**
 * ENVOI REPRENABLE D'UN FICHIER — sur le mécanisme de lib/method/upload (tables, bornes, purge,
 * assemblage), avec des morceaux binaires d'une taille fixée par le serveur. L'envoi est désigné par
 * un identifiant sans pouvoir : il faut le jeton du même compte. Rouvrir le même fichier (cours,
 * chemin, empreinte) rend l'envoi en cours et ce qui manque ; la commande n'a rien à retenir.
 */

/** Taille d'un morceau : 30 Mo en 8 requêtes, et peu à refaire après une coupure. */
export const PART_BYTES = 4 * MiB;

export type PushUpload = {
  /** null : le contenu était déjà dans le cours, aucun envoi n'a été ouvert. */
  id: string | null;
  status: "receiving" | "storing" | "stored";
  parts: number;
  received: number;
  missing: string;
  expiresAt: string | null;
  stored: StoredPush | null;
};

type Row = {
  token_hash: string; course: string; sha256: string; rel: string; size: number | string;
  created_at: string; expires_at: string; used_at: string | null; stored_as: string | null;
};
const COLS = "token_hash, course, sha256, rel, size, created_at, expires_at, used_at, stored_as";

const partsOf = (size: number) => Math.ceil(size / PART_BYTES);

/** Refus du mécanisme commun (textes anglais pour l'assistant) → code et phrase de push. Un code absent d'ici est une panne. */
const REFUSALS: Record<string, [ErrorCode, number, UserError["params"]?]> = {
  assembling: ["push_upload_storing", 409],
  too_many_pending_parts: ["push_too_many_pending", 429, { max: Math.round(MAX_PENDING_CHUNK_BYTES / MiB) }],
  sha256_mismatch: ["push_sha256_mismatch", 409],
  course_gone: ["push_upload_unknown", 404],
  ticket_invalid: ["push_upload_unknown", 404],
  parts_conflict: ["push_part_invalid", 400],
  too_large: ["push_part_invalid", 400],
  no_file: ["push_part_invalid", 400],
};
function fail(code: ErrorCode, status: number, params?: UserError["params"]): never {
  throw new UserFacingError(userError(code, params), status);
}

async function findUpload(userId: string, id: string): Promise<Row> {
  const row = /^[0-9a-f]{64}$/.test(id)
    ? await authGet<Row>(`SELECT ${COLS} FROM upload_tickets WHERE token_hash = ? AND user_id = ? AND rel IS NOT NULL`, id, userId)
    : undefined;
  if (!row || (!row.used_at && row.expires_at <= nowStr())) fail("push_upload_unknown", 404);
  return row;
}

async function stateOf(row: Row): Promise<PushUpload> {
  const parts = partsOf(Number(row.size));
  if (row.stored_as) return { id: row.token_hash, status: "stored", parts, received: parts, missing: "", expiresAt: null, stored: JSON.parse(row.stored_as) as StoredPush };
  const s = await uploadPartsState(row.token_hash, parts, row.expires_at);
  // Réservé il y a peu : un autre appel assemble le fichier. Au-delà, ce process est tombé : rien ne finira.
  if (row.used_at) {
    if (row.used_at <= nowStr(-ASSEMBLY_GRACE_S * 1000)) fail("push_upload_unknown", 404);
    return { id: row.token_hash, status: "storing", parts, received: s.received, missing: s.missing, expiresAt: null, stored: null };
  }
  // Tout est là mais rien ne le range (stockage en panne ou plein au dernier morceau) : renvoyer le dernier relance le rangement.
  const stuck = !s.missing;
  return { id: row.token_hash, status: "receiving", parts, received: s.received - (stuck ? 1 : 0), missing: stuck ? String(parts - 1) : s.missing, expiresAt: s.expiresAt, stored: null };
}

export async function pushUploadState(userId: string, id: string): Promise<PushUpload> {
  return stateOf(await findUpload(userId, id));
}

async function forget(id: string): Promise<void> {
  await dropUploadParts(id);
  await authRun(`DELETE FROM upload_tickets WHERE token_hash = ?`, id);
}

/**
 * Ouvre l'envoi d'un fichier (`opened`), ou reprend celui du même contenu au même chemin. Si ce contenu est
 * déjà dans le cours, le chemin y est relié tout de suite et rien n'est à envoyer. Dans le contexte du cours.
 */
export async function openPushUpload(userId: string, courseId: string, f: PushFile): Promise<PushUpload & { opened: boolean }> {
  await purgeStaleUploads();
  const now = nowStr();
  const same = await authAll<Row>(
    `SELECT ${COLS} FROM upload_tickets WHERE user_id = ? AND course = ? AND rel = ? AND stored_as IS NULL AND (used_at > ? OR (used_at IS NULL AND expires_at > ?)) ORDER BY created_at DESC`,
    userId, courseId, f.rel, nowStr(-ASSEMBLY_GRACE_S * 1000), now,
  );
  const current = same.find((r) => r.sha256 === f.sha256 && Number(r.size) === f.size);
  if (current) {
    await authRun(`UPDATE upload_tickets SET category = ? WHERE token_hash = ?`, f.category, current.token_hash);
    return { ...(await stateOf(current)), opened: false };
  }
  // Le fichier a changé depuis : la version à moitié envoyée ne servira plus.
  for (const old of same) if (!old.used_at) await forget(old.token_hash);

  const parts = partsOf(f.size);
  const stored = await linkPushed(userId, courseId, f);
  if (stored) return { id: null, status: "stored", parts, received: parts, missing: "", expiresAt: null, stored, opened: false };

  const freed = await freedBy(courseId, await pushedFiles(), f);
  const full = (await checkStorage(userId, Math.max(0, f.size - freed))) ?? (await checkIndexQuota(userId));
  if (full) throw new UserFacingError(full, full.status);
  const open = await authGet<{ n: number }>(`SELECT count(*) n FROM upload_tickets WHERE user_id = ? AND used_at IS NULL AND expires_at > ?`, userId, now);
  if (Number(open?.n ?? 0) >= MAX_OPEN_UPLOADS) fail("push_too_many_uploads", 429, { max: MAX_OPEN_UPLOADS });
  // Le secret du ticket est jeté : seule son empreinte sert, d'identifiant. Il n'ouvre donc pas /api/upload/.
  const id = digest(newSecret("up"));
  const expiresAt = nowStr(UPLOAD_TTL_S * 1000);
  await authRun(
    `INSERT INTO upload_tickets (token_hash, user_id, course, filename, category, sha256, created_at, expires_at, rel, size) VALUES (?,?,?,?,?,?,?,?,?,?)`,
    id, userId, courseId, path.posix.basename(f.rel), f.category, f.sha256, now, expiresAt, f.rel, f.size,
  );
  const s = await uploadPartsState(id, parts, expiresAt);
  return { id, status: "receiving", parts, received: 0, missing: s.missing, expiresAt, stored: null, opened: true };
}

/**
 * Reçoit un morceau (rejouable) ; le dernier assemble, contrôle l'empreinte et range le fichier.
 * Un envoi déjà rangé répond son résultat : la réponse du dernier morceau a pu se perdre.
 */
export async function putPushPart(userId: string, id: string, part: number, read: (maxBytes: number) => Promise<Uint8Array>): Promise<PushUpload> {
  const row = await findUpload(userId, id);
  if (row.used_at) return stateOf(row);
  const size = Number(row.size);
  const parts = partsOf(size);
  if (!Number.isInteger(part) || part < 0 || part >= parts) fail("push_part_invalid", 400, { parts, bytes: PART_BYTES });
  const bytes = await read(PART_BYTES);
  if (bytes.byteLength !== (part === parts - 1 ? size - part * PART_BYTES : PART_BYTES)) fail("push_part_invalid", 400, { parts, bytes: PART_BYTES });
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
  try {
    const r = await receivePart<StoredPush>(userId, id, { part, parts, data }, row, (content) => deliverTicket(id, content, async (t, body) => {
      const stored = await storePushed(userId, t.course, { rel: row.rel, sha256: row.sha256, category: t.category, data: body.data });
      if (!stored.duplicate) trackServerEvent("source_uploaded", userId, { count: 1, via: "push" });
      log("info", "push.file_stored", { course: t.course, bytes: size, replaced: stored.replaced, duplicate: stored.duplicate });
      return { storedAs: JSON.stringify(stored), result: stored };
    }));
    return { id, status: r.receipt ? "stored" : "receiving", parts, received: r.received, missing: r.missing, expiresAt: r.receipt ? null : r.expiresAt, stored: r.receipt };
  } catch (e) {
    // Contenu refusé (PDF abîmé, chiffré…) : ces octets ne passeront jamais, l'envoi est oublié.
    if (e instanceof SourceError) await forget(id).catch(() => {});
    if (!(e instanceof UploadError)) {
      // Panne (stockage, base) : le ticket est rendu, les morceaux restent, le dernier renvoyé relance le rangement.
      if (!(e instanceof UserFacingError) && !(e instanceof SourceError)) await releaseUpload(id).catch(() => {});
      throw e;
    }
    if (e.code === "already_stored") return pushUploadState(userId, id);
    // Aucun moyen de savoir quel morceau est faux : tous sont à renvoyer, l'envoi reste ouvert.
    if (e.code === "sha256_mismatch") await dropUploadParts(id).catch(() => {});
    const known = REFUSALS[e.code];
    if (!known) throw e;
    const [code, status, params] = known;
    fail(code, status, code === "push_part_invalid" ? { parts, bytes: PART_BYTES } : params);
  }
}
