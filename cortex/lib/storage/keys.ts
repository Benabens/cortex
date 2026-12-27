import path from "node:path";

/** Repères des copies locales que le seau a déjà (lib/storage/synced). */
export const SYNCED_DIR = ".synced";
/** Préfixe du seau, après celui des fichiers, réservé aux originaux en transit (STORAGE_TRANSIT=bucket). */
export const TRANSIT_PREFIX = "_transit/";

/**
 * Fichiers du dossier de données qui ne sont PAS des fichiers de cours, donc
 * jamais dans le seau : bases SQLite (dev), caches régénérables, temporaires.
 * `rel` : chemin relatif au dossier de données, séparateur `/`.
 */
export function isObjectStored(rel: string): boolean {
  const parts = rel.split("/");
  if (parts.some((p) => p === "" || p === "." || p === "..")) return false;
  if (parts[0] === ".page-cache" || parts[0] === ".export-tmp" || parts[0] === ".transit" || parts[0] === "backups") return false;
  if (parts[0] === SYNCED_DIR || `${parts[0]}/` === TRANSIT_PREFIX) return false;
  const name = parts[parts.length - 1];
  if (name === ".DS_Store" || name.includes(".cortex-dl-")) return false;
  return !/\.(db|sqlite3?)(-wal|-shm|-journal)?$/i.test(name);
}

/** Chemin local → chemin relatif au dossier de données (`/`), ou null s'il en sort. */
export function relativeToRoot(root: string, file: string): string | null {
  const rel = path.relative(path.resolve(root), path.resolve(file));
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
  return rel.split(path.sep).join("/");
}
