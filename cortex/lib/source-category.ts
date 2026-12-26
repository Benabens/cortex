import { classifyFile } from "@/lib/classify-file";
import type { SourceCategory } from "@/lib/course-source";

/**
 * LA CATÉGORIE DEVINÉE D'UN DOCUMENT resté sur l'ordinateur (docs/LOCAL-FIRST.md) — module pur, d'après son chemin
 * relatif au dossier du cours. Une proposition, que l'étudiant peut changer avant l'envoi :
 * Le dossier est le plus proche du fichier ; `annales/` vaut à tout niveau.
 *   1. `annales/` → annale ; `fiches/` et `notes/` → notes (une fiche n'est pas un sujet, même nommée d'après lui) ;
 *   2. un nom de sujet (classifyFile), où qu'il soit : `series/…Midterm2024.pdf` est une annale ;
 *   3. `series/` → série, `cours/` → cours ;
 *   4. ailleurs, ce que le nom dit (classifyFile), sinon « notes » : un livre ou une carte de référence n'est compté
 *      ni comme cours, ni comme série.
 */
export const GUESSED_CATEGORIES = ["past_exam", "exercises", "lecture", "notes"] as const satisfies readonly SourceCategory[];
export type GuessedCategory = (typeof GUESSED_CATEGORIES)[number];

const FOLDER: Record<string, GuessedCategory> = { annales: "past_exam", series: "exercises", cours: "lecture", fiches: "notes", notes: "notes" };

export function guessCategory(rel: string): GuessedCategory {
  // « OrgaMachinesMidterm2024 » : le mot collé au nom du cours est rendu à la règle commune, qui lit des mots entiers.
  const path = rel.normalize("NFC").replace(/\\/g, "/").replace(/(\p{Ll})(\p{Lu})/gu, "$1-$2");
  const folders = path.split("/").slice(0, -1).map((d) => FOLDER[d.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()]).filter(Boolean);
  const folder = folders.includes("past_exam") ? "past_exam" : folders.at(-1);
  if (folder === "past_exam" || folder === "notes") return folder;
  const { bucket } = classifyFile(path);
  if (bucket === "refs") return "past_exam";
  return folder ?? (bucket === "series" ? "exercises" : bucket === "lectures" ? "lecture" : "notes");
}
