import { authAll, authGet } from "@/db/auth-store";
import { runWithCourse } from "@/db/client";
import { runWithUser } from "@/db/context";
import { dbDriverName, q } from "@/db/q";
import { createHash } from "node:crypto";
import { RULE_LABELS, RULES, watchedRules, type AlertSettings, type RuleKey, type Thresholds } from "@/lib/admin/alert-settings";
import { failureCheck, FINISHED, isStuck } from "@/lib/admin/job-rules";
import { counted } from "@/lib/admin/present";
import { DELTA_CENTI, REFUND_LINE_SQL, refundMarkerOf } from "@/lib/billing/credits";
import { reservationCapUsd } from "@/lib/billing/usage";
import { GENERATION_DEBIT_SQL } from "@/lib/billing/credits";
import { claimOnce, forgetClaims, releaseClaim, settleClaim } from "@/lib/claim-once";
import { ensureCoursesLoaded, listCourses } from "@/lib/courses";
import { JOB_TYPES } from "@/lib/jobs";
import { log } from "@/lib/metrics";
import { findingKey, findingText, markAnnounced, readModelFreshness, unannounced, type Freshness } from "@/lib/model-freshness";
import type { EmailOutcome } from "@/lib/email";

/**
 * BILAN D'EXPLOITATION PAR E-MAIL (décision du 25/11/2026) : Ben est prévenu sans aller voir,
 * et sans consommer d'appel au modèle — tout ici est du SQL et de l'arithmétique.
 *
 * Chaque jour à l'heure réglée (8 h, heure de Zurich, par défaut), un passage regarde les dernières
 * 24 h. En mode « tous les jours », le bilan part chaque matin avec les chiffres de la veille ; en
 * mode « alertes », seulement si un seuil est franchi. Le lundi, il part toujours, avec le bilan des
 * 7 derniers jours. Une clé par jour dans app_meta (lib/claim-once) : deux process, ou une relance
 * dix minutes plus tard, n'envoient jamais deux fois ; un jour calme est clos aussi.
 *
 * Entre deux bilans, les règles marquées « mail immédiat » partent dès qu'elles s'allument,
 * regroupées dans un seul mail, au plus une fois par règle et par fenêtre de silence.
 *
 * Seuils, règles coupées, destinataire et interrupteur : /admin/alertes (lib/admin/alert-settings),
 * par-dessus les variables OPS_* d'avant. Lecture seule, tous comptes confondus : le mail ne porte
 * que des types de job, des codes d'erreur et des chiffres — jamais d'e-mail, d'identifiant de
 * compte ni de nom de cours. Rien ne part tant que ni la console ni OPS_DIGEST_ENABLED=1 ne l'ont
 * allumé (invariant 6).
 */

export type OpsMail = { to: string; subject: string; text: string; html?: string; idempotencyKey?: string };
export type DigestStatus = "disabled" | "too_early" | "already_done" | "busy" | "no_recipient" | "quiet" | "sent" | "failed";
export type DigestResult = { status: DigestStatus; subject?: string; alerts?: string[]; reason?: string };
/** Une règle allumée : sa clé (réglages, mail immédiat) et la ligne du mail. */
export type RuleAlert = { key: RuleKey; text: string; once?: string };

type Deps = {
  now?: Date;
  /** Envoi (lib/email sendEmail par défaut). */
  send?: (m: OpsMail) => Promise<EmailOutcome>;
  /** Envoi de test à la main : part tout de suite, bilan complet, sans clore le jour. */
  test?: boolean;
  /** N'envoie rien : rend le mail (scripts/ops-digest.ts --dry-run). */
  dryRun?: boolean;
  /** Réglages en vigueur (lus dans app_meta par défaut). */
  settings?: AlertSettings;
};

async function settingsOf(deps: Deps): Promise<AlertSettings> {
  if (deps.settings) return deps.settings;
  const { readAlertSettings } = await import("@/lib/admin/alert-store");
  return readAlertSettings();
}

// ── heure de Zurich ──────────────────────────────────────────────────────────────────────

function zurich(d: Date): { day: string; hour: number; weekday: number } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Zurich", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23", weekday: "short" })
      .formatToParts(d).map((p) => [p.type, p.value]),
  );
  const weekday = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(parts.weekday) + 1;
  return { day: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour), weekday };
}

/** Semaine ISO 8601 d'un jour « AAAA-MM-JJ ». */
export function isoWeek(day: string): number {
  const d = new Date(`${day}T00:00:00Z`);
  // Le jeudi de la semaine donne l'année ISO ; la semaine 1 est celle du premier jeudi.
  d.setUTCDate(d.getUTCDate() + 4 - (d.getUTCDay() || 7));
  const yearStart = Date.UTC(d.getUTCFullYear(), 0, 1);
  return Math.ceil(((d.getTime() - yearStart) / 86_400_000 + 1) / 7);
}

// ── lecture des données ─────────────────────────────────────────────────────────────────

/** Horodatage du store (« AAAA-MM-JJ HH:MM:SS », UTC). */
const stamp = (d: Date) => d.toISOString().slice(0, 19).replace("T", " ");
const parseStamp = (s: string | Date) => (s instanceof Date ? s.getTime() : Date.parse(`${String(s).replace(" ", "T")}Z`));

export type JobRow = {
  owner: string; type: string; status: string; created: number; updated: number; alive: number; code: string | null; ref: string | null;
  /** Examen livré incomplet : la cause du manque (lib/jobs doneStep), null sinon. */
  shortfall: string | null;
};
type RawJob = { type: string; status: string; created_at: string; updated_at: string; heartbeat_at: string | null; error_json: string | null; step_json: string | null; credit_ref: string | null };

const JOB_COLUMNS = `type, status, created_at, updated_at, heartbeat_at, error_json, step_json, credit_ref`;
/** Examens blancs : les seuls jobs qui peuvent être livrés incomplets. */
const EXAMS = new Set(["exam", "qcm"]);

/** Un code lu en base part dans le mail tel quel seulement s'il a la forme d'un code. */
const safeCode = (c: unknown) => (typeof c === "string" && /^[a-z0-9_]{1,48}$/.test(c) ? c : "invalid");

export function errorCode(json: string | null): string | null {
  if (!json) return null;
  try {
    return safeCode((JSON.parse(json) as { code?: unknown }).code);
  } catch {
    return "invalid";
  }
}

/**
 * Cause du manque d'un examen livré incomplet ; « unknown » pour une étape d'avant la cause. Un
 * examen annulé par l'étudiant après livraison n'est pas incomplet par panne : il ne compte pas.
 */
