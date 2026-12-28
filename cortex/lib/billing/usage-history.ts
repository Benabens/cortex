import { authAll, authGet } from "@/db/auth-store";
import { nowStr } from "@/db/q";
import { log } from "@/lib/metrics";
import { DELTA_CENTI, INCLUDED_AID_PROOF_SQL, REFUND_LINE_PREFIXES, REFUND_LINE_SQL, billingEnabled, fromCenti, ledgerBalanceCenti, type SubRow } from "./credits";
import { accountPasses, passBalanceCenti, type PassView } from "./exam-pass";
import { isOwner } from "./owner";
import { anchorOf, isYearly, nextRechargeDate, nextWindowStart, rechargeDue, standingOf } from "./subscription-windows";
import { actionOf, type UsageAction } from "./ledger-action";

export type { UsageAction };

/**
 * USAGE DU COMPTE, comme une page « Usage » : ce qu'il reste dans chaque poche (Pro du mois,
 * packs, pass examens daté), ce que le mois a consommé, quand les crédits Pro reviennent, et chaque mouvement du ledger.
 *
 * LECTURE SEULE. Rien ici n'écrit : ni le crédit d'inscription ni l'ouverture d'une fenêtre
 * d'abonnement (que `getBalance` / `subscriptionCreditsCenti` font en passant). Une recharge
 * annuelle due est donc LUE comme ouverte (le solde du mois est le mensuel), exactement comme
 * le verdict des lancements (lib/billing/limits `readCounterState`) : la page dit ce que la
 * prochaine génération rencontrera.
 *
 * Chaque requête filtre sur `user_id` : l'historique d'un compte ne contient jamais une ligne
 * d'un autre, même pour une `ref` qui citerait un autre compte.
 */

export type UsageOrigin = { channel: "web" | "mcp"; client: string | null } | null;

export type UsageEntry = {
  /** Identifiant de la ligne (curseur de pagination). */
  id: number;
  /** ISO 8601 UTC. */
  at: string;
  action: UsageAction;
  /** Cours concerné (nom court), quand la ligne en cite un. */
  course: { id: string; short: string } | null;
  /** Mouvement en crédits : négatif = dépensé, positif = reçu. */
  credits: number;
  /** Pour une dépense : part prise sur les crédits Pro du mois, sur les packs, et sur un pass examens. */
  fromPro: number;
  fromPacks: number;
  fromPass: number;
  /** Remboursement apparié à cette dépense (somme des parts rendues), ou null. */
  refund: { credits: number; at: string; partial: boolean } | null;
  origin: UsageOrigin;
};

export type UsageHistory = { entries: UsageEntry[]; nextCursor: number | null };

export type UsageAccount = {
  now: string;
  billing: boolean;
  /** Propriétaire de l'instance : rien n'est débité ni compté (illimité, aucune jauge). */
  owner: boolean;
  /** Soldes séparés, en crédits (`pass` : pass examens en cours). null : facturation coupée ou propriétaire. */
  balance: { pro: number; packs: number; pass: number; total: number } | null;
  /** Pass examens du compte (à venir, en cours, finis), les plus récents d'abord. Absent : facturation coupée ou propriétaire. */
  passes?: PassView[];
  /** Consommation du mois. null : facturation coupée ou propriétaire. */
  month: {
    /** Début de la période comptée (ISO) : fenêtre Pro en cours, sinon le 1er du mois. */
    since: string;
    /** Crédits Pro du mois : null sans abonnement Pro en règle (aucune remise à zéro). */
    pro: { used: number; granted: number; resetAt: string | null; ends: boolean } | null;
    /** Crédits de packs consommés depuis `since` (remboursements déduits). */
    packsUsed: number;
  } | null;
};

const iso = (s: string) => (s.includes("T") ? s : `${s.replace(" ", "T")}Z`);
const firstOfMonth = (now: string) => `${now.slice(0, 7)}-01 00:00:00`;

/** Cours d'une ref de génération `job:<user>:<cours>:<id>` (le user est connu : pas d'ambiguïté sur les « : »). */
function courseOfRef(ref: string | null, userId: string): string | null {
  const prefix = `job:${userId}:`;
  if (!ref?.startsWith(prefix)) return null;
  const rest = ref.slice(prefix.length);
  const cut = rest.lastIndexOf(":");
  return cut > 0 ? rest.slice(0, cut) : null;
}

/** Nom lisible d'un client MCP (nom d'inscription OAuth) : « Claude », « ChatGPT », sinon tel quel. */
export function clientLabel(name: string | null | undefined): string | null {
  const n = (name ?? "").trim();
  if (!n) return null;
  if (/claude|anthropic/i.test(n)) return "Claude";
  if (/chatgpt|openai/i.test(n)) return "ChatGPT";
  return n.slice(0, 40);
}

