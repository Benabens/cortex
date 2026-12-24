"use client";

import Link from "next/link";
import { Menu } from "lucide-react";
import { useTranslations } from "use-intl/react";
import { Breadcrumb } from "./Breadcrumb";
import { CortexMark } from "./CortexMark";
import { ThemeToggle } from "./ThemeToggle";
import { GenerationPill } from "@/components/generation/GenerationPill";

/**
 * Bandeau collant du contenu. Grand écran : le fil d'Ariane seul (recherche, génération, thème
 * et compte vivent dans la barre latérale). Téléphone et tablette : symbole (retour à l'accueil),
 * fil d'Ariane, pastille de génération compacte, thème, et le menu qui ouvre le tiroir avec
 * tout le reste (cours, recherche, onze pages, compte). Ces commandes n'existent qu'au doigt :
 * 44 px de zone tactile chacune, l'icône gardant sa taille. Le filet du bas est une ombre
 * interne, pas une bordure : la boîte de contenu garde ses 44 px.
 */
export function Topbar({ onOpenMenu }: { onOpenMenu: () => void }) {
  const t = useTranslations("shell");
  return (
    <header className="shell-x sticky top-0 z-20 flex h-[calc(var(--shell-bar)+env(safe-area-inset-top))] items-center gap-1.5 bg-bg pt-[env(safe-area-inset-top)] shadow-[inset_0_-1px_0_var(--color-line)]">
      <Link
        href="/"
        aria-label={t("home")}
        className="-ml-2.5 grid size-11 shrink-0 place-items-center rounded-shell text-ink-1 lg:hidden"
      >
        <CortexMark size={20} />
      </Link>
      <Breadcrumb className="flex-1" />
      <div className="-mr-2.5 flex shrink-0 items-center lg:hidden">
        <GenerationPill placement="topbar" />
        <ThemeToggle />
        <button
          type="button"
          onClick={onOpenMenu}
          aria-label={t("openMenu")}
          className="grid size-11 place-items-center rounded-shell text-ink-2 transition-colors duration-quick hover:bg-card hover:text-ink-1"
        >
          <Menu className="size-[1.125rem]" strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>
    </header>
  );
}
