/**
 * CONSOLE ADMIN — les faits normalisés que lit lib/admin/facts (une passe, en cache court) et que
 * consomment les calculs purs (cockpit, revenus, cohortes…). Tous les instants sont en ms UTC ;
 * tous les montants en dollars (le coût du modèle l'est, et l'encaissé y est converti par
 * FX_USD_JSON : la marge compare deux sommes dans la même unité).
 */
import type { MrrIndex } from "./revenue";
import type { PlanKey, SignupMethod } from "./metrics";

export type FactUser = {
  id: string;
  email: string | null;
  createdAt: number | null;
  /** Date estimée par la première trace (comptes d'avant la colonne created_at). */
  createdEstimated: boolean;
  method: SignupMethod;
  /** Propriétaire, relecteur ou persona de test : montré dans les tables, sorti des chiffres d'affaires. */
  internal: boolean;
  owner: boolean;
  mcp: boolean;
  country: string | null;
  plan: PlanKey | null;
  lastActiveAt: number | null;
  /** Première génération (examen, QCM, exercice, entraînement, correction, série) : l'activation. */
  firstGenerationAt: number | null;
};

export type FactPayment = {
  userId: string;
  kind: "pack" | "subscription";
  paidAt: number;
  grossUsd: number;
  netUsd: number;
};

export type FactCost = { userId: string; at: number; usd: number; calls: number };
export type FactActivity = { userId: string; at: number };

export type CockpitInput = {
  now: number;
  users: FactUser[];
  payments: FactPayment[];
  mrr: MrrIndex;
  /** Coût du modèle agrégé par heure (ou par jour au-delà de l'historique horaire). */
  costs: FactCost[];
  /** Traces d'activité datées (appels au modèle, générations, cours créés, jobs). */
  activity: FactActivity[];
};
