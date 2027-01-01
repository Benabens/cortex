import type { AnnalesGenre } from "@/lib/exam-format";
import { currentCourse } from "@/db/client";
import { q } from "@/db/q";
import { coursePaths, DEFAULT_COURSE } from "@/lib/courses";
import { examKind, examKindInHeader, examNumber, examYear, isNotAnExamName, isSolutionName, withoutSolutions } from "@/lib/exam-names";
import fs from "node:fs";
import path from "node:path";

/** Ce que la base dit d'une annale (`sources.type`, `sources.year` : le choix de l'étudiant, sinon l'import). */
export type AnnaleMeta = { kind: string | null; year: number | null };

/**
 * ANNALE MODÈLE de la mise en page (lib/exam-layout-survey), de l'étalon visuel (lib/course-vision)
 * et des extraits à imiter (lib/exam `gatherContext`) : l'examen blanc ressemble à la DERNIÈRE
 * épreuve du cours, pas à la première par ordre alphabétique (28/12/2026 : un vieux final en QCM
 * de 2014 donnait sa forme au final rédigé de 2025).
 *
 * Une seule règle, sur les PDF de `refs/` (`files`, noms de fichier) :
 *  - le GENRE et l'ANNÉE de chacun viennent d'abord de la base (`meta`, par nom : `annalesMeta`),
 *    du nom à défaut (lib/exam-names) ; un genre que ni l'une ni l'autre ne dit reste inconnu ;
 *  - les énoncés seulement (un corrigé ne vient que s'il n'y a que des corrigés : il mêle
 *    solutions et énoncé), sans ce que son nom dit n'être pas une épreuve (« final-project »,
 *    sauf s'il ne reste rien d'autre) ;
 *  - le genre préparé d'abord (`currentExamGenre` ; un final sans genre), puis les genres
 *    inconnus (ils peuvent être du genre préparé), puis l'autre genre : un document au genre
 *    inconnu ne passe jamais devant une épreuve connue du genre préparé, même plus récent ;
 *  - dans chaque groupe, l'année la plus récente d'abord (sans année : après les datées) ; à
 *    égalité, le numéro d'épreuve le plus grand (« Midterm 2 » après « Midterm 1 »), puis le nom
 *    par ordre de code (stable, indépendant de la locale et de l'ordre du dossier).
 * Le relevé prend la première qui se lit et dont la forme se relève, et garde son nom.
 */
export function modelAnnales(files: string[], genre: AnnalesGenre | null, meta: ReadonlyMap<string, AnnaleMeta> = new Map()): string[] {
  const wanted = genre ?? "final";
  const exams = files.filter((f) => !isNotAnExamName(f));
  const rows = withoutSolutions(exams.length ? exams : files, (f) => f).map((f) => {
    const m = meta.get(f);
    const year = m?.year ?? examYear(f);
    const kind = m?.kind === "final" || m?.kind === "midterm" ? m.kind : examKind(f);
    return { f, year, group: kind === wanted ? 0 : kind === null ? 1 : 2, n: examNumber(year, f) ?? 0 };
  });
  return rows
    .sort((a, b) =>
      a.group - b.group
      || (b.year ?? -1) - (a.year ?? -1)
      || b.n - a.n
      || (a.f < b.f ? -1 : a.f > b.f ? 1 : 0))
    .map((r) => r.f);
}

/**
 * Genre et année que la BASE donne aux fichiers `files` de `refs/` du cours courant, par nom de
 * fichier. Un fichier `refs/<nom>` a sa ligne `sources` de même chemin (lib/sources `refSource`
 * l'écrit ainsi ; la plus ancienne si une ré-ingestion l'a dupliquée : `EXAM_SOURCE_DEDUP`).
 *  - genre : le choix de l'étudiant (`exam_labels`, lib/reclassify) ; sinon un partiel rangé en base ;
 *    sinon un final seulement si le nom ou la zone de titre le dit. L'import range « final » par
 *    défaut ce dont ni le nom ni le titre ne disent rien (`examKindFromHeader`) : ce genre-là n'est
 *    pas une déclaration, il reste inconnu (null) ;
 *  - année : celle de l'étudiant, sinon celle de la ligne.
 * Un fichier sans ligne (pas encore indexé) n'y est pas : la règle prend son nom, et c'est dit une
 * fois par process. Une base illisible rend une table vide, jamais une erreur : la mise en page ne
 * bloque pas une préparation. Mêmes requêtes sous SQLite et Postgres (alias en `AS`).
 */
