// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
import { ArrowDown, ArrowUp, Bot, Download, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { FigureStrip } from "@/components/admin/Panel";
import { RefreshButton } from "@/components/admin/RefreshButton";
import { SourceTip } from "@/components/admin/SourceTip";
import { ACCOUNT_FLAG_TEST, ACCOUNT_FLAGS, ACCOUNTS_EXPORT_MAX, accountQueryString, accountRows, accountsDown, ACCOUNTS_PAGE, parseAccountQuery, selectAccounts, type AccountFlag, type AccountSort } from "@/lib/admin/accounts";
import { PLAN_BUCKETS } from "@/lib/admin/economics";
import { readAdminFacts } from "@/lib/admin/facts";
import { BUCKET_LABELS } from "@/lib/admin/labels";
import { adminTitle } from "@/lib/admin/nav";
import { requireAdminPage } from "@/lib/admin/page-gate";
import { f } from "@/lib/admin/present";
import { cn } from "@/lib/ux/cn";
import { accountHref, money, signed, Unreadable } from "../revenus/sections";
import { AccountsFilters } from "./AccountsFilters";

export const dynamic = "force-dynamic";
export const metadata = { title: adminTitle("/admin/comptes") };

type Params = Record<string, string | string[] | undefined>;
const DAY = 86_400_000;
const SRC = "Postgres : users, gen_events, llm_usage, stripe_payments, oauth_grants";
const FLAG_LABEL: Record<AccountFlag, string> = { losing: "En perte", paying: "Payants", mcp: "Assistant", internal: "Internes" };
const SORT_LABEL: Record<AccountSort, string> = { createdAt: "date d'inscription", lastActiveAt: "dernière trace", email: "e-mail", generations: "générations", collected: "encaissé", cost: "coût IA", margin: "marge" };
/** D'où vient chaque colonne chiffrée. */
const COLUMN_SOURCE: Partial<Record<AccountSort, string>> = {
  lastActiveAt: "Postgres : la plus récente des traces du compte (génération, appel au modèle, session ouverte, connexion).",
  generations: "Postgres (gen_events) : générations lancées depuis l'inscription, web et assistant, aides exclues.",
  collected: "Stripe, recopié dans Postgres (stripe_payments) : encaissé net depuis l'inscription, packs et abonnements, remboursements déduits.",
  cost: "Postgres (llm_usage) : coût des appels au modèle depuis l'inscription, jobs échoués compris.",
  margin: "Encaissé net moins coût IA, depuis l'inscription. Vide pour les comptes internes.",
};


export default async function ComptesPage({ searchParams }: { searchParams: Promise<Params> }) {
  await requireAdminPage();
  const params = await searchParams;
  const facts = await readAdminFacts();
  const q = parseAccountQuery(params);
  const rows = accountRows(facts);
  const view = selectAccounts(rows, q);
  const clients = rows.filter((r) => !r.internal);
  const active30 = clients.filter((r) => r.lastActiveAt !== null && facts.now - r.lastActiveAt <= 30 * DAY).length;
  const paying = clients.filter((r) => r.collectedUsd > 0).length;
  const losing = rows.filter((r) => r.losing).length;
  const down = accountsDown(facts.unreadable);
  const moneyDown = down.money;
  const csv = accountQueryString(q);
  const exported = Math.min(view.total, ACCOUNTS_EXPORT_MAX);
  const from = view.total === 0 ? 0 : (view.page - 1) * ACCOUNTS_PAGE + 1;
  const to = Math.min(view.total, view.page * ACCOUNTS_PAGE);

  const sortHead = (key: AccountSort, label: string, align: "left" | "right" = "left", firstDir: "asc" | "desc" = "desc") => {
    const on = q.sort === key;
    const dir = on ? (q.dir === "desc" ? "asc" : "desc") : firstDir;
    const href = `/admin/comptes?${accountQueryString(q, { sort: key, dir })}`.replace(/\?$/, "");
    const Icon = q.dir === "asc" ? ArrowUp : ArrowDown;
    return (
      <th scope="col" aria-sort={on ? (q.dir === "asc" ? "ascending" : "descending") : "none"} className={cn("pb-2 font-normal", align === "right" && "text-right")}>
        <span className={cn("inline-flex items-center gap-1", align === "right" && "flex-row-reverse")}>
          <Link href={href} scroll={false} className={cn("admin-link inline-flex items-center gap-1", on ? "text-ink-1" : "text-ink-3")}>
            {label}
            {on && <Icon className="size-3" aria-hidden="true" />}
          </Link>
          {COLUMN_SOURCE[key] && <SourceTip text={COLUMN_SOURCE[key]!} label={`Source : ${label}`} />}
        </span>
      </th>
    );
  };
  // Un zéro s'efface : l'œil va aux comptes qui ont généré, payé ou coûté.
  const zero = (v: number) => (v === 0 ? "text-ink-4" : "text-ink-2");
  const ago = (t: number | null) => {
    if (t === null) return "—";
    const d = Math.floor((facts.now - t) / DAY);
    return d <= 0 ? "aujourd'hui" : d === 1 ? "hier" : d < 60 ? `il y a ${d} j` : f.date(t, "short");
  };

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink-1">Comptes</h1>
          <p className="mt-1 flex items-center gap-2 text-[0.8rem] text-ink-3">
            Calculé à {f.time(facts.generatedAt)} depuis Postgres · encaissé et coût depuis l&apos;inscription
            <RefreshButton />
          </p>
        </div>
        {view.total > 0 && (
          <a
            href={`/api/admin/accounts/export${csv ? `?${csv}` : ""}`}
            download
            className="inline-flex h-9 items-center gap-1.5 rounded-full border border-line px-3.5 text-[0.8rem] text-ink-2 transition-[color,border-color,transform] duration-150 hover:border-line-strong hover:text-ink-1 active:scale-[0.97]"
          >
            <Download className="size-3.5" aria-hidden="true" />
            {view.total > ACCOUNTS_EXPORT_MAX
              ? `Exporter les ${f.number(exported, 0)} premiers comptes (sur ${f.number(view.total, 0)}) en CSV`
              : `Exporter ${f.number(view.total, 0)} compte${view.total > 1 ? "s" : ""} en CSV`}
          </a>
        )}
      </header>

      <FigureStrip
        label="Comptes clients"
        figures={[
          { key: "clients", label: "Comptes clients", value: f.number(clients.length, 0), detail: `${rows.length - clients.length} interne${rows.length - clients.length > 1 ? "s" : ""} à part`, source: `${SRC}. Tous les comptes inscrits, sauf le propriétaire, les personas de test et le relecteur (comptes internes).` },
          { key: "active", label: "Actifs sur 30 jours", value: f.number(active30, 0), detail: clients.length ? `${f.number((active30 / clients.length) * 100, 0)} % des clients` : "aucun client", source: `${SRC}. Comptes clients avec une trace dans les 30 derniers jours : génération, appel au modèle, session ouverte ou connexion.` },
          { key: "paying", label: "Ont payé", value: moneyDown ? "—" : f.number(paying, 0), detail: "encaissé net positif", muted: moneyDown, source: `${SRC}. Comptes clients dont l'encaissé net depuis l'inscription est positif (packs et abonnements, remboursements déduits).` },
          { key: "mcp", label: "Via un assistant", value: down.grants ? "—" : f.number(clients.filter((r) => r.mcp).length, 0), detail: "connecteur autorisé", muted: down.grants, source: `${SRC}. Comptes clients qui ont autorisé au moins un assistant (Claude, ChatGPT…) par le connecteur.` },
          { key: "losing", label: "En perte", value: moneyDown ? "—" : f.number(losing, 0), detail: losing ? "coûtent plus qu'ils n'ont payé" : "aucun", muted: moneyDown || losing === 0, source: `${SRC}. A payé et coûte plus en appels au modèle que son encaissé net. La règle : un compte reste en bénéfice. Un gratuit n'est jamais « en perte » : son coût relève du plafond de l'offre gratuite.` },
        ]}
      />

      <section aria-labelledby="table-comptes" className="flex flex-col gap-3">
        <h2 id="table-comptes" className="sr-only">Table des comptes</h2>
        <AccountsFilters
          plans={PLAN_BUCKETS.map((p) => ({ value: p, label: BUCKET_LABELS[p], count: rows.filter((r) => r.plan === p).length }))}
          flags={ACCOUNT_FLAGS.map((k) => ({ value: k, label: FLAG_LABEL[k], count: rows.filter(ACCOUNT_FLAG_TEST[k]).length }))}
        />
        {(q.from || q.to) && (
          <p className="flex flex-wrap items-center gap-2 text-[0.78rem] text-ink-3">
            <span className="rounded-full border border-accent/60 bg-accent/10 px-3 py-1 text-ink-1">
              Inscrits {q.from ? `du ${f.date(q.from, "short")}` : ""} {q.to ? `au ${f.date(q.to, "short")}` : ""}
            </span>
            <span>comptes clients à la date d&apos;inscription réelle, comme la rétention</span>
            <Link href={`/admin/comptes?${accountQueryString({ ...q, from: null, to: null })}`.replace(/\?$/, "")} className="admin-link text-ink-3">Retirer la cohorte</Link>
          </p>
        )}

        {down.partial.length > 0 && !down.users && (
          <p className="flex items-center gap-2 text-[0.78rem] text-warning">
            <TriangleAlert className="size-3.5 shrink-0" aria-hidden="true" />
            Lecture impossible : {down.partial.join(", ")}. Les colonnes qui en dépendent sont en « — » ou partielles.
          </p>
        )}
        {down.users ? (
          <div className="rounded-lg border border-line"><Unreadable source="comptes" /></div>
        ) : view.total === 0 ? (
          <div className="rounded-lg border border-line py-12 text-center">
            <p className="text-[0.9rem] text-ink-2">{rows.length === 0 ? "Aucun compte inscrit." : "Aucun compte ne correspond."}</p>
            {rows.length > 0 && <Link href="/admin/comptes" className="admin-link mt-2 inline-block text-[0.8rem] text-ink-3">Effacer les filtres</Link>}
          </div>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-line">
            <table className="w-full min-w-[56rem] text-[0.8rem] [&_td]:whitespace-nowrap">
              <caption className="sr-only">
                Comptes {from} à {to} sur {view.total}, triés par {SORT_LABEL[q.sort]}, {q.dir === "asc" ? "croissant" : "décroissant"}
              </caption>
              <thead className="border-b border-line bg-surface-1 text-left [&_th]:px-3 [&_th]:pt-2.5">
                <tr>
                  {sortHead("email", "Compte", "left", "asc")}
                  <th scope="col" className="pb-2 font-normal text-ink-3">Formule</th>
                  {sortHead("createdAt", "Inscrit")}
                  {sortHead("lastActiveAt", "Dernière trace")}
                  {sortHead("generations", "Générations", "right")}
                  {sortHead("collected", "Encaissé", "right")}
                  {sortHead("cost", "Coût IA", "right")}
                  {sortHead("margin", "Marge", "right", "asc")}
                </tr>
              </thead>
              <tbody className="divide-y divide-line [&_td]:px-3 [&_th]:px-3">
                {view.rows.map((r) => (
                  <tr key={r.id} className="transition-colors duration-100 hover:bg-surface-1/60">
                    <th scope="row" className="max-w-[20rem] py-2 text-left font-normal">
                      <span className="flex min-w-0 items-center gap-1.5">
                        {r.losing && <TriangleAlert className="size-3.5 shrink-0 text-danger-hi" aria-label="en perte" />}
                        <Link href={accountHref(r.id)} className="admin-link min-w-0 truncate text-ink-1" title={r.email ?? r.id}>{r.email ?? r.id}</Link>
                        {r.mcp && <Bot className="size-3.5 shrink-0 text-ink-4" aria-label="assistant connecté" />}
                        {r.internal && <span className="shrink-0 rounded border border-line px-1 text-[0.68rem] text-ink-3">{r.owner ? "propriétaire" : "interne"}</span>}
                      </span>
                    </th>
                    <td className="py-2 text-ink-3">{BUCKET_LABELS[r.plan]}</td>
                    <td className="py-2 text-ink-3" title={r.createdAt === null ? undefined : f.date(r.createdAt, "weekday")}>
                      {r.createdAt === null ? "—" : `${f.date(r.createdAt, "short")}${r.createdEstimated ? " ≈" : ""}`}
                    </td>
                    <td className="py-2 text-ink-3" title={r.lastActiveAt === null ? "aucune trace" : f.date(r.lastActiveAt, "weekday")}>{ago(r.lastActiveAt)}</td>
                    <td className={cn("py-2 text-right font-data", zero(r.generations))}>{down.generations ? "—" : f.number(r.generations, 0)}</td>
                    <td className={cn("py-2 text-right font-data", zero(r.collectedUsd))}>{moneyDown ? "—" : money(r.collectedUsd)}</td>
                    <td className={cn("py-2 text-right font-data", zero(r.costUsd))}>{moneyDown ? "—" : money(r.costUsd)}</td>
                    <td className={cn("py-2 text-right font-data", r.marginUsd === null || r.marginUsd === 0 ? "text-ink-4" : r.losing ? "text-danger-hi" : "text-ink-1")}>
                      {r.marginUsd === null || moneyDown ? "—" : signed(r.marginUsd)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {view.total > 0 && (
          <nav aria-label="Pages de la table" className="flex items-center justify-between text-[0.78rem] text-ink-3">
            <span>{from}–{to} sur {f.number(view.total, 0)}{view.total < rows.length ? ` (filtrés parmi ${rows.length})` : ""}</span>
            {view.pages > 1 && (
              <span className="flex items-center gap-3">
                {view.page > 1 ? <Link href={`/admin/comptes?${accountQueryString(q, { page: view.page - 1 })}`} className="admin-link text-ink-2">Précédente</Link> : <span className="text-ink-4">Précédente</span>}
                <span className="font-data">{view.page} / {view.pages}</span>
                {view.page < view.pages ? <Link href={`/admin/comptes?${accountQueryString(q, { page: view.page + 1 })}`} className="admin-link text-ink-2">Suivante</Link> : <span className="text-ink-4">Suivante</span>}
              </span>
            )}
          </nav>
        )}
      </section>
    </div>
  );
}
