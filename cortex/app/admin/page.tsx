// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { ExternalLink, TriangleAlert } from "lucide-react";
import { adminViewer } from "@/lib/admin/access";
import { adminLinks } from "@/lib/admin/links";
import { readAdminDashboard, type AdminDashboard } from "@/lib/admin/snapshot";
import { fmt } from "@/lib/i18n/format";
import { cn } from "@/lib/ux/cn";
import { SignupBars } from "./SignupBars";
import { UsersTable } from "./UsersTable";

export const dynamic = "force-dynamic";
export const metadata = { title: "Console", robots: { index: false, follow: false } };

const f = fmt("fr");
const pct = (x: number | null, digits = 0) => (x === null ? "—" : `${f.number(x * 100, digits)} %`);
const usd = (x: number) => `${f.number(x, 2)} $`;
const KIND_LABELS: Record<string, string> = {
  exam: "Examen écrit", qcm: "QCM", exercise: "Exercice", "lab-exercise": "Exercice de TP", series: "Série", drill: "Entraînement",
  check: "Correction", prepare: "Préparation", figure: "Figure",
};
const kindLabel = (k: string) => (k.startsWith("aide:") ? `Aide (${KIND_LABELS[k.slice(5)] ?? k.slice(5)})` : KIND_LABELS[k] ?? k);
const METHOD_LABELS = { google: "Google", email: "Lien e-mail", review: "Relecteur", e2e: "Persona E2E", unknown: "Autre" } as const;

