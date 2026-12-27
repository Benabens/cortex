/**
 * NETTOYAGE DU TEXTE D'UNE PAGE À L'INGESTION, un seul pour tous les chemins (script d'ingestion, dépôt
 * d'annale depuis l'app, le connecteur ou `cortex push`). Module pur.
 *
 * Deux formes :
 * - `flatText` : tout sur une ligne, blancs resserrés. Polycopiés et notes : leur découpage en chapitres
 *   (lib/chapters) lit une ligne par page.
 * - `linedText` : les lignes gardées, blancs resserrés dans chaque ligne, lignes vides retirées. Séries,
 *   corrigés et annales : leur découpage en exercices (lib/method/exercises, lib/annale-exercises) cherche
 *   « Exercice n » en DÉBUT de ligne. Recollée sur une ligne, une page d'annale qui commence par son en-tête
 *   (« Université … — page 1/4 Exercice 1 … ») ne donnait AUCUN exercice : chaque épreuve n'était qu'un bloc,
 *   rangé sous une seule notion (PHYS-114, 26/12/2026 : une notion à 50 %, les ondes à moins de 3 %).
 */

/** Blancs resserrés, tout sur une ligne (l'espace insécable compris). */
export const flatText = (s: string): string => s.replace(/\s+/g, " ").replace(/\u00a0/g, " ").trim();

/** Lignes gardées, chacune nettoyée comme `flatText` ; les lignes vides disparaissent. */
export const linedText = (s: string): string => s.split(/\r?\n/).map(flatText).filter(Boolean).join("\n");

/** Les supports dont le texte garde ses lignes : séries et feuilles d'exercices (corrigés compris), annales. */
const LINED_TYPES: ReadonlySet<string> = new Set(["serie", "exercise", "final", "midterm"]);

/** Le nettoyage d'une page d'un support de type `type` (`sources.type`). */
export const pageCleaner = (type: string): ((s: string) => string) => (LINED_TYPES.has(type) ? linedText : flatText);
