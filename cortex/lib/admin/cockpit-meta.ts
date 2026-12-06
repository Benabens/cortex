// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
/**
 * CONSOLE ADMIN — ce que chaque métrique nord affiche : libellé, nature du chiffre, et SA SOURCE
 * (décision de Ben : chaque chiffre dit d'où il vient). Le calcul vit dans lib/admin/cockpit.
 */
import type { CockpitKey, CockpitMetric } from "./cockpit";
import { f, formatValue, type ValueKind } from "./present";

export type MetricMeta = {
  label: string; kind: ValueKind;
  /** Courbe pour un stock ou un taux, barres pour un flux compté par tranche. */
  mode: "line" | "bar";
  source: string; detail: (m: CockpitMetric) => string | null;
};

const n = (x: number | null | undefined) => f.number(x ?? 0, 0);
const plural = (x: number | null | undefined, one: string, many: string) => ((x ?? 0) >= 2 ? many : one);

export const COCKPIT_META: Record<CockpitKey, MetricMeta> = {
  mrr: {
    label: "MRR",
    kind: "money",
    mode: "line",
    source:
      "Postgres : factures d'abonnement payées (stripe_payments, hors taxes, part remboursée ou contestée déduite) et résiliations (subscriptions). Une facture couvre son mois, ou son année ramenée au mois, plus 3 jours de grâce ; l'intervalle vient du prix Stripe au même montant, à défaut de la formule du compte. Converti en dollars (FX_USD_JSON ; sans réglage, 1 € = 1 $). Hors comptes internes (vous, relecteurs, tests).",
    detail: (m) => `${n(m.detail?.subscribers)} ${plural(m.detail?.subscribers, "abonné", "abonnés")}`,
  },
  revenue: {
    label: "Encaissé net",
    kind: "money",
    mode: "bar",
    source:
      "Postgres stripe_payments : packs et abonnements payés sur la période, TVA, frais Stripe (Billing et litiges compris), remboursements et litiges déduits. Converti en dollars (FX_USD_JSON ; sans réglage, 1 € = 1 $). Hors comptes internes.",
    detail: (m) => `brut ${formatValue("money", m.detail?.grossUsd ?? 0)}`,
  },
  payers: {
    label: "Payants",
    kind: "count",
    mode: "line",
    source:
      "Postgres stripe_payments : comptes avec au moins un paiement (pack ou abonnement) non remboursé en entier dans les 30 jours qui précèdent, à la fin de la période puis de chaque tranche. Hors comptes internes.",
    detail: () => "paiement sur 30 jours glissants",
  },
  signups: {
    label: "Inscrits",
    kind: "count",
    mode: "bar",
    source:
      "Postgres users.created_at, hors propriétaire, relecteurs et personas de test. Les comptes d'avant le suivi des inscriptions (date estimée par leur première trace) ne comptent pas dans la période.",
    detail: (m) => `${n(m.detail?.total)} au total`,
  },
  activation: {
    label: "Activation",
    kind: "rate",
    mode: "line",
    source:
      "Postgres : parmi les inscrits dont les 7 jours suivant l'inscription se sont écoulés dans la période (élargie à 7 jours au moins), part qui a lancé une première génération (gen_events, jobs : examen, QCM, exercice, série ; ni les aides ni la préparation d'un cours) dans ces 7 jours. Les inscrits plus récents pas encore actifs sont « en attente », hors du taux.",
    detail: (m) => {
      const base = m.detail?.base ?? 0;
      if (!base) return "aucun inscrit sur la période";
      const pending = m.detail?.pending ?? 0;
      return `sur ${n(base)} ${plural(base, "inscrit", "inscrits")}${pending ? ` · ${n(pending)} en attente` : ""}`;
    },
  },
  retention: {
    label: "Rétention S+4",
    kind: "rate",
    mode: "line",
    source:
      "Postgres : comptes dont la 4e semaine (jours 28 à 35 après l'inscription) s'est terminée dans la période, élargie à 28 jours au moins, et qui ont agi pendant cette semaine (génération, cours créé, assistant connecté, appel au modèle). Élargie, elle se compare aux 28 jours d'avant.",
    detail: (m) => {
      const base = m.detail?.base ?? 0;
      return base ? `sur ${n(base)} ${plural(base, "compte arrivé", "comptes arrivés")} à S+4` : "aucun compte arrivé à S+4";
    },
  },
  margin: {
    label: "Marge IA",
    kind: "money",
    mode: "bar",
    source:
      "Encaissé net (stripe_payments) moins le coût du modèle des comptes clients sur la période (llm_usage.cost_usd : estimé à l'appel, jetons × tarif du modèle). Hors marge mais indiqué à part : votre consommation, celle des relecteurs et comptes de test, et l'outil gratuit.",
    detail: (m) => `coût IA ${formatValue("money", m.detail?.costUsd ?? 0)} · hors marge ${formatValue("money", m.detail?.asideUsd ?? 0)}`,
  },
  active: {
    label: "Actifs maintenant",
    kind: "count",
    mode: "bar",
    source:
      "Postgres : comptes clients avec une trace dans les 15 dernières minutes (tenants.last_seen, appel au modèle, battement d'un job, connexion). La courbe compte les comptes ayant agi dans chaque tranche ; pas de comparaison pour un instantané.",
    detail: (m) => `${n(m.detail?.day)} sur 24 h · ${n(m.detail?.week)} sur 7 j · ${n(m.detail?.month)} sur 30 j`,
  },
};

export const COCKPIT_ORDER: CockpitKey[] = ["mrr", "revenue", "payers", "signups", "activation", "retention", "margin", "active"];

export function cockpitKeyOf(v: string | string[] | undefined): CockpitKey {
  const k = Array.isArray(v) ? v[0] : v;
  return (COCKPIT_ORDER as string[]).includes(k ?? "") ? (k as CockpitKey) : "mrr";
}
