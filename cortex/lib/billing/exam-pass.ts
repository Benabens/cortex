import { authAll, authGet, authTx, type AuthTx } from "@/db/auth-store";
import { dbDriverName, nowStr } from "@/db/q";
import { log } from "@/lib/metrics";
import { fromCenti, lockAccountInTx } from "./credits";
import { lastDayOfEnd, passWindow, validExamDate, type PassWindow } from "./pass-window";

/**
 * PASS EXAMENS (achat unique, 24/12/2026, 39 € chez Stripe sous `cortex_pass_examens`) : six
 * examens blancs de crédits, DATÉS. Une ligne `exam_passes` par session Checkout payée.
 *
 *  - Crédits : PASS_CREDITS (72), figés, indépendants de la grille des coûts.
 *  - Fenêtre : lib/billing/pass-window (6 semaines avant l'examen choisi à l'achat, sinon 42
 *    jours dès l'achat). Hors fenêtre, le pass ne sert pas : avant son début il attend, après sa
 *    fin ce qui reste est PERDU (jamais reporté, jamais versé au ledger). Deux pass = deux
 *    fenêtres distinctes : chacun ne sert que dans la sienne.
 *  - Dépense (lib/billing/reserve) : le pass D'ABORD (il expire), celui qui finit le plus tôt en
 *    premier, puis l'abonnement, puis les packs. Chaque prise est notée (`exam_pass_spends`) :
 *    un remboursement de génération la rend au même pass, tant qu'il court.
 *  - Revenu : le paiement compte comme un pack (lib/billing/revenue) ; ses crédits sont ACHETÉS
 *    (servis même au-delà du budget lié au revenu, comme un pack : c'est le prix qui protège).
 *  - Remboursement / litige (lib/billing/stripe-events) : la part remboursée des crédits accordés
 *    est retirée du reste du pass (même expiré : rien n'a été servi), le consommé au-delà passe en
 *    dette au ledger, comme un pack. Cumulatif et idempotent (`reversed_centi`).
 *  - Ne donne PAS la méthode.
 *
 * Unités : centièmes de crédit. Instants : format nowStr (UTC).
 */

/**
 * Crédits d'un pass : 72, FIGÉS (c'est ce que 39 € achètent, décision du 24/12/2026). Six examens
 * blancs à la grille du 07/12 (12 crédits), mais ils ne suivent PAS la grille : une surcharge de
 * CREDITS_COST_JSON (préservée en prod) ne change ni l'offre, ni le pass accordé, ni le reçu.
 * Seule source : l'offre, le checkout, le webhook, l'écran et le reçu lisent ceci.
 */
export const PASS_CREDITS = 72;

/** Crédits d'un pass en centièmes (unité du ledger). */
export function passCreditsCenti(): number {
  return PASS_CREDITS * 100;
}

type Db = Pick<AuthTx, "get" | "all" | "run">;
type PassRow = {
  session_id: string; user_id: string; payment_intent: string | null; granted_centi: number; remaining_centi: number;
  reversed_centi: number; exam_date: string | null; starts_at: string; ends_at: string; created_at: string;
};

/** Pass qui servent à l'instant `now`, celui qui finit le plus tôt d'abord. */
async function activePasses(db: Pick<Db, "all">, userId: string, now: string): Promise<PassRow[]> {
  return db.all<PassRow>(
    `SELECT * FROM exam_passes WHERE user_id = ? AND starts_at <= ? AND ends_at > ? AND remaining_centi > 0 ORDER BY ends_at, session_id`,
    userId, now, now,
  );
}

/** Crédits de pass utilisables maintenant (centièmes). `db` : la transaction de la réservation, ou le store. */
export async function passBalanceCenti(userId: string, now = nowStr(), db?: Db): Promise<number> {
  const rows = await activePasses(db ?? { all: authAll }, userId, now);
  return rows.reduce((s, r) => s + Math.max(0, Number(r.remaining_centi) || 0), 0);
}

/**
 * Prend jusqu'à `maxCenti` sur les pass actifs du compte, DANS la transaction de réservation (sous
 * le verrou du compte), pour le débit `ref`. Rend ce qui a été pris.
 */
