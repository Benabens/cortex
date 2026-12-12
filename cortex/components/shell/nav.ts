import {
  BookOpenText,
  LayoutDashboard,
  Search,
  ListTree,
  Target,
  ClipboardList,
  Dumbbell,
  Folder,
  NotebookText,
  CalendarRange,
  UserRound,
  type LucideIcon,
} from "lucide-react";

export type NavItem = {
  href: string;
  labelKey: "method" | "dashboard" | "search" | "syllabus" | "weakPoints" | "exams" | "practice" | "folder" | "semester" | "sources" | "account";
  Icon: LucideIcon;
};

/**
 * Icônes de nav — audit POLISH 2026 : une seule famille (lucide), stroke 2,
 * une métaphore par écran, pas de doublon visuel :
 * grille (vue d'ensemble) · loupe · liste hiérarchisée (syllabus) · cible ·
 * presse-papiers coché (examens) · haltère · dossier SIMPLE (le FolderTree
 * doublait la métaphore arbre de Programme et lisait « deux dossiers »).
 * Méthode (accueil) : livre ouvert à texte (des fichiers texte, pas le carnet du Dossier),
 * puis le tableau de bord (grille).
 * Méthode (B24-B25) : carnet (la copie des notes de l'étudiant, pas un
 * dossier de fichiers) · calendrier à plage (toutes les matières jusqu'aux examens).
 */
export const NAV: NavItem[] = [
  { href: "/", labelKey: "method", Icon: BookOpenText },
  { href: "/tableau-de-bord", labelKey: "dashboard", Icon: LayoutDashboard },
  { href: "/recherche", labelKey: "search", Icon: Search },
  { href: "/programme", labelKey: "syllabus", Icon: ListTree },
  { href: "/faiblesses", labelKey: "weakPoints", Icon: Target },
  { href: "/examens", labelKey: "exams", Icon: ClipboardList },
  { href: "/entrainement", labelKey: "practice", Icon: Dumbbell },
  { href: "/cours/dossier", labelKey: "folder", Icon: NotebookText },
  { href: "/semestre", labelKey: "semester", Icon: CalendarRange },
  { href: "/sources", labelKey: "sources", Icon: Folder },
  { href: "/compte", labelKey: "account", Icon: UserRound },
];

export function isActive(pathname: string, href: string) {
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(href + "/");
}
