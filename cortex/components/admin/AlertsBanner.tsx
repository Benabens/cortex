// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
import Link from "next/link";
import { Info, OctagonAlert, TriangleAlert } from "lucide-react";
import type { Alert } from "@/lib/admin/alerts";
import { counted, f, formatValue, isPlural } from "@/lib/admin/present";
import { cn } from "@/lib/ux/cn";

type Line = { text: string; href?: string; external?: boolean };

function line(a: Alert, emails: Map<string, string | null>, spend: { monthUsd: number; capUsd: number | null }, stripeHref: string): Line {
  const n = (x?: number) => f.number(x ?? 0, 0);
  const who = (a.users ?? []).slice(0, 3).map((id) => emails.get(id) ?? id).join(", ");
  const others = (a.users?.length ?? 0) - 3;
  const more = others > 0 ? ` et ${counted(others, "autre", "autres")}` : "";
  const many = isPlural(a.count ?? 0); // accord des verbes, même seuil que counted()
  switch (a.key) {
    case "sources_unreadable":
      return { text: `Lecture impossible : ${(a.sources ?? []).join(", ")}. Les chiffres qui en dépendent sont incomplets (détail dans les journaux, admin.read_failed).` };
    case "paying_loss":
      return { text: `${counted(a.count ?? 0, "compte", "comptes")} qui ${many ? "ont payé ont" : "a payé a"} coûté plus en IA que ${many ? "leur" : "son"} encaissé net : ${who}${more}.`, href: "/admin/comptes" };
    case "cap":
      return { text: `Dépense IA du mois à ${formatValue("rate", a.value ?? 0)} du plafond (${formatValue("money", spend.monthUsd)} sur ${formatValue("money", spend.capUsd)}).`, href: "/admin/revenus" };
    case "fail_rate":
      return { text: `${counted(a.count ?? 0, "génération", "générations")} en échec sur ${n(a.base)} en 24 h (${formatValue("rate", a.value ?? 0)}).`, href: "/admin/sante" };
    case "stuck":
      return { text: `${counted(a.count ?? 0, "job", "jobs")} en cours sans signe de vie depuis plus d’une heure.`, href: "/admin/sante" };
    case "stripe_prices":
      return { text: "Clé Stripe posée mais aucun prix lu : l’intervalle des factures (mois ou année) vient de la formule actuelle du compte, à défaut du mois.", href: stripeHref, external: true };
    case "fx_default":
      return { text: `FX_USD_JSON absent : ${counted(a.count ?? 0, "paiement", "paiements")} hors dollars ${many ? "convertis" : "converti"} au pair (1 € = 1 $) dans les revenus et la marge.` };
    case "jobs_unreadable":
      return { text: `Jobs illisibles dans ${counted(a.count ?? 0, "cours", "cours")} sur ${n(a.base)} : volumes et échecs sous-estimés.` };
  }
}

const ICON = { critical: OctagonAlert, warning: TriangleAlert, info: Info } as const;
const TONE = { critical: "text-danger-hi", warning: "text-warning", info: "text-info" } as const;

/** Ce qui demande d'agir maintenant (lib/admin/alerts), le plus grave d'abord. Rien à signaler : rien d'affiché. */
export function AlertsBanner({ alerts, emails, spend, stripeHref }: {
  alerts: Alert[]; emails: Map<string, string | null>; spend: { monthUsd: number; capUsd: number | null }; stripeHref: string;
}) {
  if (!alerts.length) return null;
  const worst = alerts[0].severity;
  return (
    <section
      aria-label="Alertes"
      className={cn(
        "rounded-md border px-4 py-3",
        worst === "critical" ? "border-[color-mix(in_oklch,var(--color-danger)_45%,transparent)] bg-[color-mix(in_oklch,var(--color-danger)_8%,transparent)]"
          : worst === "warning" ? "border-[color-mix(in_oklch,var(--color-warning)_40%,transparent)] bg-[color-mix(in_oklch,var(--color-warning)_7%,transparent)]"
          : "border-line bg-surface-1",
      )}
    >
      <ul className="flex flex-col gap-1.5">
        {alerts.map((a) => {
          const Icon = ICON[a.severity];
          const l = line(a, emails, spend, stripeHref);
          return (
            <li key={a.key} className="flex items-start gap-2.5 text-[0.85rem] text-ink-1">
              <Icon className={cn("mt-0.5 size-4 shrink-0", TONE[a.severity])} strokeWidth={2.25} aria-label={a.severity === "critical" ? "Critique" : a.severity === "warning" ? "Attention" : "Information"} />
              <span className="min-w-0 flex-1">{l.text}</span>
              {l.href && (l.external ? (
                <a href={l.href} target="_blank" rel="noopener noreferrer" className="shrink-0 text-[0.8rem] text-ink-2 underline decoration-underline underline-offset-4 hover:text-ink-1 hover:decoration-underline-hover">Ouvrir</a>
              ) : (
                <Link href={l.href} className="shrink-0 text-[0.8rem] text-ink-2 underline decoration-underline underline-offset-4 hover:text-ink-1 hover:decoration-underline-hover">Voir</Link>
              ))}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
