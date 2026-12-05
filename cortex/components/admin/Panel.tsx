// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
import { SourceTip } from "./SourceTip";
import { cn } from "@/lib/ux/cn";

/** Panneau de la console : titre (et sa source), action à droite, contenu. Pas de carte dans une carte. */
export function Panel({ id, title, source, aside, className, children }: {
  id: string; title: string; source?: string; aside?: React.ReactNode; className?: string; children: React.ReactNode;
}) {
  return (
    <section aria-labelledby={id} className={cn("min-w-0 rounded-md border border-line bg-surface-1 px-5 pt-4 pb-5", className)}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <div className="flex items-center gap-1.5">
          <h2 id={id} className="text-[0.9rem] font-semibold text-ink-1">{title}</h2>
          {source && <SourceTip text={source} label={`Source : ${title}`} />}
        </div>
        {aside}
      </div>
      {children}
    </section>
  );
}

export type Figure = { key: string; label: string; value: string; detail?: string; source: string; muted?: boolean };

/** Rangée de chiffres sans graphique (abonnements, plafond…) : séparés par des filets, pas des cartes. */
export function FigureStrip({ label, figures }: { label: string; figures: Figure[] }) {
  return (
    <dl aria-label={label} className="grid grid-cols-2 gap-px overflow-hidden rounded-md border border-line bg-line sm:grid-cols-3 xl:grid-cols-6">
      {figures.map((x) => (
        <div key={x.key} className="flex min-w-0 flex-col gap-1 bg-surface-1 px-4 pt-3.5 pb-3">
          <dt className="flex items-center gap-1.5 text-[0.8rem] text-ink-2">
            {x.label}
            <SourceTip text={x.source} label={`Source : ${x.label}`} />
          </dt>
          <dd className={cn("font-data text-[1.45rem] leading-tight font-semibold tracking-tight", x.muted ? "text-ink-3" : "text-ink-1")}>{x.value}</dd>
          {x.detail && <dd className="truncate text-[0.72rem] text-ink-4" title={x.detail}>{x.detail}</dd>}
        </div>
      ))}
    </dl>
  );
}
