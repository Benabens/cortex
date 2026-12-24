import { cn } from "@/lib/ux/cn";

/**
 * CortexMark « Dissolution v2 » : logo définitif, validé le 28/09/2026.
 * Un anneau ouvert en « C » ; l'ouverture (haut-droite) se prolonge en points
 * décroissants, dont le premier, bleu, est le nœud actif.
 * Masters (hors dépôt, poste de Ben) : ~/Projects/cortex/brand/favori/ ; kit au nœud bleu :
 * ~/Projects/cortex/brand/deploy/kit-bleu/ (le kit violet #7a5cff reste archivé dans kit/).
 *
 * - Encre = text-ink-1 (via `currentColor`) ; seul le nœud est bleu : #2764ec, la valeur de
 *   --color-accent (oklch(0.55 0.215 263)) figée en hex pour les pages d'erreur sans CSS global
 *   et les icônes. Changer l'un, c'est changer l'autre.
 * - Une seule géométrie, celle du master, à toutes les tailles : l'anneau et ses trois points.
 *   La coupe simplifiée à deux points des petites tailles est abandonnée (décision du 14/12 :
 *   on ne reconnaissait plus le logo).
 * - `spinning` : rotation lente → spinner de chargement (statique si
 *   prefers-reduced-motion, via la règle globale). L'anneau est centré dans le
 *   viewBox : la rotation reste concentrique.
 */

/** Bleu du nœud, repris par le point final du wordmark (lockup v2). */
export const MARK_NODE = "#2764ec";

const GEOMETRY = {
  viewBox: "0 0 256 256",
  ring: "M235.9 158A112 112 0 1 1 128 16L128 58A70 70 0 1 0 191.2 158Z",
  node: { cx: 162.1, cy: 43.6, r: 20 },
  dots: [
    { cx: 198.7, cy: 70.7, r: 14 },
    { cx: 215, cy: 101.4, r: 9 },
  ],
};

export function CortexMark({
  size = 28,
  spinning = false,
  className,
  title,
}: {
  size?: number;
  spinning?: boolean;
  className?: string;
  title?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox={GEOMETRY.viewBox}
      fill="currentColor"
      className={cn("shrink-0 text-ink-1", spinning && "mark-spin", className)}
      role={title ? "img" : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      focusable="false"
    >
      <path d={GEOMETRY.ring} />
      <circle cx={GEOMETRY.node.cx} cy={GEOMETRY.node.cy} r={GEOMETRY.node.r} fill={MARK_NODE} />
      {GEOMETRY.dots.map((d, i) => (
        <circle key={i} cx={d.cx} cy={d.cy} r={d.r} />
      ))}
    </svg>
  );
}
