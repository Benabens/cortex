// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
/**
 * CONSOLE ADMIN — réglages des alertes, purs. Une seule table de seuils pour le bandeau du cockpit,
 * la page santé, le mail immédiat et le bilan e-mail.
 *
 * Deux couches : les variables OPS_ALERT_* (DEPLOY.md), prises telles quelles comme avant (0 coupe une
 * alerte, une valeur illisible retombe sur le défaut documenté) ; par-dessus, ce que le propriétaire
 * règle dans /admin/alertes, gardé dans app_meta (`admin_alert_settings`, JSON). Une console jamais
 * réglée garde les seuils des variables et l'interrupteur OPS_DIGEST_ENABLED ; ses défauts à elle
 * (bilan tous les jours, mail immédiat pour cinq règles, silence 6 h) valent dès que les e-mails sont
 * allumés. Les saisies de la console sont bornées : une faute de frappe ne fait ni taire une alerte
 * (0 %, 10 000 min) ni sonner sans arrêt.
 */

/** Règles réglables : celles du cockpit (compte à perte, plafond) et celles du bilan e-mail. */
export const RULES = ["paying_loss", "cap", "fail_rate", "stuck", "incomplete", "refunds", "slow", "job_cost", "volume", "db"] as const;
export type RuleKey = (typeof RULES)[number];

/** Nom de chaque règle dans la console et dans l'objet du mail immédiat. */
export const RULE_LABELS: Record<RuleKey, string> = {
  paying_loss: "Compte payant à perte",
  cap: "Plafond IA du mois",
  fail_rate: "Taux d'échec",
  stuck: "Jobs bloqués",
  incomplete: "Examens incomplets",
  refunds: "Remboursements",
  slow: "Durée anormale",
  job_cost: "Coût d'un job",
  volume: "Volume presque plein",
  db: "Base presque pleine",
};

export type Thresholds = {
  /** Part du plafond de dépense IA du mois (SPEND_CAP_USD) : attention, puis critique. */
  capWarn: number;
  capCritical: number;
  /** Taux d'échec des générations sur 24 h (fraction) au-delà duquel on alerte, sur au moins failMinJobs. */
  failRate: number;
  failMinJobs: number;
  /** Job en cours sans signe de vie depuis ce nombre de minutes. */
  stuckMinutes: number;
  /** Part des examens livrés incomplets, sur au moins incompleteMinJobs examens. */
  incompleteRate: number;
  incompleteMinJobs: number;
  /** Remboursements automatiques en 24 h à partir desquels on alerte (0 : jamais). */
  refundsMin: number;
  /** Job plus long que slowFactor × la médiane de son type (7 jours), médiane sur au moins slowMinJobs. */
  slowFactor: number;
  slowMinJobs: number;
  /** Coût du modèle d'un job au-delà de cette fraction de son plafond. */
  costCapRatio: number;
  /** Limite de la base Postgres en Mo (0 : non déclarée, pas d'alerte) et part qui déclenche. */
  dbLimitMb: number;
  dbRatio: number;
};

export type Digest = "daily" | "alerts";

/** Ce que la console garde : seulement ce qui a été réglé, le reste suit les variables. */
export type StoredSettings = {
  thresholds?: Partial<Thresholds>;
  muted?: RuleKey[];
  instant?: RuleKey[];
  silenceHours?: number;
  mail?: { enabled?: boolean; to?: string; digest?: Digest; hour?: number };
};

export type AlertSettings = {
  thresholds: Thresholds;
  /** Règles coupées : ni bandeau, ni mail. */
  muted: RuleKey[];
  /** Règles qui envoient un mail dès qu'elles s'allument (regroupé, au plus un par règle et par fenêtre de silence). */
  instant: RuleKey[];
  silenceHours: number;
  mail: {
    enabled: boolean;
    /** D'où vient l'interrupteur : la console, sinon OPS_DIGEST_ENABLED. */
    enabledBy: "console" | "env";
    /** Destinataire réglé dans la console ; null : OPS_DIGEST_TO, sinon l'adresse des alertes du propriétaire. */
    to: string | null;
    /** Bilan tous les jours (chiffres de la veille), ou seulement s'il y a une alerte (et le lundi). */
    digest: Digest;
    /** Heure de Zurich du bilan. */
    hour: number;
  };
};

export const SETTINGS_KEY = "admin_alert_settings";

