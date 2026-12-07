/**
 * Prénom affiché par l'intro (/bienvenue) : Google peut le livrer en minuscules (« benjamin »).
 * Majuscule à l'initiale de chaque partie (Jean-Pierre, Marie Claire, D'Arcy), le reste tel quel
 * (« McKenzie » ne devient pas « Mckenzie »).
 */
export function capitalizeFirstName(name: string): string {
  return name.replace(/(^|[\s\-'’])(\p{Ll})/gu, (_, sep: string, letter: string) => sep + letter.toUpperCase());
}

/** Premier mot du nom complet, capitalisé et borné à 40 caractères ; null sans nom (lien magique). */
export function firstNameOf(fullName: string | null | undefined): string | null {
  const first = fullName?.trim().split(/\s+/)[0] ?? "";
  return first ? capitalizeFirstName(first.slice(0, 40)) : null;
}
