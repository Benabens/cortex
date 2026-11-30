/**
 * Variantes de l'intro (/bienvenue) en attendant le choix de Ben au labo
 * (~/Projects/cortex/design/labo-intro) : une seule constante par écran. Quand le choix
 * est fait, garder la valeur retenue et retirer les autres (CSS et rendu de IntroFlow).
 *
 *  Fond de l'écran 1 : a = annales en filigrane · b = le logo qui se forme · c = texte seul
 *  Écran 2          : a = deux cartes (assistant en avant) · b = une seule voie, l'app en lien
 *                     c = connexion directe (l'écran 2 est déjà celui du connecteur)
 */
export type IntroFond = "a" | "b" | "c";
export type IntroEcran2 = "a" | "b" | "c";

export const INTRO_FOND: IntroFond = "a";
export const INTRO_ECRAN2: IntroEcran2 = "a";

/** `?fond=` et `?e2=` sur /bienvenue, pour comparer les variantes dans l'app avant le choix. */
export function introVariant<T extends string>(raw: string | string[] | undefined, fallback: T): T {
  return raw === "a" || raw === "b" || raw === "c" ? (raw as T) : fallback;
}
