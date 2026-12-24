import { cn } from "@/lib/ux/cn";
import { Wordmark } from "@/components/shell/Logo";
import { ArrivalLight, ArrivalTitle } from "./ArrivalFrame";
import { KeepTheme } from "./KeepTheme";

// Dans la coquille (page connectée), l'écran vit dans la colonne de contenu (`#main-content`) :
// la barre latérale porte déjà le logotype et le fond. Hors coquille (outil gratuit, connexion),
// il occupe la page entière et pose lui-même le logotype et la lumière du haut. Le choix se fait
// en CSS, par l'ancêtre : la même page sert les deux cas sans rien savoir de la session.
const IN_SHELL_HIDDEN = "[#main-content_&]:hidden";

/**
 * Impasse : page introuvable ou erreur de rendu. Ce qui s'est passé, en une phrase, et la sortie
 * (les boutons passés en enfants). Titre en Funnel Display, aligné à gauche comme le reste de
 * l'app ; pas de carte.
 */
export function ArrivalDeadEnd({
  code,
  title,
  description,
  reference,
  children,
}: {
  /** Code court affiché au-dessus du titre (« 404 »). */
  code?: string;
  title: string;
  description: string;
  /** Référence de l'erreur, à citer au support. */
  reference?: string | null;
  children: React.ReactNode;
}) {
  return (
    <div className="relative isolate flex min-h-dvh flex-col [#main-content_&]:min-h-[62vh]">
      <KeepTheme />
      <ArrivalLight className={IN_SHELL_HIDDEN} />
      <div className={cn("mx-auto w-full max-w-[72rem] px-5 pt-5 sm:px-8 sm:pt-7", IN_SHELL_HIDDEN)}>
        <div className="flex min-h-11 items-center">
          <Wordmark markSize={26} textSize="1.2rem" />
        </div>
      </div>
      <div className="mx-auto flex w-full max-w-[72rem] flex-1 flex-col justify-center px-5 py-12 sm:px-8 [#main-content_&]:mx-0 [#main-content_&]:px-0">
        {code && <p className="mb-3 font-data text-[0.875rem] text-ink-3">{code}</p>}
        <ArrivalTitle size="title">{title}</ArrivalTitle>
        <p className="mt-4 max-w-[34rem] text-[1rem] leading-normal text-ink-2 [text-wrap:pretty]">{description}</p>
        {reference && <p className="mt-3 text-[0.8125rem] tabular-nums text-ink-3">{reference}</p>}
        <div className="mt-7 flex flex-wrap gap-3">{children}</div>
      </div>
    </div>
  );
}
