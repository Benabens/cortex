/**
 * Gabarit des sections de /compte et /compte/assistants (dialecte M2) : pas de carte, un filet
 * au-dessus de chaque section, un titre de 14 px, des lignes fines et des chiffres en chasse fixe.
 * Un seul endroit pour ces classes : les deux pages restent au même pas.
 */

/** Le filet et le retrait d'une section ; la première de sa colonne n'en a pas. */
export const sectionFrame = "min-w-0 border-t border-line pt-5 first:border-t-0 first:pt-0";
export const section = `grid gap-3.5 ${sectionFrame}`;
/** Section à plusieurs blocs (solde, offres, historique) : un pas plus large entre eux. */
export const sectionWide = `grid gap-7 ${sectionFrame}`;
export const sectionTitle = "text-[0.875rem] font-semibold leading-[1.3] text-ink-1";
export const sectionHint = "max-w-[46rem] text-[0.8125rem] leading-[1.45] text-ink-3";
/** Titre d'un bloc à l'intérieur d'une section. */
export const groupTitle = "text-[0.8125rem] font-semibold leading-[1.4] text-ink-1";
export const body = "text-[0.8125rem] leading-[1.5] text-ink-2";
export const note = "text-[0.75rem] leading-[1.5] text-ink-3";
/** Ligne libellé / valeur : le libellé à gauche sur une colonne fixe, la valeur à côté. */
export const defRow = "grid gap-x-6 gap-y-1 border-t border-line py-3 sm:grid-cols-[11rem_minmax(0,1fr)]";
/** Tableau à lignes fines : en-têtes de 12 px, cellules alignées sur la ligne de base. */
export const th = "px-2 py-2 text-[0.75rem] font-normal text-ink-3 first:pl-0 last:pr-0";
export const td = "px-2 py-2.5 align-baseline first:pl-0 last:pr-0";
export const figure = "font-data text-[0.8rem] tabular";
/** Lien seul sur sa ligne : 44 px de cible au doigt. */
export const standaloneLink = "lnk inline-flex w-fit items-center gap-1.5 text-[0.8125rem] pointer-coarse:min-h-11";
/** Case à cocher et son texte : la ligne entière est la cible. */
export const checkRow = "flex items-start gap-2.5 pointer-coarse:min-h-11";
export const checkBox = "mt-[0.1875rem] size-4 shrink-0 accent-[var(--color-accent)]";
