import { cn } from "@/lib/ux/cn";

type Props = {
  weightPct: number;
  masteryPct: number;
  /** heaviest weight in the set → scales bar length so importance is comparable */
  maxWeight: number;
  height?: number;
  delay?: number;
  className?: string;
};

/**
 * Dual-encoded bar: LENGTH ∝ exam weight (importance), FILL ∝ mastery.
 * Bleu = acquis, encre pâle = reste à gagner. Longue et pâle = le meilleur gain. Aplats, sans dégradé.
 */
export function OpportunityBar({
  weightPct,
  masteryPct,
  maxWeight,
  height = 9,
  delay = 0,
  className,
}: Props) {
  const lengthPct = Math.max(6, (weightPct / maxWeight) * 100); // min 6% so tiny types stay visible
  const fill = Math.max(0, Math.min(100, masteryPct));
  return (
    <div
      className={cn("relative w-full rounded-full bg-line-soft", className)}
      style={{ height }}
      aria-hidden="true"
    >
      <div
        className="bar-reveal absolute inset-y-0 left-0 overflow-hidden rounded-full"
        style={{
          width: `${lengthPct}%`,
          background: "var(--color-line-strong)",
          animationDelay: `${delay}ms`,
        }}
      >
        <div
          className="h-full rounded-full"
          style={{
            width: `${fill}%`,
            background: "var(--color-accent)",
          }}
        />
      </div>
    </div>
  );
}
