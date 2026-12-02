import { ERROR_LOG_PATH, rankedRules } from "./error-log";
import { readNote } from "./notes";
import { WHAT_COMES_UP_BESIDE_PATH, WHAT_COMES_UP_PATH, themesOfWhatComesUp } from "./what-comes-up";

/**
 * CE QUE L'ENTRAÎNEMENT CIBLE (B20-B21, méthode) — les thèmes que l'examen blanc et l'exercice ciblé
 * tirent du dossier de l'étudiant, lus dans la copie du cours COURANT (D3 : la copie suit le dossier
 * à chaque synchro) :
 *   - error_log     : les règles du journal d'erreurs, la plus coûteuse d'abord (compteur, puis récence) ;
 *   - what_comes_up : les pièges de « ce qui tombe » et ce que l'étudiant y a ajouté.
 * Rien n'est généré ici : le moteur reçoit ces thèmes par son paramètre `focus` habituel.
 */

export const TARGET_SOURCES = ["error_log", "what_comes_up"] as const;
export type TargetSource = (typeof TARGET_SOURCES)[number];

/** Les thèmes d'une source, du plus important au moins important ; [] si la note manque ou ne dit rien. */
export async function studyThemes(source: TargetSource, max = 3): Promise<string[]> {
  if (source === "error_log") {
    const log = await readNote(ERROR_LOG_PATH);
    return log ? rankedRules(log.content).slice(0, max).map((r) => r.rule) : [];
  }
  // La version de l'étudiant d'abord ; l'analyse que Cortex a écrite à côté complète.
  const notes = await Promise.all([WHAT_COMES_UP_PATH, WHAT_COMES_UP_BESIDE_PATH].map((p) => readNote(p)));
  return [...new Set(notes.flatMap((n) => (n ? themesOfWhatComesUp(n.content) : [])))].slice(0, max);
}

/**
 * Les thèmes joints en un focus d'au plus `limit` caractères : on garde les premiers thèmes entiers ;
 * seul un premier thème trop long est coupé. null s'il n'y a rien.
 */
export function focusOf(themes: string[], limit: number): string | null {
  if (!themes.length) return null;
  let out = themes[0].length > limit ? `${themes[0].slice(0, limit - 1).trimEnd()}…` : themes[0];
  for (const t of themes.slice(1)) {
    if (out.length + 2 + t.length > limit) break;
    out += `; ${t}`;
  }
  return out;
}
