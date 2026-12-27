/**
 * RELANCES : les formes partagées par le moteur (engine.ts), la base (store.ts, facts.ts), l'envoi
 * (lot B), la console (lot C) et les préférences de l'étudiant (lot D). Les instants sont des
 * millisecondes depuis l'époque (UTC) ; les heures d'envoi se lisent dans le fuseau de l'étudiant.
 */

/** Identifiant STABLE d'une règle : il vit en base (clés d'envoi, journal). Ne jamais renommer. */
export type RuleId =
  | "premier_cours"
  | "brancher_assistant"
  | "apres_premier_examen"
  | "sept_jours"
  | "examen_proche"
  | "apres_examens"
  | "paiement_interrompu"
  | "credits_bas"
  | "pro_resilie";

/** service : passe toujours (hors limite, même le dimanche) ; rappel : compte dans la limite mais passe toujours. */
export type Category = "service" | "rappel" | "conseil" | "offre";

/** auto : part seul ; ask : attend l'accord de l'admin ; off : jamais proposé. */
export type Mode = "auto" | "ask" | "off";

export type RuleDef = {
  id: RuleId;
  /** Nom affiché dans la console. */
  name: string;
  category: Category;
  /** Étape du parcours (0 premiers pas, 1 prise en main, 2 examens, 3 achats). */
  stage: 0 | 1 | 2 | 3;
  /** Délai par défaut après le fait, dans l'unité `unit`. */
  delay: number;
  unit: "h" | "j";
  /** « Quand l'étudiant … » */
  when: string;
  /** « … et seulement s'il … » */
  unless: string;
  /** Ce que l'étudiant fait si le mail a servi (« l'a fait »). */
  goal: string;
  /** Fenêtre en jours pendant laquelle on regarde s'il l'a fait. */
  windowDays: number;
  /** Départage de deux mails au même instant (0 = d'abord). */
  priority: number;
};

export type Settings = {
  /** Interrupteur général. Éteint : rien ne part (le planning se calcule quand même). */
  enabled: boolean;
  modes: Record<RuleId, Mode>;
  /** Mails (hors service) par 7 jours glissants. */
  weeklyMax: number;
  /** Mails (hors service) par jour, dans le fuseau de l'étudiant. */
  dailyMax: number;
  /** Fenêtre d'envoi, heures locales [hourFrom, hourTo[. */
  hourFrom: number;
  hourTo: number;
  /** false : rien le dimanche (sauf service). */
  sunday: boolean;
  /** Ce nombre de conseils d'affilée sans clic : plus de conseils pendant `sleepDays`. 0 = jamais. */
  sleepAfter: number;
  sleepDays: number;
  /** Un mail reporté au-delà de ce nombre de jours après sa date prévue est abandonné. */
  keepDays: number;
  /** Groupe témoin : une part fixe des étudiants ne reçoit ni conseil ni offre. */
  holdout: boolean;
  holdoutShare: number;
  /** Délais modifiés, dans l'unité de la règle. */
  delays: Partial<Record<RuleId, number>>;
  /** Première fois que l'interrupteur a été allumé (null : jamais). Aucun fait antérieur ne déclenche rien. */
  firstStartedAt: number | null;
};

/** Ce qui s'est passé pour un étudiant, lu en base (facts.ts) ou inventé par le simulateur. */
export type FactKind =
  | "signup"
  | "course"
  | "mcp"
  | "mock"
  | "activity"
  | "checkout"
  | "credits_low"
  | "purchase"
  | "cancel";

export type Fact = { kind: FactKind; at: number };

/** `course` : le libellé affiché (code) ; `courseId` : l'identifiant stable du cours, qui fait la clé du rappel. */
export type Exam = { course: string; courseId?: string; at: number };

