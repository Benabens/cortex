// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
"use client";

import { useId, useState } from "react";
import { barPath, CHART_M as M, keyedIndex, labelledIndices, useWidth } from "./shared";

export type StackSeries = { key: string; label: string; color: string };
export type StackBucket = { short: string; full: string; values: number[]; texts: string[]; net: number; netText: string };

type Props = {
  title: string;
  series: StackSeries[];
  buckets: StackBucket[];
  ticks: Array<{ v: number; text: string }>;
  partialLast: boolean;
  netLabel: string;
  height?: number;
  /** Faux pour une pile toujours positive (le total est le haut de la pile) : pas de repère « solde ». */
  netMarker?: boolean;
  emptyText?: string;
};

/** Écart de surface entre deux segments empilés (dataviz : 2 px). */
const GAP = 2;

/**
 * Barres empilées de part et d'autre de zéro : les séries positives montent, les négatives
 * descendent, dans l'ordre fixe des séries ; un trait marque le solde de la tranche. Bulle au survol
 * et au clavier (flèches, Début, Fin, Échap), légende toujours là, tableau des valeurs dessous.
 */
export function StackedBars({ title, series, buckets, ticks, partialLast, netLabel, height = 260, netMarker = true, emptyText = "aucun mouvement" }: Props) {
  const { ref: box, width } = useWidth<HTMLDivElement>();
  const [idx, setIdx] = useState<number | null>(null);
  const uid = useId();

  const n = buckets.length;
  const lo = ticks[0]?.v ?? 0;
  const hi = ticks.at(-1)?.v ?? 1;
  const w = Math.max(0, width - M.left - M.right);
  const h = height - M.top - M.bottom;
  const step = n ? w / n : w;
  const x = (i: number) => M.left + step * (i + 0.5);
  const y = (v: number) => M.top + h - ((v - lo) / (hi - lo || 1)) * h;
  const bw = Math.min(28, Math.max(1, step >= 4 ? Math.min(step - 2, step * 0.72) : step * 0.8));
  const labelled = labelledIndices(n, w);
  const empty = buckets.every((b) => b.values.every((v) => v === 0));

  /** Segments d'une tranche : chaque série empile depuis zéro de son côté ; le dernier de chaque côté porte l'arrondi. */
  const segments = (b: StackBucket) => {
    const out: Array<{ s: number; from: number; to: number; outer: boolean }> = [];
    let up = 0;
    let down = 0;
    const lastUp = b.values.findLastIndex((v) => v > 0);
    const lastDown = b.values.findLastIndex((v) => v < 0);
    b.values.forEach((v, s) => {
      if (v > 0) {
        out.push({ s, from: up, to: up + v, outer: s === lastUp });
        up += v;
      } else if (v < 0) {
        out.push({ s, from: down, to: down + v, outer: s === lastDown });
        down += v;
      }
    });
    return out;
  };

  const pick = (clientX: number) => {
    const r = box.current?.getBoundingClientRect();
    if (!r || n === 0 || w <= 0) return;
    setIdx(Math.min(n - 1, Math.max(0, Math.floor((clientX - r.left - M.left) / step))));
  };
  const onKey = (e: React.KeyboardEvent) => {
    const next = keyedIndex(e.key, idx, n);
    if (next === null) return;
    e.preventDefault();
    setIdx(next === "clear" ? null : next);
  };
  const hovered = idx !== null ? buckets[idx] : null;
  const isPartial = (i: number) => partialLast && i === n - 1;

  return (
    <figure className="m-0">
      <figcaption className="sr-only">{title}</figcaption>
      <div
        ref={box}
        className="relative rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
        style={{ height }}
        tabIndex={0}
        role="group"
        aria-label={`${title}. Flèches gauche et droite pour parcourir les tranches.`}
        onPointerMove={(e) => pick(e.clientX)}
        onPointerLeave={() => setIdx(null)}
        onKeyDown={onKey}
        onBlur={() => setIdx(null)}
      >
        {width > 0 && (
          <svg width={width} height={height} className="block" aria-hidden="true" focusable="false">
            {ticks.map((t) => (
              <g key={t.v}>
                <line x1={M.left} x2={M.left + w} y1={y(t.v)} y2={y(t.v)} stroke={t.v === 0 ? "var(--color-line-strong)" : "var(--color-line)"} strokeWidth={1} />
                <text x={M.left - 10} y={y(t.v)} dy="0.32em" textAnchor="end" className="fill-ink-4 font-data text-[11px]">{t.text}</text>
              </g>
            ))}
            {labelled.map((i) => (
              <text key={i} x={x(i)} y={height - 8} textAnchor="middle" className="fill-ink-4 text-[11px]">{buckets[i].short}</text>
            ))}
            {idx !== null && <rect x={x(idx) - step / 2} y={M.top} width={step} height={h} fill="var(--color-wash-hi)" />}
            {buckets.map((b, i) => (
              <g key={i} opacity={isPartial(i) ? 0.5 : idx !== null && idx !== i ? 0.7 : 1}>
                {segments(b).map(({ s, from, to, outer }) => {
                  // L'écart de surface se prend sur le bord intérieur du segment (côté zéro), sauf pour le premier.
                  const inner = from === 0 ? 0 : GAP * Math.sign(to);
                  const ya = y(from) - inner;
                  const yb = y(to);
                  if (Math.abs(yb - ya) < 0.5) return null;
                  return <path key={s} d={barPath(x(i), ya, yb, bw, outer)} fill={series[s].color} />;
                })}
                {b.net !== 0 && b.values.some((v) => v > 0) && b.values.some((v) => v < 0) && (
                  <line x1={x(i) - bw / 2 - 3} x2={x(i) + bw / 2 + 3} y1={y(b.net)} y2={y(b.net)} stroke="var(--color-ink-1)" strokeWidth={2} strokeLinecap="round" />
                )}
              </g>
            ))}
          </svg>
        )}
        {empty && width > 0 && (
          <p className="absolute inset-0 flex items-center justify-center text-[0.85rem] text-ink-3">Aucun mouvement sur cette période.</p>
        )}
        {hovered && idx !== null && (
          <div
            className="pointer-events-none absolute top-2 z-10 w-max max-w-72 rounded-sm border border-line-strong bg-surface-3 px-3 py-2 text-[0.8rem] shadow-[0_8px_24px_rgba(0,0,0,0.35)]"
            style={x(idx) > width * 0.6 ? { right: width - x(idx) + step / 2 + 10 } : { left: x(idx) + step / 2 + 10 }}
          >
            <p className="text-ink-2">
              {hovered.full}
              {isPartial(idx) && <span className="ml-1.5 text-ink-3">· en cours</span>}
            </p>
            {hovered.values.every((v) => v === 0) ? (
              <p className="mt-1 text-ink-3">Aucun mouvement</p>
            ) : (
              <ul className="mt-1 flex flex-col gap-0.5">
                {series.map((s, k) => hovered.values[k] === 0 ? null : (
                  <li key={s.key} className="flex items-center gap-2">
                    <span aria-hidden="true" className="size-2 rounded-[2px]" style={{ background: s.color }} />
                    <span className="text-ink-3">{s.label}</span>
                    <span className="ml-auto pl-3 font-data text-ink-1">{hovered.texts[k]}</span>
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-1.5 flex items-center gap-2 border-t border-line pt-1.5">
              <span className="text-ink-3">{netLabel}</span>
              <span className="ml-auto pl-3 font-data font-semibold text-ink-1">{hovered.netText}</span>
            </p>
          </div>
        )}
        <p className="sr-only" aria-live="polite">
          {hovered ? `${hovered.full} : ${series.map((s, k) => (hovered.values[k] ? `${s.label} ${hovered.texts[k]}` : null)).filter(Boolean).join(", ") || emptyText} ; ${netLabel} ${hovered.netText}` : ""}
        </p>
      </div>
      <details className="group mt-3">
        <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-5 gap-y-1 text-[0.75rem] text-ink-3 [&::-webkit-details-marker]:hidden">
          {series.map((s) => (
            <span key={s.key} className="inline-flex items-center gap-2">
              <span aria-hidden="true" className="size-2.5 rounded-[2px]" style={{ background: s.color }} />{s.label}
            </span>
          ))}
          {netMarker && <span className="inline-flex items-center gap-2"><span aria-hidden="true" className="h-0.5 w-3 rounded-full bg-ink-1" />{netLabel}</span>}
          {/* Même légende que TimeChart : la barre atténuée de droite n'est pas une baisse. */}
          {partialLast && buckets.length > 0 && (
            <span className="inline-flex items-center gap-2"><span aria-hidden="true" className="size-2.5 rounded-[2px] bg-ink-2 opacity-50" />tranche en cours</span>
          )}
          <span className="ml-auto rounded-sm text-ink-3 group-open:text-ink-1 hover:text-ink-1">
            <span className="group-open:hidden">Voir les valeurs</span>
            <span className="hidden group-open:inline">Masquer les valeurs</span>
          </span>
        </summary>
        <div className="mt-2 max-h-72 overflow-auto rounded-sm border border-line">
          <table id={`${uid}-table`} className="w-full text-[0.8rem]">
            <caption className="sr-only">{title}</caption>
            <thead className="sticky top-0 bg-surface-2 text-left text-ink-3">
              <tr>
                <th scope="col" className="px-3 py-1.5 font-medium">Tranche</th>
                {series.map((s) => <th key={s.key} scope="col" className="px-3 py-1.5 text-right font-medium">{s.label}</th>)}
                <th scope="col" className="px-3 py-1.5 text-right font-medium">{netLabel}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line font-data">
              {buckets.map((b, i) => (
                <tr key={i}>
                  <th scope="row" className="px-3 py-1 text-left font-normal text-ink-2">{b.full}{isPartial(i) ? " (en cours)" : ""}</th>
                  {b.texts.map((t, k) => <td key={k} className="px-3 py-1 text-right text-ink-2">{b.values[k] === 0 ? "—" : t}</td>)}
                  <td className="px-3 py-1 text-right text-ink-1">{b.netText}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}
