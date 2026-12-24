import { useId } from "react";
import { cn } from "@/lib/ux/cn";

/**
 * Groupe de champs d'un formulaire de cours (dialecte M2) : le titre et son aide courte à gauche,
 * les champs à droite, un filet entre deux groupes, aucune carte. Au téléphone, une seule colonne :
 * le titre, puis les champs. Le groupe est nommé par son titre (`role="group"`).
 *
 * `note` : une explication longue, sous les champs, là où elle a la place de se lire.
 */
export function FormSection({
  title,
  hint,
  note,
  children,
  className,
}: {
  title: string;
  hint?: string;
  note?: string;
  children: React.ReactNode;
  className?: string;
}) {
  const id = useId();
  return (
    <div
      role="group"
      aria-labelledby={id}
      className={cn(
        "grid gap-x-8 gap-y-4 border-t border-line py-6 first:border-t-0 first:pt-0 md:grid-cols-[11rem_minmax(0,1fr)]",
        className
      )}
    >
      <div className="grid content-start gap-1.5">
        <h2 id={id} className="text-[0.875rem] font-semibold leading-[1.3] text-ink-1">{title}</h2>
        {hint && <p className="text-[0.8125rem] leading-normal text-ink-3">{hint}</p>}
      </div>
      <div className="grid min-w-0 content-start gap-4">
        <div className="grid min-w-0 content-start gap-4 sm:grid-cols-2">{children}</div>
        {note && <p className="max-w-[40rem] text-[0.8125rem] leading-normal text-ink-3">{note}</p>}
      </div>
    </div>
  );
}
