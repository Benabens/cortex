import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isNotFound, type ObjectBucket } from "@/lib/storage/bucket";
import { statLocal } from "@/lib/storage/local";
import { inTransit } from "@/lib/storage/transit";

/**
 * ÉVICTION DES COPIES LOCALES. En stockage objet le seau fait foi et le volume n'est qu'un cache,
 * mais rien ne le vidait : chaque support envoyé y restait, jusqu'au refus des envois et des
 * générations pour tout le monde (volume à 87 % le 25/12/2026).
 *
 * Ne part que ce qui se retrouve à l'identique dans le seau, et seulement les supports d'un cours
 * possédé (`u/<compte>/<cours>/content/…`) : hors d'un job, ils ne sont lus que par `storage()`,
 * donc dans le seau. `refs/` (rendu des annales) et `exams/` sont aussi lus directement sur le
 * disque, et les cours historiques n'augmentent pas : ils restent.
 *
 * ⚠ withLocalDir prend un fichier disparu pendant `fn` pour une suppression du moteur, et l'efface
 * du SEAU. Une éviction ne doit donc jamais croiser un job, qui tourne dans un AUTRE process du
 * même conteneur. Chacun pose sa marque PUIS regarde celle de l'autre : le job pose un bail et
 * attend la fin du verrou ; l'éviction pose le verrou et renonce s'il reste un bail. Le verrou ne
 * couvre que du code synchrone (contrôle + unlink), jamais un appel réseau.
 */

const LOCK_STALE_MS = 30_000;
const EVICTABLE = /^u\/[^/]+\/[^/]+\/content\/./;

/** Marques partagées par les process du conteneur : hors du volume, elles partent avec lui. */
function marksDir(root: string): string {
  const id = createHash("sha256").update(path.resolve(root)).digest("hex").slice(0, 12);
  return path.join(os.tmpdir(), `cortex-storage-${id}`);
}
const lockFile = (root: string) => path.join(marksDir(root), "evicting");
const leasesDir = (root: string) => path.join(marksDir(root), "leases");

/** Champs de /proc/<pid>/stat après le nom (état, puis date de démarrage en 20e) ; null hors Linux. */
function procStat(pid: number): string[] | null {
  try {
    const raw = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
    return raw.slice(raw.lastIndexOf(")") + 2).split(" ");
  } catch { return null; }
}
const startedAt = (pid: number) => procStat(pid)?.[19] ?? "0";

/**
 * Le détenteur d'un bail vit-il encore ? Un PID réattribué (autre date de démarrage) ou un zombie
 * jamais récolté passerait pour vivant, et couperait l'éviction jusqu'au prochain déploiement.
 */
export function leaseAlive(name: string): boolean {
  const [pid, start] = name.split("-");
  try { process.kill(Number(pid), 0); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "EPERM") return false; }
  const stat = procStat(Number(pid));
  return !stat || (stat[0] !== "Z" && stat[19] === start);
}

/** Verrou tenu ? Un verrou plus vieux que LOCK_STALE_MS vient d'un process mort en plein passage. */
function locked(root: string): boolean {
  try { return Date.now() - fs.statSync(lockFile(root)).mtimeMs < LOCK_STALE_MS; } catch { return false; }
}

/** Un job (ou une route) travaille-t-il sur le disque ? Le bail d'un process mort est retiré. */
export function localFilesHeld(root: string): boolean {
  let names: string[];
  try { names = fs.readdirSync(leasesDir(root)); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw e; // baux illisibles : on ne sait pas, donc on n'efface rien
  }
  let held = false;
  for (const name of names) {
    if (leaseAlive(name)) held = true;
    else fs.rmSync(path.join(leasesDir(root), name), { force: true });
  }
  return held;
}

/** Bail sur les fichiers locaux, à tenir du rapatriement au renvoi ; rend de quoi le lâcher. */
export async function holdLocalFiles(root: string): Promise<() => void> {
  fs.mkdirSync(leasesDir(root), { recursive: true });
  const lease = path.join(leasesDir(root), `${process.pid}-${startedAt(process.pid)}-${randomBytes(6).toString("hex")}`);
  fs.writeFileSync(lease, "");
  while (locked(root)) await new Promise((r) => setTimeout(r, 20));
  return () => fs.rmSync(lease, { force: true });
}

/** Exécute `fn` (SYNCHRONE) sans qu'aucun job n'ait la main sur les fichiers ; false = occupé (ou `fn` l'a dit). */
function exclusively(root: string, fn: () => boolean): boolean {
  fs.mkdirSync(marksDir(root), { recursive: true });
  const lock = lockFile(root);
  if (!locked(root)) fs.rmSync(lock, { force: true });
  try { fs.writeFileSync(lock, String(process.pid), { flag: "wx" }); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw e;
  }
  try {
    if (localFilesHeld(root)) return false;
    return fn();
  } finally {
    fs.rmSync(lock, { force: true });
  }
}

export type EvictReport = {
  files: number;
  bytes: number;
  /** Copies gardées : leur contenu n'est pas celui du seau. */
  different: number;
  /** Arrêté par un job en cours : le passage suivant reprendra. */
  busy: boolean;
};

/**
 * Libère au moins `bytes` octets, les copies les plus anciennes d'abord. Chaque fichier est comparé
 * octet pour octet à son objet avant de partir : une taille égale ne prouve pas un contenu égal, et
 * une copie plus récente peut être le seul exemplaire (envoi au seau échoué en fin de job).
 */
export async function evictLocalCopies(o: { bucket: ObjectBucket; root: string; prefix: string; bytes: number }): Promise<EvictReport> {
  const out: EvictReport = { files: 0, bytes: 0, different: 0, busy: false };
  const copies = (await o.bucket.list(`${o.prefix}u/`)).flatMap((obj) => {
    const rel = obj.key.slice(o.prefix.length);
    if (!EVICTABLE.test(rel) || rel.split("/").some((p) => p === "" || p === "." || p === "..")) return [];
    const file = path.join(o.root, ...rel.split("/"));
    const s = statLocal(file);
    return s && s.size === obj.size && !inTransit(o.root, file) ? [{ key: obj.key, file, ...s }] : [];
  }).sort((a, b) => a.mtimeMs - b.mtimeMs);

  for (const c of copies) {
    if (out.bytes >= o.bytes) break;
    if (localFilesHeld(o.root)) { out.busy = true; break; }
    let remote: Buffer;
    try { remote = await o.bucket.get(c.key); } catch (e) {
      if (isNotFound(e)) continue; // supprimé entre-temps
      throw e;
    }
    const free = exclusively(o.root, () => {
      const now = statLocal(c.file);
      if (!now || now.size !== c.size || now.mtimeMs !== c.mtimeMs || inTransit(o.root, c.file)) return true;
      if (!fs.readFileSync(c.file).equals(remote)) { out.different++; return true; }
      // Lecture figée plus de LOCK_STALE_MS : un job a pu tenir le verrou pour mort et démarrer.
      if (localFilesHeld(o.root)) return false;
      fs.unlinkSync(c.file);
      out.files++;
      out.bytes += c.size;
      return true;
    });
    if (!free) { out.busy = true; break; }
  }
  return out;
}
