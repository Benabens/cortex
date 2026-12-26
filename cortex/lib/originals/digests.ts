import path from "node:path";
import { q } from "@/db/q";
import { SOURCE_FILE_EXTENSIONS } from "@/lib/course-source";
import { coursePaths, getCourse } from "@/lib/courses";
import { absoluteOf, coursePathOf, sha256 } from "@/lib/originals/intake";
import { isIndexed, localOriginal, localOriginals, type LocalOriginal } from "@/lib/originals/registry";
import { storage, type FileStat } from "@/lib/storage";

/**
 * EMPREINTES DES ORIGINAUX D'UN COURS — « ce contenu est-il déjà là, sous n'importe quel nom ? ».
 * Compte gratuit : le registre `local_originals` a déjà l'empreinte, même quand le fichier n'est plus
 * que sur l'ordinateur. Premium : le fichier est lu UNE fois, puis son empreinte gardée
 * (`source_digests`) tant que sa taille et sa date ne changent pas ; et seulement s'il a la taille d'un
 * fichier cherché, pour ne pas relire tout le stockage. Dans le contexte du cours.
 */

const isSource = (file: string) => (SOURCE_FILE_EXTENSIONS as readonly string[]).includes(path.extname(file).toLowerCase());

async function digestOf(coursePath: string, abs: string, stat: FileStat): Promise<string | null> {
  const mtime = String(Math.round(stat.mtimeMs));
  const known = await q.get<{ sha256: string; size: number | string; mtime: string }>(`SELECT sha256, size, mtime FROM source_digests WHERE path = ?`, coursePath);
  if (known && Number(known.size) === stat.size && known.mtime === mtime) return known.sha256;
  const data = await storage().read(abs);
  if (!data) return null;
  const digest = sha256(data);
  await q.run(
    `INSERT INTO source_digests (path, sha256, size, mtime) VALUES (?,?,?,?)
     ON CONFLICT(path) DO UPDATE SET sha256 = excluded.sha256, size = excluded.size, mtime = excluded.mtime`, coursePath, digest, stat.size, mtime,
  );
  return digest;
}

/** Un original qui n'est plus sur le serveur alors que l'index n'en vient pas n'est plus dans le cours : il faut le renvoyer. */
async function stillThere(courseId: string, o: LocalOriginal): Promise<boolean> {
  if (!o.stale && (o.state === "local" || (await isIndexed(o.path)))) return true;
  const abs = absoluteOf(courseId, o.path);
  return !!abs && !!(await storage().stat(abs));
}

/** Empreinte → chemins du cours qui portent ce contenu, pour les supports d'une des tailles `sizes`. */
export async function courseDigests(courseId: string, sizes: ReadonlySet<number>): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  const add = (digest: string, p: string) => out.set(digest, [...(out.get(digest) ?? []), p]);
  const registered = new Set<string>();
  for (const o of await localOriginals()) {
    registered.add(o.path);
    // Une pièce jointe d'exercice (photo de copie) n'est pas un support du cours.
    if (o.path.startsWith("uploads/") || !sizes.has(o.size)) continue;
    if (await stillThere(courseId, o)) add(o.sha256, o.path);
  }
  await q.ensureTable("source_digests");
  const { refsDir, contentRoot } = coursePaths(courseId);
  for (const dir of getCourse(courseId).paths ? [refsDir] : [refsDir, contentRoot]) {
    for (const f of await storage().list(dir)) {
      const coursePath = isSource(f.path) && sizes.has(f.size) ? coursePathOf(courseId, f.path) : null;
      if (!coursePath || registered.has(coursePath)) continue;
      const digest = await digestOf(coursePath, f.path, f);
      if (digest) add(digest, coursePath);
    }
  }
  return out;
}

/**
 * Empreinte de la version rangée à ce chemin du cours ; null s'il n'y en a pas. Celle du registre vaut même si
 * l'original n'est plus sur le serveur (resté sur l'ordinateur, ou perdu avant son indexation).
 */
export async function versionAt(courseId: string, coursePath: string): Promise<string | null> {
  const registered = await localOriginal(coursePath);
  if (registered) return registered.sha256;
  const abs = absoluteOf(courseId, coursePath);
  const stat = abs ? await storage().stat(abs) : null;
  if (!abs || !stat) return null;
  await q.ensureTable("source_digests");
  return digestOf(coursePath, abs, stat);
}
