import { rechargeDue, standingOf } from "./subscription-windows";
import { currentUser } from "@/db/context";
import { authAll, authGet, authRun, authSqlite, authTx, type AuthTx } from "@/db/auth-store";
import { dbDriverName, nowStr } from "@/db/q";
import { log } from "@/lib/metrics";
import { reportFailure } from "@/lib/failure-report";
import { refusal, type Refusal } from "@/lib/i18n/user-error";
import { requestIp } from "@/lib/client-ip";
import { claimFreeOffer } from "./free-offer";
import { isOwner } from "./owner";

/**
 * CRÉDITS (modèle payant).
 *
 * Source de vérité UNIQUE : la table globale `credit_transactions` (store auth)
 * — le solde d'un user = SUM(delta). Pas de table de solde séparée à
 * désynchroniser. Idempotence STRUCTURELLE : chaque opération porte un `ref`
 * UNIQUE (`stripe:cs:<session>`, `signup:<user>`, `job:<user>:<cours>:<id>`…) —
 * rejouer l'opération (double webhook, retry) ne crée jamais de doublon.
 *
 * UNITÉ : `delta` est en CENTIÈMES DE CRÉDIT (1 crédit = 100). L'assistance
 * (drill, correction, analyses) coûte une fraction de crédit : sans unité
 * fine, elle était gratuite et un compte à 2 crédits offerts pouvait appeler
 * le modèle 40 fois par jour indéfiniment. Les bases antérieures (deltas en
 * crédits entiers) sont converties ×100 UNE fois, atomiquement, au premier
 * accès (`ensureLedgerUnit`, marqueur `app_meta.credits_unit = centi`) : les
 * soldes affichés ne bougent pas. Tout ce qui sort de ce module vers
 * l'interface ou Stripe est en crédits (`fromCenti`) ; tout ce qui entre dans
 * le ledger est en centièmes.
 *
 * BILLING_ENABLED=1 : active le débit/le gate. Non posé → tout est no-op
 * (dev €0 et staging sans Stripe : comportement historique intact).
 *
 * Crédit promotionnel optionnel : SIGNUP_FREE_CREDITS (défaut 0), attribué
 * UNE fois par user (ref signup:<user>) au premier passage billing.
 */

export function billingEnabled(): boolean {
  return process.env.BILLING_ENABLED === "1";
}

function envNum(name: string, def: number): number {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n >= 0 ? n : def;
}

/** 1 crédit = 100 centièmes (unité du ledger). */
export const CENTI = 100;
export function toCenti(credits: number): number {
  return Math.max(0, Math.round(credits * CENTI));
}
export function fromCenti(centi: number): number {
  return Math.round(centi) / CENTI;
}
/** Affichage : « 2 », « 1,9 », « 0,1 » crédit(s). */
export function fmtCredits(centi: number): string {
  return fromCenti(centi).toFixed(2).replace(/\.?0+$/, "").replace(".", ",");
}

/** « 0,2 crédit rendu » / « 2 crédits rendus » (le pluriel commence à 2 en français). */
export function fmtCreditsBack(centi: number): string {
  return `${fmtCredits(centi)} ${centi >= 2 * CENTI ? "crédits rendus" : "crédit rendu"}`;
}

/**
 * Coût EN CRÉDITS par type de génération. Surcharge : CREDITS_COST_JSON (décimales acceptées).
 * Prix du 07/12/2026 (génération seule, CORTEX_GEN_MODE=light) : le coût IA mesuré tient dans 45 % de
 * ce que le crédit rapporte (≈ 0,914 $ net par crédit). Mesuré : examen écrit de 8 exercices 3,65 $ en
 * moyenne (3,81 $ au plus), QCM standard 3,42 $ (3,56 $ au plus), soit ≤ 4,9 $ pour 12 crédits.
 * L'exercice seul suit le même chemin que l'examen (rédaction Opus, relecture légère). Préparation,
 * format, programme de révision et aides : prix inchangés. Ces prix supposent la génération seule :
 * avec la vérification complète, un examen coûtait 12,5 $ au p95.
 */
const DEFAULT_COSTS: Record<string, number> = {
  exam: 12,
  qcm: 12,
  exercise: 2,
  // Un exercice de labo s'écrit comme un exercice : même prix (non mesuré à part).
  "lab-exercise": 2,
  blueprint: 1,
  format: 1,
  prepare: 2,
  // Appels LLM courts et interactifs (drill, vérification de solution, analyse
  // de faiblesse) : une fraction de crédit. Gratuits, ils offraient ~40 appels
  // payants par jour et par compte, indéfiniment (audit B5).
  assist: 0.5,
};