type LedgerRow = { id: number | string; delta: number | string; reason: string; ref: string | null; sub_amount: number | string | null; pass_amount: number | string | null; created_at: string };
type RefundRow = { ref: string; delta: number | string; share_milli: number | string | null; offered: number | string | null; created_at: string };

const REFUND_PREFIXES = REFUND_LINE_PREFIXES;
const isRefundRef = (ref: string | null) => !!ref && REFUND_PREFIXES.some((p) => ref.startsWith(p));
/** Lignes de remboursement d'une dépense : la marque par défaut, une marque suffixée (`refund:<ref>:…`), et leurs parts Pro / pass offertes. */
const refundsOf = (debit: string, ref: string) =>
  REFUND_PREFIXES.some((p) => ref === `${p}${debit}` || ref.startsWith(`${p}${debit}:`));

const HOUR_MS = 3_600_000;
const ms = (s: string) => Date.parse(iso(s));

/**
 * La part Pro d'un remboursement non offert retourne au solde du mois (`subscriptions.remaining`) sans
 * ligne au ledger, et SEULEMENT si la dépense date de la fenêtre où le remboursement a lieu
 * (lib/billing/credits refundGeneration). À la lecture : certain pour une dépense de la fenêtre en
 * cours (le remboursement, postérieur, y est aussi) ; certainement perdue si la fenêtre a changé entre
 * les deux ; pour deux dates d'une fenêtre passée, dont la borne n'est plus connue, retenue si le
 * remboursement suit la dépense de moins de 24 h (échec ou livraison partielle d'un job).
 */
function proPartReturned(debitAt: string, refundAt: string, windowStart: string | null): boolean {
  if (windowStart) {
    if (debitAt >= windowStart) return true;
    if (refundAt >= windowStart) return false;
  }
  return ms(refundAt) - ms(debitAt) < 24 * HOUR_MS;
}

/**
 * Historique des mouvements, du plus récent au plus ancien, `limit` par page (curseur = id de
 * la dernière ligne vue). Les remboursements d'une génération ne sont pas des lignes à part :
 * ils sont rattachés à la dépense qu'ils rendent (`refund`).
 */