export async function annalesMeta(files: string[]): Promise<Map<string, AnnaleMeta>> {
  const out = new Map<string, AnnaleMeta>();
  if (!files.length) return out;
  const paths = files.map((f) => `refs/${f}`);
  const ph = paths.map(() => "?").join(",");
  try {
    await q.ensureTable("sources");
    await q.ensureTable("items");
    await q.ensureTable("exam_labels");
    const labels = new Map((await q.all<{ path: string; kind: string | null; year: number | string | null }>(
      `SELECT path AS path, kind AS kind, year AS year FROM exam_labels WHERE path IN (${ph})`, ...paths,
    )).map((l) => [l.path, l] as const));
    const rows = await q.all<{ path: string; type: string | null; year: number | string | null; head: string | null }>(
      `SELECT s.path AS path, s.type AS type, s.year AS year,
         (SELECT i.text FROM items i WHERE i.source_id = s.id ORDER BY i.id LIMIT 1) AS head
       FROM sources s WHERE s.path IN (${ph}) ORDER BY s.id`,
      ...paths,
    );
    for (const r of rows) {
      const name = r.path.slice("refs/".length);
      if (out.has(name)) continue;
      const label = labels.get(r.path);
      const declared = label?.kind === "final" || label?.kind === "midterm" ? label.kind : null;
      const kind = declared ?? (r.type === "midterm" ? "midterm" : examKind(name) ?? examKindInHeader(r.head ?? ""));
      out.set(name, { kind, year: yearOf(label?.year) ?? yearOf(r.year) });
    }
  } catch (e) {
    console.warn(`[exam-layout-model] genre et année des annales illisibles en base, repli sur les noms : ${(e as Error).message}`);
    return out;
  }
  const unlinked = files.filter((f) => !out.has(f));
  const key = unlinked.join("|");
  if (unlinked.length && !UNLINKED_SAID.has(key)) {
    UNLINKED_SAID.add(key);
    console.warn(`[exam-layout-model] sans ligne en base (genre et année tirés du nom) : ${unlinked.join(", ")}`);
  }
  return out;
}
const UNLINKED_SAID = new Set<string>();

/** Une année lue en base (Postgres peut la rendre en chaîne), ou null. */
function yearOf(v: number | string | null | undefined): number | null {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** PDF de `refs/` d'un cours, sans les corrigés (sauf s'il n'y a qu'eux), triés par nom. */
export function refPdfNames(course: string): string[] {
  try {
    return withoutSolutions(fs.readdirSync(coursePaths(course).refsDir).filter((f) => /\.pdf$/i.test(f)), (f) => f).sort();
  } catch { return []; }
}

/** Dernier ordre établi par cours (`refsByModelRule`), pour qui le lit en synchrone (lib/course-vision). */
const ORDERS = new Map<string, string[]>();
const ORDERS_MAX = 64;

/**
 * PDF de `refs/` du cours courant dans l'ordre de la règle du modèle (`modelAnnales`), genre et année
 * lus en base (`annalesMeta`), sans corrigé ni ce qui n'est pas une épreuve ; `model` (l'annale
 * relevée, `layout.model`) d'abord s'il est donné. Le relevé, les images et les extraits partent de
 * cet ordre. Le dernier calculé est gardé (`knownRefsOrder`) : la résolution du format
 * (lib/exam-format) et la préparation (lib/format) le tiennent à jour.
 */
