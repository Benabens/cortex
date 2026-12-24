import { cn } from "@/lib/ux/cn";
import { Wordmark } from "@/components/shell/Logo";

/**
 * Cadre des pages hors coquille (connexion, lien envoyé, consentement, outil gratuit, erreurs) :
 * la charnière entre la vitrine et l'app. Le même logotype en haut à gauche, une lumière neutre
 * qui tombe du haut de la page, et un champ de points discret quand la page le demande
 * (`dots`, réservé à /login et à l'outil gratuit). Ni halo coloré, ni verre, ni carte centrée :
 * le titre est posé sur la page, en Funnel Display.
 *
 * Les points réutilisent `.ph-dots` (en-tête « grand titre » de la coquille), qui passe derrière
 * le contenu grâce au contexte d'empilement posé ici (`isolate`).
 */
export function ArrivalFrame({
  dots = false,
  brandHref,
  aside,
  footer,
  children,
  className,
}: {
  dots?: boolean;
  /** Adresse derrière le logotype (la vitrine). Sans elle, le logotype n'est pas un lien. */
  brandHref?: string;
  /** Coin haut droit : la langue, le plus souvent. */
  aside?: React.ReactNode;
  footer?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  const brand = <Wordmark markSize={26} textSize="1.2rem" />;
  return (
    <div className="relative isolate flex min-h-dvh flex-col overflow-x-clip bg-bg text-ink-1">
      <ArrivalLight />
      {dots && <div aria-hidden="true" className="ph-dots" />}
      <header className="mx-auto w-full max-w-[72rem] px-5 pt-5 sm:px-8 sm:pt-7">
        {/* 44 px de haut, lien ou non : le logotype ne bouge pas d'une page à l'autre. */}
        <div className="flex min-h-11 items-center justify-between gap-4">
          {brandHref ? (
            <a href={brandHref} className="inline-flex min-h-11 items-center rounded-xs">
              {brand}
            </a>
          ) : (
            brand
          )}
          {aside}
        </div>
      </header>
      <main className={cn("mx-auto flex w-full max-w-[72rem] flex-1 flex-col px-5 sm:px-8", className)}>{children}</main>
      {footer && <footer className="mx-auto w-full max-w-[72rem] px-5 pb-6 pt-2 sm:px-8 sm:pb-8">{footer}</footer>}
    </div>
  );
}

/**
 * La lumière du haut de page : la surface la plus claire du thème (surface-3), donc un voile clair
 * en sombre comme en clair, sans couleur. Le parent pose `relative isolate`.
 */
export function ArrivalLight({ className }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        "pointer-events-none absolute inset-x-0 top-0 -z-10 h-[34rem] max-h-dvh bg-[radial-gradient(ellipse_62%_100%_at_50%_0%,color-mix(in_srgb,var(--color-surface-3)_70%,transparent),transparent_72%)]",
        className
      )}
    />
  );
}

/**
 * Deux colonnes sur grand écran : ce que dit la page à gauche (titre, phrase), ce qu'on y fait à
 * droite (le panneau d'action). Sur téléphone, l'une sous l'autre, dans l'ordre du document.
 */
export function ArrivalSplit({ intro, children }: { intro: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="grid flex-1 content-center items-center gap-x-16 gap-y-9 py-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,25rem)] lg:py-16">
      <div className="min-w-0">{intro}</div>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

const TITLE = {
  // Peu de mots (« Connexion à Cortex ») : le grand titre de la vitrine.
  display: "text-[clamp(2.5rem,6.2vw,4.75rem)] leading-[0.98] tracking-[-0.025em]",
  // Une phrase entière (consentement, erreur) : même police, un cran plus bas pour rester lisible.
  title: "text-[clamp(1.75rem,3.6vw,2.75rem)] leading-[1.08] tracking-[-0.02em]",
} as const;

/** Titre de page en Funnel Display. Jamais en capitales, jamais plus de trois lignes sur téléphone. */
export function ArrivalTitle({
  size = "display",
  className,
  children,
  ...rest
}: React.ComponentProps<"h1"> & { size?: keyof typeof TITLE }) {
  return (
    <h1 className={cn("font-display font-[460] text-ink-1 [overflow-wrap:anywhere] [text-wrap:balance]", TITLE[size], className)} {...rest}>
      {children}
    </h1>
  );
}

/** La phrase sous le titre. */
export function ArrivalLead({ className, children, ...rest }: React.ComponentProps<"p">) {
  return (
    <p className={cn("mt-4 max-w-[34rem] text-[1rem] leading-normal text-ink-2 [text-wrap:pretty] md:text-[1.125rem]", className)} {...rest}>
      {children}
    </p>
  );
}

/** Panneau d'action : une surface et un filet, il masque le champ de points sous les champs. */
export function ArrivalPanel({ className, children, ...rest }: React.ComponentProps<"div">) {
  return (
    <div className={cn("rounded-sm border border-line bg-surface-1 p-5 sm:p-6", className)} {...rest}>
      {children}
    </div>
  );
}

/** Précision (neutre) ou mise en garde (ambre) dans le fil de la page. Une erreur prend `Alert`. */
export function ArrivalNotice({ tone = "neutral", className, ...rest }: React.ComponentProps<"div"> & { tone?: "neutral" | "warning" }) {
  return (
    <div
      className={cn(
        "rounded-sm border p-3 text-[0.8125rem] leading-normal",
        tone === "warning"
          ? "border-[color-mix(in_oklch,var(--color-warning)_45%,transparent)] bg-[color-mix(in_oklch,var(--color-warning)_10%,transparent)] text-ink-1"
          : "border-line bg-wash text-ink-2",
        className
      )}
      {...rest}
    />
  );
}

/** Lien de pied de page : du texte discret, une cible de 44 px au doigt. */
export const ARRIVAL_FOOT_LINK =
  "inline-flex min-h-11 items-center rounded-xs text-[0.8125rem] text-ink-3 underline decoration-line-strong underline-offset-[0.22em] transition-colors duration-quick hover:text-ink-1";
