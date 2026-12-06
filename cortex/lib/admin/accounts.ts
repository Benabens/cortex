// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
/** Id d'un compte tiré de l'URL : décodé une fois ; un encodage invalide reste tel quel (puis 404). */
export function accountIdParam(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/**
 * CONSOLE ADMIN — table des comptes et frise d'un compte, purs (faits lus par lib/admin/facts).
 *
 *  - une ligne par compte, internes compris mais marqués (ils sortent des chiffres d'affaires,
 *    pas de la liste) : formule actuelle, générations, encaissé net, coût du modèle, marge ;
 *  - la vue (recherche, formule, drapeau, tri, sens, page) vit dans l'URL : partageable, et
 *    toute valeur inconnue retombe sur le défaut au lieu d'échouer ;
 *  - export CSV : chaque texte entre guillemets, et un texte qui commence par = + - @ (ou une
 *    tabulation) préfixé d'une apostrophe, pour qu'un tableur ne l'exécute pas comme formule ;
 *  - frise : chaque événement daté d'un compte, du plus récent au plus ancien.
 */
import { collectedByUser, planBuckets, PLAN_BUCKETS, type PlanBucket, type UsageRow } from "./economics";
import type { FactGeneration } from "./facts";
import type { AuditEntry } from "./grant";
import type { FactJob } from "./jobs";
import { kindLabel, METHOD_LABELS } from "./labels";
import { isStudyGeneration } from "./metrics";
import { addDays, first, zurichDay } from "./period";
import { formatValue } from "./present";
import { round2 } from "./revenue";
import type { FactPayment, FactUser } from "./types";

export type AccountFacts = {
  users: FactUser[];
  payments: Array<FactPayment & { refundedUsd?: number }>;
  usage: UsageRow[];
  generations: FactGeneration[];
  grants: Array<{ userId: string; at: number; client: string | null }>;
  courses: Array<{ userId: string; at: number }>;
  reports: Array<{ userId: string; at: number; kind: string }>;
  /** Jobs de tous les tenants (facts.jobs) : les échecs entrent dans la frise. */
  jobs?: Array<Pick<FactJob, "owner" | "type" | "status" | "updated" | "code" | "via">>;
};

export type AccountRow = {
  id: string;
  email: string | null;
  createdAt: number | null;
  createdEstimated: boolean;
  method: FactUser["method"];
  country: string | null;
  plan: PlanBucket;
  internal: boolean;
  owner: boolean;
  mcp: boolean;
  lastActiveAt: number | null;
  /** Générations réussies ou non (examen, QCM, exercice…), aides exclues. */
  generations: number;
  collectedUsd: number;
  costUsd: number;
  /** Sans objet pour un compte interne : il ne paie pas. */
  marginUsd: number | null;
  /** A payé un jour et coûte plus que son encaissé net. */
  losing: boolean;
};

export function accountRows(f: AccountFacts): AccountRow[] {
  const plans = planBuckets(f.users, f.payments);
  const collected = collectedByUser(f.payments);
  const cost = new Map<string, number>();
  for (const r of f.usage) cost.set(r.userId, (cost.get(r.userId) ?? 0) + r.usd);
  const gens = new Map<string, number>();
  for (const g of f.generations) if (isStudyGeneration(g.kind)) gens.set(g.userId, (gens.get(g.userId) ?? 0) + 1);
  return f.users.map((u) => {
    const c = collected.get(u.id) ?? 0;
    const k = round2(cost.get(u.id) ?? 0);
    return {
      id: u.id, email: u.email, createdAt: u.createdAt, createdEstimated: u.createdEstimated, method: u.method, country: u.country,
      plan: plans.get(u.id) ?? "free", internal: u.internal, owner: u.owner, mcp: u.mcp, lastActiveAt: u.lastActiveAt,
      generations: gens.get(u.id) ?? 0,
      collectedUsd: c,
      costUsd: k,
      marginUsd: u.internal ? null : round2(c - k),
      losing: !u.internal && collected.has(u.id) && k > Math.max(0, c),
    };
  });
}

export const ACCOUNT_SORTS = ["createdAt", "lastActiveAt", "email", "generations", "collected", "cost", "margin"] as const;
export type AccountSort = (typeof ACCOUNT_SORTS)[number];
export const ACCOUNT_FLAGS = ["losing", "paying", "mcp", "internal"] as const;
export type AccountFlag = (typeof ACCOUNT_FLAGS)[number];
export const ACCOUNTS_PAGE = 50;

/** `from`/`to` : inscrits entre ces deux jours de Zurich (AAAA-MM-JJ), bornes comprises. */
export type AccountQuery = { q: string; plan: PlanBucket | null; flag: AccountFlag | null; from: string | null; to: string | null; sort: AccountSort; dir: "asc" | "desc"; page: number };

const one = (v: string | string[] | undefined) => first(v) ?? "";
const among = <T extends string>(list: readonly T[], v: string): T | null => ((list as readonly string[]).includes(v) ? (v as T) : null);
const isoDay = (v: string): string | null => {
  const t = /^\d{4}-\d{2}-\d{2}$/.test(v) ? Date.parse(`${v}T12:00:00Z`) : Number.NaN;
  return Number.isFinite(t) && new Date(t).toISOString().startsWith(v) ? v : null;
};
/** Minuit (Zurich) du jour AAAA-MM-JJ. */
const dayStart = (iso: string) => zurichDay(Date.parse(`${iso}T12:00:00Z`));
/** Jour (AAAA-MM-JJ) à Zurich d'un minuit de Zurich. */
const dayOf = (midnight: number) => new Date(midnight + 12 * 3_600_000).toISOString().slice(0, 10);

/** Comptes clients inscrits entre deux minuits de Zurich (fin exclue) : lien d'une cohorte vers la table. */
export const cohortHref = (start: number, endExclusive: number) => `/admin/comptes?du=${dayOf(start)}&au=${dayOf(addDays(endExclusive, -1))}`;

export function parseAccountQuery(sp: Record<string, string | string[] | undefined>): AccountQuery {
  const page = Number.parseInt(one(sp.page), 10);
  return {
    q: one(sp.q).trim().toLowerCase().slice(0, 120),
    plan: among(PLAN_BUCKETS, one(sp.plan)),
    flag: among(ACCOUNT_FLAGS, one(sp.f)),
    from: isoDay(one(sp.du)),
    to: isoDay(one(sp.au)),
    sort: among(ACCOUNT_SORTS, one(sp.sort)) ?? "createdAt",
    dir: one(sp.dir) === "asc" ? "asc" : "desc",
    page: Number.isFinite(page) && page >= 1 ? page : 1,
  };
}

/** La requête de la table en paramètres d'URL, défauts omis (inverse de parseAccountQuery). */
export function accountQueryString(q: AccountQuery, patch: Partial<Pick<AccountQuery, "sort" | "dir" | "page">> = {}): string {
  const s = new URLSearchParams();
  if (q.q) s.set("q", q.q);
  if (q.plan) s.set("plan", q.plan);
  if (q.flag) s.set("f", q.flag);
  if (q.from) s.set("du", q.from);
  if (q.to) s.set("au", q.to);
  const sort = patch.sort ?? q.sort;
  const dir = patch.dir ?? q.dir;
  if (sort !== "createdAt") s.set("sort", sort);
  if (dir !== "desc") s.set("dir", dir);
  if (patch.page && patch.page > 1) s.set("page", String(patch.page));
  return s.toString();
}

const SORT_VALUE: Record<AccountSort, (r: AccountRow) => number | string | null> = {
  createdAt: (r) => r.createdAt,
  lastActiveAt: (r) => r.lastActiveAt,
  email: (r) => r.email?.toLowerCase() ?? null,
  generations: (r) => r.generations,
  collected: (r) => r.collectedUsd,
  cost: (r) => r.costUsd,
  margin: (r) => r.marginUsd,
};

export const ACCOUNT_FLAG_TEST: Record<AccountFlag, (r: AccountRow) => boolean> = {
  losing: (r) => r.losing,
  paying: (r) => !r.internal && r.collectedUsd > 0,
  mcp: (r) => r.mcp,
  internal: (r) => r.internal,
};

/** Filtre, trie (valeurs absentes toujours en fin), pagine. Une page trop loin rend la dernière. */
export function selectAccounts(rows: AccountRow[], q: AccountQuery): { rows: AccountRow[]; total: number; pages: number; page: number; all: AccountRow[] } {
  const lo = q.from ? dayStart(q.from) : null;
  const hi = q.to ? addDays(dayStart(q.to), 1) : null;
  // Une cohorte suit la définition de la rétention : comptes clients, date d'inscription réelle.
  const cohort = lo !== null || hi !== null;
  const kept = rows.filter((r) =>
    (!cohort || (!r.internal && !r.createdEstimated && r.createdAt !== null)) &&
    (lo === null || r.createdAt! >= lo) &&
    (hi === null || r.createdAt! < hi) &&
    (!q.plan || r.plan === q.plan) &&
    (!q.flag || ACCOUNT_FLAG_TEST[q.flag](r)) &&
    (!q.q || `${r.email ?? ""} ${r.id} ${r.country ?? ""}`.toLowerCase().includes(q.q)));
  const value = SORT_VALUE[q.sort];
  const sign = q.dir === "asc" ? 1 : -1;
  kept.sort((a, b) => {
    const va = value(a);
    const vb = value(b);
    if (va === null || vb === null) return va === vb ? a.id.localeCompare(b.id) : va === null ? 1 : -1;
    const c = typeof va === "string" ? va.localeCompare(String(vb)) : va - (vb as number);
    return c !== 0 ? sign * c : a.id.localeCompare(b.id);
  });
  const pages = Math.max(1, Math.ceil(kept.length / ACCOUNTS_PAGE));
  const page = Math.min(q.page, pages);
  return { rows: kept.slice((page - 1) * ACCOUNTS_PAGE, page * ACCOUNTS_PAGE), total: kept.length, pages, page, all: kept };
}

const text = (v: string | null) => {
  const s = v ?? "";
  return `"${(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
};
const num = (v: number | null) => (v === null ? "" : v.toFixed(2));
const iso = (t: number | null) => (t === null ? "" : new Date(t).toISOString());

/** Ce qui manque à la table quand une source est illisible (libellés de facts.unreadable). */
export type AccountsDown = { users: boolean; money: boolean; generations: boolean; grants: boolean; partial: string[] };
const TABLE_SOURCES = ["comptes", "paiements", "coûts du modèle", "générations", "assistants connectés", "dernières visites", "cours créés"];
export function accountsDown(unreadable: readonly string[]): AccountsDown {
  return {
    users: unreadable.includes("comptes"),
    money: unreadable.includes("paiements") || unreadable.includes("coûts du modèle"),
    generations: unreadable.includes("générations"),
    grants: unreadable.includes("assistants connectés"),
    partial: TABLE_SOURCES.filter((s) => unreadable.includes(s)),
  };
}

/** Plafond d'un export CSV : au-delà, les premiers comptes de l'ordre choisi, et la page le dit. */
export const ACCOUNTS_EXPORT_MAX = 10_000;

/** CSV des lignes données (BOM UTF-8 pour Excel, fins de ligne CRLF), sans injection de formule.
 *  Source illisible (`down`) : ses colonnes restent vides, jamais un faux 0. */
export function accountsCsv(rows: AccountRow[], down: Pick<AccountsDown, "money" | "generations"> = { money: false, generations: false }): string {
  const head = ["id", "email", "inscrit_le", "date_estimee", "methode", "pays", "formule", "interne", "assistant", "derniere_activite", "generations", "encaisse_usd", "cout_ia_usd", "marge_usd", "en_perte"];
  const money = (r: AccountRow) => down.money ? ["", "", "", ""] : [num(r.collectedUsd), num(r.costUsd), num(r.marginUsd), r.losing ? "1" : "0"];
  const lines = rows.map((r) => [
    text(r.id), text(r.email), text(iso(r.createdAt)), r.createdEstimated ? "1" : "0", text(r.method), text(r.country), text(r.plan),
    r.internal ? "1" : "0", r.mcp ? "1" : "0", text(iso(r.lastActiveAt)), down.generations ? "" : String(r.generations), ...money(r),
  ].join(","));
  return `\uFEFF${[head.join(","), ...lines].join("\r\n")}\r\n`;
}

export type TimelineKind = "generation" | "failure" | "payment" | "offered" | "grant" | "report" | "course" | "signup";
export type TimelineEvent = { kind: TimelineKind; at: number; text: string; detail?: string };

/** À instant égal, l'ordre où les choses arrivent : inscription, cours, assistant, paiement, génération. */
const TIE: Record<TimelineKind, number> = { failure: 0, generation: 1, report: 2, offered: 3, payment: 4, grant: 5, course: 6, signup: 7 };
const VIA = { mcp: "assistant", web: "web" } as const;

/** Frise d'un compte, du plus récent au plus ancien, gestes de la console compris. Compte inconnu : vide. */
export function timeline(f: AccountFacts, userId: string, gestures: readonly AuditEntry[] = []): TimelineEvent[] {
  const u = f.users.find((x) => x.id === userId);
  if (!u) return [];
  const out: TimelineEvent[] = [];
  if (u.createdAt !== null) out.push({ kind: "signup", at: u.createdAt, text: u.createdEstimated ? "Inscription (date estimée)" : "Inscription", detail: METHOD_LABELS[u.method] });
  for (const c of f.courses) if (c.userId === userId) out.push({ kind: "course", at: c.at, text: "Cours créé" });
  for (const g of f.grants) if (g.userId === userId) out.push({ kind: "grant", at: g.at, text: `Assistant connecté : ${g.client ?? "assistant"}` });
  for (const p of f.payments) {
    if (p.userId !== userId) continue;
    const refunded = p.refundedUsd ? `, ${formatValue("money", p.refundedUsd)} remboursés` : "";
    out.push({ kind: "payment", at: p.paidAt, text: p.kind === "pack" ? "Pack de crédits payé" : "Facture d'abonnement payée", detail: `${formatValue("money", p.netUsd)} net${refunded}` });
  }
  for (const g of f.generations) {
    if (g.userId === userId) out.push({ kind: "generation", at: g.at, text: `${kindLabel(g.kind)} (${g.via ? VIA[g.via] : "canal inconnu"})` });
  }
  for (const r of f.reports) if (r.userId === userId) out.push({ kind: "report", at: r.at, text: `Question signalée (${kindLabel(r.kind)})` });
  for (const j of f.jobs ?? []) {
    if (j.owner !== userId || j.status !== "error") continue;
    out.push({ kind: "failure", at: j.updated, text: `Échec : ${kindLabel(j.type)} (${j.via ? VIA[j.via] : "canal inconnu"})`, ...(j.code ? { detail: j.code } : {}) });
  }
  for (const g of gestures) {
    if (g.action !== "grant_credits") continue;
    const n = typeof g.detail.credits === "number" ? g.detail.credits : null;
    const at = Date.parse(`${g.at.replace(" ", "T")}Z`);
    if (n === null || Number.isNaN(at)) continue;
    out.push({ kind: "offered", at, text: `${n} crédit${n > 1 ? "s" : ""} offert${n > 1 ? "s" : ""} (console)`, ...(typeof g.detail.reason === "string" ? { detail: g.detail.reason } : {}) });
  }
  return out.sort((a, b) => b.at - a.at || TIE[a.kind] - TIE[b.kind]);
}

const DAY = 86_400_000;
const WEEK = 7 * DAY;
export type AccountPoint = { t: number; collectedUsd: number; costUsd: number };

/**
 * Encaissé net et coût du modèle CUMULÉS d'un compte, de son inscription (ou de son premier
 * événement) à maintenant : par jour UTC, par semaine au-delà de 120 jours. Le croisement des
 * deux courbes est le moment où le compte passe en perte (ou en revient).
 */
export function accountSeries(f: AccountFacts, userId: string, now: number): { bucket: "day" | "week"; points: AccountPoint[] } {
  const u = f.users.find((x) => x.id === userId);
  if (!u) return { bucket: "day", points: [] };
  const pays = f.payments.filter((p) => p.userId === userId);
  const uses = f.usage.filter((r) => r.userId === userId);
  const first = Math.min(u.createdAt ?? now, ...pays.map((p) => p.paidAt), ...uses.map((r) => r.day));
  const start = Math.floor(first / DAY) * DAY;
  const bucket = now - start > 120 * DAY ? "week" : "day";
  const step = bucket === "week" ? WEEK : DAY;
  const points: AccountPoint[] = [];
  for (let t = start; t <= now; t += step) {
    const end = t + step;
    points.push({
      t,
      collectedUsd: round2(pays.filter((p) => p.paidAt < end).reduce((s, p) => s + p.netUsd, 0)),
      costUsd: round2(uses.filter((r) => r.day < end).reduce((s, r) => s + r.usd, 0)),
    });
  }
  return { bucket, points };
}
