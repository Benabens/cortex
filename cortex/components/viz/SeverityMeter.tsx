import { cn } from "@/lib/ux/cn";
import type { Tone } from "@/lib/ux/labels";

type Props = {
  level: 1 | 2 | 3;
  /** Accepté pour les appels existants, sans effet : la jauge est en encre, pas en couleur. */
  tone?: Tone;
  className?: string;
};

const HEIGHTS = ["40%", "70%", "100%"];

/**
 * Jauge de gravité à trois barres : le nombre de barres pleines porte le sens, pas la couleur.
 * Pleines en encre, vides en filet ; ni ambre ni rouge (une faiblesse n'est pas une erreur).
 */
export function SeverityMeter({ level, className }: Props) {
  return (
    <div className={cn("flex h-3.5 items-end gap-0.5", className)} aria-hidden="true">
      {HEIGHTS.map((height, i) => {
        const on = i < level;
        return (
          <span
            key={height}
            data-on={on ? "true" : undefined}
            className={cn("w-[0.1875rem] rounded-[1px]", on ? "bg-ink-1" : "bg-line-strong")}
            style={{ height }}
          />
        );
      })}
    </div>
  );
}
