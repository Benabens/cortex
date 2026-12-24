import { AlertTriangle, Check, CloudOff } from "lucide-react";
import { cn } from "@/lib/ux/cn";

/**
 * Message d'erreur encadré, là où l'action vient d'échouer. `offline` : ce n'est pas une erreur,
 * la connexion manque (ambre, nuage barré). Le message dit quoi faire ; un échec de chargement d'écran prend `LoadError`.
 */
export function Alert({ offline = false, className, children }: {
  offline?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  const Icon = offline ? CloudOff : AlertTriangle;
  return (
    <div
      role="alert"
      className={cn(
        "flex items-start gap-2.5 rounded-sm border p-3 text-[0.8125rem] leading-normal text-ink-1",
        offline
          ? "border-[color-mix(in_oklch,var(--color-warning)_45%,transparent)] bg-[color-mix(in_oklch,var(--color-warning)_10%,transparent)]"
          : "border-[color-mix(in_oklch,var(--color-danger)_45%,transparent)] bg-[color-mix(in_oklch,var(--color-danger)_10%,transparent)]",
        className
      )}
    >
      <Icon className={cn("mt-0.5 size-4 shrink-0", offline ? "text-warning" : "text-danger-hi")} strokeWidth={1.75} aria-hidden="true" />
      <div className="min-w-0 [overflow-wrap:anywhere]">{children}</div>
    </div>
  );
}

/** Résultat d'une action en une ligne, sans cadre : une coche bleue, ou un triangle et l'erreur en rouge. */
export function StatusLine({ tone = "ok", className, children }: {
  tone?: "ok" | "error";
  className?: string;
  children: React.ReactNode;
}) {
  const failed = tone === "error";
  const Icon = failed ? AlertTriangle : Check;
  return (
    <p
      {...(failed ? { role: "alert" } : { "aria-live": "polite" })}
      className={cn("flex items-start gap-1.5 text-[0.8125rem] leading-normal", failed ? "text-danger-hi" : "text-ink-1", className)}
    >
      <Icon className={cn("mt-0.5 size-4 shrink-0", !failed && "text-accent-hi")} strokeWidth={failed ? 1.75 : 2.25} aria-hidden="true" />
      <span className="min-w-0 [overflow-wrap:anywhere]">{children}</span>
    </p>
  );
}
