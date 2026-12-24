import { useId } from "react";
import Link from "next/link";
import { ArrowRight, ChevronDown, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/ux/cn";

/**
 * Carte de base : une surface et un filet, pas d'ombre. `interactive` pour une tuile cliquable :
 * au survol (souris seulement) le filet et le fond se renforcent, rien ne se déplace.
 */
export function Panel({
  className,
  interactive = false,
  children,
  ...rest
}: React.ComponentProps<"div"> & { interactive?: boolean }) {
  return (
    <div className={cn("d2-card", className)} data-interactive={interactive ? "" : undefined} {...rest}>
      {children}
    </div>
  );
}

/** Titre de section (14 px, demi-gras), une aide facultative et un lien « voir tout ». */
export function SectionHeader({
  title,
  hint,
  action,
  className,
}: {
  title: string;
  hint?: string;
  action?: { label: string; href: string };
  className?: string;
}) {
  return (
    <div className={cn("mb-3 flex items-end justify-between gap-4", className)}>
      <div>
        <h2 className="text-[0.875rem] font-semibold leading-[1.3] text-ink-1">{title}</h2>
        {hint && <p className="mt-0.5 text-[0.8125rem] text-ink-3">{hint}</p>}
      </div>
      {action && (
        <Link
          href={action.href}
          className="-mx-2 -my-3 inline-flex min-h-11 shrink-0 items-center gap-1 whitespace-nowrap rounded-xs px-2 text-[0.8125rem] font-medium text-ink-3 transition-colors duration-quick hover:text-accent-hi focus-visible:text-accent-hi"
        >
          {action.label}
          <ArrowRight className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
        </Link>
      )}
    </div>
  );
}

type RowBase = {
  /** `line` : ligne de tableau séparée par un filet. `item` : entrée de liste à angles doux (deux panneaux). */
  variant?: "line" | "item";
  /** L'entrée ouverte ou choisie : fond de carte active et filet. */
  selected?: boolean;
  className?: string;
  children: React.ReactNode;
};
type RowDiv = RowBase & Omit<React.ComponentProps<"div">, "children" | "className"> & { href?: undefined };
type RowLink = RowBase & Omit<React.AnchorHTMLAttributes<HTMLAnchorElement>, "href" | "children" | "className"> & { href: string };
type RowButton = RowBase & Omit<React.ComponentProps<"button">, "children" | "className" | "type"> & { as: "button"; href?: undefined };

/**
 * Ligne de liste ou de tableau. Sans `href`, un conteneur neutre (les actions sont dedans) ;
 * avec `href`, la ligne entière est un lien ; avec `as="button"`, c'est un bouton (choisir une
 * entrée sans changer de page, dans la liste d'un `TwoPane`). Lien et bouton prennent un voile
 * au survol de la souris.
 */
export function Row({ variant = "line", selected = false, className, children, ...rest }: RowDiv | RowLink | RowButton) {
  const classes = cn(
    "flex min-w-0 items-center gap-3 text-[0.875rem]",
    variant === "line"
      ? "min-h-11 border-t border-line px-2 py-2 first:border-t-0"
      : "min-h-11 rounded-sm px-3 py-[0.7rem]",
    selected ? "bg-card-active text-ink-1" : "text-ink-2",
    selected && variant === "item" && "shadow-[inset_0_0_0_1px_var(--color-line)]",
    className
  );
  if ("href" in rest && typeof rest.href === "string") {
    return (
      <Link
        className={cn(classes, "transition-colors duration-quick", !selected && "hover:bg-card hover:text-ink-1")}
        aria-current={selected ? "true" : undefined}
        {...(rest as Omit<RowLink, keyof RowBase>)}
      >
        {children}
      </Link>
    );
  }
  if ("as" in rest && rest.as === "button") {
    const { as: Tag, ...button } = rest;
    return (
      <Tag
        type="button"
        className={cn(classes, "w-full text-left transition-colors duration-quick", !selected && "hover:bg-card hover:text-ink-1")}
        aria-current={selected ? "true" : undefined}
        {...button}
      >
        {children}
      </Tag>
    );
  }
  return (
    <div className={classes} {...(rest as Omit<RowDiv, keyof RowBase>)}>
      {children}
    </div>
  );
}

/** Ce qu'un champ reçoit de son `Field` : à poser tel quel sur l'`Input`, le `Select` ou le `Textarea`. */
export type FieldControl = {
  id: string;
  "aria-describedby"?: string;
  "aria-invalid"?: true;
};

/**
 * Champ de formulaire : libellé au-dessus, aide facultative, erreur dessous. Le champ lui-même
 * est rendu par l'enfant, qui reçoit l'id et les attributs ARIA à lui donner :
 * `<Field label="Nom">{(control) => <Input {...control} />}</Field>`.
 */
export function Field({
  label,
  hint,
  error,
  children,
  className,
}: {
  label: string;
  hint?: string;
  error?: string | null;
  children: (control: FieldControl) => React.ReactNode;
  className?: string;
}) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const describedBy = [hint ? hintId : null, error ? errorId : null].filter(Boolean).join(" ");
  const control: FieldControl = { id };
  if (describedBy) control["aria-describedby"] = describedBy;
  if (error) control["aria-invalid"] = true;
  return (
    <div className={cn("grid gap-1.5", className)}>
      <label htmlFor={id} className="text-[0.8125rem] font-medium text-ink-1">{label}</label>
      {children(control)}
      {hint && <p id={hintId} className="text-[0.8125rem] leading-normal text-ink-3">{hint}</p>}
      {error && <p id={errorId} role="alert" className="text-[0.8125rem] leading-normal text-danger-hi">{error}</p>}
    </div>
  );
}

