import { authAll, authRun } from "@/db/auth-store";
import { creditCost, DELTA_CENTI } from "@/lib/billing/credits";
import { ownerUserIds } from "@/lib/billing/owner";
import { readPrefs } from "./store";
import { DAY, FALLBACK_TZ, atLocal } from "./time";
import type { Exam, Fact, FactKind, StudentFacts } from "./types";

/**
 * RELANCES, les faits : ce qui s'est passé pour chaque étudiant, lu dans les tables existantes, en
 * lecture seule. Exclus : propriétaire, personas de test (e2e), relecteur, comptes sans adresse ;
 * un compte supprimé n'a plus de ligne `users`, il n'apparaît donc plus.
 *
 * D'où vient chaque fait :
 *  - signup : users.created_at (NULL pour les comptes d'avant : pas de fait, donc rien) ;
 *  - course : premier cours créé (course_creation_events, courses.created_at) ;
 *  - mcp : assistant branché (oauth_grants.created_at) ;
 *  - mock : examen blanc lancé (gen_events, bucket gen, exam ou qcm) ;
 *  - activity : une venue (toute génération ou aide, dernière visite d'un cours, assistant utilisé,
 *    dernière connexion) ;
 *  - checkout : paiement d'abonnement ouvert (checkout_locks avec session), et paiement Stripe
 *    expiré sans être fini (relance_checkout_expired, écrit par le webhook : lib/relances/checkout) ;
 *  - purchase : achat (stripe_purchases, stripe_payments) ;
 *  - credits_low : la poche achetée passe sous le coût d'un examen blanc (credit_transactions) ;
 *  - cancel : résiliation de l'abonnement (subscriptions, résiliation programmée ou statut canceled), datée à sa première observation (relance_cancels).
 */

/** Une date de la base (« AAAA-MM-JJ HH:MM:SS » sans fuseau = UTC, ou ISO 8601) en millisecondes. */
export function stamp(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  if (v instanceof Date) return v.getTime();
  const s = String(v).trim().replace(" ", "T");
  const t = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : `${s}Z`);
  return Number.isFinite(t) ? t : null;
}

/** Date d'examen d'un cours : un jour seul vaut 8 h, heure de Paris (été comme hiver) ; sinon l'instant donné. */
export function examStamp(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const day = Date.parse(`${s}T00:00:00Z`);
    return Number.isFinite(day) ? atLocal(day / DAY, 8, FALLBACK_TZ) : null;
  }
  return stamp(s);
}

const INTERNAL_PROVIDERS = new Set(["e2e-test", "review"]);

type CancelRow = { user_id: string; subscription_id: string | null; status_at: unknown; updated_at: unknown };
const cancelKey = (s: { user_id: string; subscription_id: string | null }) => `${s.user_id}|${s.subscription_id ?? ""}`;

/**
 * La date d'une résiliation, figée à sa première observation (relance_cancels) : `status_at` est
 * réécrit à chaque événement Stripe (fin de période, paiement), ce qui changerait la clé du mail
 * « Pro résilié » (second envoi) et ferait passer une résiliation ancienne pour un fait récent.
 * Seule écriture de ce module, idempotente, dans une table des relances.
 */
async function firstSeenCancels(rows: CancelRow[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!rows.length) return out;
  for (const r of rows) {
    const at = stamp(r.status_at ?? r.updated_at);
    if (at === null) continue;
    await authRun(
      `INSERT INTO relance_cancels (user_id, subscription_ref, first_seen_at) VALUES (?, ?, ?) ON CONFLICT (user_id, subscription_ref) DO NOTHING`,
      r.user_id, r.subscription_id ?? "", new Date(at).toISOString(),
    );
  }
  const seen = await authAll<{ user_id: string; subscription_ref: string; first_seen_at: string }>(
    `SELECT user_id, subscription_ref, first_seen_at FROM relance_cancels`);
  const wanted = new Set(rows.map(cancelKey));
  for (const r of seen) {
    const key = `${r.user_id}|${r.subscription_ref}`;
    if (wanted.has(key)) out.set(key, r.first_seen_at);
  }
  return out;
}

