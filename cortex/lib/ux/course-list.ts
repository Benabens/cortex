import { APP_TIME_ZONE } from "@/lib/i18n/messages";

/**
 * LISTE DE COURS — ce que partagent la barre latérale, la feuille iPhone et la page Mes cours : l'ordre
 * (prochain final d'abord), le filtre, l'échéance et l'adresse qui porte le cours choisi.
 */
type Listed = { id: string; name: string; short: string; code: string; examDate: string | null };

/** Nombre de cours à partir duquel la liste porte un champ de filtre. */
export const FILTER_FROM = 8;

const DAY = 86_400_000;
const zurichDate = new Intl.DateTimeFormat("en-CA", { timeZone: APP_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" });

/** Jours de calendrier avant le final (0 = aujourd'hui, négatif = passé), null sans date lisible. */
export function daysToFinal(examDate: string | null, now: Date = new Date()): number | null {
  const final = examDate && /^\d{4}-\d{2}-\d{2}/.test(examDate) ? Date.parse(`${examDate.slice(0, 10)}T00:00:00Z`) : NaN;
  if (!Number.isFinite(final)) return null;
  return Math.round((final - Date.parse(`${zurichDate.format(now)}T00:00:00Z`)) / DAY);
}

/** Prochain final d'abord ; ensuite les finals passés (le plus récent d'abord), puis les cours sans date, par nom. */
export function sortCourses<T extends Listed>(courses: readonly T[], now: Date = new Date()): T[] {
  const rank = (days: number | null) => (days === null ? 2 : days < 0 ? 1 : 0);
  return courses
    .map((course) => ({ course, days: daysToFinal(course.examDate, now) }))
    .sort((a, b) =>
      rank(a.days) - rank(b.days)
      || Math.abs(a.days ?? 0) - Math.abs(b.days ?? 0)
      || a.course.name.localeCompare(b.course.name, "fr", { sensitivity: "base", numeric: true }))
    .map(({ course }) => course);
}

const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const compact = (s: string) => plain(s).replace(/[^\p{L}\p{N}]/gu, "");

/** Cours dont le nom ou le code contient chaque mot tapé, sans tenir compte des accents, de la casse ni des tirets. */
export function filterCourses<T extends Listed>(courses: readonly T[], query: string): T[] {
  const words = plain(query).split(/\s+/).map(compact).filter(Boolean);
  if (!words.length) return [...courses];
  return courses.filter((c) => {
    const text = [c.name, c.short, c.code].map(compact).join(" ");
    return words.every((w) => text.includes(w));
  });
}

/** Le cours ouvert après un archivage : le même, ou, si c'est lui qu'on archive, celui du prochain final ("" s'il n'en reste aucun). */
export function courseAfterArchive<T extends Listed>(courses: readonly T[], archivedId: string, current: string, now: Date = new Date()): string {
  if (archivedId !== current) return current;
  return sortCourses(courses.filter((c) => c.id !== archivedId), now)[0]?.id ?? "";
}

/** Paramètres qui désignent un objet du cours quitté (job, série, document, notion…) : ils ne le suivent pas. */
const OF_COURSE = ["job", "sheet", "p", "path", "prefill", "drill", "chapitre", "sortie", "date"];

/** Pages d'UN document d'un cours : dans un autre cours, ce document n'existe pas, on va à la liste. */
const PARENT_PAGE: [RegExp, string][] = [
  [/^\/mock\//, "/examens"],
  [/^\/sources\/locale$/, "/sources"],
];

/** L'adresse courante une fois un autre cours choisi : `?course=` écrit, donc gardé au rechargement et au partage. */
export function courseHref(pathname: string, search: string, courseId: string): string {
  const params = new URLSearchParams(search);
  for (const key of OF_COURSE) params.delete(key);
  params.set("course", courseId);
  const page = PARENT_PAGE.find(([route]) => route.test(pathname))?.[1] ?? pathname;
  return `${page}?${params}`;
}