/** Coût en CENTIÈMES de crédit d'un type de génération. */
export function creditCost(kind: string): number {
  try {
    const raw = process.env.CREDITS_COST_JSON;
    if (raw) {
      const map = JSON.parse(raw) as Record<string, number>;
      if (typeof map[kind] === "number") return toCenti(map[kind]);
    }
  } catch { /* JSON invalide → défauts */ }
  return toCenti(DEFAULT_COSTS[kind] ?? 1);
}

// ─────────────────────────── unité du ledger ───────────────────────────

const UNIT_KEY = "credits_unit";
let _unitChecked = false;

/**
 * `delta` NORMALISÉ en centièmes, quelle que soit l'unité d'écriture de la
 * ligne : 'centi' (ce code) ou NULL (crédits entiers : ancien code pendant un
 * déploiement glissant, base héritée). Toute lecture du ledger passe par là —
 * le solde ne dépend jamais de l'avancement de la conversion.
 */
export const DELTA_CENTI = `CASE WHEN unit = 'centi' THEN delta ELSE delta * ${CENTI} END`;

/** Ligne de débit d'une réservation de génération ou d'aide (reserve.ts) : la seule qui porte la preuve de paiement. */
export const GENERATION_DEBIT_SQL = `reason LIKE 'génération %'`;

/**
 * Preuve d'une aide COMPRISE dans l'abonnement (D9, lib/billing/reserve) : une ligne de débit qui ne
 * déplace aucun crédit (ni acheté, ni abonnement, ni pass). Seule ligne de génération écrite ainsi.
 * Elle autorise l'appel au modèle (lib/llm/authorization) et porte le plafond d'une aide payante
 * (usage.ts reservationCapUsd) ; elle ne change aucun solde, ne se rembourse pas et ne s'affiche pas
 * dans l'historique du compte.
 */
export const INCLUDED_AID_PROOF_SQL = `(${GENERATION_DEBIT_SQL} AND ${DELTA_CENTI} = 0 AND coalesce(sub_amount, 0) = 0 AND coalesce(pass_amount, 0) = 0)`;

/** Même règle qu'INCLUDED_AID_PROOF_SQL, sur une ligne de débit déjà lue (`delta` en centièmes, DELTA_CENTI). */
export function nothingDebited(row: { delta: number | string; sub_amount?: number | string | null; pass_amount?: number | string | null }): boolean {
  return Number(row.delta) === 0 && !(Number(row.sub_amount ?? 0) > 0) && !(Number(row.pass_amount ?? 0) > 0);
}

/**
 * Convertit en centièmes les lignes encore en crédits entiers (`unit IS NULL`).
 * PAR LIGNE et idempotent : deux instances qui démarrent ensemble ne
 * convertissent jamais deux fois la même ligne (chaque UPDATE ne touche que
 * les lignes sans unité et pose l'unité dans le même ordre SQL) ; une ligne
 * écrite par l'ancien code APRÈS la migration est rattrapée au passage
 * suivant — et lue juste entre-temps grâce à DELTA_CENTI. Le marqueur
 * `app_meta.credits_unit` reste posé pour information ; `_unitChecked` n'est
 * qu'une économie de requêtes : aucune lecture n'en dépend, donc une
 * conversion annulée par une transaction englobante (sqlite : SAVEPOINT) est
 * sans conséquence.
 */
export async function ensureLedgerUnit(): Promise<void> {
  if (_unitChecked) return;
  if (dbDriverName() === "sqlite") {
    const db = authSqlite();
    if (!db) return;
    db.transaction(() => {
      db.prepare(`UPDATE credit_transactions SET delta = delta * ${CENTI}, unit = 'centi' WHERE unit IS NULL`).run();
      db.prepare(`INSERT OR IGNORE INTO app_meta (key, value) VALUES (?, ?)`).run(UNIT_KEY, "centi");
    })();
  } else {
    await authRun(`UPDATE credit_transactions SET delta = delta * ${CENTI}, unit = 'centi' WHERE unit IS NULL`);
    await authRun(`INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO NOTHING`, UNIT_KEY, "centi");
  }
  _unitChecked = true;
}

/** (tests) force une nouvelle vérification de l'unité. */
export function resetLedgerUnitCheck(): void {
  _unitChecked = false;
}

/**
 * Référence d'un job pour le débit/remboursement. DOIT inclure l'UTILISATEUR :
 * en Postgres, chaque tenant a sa propre séquence d'ids de jobs — deux users
 * ont tous les deux un job #1 sur le même cours. Une ref sans user ferait
 * (a) sauter le débit du 2ᵉ user (ref déjà vue = idempotence détournée) et
 * (b) rembourser le mauvais compte. Source UNIQUE, utilisée par
 * createJobExclusive, le remboursement d'échec et l'annulation.
 */
export function jobRef(userId: string, course: string, jobId: number): string {
  return `job:${userId}:${course}:${jobId}`;
}

