/**
 * INTERRUPTEURS DES NOUVELLES VÉRIFICATIONS (décision de Ben, 24/11/2026). Chaque contrôle ajouté
 * coûte des appels : il ne tourne en prod que si son coût tient dans le prix de l'action.
 *
 *  - CORTEX_CHECK_REVIEW : relecture de check_answer (re-résolution sans la réponse de l'étudiant,
 *    comparaison). ACTIVE par défaut (banc du 24/11 : p95 0,22 $ pour une aide à 0,3 crédit) ;
 *    « 0 » la coupe.
 *  - CORTEX_DRILL_REVIEW : relecture du drill (re-résolution sans le corrigé, comparaison, une
 *    réécriture). COUPÉE par défaut (p95 0,31 $ > 0,3 crédit) ; « 1 » l'active (prévu le 01/12, aide
 *    à 0,5 crédit).
 *  - CORTEX_VERIFY_V2 : nouvelle chaîne d'examen et de QCM — re-résolution sans le corrigé puis
 *    comparaison, égalités recalculées, hypothèses manquantes, réparation avant régénération, clé
 *    fausse retirée ; audit QCM « expert hors du cours » avec énoncé réparé. COUPÉE par défaut :
 *    gain non démontré au banc (CS-202 7/8 puis 4/8 contre 6/8) ; « 1 » l'active.
 *  - CORTEX_KEYS_CONFIRMED : clés confirmées ou retirées (chantier du 29/11). L'examen passe par la
 *    nouvelle chaîne, et une réparation (corrigé ou énoncé réécrit) n'est gardée que si une deuxième
 *    résolution à l'aveugle de l'exercice réparé trouve les mêmes réponses ; sinon l'exercice est
 *    régénéré, puis retiré (son slot est recomblé, ou remboursé). Aucune clé non confirmée ne part :
 *    ni « gardé (faible) », ni « non vérifié », ni question ouverte d'un QCM sans vérification.
 *    S'y ajoutent la consigne d'énoncés auto-suffisants à la rédaction et le contrôle des faits du
 *    cours avant qu'ils deviennent des clés de QCM. COUPÉE par défaut : banc du 30/11 (Opus 5.5,
 *    3 passages) clés CS-202 7, 8, 8/8 et QCM ML 22, 22, 22/23 (réf. 6, 6, 4 et 22, 22, 19), mais
 *    examen 7,1 à 12,3 $ (réf. 6,3 à 7,5 $), au-dessus de 7 $ au p95 ; « 1 » l'active.
 *  - CORTEX_SELF_CONTAINED : la seule consigne d'énoncés auto-suffisants, pour la mesurer à part
 *    au banc. Absente : suit CORTEX_KEYS_CONFIRMED (et CORTEX_GEN_MODE=light) ; « 1 » ou « 0 » la force.
 *  - CORTEX_GEN_MODE : « light » = génération seule (décision de Ben du 05/12/2026). Relecture des
 *    13 clés « fausses » des bancs du 29-30/11 : aucune erreur de calcul ni de raisonnement d'Opus 5.5,
 *    10 énoncés qui laissaient une 2e réponse défendable, 2 QCM à deux options défendables, 1 point
 *    pédant. Opus rédige exercice et corrigé (consigne d'énoncés auto-suffisants comprise) ; plus
 *    aucune re-résolution, réparation confirmée, régénération, audit adversarial, révision après
 *    audit ni contrôle des faits par un modèle. Un contenu produit = UN appel Opus (décision de Ben
 *    du 07/12/2026, « pas besoin de vérifier, Opus 5.5 est bon ») : l'architecte conçoit le piège et
 *    rédige l'exercice dans le même appel (site writeFromDesign, plus de designTrap), et la passe
 *    légère du 05/12 (signalement Sonnet, reformulation Opus) est retirée partout. Restent les
 *    contrôles sans modèle (lib/light-review : accolades LaTeX, égalités recalculées, sous-questions
 *    sans réponse, figure ; QCM : options répétées, nombre d'options, explication hors options, même
 *    fait testable, plafonds par notion), qui marquent sans réécrire ni retirer. Examen, QCM (fermées
 *    et ouvertes), exercice seul, Labs, parcours de révision. Prime sur CORTEX_KEYS_CONFIRMED et
 *    CORTEX_VERIFY_V2 pour ces générations.
 *    Étendu à TOUT site qui appelle un modèle (décision de Ben du 07/12/2026, « Opus only pour la gen,
 *    le reste on s'en pète ») :
 *     - contenu rendu à l'étudiant = UN appel Opus, une passe : drill et check_answer (prime sur
 *       CORTEX_DRILL_REVIEW et CORTEX_CHECK_REVIEW : plus de re-résolution ni de contrôle), indice du
 *       tuteur, fiche de préparation d'une série ; exercice Labs comme l'exercice seul (contrôles
 *       sans modèle, plus de vérification à l'aveugle ni de régénération) ; questions composées sans juge, une
 *       version de plus seulement si l'exécution du code la rejette ; QCM sans seconde réparation des
 *       distracteurs ni réécriture des explications au contrôle final ; parcours de révision sans
 *       vérification ni audit ;
 *     - mécanique (plan, format, index, classement, point faible, schéma…) = Sonnet ou Haiku, une
 *       passe ; un appel « sonnet » sans effort demandé part à l'effort bas (lib/llm) ;
 *     - une sortie JSON illisible n'est redemandée qu'une fois (deux essais au lieu de trois).
 *    Absent : rien ne change.
 *    Libellés (décision de Ben du 06/12/2026) : en mode light, AUCUN libellé de vérification, nulle
 *    part (ni « vérifié », ni « relu », ni « non vérifié », ni « prouvé ») : app, PDF, connecteur
 *    MCP, exports. Voir `verifyLabelsHidden`.
 */

