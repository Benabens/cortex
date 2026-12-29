import Link from "next/link";
import { Search } from "lucide-react";
import { Wordmark } from "./Logo";
import { CourseSwitcher } from "./CourseSwitcher";
import { NavList } from "./NavList";
import { Countdown } from "./Countdown";
import { ThemeToggle } from "./ThemeToggle";
import { AccountMenu } from "./AccountMenu";
import { GenerationPill } from "@/components/generation/GenerationPill";
import { useTranslations } from "use-intl/react";

/** Lien « Rechercher » en forme de champ : il ouvre la page Recherche (aussi : Ctrl/Cmd + K). */
export function SearchLink({ onNavigate }: { onNavigate?: () => void }) {
  const t = useTranslations("shell");
  return (
    <Link
      href="/recherche"
      onClick={onNavigate}
      className="flex h-9 items-center gap-2.5 rounded-shell bg-wash px-2.5 text-[0.875rem] text-ink-3 transition-colors duration-quick hover:bg-wash-hi hover:text-ink-2 pointer-coarse:h-11"
    >
      <Search className="size-[1.0625rem] shrink-0" strokeWidth={1.75} aria-hidden="true" />
      <span className="truncate">{t("searchPlaceholder")}</span>
    </Link>
  );
}

/**
 * Barre latérale M2 Atelier (dès 1024 px) : marque, puis le bouton du cours ouvert (son panneau de verre liste
 * tous les cours), la recherche, la navigation en trois groupes ; en pied, la génération en cours, « Final dans
 * N j », le thème et le compte. Fond plein et filet à droite ; le verre est réservé au panneau des cours.
 */
export function Sidebar() {
  const t = useTranslations("shell");
  return (
    <aside aria-label={t("navigation")} className="fixed inset-y-0 left-0 z-30 hidden w-rail flex-col gap-3 border-r border-line bg-[var(--rail-bg)] px-3 py-3.5 lg:flex">
      <Link href="/" aria-label={t("home")} className="flex h-9 items-center self-start rounded-shell px-2">
        <Wordmark markSize={24} textSize="1.375rem" gap="0.5rem" />
      </Link>

      {/* Le cours ouvert, en bouton : il ouvre le panneau de verre de tous les cours (choix de Ben, 27/12/2026).
          La liste permanente écrasait la navigation ; le bouton laisse toute la barre tenir sans défiler. */}
      <CourseSwitcher />

      <div className="shrink-0">
        <SearchLink />
      </div>

      <div className="-mx-1 min-h-0 flex-auto overflow-y-auto px-1 pt-1">
        <NavList />
      </div>

      <GenerationPill placement="sidebar" />

      <div className="flex min-h-9 items-center gap-0.5 border-t border-line px-1 pt-2">
        <div className="mr-auto min-w-0">
          <Countdown />
        </div>
        <ThemeToggle size="sm" />
        <AccountMenu placement="above" />
      </div>
    </aside>
  );
}
