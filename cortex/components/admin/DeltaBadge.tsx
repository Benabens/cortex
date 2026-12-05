// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
import { ArrowDownRight, ArrowUpRight } from "lucide-react";
import type { Delta } from "@/lib/admin/present";
import { cn } from "@/lib/ux/cn";

/** Écart avec la période précédente : flèche et couleur, valeur d'avant à côté. Rien avant, rien maintenant : rien. */
export function DeltaBadge({ delta, previous, quiet = false }: { delta: Delta | null; previous: string; quiet?: boolean }) {
  if (!delta || quiet) return null;
  const Arrow = delta.tone === "down" ? ArrowDownRight : ArrowUpRight;
  return (
    <span className="inline-flex items-center gap-1.5 text-[0.75rem]">
      <span
        className={cn("inline-flex items-center gap-0.5 font-data font-medium",
          delta.tone === "up" ? "text-emerald-hi" : delta.tone === "down" ? "text-danger-hi" : "text-ink-3")}
        aria-label={delta.aria}
      >
        {(delta.tone === "up" || delta.tone === "down") && <Arrow className="size-3.5" strokeWidth={2.25} aria-hidden="true" />}
        {delta.text}
      </span>
      <span className="text-ink-4">vs <span className="font-data">{previous}</span></span>
    </span>
  );
}
