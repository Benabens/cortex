import path from "node:path";
import { SOURCE_CATEGORIES, SOURCE_FILE_EXTENSIONS, SOURCE_MAX_BYTES, SourceError, sourceFolder, type SourceCategory } from "@/lib/course-source";
import { userError, type UserError } from "@/lib/i18n/user-error";
import { guessCategory } from "@/lib/source-category";

/**
 * UN FICHIER ANNONCÉ PAR `cortex push` : chemin relatif au dossier envoyé, taille, empreinte SHA-256 et
 * catégorie. Contrôlé de la même façon par le plan et par l'ouverture d'un envoi.
 *
 * La catégorie que la commande ne donne pas est devinée du chemin par la règle de l'app (guessCategory) : elle
 * n'est écrite qu'ici, la commande la lit dans le plan. `only_if` : ne prendre le fichier que s'il est de cette
 * catégorie, pour ramasser une annale rangée n'importe où sans envoyer ce qui l'entoure.
 */
export type PushFile = { rel: string; size: number; sha256: string; category: SourceCategory };
/** Pas de la catégorie `only_if` : écarté avant tout autre contrôle, il n'aurait pas été pris de toute façon. */
export type PushAside = { aside: SourceCategory };
export type PushRefusal = UserError & { status: number };

const REL_MAX = 400;
const NAME_MAX = 160;

/** Chemin relatif normalisé (NFC, « / »), ou null : absolu, qui remonte (« .. »), caché, vide ou trop long. */
export function cleanRel(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 4 * REL_MAX) return null;
  const rel = raw.normalize("NFC").replace(/\\/g, "/").replace(/^(\.\/)+/, "");
  if (!rel || rel.length > REL_MAX || /^[~/]|^[A-Za-z]:|[\u0000-\u001f\u007f]/.test(rel)) return null;
  const parts = rel.split("/");
  if (parts.some((s) => !s.trim() || s === "." || s === "..")) return null;
  const name = parts.at(-1)!;
  return name.startsWith(".") || name.length > NAME_MAX ? null : rel;
}

/** Le fichier contrôlé, écarté, ou son refus. Un corps qui n'est pas un objet est `push_body_invalid`. */
export function checkPushFile(courseId: string, raw: unknown): PushFile | PushAside | PushRefusal {
  const no = (status: number, e: UserError): PushRefusal => ({ status, ...e });
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return no(400, userError("push_body_invalid"));
  const f = raw as Record<string, unknown>;
  if (typeof f.path !== "string" || f.path.length > 4 * REL_MAX) return no(400, userError("push_path_invalid"));
  const rel = cleanRel(f.path);
  const known = (c: unknown): c is SourceCategory | null => c === null || (SOURCE_CATEGORIES as readonly unknown[]).includes(c);
  const given = f.category ?? null;
  const onlyIf = f.only_if ?? null;
  if (!known(given) || !known(onlyIf)) return no(400, userError("push_category_invalid"));
  const category = given ?? guessCategory(rel ?? f.path);
  if (onlyIf !== null && onlyIf !== category) return { aside: category };
  if (!rel) return no(400, userError("push_path_invalid"));
  if (!(SOURCE_FILE_EXTENSIONS as readonly string[]).includes(path.posix.extname(rel).toLowerCase())) return no(415, userError("source_file_formats_accepted"));
  if (typeof f.size !== "number" || !Number.isSafeInteger(f.size) || f.size < 0) return no(400, userError("push_size_invalid"));
  if (f.size === 0) return no(400, userError("source_file_empty"));
  if (f.size > SOURCE_MAX_BYTES) return no(413, userError("source_file_too_large_plain", { maxMb: SOURCE_MAX_BYTES / 1024 / 1024 }));
  const sha256 = typeof f.sha256 === "string" ? f.sha256.trim().toLowerCase() : "";
  if (!/^[0-9a-f]{64}$/.test(sha256)) return no(400, userError("push_sha256_invalid"));
  try {
    sourceFolder(courseId, rel, category);
  } catch (e) {
    if (e instanceof SourceError) return no(e.status, userError(e.code, e.params));
    throw e;
  }
  return { rel, size: f.size, sha256, category };
}

export const isRefusal = (f: PushFile | PushAside | PushRefusal): f is PushRefusal => "code" in f;