/** Écrit une transaction idempotente (ref UNIQUE), `deltaCenti` en centièmes. true = écrite, false = déjà vue. */
export async function addTransaction(
  userId: string, deltaCenti: number, reason: string, ref?: string, opts: { offered?: boolean } = {},
): Promise<boolean> {
  await ensureLedgerUnit();
  const delta = Math.round(deltaCenti);
  if (ref) {
    const seen = await authGet<{ id: number }>(`SELECT id FROM credit_transactions WHERE ref = ?`, ref);
    if (seen) return false;
  }
  try {
    await authRun(
      `INSERT INTO credit_transactions (user_id, delta, reason, ref, unit, offered, created_at) VALUES (?,?,?,?,'centi',?,?)`,
      userId, delta, reason, ref ?? null, opts.offered ? 1 : null, nowStr(),
    );
    return true;
  } catch (e) {
    // Course sur le ref UNIQUE (double webhook simultané) → l'un des deux perd : idempotent.
    if (ref && /unique|constraint/i.test(String(e))) return false;
    throw e;
  }
}

/**
 * Crédit d'inscription optionnel — crédité UNE fois (idempotent par ref), et à un
 * seul compte par personne (lib/billing/free-offer : alias, adresse jetable, IP).
 */
const signupSeen = new Set<string>();
export async function ensureSignupCredits(userId: string): Promise<void> {
  if (!billingEnabled() || signupSeen.has(userId)) return;
  const free = toCenti(envNum("SIGNUP_FREE_CREDITS", 0));
  if (free > 0) {
    const offer = await claimFreeOffer(userId, { ip: await requestIp() });
    if (offer.ok) await addTransaction(userId, free, "signup", `signup:${userId}`, { offered: true });
    // Refus par IP : pas définitif, la question se repose à la prochaine visite.
    else if (offer.reason === "ip_day") return;
  }
  signupSeen.add(userId);
}

/** Poche ACHETÉE (packs, promotion d'inscription éventuelle, reprises) en centièmes : somme du ledger. */
export async function purchasedBalanceCenti(userId = currentUser()): Promise<number> {
  await ensureLedgerUnit();
  await ensureSignupCredits(userId);
  const r = await authGet<{ total: number | null }>(
    `SELECT coalesce(sum(${DELTA_CENTI}), 0) total FROM credit_transactions WHERE user_id = ?`, userId,
  );
  return Number(r?.total ?? 0);
}

/** Solde TOTAL en CENTIÈMES (achetés + abonnement du mois + pass examens en cours) — unité des gates. */
export async function getBalanceCenti(userId = currentUser()): Promise<number> {
  const { passBalanceCenti } = await import("./exam-pass");
  return (await purchasedBalanceCenti(userId)) + (await subscriptionCreditsCenti(userId)) + (await passBalanceCenti(userId));
}

/** Solde en CRÉDITS (affichage, API). */
export async function getBalance(userId = currentUser()): Promise<number> {
  return fromCenti(await getBalanceCenti(userId));
}

// ─────────────────────────── abonnement Pro ───────────────────────────
/**
 * DEUX POCHES : les crédits ACHETÉS (ledger, permanents) et les crédits
 * d'ABONNEMENT (`subscriptions.remaining`) : le MENSUEL les reçoit d'une
 * facture payée, pour sa période de facturation ; l'ANNUEL les reçoit par
 * fenêtres mensuelles ancrées sur le début de sa période (recharge paresseuse
 * par fenêtre, cf. lib/billing/subscription-windows), jamais reportés. Après
 * reprise d'une facture (remboursement, litige) l'abonnement est SUSPENDU
 * jusqu'à la prochaine facture payée. Un débit consomme l'abonnement d'abord
 * (sinon il expirerait inutilisé), DANS la transaction de réservation
 * (lib/billing/reserve : `spendInTx`). Tout est en centièmes.
 *
 * PAS DE PAIEMENT, PAS DE CRÉDITS D'ABONNEMENT. La période (`period_start`,
 * `period_end`) est celle de la dernière facture PAYÉE : un renouvellement que
 * Stripe annonce sans l'avoir encaissé n'ouvre rien, et un abonnement qui n'est
 * plus en règle (retard de paiement, impayé) ne donne aucun crédit. Les mois
 * non payés ne sont pas rattrapés : la facture suivante remet le mois à 20.
 * La poche achetée, elle, ne dépend jamais de l'état de l'abonnement.
 */
export type SubRow = {
  user_id: string; customer_id: string | null; subscription_id: string | null;
  status: string; plan: string | null; monthly_credits: number; remaining: number;
  period_end: string | null; month_anchor: string | null;
  period_start: string | null; window_anchor: string | null; suspended: number | boolean | null;
  status_at: string | null; cancel_at_period_end: number | boolean | null;
  updated_at: string;
};

