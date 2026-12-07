import { ACCOUNTS_EXPORT_MAX, accountRows, accountsCsv, accountsDown, parseAccountQuery, selectAccounts } from "@/lib/admin/accounts";
import { readAdminFacts } from "@/lib/admin/facts";
import { adminGate, adminNoSuchMethod } from "@/lib/admin/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Export CSV de la table des comptes, filtres et tri de l'URL, toutes les pages jusqu'au plafond
 *  (la page annonce le plafond quand il coupe). Source illisible : colonnes vides, pas de faux 0. */
export async function GET(req: Request) {
  const gate = await adminGate(req);
  if ("denied" in gate) return gate.denied;
  const sp = Object.fromEntries(new URL(req.url).searchParams);
  const facts = await readAdminFacts();
  const { all } = selectAccounts(accountRows(facts), parseAccountQuery(sp));
  const day = new Date(facts.now).toISOString().slice(0, 10);
  return new Response(accountsCsv(all.slice(0, ACCOUNTS_EXPORT_MAX), accountsDown(facts.unreadable)), {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="cortex-comptes-${day}.csv"`,
      "cache-control": "no-store, private",
      "x-content-type-options": "nosniff",
    },
  });
}

// Toute autre méthode : 404 comme une adresse inconnue (lib/admin/guard).
export const POST = adminNoSuchMethod;
export const PUT = adminNoSuchMethod;
export const PATCH = adminNoSuchMethod;
export const DELETE = adminNoSuchMethod;
export const OPTIONS = adminNoSuchMethod;
