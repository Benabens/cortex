import Link from "next/link";
import { Wordmark } from "./Logo";
import { CoursePicker } from "./CoursePicker";
import { NavList } from "./NavList";
import { useCourse } from "@/lib/ux/api";
import { cn } from "@/lib/ux/cn";

/**
 * Rail gauche. Volontairement SANS footer profil/streak : le back ne fournit
 * ni profil ni série de jours — on n'affiche que ce qui est nourri (honnêteté).
 * En haut, la liste des cours (choix de Ben, 21/12/2026) ; dessous, les pages, fixes.
 */
export function Sidebar() {
  const { courses } = useCourse();
  return (
    <aside
      className="fixed inset-y-0 left-0 z-30 hidden w-rail flex-col border-r border-line lg:flex"
      // Dégradé surface → fond en sombre, blanc plein en clair (--rail-bg, globals.css).
      style={{ background: "var(--rail-bg)" }}
    >
      <div className="flex h-16 items-center px-5">
        <Link
          href="/"
          className="inline-flex min-h-11 items-center rounded-md focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2"
        >
          <Wordmark />
        </Link>
      </div>

      {/* Les cours prennent la place que la navigation laisse, et défilent seuls : c'est eux qui rétrécissent
          sur un écran bas (coefficient de rétrécissement sans commune mesure), jamais les pages. */}
      <div
        className={cn(
          "mx-2.5 flex flex-col rounded-xl border border-line bg-(--picker-bg) p-1.5 [--picker-bg:var(--color-surface-1)] [--picker-max:26rem]",
          courses.length > 2 ? "min-h-44 shrink-[9999]" : "shrink-0",
        )}
      >
        <CoursePicker />
      </div>

      {/* Plus d'intitulé « Espace de travail » : la position de la nav suffit (anti-slop 2026-09). */}
      <div className="mt-3 min-h-0 flex-auto overflow-y-auto px-3 pb-3">
        <NavList />
      </div>
    </aside>
  );
}