export async function spendPassInTx(tx: AuthTx, userId: string, ref: string, maxCenti: number, now: string): Promise<number> {
  let left = Math.max(0, Math.round(maxCenti));
  let taken = 0;
  for (const p of await activePasses(tx, userId, now)) {
    if (left <= 0) break;
    const take = Math.min(left, Math.max(0, Number(p.remaining_centi) || 0));
    if (take <= 0) continue;
    await tx.run(`UPDATE exam_passes SET remaining_centi = remaining_centi - ? WHERE session_id = ?`, take, p.session_id);
    await tx.run(
      `INSERT INTO exam_pass_spends (ref, session_id, amount_centi, created_at) VALUES (?,?,?,?)
       ON CONFLICT (ref, session_id) DO UPDATE SET amount_centi = exam_pass_spends.amount_centi + excluded.amount_centi`,
      ref, p.session_id, take, now,
    );
    left -= take;
    taken += take;
  }
  return taken;
}

/**
 * Rend la part `share` (0..1) de ce que le débit `ref` a pris sur des pass, DANS la transaction du
 * remboursement de génération (lib/billing/credits, sous le verrou du compte). Écrit lui-même ses
 * lignes au ledger ; rend le total rendu (centièmes). Pour chaque pass touché, dans l'ordre :
 *
 *  1. DETTE d'abord : si un remboursement Stripe du pass a mis le consommé en dette
 *     (reversePassPayment), la part l'efface (ligne `pass-debt:<marker>`), jusqu'à ce qui en reste
 *     — comme un pack remboursé dont une génération échoue ensuite. Jamais de dette injuste.
 *  2. Le reste revient, borné à ce que le compte GARDE du pass (accordé − remboursé − reste) : rien
 *     ne réapparaît sur un pass remboursé chez Stripe.
 *  3. La dépense date toujours de la fenêtre du pass : son DROIT au retour se juge donc à l'heure du
 *     débit (un examen lancé à 23:59 qui échoue à 00:05 rend ses crédits). Seule la DESTINATION se
 *     lit à l'heure du remboursement : pass qui court et remboursement ordinaire → au pass ; pass
 *     fini, ou remboursement après une dépense réelle (`offered`) → crédits OFFERTS au ledger
 *     (`offered-pass:<marker>`, budget lié au revenu), comme la part d'abonnement.
 *
 * La ligne `pass-debt:` n'est jamais « offerte » : elle n'achète rien, elle annule une dette.
 * Cumul borné par prise : restored + debt_back + offered_back ≤ ce que la prise a coûté au pass.
 */
export async function refundPassInTx(tx: AuthTx, p: { ref: string; marker: string; userId: string; share: number; now: string; offered: boolean; label: string }): Promise<number> {
  const rows = await tx.all<{
    session_id: string; amount_centi: number; restored_centi: number; debt_back_centi: number; offered_back_centi: number;
    payment_intent: string | null; granted_centi: number; remaining_centi: number; reversed_centi: number; ends_at: string;
    session_debt_back: number;
  }>(
    `SELECT s.session_id, s.amount_centi, s.restored_centi, s.debt_back_centi, s.offered_back_centi,
            p.payment_intent, p.granted_centi, p.remaining_centi, p.reversed_centi, p.ends_at,
            (SELECT coalesce(sum(x.debt_back_centi), 0) FROM exam_pass_spends x WHERE x.session_id = s.session_id) AS session_debt_back
       FROM exam_pass_spends s JOIN exam_passes p ON p.session_id = s.session_id WHERE s.ref = ? ORDER BY s.session_id`, p.ref,
  );
  let toDebt = 0;
  let toOffered = 0;
  let toPass = 0;
  for (const r of rows) {
    const spent = Number(r.amount_centi) || 0;
    // Remboursements partiels successifs (manque, questions signalées) : arrondis au centième
    // supérieur à chaque fois, mais jamais plus, au total, que ce que cette prise a coûté au pass.
    const left = spent - Number(r.restored_centi) - Number(r.debt_back_centi) - Number(r.offered_back_centi);
    let part = Math.min(left, Math.ceil(spent * p.share - 1e-9));
    if (part <= 0) continue;
    // 1. Dette du consommé laissée par un remboursement Stripe de CE pass, moins ce qui l'a déjà effacée.
    let debt = 0;
    if (r.payment_intent && Number(r.reversed_centi) > 0) {
      const base = `stripe:reversal:${r.payment_intent}`;
      const d = await tx.get<{ total: number | string | null }>(
        `SELECT coalesce(sum(delta), 0) total FROM credit_transactions WHERE ref = ? OR substr(ref, 1, ?) = ?`, base, base.length + 1, `${base}:`,
      );
      debt = Math.max(0, -Number(d?.total ?? 0) - Number(r.session_debt_back));
    }
    const intoDebt = Math.min(part, debt);
    part -= intoDebt;
    // 2. Jamais plus que ce que le compte garde du pass.
    const room = Math.max(0, Number(r.granted_centi) - Number(r.reversed_centi) - Number(r.remaining_centi));
    const back = Math.min(part, room);
    // 3. Au pass s'il court (remboursement ordinaire), sinon en crédits offerts.
    const intoPass = r.ends_at > p.now && !p.offered ? back : 0;
    const intoOffered = back - intoPass;
    if (intoPass > 0) await tx.run(`UPDATE exam_passes SET remaining_centi = remaining_centi + ? WHERE session_id = ?`, intoPass, r.session_id);
    await tx.run(
      `UPDATE exam_pass_spends SET restored_centi = restored_centi + ?, debt_back_centi = debt_back_centi + ?, offered_back_centi = offered_back_centi + ?
        WHERE ref = ? AND session_id = ?`,
      intoPass, intoDebt, intoOffered, p.ref, r.session_id,
    );
    toPass += intoPass;
    toOffered += intoOffered;
    toDebt += intoDebt;
  }
  if (toDebt > 0) {
    await tx.run(
      `INSERT INTO credit_transactions (user_id, delta, reason, ref, unit, created_at) VALUES (?,?,?,?,'centi',?)`,
      p.userId, toDebt, `${p.label}, part du pass examens (efface la dette du pass remboursé)`, `pass-debt:${p.marker}`, p.now,
    );
  }
  if (toOffered > 0) {
    await tx.run(
      `INSERT INTO credit_transactions (user_id, delta, reason, ref, unit, offered, created_at) VALUES (?,?,?,?,'centi',1,?)`,
      p.userId, toOffered, `${p.label}, part du pass examens`, `offered-pass:${p.marker}`, p.now,
    );
  }
  return toDebt + toOffered + toPass;
}

