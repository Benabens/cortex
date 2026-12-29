/**
 * Date d'examen : UNE règle pour toutes les entrées qui écrivent `courses.exam_date`
 * (app, outils MCP create_course / update_course, fiche de méthode, import de calendrier).
 * Une date de calendrier réelle AAAA-MM-JJ : mois 01-12, jour existant, 29 février
 * seulement les années bissextiles. Le motif seul laissait passer « 2027-13-45 ».
 */
export function isCalendarDate(input: unknown): input is string {
  if (typeof input !== "string") return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(input);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const real = new Date(Date.UTC(y, mo - 1, d));
  // setUTCFullYear : Date.UTC lit les années 0-99 comme 1900-1999.
  real.setUTCFullYear(y);
  return real.getUTCFullYear() === y && real.getUTCMonth() === mo - 1 && real.getUTCDate() === d;
}
