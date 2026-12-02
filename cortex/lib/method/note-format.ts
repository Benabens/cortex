/**
 * FORMAT DU DOSSIER MATIÈRE (B5, méthode) — ce que Cortex accepte en copie des notes de l'étudiant.
 *
 * Sur l'ordinateur de l'étudiant (source de vérité, D3) : `Cortex/<matière>/` avec `README.md` et
 * les dossiers `cours/`, `series/`, `annales/`, `fiches/`, `notes/`. Chaque fichier .md commence par
 * un en-tête YAML (matiere, type, semaine, maj) : sans lui, Cortex ne sait pas l'afficher. Le chemin
 * est TOUJOURS relatif au dossier de la matière (« notes/avancement.md »), jamais absolu.
 *
 * Module pur : aucun accès disque ni base. Le schéma lisible par un humain est NOTE_SCHEMA_DOC.
 */

export const NOTE_FOLDERS = ["cours", "series", "annales", "fiches", "notes"] as const;
/** Types d'un fichier (en-tête `type:`), dans la langue du format (comme les noms de dossiers). */
export const NOTE_TYPES = [
  "readme", "avancement", "a-revoir", "journal-erreurs", "ce-qui-tombe", "infos-cours",
  "cours", "serie", "preparation", "annale", "fiche", "autre", "conflit",
] as const;
export type NoteType = (typeof NOTE_TYPES)[number];

/** Fichiers clés de notes/ : leur type est imposé par le nom (l'assistant les retrouve à coup sûr). */
export const KEY_NOTES: Record<string, NoteType> = {
  "README.md": "readme",
  "notes/avancement.md": "avancement",
  "notes/a-revoir.md": "a-revoir",
  "notes/journal-erreurs.md": "journal-erreurs",
  "notes/ce-qui-tombe.md": "ce-qui-tombe",
  "notes/infos-cours.md": "infos-cours",
};

/** Bornes : du texte de travail, pas une archive. */
export const NOTE_MAX_BYTES = 200 * 1024;
export const NOTE_PATH_MAX = 160;

/** Le jour courant (AAAA-MM-JJ, UTC) : `maj:` des notes, entrées de journal, fiches écrites par Cortex. */
export const today = () => new Date().toISOString().slice(0, 10);

export type NoteHeader = { matiere: string; type: NoteType; semaine: number | null; maj: string };
export type NoteProblem = { path: string; code: NoteProblemCode; message: string };
export type NoteProblemCode = "path_invalid" | "not_markdown" | "too_large" | "binary" | "header_missing" | "header_invalid";

const CONFLICT_RE = /\.conflit-\d{4}-\d{2}-\d{2}(?:-\d+)?\.md$/;