/**
 * Plafond de dépense IA ($) de la part du débit `ref` prise sur des pass (lib/billing/usage, B2) :
 * chaque crédit de pass vaut ce qu'il a RAPPORTÉ — montant payé du Checkout, net de TVA et des
 * frais Stripe (`stripe_payments`), converti en dollars (FX_USD_JSON) ÷ crédits accordés — et
 * jamais plus que `perCreditCap` (celui d'un pack). Un crédit de pass rapporte ≈ 0,52 $ contre
 * 0,9 $ pour un pack : sans cela, six examens relancés jusqu'au plafond coûtaient 64,8 $ pour
 * ≈ 37 $ encaissés. Devise sans taux (FX_USD_JSON) : comptée au pair, bornée au plafond d'un
 * pack ; paiement introuvable : le plafond d'un pack. Jamais 0 $ : un plafond nul couperait le
 * premier appel et rendrait le pass payé inutilisable.
 */
export async function passSpendCapUsd(ref: string, perCreditCap: number): Promise<number> {
  const rows = await authAll<{
    amount_centi: number | string; granted_centi: number | string; currency: string | null;
    amount_cents: number | string | null; tax_cents: number | string | null; fee_cents: number | string | null;
  }>(
    `SELECT s.amount_centi, p.granted_centi, sp.currency, sp.amount_cents, sp.tax_cents, sp.fee_cents
       FROM exam_pass_spends s JOIN exam_passes p ON p.session_id = s.session_id
       LEFT JOIN stripe_payments sp ON sp.source_id = s.session_id
      WHERE s.ref = ?`, ref,
  );
  const { usdPerUnit } = await import("./revenue");
  let usd = 0;
  for (const r of rows) {
    const spent = Math.max(0, Number(r.amount_centi) || 0);
    const granted = Number(r.granted_centi) || 0;
    if (!(granted > 0) || r.amount_cents == null) {
      log("warn", "billing.pass_cap_no_payment", { ref });
      usd += (spent / 100) * perCreditCap;
      continue;
    }
    const rate = (r.currency ? usdPerUnit(r.currency) : null) ?? 1;
    const netUsd = (Math.max(0, Number(r.amount_cents) - Number(r.tax_cents ?? 0) - Number(r.fee_cents ?? 0)) / 100) * rate;
    usd += (spent / 100) * Math.min(perCreditCap, netUsd / (granted / 100));
  }
  return usd;
}

/** Ce que le débit `ref` a pris sur des pass (centièmes). */
export async function passDebitCenti(ref: string, db?: Db): Promise<number> {
  const r = await (db?.get ?? authGet)<{ total: number | string | null }>(`SELECT coalesce(sum(amount_centi), 0) total FROM exam_pass_spends WHERE ref = ?`, ref);
  return Number(r?.total ?? 0);
}

/**
 * Enregistre le pass d'une session Checkout payée, DANS la transaction du webhook. La date
 * d'examen des métadonnées est REVALIDÉE ici à la date d'achat (jamais crue telle quelle).
 * true si le pass vient d'être créé, false si cette session l'avait déjà donné.
 */
