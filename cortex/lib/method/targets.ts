import { FIELD_LIMITS } from "@/lib/field-limits";
import { dueConcepts } from "@/lib/schedule";
import { topWeaknessTopic } from "@/lib/weaknesses";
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

const NOTE_OF: Record<TargetSource, string> = { error_log: "error log entry (notes/journal-erreurs.md)", what_comes_up: "trap in notes/ce-qui-tombe.md" };

/** La source demandée est vide dans la copie du cours : rien à cibler tant que le dossier n'est pas synchronisé. */
export class TargetEmptyError extends Error {
  constructor(readonly source: TargetSource) {
    super(`Cortex's copy of this course has no ${NOTE_OF[source]} yet: sync the course folder with sync_course`);
  }
}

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
 * Le focus d'un examen blanc (B20) : celui demandé (chapitre, sujet libre), plus avec `target` les 3 premiers
 * thèmes de la source dans la place qui reste (au moins 60 caractères). Le moteur refuse un focus trop long,
 * jamais tronqué en silence : la borne reste vérifiée par l'appelant. TargetEmptyError si la source est vide.
 */
export async function withTargetFocus(requested: string, target?: TargetSource): Promise<string | null> {
  if (!target) return requested || null;
  const focus = focusOf(await studyThemes(target), Math.max(60, FIELD_LIMITS.focus - requested.length - 2));
  if (!focus) throw new TargetEmptyError(target);
  return [requested, focus].filter(Boolean).join(", ");
}

/**
 * Concept par défaut de l'exercice ciblé (B21) : la règle la plus coûteuse du journal d'erreurs, puis le point
 * faible le plus grave, puis un piège de « ce qui tombe », puis le concept le plus en retard en répétition
 * espacée ; borné à la taille d'un concept (une ligne retouchée à la main peut la dépasser). Avec `target`,
 * seulement cette source-là, et TargetEmptyError si elle est vide. null s'il n'y a rien du tout.
 */
export async function drillConcept(target?: TargetSource): Promise<string | null> {
  const first = async (source: TargetSource) => (await studyThemes(source, 1).catch(() => []))[0] ?? null;
  const weakest = async () => { try { return await topWeaknessTopic(); } catch { return null; } }; // pas encore de table des faiblesses
  const due = async () => { try { return (await dueConcepts(1))[0] ?? null; } catch { return null; } };
  const order = target ? [() => first(target)] : [() => first("error_log"), weakest, () => first("what_comes_up"), due];
  for (const next of order) {
    const concept = (await next())?.trim();
    if (concept) return concept.length > FIELD_LIMITS.concept ? `${concept.slice(0, FIELD_LIMITS.concept - 1).trimEnd()}…` : concept;
  }
  if (target) throw new TargetEmptyError(target);
  return null;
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