type Bound = { min: number; max: number; int?: boolean };
export const BOUNDS: Record<keyof Thresholds, Bound> = {
  capWarn: { min: 0.1, max: 1 },
  // SPEND_CAP_USD est un fusible dur (lib/billing/usage) : au-delà de 100 %, l'alerte ne sonnerait jamais.
  capCritical: { min: 0.5, max: 1 },
  failRate: { min: 0.01, max: 0.9 },
  failMinJobs: { min: 1, max: 1000, int: true },
  stuckMinutes: { min: 5, max: 1440, int: true },
  incompleteRate: { min: 0.01, max: 0.9 },
  incompleteMinJobs: { min: 1, max: 1000, int: true },
  refundsMin: { min: 1, max: 1000, int: true },
  slowFactor: { min: 1.2, max: 20 },
  slowMinJobs: { min: 2, max: 1000, int: true },
  costCapRatio: { min: 0.1, max: 2 },
  dbLimitMb: { min: 0, max: 10_000_000, int: true },
  dbRatio: { min: 0.1, max: 1 },
};
export const SILENCE_BOUNDS: Bound = { min: 1, max: 72, int: true };
export const HOUR_BOUNDS: Bound = { min: 0, max: 23, int: true };
export const DEFAULT_INSTANT: RuleKey[] = ["paying_loss", "cap", "stuck", "volume", "db"];

