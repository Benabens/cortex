import {
  LayoutDashboard,
  ListTree,
  Target,
  ClipboardList,
  Dumbbell,
  Search,
  Folder,
  UserRound,
  NotebookText,
  CalendarRange,
  BookOpenText,
  type LucideIcon,
} from "lucide-react";

export type NavLabelKey =
  | "method"
  | "dashboard"
  | "search"
  | "syllabus"
  | "weakPoints"
  | "exams"
  | "practice"
  | "folder"
  | "semester"
  | "sources"
  | "account";

export type NavItem = {
  href: string;
  labelKey: NavLabelKey;
  Icon: LucideIcon;
};

export type NavGroup = {
  key: "revise" | "track" | "settings";
  labelKey: "groupRevise" | "groupTrack" | "groupSettings";
  items: NavItem[];
};

/**
 * Navigation M2 Atelier : trois groupes. « Réviser » d'abord (la boucle Méthode, Programme,
 * Faiblesses, Examens, Entraînement, par étapes de la Méthode quand le compte en a une),
 * « Suivre » ensuite (où j'en suis, retrouver quelque chose), « Réglages » en dernier.
 * Toute entrée ajoutée ici apparaît dans la barre latérale ET dans le tiroir du téléphone.
 */
export const NAV_GROUPS: NavGroup[] = [
  {
    key: "revise",
    labelKey: "groupRevise",
    items: [
      { href: "/", labelKey: "method", Icon: BookOpenText },
      { href: "/programme", labelKey: "syllabus", Icon: ListTree },
      { href: "/faiblesses", labelKey: "weakPoints", Icon: Target },
      { href: "/examens", labelKey: "exams", Icon: ClipboardList },
      { href: "/entrainement", labelKey: "practice", Icon: Dumbbell },
    ],
  },
  {
    key: "track",
    labelKey: "groupTrack",
    items: [
      { href: "/tableau-de-bord", labelKey: "dashboard", Icon: LayoutDashboard },
      { href: "/recherche", labelKey: "search", Icon: Search },
      // Le dossier est le livrable du cours (un par cours, payant) : rangé avec le suivi.
      { href: "/cours/dossier", labelKey: "folder", Icon: NotebookText },
      // Vue transverse du semestre : rangée loin des écrans du cours ouvert, qu'elle dépasse.
      { href: "/semestre", labelKey: "semester", Icon: CalendarRange },
    ],
  },
  {
    key: "settings",
    labelKey: "groupSettings",
    items: [
      { href: "/sources", labelKey: "sources", Icon: Folder },
      { href: "/compte", labelKey: "account", Icon: UserRound },
    ],
  },
];

/** Toutes les entrées, à plat, dans l'ordre des groupes. */
export const NAV: NavItem[] = NAV_GROUPS.flatMap((g) => g.items);

/**
 * Barre d'onglets du téléphone : cinq écrans, ceux qu'on ouvre en révisant. Les six autres
 * pages restent à un geste, dans le tiroir (bouton menu de l'en-tête).
 */
export const MOBILE_TABS: NavItem[] = NAV_GROUPS[0].items;

/** Routes servies SANS la coquille de l'app (barre latérale, bandeau, contexte du cours) :
 *  elles s'adressent à un visiteur non connecté ou portent leur propre mise en page. */
// /oauth : écran de consentement du connecteur MCP, même mise en page plein écran que /login.
// /verify-request, /signout : visiteur sans session (lien envoyé, déconnexion en cours).
// /whats-on-my-exam : outil gratuit sans compte (lib/exam-topics), page et résultats partageables.
// /bienvenue : intro du premier login, plein écran (connectée, mais hors coquille).
// /admin : console du propriétaire, sa propre coquille (app/admin/layout.tsx).
// /desinscription : lien signé d'un mail de relance, ouvert sans session (lib/relances/routes).
export const BARE_ROUTES = ["/login", "/oauth", "/verify-request", "/signout", "/whats-on-my-exam", "/bienvenue", "/admin", "/desinscription"];

const under = (pathname: string, href: string) => pathname === href || pathname.startsWith(href + "/");

/** Pages d'une entrée de navigation rangées sous une autre adresse : un sujet ouvert est un examen. */
const ALSO_UNDER: Record<string, string> = { "/examens": "/mock" };

export function isActive(pathname: string | null, href: string): boolean {
  if (!pathname) return false;
  if (href === "/") return pathname === "/";
  return under(pathname, href) || (href in ALSO_UNDER && under(pathname, ALSO_UNDER[href]));
}

/** Libellé de la page courante pour le fil d'Ariane : espace de traduction et clé. */
export type Crumb =
  | { ns: "nav"; key: NavLabelKey }
  | { ns: "shell"; key: "manageCourses" }
  | { ns: "revisionPage" | "reportsPage" | "qa"; key: "title" };

/**
 * Page courante du fil d'Ariane. Une sous-page porte le nom de son entrée de navigation
 * (/compte/assistants est « Compte », un examen ouvert est « Examens ») ; les pages hors
 * navigation reprennent leur propre titre. Inconnue : pas de libellé plutôt qu'un faux.
 */
export function crumbFor(pathname: string | null): Crumb | null {
  const item = NAV.find((i) => isActive(pathname, i.href));
  if (item) return { ns: "nav", key: item.labelKey };
  if (isActive(pathname, "/cours")) return { ns: "shell", key: "manageCourses" };
  if (isActive(pathname, "/revision")) return { ns: "revisionPage", key: "title" };
  if (isActive(pathname, "/signalements")) return { ns: "reportsPage", key: "title" };
  if (isActive(pathname, "/qa")) return { ns: "qa", key: "title" };
  return null;
}

/** Pages qui ne parlent pas du cours ouvert (compte, liste des cours, semestre, signalements, planche /qa). */
const COURSE_FREE = ["/cours", "/compte", "/semestre", "/signalements", "/qa"];

/** Le fil d'Ariane n'affiche le code du cours que là où la page en dépend. */
export function courseScoped(pathname: string | null): boolean {
  if (isActive(pathname, "/cours/dossier")) return true;
  return !COURSE_FREE.some((p) => isActive(pathname, p));
}
