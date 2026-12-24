"use client";

import { useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Sidebar } from "./Sidebar";
import { Topbar } from "./Topbar";
import { MobileNav } from "./MobileNav";
import { TabBar } from "./TabBar";
import { BARE_ROUTES } from "./nav";
import { CourseHeading, CourseSheet } from "./CourseSheet";
import { CourseNotice } from "./CourseNotice";
import { CourseProvider, useCourse } from "@/lib/ux/api";
import { FirstRunHero } from "@/components/dashboard/FirstRunHero";
import { FirstSteps } from "@/components/dashboard/FirstSteps";
import { GenerationToasts } from "@/components/generation/GenerationPill";
import { LegalLine } from "@/components/shell/LegalLine";
import { RedesignNotice } from "@/components/shell/RedesignTour";
import type { LegalLinks } from "@/lib/legal";
import { useTranslations } from "use-intl/react";

/**
 * PREMIER LANCEMENT — un compte sans aucun cours n'a rien à voir sur les sept
 * écrans (tous scopés à un cours). Plutôt que sept états vides différents, la
 * coquille substitue ici l'invitation à créer sa matière. La gestion des cours
 * et du compte, la console admin du propriétaire et la page Méthode (l'accueil, « / »)
 * restent accessibles : elles ne nécessitent pas de matière existante.
 */
function Body({ children }: { children: React.ReactNode }) {
  const { empty } = useCourse();
  const pathname = usePathname();
  const independentOfCourse = pathname === "/" || ["/cours", "/compte", "/admin"].some(
    (route) => pathname === route || pathname?.startsWith(route + "/")
  );
  if (empty && !independentOfCourse) {
    return (
      <div className="w-full max-w-[46rem]">
        <FirstRunHero />
        {pathname === "/tableau-de-bord" && <FirstSteps className="mt-7" />}
      </div>
    );
  }
  return <>{children}</>;
}

export function AppShell({ children, legal, legalEnglish, contact, redesignNotice = null }: {
  children: React.ReactNode; legal?: LegalLinks; legalEnglish?: string | null; contact?: string;
  /** Compte que la visite du nouveau design attend (lib/onboarding/redesign-notice), sinon null. */
  redesignNotice?: string | null;
}) {
  const t = useTranslations("shell");
  const [menuOpen, setMenuOpen] = useState(false);
  const [coursesOpen, setCoursesOpen] = useState(false);
  const router = useRouter();
  const shellPathname = usePathname();

  const bare = !!shellPathname && BARE_ROUTES.some(
    (p) => shellPathname === p || shellPathname.startsWith(p + "/")
  );

  // ⌘K / Ctrl+K → recherche (raccourci conservé, plus affiché nulle part : décision du 28/09)
  useEffect(() => {
    if (bare) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        router.push("/recherche");
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [router, bare]);

  // Les hooks précèdent ce retour pour conserver leur ordre lors des navigations.
  // Hors session, la page de connexion ne charge pas /api/courses.
  if (bare) return <>{children}</>;

  return (
    <CourseProvider>
      <div className="relative min-h-dvh overflow-x-clip">
        <a href="#main-content" className="sr-only fixed left-4 top-4 z-50 rounded-xs bg-primary px-4 py-3 text-[0.875rem] font-medium text-on-primary focus:not-sr-only">{t("skip")}</a>
        <Sidebar />
        <MobileNav open={menuOpen} onClose={() => setMenuOpen(false)} />
        <CourseSheet open={coursesOpen} onClose={() => setCoursesOpen(false)} />

        {/* Sous 1024 px, la colonne réserve la place de la barre d'onglets et de l'encoche du bas. */}
        <div className="relative z-10 pb-[calc(var(--shell-tabs)+env(safe-area-inset-bottom))] lg:pb-0 lg:pl-rail">
          <Topbar onOpenMenu={() => setMenuOpen(true)} />
          <main id="main-content" tabIndex={-1} className="shell-x w-full max-w-[78rem] pb-8 pt-4 lg:pb-12 lg:pt-5">
            <CourseHeading open={coursesOpen} onOpen={() => setCoursesOpen(true)} />
            <Body>{children}</Body>
          </main>
          {legal && (
            <footer className="shell-x w-full max-w-[78rem] pb-6">
              <LegalLine legal={legal} english={legalEnglish} contact={contact} />
            </footer>
          )}
        </div>
        <TabBar />
        {/* Feuille ouverte : son message d'annulation s'affiche dedans, celui-ci serait sous le voile. */}
        <GenerationToasts>{!coursesOpen && <CourseNotice />}</GenerationToasts>
        <RedesignNotice noticeFor={redesignNotice} />
      </div>
    </CourseProvider>
  );
}
