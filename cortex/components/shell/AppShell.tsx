"use client";

import { useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Sidebar } from "./Sidebar";
import { Topbar } from "./Topbar";
import { MobileNav } from "./MobileNav";
import { CourseHeading, CourseSheet } from "./CourseSheet";
import { CourseNotice } from "./CourseNotice";
import { CourseProvider, useCourse } from "@/lib/ux/api";
import { FirstRunHero } from "@/components/dashboard/FirstRunHero";
import { FirstSteps } from "@/components/dashboard/FirstSteps";
import { GenerationToasts } from "@/components/generation/GenerationPill";
import { LegalLine } from "@/app/compte/BillingPanel";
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
        {pathname === "/tableau-de-bord" && <FirstSteps className="mb-6" />}
        <FirstRunHero />
      </div>
    );
  }
  return <>{children}</>;
}

/** Routes servies SANS la coquille de l'app (barre latérale, topbar, contexte
 *  cours) : elles s'adressent à un visiteur non connecté et portent leur propre
 *  mise en page plein écran (DA sombre de la landing). */
// /oauth : écran de consentement du connecteur MCP, même mise en page plein écran que /login.
// /verify-request, /signout : visiteur sans session (lien envoyé, déconnexion en cours).
// /whats-on-my-exam : outil gratuit sans compte (lib/exam-topics), page et résultats partageables.
// /bienvenue : intro du premier login, plein écran (connectée, mais hors coquille).
// /admin : console du propriétaire, sa propre coquille (app/admin/layout.tsx).
const BARE_ROUTES = ["/login", "/oauth", "/verify-request", "/signout", "/whats-on-my-exam", "/bienvenue", "/admin"];

export function AppShell({ children, legal, legalEnglish, contact }: {
  children: React.ReactNode; legal?: LegalLinks; legalEnglish?: string | null; contact?: string;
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
        <a href="#main-content" className="sr-only fixed left-4 top-4 z-50 rounded-full bg-ink-1 px-5 py-3 text-bg focus:not-sr-only">{t("skip")}</a>
        <Sidebar />
        <MobileNav open={menuOpen} onClose={() => setMenuOpen(false)} />
        <CourseSheet open={coursesOpen} onClose={() => setCoursesOpen(false)} />

        <div className="relative z-10 lg:pl-rail">
          <Topbar onOpenMenu={() => setMenuOpen(true)} />
          <main id="main-content" tabIndex={-1} className="mx-auto w-full max-w-[1240px] px-4 pb-16 pt-6 sm:px-6 lg:px-8 lg:pt-8">
            <CourseHeading open={coursesOpen} onOpen={() => setCoursesOpen(true)} />
            <Body>{children}</Body>
          </main>
          {legal && (
            <footer className="mx-auto w-full max-w-[1240px] px-4 pb-8 sm:px-6 lg:px-8">
              <LegalLine legal={legal} english={legalEnglish} contact={contact} />
            </footer>
          )}
        </div>
        {/* Feuille ouverte : son message d'annulation s'affiche dedans, celui-ci serait sous le voile. */}
        <GenerationToasts>{!coursesOpen && <CourseNotice />}</GenerationToasts>
      </div>
    </CourseProvider>
  );
}
