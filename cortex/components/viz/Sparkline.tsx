"use client";

import { useTranslations } from "use-intl/react";

type Props = {
  values: number[];
  width?: number;
  height?: number;
  from?: string;
  to?: string;
  className?: string;
  ariaLabel?: string;
};

/** Courbe de tendance compacte : trait plein, aire en voile uni (aucun dégradé). */
export function Sparkline({
  values,
  width = 120,
  height = 34,
  from = "var(--color-accent-hi)",
  to = "var(--color-accent)",
  className,
  ariaLabel,
}: Props) {
  const t = useTranslations("sparkline");
  const pad = 3;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const flat = max - min === 0;
  const span = max - min || 1;
  const stepX = (width - pad * 2) / (values.length - 1 || 1);
  const toX = (i: number) => pad + i * stepX;
  // Flat series draw as a mid-height line instead of collapsing to the baseline.
  const toY = (v: number) =>
    flat ? height / 2 : height - pad - ((v - min) / span) * (height - pad * 2);

  const pts = values.map((v, i) => `${toX(i).toFixed(2)},${toY(v).toFixed(2)}`);
  const line = `M ${pts.join(" L ")}`;
  const area = `${line} L ${toX(values.length - 1).toFixed(2)},${height - pad} L ${pad},${
    height - pad
  } Z`;
  const last = values[values.length - 1];

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className={className}
      role="img"
      aria-label={ariaLabel ?? t("ariaLabel")}
    >
      <path d={area} fill={from} fillOpacity="0.1" />
      <path
        d={line}
        fill="none"
        stroke={from}
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        pathLength={1}
        className="path-draw"
      />
      <circle cx={toX(values.length - 1)} cy={toY(last)} r="2.6" fill={to} />
    </svg>
  );
}