export function shortfallCause(json: string | null): string | null {
  if (!json) return null;
  try {
    const info = JSON.parse(json) as { key?: unknown; cause?: unknown };
    if (info.key !== "doneIncomplete" || info.cause === "canceled") return null;
    return info.cause === undefined ? "unknown" : safeCode(info.cause);
  } catch {
    return null;
  }
}

/**
 * Jobs de tous les tenants terminés depuis `since`, et tous ceux encore actifs. Postgres : un
 * schéma par (compte, cours), nommé par public.tenants (lecture qualifiée, comme le rapport de
 * coût) ; SQLite : une base par cours. Relu aussi par la console admin (lib/admin/snapshot).
 */
export async function readJobs(since: Date, report?: { skipped: number }): Promise<JobRow[]> {
  const where = `WHERE updated_at >= ? OR status IN ('queued', 'running', 'verifying', 'compiling')`;
  const out: JobRow[] = [];
  const push = (owner: string, rows: RawJob[]) => {
    for (const r of rows) {
      // Un type hors de la liste ne part pas tel quel dans le mail : la colonne est du texte.
      const updated = parseStamp(r.updated_at);
      // Dernier signe de vie : le battement du worker (toutes les 30 s), sinon la dernière étape.
      const alive = Math.max(updated, r.heartbeat_at ? parseStamp(r.heartbeat_at) : 0);
      out.push({ owner, type: (JOB_TYPES as readonly string[]).includes(r.type) ? r.type : "autre", status: r.status, created: parseStamp(r.created_at), updated, alive, code: errorCode(r.error_json), ref: r.credit_ref, shortfall: shortfallCause(r.step_json) });
    }
  };
  if (dbDriverName() === "postgres") {
    const tenants = await authAll<{ user_id: string; schema_name: string }>(`SELECT user_id, schema_name FROM public.tenants`);
    let skipped = 0;
    for (const t of tenants) {
      if (!/^[a-z0-9_]+$/.test(t.schema_name)) continue;
      try {
        // Exception à l'invariant 4 (search_path), comme le rapport de coût et l'export de compte :
        // lecture seule d'un schéma nommé par public.tenants et filtré ci-dessus, sans passer par le
        // store (qui amorcerait le tenant, donc écrirait).
        push(t.user_id, await authAll<RawJob>(`SELECT ${JOB_COLUMNS} FROM "${t.schema_name}".jobs ${where}`, stamp(since)));
      } catch {
        // Sans table jobs, ou jamais rouvert depuis l'ajout d'une colonne : compté, pour qu'un sous-comptage se voie.
        skipped++;
      }
    }
    if (skipped) log("warn", "ops_digest.tenants_skipped", { skipped, total: tenants.length });
    if (report) report.skipped = skipped;
    return out;
  }
  await ensureCoursesLoaded();
  for (const c of listCourses()) {
    try {
      push(c.ownerUserId, await runWithUser(c.ownerUserId, () => runWithCourse(c.id, () => q.all<RawJob>(`SELECT ${JOB_COLUMNS} FROM jobs ${where}`, stamp(since)))));
    } catch { /* cours sans base ou sans table jobs */ }
  }
  return out;
}

type Ledger = {
  /** Débit (centièmes) de chaque réservation, avant remboursement. */
  billed: Map<string, number>;
  /** Plafond ($) des débits pris (en partie) sur un pass examens, plus bas que crédits × plafond par crédit (lib/billing/exam-pass). */
  passCapUsd: Map<string, number>;
  /** Remboursé (centièmes) par réservation. */
  refunded: Map<string, number>;
  /** Remboursements de la fenêtre : compte et montant. */
  refunds: Array<{ user: string; centi: number; at: number }>;
};

async function readLedger(since: Date): Promise<Ledger> {
  const billed = new Map<string, number>();
  const passCapUsd = new Map<string, number>();
  const refunded = new Map<string, number>();
  const refunds: Ledger["refunds"] = [];
  const byMarker = new Map<string, Ledger["refunds"][number]>();
  try {
    for (const r of await authAll<{ ref: string; delta: number | string; sub_amount: number | string | null; pass_amount: number | string | null }>(
      `SELECT ref, ${DELTA_CENTI} AS delta, sub_amount, pass_amount FROM credit_transactions WHERE ${GENERATION_DEBIT_SQL} AND created_at >= ?`, stamp(new Date(since.getTime() - 86_400_000)),
    )) {
      billed.set(r.ref, Math.max(0, -Number(r.delta)) + Math.max(0, Number(r.sub_amount ?? 0)) + Math.max(0, Number(r.pass_amount ?? 0)));
      // Même plafond que celui appliqué au job (lib/billing/usage reservationCapUsd).
      if (Number(r.pass_amount ?? 0) > 0) {
        const cap = await reservationCapUsd(r.ref);
        if (cap !== null) passCapUsd.set(r.ref, cap);
      }
    }
    for (const r of await authAll<{ user_id: string; ref: string; delta: number | string; created_at: string }>(
      `SELECT user_id, ref, ${DELTA_CENTI} AS delta, created_at FROM credit_transactions WHERE ${REFUND_LINE_SQL} AND created_at >= ? ORDER BY id`, stamp(since),
    )) {
      const marker = refundMarkerOf(r.ref) ?? r.ref;
      const target = marker.slice("refund:".length).replace(/:(?:[a-z_]+)$/, "");
      const centi = Math.max(0, Number(r.delta));
      refunded.set(target, (refunded.get(target) ?? 0) + centi);
      // La part d'abonnement (offered:refund:…) accompagne SON marqueur : un seul remboursement compté.
      const one = byMarker.get(marker) ?? { user: r.user_id, centi: 0, at: parseStamp(r.created_at) };
      one.centi += centi;
      if (!byMarker.has(marker)) { byMarker.set(marker, one); refunds.push(one); }
    }
  } catch { /* registre absent (facturation jamais activée) */ }
  return { billed, passCapUsd, refunded, refunds };
}

/** Coût du modèle ($) par réservation, sur la fenêtre (appels en vol compris à leur estimation). */
async function readCosts(since: Date): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  try {
    for (const r of await authAll<{ credit_ref: string; cost: number | string }>(
      `SELECT credit_ref, SUM(cost_usd) AS cost FROM llm_usage WHERE credit_ref IS NOT NULL AND created_at >= ? GROUP BY credit_ref`, stamp(new Date(since.getTime() - 86_400_000)),
    )) out.set(r.credit_ref, Number(r.cost) || 0);
  } catch { /* table absente */ }
  return out;
}

