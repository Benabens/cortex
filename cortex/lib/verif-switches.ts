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
 *    au banc. Absente : suit CORTEX_KEYS_CONFIRMED ; « 1 » ou « 0 » la force.
 */

/** Relecture de check_answer : active sauf CORTEX_CHECK_REVIEW=0. */
export function checkReviewEnabled(): boolean {
  return process.env.CORTEX_CHECK_REVIEW !== "0";
}

/** Relecture du drill : seulement avec CORTEX_DRILL_REVIEW=1. */
export function drillReviewEnabled(): boolean {
  return process.env.CORTEX_DRILL_REVIEW === "1";
}

/** Nouvelle vérification des examens et des QCM : seulement avec CORTEX_VERIFY_V2=1. */
export function verifyV2Enabled(): boolean {
  return process.env.CORTEX_VERIFY_V2 === "1";
}

/** Clés confirmées ou retirées (examen, QCM) : seulement avec CORTEX_KEYS_CONFIRMED=1. */
export function keysConfirmedEnabled(): boolean {
  return process.env.CORTEX_KEYS_CONFIRMED === "1";
}

/** Consigne d'énoncés auto-suffisants : CORTEX_SELF_CONTAINED si posée, sinon comme CORTEX_KEYS_CONFIRMED. */
export function selfContainedEnabled(): boolean {
  const v = process.env.CORTEX_SELF_CONTAINED;
  return v === "1" || v === "0" ? v === "1" : keysConfirmedEnabled();
}