export async function getUsageHistory(userId: string, opts: { cursor?: number | null; limit?: number } = {}): Promise<UsageHistory> {
  const limit = Math.min(50, Math.max(1, Math.floor(opts.limit ?? 20)));
  const cursor = opts.cursor && Number.isFinite(opts.cursor) && opts.cursor > 0 ? Math.floor(opts.cursor) : null;
  const rows = await authAll<LedgerRow>(
    `SELECT id, ${DELTA_CENTI} AS delta, reason, ref, sub_amount, pass_amount, created_at FROM credit_transactions
      WHERE user_id = ? ${cursor ? "AND id < ?" : ""}
        AND (ref IS NULL OR NOT ${REFUND_LINE_SQL})
        AND NOT ${INCLUDED_AID_PROOF_SQL}
      ORDER BY id DESC LIMIT ?`,
    ...(cursor ? [userId, cursor, limit + 1] : [userId, limit + 1]),
  );
  const page = rows.slice(0, limit);
  const nextCursor = rows.length > limit ? Number(page[page.length - 1].id) : null;
  const refs = page.map((r) => r.ref).filter((r): r is string => !!r && !isRefundRef(r));

  // Remboursements des dépenses de la page (toutes leurs parts), origines et cours : trois lectures groupées.
  const refunds = new Map<string, RefundRow[]>();
  const origins = new Map<string, { via: string | null; kind: string; course: string; client: string | null }>();
  if (refs.length > 0) {
    const marks = refs.map(() => "?").join(",");
    const refundRefs = refs.flatMap((r) => REFUND_PREFIXES.map((p) => `${p}${r}`));
    const suffixed = refs.flatMap((r) => REFUND_PREFIXES.map((p) => `${p}${r}:`));
    const likeParts = suffixed.map(() => `substr(ref, 1, ?) = ?`).join(" OR ");
    const likeParams = suffixed.flatMap((m) => [m.length, m]);
    const rr = await authAll<RefundRow>(
      `SELECT ref, ${DELTA_CENTI} AS delta, share_milli, offered, created_at FROM credit_transactions
        WHERE user_id = ? AND (ref IN (${refundRefs.map(() => "?").join(",")}) OR ${likeParts})`,
      userId, ...refundRefs, ...likeParams,
    );
    for (const r of rr) {
      const base = refs.find((d) => refundsOf(d, r.ref));
      if (!base) continue;
      refunds.set(base, [...(refunds.get(base) ?? []), r]);
    }
    const ev = await authAll<{ ref: string; via: string | null; kind: string; course: string; client: string | null; client_name: string | null }>(
      `SELECT g.ref, g.via, g.kind, g.course, g.client, oc.client_name FROM gen_events g
         LEFT JOIN oauth_clients oc ON oc.client_id = g.client
        WHERE g.user_id = ? AND g.ref IN (${marks})`,
      userId, ...refs,
    ).catch((e: unknown) => {
      log("warn", "usage_history.origins_failed", { message: e instanceof Error ? e.message.slice(0, 200) : String(e) });
      return [];
    });
    for (const e of ev) origins.set(e.ref, { via: e.via, kind: e.kind, course: e.course, client: clientLabel(e.client_name) });
  }
  const courseIds = [...new Set(page.map((r) => (r.ref && origins.get(r.ref)?.course) || courseOfRef(r.ref, userId)).filter((c): c is string => !!c))];
  const shorts = new Map<string, string>();
  if (courseIds.length > 0) {
    const cs = await authAll<{ id: string; short: string; name: string }>(
      `SELECT id, short, name FROM courses WHERE id IN (${courseIds.map(() => "?").join(",")})`, ...courseIds,
    ).catch((e: unknown) => {
      log("warn", "usage_history.courses_failed", { message: e instanceof Error ? e.message.slice(0, 200) : String(e) });
      return [];
    });
    for (const c of cs) shorts.set(c.id, c.short || c.name || c.id);
  }

  const subRow = refunds.size > 0 ? await authGet<SubRow>(`SELECT * FROM subscriptions WHERE user_id = ?`, userId) : undefined;
  // Part d'un pass rendue AU PASS (sans ligne au ledger) : notée par le remboursement lui-même
  // (exam_pass_spends.restored_centi, lib/billing/exam-pass refundPassInTx), lue telle quelle.
  const passRestored = new Map<string, number>();
  const refundedWithPass = page.filter((r) => r.ref && refunds.has(r.ref) && Number(r.pass_amount ?? 0) > 0).map((r) => r.ref!);
  if (refundedWithPass.length > 0) {
    const ps = await authAll<{ ref: string; restored: number | string | null }>(
      `SELECT s.ref, sum(s.restored_centi) restored FROM exam_pass_spends s JOIN exam_passes p ON p.session_id = s.session_id
        WHERE p.user_id = ? AND s.ref IN (${refundedWithPass.map(() => "?").join(",")}) GROUP BY s.ref`,
      userId, ...refundedWithPass,
    );
    for (const x of ps) passRestored.set(x.ref, Number(x.restored ?? 0) || 0);
  }
  const windowStart = subRow ? proWindow(subRow, nowStr())?.since ?? null : null;

  const entries = page.map((r): UsageEntry => {
    const delta = Number(r.delta) || 0;
    const sub = Math.max(0, Number(r.sub_amount ?? 0) || 0);
    const pass = Math.max(0, Number(r.pass_amount ?? 0) || 0);
    const debit = delta < 0 || sub > 0 || pass > 0;
    const o = r.ref ? origins.get(r.ref) : undefined;
    const courseId = o?.course || courseOfRef(r.ref, userId);
    const parts = r.ref ? refunds.get(r.ref) : undefined;
    let refund: UsageEntry["refund"] = null;
    if (parts?.length) {
      // Part achetée : la ligne `refund:` la porte. Part Pro : ligne `offered:refund:` (crédits offerts),
      // sinon remise au solde du mois au prorata de la part rendue (`share_milli`).
      // Part du pass : ses lignes au ledger (`offered-pass:`, `pass-debt:`) plus ce qui est revenu au pass.
      let back = passRestored.get(r.ref!) ?? 0;
      let share = 0;
      for (const p of parts) {
        back += Math.max(0, Number(p.delta) || 0);
        if (p.ref.startsWith("refund:")) {
          const s = p.share_milli == null ? 1000 : Number(p.share_milli);
          share += s;
          if (sub > 0 && !Number(p.offered) && proPartReturned(r.created_at, p.created_at, windowStart)) {
            back += Math.min(sub, Math.ceil((sub * s) / 1000 - 1e-9));
          }
        }
      }
      const last = parts.map((p) => p.created_at).sort().at(-1)!;
      refund = { credits: fromCenti(Math.min(back, sub + pass - Math.min(0, delta))), at: iso(last), partial: share < 1000 };
    }
    return {
      id: Number(r.id),
      at: iso(r.created_at),
      action: actionOf({ delta, reason: r.reason, ref: r.ref }, o?.kind ?? null),
      course: courseId ? { id: courseId, short: shorts.get(courseId) ?? courseId } : null,
      credits: fromCenti(delta - sub - pass),
      fromPro: debit ? fromCenti(sub) : 0,
      fromPacks: debit ? fromCenti(Math.max(0, -delta)) : 0,
      fromPass: debit ? fromCenti(pass) : 0,
      refund,
      origin: o?.via === "mcp" ? { channel: "mcp", client: o.client } : o?.via === "web" ? { channel: "web", client: null } : null,
    };
  });
  return { entries, nextCursor };
}