/** Espace libre du volume (fraction), ou null hors mesure. */
async function volumeFree(): Promise<number | null> {
  const { volumeSpace } = await import("@/lib/storage-quota");
  const v = volumeSpace();
  return v ? v.free / v.total : null;
}

/** Taille de la base Postgres (Mo), ou null en SQLite (aussi lue par la page santé de la console). */
export async function databaseMb(): Promise<number | null> {
  if (dbDriverName() !== "postgres") return null;
  try {
    const r = await authGet<{ n: number | string }>(`SELECT pg_database_size(current_database()) AS n`);
    return r ? Number(r.n) / (1024 * 1024) : null;
  } catch {
    return null;
  }
}

// ── calculs ──────────────────────────────────────────────────────────────────────────────

const minutes = (j: JobRow) => Math.max(0, (j.updated - j.created) / 60_000);

function quantile(xs: number[], p: number): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  // Rang le plus proche : une valeur observée, jamais une interpolation.
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))];
}
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

const usd = (x: number) => `${x < 0 ? "−" : ""}${Math.abs(x).toFixed(2).replace(".", ",")} $`;
/** Sous 10 %, une décimale : un taux de 5,4 % qui franchit un seuil de 5 % ne s'affiche pas « 5 % ». */
const pct = (x: number) => {
  const v = x * 100;
  return `${String(v < 10 ? Math.round(v * 10) / 10 : Math.round(v)).replace(".", ",")} %`;
};
const credits = (centi: number) => {
  const c = centi / 100;
  return `${Number.isInteger(c) ? c : c.toFixed(1).replace(".", ",")} crédit${Math.abs(c) >= 2 ? "s" : ""}`;
};
const mins = (x: number) => `${Math.round(x)} min`;

/** « llm_timeout × 2, spend_cap × 1 » : causes des examens incomplets, la plus fréquente d'abord. */
function causes(jobs: JobRow[]): string {
  const n = new Map<string, number>();
  for (const j of jobs) n.set(j.shortfall!, (n.get(j.shortfall!) ?? 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([c, k]) => `${c} × ${k}`).join(", ");
}

type Facts = {
  jobs: JobRow[];
  ledger: Ledger;
  costs: Map<string, number>;
  netPerCredit: number;
  capPerCredit: number | null;
  /** Cours dont la table jobs n'a pas pu être lue : les règles sur les jobs ne sont vérifiées qu'en partie. */
  skippedTenants: number;
  /** Modèles utilisés face à la liste de l'API (lib/model-freshness, lue une fois par jour au plus). */
  models: Freshness;
};

/** Règle qui n'a pas pu être évaluée, et pourquoi. `unreadable` : une lecture a échoué (dit dans le mail) ; sinon, rien n'est réglé pour la mesurer. */
export type Unmeasured = { rule: RuleKey; why: string; unreadable?: boolean };
/** Ce que disent les règles maintenant : allumées, sources illisibles, règles non évaluées. */
export type RuleReading = { alerts: RuleAlert[]; unreadable: string[]; unmeasured: Unmeasured[] };

const JOB_RULES: RuleKey[] = ["fail_rate", "incomplete", "slow", "job_cost", "stuck"];

/** Alertes des dernières 24 h (et de l'instant pour bloqués, volume, base) : une ligne par seuil franchi. */
async function digestAlerts(f: Facts, now: Date, t: Thresholds): Promise<{ alerts: RuleAlert[]; unmeasured: Unmeasured[] }> {
  const since = now.getTime() - 86_400_000;
  const alerts: RuleAlert[] = [];
  const unmeasured: Unmeasured[] = [];
  const recent = f.jobs.filter((j) => FINISHED.has(j.status) && j.updated >= since);

  // Même règle que le bandeau de la console (lib/admin/job-rules) : les deux ne divergent pas.
  const { base: gens, failed, breach } = failureCheck(f.jobs, now.getTime(), t);
  if (breach) {
    const codes = new Map<string, number>();
    for (const j of failed) codes.set(j.code ?? "inconnu", (codes.get(j.code ?? "inconnu") ?? 0) + 1);
    const top = [...codes].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([c, n]) => `${c} × ${n}`).join(", ");
    alerts.push({ key: "fail_rate", text: `Taux d'échec : ${counted(failed.length, "échec", "échecs")} sur ${gens.length} jobs (${pct(failed.length / gens.length)}). Codes : ${top}.` });
  }

  const exams = recent.filter((j) => EXAMS.has(j.type) && j.status === "done");
  const short = exams.filter((j) => j.shortfall);
  if (exams.length >= t.incompleteMinJobs && exams.length > 0 && short.length / exams.length > t.incompleteRate) {
    alerts.push({ key: "incomplete", text: `Examens incomplets : ${short.length} sur ${exams.length} examens livrés (${pct(short.length / exams.length)}). Causes : ${causes(short)}.` });
  }

  const refunds = f.ledger.refunds.filter((r) => r.at >= since);
  if (t.refundsMin > 0 && refunds.length >= t.refundsMin) {
    const total = refunds.reduce((s, r) => s + r.centi, 0);
    alerts.push({ key: "refunds", text: `Remboursements : ${counted(refunds.length, "remboursement automatique", "remboursements automatiques")} (${credits(total)}).` });
  }

  // Médiane de chaque type sur les 7 jours lus : un seul job lent ne la déplace pas.
  const byType = new Map<string, number[]>();
  for (const j of f.jobs) if (FINISHED.has(j.status)) byType.set(j.type, [...(byType.get(j.type) ?? []), minutes(j)]);
  for (const [type, ds] of byType) {
    if (ds.length < t.slowMinJobs) continue;
    const m = median(ds);
    const slow = recent.filter((j) => j.type === type && m > 0 && minutes(j) > t.slowFactor * m);
    if (slow.length) {
      const worst = Math.max(...slow.map(minutes));
      alerts.push({ key: "slow", text: `Durée : ${type} : ${counted(slow.length, "job", "jobs")} de ${mins(worst)}${slow.length > 1 ? " au plus" : ""}, médiane ${mins(m)}.` });
    }
  }

  if (f.capPerCredit !== null) {
    const over: Array<{ type: string; cost: number; cap: number }> = [];
    for (const j of recent) {
      const billed = j.ref ? f.ledger.billed.get(j.ref) ?? 0 : 0;
      const cost = j.ref ? f.costs.get(j.ref) ?? 0 : 0;
      if (billed <= 0) continue;
      const cap = f.ledger.passCapUsd.get(j.ref!) ?? (billed / 100) * f.capPerCredit;
      if (cost > t.costCapRatio * cap) over.push({ type: j.type, cost, cap });
    }
    // Les trois pires seulement : un mauvais jour ne fait pas un mail de cent lignes.
    over.sort((a, b) => b.cost / b.cap - a.cost / a.cap);
    for (const o of over.slice(0, 3)) alerts.push({ key: "job_cost", text: `Coût : ${o.type} : ${usd(o.cost)} pour un plafond de ${usd(o.cap)} (${pct(o.cost / o.cap)}).` });
    if (over.length > 3) alerts.push({ key: "job_cost", text: `Coût : ${over.length - 3} autres jobs au-delà de ${pct(t.costCapRatio)} de leur plafond.` });
  } else unmeasured.push({ rule: "job_cost", why: "pas de plafond par job (JOB_SPEND_CAP_USD_PER_CREDIT)" });

  // Sans aucun horodatage (alive à 0), on ne sait pas : pas « bloqué » par défaut (même garde que la console).
  const stuck = f.jobs.filter((j) => isStuck(j, now.getTime(), t.stuckMinutes));
  if (stuck.length) {
    const types = [...new Set(stuck.map((j) => j.type))].join(", ");
    alerts.push({ key: "stuck", text: `Bloqués : ${counted(stuck.length, "job", "jobs")} sans avancer depuis plus de ${t.stuckMinutes} min (${types}).` });
  }

  const free = await volumeFree();
  const { storageMinFreeRatio } = await import("@/lib/storage-quota");
  // Même seuil que l'alerte Sentry du volume (lib/storage-quota) : le double de la marge des envois.
  if (free === null) unmeasured.push({ rule: "volume", why: "place libre du volume illisible" });
  else if (free < 2 * storageMinFreeRatio()) alerts.push({ key: "volume", text: `Volume : ${pct(free)} libres (envois refusés sous ${pct(storageMinFreeRatio())}).` });

  const db = await databaseMb();
  if (t.dbLimitMb <= 0) unmeasured.push({ rule: "db", why: "limite de la base non déclarée (0 Mo)" });
  else if (db === null) unmeasured.push({ rule: "db", why: "taille de la base illisible" });
  else if (db > t.dbRatio * t.dbLimitMb) alerts.push({ key: "db", text: `Base : ${Math.round(db)} Mo sur ${t.dbLimitMb} Mo (${pct(db / t.dbLimitMb)}).` });

  // Modèle dépassé : un successeur dans la même famille, ou l'id utilisé retiré de l'API. Liste
  // illisible : aucune alerte, la règle reste non mesurée (lib/model-freshness).
  if (f.models.state === "ok") {
    for (const m of f.models.findings) alerts.push({ key: "model", text: findingText(m), once: findingKey(m) });
  } else {
    unmeasured.push({ rule: "model", why: f.models.why });
  }

  // Cours illisibles : une règle muette sur les jobs n'est vérifiée qu'en partie (une allumée l'est quand même).
  if (f.skippedTenants) {
    for (const rule of JOB_RULES) {
      if (!alerts.some((a) => a.key === rule) && !unmeasured.some((u) => u.rule === rule)) {
        unmeasured.push({ rule, why: `${counted(f.skippedTenants, "cours illisible", "cours illisibles")}, lecture partielle`, unreadable: true });
      }
    }
  }
  return { alerts, unmeasured };
}