/**
 * ORDRE DES ÉVÉNEMENTS. Stripe ne garantit pas l'ordre de livraison et rejoue
 * pendant trois jours un événement dont la livraison a échoué. Le statut d'une
 * ligne suit donc l'événement le plus RÉCENT (sa date de création chez Stripe,
 * gardée dans `status_at`), pas le dernier arrivé : un « past_due » rejoué
 * après le paiement ne rétrograde pas l'abonné qui a payé.
 */
const NEWER = `(status_at IS NULL OR status_at <= ?)`;
/** Remise en règle par un événement daté (facture payée, checkout) — sans effet s'il est plus ancien que le statut connu. */
const ACTIVATE_IF_NEWER = `status = CASE WHEN ${NEWER} THEN 'active' ELSE status END,
        cancel_at_period_end = CASE WHEN ${NEWER} THEN 0 ELSE cancel_at_period_end END,
        status_at = CASE WHEN ${NEWER} THEN ? ELSE status_at END`;
const activateParams = (at: string) => [at, at, at, at];

/** Crédits Pro accordés chaque mois, en centièmes (SUBSCRIPTION_MONTHLY_CREDITS, en crédits, défaut 30 depuis le 25/11/2026 : un examen blanc complet). */
export function subscriptionMonthlyCreditsCenti(): number {
  return toCenti(envNum("SUBSCRIPTION_MONTHLY_CREDITS", 30));
}

export async function getSubscription(userId = currentUser()): Promise<SubRow | undefined> {
  return authGet<SubRow>(`SELECT * FROM subscriptions WHERE user_id = ?`, userId);
}

/**
 * COMPTE PRO — même périmètre que la méthode (D9, confirmée 02/12/2026, lib/method/access) :
 * propriétaire de l'instance, ou abonnement en règle (`live` ou `renewing` : Stripe encaisse,
 * une heure environ au renouvellement). Un achat de crédits seul ne fait pas un compte Pro.
 * Sert aussi au quota d'imports du jour (lib/billing/reserve, DAILY_INGEST_QUOTA_PRO).
 */
export async function isProAccount(userId: string, now = nowStr()): Promise<boolean> {
  if (await isOwner(userId)) return true;
  const standing = standingOf(await getSubscription(userId), now);
  return standing === "live" || standing === "renewing";
}

export async function resolveUserByCustomer(customerId: string): Promise<string | null> {
  const r = await authGet<{ user_id: string }>(`SELECT user_id FROM subscriptions WHERE customer_id = ?`, customerId);
  if (r) return r.user_id;
  // Client créé par Cortex au checkout (lib/billing/checkout-session), avant tout abonnement.
  const c = await authGet<{ user_id: string }>(`SELECT user_id FROM stripe_customers WHERE customer_id = ?`, customerId);
  return c?.user_id ?? null;
}

/** L'abonnement fournit-il des crédits en ce moment ? (période PAYÉE en cours, en règle, non suspendu). */
export function subscriptionLive(s: SubRow | undefined, now = nowStr()): boolean {
  return standingOf(s, now) === "live";
}

/**
 * Crédits d'abonnement utilisables maintenant (centièmes). Annuel : recharge
 * PARESSEUSE à l'ouverture d'une nouvelle fenêtre mensuelle (persistée : une
 * seule fois par fenêtre). Mensuel : jamais — seule une facture payée crédite.
 */
export async function subscriptionCreditsCenti(userId = currentUser()): Promise<number> {
  const s = await getSubscription(userId);
  if (!subscriptionLive(s)) return 0;
  const now = nowStr();
  const win = rechargeDue(s!, now);
  if (win) {
    await authTx(async (tx) => {
      await lockAccountInTx(tx, userId);
      await openSubscriptionWindowInTx(tx, userId, win, now);
    });
    return Number(s!.monthly_credits) || 0;
  }
  return Math.max(0, Number(s!.remaining) || 0);
}

/**
 * Ouvre la fenêtre mensuelle `win` d'un annuel (sous le verrou du compte) : solde
 * remis au mensuel, une seule fois par fenêtre. La facture de la période en garde
 * la trace (audit fuites I1) : le mois s'ajoute à ce qu'elle a accordé, le reliquat
 * de la fenêtre close à son inutilisé. Un remboursement ou un litige de l'annuel
 * reprend ainsi tout ce qui a été accordé, pas un seul mois. Rend false si la
 * fenêtre était déjà ouverte.
 */
