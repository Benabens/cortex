"use client";

import { useEffect, useRef, useState } from "react";

/** Marges du tracé, communes aux graphiques temporels de la console (axe des valeurs à gauche). */
export const CHART_M = { top: 12, right: 16, bottom: 28, left: 64 };

/** Barre ancrée à `y0`, coins arrondis (4 px) du seul côté de la valeur ; `round` faux = segment intérieur d'une pile. */
export function barPath(cx: number, y0: number, y1: number, bw: number, round = true): string {
  const hgt = Math.abs(y1 - y0);
  if (hgt < 0.5) return "";
  const r = round ? Math.min(4, bw / 2, hgt) : 0;
  const l = cx - bw / 2;
  const rr = cx + bw / 2;
  if (r === 0) return `M${l},${y0}V${y1}H${rr}V${y0}Z`;
  if (y1 < y0) return `M${l},${y0}V${y1 + r}Q${l},${y1} ${l + r},${y1}H${rr - r}Q${rr},${y1} ${rr},${y1 + r}V${y0}Z`;
  return `M${l},${y0}V${y1 - r}Q${l},${y1} ${l + r},${y1}H${rr - r}Q${rr},${y1} ${rr},${y1 - r}V${y0}Z`;
}

/** Largeur mesurée d'un conteneur (0 avant le premier rendu côté client). */
export function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.round(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return { ref, width };
}

/** Tranche visée au clavier : flèches, Début, Fin ; Échap efface. `null` = touche sans effet. */
export function keyedIndex(key: string, idx: number | null, n: number): number | null | "clear" {
  if (key === "Escape") return "clear";
  const cur = idx ?? n;
  const next = key === "ArrowLeft" ? cur - 1 : key === "ArrowRight" ? (idx === null ? 0 : cur + 1) : key === "Home" ? 0 : key === "End" ? n - 1 : null;
  return next === null ? null : Math.min(n - 1, Math.max(0, next));
}

/** Étiquettes de l'axe des temps : au plus une tous les ~90 px, la dernière toujours. */
export function labelledIndices(n: number, plotWidth: number): number[] {
  const every = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(plotWidth / 90))));
  const out = Array.from({ length: n }, (_, i) => i).filter((i) => i % every === 0 && (n - 1 - i >= every / 2 || i === n - 1));
  if (!out.includes(n - 1) && n > 1) out.push(n - 1);
  return out;
}