/**
 * Compte payant à perte et plafond IA du mois : les règles du bandeau du cockpit, sur ses faits
 * (lib/admin/facts, gardés 20 s). Une lecture ratée est dite, jamais prise pour « rien à signaler ».
 */
async function cockpitAlerts(now: Date, t: Thresholds): Promise<RuleReading> {
  const silent = (why: string, unreadable: boolean, alerts: RuleAlert[]): Unmeasured[] =>
    (["paying_loss", "cap"] as const).filter((r) => !alerts.some((a) => a.key === r)).map((rule) => ({ rule, why, unreadable }));
  try {
    const { readAdminFacts } = await import("@/lib/admin/facts");
    const { evaluateAlerts } = await import("@/lib/admin/alerts");
    const facts = await readAdminFacts();
    const alerts: RuleAlert[] = [];
    for (const a of evaluateAlerts({ ...facts, now: now.getTime() }, t)) {
      if (a.key === "paying_loss") alerts.push({ key: "paying_loss", text: `Compte à perte : ${counted(a.count ?? 0, "compte payant a", "comptes payants ont")} coûté plus en modèle que l'encaissé net.` });
      if (a.key === "cap") alerts.push({ key: "cap", text: `Plafond IA : ${pct(a.value ?? 0)} de SPEND_CAP_USD dépensés ce mois${a.severity === "critical" ? ", plafond atteint" : ""}.` });
    }
    const unmeasured = facts.unreadable.length ? silent(`lecture impossible : ${facts.unreadable.join(", ")}`, true, alerts) : [];
    if (!(facts.spend.capUsd && facts.spend.capUsd > 0) && !unmeasured.some((u) => u.rule === "cap")) unmeasured.push({ rule: "cap", why: "SPEND_CAP_USD non posé" });
    return { alerts, unreadable: facts.unreadable, unmeasured };
  } catch (e) {
    log("error", "ops_digest.cockpit_unreadable", { message: e instanceof Error ? e.message.slice(0, 200) : String(e) });
    return { alerts: [], unreadable: ["faits de la console"], unmeasured: silent("faits de la console illisibles", true, []) };
  }
}

/** Toutes les règles allumées, coupées comprises, avec ce qui n'a pas pu être vérifié. */
async function allRuleAlerts(f: Facts, now: Date, t: Thresholds): Promise<RuleReading> {
  const cockpit = await cockpitAlerts(now, t);
  const digest = await digestAlerts(f, now, t);
  const unreadable = [...cockpit.unreadable, ...(f.skippedTenants ? [counted(f.skippedTenants, "cours (jobs)", "cours (jobs)")] : [])];
  return { alerts: [...cockpit.alerts, ...digest.alerts], unreadable, unmeasured: [...cockpit.unmeasured, ...digest.unmeasured] };
}

/** Celles qui préviennent : les coupées restent muettes. */
async function ruleAlerts(f: Facts, now: Date, s: AlertSettings): Promise<RuleReading> {
  const r = await allRuleAlerts(f, now, s.thresholds);
  return { ...r, alerts: r.alerts.filter((a) => !s.muted.includes(a.key)), unmeasured: r.unmeasured.filter((u) => !s.muted.includes(u.rule)) };
}

