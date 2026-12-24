import { cn } from "@/lib/ux/cn";
import { toneText, toneVar, type Tone } from "@/lib/ux/labels";
import type { LucideIcon } from "lucide-react";

type Props = {
  tone?: Tone;
  Icon?: LucideIcon;
  children: React.ReactNode;
  size?: "xs" | "sm";
  className?: string;
  /** stronger, filled look for the single most important tag */
  emphasis?: boolean;
};

/**
 * Étiquette d'état : angles à 4 px, un voile de sa teinte et un filet. `accent` pour ce qui
 * compte (prêt, tombé à l'examen), `neutral` pour le reste ; `warning` et `danger` seulement
 * pour un vrai avertissement ou une vraie erreur.
 */
export function Badge({
  tone = "neutral",
  Icon,
  children,
  size = "sm",
  className,
  emphasis = false,
}: Props) {
  const c = toneVar[tone];
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-xs font-medium whitespace-nowrap",
        size === "xs" ? "px-1.5 py-0.5 text-xs" : "px-2 py-1 text-xs",
        toneText[tone],
        className
      )}
      style={{
        background: `color-mix(in srgb, ${c} ${emphasis ? 20 : 12}%, var(--badge-base))`,
        boxShadow: `inset 0 0 0 1px color-mix(in oklch, ${c} ${emphasis ? 42 : 28}%, transparent)`,
      }}
    >
      {Icon && <Icon className={size === "xs" ? "size-3" : "size-3.5"} strokeWidth={2} aria-hidden="true" />}
      {children}
    </span>
  );
}
