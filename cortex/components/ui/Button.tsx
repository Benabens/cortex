import Link from "next/link";
import { Loader2 } from "lucide-react";
import { cn } from "@/lib/ux/cn";

type Variant = "primary" | "secondary" | "ghost" | "subtle" | "danger";
type Size = "sm" | "md" | "lg";

// Angles à 4 px, jamais de pilule. La pression rétrécit à peine (scale .97, coupée si
// l'utilisateur demande moins de mouvement : le fond pressé reste) ; rien ne bouge au survol.
const base =
  "relative inline-flex items-center justify-center gap-2 font-medium whitespace-nowrap select-none " +
  "rounded-xs transition-[scale,background-color,border-color,color] duration-quick ease-out " +
  "focus-visible:outline-2 focus-visible:outline-accent-hi focus-visible:outline-offset-2 " +
  "active:scale-[0.97] motion-reduce:active:scale-100 disabled:pointer-events-none disabled:opacity-50";

const variants: Record<Variant, string> = {
  // Principal : le bleu Cortex plein, texte blanc, le même partout (jetons --color-primary*).
  // Ni dégradé, ni lueur. Un seul par écran.
  primary:
    "text-on-primary bg-primary border border-transparent " +
    "hover:bg-primary-hover active:bg-primary-active",
  // Secondaire : la carte active et un filet.
  secondary:
    "text-ink-1 bg-card-active border border-line " +
    "hover:border-line-strong hover:bg-line-strong active:bg-line-strong",
  // Discret : du texte, un voile au survol.
  ghost: "text-ink-2 border border-transparent hover:bg-card hover:text-ink-1 active:bg-card-active",
  // Ancien « subtle » : conservé pour les écrans qui l'appellent, proche du discret avec un filet.
  subtle: "text-ink-2 bg-wash border border-line hover:bg-wash-hi hover:text-ink-1 active:bg-wash-hi",
  // Danger : une action qui détruit (supprimer, révoquer). Contour rouge, jamais un aplat.
  danger:
    "text-danger-hi bg-transparent border border-[color-mix(in_oklch,var(--color-danger)_45%,transparent)] " +
    "hover:bg-[color-mix(in_oklch,var(--color-danger)_12%,transparent)] " +
    "active:bg-[color-mix(in_oklch,var(--color-danger)_18%,transparent)]",
};

// sm : 32 px à la souris, 44 px au doigt (maquette M2). md : 44 px partout.
const sizes: Record<Size, string> = {
  sm: "h-8 px-3 text-[0.8125rem] pointer-coarse:h-11 pointer-coarse:min-w-11",
  md: "h-11 px-5 text-[0.875rem]",
  lg: "h-12 px-6 text-[0.9375rem]",
};

/** Les classes d'un bouton, pour un élément qui n'est ni <button> ni lien (un <summary> qui ouvre un volet). */
export const buttonClass = (variant: Variant = "secondary", size: Size = "md", className?: string) =>
  cn(base, variants[variant], sizes[size], className);

type StyleProps = {
  variant?: Variant;
  size?: Size;
  /** Shows a spinner and disables interaction. Buttons only (not links). */
  loading?: boolean;
  className?: string;
  children: React.ReactNode;
};

type ButtonProps = StyleProps &
  React.ComponentPropsWithRef<"button"> & { href?: undefined };
type AnchorProps = StyleProps &
  Omit<React.AnchorHTMLAttributes<HTMLAnchorElement>, "href"> & { href: string };

/**
 * Bouton, ou lien qui en a l'allure quand `href` est donné. Une route d'API (export, facture) y est
 * un <a> simple : <Link> la préchargerait, donc l'appellerait sans clic, dès qu'elle approche de
 * l'écran (tests/ui-api-links.test.ts).
 */
export function Button({
  variant = "secondary",
  size = "md",
  loading = false,
  className,
  children,
  ...rest
}: ButtonProps | AnchorProps) {
  const classes = buttonClass(variant, size, className);

  if ("href" in rest && typeof rest.href === "string") {
    const link = rest as AnchorProps;
    if (link.href.startsWith("/api/")) return <a className={classes} {...link}>{children}</a>;
    return <Link className={classes} {...link}>{children}</Link>;
  }
  const { disabled, ...btnRest } = rest as ButtonProps;
  return (
    <button
      className={classes}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...btnRest}
    >
      {loading && <Loader2 className="size-4 animate-spin" strokeWidth={2} aria-hidden="true" />}
      {children}
    </button>
  );
}

/**
 * Bouton d'icône seule (retirer, fermer, supprimer) : 32 px à la souris, 44 px au doigt. Le nom est
 * obligatoire : l'icône ne dit rien à un lecteur d'écran.
 */
export function IconButton({ className, ...rest }: React.ComponentPropsWithRef<"button"> & { "aria-label": string }) {
  return (
    <button
      type="button"
      className={cn(
        "grid size-8 shrink-0 place-items-center rounded-xs text-ink-3 transition-[scale,background-color,color] duration-quick ease-out " +
          "hover:bg-card-active hover:text-ink-1 active:scale-[0.97] motion-reduce:active:scale-100 " +
          "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-hi " +
          "disabled:pointer-events-none disabled:opacity-50 pointer-coarse:size-11",
        className
      )}
      {...rest}
    />
  );
}