export async function grantPassInTx(tx: AuthTx, p: {
  userId: string; sessionId: string; paymentIntent: string | null; examDate: unknown; purchasedAt: string; livemode: boolean;
}): Promise<{ fresh: boolean; window: PassWindow; creditsCenti: number }> {
  const window = passWindow({ examDate: p.examDate, purchasedAt: p.purchasedAt });
  const known = await tx.get<{ granted_centi: number; exam_date: string | null; starts_at: string; ends_at: string }>(
    `SELECT granted_centi, exam_date, starts_at, ends_at FROM exam_passes WHERE session_id = ?`, p.sessionId,
  );
  if (known) {
    return { fresh: false, window: { examDate: known.exam_date, startsAt: known.starts_at, endsAt: known.ends_at, lastDay: lastDayOf(known) }, creditsCenti: Number(known.granted_centi) };
  }
  const credits = passCreditsCenti();
  // RETURNING : `fresh` seulement si CETTE transaction a inséré la ligne. Deux livraisons
  // simultanées (completed + async_payment_succeeded) passent toutes deux le SELECT ci-dessus ;
  // celle qui perd le conflit ne doit ni annoncer l'achat ni traiter un orphelin une seconde fois.
  const inserted = await tx.all<{ session_id: string }>(
    `INSERT INTO exam_passes (session_id, user_id, payment_intent, granted_centi, remaining_centi, reversed_centi, exam_date, starts_at, ends_at, livemode, created_at)
     VALUES (?,?,?,?,?,0,?,?,?,?,?) ON CONFLICT (session_id) DO NOTHING RETURNING session_id`,
    p.sessionId, p.userId, p.paymentIntent, credits, credits, window.examDate, window.startsAt, window.endsAt, p.livemode ? 1 : 0, nowStr(),
  );
  return { fresh: inserted.length === 1, window, creditsCenti: credits };
}

function lastDayOf(p: { exam_date: string | null; ends_at: string }): string {
  return p.exam_date ?? lastDayOfEnd(p.ends_at);
}

export type PassReversal = { retiredCenti: number; debtCenti: number } | null;

/**
 * Remboursement / litige d'un pass : null si le paiement n'en est pas un. La part remboursée
 * (cumul `amountCents` / `totalCents`, tout pour un litige) des crédits accordés est retirée du
 * reste du pass ; ce qui manque (déjà consommé) passe en dette au ledger (ref
 * `stripe:reversal:<pi>`, ou `…:<cible>` pour une étape partielle). Sous verrou du paiement puis du compte :
 * un rejeu ou un second événement au même cumul ne reprend rien.
 */
export async function reversePassPayment(paymentIntent: string, why: string, ctx: { amountCents?: number | null; totalCents?: number | null }): Promise<PassReversal> {
  const pass = await authGet<PassRow>(`SELECT * FROM exam_passes WHERE payment_intent = ?`, paymentIntent);
  if (!pass) return null;
  const partial = !!(ctx.amountCents && ctx.totalCents && ctx.amountCents < ctx.totalCents);
  const ref = `stripe:reversal:${paymentIntent}`;
  return authTx(async (tx) => {
    if (dbDriverName() === "postgres") await tx.run(`SELECT pg_advisory_xact_lock(hashtext(?))`, `reversal:${paymentIntent}`);
    // Verrou du COMPTE aussi (celui des réservations) : sans lui, une génération servie entre la
    // lecture du reste et son retrait le rendait négatif au lieu de passer en dette.
    await lockAccountInTx(tx, pass.user_id);
    const row = await tx.get<{ granted_centi: number; remaining_centi: number; reversed_centi: number }>(
      `SELECT granted_centi, remaining_centi, reversed_centi FROM exam_passes WHERE session_id = ?`, pass.session_id,
    );
    const granted = Math.max(0, Number(row?.granted_centi) || 0);
    const target = partial ? Math.min(granted, Math.ceil((granted * ctx.amountCents!) / ctx.totalCents!)) : granted;
    const already = Math.max(0, Number(row?.reversed_centi) || 0);
    const take = target - already;
    if (take <= 0) return { retiredCenti: 0, debtCenti: 0 };
    const fromPass = Math.min(take, Math.max(0, Number(row?.remaining_centi) || 0));
    const debt = take - fromPass;
    await tx.run(
      `UPDATE exam_passes SET remaining_centi = remaining_centi - ?, reversed_centi = ? WHERE session_id = ?`, fromPass, target, pass.session_id,
    );
    // Ligne au ledger à chaque étape (0 si le reste du pass a tout absorbé) : trace lisible, et ref
    // `stripe:reversal:<pi>` quand tout est repris d'un coup (les autres chemins s'y arrêtent).
    await tx.run(
      `INSERT INTO credit_transactions (user_id, delta, reason, ref, unit, created_at) VALUES (?,?,?,?,'centi',?)`,
      pass.user_id, debt > 0 ? -debt : 0, partial ? `${why} (pass examens, partiel : ${ctx.amountCents}/${ctx.totalCents} centimes)` : `${why} (pass examens)`,
      already === 0 && target === granted ? ref : `${ref}:${target}`, nowStr(),
    );
    return { retiredCenti: take, debtCenti: debt };
  }).catch((e) => {
    if (/unique|constraint/i.test(String(e))) return { retiredCenti: 0, debtCenti: 0 }; // course perdue : l'autre a repris
    throw e;
  });
}