export async function openSubscriptionWindowInTx(tx: AuthTx, userId: string, win: string, now: string): Promise<boolean> {
  const s = await tx.get<{ remaining: number; monthly_credits: number; window_anchor: string | null; period_end: string | null }>(
    `SELECT remaining, monthly_credits, window_anchor, period_end FROM subscriptions WHERE user_id = ?`, userId,
  );
  if (!s || String(s.window_anchor ?? "") >= win) return false;
  await tx.run(
    `UPDATE subscriptions SET remaining = monthly_credits, window_anchor = ?, month_anchor = ?, updated_at = ? WHERE user_id = ?`,
    win, win.slice(0, 7), now, userId,
  );
  if (s.period_end) {
    await tx.run(
      `UPDATE stripe_invoices SET granted_centi = granted_centi + ?, unused_centi = coalesce(unused_centi, 0) + ? WHERE user_id = ? AND period_end = ?`,
      Math.max(0, Number(s.monthly_credits) || 0), Math.max(0, Number(s.remaining) || 0), userId, s.period_end,
    );
  }
  return true;
}

/** Même chose en crédits (affichage). */
export async function subscriptionCredits(userId = currentUser()): Promise<number> {
  return fromCenti(await subscriptionCreditsCenti(userId));
}

/**
 * Attribution par FACTURE PAYÉE (invoice.paid) — la SEULE écriture de la
 * période payée : `remaining` REMIS à `monthly_credits` (reliquat perdu, jamais
 * additionné), période [periodStart, periodEnd), première fenêtre ouverte à
 * periodStart, suspension levée. `at` : date de l'événement chez Stripe.
 * Upsert par utilisateur. Renvoie false, sans rien écrire, si la facture
 * couvre une période antérieure à celle déjà payée.
 */
export async function grantSubscriptionMonth(p: {
  userId: string; customerId?: string | null; subscriptionId?: string | null; plan?: string | null;
  periodEnd: string; periodStart?: string | null; at?: string | null;
  /** Crédits par fenêtre (centièmes). 0 : facture payée 0 € (code promo à 100 %), période en règle sans crédit (audit fuites I2). */
  credits?: number;
}): Promise<boolean> {
  const credits = p.credits ?? subscriptionMonthlyCreditsCenti();
  const now = nowStr();
  const at = p.at ?? now;
  const start = p.periodStart ?? now;
  const month = start.slice(0, 7);
  const existing = await getSubscription(p.userId);
  // La période payée ne RECULE jamais : une facture plus ancienne réglée après
  // une plus récente (rattrapage d'impayés, événements livrés dans le désordre)
  // remettrait l'abonné sur un mois déjà écoulé, donc à 0 alors qu'il vient de payer.
  if (existing?.period_start && start < existing.period_start) return false;
  if (existing) {
    await authRun(
      `UPDATE subscriptions SET customer_id = coalesce(?, customer_id), subscription_id = coalesce(?, subscription_id),
        ${ACTIVATE_IF_NEWER}, plan = coalesce(?, plan), monthly_credits = ?, remaining = ?, period_start = ?, period_end = ?,
        window_anchor = ?, month_anchor = ?, suspended = 0, updated_at = ?
       WHERE user_id = ? AND (period_start IS NULL OR period_start <= ?)`,
      p.customerId ?? null, p.subscriptionId ?? null, ...activateParams(at), p.plan ?? null, credits, credits, start, p.periodEnd, start, month, now, p.userId, start,
    );
  } else {
    await authRun(
      `INSERT INTO subscriptions (user_id, customer_id, subscription_id, status, status_at, plan, monthly_credits, remaining, period_start, period_end, window_anchor, month_anchor, suspended, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,0,?)`,
      p.userId, p.customerId ?? null, p.subscriptionId ?? null, "active", at, p.plan ?? null, credits, credits, start, p.periodEnd, start, month, now,
    );
  }
  return true;
}

/** Verrou transactionnel du compte (Postgres) : réservation et reprise d'abonnement s'y sérialisent ; sqlite sérialise déjà les écritures. */
export async function lockAccountInTx(tx: AuthTx, userId: string): Promise<void> {
  if (dbDriverName() === "postgres") await tx.run(`SELECT pg_advisory_xact_lock(hashtext(?))`, userId);
}

/**
 * Reprise d'une facture d'abonnement (remboursement, litige), DANS la transaction
 * de la reprise et sous le verrou du compte : retire au plus `maxCenti` du solde
 * du mois, et, si `suspend`, SUSPEND l'abonnement jusqu'à la prochaine facture
 * payée (solde à 0). Rend ce qui a été pris sur le solde.
 */
