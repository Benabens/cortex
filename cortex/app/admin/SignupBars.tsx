// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
"use client";

import { useState } from "react";

/**
 * Inscriptions par jour (60 jours, UTC) : une seule série, donc pas de légende — le titre la
 * nomme. Barres fines ancrées sur la ligne de base, 2 px d'écart, axe discret ; survol =
 * infobulle par jour (cible = toute la colonne, plus large que la barre). Table équivalente
 * pour les lecteurs d'écran.
 */
export function SignupBars({ daily }: { daily: Array<{ day: string; count: number }> }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...daily.map((d) => d.count));
  const peak = daily.reduce((best, d, i) => (d.count > daily[best].count ? i : best), 0);
  const label = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString("fr-CH", { day: "numeric", month: "short", timeZone: "UTC" });
  const shown = hover ?? null;
  return (
    <figure className="min-w-0">
      <figcaption className="flex items-baseline justify-between text-[0.75rem] text-ink-3">
        <span>Inscriptions par jour, 60 derniers jours</span>
        <span aria-hidden="true" className="font-data text-ink-2">
          {shown === null ? `max ${max}` : `${label(daily[shown].day)} : ${daily[shown].count}`}
        </span>
      </figcaption>
      <div className="relative mt-3 h-36" aria-hidden="true" onMouseLeave={() => setHover(null)}>
        {/* Repères : ligne de base et mi-hauteur, discrets. */}
        <div className="absolute inset-x-0 bottom-0 border-t border-line-strong" />
        <div className="absolute inset-x-0 top-1/2 border-t border-dashed border-line" />
        <div className="absolute inset-0 flex items-end gap-[2px]">
          {daily.map((d, i) => (
            <div key={d.day} className="flex h-full min-w-0 flex-1 cursor-default items-end" onMouseEnter={() => setHover(i)}>
              <div
                className={`w-full rounded-t-[4px] transition-colors duration-150 ${hover === i ? "bg-ink-1" : "bg-accent"}`}
                style={{ height: d.count ? `${Math.max(3, (d.count / max) * 100)}%` : 0 }}
              />
            </div>
          ))}
        </div>
        {daily[peak].count > 0 && hover === null && (
          <span className="absolute -top-1 font-data text-[0.7rem] text-ink-2" style={{ left: `calc(${((peak + 0.5) / daily.length) * 100}% - 0.5rem)` }}>
            {daily[peak].count}
          </span>
        )}
      </div>
      <div className="mt-1.5 flex justify-between font-data text-[0.7rem] text-ink-4" aria-hidden="true">
        <span>{label(daily[0].day)}</span>
        <span>{label(daily[daily.length - 1].day)}</span>
      </div>
      <table className="sr-only">
        <caption>Inscriptions par jour</caption>
        <tbody>
          {daily.filter((d) => d.count > 0).map((d) => (
            <tr key={d.day}><th scope="row">{label(d.day)}</th><td>{d.count}</td></tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}
