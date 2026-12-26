import { examKind, examYear, isStudyAidName } from "@/lib/exam-names";

/**
 * LE RANGEMENT D'UN FICHIER D'APRÈS SON CHEMIN — module pur (ni disque ni base) : l'import de dossier
 * (lib/import-folder), le dépôt (lib/course-source) et la catégorie devinée d'un PDF du dossier de l'ordinateur
 * (lib/source-category, dans le navigateur) suivent la même règle.
 */

/** Classe un fichier : bucket de destination + type d'ingestion + année éventuelle. */
export function classifyFile(rel: string): { bucket: "refs" | "lectures" | "series" | "notes" | "sites" | "images" | "misc"; type: string; year: number | null } {
  // underscore est un word-char → casse les \b ("final_2025" raté). On le traite comme séparateur.
  const f = rel.toLowerCase().replace(/_/g, "-");
  const ext = /[^/](\.[^./]*)$/.exec(f)?.[1] ?? "";
  const yearMatch = f.match(/(20\d{2})/);
  const year = yearMatch ? +yearMatch[1] : null;
  // Une image n'est jamais lue : « exam_2023_p1.jpg » ne doit pas compter parmi les annales.
  if (/\.(png|jpe?g|webp)$/.test(f)) return { bucket: "images", type: "image", year };
  const kind = examKind(rel);
  if (kind) return { bucket: "refs", type: kind, year: examYear(rel) };
  // Un support d'étude (fiche, visualisation, checklist…) n'est jamais une série, même nommé « exercise-… » :
  // là où il serait rangé en série ou dans le fourre-tout, une page web va aux sites, le reste aux notes
  // (lib/exam-names). Ailleurs le rangement ne change pas (« chapitre-1/notes-0.txt » reste un cours).
  const aid = isStudyAidName(rel.split("/").pop() ?? rel);
  const aidBucket = () => (ext === ".html" || ext === ".htm" ? { bucket: "sites" as const, type: "site", year: null } : { bucket: "notes" as const, type: "note", year: null });
  if (/\/notes?\/|study.?guide|hints|scope|conventions?|checklist|\bplan\b|syllabus|formula|cheat/.test(f)) return { bucket: "notes", type: "note", year: null };
  if (/s[ée]rie|exercise|\bexo\b|tutorial|homework|pset|problem.?set|\btd\b|\btp\b|solution|corrig/.test(f)) return aid ? aidBucket() : { bucket: "series", type: "serie", year: null };
  if (/lecture|cours|slides?|chapter|chapitre|\bweek\b|\bcm\b|handout/.test(f) || ext === ".pptx" || ext === ".docx") return { bucket: "lectures", type: "course_pdf", year: null };
  if (ext === ".html" || ext === ".htm") return { bucket: "sites", type: "site", year: null };
  if (ext === ".md" || ext === ".txt") return { bucket: "notes", type: "note", year: null };
  return aid ? aidBucket() : { bucket: "misc", type: "exercise", year: null };
}
