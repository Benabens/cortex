import { authGet, authRun } from "@/db/auth-store";
import { inc, log } from "@/lib/metrics";
import type { RedesignNoticeEvent, RedesignNoticeState } from "./redesign-notice-config";

/**
 * ANNONCE DU NOUVEAU DESIGN : une visite en trois arrêts (components/shell/RedesignTour), montrée
 * une seule fois par compte, tous appareils confondus, aux seuls comptes qui ont connu l'ancienne
 * interface. L'état vit sur le compte (users.redesign_notice), comme l'intro du premier login :
 *
 *   NULL      compte né avec le nouveau design : jamais montrée
 *   pending   posé une seule fois, au premier démarrage de ce code, sur les comptes existants
 *             (db/auth-store, markRedesignNoticeOnce) : la visite attend
 *   shown     la visite s'est affichée (onglet fermé avant la fin compris) : plus jamais
 *   done | skipped   bouton final, ou Passer / Échap / clic dehors
 *
 * Jamais en plus de l'intro : un compte dont l'intro attend n'est pas marqué, et ne reçoit pas la
 * visite tant qu'elle attend. « Nouveautés » (Compte) rejoue la visite par `?annonce=1`, sans
 * toucher à l'état.
 */

export { REDESIGN_REPLAY_PARAM, type RedesignNoticeEvent, type RedesignNoticeState } from "./redesign-notice-config";

const NEXT_STATE: Record<RedesignNoticeEvent, { from: RedesignNoticeState[]; to: RedesignNoticeState }> = {
  shown: { from: ["pending"], to: "shown" },
  done: { from: ["pending", "shown"], to: "done" },
  skipped: { from: ["pending", "shown"], to: "skipped" },
};

export function isRedesignNoticeEvent(v: unknown): v is RedesignNoticeEvent {
  return v === "shown" || v === "done" || v === "skipped";
}

/** La visite attend-elle ce compte ? Une erreur de lecture vaut « non » : l'app reste utilisable. */
export async function redesignNoticeDue(userId: string): Promise<boolean> {
  if (!userId) return false;
  const row = await authGet<{ redesign_notice: string | null; intro_state: string | null }>(
    `SELECT redesign_notice, intro_state FROM users WHERE id = ?`, userId,
  ).catch(() => undefined);
  return row?.redesign_notice === "pending" && row.intro_state !== "pending";
}

export async function redesignNoticeState(userId: string): Promise<RedesignNoticeState | null> {
  const row = await authGet<{ redesign_notice: string | null }>(`SELECT redesign_notice FROM users WHERE id = ?`, userId);
  const v = row?.redesign_notice;
  return v === "pending" || v === "shown" || v === "done" || v === "skipped" ? v : null;
}

/**
 * Remet la visite en attente pour un compte précis : personas « annonce-… » des tests de bout en
 * bout, et compte de démonstration du banc. Jamais appelé par l'inscription.
 */
export async function markRedesignNoticePending(userId: string): Promise<void> {
  await authRun(`UPDATE users SET redesign_notice = 'pending', redesign_notice_at = NULL WHERE id = ?`, userId);
}

/**
 * Enregistre un moment de la visite. Seul le premier passage écrit, et le premier verdict reste ;
 * une revue (« Nouveautés ») n'écrit rien. Chaque événement est compté
 * (cortex_redesign_notice_total{event}), pour savoir combien la regardent jusqu'au bout.
 */
export async function recordRedesignNotice(userId: string, event: RedesignNoticeEvent): Promise<void> {
  const rule = NEXT_STATE[event];
  const placeholders = rule.from.map(() => "?").join(",");
  const before = await redesignNoticeState(userId);
  const applies = !!before && rule.from.includes(before);
  if (applies) {
    await authRun(
      `UPDATE users SET redesign_notice = ?, redesign_notice_at = COALESCE(redesign_notice_at, ?)
        WHERE id = ? AND redesign_notice IN (${placeholders})`,
      rule.to, new Date().toISOString(), userId, ...rule.from,
    );
  }
  const labels = { event, applied: applies ? "1" : "0" };
  inc("cortex_redesign_notice_total", labels);
  log("info", `redesign_notice_${event}`, labels);
}