/** Relecture de check_answer : active sauf CORTEX_CHECK_REVIEW=0 ; jamais en génération seule. */
export function checkReviewEnabled(): boolean {
  return !genLightEnabled() && process.env.CORTEX_CHECK_REVIEW !== "0";
}

/** Relecture du drill : seulement avec CORTEX_DRILL_REVIEW=1 ; jamais en génération seule. */
export function drillReviewEnabled(): boolean {
  return !genLightEnabled() && process.env.CORTEX_DRILL_REVIEW === "1";
}

/** Nouvelle vérification des examens et des QCM : seulement avec CORTEX_VERIFY_V2=1. */
export function verifyV2Enabled(): boolean {
  return process.env.CORTEX_VERIFY_V2 === "1";
}

/** Clés confirmées ou retirées (examen, QCM) : seulement avec CORTEX_KEYS_CONFIRMED=1. */
export function keysConfirmedEnabled(): boolean {
  return process.env.CORTEX_KEYS_CONFIRMED === "1";
}

/** Génération seule (tout site qui appelle un modèle, voir plus haut) : seulement avec CORTEX_GEN_MODE=light. */
export function genLightEnabled(): boolean {
  return process.env.CORTEX_GEN_MODE?.trim().toLowerCase() === "light";
}

/**
 * Aucun libellé de vérification à montrer : mode light actif, ou contenu généré en mode light
 * (`verify_method = "light"`), qui reste sans libellé si l'interrupteur est retiré ensuite.
 */
export function verifyLabelsHidden(method?: string | null): boolean {
  return genLightEnabled() || method === "light";
}

/** Consigne d'énoncés auto-suffisants : CORTEX_SELF_CONTAINED si posée, sinon avec CORTEX_KEYS_CONFIRMED ou CORTEX_GEN_MODE=light. */
export function selfContainedEnabled(): boolean {
  const v = process.env.CORTEX_SELF_CONTAINED;
  return v === "1" || v === "0" ? v === "1" : keysConfirmedEnabled() || genLightEnabled();
}
