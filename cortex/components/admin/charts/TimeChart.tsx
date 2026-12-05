// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
"use client";

import { useEffect, useId, useRef, useState } from "react";
import { cn } from "@/lib/ux/cn";

export type ChartPoint = {
  short: string;
  full: string;
  v: number | null;
  vText: string;
  p: number | null;
  pText: string | null;
  pFull: string | null;
};

type Props = {
  title: string;
  points: ChartPoint[];
  ticks: Array<{ v: number; text: string }>;
  /** Courbe pour un stock ou un taux ; barres pour un flux compté par tranche (inscrits, encaissé…). */
  mode: "line" | "bar";
  compare: boolean;
  /** La dernière tranche n'est pas finie : pointillés (courbe) ou barre atténuée, marquée « en cours ». */
  partialLast: boolean;
  seriesLabel: string;
  prevLabel: string;
  height?: number;
};

const M = { top: 12, right: 16, bottom: 28, left: 64 };

/** Barre ancrée à zéro, coins arrondis (4 px) du seul côté de la valeur. */
function barPath(cx: number, y0: number, y1: number, bw: number): string {
  const hgt = Math.abs(y1 - y0);
  if (hgt < 0.5) return "";
  const r = Math.min(4, bw / 2, hgt);
  const l = cx - bw / 2;
  const rr = cx + bw / 2;
  if (y1 < y0) return `M${l},${y0}V${y1 + r}Q${l},${y1} ${l + r},${y1}H${rr - r}Q${rr},${y1} ${rr},${y1 + r}V${y0}Z`;
  return `M${l},${y0}V${y1 - r}Q${l},${y1} ${l + r},${y1}H${rr - r}Q${rr},${y1} ${rr},${y1 - r}V${y0}Z`;
}

/**
 * Graphique principal du cockpit : période en cours (accent) face à la précédente (gris : tirets en
 * courbe, trait fantôme en barres). Réticule et bulle au survol ET au clavier (flèches, Début, Fin,
 * Échap) ; tableau des valeurs dessous. Les chaînes arrivent formatées du serveur.
 */