// Champs : un filet, un voile d'encre, angles à 8 px. Le focus est le contour bleu de l'app.
const controlBase =
  "w-full rounded-sm border border-line-strong bg-wash px-3 text-[0.875rem] text-ink-1 " +
  "placeholder:text-ink-3 transition-colors duration-quick hover:border-ink-3 " +
  "disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-danger";

export function Input({ className, ...rest }: React.ComponentProps<"input">) {
  return <input className={cn(controlBase, "h-10 pointer-coarse:h-11", className)} {...rest} />;
}

export function Select({ className, children, ...rest }: React.ComponentProps<"select">) {
  // h-fit : dans une grille qui étire ses lignes, l'enveloppe garde la hauteur du champ et le
  // chevron reste centré dessus.
  return (
    <span className="relative block h-fit">
      <select className={cn(controlBase, "h-10 appearance-none pr-9 pointer-coarse:h-11", className)} {...rest}>
        {children}
      </select>
      <ChevronDown
        className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-ink-3"
        strokeWidth={1.75}
        aria-hidden="true"
      />
    </span>
  );
}

export function Textarea({ className, rows = 4, ...rest }: React.ComponentProps<"textarea">) {
  return <textarea rows={rows} className={cn(controlBase, "resize-y py-2.5 leading-relaxed", className)} {...rest} />;
}

/**
 * État vide : ce qui manque, pourquoi, et l'action pour commencer (dans `children`).
 * Un cadre en pointillé, pas une carte : rien n'est encore là. `titleAs="h2"` quand l'état vide
 * tient lieu de section entière, pour que le titre reste dans le plan de la page.
 */
export function EmptyState({
  title,
  titleAs: Title = "p",
  hint,
  Icon,
  children,
  className,
}: {
  title: string;
  titleAs?: "p" | "h2";
  hint?: string;
  Icon?: LucideIcon;
  children?: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-col items-center gap-1.5 rounded-sm border border-dashed border-line-strong px-6 py-10 text-center",
        className
      )}
    >
      {Icon && <Icon className="mb-1.5 size-5 text-ink-3" strokeWidth={1.75} aria-hidden="true" />}
      <Title className="text-[0.9375rem] font-medium text-ink-1">{title}</Title>
      {hint && <p className="max-w-[26rem] text-[0.875rem] leading-normal text-ink-3">{hint}</p>}
      {children && <div className="mt-3 flex flex-wrap items-center justify-center gap-2">{children}</div>}
    </div>
  );
}

/** Squelette de chargement : donne la forme du contenu attendu (`className` porte la taille). */
export function Skeleton({ className }: { className?: string }) {
  return <span aria-hidden="true" className={cn("skeleton block", className)} />;
}

/**
 * Barre de progression, en bleu (la progression est un des emplois du bleu). `value` de 0 à 1.
 * Avec `label`, c'est une vraie barre de progression pour les lecteurs d'écran ; sans, un décor
 * à côté d'un chiffre déjà écrit.
 */
export function ProgressBar({
  value,
  label,
  thin = false,
  className,
}: {
  value: number;
  label?: string;
  thin?: boolean;
  className?: string;
}) {
  const ratio = Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
  const a11y = label
    ? { role: "progressbar", "aria-valuemin": 0, "aria-valuemax": 100, "aria-valuenow": Math.round(ratio * 100), "aria-label": label }
    : { "aria-hidden": true };
  return (
    <span className={cn("gen-track w-full", thin && "gen-track-thin", className)} {...a11y}>
      <span className="gen-fill" style={{ transform: `scaleX(${ratio})` }} />
    </span>
  );
}
