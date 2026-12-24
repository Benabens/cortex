import Link from "next/link";
import { Search } from "lucide-react";
import { Wordmark } from "./Logo";
import { CoursePicker } from "./CoursePicker";
import { NavList } from "./NavList";
import { Countdown } from "./Countdown";
import { ThemeToggle } from "./ThemeToggle";
import { AccountMenu } from "./AccountMenu";
import { GenerationPill } from "@/components/generation/GenerationPill";
import { useCourse } from "@/lib/ux/api";
import { cn } from "@/lib/ux/cn";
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
 * Barre latérale M2 Atelier (dès 1024 px) : marque, puis la liste des cours (permanente, choix de Ben du
 * 21/12/2026), la recherche, la navigation en trois groupes ; en pied, la génération en cours, « Final dans
 * N j », le thème et le compte. Fond plein et filet à droite, sans verre ni ombre.
 */
export function Sidebar() {
  const t = useTranslations("shell");
  const { courses } = useCourse();
  return (
    <aside aria-label={t("navigation")} className="fixed inset-y-0 left-0 z-30 hidden w-rail flex-col gap-3 border-r border-line bg-[var(--rail-bg)] px-3 py-3.5 lg:flex">
      <Link href="/" aria-label={t("home")} className="flex h-9 items-center self-start rounded-shell px-2">
        <Wordmark markSize={24} textSize="1.375rem" gap="0.5rem" />
      </Link>

      {/* Les cours prennent la place que la navigation laisse et défilent seuls : sur un écran bas, c'est
          eux qui rétrécissent (coefficient sans commune mesure), jamais les pages. Plancher de 13rem :
          filtre et pied compris, deux lignes restent visibles, donc le cours ouvert et sa marge de
          défilement, même quand la navigation (plus haute qu'avant) prend tout le reste. */}
      <div
        // Premier arrêt de l'annonce du nouveau design, dès qu'il y a de quoi changer de cours.
        data-tour={courses.length > 1 ? "courses" : undefined}
        className={cn(
          "flex flex-col rounded-sm border border-line bg-(--picker-bg) p-1 [--picker-bg:var(--rail-bg)] [--picker-max:26rem]",
          courses.length > 2 ? "min-h-52 shrink-[9999]" : "shrink-0",
        )}
      >
        <CoursePicker />
      </div>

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
