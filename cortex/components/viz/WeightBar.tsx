import { cn } from "@/lib/ux/cn";

type Props = {
  /** fill percentage 0–100 */
  pct: number;
  /** Couleur de l'aplat. */
  from?: string;
  /** Conservé pour compatibilité : plus de dégradé, seul `from` colore la barre. */
  to?: string;
  height?: number;
  /** Conservé pour compatibilité : plus aucune lueur colorée (anti-slop 2026-09). */
  glow?: boolean;
  className?: string;
  delay?: number;
};

/** Slim progress/weight bar (solid accent by default) with a clip-path reveal (reduced-motion safe). */
export function WeightBar({
  pct,
  from = "var(--color-accent)",
  height = 8,
  className,
  delay = 0,
}: Props) {
  const clamped = Math.max(0, Math.min(100, pct));
  return (
    <div
      className={cn("relative w-full overflow-hidden rounded-full bg-line-strong", className)}
      style={{ height }}
    >
      <div
        className="bar-reveal absolute inset-y-0 left-0 rounded-full"
        style={{
          width: `${clamped}%`,
          background: from,
          animationDelay: `${delay}ms`,
        }}
      />
    </div>
  );
}
