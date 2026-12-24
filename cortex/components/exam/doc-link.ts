/**
 * Lien vers un document d'examen (sa page en ligne, son énoncé ou son corrigé en PDF), à l'allure
 * des boutons `sm` du kit : 32 px à la souris, 44 px au doigt.
 *
 * Un <a> natif et non le `Button` partagé : celui-ci rend un Link de Next, qui précharge sa cible
 * dès qu'elle est à l'écran, or la cible est le plus souvent un PDF entier.
 */
export const DOC_LINK =
  "inline-flex h-8 items-center justify-center gap-1.5 whitespace-nowrap rounded-xs border px-3 text-[0.8125rem] font-medium " +
  "transition-[scale,background-color,border-color,color] duration-quick ease-out " +
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-hi " +
  "active:scale-[0.97] motion-reduce:active:scale-100 pointer-coarse:h-11";

/** Allure du bouton secondaire : le cas courant. */
export const DOC_LINK_PLAIN = "border-line bg-card-active text-ink-1 hover:border-line-strong hover:bg-line-strong";

/** Allure du bouton principal, quand le lien porte le seul bouton plein de l'écran. */
export const DOC_LINK_LEAD = "border-transparent bg-primary text-on-primary hover:bg-primary-hover active:bg-primary-active";