export async function refsByModelRule(genre: AnnalesGenre | null, model: string | null = null): Promise<string[]> {
  const course = currentCourse();
  if (course === DEFAULT_COURSE) return [];
  const pdfs = refPdfNames(course);
  const order = [...new Set([...(model && pdfs.includes(model) ? [model] : []), ...modelAnnales(pdfs, genre, await annalesMeta(pdfs))])];
  ORDERS.delete(course);
  ORDERS.set(course, order);
  if (ORDERS.size > ORDERS_MAX) ORDERS.delete(ORDERS.keys().next().value!);
  return order;
}

/** Le dernier ordre de `refsByModelRule` pour `course` dans ce process, ou null s'il n'a pas encore été établi. */
export function knownRefsOrder(course: string): string[] | null {
  return ORDERS.get(course) ?? null;
}

/**
 * Extraits d'annales à imiter (lib/exam `gatherContext`), dans l'ordre de la même règle
 * (`modelAnnales`) : l'annale modèle relevée d'abord (`layout.model`, celle dont l'examen prend la
 * mise en page), puis les autres énoncés, puis les corrigés, puis le reste ; à rang égal, l'ordre
 * reçu. Genre et année : `meta` (la base, `annalesMeta`) pour les fichiers qu'elle connaît, sinon
 * ceux de la ligne.
 */
export function modelFirst<R extends { path: string | null; type: string; year?: number | string | null }>(
  rows: R[], model: string | null, genre: AnnalesGenre | null, meta: ReadonlyMap<string, AnnaleMeta> = new Map(),
): R[] {
  const name = (r: R) => (r.path ? path.basename(r.path) : "");
  const all = new Map<string, AnnaleMeta>(meta);
  for (const r of rows) if (r.path && !all.has(name(r))) all.set(name(r), { kind: r.type, year: yearOf(r.year) });
  const names = [...new Set(rows.filter((r) => r.path).map(name))];
  const solutions = names.filter((f) => isSolutionName(f));
  const order = [...new Set([...(model ? [model] : []), ...modelAnnales(names, genre, all), ...modelAnnales(solutions, genre, all)])];
  const rank = (r: R) => {
    const k = order.indexOf(name(r));
    return k < 0 ? order.length : k;
  };
  return rows.map((r, k) => ({ r, k })).sort((a, b) => rank(a.r) - rank(b.r) || a.k - b.k).map((x) => x.r);
}

/**
 * Extraits d'annales à imiter d'un cours (hors cs-202, figé) : ceux des annales de référence
 * `refs` (chemins `exam_refs`), sinon de tous les finals et partiels, dans l'ordre de `modelFirst`
 * avec le genre et l'année de la base. Le modèle (ligne `refs/<model>`) et le genre préparé passent
 * devant dès la requête : sans cela, un corrigé ou un partiel plus récent aux extraits nombreux
 * remplirait la limite sans lui. CASE et `IS NULL` plutôt qu'un booléen en DESC (Postgres met les
 * NULL en tête d'un DESC, SQLite en queue) ; alias en `AS` (« year » est un mot clé de Postgres).
 */
export async function annaleExtracts(refs: string[], model: string | null, genre: AnnalesGenre | null): Promise<{ src: string; text: string }[]> {
  const where = refs.length ? `s.path IN (${refs.map(() => "?").join(",")}) AND length(i.text) > 120` : `s.type IN ('final','midterm')`;
  const rows = await q.all<{ src: string; path: string | null; type: string; year: number | string | null; text: string }>(
    `SELECT s.title AS src, s.path AS path, s.type AS type, s.year AS year, i.text AS text FROM items i JOIN sources s ON s.id = i.source_id
     WHERE ${where}
     ORDER BY CASE WHEN s.path = ? THEN 0 ELSE 1 END, CASE WHEN s.type = ? THEN 0 ELSE 1 END,
       (s.year IS NULL), s.year DESC, RANDOM() LIMIT 40`,
    ...refs, model ? `refs/${model}` : "", genre ?? "final",
  );
  const inRefs = [...new Set(rows.flatMap((r) => (r.path?.startsWith("refs/") ? [r.path.slice("refs/".length)] : [])))];
  return modelFirst(rows, model, genre, await annalesMeta(inRefs)).map((r) => ({ src: r.src, text: r.text }));
}