export function TimeChart({ title, points, ticks, mode, compare, partialLast, seriesLabel, prevLabel, height = 280 }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [idx, setIdx] = useState<number | null>(null);
  const uid = useId();
  const tableId = `${uid}-table`;

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.round(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const n = points.length;
  const lo = ticks[0]?.v ?? 0;
  const hi = ticks.at(-1)?.v ?? 1;
  const w = Math.max(0, width - M.left - M.right);
  const h = height - M.top - M.bottom;
  const bars = mode === "bar";
  const step = n ? w / (bars ? n : Math.max(1, n - 1)) : w;
  const x = (i: number) => (bars ? M.left + step * (i + 0.5) : M.left + (n <= 1 ? w / 2 : i * step));
  const y = (v: number) => M.top + h - ((v - lo) / (hi - lo || 1)) * h;
  const y0 = y(Math.min(Math.max(0, lo), hi));
  const bw = Math.min(24, Math.max(1, step >= 4 ? Math.min(step - 2, step * 0.72) : step * 0.8));

  const path = (get: (p: ChartPoint) => number | null, from = 0, to = n - 1) => {
    let d = "";
    let pen = false;
    for (let i = from; i <= to; i++) {
      const v = get(points[i]);
      if (v === null) {
        pen = false;
        continue;
      }
      d += `${pen ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
      pen = true;
    }
    return d;
  };
  const solidTo = partialLast && n >= 2 ? n - 2 : n - 1;
  const area = (() => {
    if (bars) return "";
    const d = path((p) => p.v);
    if (!d) return "";
    const firstI = points.findIndex((p) => p.v !== null);
    const lastI = n - 1 - [...points].reverse().findIndex((p) => p.v !== null);
    return `${d}L${x(lastI).toFixed(1)},${y0.toFixed(1)}L${x(firstI).toFixed(1)},${y0.toFixed(1)}Z`;
  })();

  // Étiquettes de l'axe : au plus une tous les ~90 px, la dernière toujours.
  const every = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(w / 90))));
  const labelled = points.map((_, i) => i).filter((i) => i % every === 0 && (n - 1 - i >= every / 2 || i === n - 1));
  if (!labelled.includes(n - 1) && n > 1) labelled.push(n - 1);
  const anchor = (i: number) => (bars ? "middle" : i === 0 && n > 1 ? "start" : i === n - 1 && n > 1 ? "end" : "middle");

  const pick = (clientX: number) => {
    const r = box.current?.getBoundingClientRect();
    if (!r || n === 0 || w <= 0) return;
    const rel = clientX - r.left - M.left;
    const i = bars ? Math.floor(rel / step) : Math.round(n <= 1 ? 0 : rel / step);
    setIdx(Math.min(n - 1, Math.max(0, i)));
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") return setIdx(null);
    const cur = idx ?? n;
    const next = e.key === "ArrowLeft" ? cur - 1 : e.key === "ArrowRight" ? (idx === null ? 0 : cur + 1) : e.key === "Home" ? 0 : e.key === "End" ? n - 1 : null;
    if (next === null) return;
    e.preventDefault();
    setIdx(Math.min(n - 1, Math.max(0, next)));
  };

  const hovered = idx !== null ? points[idx] : null;
  const isPartial = (i: number) => partialLast && i === n - 1;
  const allEmpty = points.every((p) => p.v === null);

  return (
    <figure className="m-0">
      <figcaption className="sr-only">{title}</figcaption>
      <div
        ref={box}
        className="relative rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
        style={{ height }}
        tabIndex={0}
        role="group"
        aria-label={`${title}. Flèches gauche et droite pour parcourir les valeurs.`}
        onPointerMove={(e) => pick(e.clientX)}
        onPointerLeave={() => setIdx(null)}
        onKeyDown={onKey}
        onBlur={() => setIdx(null)}
      >
        {width > 0 && (
          <svg width={width} height={height} className="block" aria-hidden="true" focusable="false">
            <defs>
              <linearGradient id={`${uid}-fill`} x1="0" x2="0" y1="0" y2="1">
                <stop offset="0" stopColor="var(--color-accent)" stopOpacity="0.16" />
                <stop offset="1" stopColor="var(--color-accent)" stopOpacity="0" />
              </linearGradient>
            </defs>
            {ticks.map((t) => (
              <g key={t.v}>
                <line x1={M.left} x2={M.left + w} y1={y(t.v)} y2={y(t.v)} stroke={t.v === 0 ? "var(--color-line-strong)" : "var(--color-line)"} strokeWidth={1} />
                <text x={M.left - 10} y={y(t.v)} dy="0.32em" textAnchor="end" className="fill-ink-4 font-data text-[11px]">{t.text}</text>
              </g>
            ))}
            {labelled.map((i) => (
              <text key={i} x={x(i)} y={height - 8} textAnchor={anchor(i)} className="fill-ink-4 text-[11px]">{points[i].short}</text>
            ))}
            {bars && idx !== null && <rect x={x(idx) - step / 2} y={M.top} width={step} height={h} fill="var(--color-wash-hi)" />}
            {bars ? (
              <>
                {points.map((p, i) =>
                  p.v === null ? null : (
                    <path
                      key={i}
                      d={barPath(x(i), y0, y(p.v), bw)}
                      fill={p.v < 0 ? "var(--color-danger)" : "var(--color-accent)"}
                      opacity={isPartial(i) ? 0.45 : idx !== null && idx !== i ? 0.7 : 1}
                    />
                  ),
                )}
                {/* Trait fantôme de la période précédente ; à zéro, la ligne de base le dit déjà. */}
                {compare && points.map((p, i) => (p.p === null || p.p === 0 ? null : (
                  <line key={i} x1={x(i) - bw / 2} x2={x(i) + bw / 2} y1={y(p.p)} y2={y(p.p)} stroke="var(--color-ink-2)" strokeWidth={2} strokeLinecap="round" />
                )))}
              </>
            ) : (
              <>
                {!allEmpty && <path d={area} fill={`url(#${uid}-fill)`} />}
                {compare && <path d={path((p) => p.p)} fill="none" stroke="var(--color-ink-4)" strokeWidth={1.5} strokeDasharray="4 4" strokeLinejoin="round" />}
                <path d={path((p) => p.v, 0, solidTo)} fill="none" stroke="var(--color-accent)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
                {solidTo < n - 1 && <path d={path((p) => p.v, solidTo, n - 1)} fill="none" stroke="var(--color-accent)" strokeWidth={2} strokeDasharray="3 3" strokeLinecap="round" />}
                {idx !== null && (
                  <g>
                    <line x1={x(idx)} x2={x(idx)} y1={M.top} y2={M.top + h} stroke="var(--color-ink-3)" strokeWidth={1} />
                    {compare && points[idx].p !== null && <circle cx={x(idx)} cy={y(points[idx].p!)} r={4} fill="var(--color-ink-4)" stroke="var(--color-surface-1)" strokeWidth={2} />}
                    {points[idx].v !== null && <circle cx={x(idx)} cy={y(points[idx].v!)} r={4.5} fill="var(--color-accent)" stroke="var(--color-surface-1)" strokeWidth={2} />}
                  </g>
                )}
              </>
            )}
          </svg>
        )}
        {allEmpty && width > 0 && (
          <p className="absolute inset-0 flex items-center justify-center text-[0.85rem] text-ink-3">Rien à mesurer sur cette période.</p>
        )}
        {hovered && idx !== null && (
          <div
            className="pointer-events-none absolute top-2 z-10 w-max max-w-72 rounded-sm border border-line-strong bg-surface-3 px-3 py-2 text-[0.8rem] shadow-[0_8px_24px_rgba(0,0,0,0.35)]"
            style={x(idx) > width * 0.6 ? { right: width - x(idx) + (bars ? step / 2 : 0) + 10 } : { left: x(idx) + (bars ? step / 2 : 0) + 10 }}
          >
            <p className="text-ink-2">
              {hovered.full}
              {isPartial(idx) && <span className="ml-1.5 text-ink-4">· en cours</span>}
            </p>
            <p className="mt-1 flex items-center gap-2">
              <span aria-hidden="true" className={bars ? cn("size-2 rounded-[2px]", (hovered.v ?? 0) < 0 ? "bg-danger" : "bg-accent") : "h-0.5 w-3 rounded-full bg-accent"} />
              <span className="font-data font-semibold text-ink-1">{hovered.vText}</span>
            </p>
            {compare && hovered.pText !== null && (
              <p className="mt-0.5 flex items-center gap-2 text-ink-3">
                <span aria-hidden="true" className={bars ? "h-0.5 w-2 rounded-full bg-ink-2" : "h-0 w-3 border-t border-dashed border-ink-4"} />
                <span className="font-data">{hovered.pText}</span>
                <span className="text-ink-4">{hovered.pFull}</span>
              </p>
            )}
          </div>
        )}
        <p className="sr-only" aria-live="polite">
          {hovered ? `${hovered.full} : ${hovered.vText}${compare && hovered.pText ? `, période précédente ${hovered.pText}` : ""}` : ""}
        </p>
      </div>
      <details className="group mt-3">
        <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-5 gap-y-1 text-[0.75rem] text-ink-3 [&::-webkit-details-marker]:hidden">
          {compare && (
            <>
              <span className="inline-flex items-center gap-2">
                <span aria-hidden="true" className={bars ? "size-2.5 rounded-[2px] bg-accent" : "h-0.5 w-4 rounded-full bg-accent"} />{seriesLabel}
              </span>
              <span className="inline-flex items-center gap-2">
                <span aria-hidden="true" className={bars ? "h-0.5 w-3 rounded-full bg-ink-2" : "h-0 w-4 border-t border-dashed border-ink-4"} />{prevLabel}
              </span>
            </>
          )}
          {bars && points.some((p) => (p.v ?? 0) < 0) && (
            <span className="inline-flex items-center gap-2"><span aria-hidden="true" className="size-2.5 rounded-[2px] bg-danger" />négatif</span>
          )}
          {partialLast && (
            <span className="inline-flex items-center gap-2">
              <span aria-hidden="true" className={bars ? "size-2.5 rounded-[2px] bg-accent/45" : "h-0 w-4 border-t-2 border-dotted border-accent"} />tranche en cours
            </span>
          )}
          <span className="ml-auto rounded-sm text-ink-3 group-open:text-ink-1 hover:text-ink-1">
            <span className="group-open:hidden">Voir les valeurs</span>
            <span className="hidden group-open:inline">Masquer les valeurs</span>
          </span>
        </summary>
        <div className="mt-2 max-h-72 overflow-auto rounded-sm border border-line">
          <table id={tableId} className="w-full text-[0.8rem]">
            <caption className="sr-only">{title}</caption>
            <thead className="sticky top-0 bg-surface-2 text-left text-ink-3">
              <tr>
                <th scope="col" className="px-3 py-1.5 font-medium">Tranche</th>
                <th scope="col" className="px-3 py-1.5 text-right font-medium">{seriesLabel}</th>
                {compare && <th scope="col" className="px-3 py-1.5 text-right font-medium">{prevLabel}</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-line font-data">
              {points.map((p, i) => (
                <tr key={i}>
                  <th scope="row" className="px-3 py-1 text-left font-normal text-ink-2">{p.full}{isPartial(i) ? " (en cours)" : ""}</th>
                  <td className="px-3 py-1 text-right text-ink-1">{p.vText}</td>
                  {compare && <td className="px-3 py-1 text-right text-ink-3">{p.pText ?? "—"}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}
