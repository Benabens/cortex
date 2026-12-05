// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
import Link from "next/link";
import { adminHref } from "@/lib/admin/page-gate";
import { PERIOD_KEYS, type Period, type PeriodKey } from "@/lib/admin/period";
import { cn } from "@/lib/ux/cn";

const LABELS: Record<PeriodKey, string> = { "24h": "24 h", "7d": "7 j", "30d": "30 j", "90d": "90 j", all: "Tout" };
const FULL: Record<PeriodKey, string> = { "24h": "dernières 24 heures", "7d": "7 derniers jours", "30d": "30 derniers jours", "90d": "90 derniers jours", all: "depuis le début" };

type Params = Record<string, string | string[] | undefined>;

/** Période et comparaison, dans l'URL (liens partageables, retour arrière fidèle). */
export function PeriodBar({ path, params, period, range }: { path: string; params: Params; period: Period; range: string }) {
  const comparing = period.compare;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <nav aria-label="Période" className="inline-flex rounded-md border border-line bg-surface-1 p-0.5">
        {PERIOD_KEYS.map((k) => {
          const active = period.key === k;
          return (
            <Link
              key={k}
              href={adminHref(path, params, { p: k === "30d" ? null : k })}
              scroll={false}
              aria-current={active ? "true" : undefined}
              aria-label={FULL[k]}
              className={cn(
                "rounded-[7px] px-2.5 py-1 font-data text-[0.8rem] transition-colors duration-150",
                active ? "bg-surface-3 text-ink-1" : "text-ink-3 hover:text-ink-1",
              )}
            >
              {LABELS[k]}
            </Link>
          );
        })}
      </nav>
      {period.key !== "all" && (
        <Link
          href={adminHref(path, params, { cmp: comparing ? "none" : null })}
          scroll={false}
          role="switch"
          aria-checked={comparing}
          className="group inline-flex items-center gap-2 rounded-sm text-[0.8rem] text-ink-2 hover:text-ink-1"
        >
          <span aria-hidden="true" className={cn("relative h-4 w-7 rounded-full transition-colors duration-150", comparing ? "bg-accent" : "bg-surface-3")}>
            <span className={cn("absolute top-0.5 size-3 rounded-full bg-ink-1 transition-transform duration-150 ease-[var(--ease-out-quint)]", comparing ? "translate-x-3.5" : "translate-x-0.5")} />
          </span>
          Comparer à la période précédente
        </Link>
      )}
      <span className="text-[0.8rem] text-ink-4">{range}</span>
    </div>
  );
}
