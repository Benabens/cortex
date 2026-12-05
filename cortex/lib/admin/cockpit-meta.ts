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
      "Postgres : factures d'abonnement payées (stripe_payments, hors taxes, part remboursée ou contestée déduite) et résiliations (subscriptions). Une facture couvre son mois, ou son année ramenée au mois, plus 3 jours de grâce. Converti en dollars (FX_USD_JSON). Hors comptes internes.",
    detail: (m) => `${n(m.detail?.subscribers)} ${plural(m.detail?.subscribers, "abonné", "abonnés")}`,
  },
  revenue: {
    label: "Encaissé net",
    kind: "money",
    mode: "bar",
    source:
      "Postgres stripe_payments : packs et abonnements payés sur la période, TVA, frais Stripe (Billing compris), remboursements et litiges déduits, en dollars. Hors comptes internes.",
    detail: (m) => `brut ${formatValue("money", m.detail?.grossUsd ?? 0)}`,
  },
  payers: {
    label: "Payants",
    kind: "count",
    mode: "bar",
    source: "Postgres stripe_payments : comptes distincts avec au moins un paiement (pack ou abonnement) sur la période. Hors comptes internes.",
    detail: () => "au moins un paiement",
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
      "Postgres : part des inscrits de la période dont la première génération (gen_events, jobs) a eu lieu dans les 7 jours suivant l'inscription. Un inscrit de moins de 7 jours pas encore actif compte comme non activé et est signalé « en attente ».",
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
      "Postgres : comptes dont la 4e semaine (jours 28 à 35 après l'inscription) s'est terminée dans la période, élargie à 28 jours au moins, et qui ont agi pendant cette semaine (génération, cours créé, assistant connecté, appel au modèle).",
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
      "Encaissé net (stripe_payments) moins le coût réel du modèle (llm_usage) des comptes clients sur la période. Votre propre consommation n'entre pas dans le calcul ; elle est indiquée à part.",
    detail: (m) => `coût IA ${formatValue("money", m.detail?.costUsd ?? 0)} · le vôtre ${formatValue("money", m.detail?.ownerCostUsd ?? 0)} à part`,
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
