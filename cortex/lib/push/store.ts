import path from "node:path";
import { nowStr, q } from "@/db/q";
import { addFileSource, type ReplacedSource, type SourceCategory } from "@/lib/course-source";
import { courseDigests, versionAt } from "@/lib/originals/digests";
import { absoluteOf, discardOriginal } from "@/lib/originals/intake";
import { arriving } from "@/lib/push/batch";
import { storage } from "@/lib/storage";

/**
 * RANGEMENT D'UN FICHIER ENVOYÉ PAR `cortex push` — le même chemin qu'un dépôt dans l'app
 * (addFileSource), plus une mémoire : la table `push_files` du cours dit quel fichier push a rangé
 * pour quel chemin de l'ordinateur. Un fichier modifié prend ainsi la place de sa version précédente
 * au lieu de s'ajouter. Seule cette version-là est remplacée : un fichier déposé par l'app, ou dont le
 * contenu a changé depuis dans Cortex, n'est jamais touché. Push ne supprime rien d'autre : un fichier
 * effacé de l'ordinateur reste dans le cours. Dans le contexte du cours.
 */

/** Ce que push a rangé pour un chemin de l'ordinateur. */
export type PushedFile = { rel: string; path: string; sha256: string; size: number; category: string | null };

type Row = { rel: string; path: string; sha256: string; size: number | string; category: string | null };

/** Où un fichier envoyé est rangé dans le cours. `duplicate` : ce contenu y était déjà. */
export type StoredPush = { path: string; replaced: boolean; duplicate: boolean };

export async function pushedFiles(): Promise<Map<string, PushedFile>> {
  await q.ensureTable("push_files");
  const rows = await q.all<Row>(`SELECT rel, path, sha256, size, category FROM push_files`);
  return new Map(rows.map((r) => [r.rel, { ...r, size: Number(r.size) }]));
}

async function remember(f: PushedFile): Promise<void> {
  await q.run(
    `INSERT INTO push_files (rel, path, sha256, size, category, updated_at) VALUES (?,?,?,?,?,?)
     ON CONFLICT(rel) DO UPDATE SET path = excluded.path, sha256 = excluded.sha256, size = excluded.size, category = excluded.category, updated_at = excluded.updated_at`,
    f.rel, f.path, f.sha256, f.size, f.category, nowStr(),
  );
}

/** Retire une ancienne version rangée par push : fichier, registre, index, sélection d'annale, pages. */
async function retire(courseId: string, coursePath: string): Promise<void> {
  const abs = absoluteOf(courseId, coursePath);
  if (abs) await discardOriginal(courseId, abs);
  const { removeUploadedRef } = await import("@/lib/sources");
  await removeUploadedRef(coursePath);
}

type Stored = { rel: string; sha256: string; size: number; category: SourceCategory | null };

/**
 * La version que push a rangée pour ce chemin et qui est encore la sienne : même empreinte qu'à l'envoi, et
 * pour ce seul chemin. C'est la seule qu'il a le droit de remplacer.
 */
async function ownVersion(courseId: string, pushed: Map<string, PushedFile>, rel: string): Promise<PushedFile | null> {
  const own = pushed.get(rel);
  if (!own || [...pushed.values()].some((p) => p.rel !== rel && p.path === own.path)) return null;
  return (await versionAt(courseId, own.path)) === own.sha256 ? own : null;
}

/**
 * Le fichier dont `f` prendra la place, avec sa taille sur le serveur (0 : resté sur l'ordinateur), ou
 * undefined s'il sera rangé à côté. À sa place, là même où l'étudiant l'aurait reclassé ; ailleurs si la
 * commande change sa catégorie.
 */
async function inPlaceOf(courseId: string, own: PushedFile | null, f: Stored): Promise<ReplacedSource | undefined> {
  if (!own || own.category !== f.category) return undefined;
  const abs = absoluteOf(courseId, own.path);
  return { path: own.path, size: (abs && (await storage().stat(abs))?.size) || 0 };
}

/** Octets que l'envoi de `f` libérera en prenant la place de sa version précédente : le quota se juge sur la différence. */
export async function freedBy(courseId: string, pushed: Map<string, PushedFile>, f: Stored): Promise<number> {
  if (!pushed.has(f.rel)) return 0;
  return (await inPlaceOf(courseId, await ownVersion(courseId, pushed, f.rel), f))?.size ?? 0;
}

/** Un rangement à la fois par cours : deux envois simultanés du même contenu n'en font pas deux copies (un seul conteneur). */
const locks = ((globalThis as { __cortexPushStore?: Map<string, Promise<unknown>> }).__cortexPushStore ??= new Map());
async function alone<T>(userId: string, courseId: string, fn: () => Promise<T>): Promise<T> {
  const key = `${userId}|${courseId}`;
  const run = (locks.get(key) ?? Promise.resolve()).then(fn, fn);
  const settled = run.catch(() => {});
  locks.set(key, settled);
  try { return await run; } finally { if (locks.get(key) === settled) locks.delete(key); }
}

/** Ce contenu est déjà dans le cours : le chemin y est relié, sa version précédente part. null s'il faut l'envoyer. */
async function link(courseId: string, pushed: Map<string, PushedFile>, own: PushedFile | null, f: Stored): Promise<StoredPush | null> {
  const holders = (await courseDigests(courseId, new Set([f.size]))).get(f.sha256) ?? [];
  if (!holders.length) return null;
  const at = own && holders.includes(own.path) ? own.path : holders[0];
  if (own && own.path !== at) await retire(courseId, own.path);
  // Un fichier de l'app reconnu au passage reste à l'app : push ne le remplacera pas.
  if ([...pushed.values()].some((p) => p.path === at && p.sha256 === f.sha256)) await remember({ ...f, path: at });
  else await q.run(`DELETE FROM push_files WHERE rel = ?`, f.rel);
  return { path: at, replaced: !!own && own.sha256 !== f.sha256, duplicate: true };
}

/** Relie `f` à un contenu déjà présent dans le cours, sans aucun octet ; null s'il n'y est pas. */
export async function linkPushed(userId: string, courseId: string, f: Stored): Promise<StoredPush | null> {
  return alone(userId, courseId, async () => {
    const pushed = await pushedFiles();
    return link(courseId, pushed, await ownVersion(courseId, pushed, f.rel), f);
  });
}

export async function storePushed(userId: string, courseId: string, sent: { rel: string; sha256: string; category: SourceCategory | null; data: Buffer }): Promise<StoredPush> {
  const f: Stored = { rel: sent.rel, sha256: sent.sha256, size: sent.data.length, category: sent.category };
  return alone(userId, courseId, async () => {
    const pushed = await pushedFiles();
    const own = await ownVersion(courseId, pushed, f.rel);
    const linked = await link(courseId, pushed, own, f);
    if (linked) return linked;
    const inPlace = await inPlaceOf(courseId, own, f);
    const saved = await arriving(userId, courseId, () => addFileSource(courseId, {
      name: path.posix.basename(f.rel), rel: f.rel, data: sent.data, category: f.category ?? undefined, contentType: "application/octet-stream", replaces: inPlace,
    }));
    if (own && own.path !== saved.path) await retire(courseId, own.path);
    await remember({ ...f, path: saved.path });
    return { path: saved.path, replaced: !!own && own.sha256 !== f.sha256, duplicate: false };
  });
}