/** Chemin normalisé (« / », NFC, sans « ./ ») ou un problème. Refuse « .. », absolu, caché, hors dossiers connus. */
export function normalizeNotePath(raw: string): { path: string } | { problem: NoteProblem } {
  const p = raw.normalize("NFC").replace(/\\/g, "/").replace(/^\.\//, "").trim();
  const bad = (message: string) => ({ problem: { path: raw.slice(0, NOTE_PATH_MAX), code: "path_invalid" as const, message } });
  if (!p || p.length > NOTE_PATH_MAX) return bad(`Path must be 1 to ${NOTE_PATH_MAX} characters, relative to the course folder.`);
  if (p.startsWith("/") || /^[A-Za-z]:/.test(p)) return bad("Path must be relative to the course folder (e.g. notes/avancement.md), not absolute.");
  const parts = p.split("/");
  if (parts.some((s) => !s || s === "." || s === ".." || s.startsWith("."))) return bad("Path must not contain empty, '.', '..' or hidden segments.");
  if (/[\u0000-\u001f\u007f<>:"|?*]/.test(p)) return bad("Path contains a forbidden character.");
  if (!p.toLowerCase().endsWith(".md")) return { problem: { path: p, code: "not_markdown", message: "Only Markdown (.md) files are synced; PDFs go through request_upload." } };
  if (parts.length === 1 && p !== "README.md") return bad("At the root of the course folder only README.md is synced; other files go in cours/, series/, annales/, fiches/ or notes/.");
  if (parts.length > 1 && !(NOTE_FOLDERS as readonly string[]).includes(parts[0])) return bad(`Unknown folder "${parts[0]}": use ${NOTE_FOLDERS.join("/, ")}/.`);
  if (parts.length > 4) return bad("Path is nested too deep (3 sub-folders at most).");
  return { path: p };
}

/** Type par défaut d'un chemin (sert quand l'en-tête manque, et pour vérifier un en-tête). */
export function typeForPath(p: string): NoteType {
  if (CONFLICT_RE.test(p)) return "conflit";
  if (KEY_NOTES[p]) return KEY_NOTES[p];
  if (/^notes\/cours-s\d{1,2}\.md$/.test(p)) return "cours";
  if (/preparation\.md$/.test(p)) return "preparation";
  const folder = p.split("/")[0];
  return folder === "series" ? "serie" : folder === "annales" ? "annale" : folder === "fiches" ? "fiche" : folder === "cours" ? "cours" : "autre";
}

/** Chemin de la copie mise de côté lors d'un conflit : `notes/a-revoir.conflit-2026-12-01.md` (« -2 », « -3 » si pris). */
export function conflictPath(p: string, day: string, taken: (candidate: string) => boolean): string {
  const base = p.replace(/\.md$/i, "");
  for (let n = 1; ; n++) {
    const candidate = `${base}.conflit-${day}${n === 1 ? "" : `-${n}`}.md`;
    if (!taken(candidate)) return candidate;
  }
}

/** En-tête YAML en tête de fichier (BOM et fins de ligne Windows tolérés). */
const HEADER = /^﻿?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

/** Le corps d'une note, sans son en-tête YAML. */
export function noteBody(content: string): string {
  return content.replace(HEADER, "");
}

/** Le titre d'une note : son premier titre de niveau 1. */
export function noteTitle(content: string): string | null {
  return /^#\s+(.+?)\s*$/m.exec(content)?.[1] ?? null;
}

/** En-tête YAML minimal : lignes « clé: valeur » entre deux « --- ». Pas de YAML imbriqué. */
export function parseHeader(content: string): Record<string, string> | null {
  const m = HEADER.exec(content);
  if (!m) return null;
  const out: Record<string, string> = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-zÀ-ÿ_][\wÀ-ÿ-]*)\s*:\s*(.*)$/.exec(line);
    if (kv) out[kv[1].normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()] = kv[2].trim().replace(/^["']|["']$/g, "");
  }
  return out;
}

/**
 * Valide un fichier : chemin, texte (pas de binaire), taille, en-tête. L'en-tête est OBLIGATOIRE (B5 :
 * sans lui Cortex ne sait pas afficher la note) : absent ou incomplet, le fichier est refusé avec
 * l'en-tête à poser dans le message ; le fichier local reste la source de vérité, rien n'est perdu.
 * Seul un type qui ne correspond pas à l'emplacement habituel n'est qu'un avertissement.
 */
export function checkNote(rawPath: string, content: string): { path: string; header: NoteHeader; warnings: NoteProblem[] } | { problem: NoteProblem } {
  const n = normalizeNotePath(rawPath);
  if ("problem" in n) return n;
  const p = n.path;
  if (Buffer.byteLength(content, "utf8") > NOTE_MAX_BYTES) return { problem: { path: p, code: "too_large", message: `Notes are limited to ${NOTE_MAX_BYTES / 1024} KB per file.` } };
  if (/\u0000/.test(content) || /[\u0001-\u0008\u000e-\u001f]{4,}/.test(content)) {
    return { problem: { path: p, code: "binary", message: "This looks like a binary file, not Markdown text." } };
  }
  const expected = typeForPath(p);
  const header = (why: string, code: NoteProblemCode = "header_invalid") => ({
    problem: {
      path: p, code,
      message: `${why} The YAML header is required; start the file with:\n---\nmatiere: <course code or name>\ntype: ${expected === "conflit" ? "<type>" : expected}\nsemaine: <week number, or ->\nmaj: <YYYY-MM-DD>\n---`,
    },
  });
  const h = parseHeader(content);
  if (!h) return header("Missing YAML header.", "header_missing");
  if (!h.matiere) return header("matiere is missing.");
  if (!h.type || !(NOTE_TYPES as readonly string[]).includes(h.type) || h.type === "conflit") return header(`type must be one of: ${NOTE_TYPES.filter((t) => t !== "conflit").join(", ")}.`);
  const type = h.type as NoteType;
  if (!h.semaine || (h.semaine !== "-" && !/^\d{1,2}$/.test(h.semaine))) return header("semaine must be a week number (1-16) or '-'.");
  if (!h.maj || !/^\d{4}-\d{2}-\d{2}/.test(h.maj)) return header("maj must be a date YYYY-MM-DD.");
  const warnings: NoteProblem[] = [];
  if (type !== expected && expected !== "autre" && expected !== "conflit") {
    warnings.push({ path: p, code: "header_invalid", message: `type "${type}" differs from the usual type "${expected}" for this path.` });
  }
  return { path: p, header: { matiere: h.matiere, type, semaine: h.semaine === "-" ? null : Number(h.semaine), maj: h.maj.slice(0, 10) }, warnings };
}

/** Le schéma, tel que le playbook et get_course_file le montrent à l'assistant. */
export const NOTE_SCHEMA_DOC = [
  "Course folder on the student's computer: Cortex/<course>/ with README.md, cours/, series/, annales/, fiches/, notes/.",
  "Key files in notes/: avancement.md (progress), a-revoir.md (cumulative, with a counter), journal-erreurs.md (✗ written · ✓ expected · rule),",
  "ce-qui-tombe.md (what comes up at the exam), infos-cours.md (team, schedule, rhythm, exam rules), cours-sXX.md (notes of week XX).",
  "Every .md file starts with a YAML header:",
  "---",
  "matiere: <course code or name>",
  `type: <${NOTE_TYPES.filter((t) => t !== "conflit").join(" | ")}>`,
  "semaine: <week number, or ->",
  "maj: <YYYY-MM-DD of the last change>",
  "---",
  `Paths are relative to the course folder (notes/avancement.md). Markdown only, ${NOTE_MAX_BYTES / 1024} KB per file at most.`,
].join("\n");
