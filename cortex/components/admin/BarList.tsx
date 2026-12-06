// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
import Link from "next/link";
import { cn } from "@/lib/ux/cn";

/** `code` : libellé technique (code d'erreur), en chasse fixe comme dans le fil d'activité. */
export type BarRow = { key: string; label: string; n: number; text: string; detail?: string; href?: string; code?: boolean };

/** Liste classée à barres fines (sources, pays, méthodes) : libellé, valeur, barre relative au plus grand. */
export function BarList({ rows, label, empty, limit = 8 }: { rows: BarRow[]; label: string; empty: string; limit?: number }) {
  if (!rows.length) return <p className="py-6 text-center text-[0.85rem] text-ink-3">{empty}</p>;
  const shown = rows.slice(0, limit);
  const rest = rows.slice(limit);
  const max = Math.max(...rows.map((r) => r.n), 1);
  return (
    <ul aria-label={label} className="flex flex-col gap-2.5 text-[0.8rem]">
      {shown.map((r) => (
        <li key={r.key} className="flex flex-col gap-1">
          <span className="flex items-baseline justify-between gap-3">
            {r.href ? (
              <Link href={r.href} className="admin-link max-w-[65%] shrink-0 truncate text-ink-2">{r.label}</Link>
            ) : (
              <span className={cn("max-w-[65%] shrink-0 truncate text-ink-2", r.code && "font-mono text-[0.75rem]")} title={r.label}>{r.label}</span>
            )}
            {/* Le libellé passe d'abord : sur un écran étroit, c'est le détail qui se coupe. */}
            <span className="flex min-w-0 items-baseline justify-end font-data text-ink-1">
              <span className="shrink-0">{r.text}</span>
              {r.detail && <span className="ml-1.5 min-w-0 truncate text-ink-4" title={r.detail}>{r.detail}</span>}
            </span>
          </span>
          <span aria-hidden="true" className="h-1.5 rounded-full bg-surface-2">
            <span className="block h-full rounded-full bg-accent/75" style={{ width: `${Math.max(1.5, (r.n / max) * 100)}%` }} />
          </span>
        </li>
      ))}
      {rest.length > 0 && (
        <li className="text-[0.72rem] text-ink-4">
          {rest.length} autre{rest.length > 1 ? "s" : ""} : {rest.reduce((s, r) => s + r.n, 0)} au total
        </li>
      )}
    </ul>
  );
}
