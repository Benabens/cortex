import fs from "node:fs";
import path from "node:path";
import type { FileStat } from "@/lib/storage";
import { SYNCED_DIR, relativeToRoot } from "@/lib/storage/keys";

/**
 * REPÈRES DE COPIE (stockage objet). `<dossier de données>/.synced/<même chemin>` retient la taille et
 * la date d'une copie locale au moment où le seau l'avait. Deux fichiers absents du seau ne se valent pas :
 *  - repère identique au fichier : simple copie d'un objet supprimé depuis (par un autre conteneur
 *    pendant un déploiement chevauché) ; elle ne doit pas réapparaître ;
 *  - pas de repère, ou fichier changé depuis : écrit ici et pas encore envoyé ; il est lu sur le disque.
 */
function markerOf(root: string, file: string): string | null {
  const rel = relativeToRoot(root, file);
  return rel ? path.join(root, SYNCED_DIR, ...rel.split("/")) : null;
}

const stampOf = (s: FileStat) => `${s.size} ${s.mtimeMs}`;

/** Le seau a cette copie, telle qu'elle est sur le disque. Jamais bloquant : sans repère, comme avant. */
export function markSynced(root: string, file: string): void {
  const m = markerOf(root, file);
  if (!m) return;
  try {
    const s = fs.statSync(file);
    fs.mkdirSync(path.dirname(m), { recursive: true });
    fs.writeFileSync(m, stampOf(s));
  } catch { /* fichier disparu, ou disque plein */ }
}

/** `stat` est-il celui de la copie que le seau avait ? */
export function isSynced(root: string, file: string, stat: FileStat | null): boolean {
  const m = stat && markerOf(root, file);
  if (!m) return false;
  try { return fs.readFileSync(m, "utf8") === stampOf(stat); } catch { return false; }
}

/** Retire le repère d'un fichier, ou ceux de tout un dossier. */
export function clearSynced(root: string, target: string): void {
  const m = markerOf(root, target);
  if (m) fs.rmSync(m, { recursive: true, force: true });
}
