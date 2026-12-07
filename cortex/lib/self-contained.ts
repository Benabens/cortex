import { selfContainedEnabled } from "@/lib/verif-switches";

/**
 * ÉNONCÉS AUTO-SUFFISANTS (chantier « clés fiables » du 29/11/2026). Banc du 24/11 (CS-202, Opus 5.5) :
 * les clés jugées fausses avaient des calculs justes ; c'étaient des énoncés sous-déterminés (une
 * lecture réseau qui peut rendre moins d'octets que demandé, une politique de reprise jamais dite),
 * et la vérification ne pouvait que deviner l'hypothèse du rédacteur. QCM ML : convention de
 * rétropropagation, départage d'une égalité en k-NN, « ‖w‖² ∝ 1/marge » recopié d'une diapositive.
 * La consigne est donnée dès le premier jet ; sans l'interrupteur, les prompts sont inchangés à l'octet.
 */
export const SELF_CONTAINED_EXERCISE_RULE = [
  `ÉNONCÉ AUTO-SUFFISANT (règle dure) : avec l'énoncé SEUL, chaque sous-question n'admet qu'une réponse défendable.`,
  `  - Écris en chiffres chaque paramètre dont la réponse dépend : tailles, délais, débits, état initial, contenu des tables et des caches, valeurs par défaut.`,
  `  - Nomme chaque convention : unités, arrondis, indices, départage d'une égalité, ordre d'exécution, politique en cas de panne ou de reprise.`,
  `  - Quand le résultat d'un appel ou d'un mécanisme peut varier (une lecture qui rend moins d'octets que demandé, un ordonnancement non spécifié, un comportement laissé à l'implémentation), fixe-le explicitement dans l'énoncé.`,
  `  - Le corrigé n'utilise aucune hypothèse que l'énoncé ne donne pas.`,
].join("\n");

export const SELF_CONTAINED_QCM_RULE = [
  `  - QUESTION AUTO-SUFFISANTE (règle dure) : la bonne réponse ne dépend d'aucune convention implicite. Notation, convention de signe ou d'indices, départage d'une égalité (vote à égalité, ex aequo), valeur d'un hyperparamètre, hypothèse sur les données : écris-la dans l'énoncé.`,
  `  - CLÉ EXACTE AU SENS STRICT : exposants, constantes, proportionnalités et conditions de validité justes, pas seulement la formulation approximative d'un support (« inversement proportionnel » n'est pas « inversement proportionnel au carré ») ; une affirmation vraie seulement sous une condition énonce cette condition.`,
].join("\n");

/** Lignes à ajouter au prompt de rédaction ; aucune sans l'interrupteur (prompt identique). */
export function selfContainedLines(kind: "exercise" | "qcm"): string[] {
  if (!selfContainedEnabled()) return [];
  return [kind === "qcm" ? SELF_CONTAINED_QCM_RULE : SELF_CONTAINED_EXERCISE_RULE];
}
