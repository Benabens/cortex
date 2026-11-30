/**
 * Variantes de l'écran 2 de l'intro (/bienvenue) en attendant le choix de Ben au labo
 * (~/Projects/cortex/design/labo-intro). Quand le choix est fait, garder la valeur retenue
 * et retirer les autres (CSS et rendu de IntroFlow). L'écran 1 est fixé : le logo qui se forme.
 *
 *  a = deux cartes (assistant en avant) · b = une seule voie, l'app en lien
 *  c = connexion directe (l'écran 2 est déjà celui du connecteur)
 */
export type IntroEcran2 = "a" | "b" | "c";

export const INTRO_ECRAN2: IntroEcran2 = "a";

/** `?e2=` sur /bienvenue, pour comparer les variantes dans l'app avant le choix. */
export function introVariant<T extends string>(raw: string | string[] | undefined, fallback: T): T {
  return raw === "a" || raw === "b" || raw === "c" ? (raw as T) : fallback;
}
