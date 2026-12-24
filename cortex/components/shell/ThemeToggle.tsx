"use client";

import { Moon, Sun } from "lucide-react";
import { useTheme } from "@/lib/ux/use-theme";
import { useTranslations } from "use-intl/react";
import { cn } from "@/lib/ux/cn";

/**
 * Bascule rapide clair / sombre (pied de la barre latérale, en-tête du téléphone). Fixe un choix
 * explicite (le retour à « Système » se fait dans Compte → Apparence). L'icône montre le thème
 * où l'on va (soleil en sombre, lune en clair, comme la maquette M2) et suit `data-theme` en CSS
 * (globals.css, .theme-icon-*) : la bonne icône dès le premier rendu, sans attendre l'hydratation.
 * `size="sm"` : 28 px à la souris (pied de barre latérale), 44 px au doigt. `md` (en-tête du
 * téléphone) : 44 px.
 */
export function ThemeToggle({ size = "md" }: { size?: "sm" | "md" }) {
  const t = useTranslations("shell");
  const { theme, setPref } = useTheme();
  const light = theme === "light";

  return (
    <button
      type="button"
      onClick={() => setPref(light ? "dark" : "light")}
      aria-label={t("lightTheme")}
      aria-pressed={light}
      title={light ? t("switchDark") : t("switchLight")}
      className={cn(
        "grid shrink-0 place-items-center rounded-shell text-ink-3 transition-colors duration-quick hover:bg-card hover:text-ink-1",
        size === "sm" ? "size-7 pointer-coarse:size-11" : "size-11"
      )}
    >
      <Moon className="theme-icon-moon size-4" strokeWidth={1.75} aria-hidden="true" />
      <Sun className="theme-icon-sun size-4" strokeWidth={1.75} aria-hidden="true" />
    </button>
  );
}