/** Faits des 7 derniers jours : jobs, registre, coûts du modèle, prix d'un crédit. */
async function readFacts(now: Date): Promise<Facts> {
  const weekStart = new Date(now.getTime() - 7 * 86_400_000);
  const { creditNetUsd } = await import("@/lib/billing/cost-report");
  const { spendCapUsdPerCredit } = await import("@/lib/billing/usage");
  const report = { skipped: 0 };
  return {
    jobs: await readJobs(weekStart, report),
    ledger: await readLedger(weekStart),
    costs: await readCosts(weekStart),
    netPerCredit: creditNetUsd(),
    capPerCredit: spendCapUsdPerCredit(),
    skippedTenants: report.skipped,
    models: await readModelFreshness({ now }),
  };
}

/** État de chaque règle maintenant, pour /admin/alertes (coupées comprises, la page les montre comme telles). */
export async function currentRuleAlerts(t: Thresholds, now = new Date()): Promise<RuleReading> {
  return allRuleAlerts(await readFacts(now), now, t);
}

/** Ligne du mail pour ce qu'une lecture ratée a laissé sans vérifier ; null s'il n'y a rien à dire. */
function unreadableLine(r: RuleReading): string | null {
  const rules = RULES.filter((rule) => r.unmeasured.some((u) => u.rule === rule && u.unreadable));
  if (!r.unreadable.length || !rules.length) return null;
  return `Non vérifié (lecture impossible : ${r.unreadable.join(", ")}) : ${rules.map((rule) => RULE_LABELS[rule].charAt(0).toLowerCase() + RULE_LABELS[rule].slice(1)).join(", ")}.`;
}

type TypeStats = {
  type: string; jobs: number; delivered: number; failed: number;
  /** Par job, dans le même ordre : coût du modèle ($), facturé net de remboursements (centièmes), débit initial (centièmes). */
  costs: number[]; netCenti: number[]; debitCenti: number[];
  /** Plafond ($) du job quand il diffère de crédits × plafond par crédit (pass examens), sinon null. */
  caps: Array<number | null>;
  durations: number[];
  /** Au moins un job débité : sinon (propriétaire, facturation coupée), pas de marge. */
  billed: boolean;
};

type Weekly = { types: TypeStats[]; touched: number; refunds: number; refundedCenti: number; exams: number; incomplete: JobRow[] };

function weeklyStats(f: Facts, since: number): Weekly {
  const byType = new Map<string, TypeStats>();
  const touched = new Set<string>();
  for (const j of f.jobs) {
    if (!FINISHED.has(j.status) || j.updated < since) continue;
    const s = byType.get(j.type) ?? { type: j.type, jobs: 0, delivered: 0, failed: 0, costs: [], netCenti: [], debitCenti: [], caps: [], durations: [], billed: false };
    s.jobs++;
    if (j.status === "done") s.delivered++;
    else { s.failed++; touched.add(j.owner); }
    s.durations.push(minutes(j));
    // Un job échoué est remboursé mais payé au fournisseur : il compte, à 0 facturé, dans la marge.
    const debit = j.ref ? f.ledger.billed.get(j.ref) ?? 0 : 0;
    s.costs.push(j.ref ? f.costs.get(j.ref) ?? 0 : 0);
    s.debitCenti.push(debit);
    s.caps.push(j.ref ? f.ledger.passCapUsd.get(j.ref) ?? null : null);
    s.netCenti.push(Math.max(0, debit - (j.ref ? f.ledger.refunded.get(j.ref) ?? 0 : 0)));
    if (debit > 0) s.billed = true;
    byType.set(j.type, s);
  }
  const refunds = f.ledger.refunds.filter((r) => r.at >= since);
  for (const r of refunds) touched.add(r.user);
  const exams = f.jobs.filter((j) => EXAMS.has(j.type) && j.status === "done" && j.updated >= since);
  return {
    exams: exams.length,
    incomplete: exams.filter((j) => j.shortfall),
    types: [...byType.values()].sort((a, b) => b.jobs - a.jobs || a.type.localeCompare(b.type)),
    touched: touched.size,
    refunds: refunds.length,
    refundedCenti: refunds.reduce((s, r) => s + r.centi, 0),
  };
}

const avg = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0);
/** Facturé moyen par job ($), au revenu net d'un crédit. */
const billedUsd = (s: TypeStats, f: Facts) => (avg(s.netCenti) / 100) * f.netPerCredit;

/** Pistes d'optimisation, par règles fixes (aucun modèle). */
function hints(types: TypeStats[], f: Facts, t: Thresholds): string[] {
  const out: string[] = [];
  for (const s of types) {
    if (s.billed && avg(s.costs) > billedUsd(s, f)) {
      out.push(`${s.type} : coût moyen ${usd(avg(s.costs))} pour ${credits(avg(s.netCenti))} ≈ ${usd(billedUsd(s, f))} facturé, marge négative.`);
    }
    if (s.jobs >= t.failMinJobs && s.failed / s.jobs > t.failRate) out.push(`${s.type} : ${pct(s.failed / s.jobs)} d'échecs sur la semaine, voir les codes dans Sentry.`);
    // Coût rapporté au plafond de CHAQUE job débité (crédits × JOB_SPEND_CAP_USD_PER_CREDIT).
    const ratios = f.capPerCredit === null ? [] : s.debitCenti.flatMap((d, k) => (d > 0 ? [s.costs[k] / (s.caps[k] ?? (d / 100) * f.capPerCredit!)] : []));
    if (ratios.length && quantile(ratios, 0.95) > t.costCapRatio) out.push(`${s.type} : p95 du coût à ${pct(quantile(ratios, 0.95))} du plafond par job, des jobs risquent d'être coupés.`);
    if (s.durations.length >= t.slowMinJobs && quantile(s.durations, 0.95) > t.slowFactor * median(s.durations)) {
      out.push(`${s.type} : p95 de la durée ${mins(quantile(s.durations, 0.95))} pour une médiane de ${mins(median(s.durations))}, à regarder.`);
    }
  }
  return out;
}

// ── mise en forme ────────────────────────────────────────────────────────────────────────

