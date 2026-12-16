/**
 * Nom et taille d'un fichier déposé sur Cortex — module pur, partagé par le dépôt (lib/course-source) et par le
 * navigateur qui lit le dossier de l'ordinateur (lib/local-folder : « déjà sur Cortex », « trop gros »).
 */

/** Plafond par fichier du dépôt (même que l'import de l'app). */
export const SOURCE_MAX_BYTES = 30 * 1024 * 1024;

/** Base de nom sûre sous laquelle le dépôt range un fichier : sans extension d'origine, caractères sûrs, bornée. */
export const safeStem = (base: string) =>
  base.replace(/\.[a-z0-9]{1,5}$/i, "").replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^[._]+|_+$/g, "").slice(0, 80);
