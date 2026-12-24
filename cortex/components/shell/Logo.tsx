import { cn } from "@/lib/ux/cn";
import { CortexMark, MARK_NODE } from "./CortexMark";

/** Couleur du point du wordmark : le bleu du nœud du mark (une seule couleur dans le lockup). */
export const WORDMARK_DOT = MARK_NODE;

/**
 * Lockup : mark Dissolution v2 (CortexMark, logo définitif validé le 28/09) + wordmark
 * « cortex. » selon la décision typo du 28/09 : Funnel Display 700, approche -0.04em,
 * suivi d'un point ROND (pastille CSS ~0.17em, plus présent que le point du texte) en
 * #2764ec, le bleu du nœud. Le mark est posé directement sur le fond, sans tuile.
 * Les réglages fixes sont en styles inline pour survivre aux pages d'erreur sans CSS global.
 */
export function Wordmark({
  className,
  markSize = 32,
  textSize = "1.5rem",
  gap = "0.625rem",
}: {
  className?: string;
  markSize?: number;
  /** Taille du texte « cortex » ; la pastille suit en em. */
  textSize?: string;
  /** Écart entre le symbole et le mot (longueur CSS). */
  gap?: string;
}) {
  return (
    <span className={cn("inline-flex items-center", className)} style={{ gap }}>
      <CortexMark size={markSize} />
      <span
        className="font-brand inline-flex items-baseline leading-none text-ink-1"
        style={{ fontSize: textSize, fontWeight: 700, letterSpacing: "-0.04em" }}
      >
        {/* i18n-allow: nom de marque */}
        cortex
        <span
          aria-hidden="true"
          className="inline-block rounded-full"
          style={{ width: "0.17em", height: "0.17em", marginLeft: "0.035em", background: WORDMARK_DOT }}
        />
      </span>
    </span>
  );
}