export type PassView = {
  /** Session Checkout de l'achat (identifiant de la commande). */
  id: string;
  credits: number; remaining: number;
  startsAt: string; endsAt: string; lastDay: string; examDate: string | null;
  status: "upcoming" | "active" | "expired";
};

/** Les pass du compte, pour l'écran et get_account_status (les plus récents d'abord). */
export async function accountPasses(userId: string, now = nowStr()): Promise<PassView[]> {
  const rows = await authAll<PassRow>(`SELECT * FROM exam_passes WHERE user_id = ? ORDER BY ends_at DESC, session_id`, userId).catch(() => [] as PassRow[]);
  return rows.map((r) => {
    const status = r.ends_at <= now ? "expired" : r.starts_at > now ? "upcoming" : "active";
    return {
      id: r.session_id,
      credits: fromCenti(Number(r.granted_centi)),
      // Un pass fini ne garde rien d'utilisable : 0 affiché, même s'il restait des crédits.
      remaining: status === "expired" ? 0 : fromCenti(Math.max(0, Number(r.remaining_centi))),
      startsAt: r.starts_at, endsAt: r.ends_at, lastDay: lastDayOf(r), examDate: r.exam_date, status,
    };
  });
}

/** Ce que le reçu d'un pass annonce : ses crédits et leur dernier jour. null : session inconnue. */
export async function passOfSession(sessionId: string): Promise<{ credits: number; lastDay: string } | null> {
  const r = await authGet<PassRow>(`SELECT * FROM exam_passes WHERE session_id = ?`, sessionId).catch(() => undefined);
  return r ? { credits: fromCenti(Number(r.granted_centi)), lastDay: lastDayOf(r) } : null;
}

/**
 * Date d'examen proposée à l'achat : la prochaine date d'examen à venir du compte, lue dans les
 * cours (date dite ou déduite) et la fiche de l'étudiant (calendrier importé, `courses.<id>.exam.date`).
 * null : aucune → fenêtre de 42 jours dès l'achat.
 */
export async function defaultExamDate(userId: string, now = nowStr()): Promise<string | null> {
  const dates: string[] = [];
  try {
    const { listCoursesOf } = await import("@/lib/courses");
    for (const c of listCoursesOf(userId)) if (!c.archived && c.examDate) dates.push(c.examDate);
  } catch { /* cours illisibles : la fiche suffit */ }
  try {
    const { getProfile } = await import("@/lib/method/profile");
    const profile = await getProfile(userId);
    for (const [k, f] of Object.entries(profile.fields)) {
      if (/^courses\.[^.]+\.exam\.date$/.test(k) && typeof f?.value === "string") dates.push(f.value);
    }
  } catch { /* fiche illisible : pas de date proposée */ }
  return dates.map((d) => validExamDate(d, now)).filter((d): d is string => !!d).sort()[0] ?? null;
}

/**
 * Date d'examen d'un achat de pass, FIXÉE CÔTÉ SERVEUR à l'ouverture du Checkout : la date saisie
 * (validée : réelle, d'aujourd'hui à un an), sinon la prochaine date d'examen du compte, sinon
 * aucune (42 jours dès l'achat). Une date saisie invalide ou passée est refusée, sans repli
 * silencieux : l'étudiant doit voir la fenêtre qu'il paie.
 */
export async function passExamDateFor(userId: string, input: unknown, now = nowStr()): Promise<{ ok: true; examDate: string | null } | { ok: false }> {
  if (input !== undefined && input !== null && !(typeof input === "string" && !input.trim())) {
    const v = validExamDate(input, now);
    return v ? { ok: true, examDate: v } : { ok: false };
  }
  return { ok: true, examDate: await defaultExamDate(userId, now) };
}