export type StudentFacts = {
  id: string;
  locale: "fr" | "en";
  /** Fuseau IANA du navigateur ; null ou inconnu : Europe/Paris. */
  timezone: string | null;
  facts: Fact[];
  exams: Exam[];
  /** A déjà payé (achat ou abonnement) : les offres lui sont permises sans case cochée. */
  paid: boolean;
  /** Case « offres » cochée par l'étudiant (jamais pré-cochée). */
  offersOptIn: boolean;
  /** Refus explicite des offres : l'emporte sur `paid` et sur la case cochée. */
  offersOffAt: number | null;
  tipsOffAt: number | null;
  remindersOffAt: number | null;
  /** Adresse rejetée par sa messagerie (rebond dur ou plainte). */
  bouncedAt: number | null;
  /** Relances suspendues par l'admin pour cet étudiant. */
  pausedAt: number | null;
};

/** Un mail réellement parti (table relance_sends). */
export type SentMail = {
  key: string;
  rule: RuleId;
  sentAt: number;
  deliveredAt: number | null;
  clickedAt: number | null;
};

export type Status =
  /** Parti (historique réel, ou simulé dans le simulateur). */
  | "envoye"
  /** L'heure est venue et rien ne le retient : l'envoi (lot B) le réclame, refait les contrôles, l'envoie. */
  | "a_envoyer"
  /** Partira à `at`. */
  | "prevu"
  /** Mode « Avec mon accord », pas encore validé. */
  | "a_valider"
  /** Ne partira pas (raison dans `reason`). */
  | "retenu"
  /** Inutile : déjà fait, ou regroupé avec un rappel. */
  | "annule"
  /** Retiré par l'admin. */
  | "retire";

export type Reason =
  | "suspendu"
  | "adresse_rejetee"
  | "refuse_conseils"
  | "refuse_rappels"
  | "refuse_offres"
  | "deja_fait"
  | "offre_sans_accord"
  | "groupe_temoin"
  | "regroupe"
  | "sans_clic"
  | "trop_de_mails_semaine"
  | "deja_un_mail_ce_jour"
  | "retire"
  | "pas_valide_a_temps"
  | "trop_tard"
  | "en_pause";

/** Une pause générale de l'interrupteur (après la première mise en marche) ; `to` null = en cours. */
export type Pause = { from: number; to: number | null };

export type LogEntry = { at: number; event: "hors_heures" | "reporte_semaine" | "reporte_jour" };

/** Ce qu'on sait après coup d'un mail parti. Jamais « a marché » : « l'a fait ». */
export type Outcome = "fait" | "clic" | "trop_tot" | "sans_suite";

export type Decision = {
  /** Étudiant + règle + fait déclencheur : unique, sert au claim d'envoi et au journal. */
  key: string;
  rule: RuleId;
  studentId: string;
  /** Instant du fait déclencheur. */
  factAt: number;
  /** Instant prévu par la règle (fait + délai), avant fenêtre et limites. */
  dueAt: number;
  /** Instant d'envoi retenu (après fenêtre, limites, reports). */
  at: number;
  status: Status;
  reason: Reason | null;
  /** Abandons de limite : combien de mails déjà comptés. */
  count?: number;
  outcome?: Outcome;
  /** Rappel d'examen : l'échéance (14, 7 ou 2 jours) et tous les examens proches regroupés. */
  daysBefore?: number;
  exams?: Exam[];
  log: LogEntry[];
};

export type PlanInput = {
  student: StudentFacts;
  settings: Settings;
  now: number;
  /** Horizon : aucun mail dû après cet instant n'est calculé. */
  until: number;
  /** Faits antérieurs ignorés (pas de rattrapage). Par défaut : settings.firstStartedAt, sinon `now`. */
  since?: number;
  /** Mode réel : mails déjà partis pour cet étudiant. */
  history?: SentMail[];
  /** Clés validées / retirées par l'admin. */
  approved?: ReadonlySet<string>;
  skipped?: ReadonlySet<string>;
  /**
   * Mode simulation (simulateur, relecture des 30 jours) : un mail dû avant `now` est compté comme
   * parti (même en mode « Avec mon accord »), et `click` dit s'il aurait été cliqué.
   */
  simulate?: { click: (key: string, rule: RuleId) => boolean };
  /**
   * Pauses générales : un conseil, une offre ou un rappel dû pendant l'une d'elles est retenu
   * (« en pause ») et ne part pas à la reprise. Le service (« Pro résilié ») suit son propre mode.
   */
  pauses?: readonly Pause[];
};
