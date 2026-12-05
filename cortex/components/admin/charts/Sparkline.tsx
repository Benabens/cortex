/**
 * Petite courbe d'une tuile : la forme, pas les valeurs (elles sont dans le graphique principal).
 * Monochrome ; l'accent seulement pour la tuile choisie. Courbe pour un stock ou un taux (un trou
 * coupe la ligne), mini-barres pour un flux compté par tranche.
 */
export function Sparkline({ values, mode = "line", active = false, className }: {
  values: Array<number | null>; mode?: "line" | "bar"; active?: boolean; className?: string;
}) {
  const finite = values.filter((v): v is number => v !== null && Number.isFinite(v));
  if (values.length < 2 || !finite.length) return <div className={className} aria-hidden="true" />;
  const lo = Math.min(0, ...finite);
  const hi = Math.max(0, ...finite);
  const span = hi - lo || 1;
  const color = active ? "var(--color-accent-hi)" : "var(--color-ink-4)";
  const y = (v: number) => 27 - ((v - lo) / span) * 25;
  if (mode === "bar") {
    const step = 100 / values.length;
    const bw = Math.max(0.4, step * 0.66);
    const base = y(Math.max(0, lo));
    return (
      <svg viewBox="0 0 100 28" preserveAspectRatio="none" className={className} aria-hidden="true" focusable="false">
        {values.map((v, i) => {
          if (v === null || !Number.isFinite(v) || v === 0) return null;
          const top = Math.min(base, y(v));
          return <rect key={i} x={i * step + (step - bw) / 2} y={top} width={bw} height={Math.max(0.8, Math.abs(base - y(v)))} fill={v < 0 ? "var(--color-danger)" : color} />;
        })}
        <line x1="0" x2="100" y1={base} y2={base} stroke="var(--color-line-strong)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
      </svg>
    );
  }
  const x = (i: number) => (i / (values.length - 1)) * 100;
  let d = "";
  let pen = false;
  values.forEach((v, i) => {
    if (v === null || !Number.isFinite(v)) {
      pen = false;
      return;
    }
    d += `${pen ? "L" : "M"}${x(i).toFixed(2)},${y(v).toFixed(2)}`;
    pen = true;
  });
  return (
    <svg viewBox="0 0 100 28" preserveAspectRatio="none" className={className} aria-hidden="true" focusable="false">
      <path d={d} fill="none" stroke={color} strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
