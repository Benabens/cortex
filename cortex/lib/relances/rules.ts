import type { Category, Mode, Outcome, Reason, RuleDef, RuleId, Settings } from "./types";

/**
 * Les neuf relances, telles que validées par Ben le 27/12/2026 (prototype de l'onglet Relances).
 * Les textes « quand / seulement si / l'a fait » sont ceux de la console ; le moteur (engine.ts) est
 * la seule implémentation de ces règles.
 */
export const RULES: Record<RuleId, RuleDef> = {
  premier_cours: {
    id: "premier_cours", name: "Premier cours", category: "conseil", stage: 0, delay: 2, unit: "h",
    when: "s'inscrit", unless: "n'a créé aucun cours", goal: "crée son premier cours", windowDays: 3, priority: 5,
  },
  brancher_assistant: {
    id: "brancher_assistant", name: "Brancher Claude ou ChatGPT", category: "conseil", stage: 0, delay: 24, unit: "h",
    when: "crée son premier cours", unless: "n'a branché ni Claude ni ChatGPT", goal: "branche son assistant", windowDays: 5, priority: 4,
  },
  apres_premier_examen: {
    id: "apres_premier_examen", name: "Après le premier examen blanc", category: "conseil", stage: 1, delay: 1, unit: "h",
    when: "reçoit son premier examen blanc", unless: "n'en a pas encore fait un deuxième", goal: "lance un deuxième examen", windowDays: 7, priority: 6,
  },
  sept_jours: {
    id: "sept_jours", name: "Sept jours sans venir", category: "conseil", stage: 1, delay: 7, unit: "j",
    when: "ne vient plus", unless: "a un examen dans les 60 jours", goal: "refait un exercice", windowDays: 3, priority: 8,
  },
  examen_proche: {
    id: "examen_proche", name: "L'examen approche", category: "rappel", stage: 2, delay: 0, unit: "h",
    when: "a un examen dans 14, 7 ou 2 jours", unless: "n'a pas reçu de rappel depuis 3 jours", goal: "s'entraîne", windowDays: 2, priority: 1,
  },
  apres_examens: {
    id: "apres_examens", name: "Après les examens", category: "conseil", stage: 2, delay: 24, unit: "h",
    when: "passe son dernier examen de la session", unless: "n'en a pas d'autre dans les 10 jours", goal: "répond ou ajoute un cours", windowDays: 14, priority: 3,
  },
  paiement_interrompu: {
    id: "paiement_interrompu", name: "Paiement interrompu", category: "offre", stage: 3, delay: 3, unit: "h",
    when: "commence un paiement sans le finir", unless: "n'a rien acheté depuis", goal: "finit son achat", windowDays: 7, priority: 2,
  },
  credits_bas: {
    id: "credits_bas", name: "Crédits presque épuisés", category: "offre", stage: 3, delay: 1, unit: "h",
    when: "n'a plus assez de crédits pour un examen blanc", unless: "n'a rien racheté", goal: "reprend des crédits", windowDays: 7, priority: 7,
  },
  pro_resilie: {
    id: "pro_resilie", name: "Pro résilié", category: "service", stage: 3, delay: 1, unit: "h",
    when: "résilie son abonnement", unless: "", goal: "dit pourquoi", windowDays: 7, priority: 0,
  },
};

/** Ordre d'affichage (le parcours de l'étudiant). */
export const RULE_ORDER: RuleId[] = [
  "premier_cours", "brancher_assistant", "apres_premier_examen", "sept_jours", "examen_proche",
  "apres_examens", "paiement_interrompu", "credits_bas", "pro_resilie",
];

export const CATEGORY_TEXT: Record<Category, string> = {
  service: "Service", rappel: "Rappel d'examen", conseil: "Conseil", offre: "Offre",
};

export const MODE_TEXT: Record<Mode, string> = { auto: "Automatique", ask: "Avec mon accord", off: "Coupé" };

/** Réglages du PREMIER démarrage (décision de Ben) : tout « Avec mon accord », crédits coupé, interrupteur en pause. */
export const DEFAULT_SETTINGS: Settings = {
  enabled: false,
  modes: {
    premier_cours: "ask", brancher_assistant: "ask", apres_premier_examen: "ask", sept_jours: "ask", examen_proche: "ask",
    apres_examens: "ask", paiement_interrompu: "ask", credits_bas: "off", pro_resilie: "ask",
  },
  weeklyMax: 2,
  dailyMax: 1,
  hourFrom: 8,
  hourTo: 20,
  sunday: false,
  sleepAfter: 3,
  sleepDays: 60,
  keepDays: 4,
  holdout: false,
  holdoutShare: 0.1,
  delays: {},
  firstStartedAt: null,
};

/** Préréglages de la limite hebdomadaire proposés par la console. */
/** Seuil de plaintes : au-delà de 1 pour 1 000 mails partis (30 jours), l'interrupteur général se coupe (webhook.ts) et la console alerte. */
export const COMPLAINT_RATE_MAX = 0.001;
/** En dessous, un clic par erreur suffirait à tout couper : la première plainte alerte, sans couper. */
export const COMPLAINTS_MIN_TO_CUT = 2;

/** Verdict sur 30 jours : rien, prévenir (première plainte), ou couper (au moins deux ET plus de 0,1 %). */
export function complaintVerdict(sent: number, complaints: number): "ok" | "notice" | "cut" {
  if (complaints >= COMPLAINTS_MIN_TO_CUT && complaints > sent * COMPLAINT_RATE_MAX) return "cut";
  return complaints === 1 ? "notice" : "ok";
}

export const PRESETS = {
  doux: { label: "Discret", weeklyMax: 1 },
  eq: { label: "Équilibré", weeklyMax: 2 },
  fort: { label: "Présent", weeklyMax: 4 },
} as const;

/** Raison lisible d'un mail qui ne part pas. `n` : nombre de mails comptés (limites) ou de conseils (sans clic). */
export function reasonText(reason: Reason, n?: number): string {
  switch (reason) {
    case "suspendu": return "Tu as suspendu ses relances";
    case "adresse_rejetee": return "Adresse rejetée par sa messagerie";
    case "refuse_conseils": return "Ne veut plus de conseils";
    case "refuse_rappels": return "Ne veut plus de rappels d'examen";
    case "refuse_offres": return "Ne veut plus d'offres";
    case "deja_fait": return "L'a déjà fait tout seul";
    case "offre_sans_accord": return "Offre : n'a pas donné son accord";
    case "groupe_temoin": return "Groupe témoin";
    case "regroupe": return "Regroupé avec le rappel précédent";
    case "sans_clic": return `Aucun clic sur les ${n ?? 3} derniers conseils`;
    case "trop_de_mails_semaine": return `Déjà ${n ?? 2} mail${(n ?? 2) > 1 ? "s" : ""} en 7 jours, abandonné`;
    case "deja_un_mail_ce_jour": return "Déjà un mail ce jour-là, abandonné";
    case "retire": return "Tu l'as retiré";
    case "pas_valide_a_temps": return "Pas validé à temps";
    case "trop_tard": return "Trop tard pour partir";
    case "en_pause": return "Dû pendant une pause générale";
  }
}

export const OUTCOME_TEXT: Record<Outcome, string> = {
  fait: "L'a fait", clic: "A cliqué", trop_tot: "Trop tôt pour savoir", sans_suite: "Sans suite",
};
