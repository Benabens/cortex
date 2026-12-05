// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
import { useId } from "react";
import { Info } from "lucide-react";

/**
 * D'où vient un chiffre (décision de Ben : chaque chiffre affiché le dit). Bouton focalisable, bulle
 * au survol ou au focus clavier, après un court délai pour ne pas s'ouvrir au passage de la souris.
 * La bulle se place par rapport au plus proche parent positionné (la tuile) : elle ne déborde pas.
 */
export function SourceTip({ text, label = "Source" }: { text: string; label?: string }) {
  const id = useId();
  return (
    <>
      <button
        type="button"
        aria-describedby={id}
        aria-label={label}
        className="peer relative z-[1] -m-1 inline-flex size-6 items-center justify-center rounded-sm text-ink-4 transition-colors duration-150 hover:text-ink-2 focus-visible:text-ink-2"
      >
        <Info className="size-3.5" strokeWidth={2} aria-hidden="true" />
      </button>
      <span
        id={id}
        role="tooltip"
        className="pointer-events-none invisible absolute inset-x-3 top-10 z-20 rounded-sm border border-line-strong bg-surface-3 px-3 py-2 text-[0.75rem] leading-relaxed font-normal text-ink-2 opacity-0 shadow-[0_8px_24px_rgba(0,0,0,0.35)] transition-[opacity,visibility] duration-150 ease-out peer-hover:visible peer-hover:opacity-100 peer-hover:delay-300 peer-focus-visible:visible peer-focus-visible:opacity-100"
      >
        {text}
      </span>
    </>
  );
}
