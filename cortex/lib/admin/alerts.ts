/**
 * CONSOLE ADMIN — alertes en cours, pures : évaluées sur les faits (lib/admin/facts) à chaque
 * lecture. Elles disent ce qui demande d'agir maintenant ; le reste vit dans les pages.
 *
 *  - sources_unreadable : une lecture a échoué ; les chiffres qui en dépendent sont incomplets
 *    (jamais un zéro silencieux) ;
 *  - paying_loss : un compte qui a PAYÉ (même remboursé ensuite) dont le modèle a coûté plus que
 *    l'encaissé net (règle de Ben : un compte reste en bénéfice). Les gratuits qui consomment l'offre
 *    de bienvenue n'en sont pas : c'est leur coût d'acquisition, suivi dans l'économie unitaire ;
 *  - cap : dépense IA du mois face à SPEND_CAP_USD ;
 *  - fail_rate : part des générations terminées en échec sur 24 h au-delà du seuil, sur assez de jobs
 *    pour conclure (même règle que le bilan e-mail) ;
 *  - stuck : job en cours sans signe de vie (le worker bat toutes les 30 s) ;
 *  - stripe_prices : clé Stripe posée mais aucun prix lu (l'intervalle d'une facture vient alors de
 *    la formule actuelle du compte, sinon du mois) ;
 *  - fx_default : FX_USD_JSON absent, des paiements hors dollars sont convertis au pair (1 € = 1 $) ;
 *  - jobs_unreadable : tenants dont les jobs n'ont pas pu être lus (sous-comptage).
 *
 * Seuils et règles coupées : ceux de /admin/alertes (lib/admin/alert-settings), la même table que
 * le bilan e-mail et la page santé. Les alertes de lecture (sources, prix Stripe, change, tenants)
 * ne se coupent pas : elles disent que les chiffres sont faux.
 */
import type { RuleKey, Thresholds as AllThresholds } from "./alert-settings";
import { collectedByUser } from "./economics";
import type { FactJob } from "./jobs";
import { GENERATION_JOBS } from "./metrics";
import type { CatalogPrice } from "./revenue";
import type { FactCost, FactPayment } from "./types";

export type AlertKey = "sources_unreadable" | "paying_loss" | "cap" | "fail_rate" | "stuck" | "stripe_prices" | "fx_default" | "jobs_unreadable";
export type Severity = "critical" | "warning" | "info";

export type Alert = {
  key: AlertKey;
  severity: Severity;
  /** Nombre d'éléments en cause (comptes, jobs, échecs, tenants). */
  count?: number;
  /** Base du taux, quand l'alerte en est un. */
  base?: number;
  /** Valeur mesurée (part du plafond, taux d'échec). */
  value?: number;
  users?: string[];
  /** Sources illisibles (sources_unreadable). */
  sources?: string[];
};

export type Thresholds = Pick<AllThresholds, "capWarn" | "capCritical" | "failRate" | "failMinJobs" | "stuckMinutes">;

export type AlertInput = {
  now: number;
  users: Array<{ id: string; owner: boolean; internal: boolean; email: string | null }>;
  payments: FactPayment[];
  costs: FactCost[];
  spend: { monthUsd: number; capUsd: number | null };
  jobs: FactJob[];
  jobsRead: { tenants: number; skipped: number; degraded: number };
  stripe: { configured: boolean; prices: CatalogPrice[] };
  /** Lectures qui ont échoué (libellés lisibles), vides si tout a été lu. */
  unreadable: string[];
  /** Taux de change réglé ? `foreign` : paiements dans une autre devise que le dollar. */
  fx: { configured: boolean; foreign: number };
};

const WORKING = new Set(["running", "verifying", "compiling"]);
const ORDER: Record<Severity, number> = { critical: 0, warning: 1, info: 2 };

export function evaluateAlerts(f: AlertInput, t: Thresholds, muted: readonly RuleKey[] = []): Alert[] {
  const out: Alert[] = [];
  if (f.unreadable.length) out.push({ key: "sources_unreadable", severity: "critical", count: f.unreadable.length, sources: f.unreadable });
  const clients = new Set(f.users.filter((u) => !u.internal).map((u) => u.id));

  // Tout compte qui a payé un jour : un remboursement intégral (net 0) ne le sort pas de la règle.
  const net = collectedByUser(f.payments.filter((p) => clients.has(p.userId)));
  const cost = new Map<string, number>();
  for (const c of f.costs) if (clients.has(c.userId)) cost.set(c.userId, (cost.get(c.userId) ?? 0) + c.usd);
  const losing = [...net].filter(([id, n]) => (cost.get(id) ?? 0) > Math.max(0, n)).map(([id]) => id).sort();
  if (losing.length) out.push({ key: "paying_loss", severity: "critical", count: losing.length, users: losing });

  const cap = f.spend.capUsd;
  if (cap !== null && cap > 0) {
    const share = f.spend.monthUsd / cap;
    if (share >= t.capCritical) out.push({ key: "cap", severity: "critical", value: share });
    else if (share >= t.capWarn) out.push({ key: "cap", severity: "warning", value: share });
  }

  const since = f.now - 86_400_000;
  const finished = f.jobs.filter((j) => GENERATION_JOBS.has(j.type) && (j.status === "done" || j.status === "error") && j.updated >= since);
  const failed = finished.filter((j) => j.status === "error").length;
  if (finished.length >= t.failMinJobs && failed / finished.length > t.failRate) {
    out.push({ key: "fail_rate", severity: "warning", count: failed, base: finished.length, value: failed / finished.length });
  }

  const stuck = f.jobs.filter((j) => WORKING.has(j.status) && j.alive > 0 && f.now - j.alive > t.stuckMinutes * 60_000);
  if (stuck.length) out.push({ key: "stuck", severity: "warning", count: stuck.length, users: [...new Set(stuck.map((j) => j.owner))] });

  if (f.stripe.configured && !f.stripe.prices.length) out.push({ key: "stripe_prices", severity: "warning" });
  if (!f.fx.configured && f.fx.foreign > 0) out.push({ key: "fx_default", severity: "info", count: f.fx.foreign });
  if (f.jobsRead.skipped > 0) out.push({ key: "jobs_unreadable", severity: "info", count: f.jobsRead.skipped, base: f.jobsRead.tenants });

  return out.filter((a) => !(muted as readonly string[]).includes(a.key)).sort((a, b) => ORDER[a.severity] - ORDER[b.severity]);
}