/** Les étudiants que les relances concernent, avec leurs faits jusqu'à `now`. */
export async function loadStudents(now = Date.now()): Promise<StudentFacts[]> {
  const [users, accounts, owners, creations, courses, grants, gens, tenants, locks, expired, purchases, payments, subs, ledger, prefs] = await Promise.all([
    authAll<{ id: string; email: string | null; created_at: unknown; signup_method: string | null; locale: string | null; last_login_at: unknown }>(
      `SELECT id, email, created_at, signup_method, locale, last_login_at FROM users`),
    authAll<{ user_id: string; provider: string }>(`SELECT user_id, provider FROM accounts`),
    ownerUserIds(),
    authAll<{ user_id: string; created_at: unknown }>(`SELECT user_id, created_at FROM course_creation_events`),
    authAll<{ id: string; owner_user_id: string; short: string; code: string | null; exam_date: unknown; created_at: unknown; archived_at: unknown }>(
      `SELECT id, owner_user_id, short, code, exam_date, created_at, archived_at FROM courses`),
    authAll<{ user_id: string; created_at: unknown; last_used_at: unknown }>(`SELECT user_id, created_at, last_used_at FROM oauth_grants`),
    authAll<{ user_id: string; bucket: string; kind: string; created_at: unknown }>(`SELECT user_id, bucket, kind, created_at FROM gen_events`),
    authAll<{ user_id: string; last_seen: unknown }>(`SELECT user_id, last_seen FROM tenants`),
    authAll<{ user_id: string; created_at: unknown }>(`SELECT user_id, created_at FROM checkout_locks WHERE session_id IS NOT NULL`),
    authAll<{ user_id: string; started_at: unknown }>(`SELECT user_id, started_at FROM relance_checkout_expired`),
    authAll<{ user_id: string; created_at: unknown }>(`SELECT user_id, created_at FROM stripe_purchases`),
    authAll<{ user_id: string; paid_at: unknown }>(`SELECT user_id, paid_at FROM stripe_payments`),
    authAll<{ user_id: string; subscription_id: string | null; status: string; cancel_at_period_end: number | string | null; status_at: unknown; updated_at: unknown }>(
      `SELECT user_id, subscription_id, status, cancel_at_period_end, status_at, updated_at FROM subscriptions`),
    authAll<{ user_id: string; delta_centi: number | string; created_at: unknown }>(
      `SELECT user_id, ${DELTA_CENTI} AS delta_centi, created_at FROM credit_transactions ORDER BY created_at, id`),
    readPrefs(),
  ]);

  const internal = new Set(owners);
  for (const u of users) if (u.signup_method && INTERNAL_PROVIDERS.has(u.signup_method)) internal.add(u.id);
  for (const a of accounts) if (INTERNAL_PROVIDERS.has(a.provider)) internal.add(a.user_id);

  const byUser = new Map<string, { facts: Fact[]; exams: Exam[]; paid: boolean }>();
  const slot = (id: string) => {
    let x = byUser.get(id);
    if (!x) byUser.set(id, (x = { facts: [], exams: [], paid: false }));
    return x;
  };
  const add = (id: string, kind: FactKind, v: unknown) => {
    const at = stamp(v);
    if (at !== null && at <= now) slot(id).facts.push({ kind, at });
  };

  for (const u of users) {
    add(u.id, "signup", u.created_at);
    add(u.id, "activity", u.last_login_at);
  }
  for (const c of creations) add(c.user_id, "course", c.created_at);
  for (const c of courses) {
    add(c.owner_user_id, "course", c.created_at);
    const at = examStamp(c.exam_date);
    if (at !== null && !c.archived_at) slot(c.owner_user_id).exams.push({ course: c.code || c.short, courseId: c.id, at });
  }
  for (const g of grants) {
    add(g.user_id, "mcp", g.created_at);
    add(g.user_id, "activity", g.last_used_at);
  }
  for (const g of gens) {
    if (g.bucket === "gen" && (g.kind === "exam" || g.kind === "qcm")) add(g.user_id, "mock", g.created_at);
    add(g.user_id, "activity", g.created_at);
  }
  for (const t of tenants) add(t.user_id, "activity", t.last_seen);
  for (const l of locks) add(l.user_id, "checkout", l.created_at);
  for (const e of expired) add(e.user_id, "checkout", e.started_at);
  for (const p of purchases) { add(p.user_id, "purchase", p.created_at); slot(p.user_id).paid = true; }
  for (const p of payments) { add(p.user_id, "purchase", p.paid_at); slot(p.user_id).paid = true; }
  const cancelAt = await firstSeenCancels(subs.filter((s) => Number(s.cancel_at_period_end ?? 0) === 1 || s.status === "canceled"));
  for (const s of subs) {
    const seen = cancelAt.get(cancelKey(s));
    if (seen !== undefined) add(s.user_id, "cancel", seen);
    if (["active", "trialing", "past_due", "canceled"].includes(s.status)) slot(s.user_id).paid = true;
  }
  // Crédits presque épuisés : la poche achetée passe d'au moins un examen blanc à moins d'un.
  const examCenti = creditCost("exam"); // déjà en centièmes
  const balance = new Map<string, number>();
  for (const t of ledger) {
    const before = balance.get(t.user_id) ?? 0;
    const after = before + Number(t.delta_centi);
    balance.set(t.user_id, after);
    if (before >= examCenti && after < examCenti) add(t.user_id, "credits_low", t.created_at);
  }

  const out: StudentFacts[] = [];
  for (const u of users) {
    if (internal.has(u.id) || !u.email) continue;
    const x = slot(u.id);
    const p = prefs.get(u.id);
    out.push({
      id: u.id,
      locale: u.locale === "en" ? "en" : "fr",
      timezone: p?.timezone ?? null,
      facts: x.facts.sort((a, b) => a.at - b.at),
      exams: x.exams.sort((a, b) => a.at - b.at),
      paid: x.paid,
      offersOptIn: p?.offersOptIn ?? false,
      offersOffAt: p?.offersOffAt ?? null,
      tipsOffAt: p?.tipsOffAt ?? null,
      remindersOffAt: p?.remindersOffAt ?? null,
      bouncedAt: p?.bouncedAt ?? null,
      pausedAt: p?.pausedAt ?? null,
    });
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}
