/**
 * CONSOLE ADMIN — le fil d'activité, pur. Les événements de tous les comptes sauf le propriétaire et
 * les personas de test (ses propres essais noieraient les vrais comptes ; les relecteurs, eux,
 * restent : ce qu'ils font compte). Du plus récent au plus ancien. Le direct relit la liste entière
 * et fusionne par identifiant : un paiement enregistré en retard (webhook) prend sa place au lieu
 * d'être perdu derrière un curseur de date.
 */
import type { SignupMethod } from "./metrics";
import { GENERATION_JOBS } from "./metrics";

export type ActivityKind = "signup" | "payment" | "generation" | "failure" | "mcp" | "course" | "report";

export type ActivityEvent = {
  /** Stable d'une lecture à l'autre (clé React, dédoublonnage du direct). */
  id: string;
  at: number;
  kind: ActivityKind;
  userId: string;
  email: string | null;
  jobType?: string;
  via?: "web" | "mcp" | null;
  code?: string | null;
  /** Montant payé, taxes comprises, dans la devise du paiement (unités mineures). */
  amount?: { cents: number; currency: string };
  payment?: "pack" | "subscription";
  client?: string | null;
  reportKind?: string;
};

export type ActivityInput = {
  users: Array<{ id: string; email: string | null; createdAt: number | null; createdEstimated: boolean; method: SignupMethod; owner: boolean }>;
  payments: Array<{ userId: string; kind: "pack" | "subscription"; paidAt: number; amountCents: number; currency: string }>;
  jobs: Array<{ owner: string; type: string; status: string; created: number; updated: number; code: string | null; via: "web" | "mcp" | null }>;
  grants: Array<{ userId: string; at: number; client: string | null }>;
  courses: Array<{ userId: string; at: number }>;
  reports: Array<{ userId: string; at: number; kind: string }>;
};

export function buildActivity(input: ActivityInput, opts: { limit: number }): ActivityEvent[] {
  const hidden = new Set(input.users.filter((u) => u.owner || u.method === "e2e").map((u) => u.id));
  const email = new Map(input.users.map((u) => [u.id, u.email]));
  const out: ActivityEvent[] = [];
  const push = (e: Omit<ActivityEvent, "id" | "email">, salt = "") => {
    if (hidden.has(e.userId) || !Number.isFinite(e.at) || e.at <= 0) return;
    out.push({ ...e, id: `${e.kind}:${e.userId}:${e.at}${salt ? `:${salt}` : ""}`, email: email.get(e.userId) ?? null });
  };
  for (const u of input.users) if (u.createdAt !== null && !u.createdEstimated) push({ kind: "signup", at: u.createdAt, userId: u.id });
  for (const p of input.payments) push({ kind: "payment", at: p.paidAt, userId: p.userId, amount: { cents: p.amountCents, currency: p.currency }, payment: p.kind }, p.kind);
  for (const j of input.jobs) {
    if (!GENERATION_JOBS.has(j.type)) continue;
    push({ kind: "generation", at: j.created, userId: j.owner, jobType: j.type, via: j.via }, j.type);
    if (j.status === "error") push({ kind: "failure", at: j.updated, userId: j.owner, jobType: j.type, code: j.code, via: j.via }, j.type);
  }
  for (const g of input.grants) push({ kind: "mcp", at: g.at, userId: g.userId, client: g.client });
  for (const c of input.courses) push({ kind: "course", at: c.at, userId: c.userId });
  for (const r of input.reports) push({ kind: "report", at: r.at, userId: r.userId, reportKind: r.kind }, r.kind);
  return out
    .sort((a, b) => b.at - a.at || a.id.localeCompare(b.id))
    .slice(0, opts.limit);
}