export default async function AdminPage() {
  // Utilisateur posé par proxy.ts (en-tête interne, retiré des requêtes entrantes) ; sans auth : « owner ».
  const user = (await headers()).get("x-cortex-user") ?? "owner";
  if (!(await adminViewer(user))) notFound();
  const data = await readAdminDashboard();
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-10 pb-16">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink-1">Console</h1>
          <p className="mt-1 text-[0.85rem] text-ink-3">
            Calculée à {f.time(data.generatedAt)} depuis la base et Stripe. Hors propriétaire pour les taux.
          </p>
        </div>
        <nav aria-label="Outils" className="flex flex-wrap gap-2">
          {adminLinks().map((l) => (
            <a key={l.key} href={l.href} target="_blank" rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-md border border-line px-3 py-1.5 text-[0.8rem] text-ink-2 transition-colors duration-150 hover:border-line-strong hover:text-ink-1">
              {l.label}
              <ExternalLink className="size-3.5" strokeWidth={2} aria-hidden="true" />
            </a>
          ))}
        </nav>
      </header>

      <Alerts data={data} />

      <Section title="Croissance" hint={data.growth.estimatedDates ? `${data.growth.estimatedDates} date(s) d'inscription estimée(s) par la première trace (comptes d'avant le suivi).` : undefined}>
        <Figures items={[
          ["Inscrits", f.number(data.growth.total)],
          ["24 h", f.number(data.growth.last24h)],
          ["7 jours", f.number(data.growth.last7d)],
          ["30 jours", f.number(data.growth.last30d)],
          ["Assistant connecté (MCP)", `${f.number(data.growth.mcp)}`],
        ]} />
        <div className="mt-6 grid gap-8 lg:grid-cols-[1fr_16rem]">
          <SignupBars daily={data.growth.daily} />
          <dl className="divide-y divide-line text-[0.85rem]">
            {(Object.keys(METHOD_LABELS) as Array<keyof typeof METHOD_LABELS>).filter((m) => data.growth.methods[m] > 0).map((m) => (
              <Row key={m} label={METHOD_LABELS[m]} value={f.number(data.growth.methods[m])} />
            ))}
          </dl>
        </div>
      </Section>

      <Section title="Activation" hint={`Parmi ${f.number(data.activation.base)} compte(s) hors propriétaire.`}>
        <Figures items={[
          ["Ont créé un cours", pct(data.activation.course)],
          ["Ont importé une source", pct(data.activation.source)],
          ["Ont lancé un examen ou QCM", pct(data.activation.mockExam)],
          ["Délai médian jusqu'à la 1re action", data.activation.medianHoursToFirstAction === null ? "—" : hours(data.activation.medianHoursToFirstAction)],
        ]} />
      </Section>

      <Section title="Rétention" hint="Actif : une action enregistrée (connexion, cours, import, génération, appel au modèle).">
        <Figures items={[["Actifs 24 h", f.number(data.retention.dau)], ["Actifs 7 jours", f.number(data.retention.wau)], ["Actifs 30 jours", f.number(data.retention.mau)]]} />
        <Cohorts data={data} />
      </Section>

      <Section title="Revenus" hint={data.revenue.stripe ? "Montants nets (TVA, frais, remboursements déduits), convertis en dollars comme le budget IA." : "Stripe injoignable ou clé absente : MRR sans prix."}>
        <Figures items={[
          ["MRR", data.revenue.mrr.currency ? f.price(data.revenue.mrr.amount, data.revenue.mrr.currency) : "—"],
          ["Pro mensuel / annuel", `${f.number(data.revenue.mrr.monthly)} / ${f.number(data.revenue.mrr.yearly)}`],
          ["Encaissé ce mois", usd(data.revenue.monthNetUsd)],
          ["Encaissé total", usd(data.revenue.totalNetUsd)],
          ["Packs ce mois / total", `${f.number(data.revenue.packsMonth)} / ${f.number(data.revenue.packsTotal)}`],
          ["Désabonnement 30 j", pct(data.revenue.churn.rate, 1)],
          ["Inscrit → payant", `${pct(data.revenue.conversion, 1)} (${f.number(data.revenue.payers)})`],
        ]} />
        {data.revenue.mrr.missingPrice && <p className="mt-3 text-[0.8rem] text-warning">Prix d’une formule introuvable dans Stripe : compté 0 dans le MRR.</p>}
      </Section>

      <Section title="Coûts IA" hint="Coût réel du modèle (llm_usage), propriétaire compris pour le plafond.">
        <Figures items={[
          ["Dépense du mois", usd(data.costs.monthUsd)],
          ["Plafond (SPEND_CAP_USD)", data.costs.capUsd === null ? "aucun" : usd(data.costs.capUsd)],
          ["Coût moyen par compte actif ce mois", data.costs.perActiveUserUsd === null ? "—" : usd(data.costs.perActiveUserUsd)],
          ["Comptes en perte", `${f.number(data.costs.lossAccounts)} dont ${f.number(data.costs.payingLossAccounts)} payant(s)`],
        ]} />
        {data.costs.capShare !== null && <CapMeter share={data.costs.capShare} />}
      </Section>

      <Section title="Usage" hint="30 derniers jours. Canal connu pour les lancements comptés depuis le suivi du canal.">
        <Figures items={[
          ["Part lancée depuis un assistant", pct(data.usage.mcpShare)],
          ["Jobs de génération terminés", f.number(data.usage.jobs30d)],
          ["Échoués", `${f.number(data.usage.failed30d)} (${pct(data.usage.failRate, 1)})`],
        ]} />
        {data.usage.byKind.length > 0 && (
          <table className="mt-5 w-full max-w-2xl text-[0.85rem]">
            <thead>
              <tr className="border-b border-line text-left text-[0.75rem] text-ink-3">
                <th scope="col" className="py-2 font-medium">Type</th>
                <th scope="col" className="py-2 text-right font-medium">Total</th>
                <th scope="col" className="py-2 text-right font-medium">App web</th>
                <th scope="col" className="py-2 text-right font-medium">Assistant</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line font-data">
              {data.usage.byKind.map((k) => (
                <tr key={k.kind}>
                  <td className="py-2 text-ink-1">{kindLabel(k.kind)}</td>
                  <td className="py-2 text-right text-ink-1">{f.number(k.total)}</td>
                  <td className="py-2 text-right text-ink-2">{f.number(k.web)}</td>
                  <td className="py-2 text-right text-ink-2">{f.number(k.mcp)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>

      <Section title="Comptes" hint="Encaissé net et coût du modèle depuis l'inscription ; marge = encaissé − coût.">
        <UsersTable users={data.users} />
      </Section>
    </div>
  );
}

function hours(h: number): string {
  if (h < 1) return `${f.number(h * 60, 0)} min`;
  if (h < 48) return `${f.number(h, 1)} h`;
  return `${f.number(h / 24, 1)} j`;
}

function Section({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  const id = `admin-${title.toLowerCase().normalize("NFD").replace(/[^a-z]/g, "")}`;
  return (
    <section aria-labelledby={id} className="border-t border-line pt-6">
      <h2 id={id} className="text-base font-semibold text-ink-1">{title}</h2>
      {hint && <p className="mt-0.5 max-w-3xl text-[0.8rem] text-ink-3">{hint}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

/** Rangée de chiffres : libellé discret au-dessus, valeur en chiffres tabulaires. */
function Figures({ items }: { items: Array<[string, string]> }) {
  return (
    <dl className="grid grid-cols-2 gap-x-8 gap-y-4 sm:grid-cols-3 lg:grid-cols-4">
      {items.map(([label, value]) => (
        <div key={label} className="min-w-0">
          <dt className="text-[0.75rem] leading-snug text-ink-3">{label}</dt>
          <dd className="mt-1 font-data text-xl font-semibold text-ink-1">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-2">
      <dt className="text-ink-2">{label}</dt>
      <dd className="font-data text-ink-1">{value}</dd>
    </div>
  );
}

function CapMeter({ share }: { share: number }) {
  const shown = Math.min(1, Math.max(0, share));
  const tone = share >= 1 ? "bg-danger" : share >= 0.8 ? "bg-warning" : "bg-accent";
  return (
    <div className="mt-5 max-w-xl">
      <div className="flex justify-between text-[0.75rem] text-ink-3">
        <span>Plafond du mois consommé</span>
        <span className="font-data text-ink-2">{pct(share, 1)}</span>
      </div>
      <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-surface-3" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share * 100)} aria-label="Plafond du mois consommé">
        <div className={cn("h-full rounded-full", tone)} style={{ width: `${shown * 100}%` }} />
      </div>
    </div>
  );
}

function Cohorts({ data }: { data: AdminDashboard }) {
  const rows = data.retention.cohorts.filter((c) => c.size > 0);
  if (!rows.length) return <p className="mt-5 text-[0.8rem] text-ink-3">Aucune cohorte datée sur les 8 dernières semaines.</p>;
  // Teinte unique, plus dense quand le retour est plus fort ; le chiffre reste écrit (jamais la couleur seule).
  const cell = (v: number | null) => (
    <td className="px-3 py-2 text-right">
      {v === null ? <span className="text-ink-4">—</span> : (
        <span className="inline-block min-w-14 rounded px-1.5 py-0.5 text-ink-1" style={{ background: `color-mix(in oklch, var(--color-accent) ${Math.round(8 + v * 50)}%, transparent)` }}>{pct(v)}</span>
      )}
    </td>
  );
  return (
    <div className="mt-5 overflow-x-auto">
      <table className="text-[0.85rem]">
        <caption className="mb-2 text-left text-[0.75rem] text-ink-3">Cohortes par semaine d’inscription (lundi, UTC) : part revenue agir en S+1 et S+4.</caption>
        <thead>
          <tr className="border-b border-line text-[0.75rem] text-ink-3">
            <th scope="col" className="py-2 pr-6 text-left font-medium">Semaine</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">Inscrits</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">S+1</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">S+4</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line font-data">
          {rows.map((c) => (
            <tr key={c.week}>
              <th scope="row" className="py-2 pr-6 text-left font-normal text-ink-2">{f.date(`${c.week}T00:00:00Z`, "short")}</th>
              <td className="px-3 py-2 text-right text-ink-1">{f.number(c.size)}</td>
              {cell(c.week1)}
              {cell(c.week4)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Alerts({ data }: { data: AdminDashboard }) {
  const items: string[] = [];
  if (data.costs.payingLossAccounts > 0) items.push(`${data.costs.payingLossAccounts} compte(s) payant(s) coûtent plus en IA qu'ils n'ont payé.`);
  if (data.costs.capShare !== null && data.costs.capShare >= 0.8) items.push(`Dépense IA du mois à ${pct(data.costs.capShare)} du plafond.`);
  if (data.usage.failRate !== null && data.usage.failRate >= 0.1 && data.usage.jobs30d >= 10) items.push(`Taux d'échec des générations à ${pct(data.usage.failRate, 1)} sur 30 jours.`);
  if (!items.length) return null;
  return (
    <div role="status" className="flex gap-3 rounded-lg border border-[color-mix(in_oklch,var(--color-warning)_40%,transparent)] bg-[color-mix(in_oklch,var(--color-warning)_8%,transparent)] px-4 py-3 text-[0.85rem] text-ink-1">
      <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" strokeWidth={2.25} aria-hidden="true" />
      <ul className="flex flex-col gap-1">{items.map((t) => <li key={t}>{t}</li>)}</ul>
    </div>
  );
}
