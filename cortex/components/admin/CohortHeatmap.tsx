// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
import Link from "next/link";
import type { CohortCell } from "@/lib/admin/retention";
import { f } from "@/lib/admin/present";
import { cn } from "@/lib/ux/cn";

export type HeatRow = { key: string; label: string; href?: string; size: number; cells: CohortCell[] };

/**
 * Cohortes en carte de chaleur : une teinte (l'accent), plus dense quand la part d'actifs monte ;
 * chaque case porte son pourcentage (lisible sans la couleur) et le détail au survol. Case vide =
 * fenêtre pas encore close, jamais un 0.
 */
export function CohortHeatmap({ rows, prefix, caption, unit }: { rows: HeatRow[]; prefix: "S" | "M"; caption: string; unit: string }) {
  const cols = rows[0]?.cells.length ?? 0;
  return (
    <div className="-mx-1 overflow-x-auto px-1">
      {/* Disposition fixe : toutes les colonnes S+k de même largeur, qu'elles soient remplies ou non. */}
      <table className="w-full min-w-[44rem] table-fixed border-separate border-spacing-[2px] text-[0.72rem]">
        <caption className="sr-only">{caption}</caption>
        <colgroup>
          <col className="w-36" />
          <col className="w-16" />
          {Array.from({ length: cols }, (_, k) => <col key={k} />)}
        </colgroup>
        <thead className="text-ink-3">
          <tr>
            <th scope="col" className="py-1 pr-2 text-left font-medium">Cohorte</th>
            <th scope="col" className="py-1 pr-2 text-right font-medium">Inscrits</th>
            {Array.from({ length: cols }, (_, k) => (
              <th key={k} scope="col" className="py-1 text-center font-data font-medium">{prefix}+{k}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              <th scope="row" className="py-1 pr-2 text-left font-normal whitespace-nowrap text-ink-2">
                {r.href && r.size > 0 ? <Link href={r.href} className="admin-link">{r.label}</Link> : r.label}
              </th>
              <td className="py-1 pr-2 text-right font-data text-ink-2">{r.size}</td>
              {r.cells.map((c, k) => {
                if (r.size === 0) return <td key={k} aria-label="aucun inscrit" />;
                if (!c) return <td key={k} className="rounded-[3px] text-center text-ink-4" aria-label={`${prefix}+${k} : pas encore close`}><span aria-hidden="true">·</span></td>;
                const tip = `${c.active} sur ${r.size} actif${c.active > 1 ? "s" : ""} en ${prefix}+${k} (${unit} ${k + 1} après l'inscription)`;
                return (
                  <td
                    key={k}
                    title={tip}
                    aria-label={tip}
                    className={cn("h-7 rounded-[3px] text-center font-data", c.rate >= 0.45 ? "text-ink-1" : c.rate > 0 ? "text-ink-2" : "text-ink-4")}
                    style={{ background: c.rate > 0 ? `color-mix(in oklch, var(--color-accent) ${Math.round(14 + c.rate * 76)}%, transparent)` : "var(--color-surface-2)" }}
                  >
                    {f.number(c.rate * 100, 0)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
