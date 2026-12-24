import { cn } from "@/lib/ux/cn";

/**
 * En-tête de page partagé, deux gabarits :
 * - `compact` (défaut, coquille M2) : un titre de 20 px, une ligne de description, les actions
 *   de la page à droite. Le cours courant n'y figure plus : le fil d'Ariane et la barre latérale
 *   le disent déjà ;
 * - `display` (page Examens, M1) : grand titre en Funnel Display posé sur un champ de points
 *   décoratif (`.ph-dots`, caché aux lecteurs d'écran), description en chapeau, actions dessous.
 *
 * `context` est accepté pour les appels existants et n'a plus d'effet.
 */
export function PageHeader({
  title,
  description,
  variant = "compact",
  children,
  className,
}: {
  title: string;
  description?: string;
  variant?: "compact" | "display";
  /** Sans effet depuis la coquille M2 (le fil d'Ariane porte le cours). */
  context?: boolean;
  children?: React.ReactNode;
  className?: string;
}) {
  if (variant === "display") {
    return (
      <header className={cn("ph-display", className)}>
        <div className="ph-dots" aria-hidden="true" />
        <h1 className="ph-display-title">{title}</h1>
        {description && <p className="ph-display-lead">{description}</p>}
        {children && <div className="mt-6 flex flex-wrap items-center gap-2.5">{children}</div>}
      </header>
    );
  }
  return (
    <header
      className={cn(
        "flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-6",
        className
      )}
    >
      <div className="grid min-w-0 gap-1">
        <h1 className="break-words text-[1.25rem] font-semibold leading-[1.2]">{title}</h1>
        {description && <p className="max-w-[46rem] text-[0.8125rem] leading-[1.45] text-ink-3">{description}</p>}
      </div>
      {children && <div className="flex shrink-0 flex-wrap items-center gap-2">{children}</div>}
    </header>
  );
}
