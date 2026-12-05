// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
import { ArrowDownRight, ArrowUpRight } from "lucide-react";
import type { Delta } from "@/lib/admin/present";
import { cn } from "@/lib/ux/cn";

/**
 * Écart avec la période précédente : flèche et couleur, valeur d'avant à côté. Rien avant, rien
 * maintenant : rien. `invert` pour une grandeur qu'on veut voir baisser (un coût).
 */
export function DeltaBadge({ delta, previous, quiet = false, invert = false }: { delta: Delta | null; previous: string; quiet?: boolean; invert?: boolean }) {
  if (!delta || quiet) return null;
  const good = invert ? delta.tone === "down" : delta.tone === "up";
  const bad = invert ? delta.tone === "up" : delta.tone === "down";
  const Arrow = delta.tone === "down" ? ArrowDownRight : ArrowUpRight;
  return (
    <span className="inline-flex items-center gap-1.5 text-[0.75rem]">
      <span
        className={cn("inline-flex items-center gap-0.5 font-data font-medium",
          good ? "text-emerald-hi" : bad ? "text-danger-hi" : "text-ink-3")}
        aria-label={delta.aria}
      >
        {(delta.tone === "up" || delta.tone === "down") && <Arrow className="size-3.5" strokeWidth={2.25} aria-hidden="true" />}
        {delta.text}
      </span>
      <span className="text-ink-4">vs <span className="font-data">{previous}</span></span>
    </span>
  );
}