export async function withdrawSubscriptionInTx(tx: AuthTx, userId: string, maxCenti: number, suspend: boolean): Promise<number> {
  await lockAccountInTx(tx, userId);
  const s = await tx.get<{ remaining: number }>(`SELECT remaining FROM subscriptions WHERE user_id = ?`, userId);
  const taken = Math.min(Math.max(0, maxCenti), Math.max(0, Number(s?.remaining) || 0));
  const t = nowStr();
  if (suspend) await tx.run(`UPDATE subscriptions SET remaining = 0, suspended = 1, updated_at = ? WHERE user_id = ?`, t, userId);
  else if (taken > 0) await tx.run(`UPDATE subscriptions SET remaining = remaining - ?, updated_at = ? WHERE user_id = ?`, taken, t, userId);
  return taken;
}

/** Lie client Stripe → utilisateur (checkout abonnement) SANS attribuer : c'est invoice.paid qui attribue. */
export async function linkSubscription(p: {
  userId: string; customerId?: string | null; subscriptionId?: string | null; plan?: string | null; at?: string | null;
}): Promise<void> {
  const now = nowStr();
  const at = p.at ?? now;
  if (await getSubscription(p.userId)) {
    await authRun(
      `UPDATE subscriptions SET customer_id = coalesce(?, customer_id), subscription_id = coalesce(?, subscription_id),
        ${ACTIVATE_IF_NEWER}, plan = coalesce(?, plan), updated_at = ? WHERE user_id = ?`,
      p.customerId ?? null, p.subscriptionId ?? null, ...activateParams(at), p.plan ?? null, now, p.userId,
    );
  } else {
    await authRun(
      `INSERT INTO subscriptions (user_id, customer_id, subscription_id, status, status_at, plan, monthly_credits, remaining, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      p.userId, p.customerId ?? null, p.subscriptionId ?? null, "active", at, p.plan ?? null, subscriptionMonthlyCreditsCenti(), 0, now,
    );
  }
}

/**
 * Statut d'un abonnement (updated/deleted), daté par son événement (`at`) : un
 * événement plus ancien que le statut connu est ignoré EN ENTIER. Ne touche
 * jamais la période payée. `clearRemaining` (fin) remet le mois à 0.
 */
export async function setSubscriptionStatus(p: {
  userId?: string | null; customerId?: string | null; subscriptionId?: string | null;
  status: string; at?: string | null; cancelAtPeriodEnd?: boolean; clearRemaining?: boolean;
}): Promise<string | null> {
  let userId = p.userId ?? null;
  if (!userId && p.customerId) userId = await resolveUserByCustomer(p.customerId);
  if (!userId && p.subscriptionId) {
    const r = await authGet<{ user_id: string }>(`SELECT user_id FROM subscriptions WHERE subscription_id = ?`, p.subscriptionId);
    userId = r?.user_id ?? null;
  }
  if (!userId) return null;
  const now = nowStr();
  const at = p.at ?? now;
  await authRun(
    `UPDATE subscriptions SET status = ?, status_at = ?, cancel_at_period_end = coalesce(?, cancel_at_period_end), ${p.clearRemaining ? "remaining = 0, " : ""}updated_at = ?
     WHERE user_id = ? AND ${NEWER}`,
    p.status, at, p.cancelAtPeriodEnd === undefined ? null : Number(p.cancelAtPeriodEnd), now, userId, at,
  );
  return userId;
}

/**
 * Gate de solde AVANT une génération par job : null = passe, sinon
 * {status: 402, error claire}. `kind` inconnu au moment du preflight → on
 * exige le coût MINIMUM d'une génération (1 crédit).
 */
export async function creditsGate(kind?: string, costCenti?: number): Promise<Refusal | null> {
  if (!billingEnabled()) return null;
  const cost = costCenti ?? (kind ? creditCost(kind) : CENTI);
  const { limitGate } = await import("./limits");
  const r = await limitGate({ bucket: "gen", kind: kind ?? "exam", costCenti: cost, jobSlot: false }, ["credits"]);
  return r;
}

/** Verdict de solde (partagé avec la réservation atomique) : null = passe. */
export function insufficient(balanceCenti: number, costCenti: number, subCenti = 0): Refusal<402> | null {
  // Un coût nul exige tout de même un solde positif : sinon un compte à sec —
  // ou passé en négatif par un remboursement Stripe — continuerait d'appeler le modèle.
  if (costCenti === 0) {
    return balanceCenti > 0 ? null : refusal(402, "billing_balance_empty", { cost: 0, balance: fromCenti(balanceCenti) });
  }
  if (balanceCenti < costCenti) {
    const code = subCenti > 0 ? "billing_balance_insufficient_with_subscription" : "billing_balance_insufficient";
    // `needed` : ce qui manque, dit tel quel (« il te manque 18 crédits ») et repris par l'API (lib/billing/shortfall).
    return refusal(402, code, { cost: fromCenti(costCenti), balance: fromCenti(balanceCenti), subscription: fromCenti(subCenti), needed: fromCenti(costCenti - balanceCenti) });
  }
  return null;
}

/**
 * Lignes de remboursement d'une génération au ledger, une seule liste pour tous les lecteurs
 * (historique d'usage, bilan ops) : la marque `refund:<ref>[:…]` (part achetée), puis ses parts
 * `offered:` (abonnement en crédits offerts), `offered-pass:` (pass en crédits offerts) et
 * `pass-debt:` (pass dont le remboursement efface la dette d'un pass remboursé chez Stripe).
 */
export const REFUND_LINE_PREFIXES = ["refund:", "offered:refund:", "offered-pass:refund:", "pass-debt:refund:"] as const;

/** Marque `refund:<ref>[:…]` d'une ligne de remboursement (sans son préfixe de part), null si ce n'en est pas une. */
export function refundMarkerOf(ref: string | null): string | null {
  if (!ref) return null;
  const p = REFUND_LINE_PREFIXES.find((x) => ref.startsWith(x));
  return p ? ref.slice(p.length - "refund:".length) : null;
}

/** SQL : vrai pour une ligne de remboursement (`ref` de credit_transactions). */
export const REFUND_LINE_SQL = `(${REFUND_LINE_PREFIXES.map((x) => `substr(ref, 1, ${x.length}) = '${x}'`).join(" OR ")})`;

/**
 * Rembourse une génération qui n'a rien produit (idempotent : ref refund:<ref>),
 * CHAQUE PART DANS SA POCHE : la part achetée revient au ledger (exactement ce
 * qui a été prélevé, pas le tarif courant) ; la part d'abonnement revient à
 * `remaining` SEULEMENT si le débit date de la FENÊTRE en cours et que la
 * période court — une fois la fenêtre passée elle est perdue comme le reliquat
 * (jamais reportée). Le user crédité est celui du débit d'origine.
 * `fraction` < 1 : remboursement PARTIEL (examen incomplet), au prorata de
 * chaque part, arrondi au centième SUPÉRIEUR (en faveur de l'utilisateur).
 * Un seul remboursement par débit et par `marker` (défaut : refund:<ref>) — une question
 * signalée a le sien (lib/question-reports). Rend les centièmes rendus.
 *
 * APRÈS DÉPENSE (des appels au modèle ont coûté sur cette réservation, ou l'appelant
 * le sait : `afterSpend`) : tout ce qui est rendu devient des crédits OFFERTS, au
 * ledger (`offered = 1`), part d'abonnement comprise (ligne `offered:<marker>`, le
 * solde du mois n'est pas rechargé). Le budget lié au revenu s'applique alors à eux
 * (lib/billing/budget) : un échec reste remboursé, mais ne rachète plus de calcul
 * au-delà de ce que le compte a payé (audit fuites B1).
 */
export async function refundGeneration(
  kind: string, ref: string, userId = currentUser(), fraction = 1, marker = `refund:${ref}`, opts: { afterSpend?: boolean } = {},
): Promise<number> {
  if (!billingEnabled()) return 0;
  const asked = Math.min(1000, Math.max(0, Math.round(fraction * 1000)));
  if (asked <= 0) return 0;
  try {
    if (await authGet<{ id: number }>(`SELECT id FROM credit_transactions WHERE ref = ?`, marker)) return 0;
    const { reservationSpendUsd } = await import("./usage");
    const offered = opts.afterSpend === true || (await reservationSpendUsd(ref)) > 0;
    const debited = await authGet<{ delta: number; user_id: string; sub_amount: number | null; pass_amount: number | null; created_at: string }>(
      `SELECT ${DELTA_CENTI} AS delta, user_id, sub_amount, pass_amount, created_at FROM credit_transactions WHERE ref = ?`, ref,
    );
    if (!debited) return 0;             // jamais débité → rien à rendre
    // Preuve d'une aide comprise (INCLUDED_AID_PROOF_SQL) : rien n'a été pris, rien à rendre — et aucun marqueur écrit.
    if (nothingDebited(debited)) return 0;
    const u = debited.user_id || userId;
    const purchasedDebit = Math.max(0, -Number(debited.delta));
    const subDebit = Math.max(0, Number(debited.sub_amount ?? 0));
    let subOk = false;
    if (subDebit > 0) {
      const s = await getSubscription(u);
      const windowStart = s ? (s.window_anchor ?? s.period_start ?? (s.month_anchor ? `${s.month_anchor}-01 00:00:00` : null)) : null;
      const sameWindow = !!windowStart && String(debited.created_at) >= windowStart && !rechargeDue(s!, nowStr());
      subOk = subscriptionLive(s) && sameWindow;
    }
    // Ligne de remboursement de la part achetée (delta 0 accepté) = marqueur d'idempotence,
    // écrite dans la MÊME transaction que la part d'abonnement : ni double remboursement
    // (ref UNIQUE, rejeu annulé), ni part d'abonnement perdue si l'une des écritures échoue.
    await ensureLedgerUnit();
    return await authTx(async (tx) => {
      // Sous le verrou du compte : deux échecs signalés en même temps (worker, réconciliation, annulation)
      // se suivent, le second voit le marqueur et rend 0 — au lieu de buter sur la ref UNIQUE et d'être
      // compté comme un remboursement raté (fausse alerte Sentry) ; le plafond des parts est lu à jour.
      await lockAccountInTx(tx, u);
      if (await tx.get<{ id: number }>(`SELECT id FROM credit_transactions WHERE ref = ?`, marker)) return 0;
      // PLAFOND : un même débit peut être rendu en plusieurs fois (manque à la livraison, puis
      // questions signalées, ou échec) ; la somme des parts ne dépasse jamais le débit. Une ligne
      // d'avant ce compte (part inconnue) vaut tout le débit : rien de plus n'est rendu.
      const base = `refund:${ref}`;
      const prior = await tx.all<{ delta: number; share_milli: number | null }>(
        `SELECT ${DELTA_CENTI} AS delta, share_milli FROM credit_transactions WHERE ref = ? OR substr(ref, 1, ?) = ?`, base, base.length + 1, `${base}:`,
      );
      const share = Math.min(asked, 1000 - prior.reduce((s, r) => s + (r.share_milli == null ? 1000 : Number(r.share_milli)), 0)) / 1000;
      if (share <= 0) return 0;
      const part = (centi: number) => Math.min(centi, Math.ceil(centi * share - 1e-9));
      const purchasedBack = Math.min(part(purchasedDebit), Math.max(0, purchasedDebit - prior.reduce((s, r) => s + Math.max(0, Number(r.delta)), 0)));
      const subBack = part(subDebit);
      const label = `${share < 1 ? `remboursement partiel ${kind}` : `remboursement ${kind}`}${offered ? " (crédits offerts)" : ""}`;
      const t = nowStr();
      // Part prise sur un pass examens : d'abord la dette d'un pass remboursé, puis au pass s'il court,
      // sinon (pass fini, ou après une dépense réelle) en crédits OFFERTS (lib/billing/exam-pass).
      const { refundPassInTx } = await import("./exam-pass");
      const passBack = await refundPassInTx(tx, { ref, marker, userId: u, share, now: t, offered, label });
      await tx.run(
        `INSERT INTO credit_transactions (user_id, delta, reason, ref, unit, share_milli, offered, created_at) VALUES (?,?,?,?,'centi',?,?,?)`,
        u, purchasedBack, label, marker, Math.round(share * 1000), offered ? 1 : null, t,
      );
      if (subOk && offered && subBack > 0) {
        // Hors de l'espace `refund:` : les parts et plafonds d'un débit ne lisent que la ligne marqueur.
        await tx.run(
          `INSERT INTO credit_transactions (user_id, delta, reason, ref, unit, offered, created_at) VALUES (?,?,?,?,'centi',1,?)`,
          u, subBack, `${label}, part d'abonnement`, `offered:${marker}`, t,
        );
      } else if (subOk) {
        await tx.run(`UPDATE subscriptions SET remaining = remaining + ?, updated_at = ? WHERE user_id = ?`, subBack, t, u);
      }
      return purchasedBack + (subOk ? subBack : 0) + passBack;
    });
  } catch (e) {
    log("warn", "credits.refund_failed", { message: e instanceof Error ? e.message.slice(0, 200) : String(e) });
    // Un remboursement dû et pas appliqué : l'étudiant a payé pour rien, sans que personne le sache.
    reportFailure({ failure: "refund_failed", level: "error", code: "refund_exception", jobType: kind });
    return 0;
  }
}

/** Historique (API /api/billing). */
/** Solde du ledger en centièmes, en LECTURE SEULE : sans les écritures de getBalance (crédit
 *  d'inscription, ouverture de la fenêtre d'abonnement). Pour regarder un compte sans le toucher. */
export async function ledgerBalanceCenti(userId: string): Promise<number> {
  const r = await authGet<{ total: number | string | null }>(`SELECT coalesce(sum(${DELTA_CENTI}), 0) total FROM credit_transactions WHERE user_id = ?`, userId);
  return Number(r?.total ?? 0);
}

export async function listTransactions(userId = currentUser(), limit = 50) {
  return authAll<{ delta: number; reason: string; ref: string | null; sub_amount: number; pass_amount: number; created_at: string }>(
    `SELECT ${DELTA_CENTI} AS delta, reason, ref, sub_amount, pass_amount, created_at FROM credit_transactions WHERE user_id = ? AND NOT ${INCLUDED_AID_PROOF_SQL} ORDER BY id DESC LIMIT ?`,
    userId, limit,
  );
}