/**
 * Fenêtre Pro en cours d'un abonnement en règle (null sinon) : son début (une recharge annuelle due
 * est lue ouverte, comme le verdict des lancements), et sa fin, à l'heure exacte quand elle est connue
 * (fin de période payée, prochaine fenêtre annuelle). `ends` : plus de recharge après (résiliation).
 */
function proWindow(sub: SubRow, now: string): { since: string; resetAt: string | null; ends: boolean; due: boolean } | null {
  if (standingOf(sub, now) !== "live") return null;
  const due = rechargeDue(sub, now);
  const anchor = anchorOf(sub);
  const since = due ?? (isYearly(sub) ? (sub.window_anchor ?? anchor) : (sub.period_start ?? sub.window_anchor)) ?? firstOfMonth(now);
  const next = nextRechargeDate(sub, now);
  const end = sub.period_end ?? null;
  if (!next) return { since, resetAt: end ? iso(end) : null, ends: true, due: !!due };
  const window = isYearly(sub) && anchor && end ? nextWindowStart(anchor, now, end) : null;
  const exact = window && window.slice(0, 10) === next ? window : end && end.slice(0, 10) === next ? end : `${next} 00:00:00`;
  return { since, resetAt: iso(exact), ends: false, due: !!due };
}

/**
 * Soldes séparés et consommation du mois. Poche Pro : `subscriptions.remaining` de la fenêtre en
 * cours (le mensuel si une recharge annuelle est due) ; poche packs : somme du ledger.
 */
export async function getUsageAccount(userId: string, now = nowStr()): Promise<UsageAccount> {
  const billing = billingEnabled();
  const owner = await isOwner(userId);
  const base = { now: iso(now), billing, owner };
  if (!billing || owner) return { ...base, balance: null, month: null };

  const packsCenti = await ledgerBalanceCenti(userId);
  const passCenti = await passBalanceCenti(userId, now);
  const passes = await accountPasses(userId, now);
  const sub = await authGet<SubRow>(`SELECT * FROM subscriptions WHERE user_id = ?`, userId);
  const win = sub ? proWindow(sub, now) : null;
  let pro: NonNullable<UsageAccount["month"]>["pro"] = null;
  let proCenti = 0;
  const since = win?.since ?? firstOfMonth(now);
  if (sub && win) {
    const granted = Math.max(0, Number(sub.monthly_credits) || 0);
    proCenti = win.due ? granted : Math.max(0, Number(sub.remaining) || 0);
    pro = { used: fromCenti(Math.max(0, granted - proCenti)), granted: fromCenti(granted), resetAt: win.resetAt, ends: win.ends };
  }

  // Packs consommés depuis le début de la période : dépenses de génération, moins leurs remboursements achetés.
  const spent = await authGet<{ spent: number | string | null; back: number | string | null }>(
    `SELECT
       coalesce(sum(CASE WHEN (substr(ref, 1, 4) = 'job:' OR substr(ref, 1, 7) = 'assist:') AND ${DELTA_CENTI} < 0 THEN -(${DELTA_CENTI}) ELSE 0 END), 0) spent,
       coalesce(sum(CASE WHEN substr(ref, 1, 7) = 'refund:' AND ${DELTA_CENTI} > 0 THEN ${DELTA_CENTI} ELSE 0 END), 0) back
     FROM credit_transactions WHERE user_id = ? AND created_at >= ?`,
    userId, since,
  );
  const packsUsed = Math.max(0, (Number(spent?.spent ?? 0) || 0) - (Number(spent?.back ?? 0) || 0));

  return {
    ...base,
    balance: { pro: fromCenti(proCenti), packs: fromCenti(packsCenti), pass: fromCenti(passCenti), total: fromCenti(packsCenti + proCenti + passCenti) },
    passes,
    month: { since: iso(since), pro, packsUsed: fromCenti(packsUsed) },
  };
}
