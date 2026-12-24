/**
 * Réglages de l'annonce du nouveau design (lib/onboarding/redesign-notice), sans aucun import :
 * db/auth-store les lit pendant la migration du démarrage, et la visite (côté navigateur) aussi.
 */

export type RedesignNoticeState = "pending" | "shown" | "done" | "skipped";
export type RedesignNoticeEvent = "shown" | "done" | "skipped";

/** Paramètre d'adresse qui rejoue la visite (lien « Nouveautés » de Compte), sans toucher à l'état. */
export const REDESIGN_REPLAY_PARAM = "annonce";

/** Clé de `app_meta` posée par le marquage des comptes existants : présente = marquage déjà fait. */
export const REDESIGN_NOTICE_MARK_KEY = "redesign_notice_marked";

/**
 * Mise en ligne du nouveau design (PR #113), en UTC, au format `AAAA-MM-JJ HH:MM:SS`. Un compte créé
 * après cette date n'a connu que le nouveau design : il n'est pas marqué, quand sa date de création
 * est connue (`users.created_at`, NULL pour les comptes d'avant la console admin).
 * `null` = l'annonce part avec le nouveau design : tous les comptes existants sont marqués.
 * Si l'annonce part après la #113, poser ici la date de son déploiement avant de la mettre en ligne.
 */
export const REDESIGN_LIVE_AT: string | null = null;
