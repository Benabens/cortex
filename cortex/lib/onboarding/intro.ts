import { authGet, authRun } from "@/db/auth-store";
import { nowStr } from "@/db/q";
import { updateLoopsContact } from "@/lib/loops";
import { inc, log } from "@/lib/metrics";

/**
 * INTRO DU PREMIER LOGIN (/bienvenue) — l'état vit sur le compte (users.intro_*), jamais dans
 * le navigateur : vue une fois sur un appareil = plus jamais remontrée sur un autre.
 *
 *   NULL      compte d'avant la mise en ligne : jamais renvoyé vers l'intro
 *   pending   posé par la seule inscription (adapter Auth.js) : l'accueil renvoie vers /bienvenue
 *   seen      l'intro s'est affichée (onglet fermé avant la fin compris) : plus de renvoi
 *   completed | skipped   chemin choisi (mcp | app) ou « Passer » / Échap
 *
 * « Revoir l'intro » (menu du compte) et `?intro=1` rouvrent /bienvenue sans toucher à l'état.
 */

export type IntroState = "pending" | "seen" | "completed" | "skipped";
export type IntroPath = "mcp" | "app";

export const INTRO_ROUTE = "/bienvenue";

/** Appelé à la création du compte, et seulement là. */
export async function markIntroPending(userId: string): Promise<void> {
  await authRun(`UPDATE users SET intro_state = 'pending' WHERE id = ? AND intro_state IS NULL`, userId);
}

/** Cible de redirection de l'accueil : /bienvenue si l'intro attend (ou est forcée), sinon null. */
export async function introRedirectTarget(userId: string, opts: { forced?: boolean } = {}): Promise<string | null> {
  if (opts.forced) return INTRO_ROUTE;
  const row = await authGet<{ intro_state: string | null }>(`SELECT intro_state FROM users WHERE id = ?`, userId);
  return row?.intro_state === "pending" ? INTRO_ROUTE : null;
}

export type IntroEvent = "shown" | "completed" | "skipped";

const NEXT_STATE: Record<IntroEvent, { from: IntroState[]; to: IntroState }> = {
  shown: { from: ["pending"], to: "seen" },
  completed: { from: ["pending", "seen"], to: "completed" },
  skipped: { from: ["pending", "seen"], to: "skipped" },
};

export function isIntroEvent(v: unknown): v is IntroEvent {
  return v === "shown" || v === "completed" || v === "skipped";
}

export function isIntroPath(v: unknown): v is IntroPath {
  return v === "mcp" || v === "app";
}

export async function introStatus(userId: string): Promise<{ state: IntroState | null; path: IntroPath | null }> {
  const row = await authGet<{ intro_state: string | null; intro_path: string | null }>(
    `SELECT intro_state, intro_path FROM users WHERE id = ?`, userId,
  );
  const state = row?.intro_state;
  return {
    state: state === "pending" || state === "seen" || state === "completed" || state === "skipped" ? state : null,
    path: isIntroPath(row?.intro_path) ? row.intro_path : null,
  };
}

/**
 * Enregistre un moment de l'intro. Seul le premier passage d'un compte neuf écrit (le premier
 * verdict reste, une revue par le menu ne le réécrit pas) ; chaque événement est compté
 * (intro_shown / intro_completed / intro_skipped), revues comprises, marquées `replay`.
 * Le chemin part aussi sur le contact Loops, sans jamais faire échouer l'appel.
 */
export async function recordIntro(userId: string, event: IntroEvent, path: IntroPath | null = null): Promise<void> {
  const rule = NEXT_STATE[event];
  const now = nowStr();
  const placeholders = rule.from.map(() => "?").join(",");
  const done = event === "shown" ? "" : ", intro_done_at = ?, intro_path = ?";
  const before = await authGet<{ intro_state: string | null; email: string | null }>(
    `SELECT intro_state, email FROM users WHERE id = ?`, userId,
  );
  const applies = !!before?.intro_state && (rule.from as string[]).includes(before.intro_state);
  if (applies) {
    await authRun(
      `UPDATE users SET intro_state = ?, intro_seen_at = COALESCE(intro_seen_at, ?)${done}
        WHERE id = ? AND intro_state IN (${placeholders})`,
      rule.to, now, ...(event === "shown" ? [] : [now, path]), userId, ...rule.from,
    );
  }
  const labels = { event, path: path ?? "none", replay: applies ? "0" : "1" };
  inc("cortex_intro_total", labels);
  log("info", `intro_${event}`, labels);
  if (applies && event !== "shown") {
    void updateLoopsContact({ email: before?.email ?? undefined, userId }, { introPath: path ?? "skipped" }).catch(() => {});
  }
}