/** Règles qui envoient un mail immédiat : cochées « immédiat » et pas coupées, dans l'ordre de RULES. */
export const watchedRules = (s: Pick<AlertSettings, "instant" | "muted">): RuleKey[] => RULES.filter((r) => s.instant.includes(r) && !s.muted.includes(r));
/** Le plafond n'a pas de variable : attention à 80 %, critique à 100 %, sauf réglage de la console. */
const CAP_WARN = 0.8;
const CAP_CRITICAL = 1;
/** Le seuil critique ne passe jamais sous celui d'attention, l'un des deux pouvant rester au défaut. */
export const capInverted = (t: Partial<Thresholds>) => (t.capCritical ?? CAP_CRITICAL) < (t.capWarn ?? CAP_WARN);
const DEFAULT_SILENCE_HOURS = 6;
const EMAIL = /^[^\s@<>"]{1,64}@[a-z0-9-]+(\.[a-z0-9-]+)+$/;
/** Adresse acceptée par la console (déjà en minuscules) : la même vérification côté page et côté serveur. */
export const isEmail = (to: string) => to.length <= 254 && EMAIL.test(to);

type Env = Partial<Record<string, string>>;

/** Nombre ≥ 0 d'une variable, sinon le défaut : exactement la lecture du bilan e-mail d'avant. */
function envNum(env: Env, name: string, fallback: number): number {
  const raw = env[name]?.trim();
  const n = raw ? Number(raw) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/** Seuils des variables d'environnement (défauts documentés dans DEPLOY.md). */
export function envThresholds(env: Env = process.env): Thresholds {
  return {
    capWarn: CAP_WARN,
    capCritical: CAP_CRITICAL,
    failRate: envNum(env, "OPS_ALERT_FAIL_RATE", 0.05),
    failMinJobs: envNum(env, "OPS_ALERT_FAIL_MIN_JOBS", 5),
    stuckMinutes: envNum(env, "OPS_ALERT_STUCK_MIN", 60),
    incompleteRate: envNum(env, "OPS_ALERT_INCOMPLETE_RATE", 0.1),
    incompleteMinJobs: envNum(env, "OPS_ALERT_INCOMPLETE_MIN_JOBS", 5),
    refundsMin: envNum(env, "OPS_ALERT_REFUNDS_MIN", 1),
    slowFactor: envNum(env, "OPS_ALERT_SLOW_FACTOR", 2),
    slowMinJobs: envNum(env, "OPS_ALERT_SLOW_MIN_JOBS", 3),
    costCapRatio: envNum(env, "OPS_ALERT_COST_CAP_RATIO", 0.8),
    dbLimitMb: envNum(env, "OPS_DB_LIMIT_MB", 0),
    dbRatio: envNum(env, "OPS_ALERT_DB_RATIO", 0.8),
  };
}

export function envDigestHour(env: Env = process.env): number {
  return Math.min(23, Math.floor(envNum(env, "OPS_DIGEST_HOUR", 8)));
}

/** Défauts des variables, puis réglages de la console par-dessus. */
export function resolveSettings(stored: StoredSettings, env: Env = process.env): AlertSettings {
  const m = stored.mail ?? {};
  return {
    thresholds: { ...envThresholds(env), ...stored.thresholds },
    muted: stored.muted ?? [],
    instant: stored.instant ?? [...DEFAULT_INSTANT],
    silenceHours: stored.silenceHours ?? DEFAULT_SILENCE_HOURS,
    mail: {
      enabled: m.enabled ?? env.OPS_DIGEST_ENABLED === "1",
      enabledBy: m.enabled === undefined ? "env" : "console",
      to: m.to ?? null,
      digest: m.digest ?? "daily",
      hour: m.hour ?? envDigestHour(env),
    },
  };
}

export const inBounds = (v: unknown, b: Bound): v is number => typeof v === "number" && Number.isFinite(v) && v >= b.min && v <= b.max && (!b.int || Number.isInteger(v));
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const ruleList = (v: unknown): RuleKey[] | null =>
  Array.isArray(v) && v.every((r) => (RULES as readonly unknown[]).includes(r)) ? RULES.filter((r) => v.includes(r)) : null;

type Check = { ok: true; stored: StoredSettings } | { ok: false; field: string };

/**
 * Lecture stricte : la saisie de la console est refusée en nommant le premier champ fautif, jamais
 * corrigée en silence. Une adresse vide rend le destinataire par défaut.
 */
export function validateInput(body: unknown): Check {
  if (!isObject(body)) return { ok: false, field: "body" };
  const out: StoredSettings = {};
  if (body.thresholds !== undefined) {
    if (!isObject(body.thresholds)) return { ok: false, field: "thresholds" };
    const t: Partial<Thresholds> = {};
    for (const [k, v] of Object.entries(body.thresholds)) {
      if (!(k in BOUNDS)) return { ok: false, field: k };
      if (!inBounds(v, BOUNDS[k as keyof Thresholds])) return { ok: false, field: k };
      t[k as keyof Thresholds] = v;
    }
    if (capInverted(t)) return { ok: false, field: "capCritical" };
    out.thresholds = t;
  }
  for (const key of ["muted", "instant"] as const) {
    if (body[key] === undefined) continue;
    const list = ruleList(body[key]);
    if (!list) return { ok: false, field: key };
    out[key] = list;
  }
  if (body.silenceHours !== undefined) {
    if (!inBounds(body.silenceHours, SILENCE_BOUNDS)) return { ok: false, field: "silenceHours" };
    out.silenceHours = body.silenceHours;
  }
  if (body.mail !== undefined) {
    if (!isObject(body.mail)) return { ok: false, field: "mail" };
    const m = body.mail;
    const mail: NonNullable<StoredSettings["mail"]> = {};
    if (m.enabled !== undefined) {
      if (typeof m.enabled !== "boolean") return { ok: false, field: "enabled" };
      mail.enabled = m.enabled;
    }
    if (m.to !== undefined) {
      if (typeof m.to !== "string") return { ok: false, field: "to" };
      const to = m.to.trim().toLowerCase();
      if (to && !isEmail(to)) return { ok: false, field: "to" };
      if (to) mail.to = to;
    }
    if (m.digest !== undefined) {
      if (m.digest !== "daily" && m.digest !== "alerts") return { ok: false, field: "digest" };
      mail.digest = m.digest;
    }
    if (m.hour !== undefined) {
      if (!inBounds(m.hour, HOUR_BOUNDS)) return { ok: false, field: "hour" };
      mail.hour = m.hour;
    }
    out.mail = mail;
  }
  return { ok: true, stored: out };
}

/**
 * Lecture indulgente de ce qui est gardé : chaque valeur illisible ou hors bornes est ignorée seule
 * (elle retombe sur la variable), le reste est gardé. Un JSON abîmé ne casse ni la page ni le bilan.
 */
export function parseStored(json: string | null | undefined): StoredSettings {
  let o: unknown = null;
  try {
    o = json ? JSON.parse(json) : null;
  } catch {
    return {};
  }
  if (!isObject(o)) return {};
  const out: StoredSettings = {};
  if (isObject(o.thresholds)) {
    const t: Partial<Thresholds> = {};
    for (const k of Object.keys(BOUNDS) as Array<keyof Thresholds>) if (inBounds(o.thresholds[k], BOUNDS[k])) t[k] = o.thresholds[k] as number;
    if (capInverted(t)) delete t.capCritical;
    if (Object.keys(t).length) out.thresholds = t;
  }
  for (const key of ["muted", "instant"] as const) {
    if (Array.isArray(o[key])) out[key] = RULES.filter((r) => (o[key] as unknown[]).includes(r));
  }
  if (inBounds(o.silenceHours, SILENCE_BOUNDS)) out.silenceHours = o.silenceHours;
  if (isObject(o.mail)) {
    const m = o.mail;
    const mail: NonNullable<StoredSettings["mail"]> = {};
    if (typeof m.enabled === "boolean") mail.enabled = m.enabled;
    if (typeof m.to === "string" && isEmail(m.to)) mail.to = m.to;
    if (m.digest === "daily" || m.digest === "alerts") mail.digest = m.digest;
    if (inBounds(m.hour, HOUR_BOUNDS)) mail.hour = m.hour;
    if (Object.keys(mail).length) out.mail = mail;
  }
  return out;
}
