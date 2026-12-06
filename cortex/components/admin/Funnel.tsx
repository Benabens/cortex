// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
import { f } from "@/lib/admin/present";

export type FunnelRow = { key: string; label: string; n: number; prev: number | null; detail?: string };

const pct = (n: number, base: number) => (base > 0 ? `${f.number((n / base) * 100, 0)} %` : "—");

/**
 * Entonnoir en tableau : chaque étape garde son nombre, sa part de l'étape 1 et de la précédente
 * (la perte se lit sans calcul), la cohorte précédente en gris. La barre suit l'étape 1.
 * Les étapes sont emboîtées (même population, une seule source) : aucune ne dépasse la première.
 */
export function Funnel({ rows, caption, compare }: { rows: FunnelRow[]; caption: string; compare: boolean }) {
  const base = rows[0]?.n ?? 0;
  return (
    <div className="-mx-1 overflow-x-auto px-1">
      <table className="w-full text-[0.8rem] sm:min-w-[34rem]">
        <caption className="sr-only">{caption}</caption>
        <thead className="text-[0.72rem] text-ink-3">
          <tr className="border-b border-line">
            <th scope="col" className="min-w-[7.5rem] py-1.5 pr-3 text-left font-medium">Étape</th>
            <th scope="col" className="py-1.5 text-right font-medium">Comptes</th>
            <th scope="col" className="w-[38%] py-1.5 pl-4 font-medium max-sm:hidden"><span className="sr-only">Barre</span></th>
            {/* Au téléphone, en-têtes courts (le lecteur d'écran garde le texte entier) : la colonne Étape garde sa place. */}
            <th scope="col" className="py-1.5 pl-3 text-right font-medium whitespace-nowrap">
              <span aria-hidden="true" className="sm:hidden">% 1re</span><span className="max-sm:sr-only">de l’étape 1</span>
            </th>
            <th scope="col" className="py-1.5 pl-2 text-right font-medium whitespace-nowrap">
              <span aria-hidden="true" className="sm:hidden">% préc.</span><span className="max-sm:sr-only">de la précédente</span>
            </th>
            {compare && <th scope="col" className="py-1.5 pl-3 text-right font-medium max-sm:hidden">avant</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.key} className="border-b border-line/60 last:border-0">
              <th scope="row" className="py-2 pr-3 text-left font-normal">
                <span className="block text-ink-1">{r.label}</span>
                {r.detail && <span className="text-[0.7rem] text-ink-4">{r.detail}</span>}
              </th>
              <td className="py-2 text-right font-data text-ink-1">
                {f.number(r.n, 0)}
                {/* Au téléphone, la cohorte précédente passe sous le nombre : une colonne de moins, rien de perdu. */}
                {compare && <span className="block text-[0.7rem] whitespace-nowrap text-ink-4 sm:hidden">{r.prev === null ? "—" : f.number(r.prev, 0)} avant</span>}
              </td>
              <td className="py-2 pl-4 max-sm:hidden" aria-hidden="true">
                <span className="block h-2 rounded-full bg-surface-2">
                  <span className="block h-full rounded-full bg-accent" style={{ width: `${base > 0 ? Math.min(100, Math.max(1, (r.n / base) * 100)) : 0}%` }} />
                </span>
              </td>
              <td className="py-2 pl-3 text-right font-data whitespace-nowrap text-ink-2">{i === 0 ? "" : pct(r.n, base)}</td>
              <td className="py-2 pl-2 text-right font-data whitespace-nowrap text-ink-2">{i === 0 ? "" : pct(r.n, rows[i - 1].n)}</td>
              {compare && <td className="py-2 pl-3 text-right font-data text-ink-4 max-sm:hidden">{r.prev === null ? "—" : f.number(r.prev, 0)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