/** « 16/11 08:30 → 23/11 08:30 », heure de Zurich. */
function period(from: number, to: number): string {
  const f = (t: number) => new Intl.DateTimeFormat("fr-CH", { timeZone: "Europe/Zurich", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date(t)).replace(",", "");
  return `${f(from)} → ${f(to)}`;
}

const pad = (s: string, n: number) => s + " ".repeat(Math.max(2, n - s.length));

/** Ligne du bilan : examens incomplets de la semaine, par cause. */
const incompleteLine = (w: Weekly) =>
  `Examens incomplets : ${w.incomplete.length} sur ${w.exams} examens livrés${w.incomplete.length ? ` (${causes(w.incomplete)})` : ""}`;

function weeklyText(w: Weekly, f: Facts, empty = "Aucun job cette semaine."): { text: string; rows: string[][][] } {
  if (!w.types.length) return { text: empty, rows: [] };
  const width = Math.max(6, ...w.types.map((s) => s.type.length + 2));
  const volume = w.types.map((s) => [s.type, counted(s.jobs, "job", "jobs"), counted(s.delivered, "livré", "livrés"), counted(s.failed, "échec", "échecs")]);
  const cost = w.types.map((s) => {
    const margin = s.billed ? billedUsd(s, f) - avg(s.costs) : null;
    return [s.type, `${usd(avg(s.costs))} moy.`, `${usd(quantile(s.costs, 0.95))} p95`, `${usd(Math.max(...s.costs))} max`,
      s.billed ? `${usd(billedUsd(s, f))} facturé` : "non facturé", margin === null ? "" : `${usd(margin)} marge`];
  });
  const duration = w.types.map((s) => [s.type, `médiane ${mins(median(s.durations))}`, `p95 ${mins(quantile(s.durations, 0.95))}`]);
  const table = (rows: string[][]) => rows.map((r) => r.map((c, i) => (i === 0 ? pad(c, width) : pad(c, 16))).join("").trimEnd()).join("\n");
  const text = [
    "Volumes",
    table(volume),
    "",
    `Coût du modèle par job, face au facturé (${usd(f.netPerCredit)} net par crédit)`,
    table(cost),
    "",
    "Durées",
    table(duration),
    "",
    `Remboursements : ${w.refunds} (${credits(w.refundedCenti)})`,
    incompleteLine(w),
    `Étudiants touchés par une erreur : ${w.touched}`,
  ].join("\n");
  return { text, rows: [volume, cost, duration] };
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function html(title: string, alerts: string[], rows: string[][][], tail: string[], links: string): string {
  const table = (r: string[][]) => `<table style="border-collapse:collapse;font:13px ui-monospace,monospace;margin:8px 0">${r.map((row) => `<tr>${row.map((c) => `<td style="padding:2px 12px 2px 0">${esc(c)}</td>`).join("")}</tr>`).join("")}</table>`;
  return [
    `<div style="font:14px -apple-system,system-ui,sans-serif;color:#111">`,
    `<h2 style="font-size:16px">${esc(title)}</h2>`,
    alerts.length ? `<ul>${alerts.map((a) => `<li>${esc(a)}</li>`).join("")}</ul>` : "",
    ...rows.map(table),
    ...tail.map((l) => `<p>${esc(l)}</p>`),
    `<p>${links}</p>`,
    `</div>`,
  ].join("\n");
}

async function links(): Promise<{ text: string; html: string; settings: string }> {
  const sentry = process.env.OPS_SENTRY_URL?.trim() || "https://sentry.io/issues/";
  const railway = process.env.OPS_RAILWAY_URL?.trim() || "https://railway.com/dashboard";
  const { publicOrigin } = await import("@/lib/public-url");
  const origin = publicOrigin();
  const alertsPage = origin ? `${origin}/admin/alertes` : "/admin/alertes";
  return {
    text: `Sentry : ${sentry}\nRailway : ${railway}\nRéglages des alertes : ${alertsPage}`,
    html: `<a href="${esc(sentry)}">Sentry</a> · <a href="${esc(railway)}">Railway</a> · <a href="${esc(alertsPage)}">Réglages des alertes</a>`,
    settings: alertsPage,
  };
}

/** Jour et mois de Zurich : « 06/12 ». */
const dayMonth = (d: Date) => zurich(d).day.slice(5).split("-").reverse().join("/");

/** Destinataire : celui de la console, sinon OPS_DIGEST_TO, sinon l'adresse des alertes du propriétaire (aussi celui du webhook Railway). */
export async function opsRecipient(settings?: AlertSettings): Promise<string | null> {
  if (settings?.mail.to) return settings.mail.to;
  const to = process.env.OPS_DIGEST_TO?.trim();
  if (to) return to;
  const { ownerAlertRecipient } = await import("@/lib/billing/owner-alert");
  return ownerAlertRecipient();
}

// ── passage ──────────────────────────────────────────────────────────────────────────────

/** Calcule le bilan (sans rien écrire) et l'envoie si c'est dû. Ne lève jamais. */
export async function runOpsDigest(deps: Deps = {}): Promise<DigestResult> {
  const now = deps.now ?? new Date();
  const manual = !!deps.test || !!deps.dryRun;
  const settings = await settingsOf(deps);
  if (!manual && !settings.mail.enabled) return { status: "disabled" };
  const z = zurich(now);
  if (!manual && z.hour < settings.mail.hour) return { status: "too_early" };
  const to = await opsRecipient(settings);
  if (!to) return { status: "no_recipient" };

  const key = `ops_digest:${z.day}`;
  let token: string | null = null;
  let chain: string | null = null;
  let mailed = false;
  if (!manual) {
    const claim = await claimOnce(key);
    if (claim.state === "sent") return { status: "already_done" };
    if (claim.state === "busy") return { status: "busy" };
    token = claim.token;
    chain = claim.chain;
  }
  try {
    const weekStart = now.getTime() - 7 * 86_400_000;
    const facts = await readFacts(now);
    const reading = await ruleAlerts(facts, now, settings);
    const alerts = reading.alerts.map((a) => a.text);
    const blind = unreadableLine(reading);
    const monday = z.weekday === 1;
    const daily = settings.mail.digest === "daily";
    if (!alerts.length && !blind && !monday && !daily && !manual) {
      await settleClaim(key, token!, "sent quiet");
      return { status: "quiet", alerts };
    }

    const n = counted(alerts.length, "alerte", "alertes");
    const weekly = monday || manual;
    // La semaine couverte est celle qui vient de finir (les 7 jours avant ce lundi).
    const week = isoWeek(zurich(new Date(now.getTime() - 86_400_000)).day);
    const base = weekly
      ? `Cortex — bilan semaine ${week}${alerts.length ? ` · ${n}` : ""}`
      : daily ? `Cortex — bilan du ${dayMonth(now)}${alerts.length ? ` · ${n}` : ""}` : `Cortex — ${n}`;
    const subject = `${deps.test ? "[test] " : ""}${base}`;
    // Bilan de la semaine le lundi ; les autres jours, en mode quotidien, celui des dernières 24 h.
    const since = weekly ? weekStart : now.getTime() - 86_400_000;
    const w = weekly || daily ? weeklyStats(facts, since) : null;
    const body = w ? weeklyText(w, facts, weekly ? "Aucun job cette semaine." : "Aucun job sur les dernières 24 h.") : null;
    const ideas = w && weekly ? hints(w.types, facts, settings.thresholds) : [];
    const l = await links();
    // Modèle à mettre à jour : en tête du mail, avant les alertes du jour.
    const models = reading.alerts.filter((a) => a.key === "model").map((a) => a.text);
    const others = reading.alerts.filter((a) => a.key !== "model").map((a) => a.text);
    const head = [
      ...(models.length ? [...models, ""] : []),
      others.length ? `Alertes (dernières 24 h) :\n${others.map((a) => `- ${a}`).join("\n")}` : "Aucune alerte sur les dernières 24 h.",
      ...(blind ? [blind] : []),
    ];
    const text = [
      ...head,
      ...(body ? ["", `${weekly ? "Bilan des 7 derniers jours" : "Bilan des dernières 24 h"} (${period(since, now.getTime())})`, "", body.text] : []),
      ...(weekly ? ["", "Pistes d'optimisation :", ...(ideas.length ? ideas.map((h) => `- ${h}`) : ["- Rien à signaler."])] : []),
      "",
      l.text,
      "",
      `Calculé par Cortex en SQL, sans appel au modèle. Seuils et règles : ${l.settings} (sinon variables OPS_ALERT_*, DEPLOY.md).`,
    ].join("\n");
    const mail: OpsMail = {
      to, subject, text,
      html: html(base, blind ? [...models, ...others, blind] : [...models, ...others], body?.rows ?? [], w ? [`Remboursements : ${w.refunds}`, incompleteLine(w), `Étudiants touchés par une erreur : ${w.touched}`, ...ideas] : [], l.html),
      // La chaîne, pas le jeton : une reprise après un envoi incertain garde la même clé chez Resend.
      idempotencyKey: chain ? `${key}:${chain}` : undefined,
    };
    if (deps.dryRun) return { status: "sent", subject, alerts, reason: text };
    const send = deps.send ?? (await import("@/lib/email")).sendEmail;
    const out = await send(mail);
    if (!out.ok) {
      // Incertain (peut-être parti) : la réclamation reste, reprise dans un quart d'heure avec la
      // même clé d'idempotence, sans doublon. Refus durable (4xx hors 429 : clé, domaine) : le jour
      // est clos, réessayer toutes les dix minutes n'y changerait rien. Sinon la clé est rendue.
      const lasting = !out.uncertain && out.status !== undefined && out.status >= 400 && out.status < 500 && out.status !== 429;
      if (token && lasting) await settleClaim(key, token, `sent refused ${out.status}`);
      else if (token && !out.uncertain) await releaseClaim(key, token);
      log("error", "ops_digest.send_failed", { reason: out.reason.slice(0, 200), uncertain: !!out.uncertain, status: out.status });
      return { status: "failed", subject, alerts, reason: out.reason };
    }
    mailed = true;
    if (token) await settleClaim(key, token, `sent ${new Date().toISOString()}`);
    return { status: "sent", subject, alerts };
  } catch (e) {
    // Rien n'est parti : la clé est rendue, le passage suivant réessaie. Parti, mais la clé n'a pas
    // pu être close : elle reste réclamée, la reprise garde la chaîne (Resend dédoublonne).
    if (token && !mailed) await releaseClaim(key, token).catch(() => {});
    log("error", "ops_digest.failed", { message: e instanceof Error ? e.message.slice(0, 200) : String(e) });
    return { status: "failed", reason: e instanceof Error ? e.message : String(e) };
  }
}

// ── mail immédiat ────────────────────────────────────────────────────────────────────────

export type InstantStatus = "disabled" | "none" | "no_recipient" | "quiet" | "sent" | "absorbed" | "failed";
export type InstantResult = { status: InstantStatus; rules?: RuleKey[]; subject?: string; reason?: string };

const INSTANT_PREFIX = "ops_instant:";
const HOUR_MS = 3_600_000;

/**
 * Dernier envoi de chaque règle, lu dans ses clés `ops_instant:<règle>:<heure>` : « sent <date> »
 * = parti ; un jeton jamais conclu (envoi incertain ou en cours) compte comme parti à sa date,
 * pour ne pas doubler un mail peut-être arrivé ; « sent <date> refused <code> » = refusé, ne compte
 * pas. Le silence se mesure à l'heure réelle, pas à un numéro de tranche : changer la fenêtre ne
 * fait pas repartir une alerte.
 */
async function lastInstantSends(rules: RuleKey[]): Promise<Map<RuleKey, number>> {
  const rows = await authAll<{ key: string; value: string }>(
    `SELECT key, value FROM app_meta WHERE substr(key, 1, ?) = ?`, INSTANT_PREFIX.length, INSTANT_PREFIX,
  );
  const last = new Map<RuleKey, number>();
  for (const r of rows) {
    const rule = r.key.slice(INSTANT_PREFIX.length).split(":")[0] as RuleKey;
    if (!rules.includes(rule)) continue;
    const sent = /^sent (\S+)$/.exec(r.value);
    const at = sent ? Date.parse(sent[1]) : r.value.startsWith("sent") ? NaN : Date.parse(r.value.split(" ")[0]);
    if (Number.isFinite(at) && at > (last.get(rule) ?? 0)) last.set(rule, at);
  }
  return last;
}

/**
 * Règles « mail immédiat » allumées en ce moment : un seul mail pour toutes celles qui n'ont pas
 * prévenu depuis la fenêtre de silence. Une clé par règle et par heure (lib/claim-once) : deux
 * process n'envoient qu'une fois, un refus durable ne réessaie qu'à l'heure suivante.
 * `absorb` : le bilan vient de partir avec ces alertes ; on note l'envoi sans second mail.
 */
export async function runInstantAlerts(deps: Deps & { absorb?: boolean } = {}): Promise<InstantResult> {
  const now = deps.now ?? new Date();
  const settings = await settingsOf(deps);
  if (!settings.mail.enabled) return { status: "disabled" };
  const watched = watchedRules(settings);
  if (!watched.length) return { status: "none" };
  const to = await opsRecipient(settings);
  if (!to) return { status: "no_recipient" };

  const firing = (await ruleAlerts(await readFacts(now), now, settings)).alerts.filter((a) => watched.includes(a.key));
  const window = settings.silenceHours * HOUR_MS;
  const last = await lastInstantSends(watched);
  // Modèle dépassé : un mail la première fois qu'un id apparaît (ou disparaît), jamais rejoué ensuite,
  // quelle que soit la fenêtre de silence.
  const fresh = await unannounced(firing.flatMap((a) => (a.once ? [a.once] : [])));
  const once = (a: RuleAlert) => !a.once || fresh.has(a.once);
  const due = RULES.filter((r) =>
    r === "model" ? firing.some((a) => a.key === r && once(a)) : firing.some((a) => a.key === r) && !(now.getTime() - (last.get(r) ?? 0) < window));
  if (!due.length) return { status: "quiet" };
  const lines = firing.filter((a) => due.includes(a.key) && once(a)).map((a) => a.text);
  const subject = `Cortex — alerte : ${due.map((r) => RULE_LABELS[r]).join(", ")}`;
  // Essai à blanc : rien n'est réclamé, rien n'est écrit.
  if (deps.dryRun) return { status: "sent", rules: due, subject, reason: lines.join("\n") };

  const hour = Math.floor(now.getTime() / HOUR_MS);
  const won: Array<{ key: string; rule: RuleKey; token: string; chain: string }> = [];
  for (const rule of due) {
    const key = `${INSTANT_PREFIX}${rule}:${hour}`;
    const claim = await claimOnce(key);
    if (claim.state === "won") won.push({ key, rule, token: claim.token, chain: claim.chain });
  }
  if (!won.length) return { status: "quiet" };
  const rules = RULES.filter((r) => won.some((w) => w.rule === r));
  const stamp = `sent ${now.toISOString()}`;
  const announced = rules.includes("model") ? firing.flatMap((a) => (a.key === "model" && a.once && fresh.has(a.once) ? [a.once] : [])) : [];
  if (deps.absorb) {
    for (const w of won) await settleClaim(w.key, w.token, stamp);
    await markAnnounced(announced, now);
    return { status: "absorbed", rules };
  }

  const text = firing.filter((a) => rules.includes(a.key) && once(a)).map((a) => a.text);
  const mailSubject = `Cortex — alerte : ${rules.map((r) => RULE_LABELS[r]).join(", ")}`;
  const l = await links();
  const after = `Pas d'autre mail pour ${rules.length > 1 ? "ces règles" : "cette règle"} avant ${settings.silenceHours} h. Le bilan du matin redonne l'état complet.`;
  const mail: OpsMail = {
    to,
    subject: mailSubject,
    text: ["Allumé maintenant :", ...text.map((t) => `- ${t}`), "", after, "", l.text].join("\n"),
    html: html(mailSubject, text, [], [after], l.html),
    // Une reprise après un envoi incertain retombe sur les mêmes chaînes, donc la même clé chez Resend.
    idempotencyKey: `${INSTANT_PREFIX}${createHash("sha256").update(won.map((w) => `${w.key}:${w.chain}`).join("|")).digest("hex").slice(0, 40)}`,
  };
  const send = deps.send ?? (await import("@/lib/email")).sendEmail;
  let out: EmailOutcome;
  try {
    out = await send(mail);
  } catch (e) {
    for (const w of won) await releaseClaim(w.key, w.token).catch(() => {});
    log("error", "ops_instant.failed", { message: e instanceof Error ? e.message.slice(0, 200) : String(e) });
    return { status: "failed", rules, subject: mailSubject, reason: e instanceof Error ? e.message : String(e) };
  }
  if (!out.ok) {
    // Même politique que le bilan : incertain → la réclamation reste (et compte comme un envoi pour
    // le silence) ; refus durable → l'heure est close, avec sa date pour être oubliée au bout de
    // 7 jours ; refus passager → rendue, le passage suivant réessaie.
    const lasting = !out.uncertain && out.status !== undefined && out.status >= 400 && out.status < 500 && out.status !== 429;
    for (const w of won) {
      if (lasting) await settleClaim(w.key, w.token, `${stamp} refused ${out.status}`);
      else if (!out.uncertain) await releaseClaim(w.key, w.token);
    }
    log("error", "ops_instant.send_failed", { reason: out.reason.slice(0, 200), uncertain: !!out.uncertain, status: out.status });
    return { status: "failed", rules, subject: mailSubject, reason: out.reason };
  }
  // L'heure du passage (celle de la fenêtre de silence), pas une autre horloge.
  for (const w of won) await settleClaim(w.key, w.token, stamp);
  await markAnnounced(announced, now);
  return { status: "sent", rules, subject: mailSubject };
}

const TICK_MS = 10 * 60_000;

/**
 * Passage toutes les 10 minutes, toujours armé : l'interrupteur vit dans la console et peut
 * s'allumer sans redéploiement. Chaque passage relit les réglages (une ligne d'app_meta) ; rien ne
 * part tant que les e-mails ne sont pas allumés. Le bilan ne fait quelque chose qu'une fois par
 * jour, à l'heure réglée ; le mail immédiat, dès qu'une règle surveillée s'allume.
 */
export function startOpsDigestScheduler(): NodeJS.Timeout {
  const g = globalThis as { __cortexOpsDigestTimer?: NodeJS.Timeout };
  if (g.__cortexOpsDigestTimer) clearInterval(g.__cortexOpsDigestTimer);
  let forgotAt = 0;
  const tick = async () => {
    try {
      const r = await runOpsDigest();
      if (r.status === "sent" || r.status === "failed" || r.status === "no_recipient") log(r.status === "sent" ? "info" : "error", `ops_digest.${r.status}`, { subject: r.subject });
      // Bilan parti à l'instant : ses alertes y sont déjà, le mail immédiat note l'envoi sans doubler.
      const i = await runInstantAlerts({ absorb: r.status === "sent" });
      if (i.status === "sent" || i.status === "failed") log(i.status === "sent" ? "info" : "error", `ops_instant.${i.status}`, { reason: i.reason?.slice(0, 200) });
      if (Date.now() - forgotAt > HOUR_MS) {
        await forgetClaims(INSTANT_PREFIX, 7 * 86_400_000);
        forgotAt = Date.now();
      }
    } catch (e) {
      log("error", "ops_digest.tick_failed", { message: e instanceof Error ? e.message.slice(0, 200) : String(e) });
    }
  };
  // Premier passage différé : laisser la base et les jobs démarrer.
  setTimeout(() => void tick(), 90_000).unref?.();
  g.__cortexOpsDigestTimer = setInterval(() => void tick(), TICK_MS);
  g.__cortexOpsDigestTimer.unref?.();
  console.log("[ops-digest] passage toutes les 10 min (bilan du matin, mail immédiat), selon /admin/alertes");
  return g.__cortexOpsDigestTimer;
}
