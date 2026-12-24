import { cn } from "@/lib/ux/cn";

type IconType = React.ComponentType<{ className?: string; strokeWidth?: number; "aria-hidden"?: boolean }>;

/** La feuille d'examen en petit (final et page, en chasse fixe) : commun au lien et à l'occurrence sans lien. */
export const sourceChip = "inline-flex h-8 items-center gap-2 rounded-xs px-2.5 font-data text-[0.8125rem]";

/**
 * Lien RÉEL vers une source (final à la bonne page, ou passage de cours). Ne jamais rendre si
 * href absent (zéro lien mort). Ouvre dans un nouvel onglet : on ne quitte pas le fil de révision.
 *
 * - `chip` : la feuille d'examen en petit (final et page), fond papier, libellé en mono ;
 * - `link` : un lien de texte bleu souligné (passage de cours, lecture du chapitre). L'icône
 *   suit le libellé.
 */
export function DeepLink({
  href,
  Icon,
  variant = "link",
  children,
  className,
}: {
  href: string;
  Icon?: IconType;
  variant?: "chip" | "link";
  children: React.ReactNode;
  className?: string;
}) {
  if (variant === "chip") {
    return (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className={cn(
          sourceChip,
          "bg-sheet text-sheet-ink pointer-coarse:h-11",
          "shadow-[0_0_0_1px_var(--color-line)] transition-shadow duration-quick hover:shadow-[0_0_0_1px_var(--color-ink-3)]",
          className
        )}
      >
        {Icon && <Icon className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden={true} />}
        {children}
      </a>
    );
  }
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={cn("lnk inline-flex min-h-8 items-center gap-1.5 text-[0.875rem] pointer-coarse:min-h-11", className)}
    >
      {children}
      {Icon && <Icon className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden={true} />}
    </a>
  );
}
