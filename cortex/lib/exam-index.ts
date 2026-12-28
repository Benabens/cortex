import { currentCourse } from "@/db/client";
import { q } from "@/db/q";
import { pickEnonces } from "@/lib/exam-names";
import { findRepeats, groupSessions, jsonArray, uniqueTeachers, validDate, type ExamSession, type ExerciseUnit, type SessionSource } from "@/lib/exam-sessions";
import { getCourse } from "@/lib/courses";
import { completeText, extractJson } from "@/lib/llm";
import { profile } from "@/lib/course-profile";
import { liveSourceHref, sourceHref } from "@/lib/deeplink";
import { search } from "@/lib/search";
import { MOLD_KINDS, moldTaxonomyBlock, normalizeMold, normalizeFigureKind } from "@/lib/molds";
import { cachedPdfPages } from "@/lib/page-cache";
import path from "node:path";
import { EXAM_SOURCE_DEDUP } from "@/lib/sources";
import { COURSE_MATTER_RULE } from "@/lib/course-grounding";
import { courseLanguageName } from "@/lib/exam-format";
import { pathsOnComputer } from "@/lib/originals/index-only";

/**
 * INDEX EXHAUSTIF exo-par-exo des finals (remplace le résumé tronqué à 16 k).
 *
 * On parcourt CHAQUE final ENTIER (page par page, en vision — aucun cap), on extrait CHAQUE
 * exercice/sous-question, on le classe (topic/méthode/type/piège/archétype) et on calcule DEUX
 * deep-links : `exam_href` (la bonne page du PDF de l'exam) et `course_href` (le passage de cours
 * associé, via la recherche scopée). La partition `topics` est ensuite AGRÉGÉE depuis cet index
 * (vrais comptes → Strassen ×2 visible). Par cours, dans `exam_exercises` (DB du cours courant).
 */

export type ExamExercise = {
  id: number;
  examTitle: string;
  examYear: number | null;
  examPage: number | null;
  topic: string;
  method: string | null;
  exoType: string | null;
  trap: string | null;
  archetype: string | null;
  statement: string | null;
  points: number | null;
  examHref: string | null;
  courseHref: string | null;
  topicId: number | null;
  // capturés À L'INDEXATION (vision) : moule générique + type de figure référencée.
  mold: string | null;
  figureKind: string | null;
};

export async function ensureIndexSchema(): Promise<void> {
  await q.ensureTable("exam_exercises");
  await q.ensureColumns("exam_exercises", ["mold", "figure_kind", "session_key", "repeat_group"]);
  await q.ensureTable("exam_sessions");
}

/**
 * Rend TOUTES les pages (jusqu'à maxPages) d'un PDF d'examen en PNG → {page, rel} (chemin rel au cwd).
 * Images dans le cache des pages (lib/page-cache) : rendues une fois, hors quota, purgées avec l'annale.
 */
export function renderExamPages(course: string, refBasename: string, maxPages = 16): { page: number; rel: string }[] {
  return cachedPdfPages(course, refBasename, maxPages).map((p) => ({ page: p.page, rel: path.relative(process.cwd(), p.abs) }));
}

/** Exporté : l'outil gratuit (lib/exam-topics) extrait avec les mêmes champs. */
export const EXO_SCHEMA = {
  type: "object",
  properties: {
    exercises: {
      type: "array",
      items: {
        type: "object",
        properties: {
          page: { type: "integer", description: "Numéro de page (1-based) où commence cet exercice." },
          topic: { type: "string", description: "Label COURT du sujet/technique, dans la langue du cours (ex. « Strassen / matrix multiplication », « Dijkstra shortest path », « DP — knapsack »)." },
          method: { type: "string", description: "La méthode/technique précise testée." },
          exo_type: { type: "string", description: "Le FORMAT réel de l'exo (QCM à réponse unique, preuve à rédiger, écrire un algo + complexité, remplir un tableau de DP, tracer un parcours…)." },
          trap: { type: "string", description: "Le piège typique / l'idée fausse punie, en une phrase (si visible)." },
          archetype: { type: "string", description: "L'id d'archétype le plus proche dans la liste fournie, ou \"\"." },
          statement: { type: "string", description: "Énoncé fidèle mais COURT (1-3 phrases) — de quoi reconnaître l'exo. Pas la solution." },
          points: { type: "number", description: "Barème de l'exo si indiqué, sinon 0." },
          mold: { type: "string", description: `Le MOULE générique de la question, EXACTEMENT un de : ${MOLD_KINDS.join(" | ")} (le dominant si l'exo en mélange).` },
          figure_kind: { type: ["string", "null"], description: "Si l'exo s'appuie sur une FIGURE visible (courbe, nuage, diagramme, graphe, arbre, automate, table, circuit…) : libellé court générique en anglais de cette figure. Sinon null." },
        },
        required: ["page", "topic", "method", "exo_type", "statement"],
        additionalProperties: false,
      },
    },
  },
  required: ["exercises"],
  additionalProperties: false,
} as const;

/**
 * Schéma de l'indexation : celui des exercices, plus ce que dit la PAGE DE GARDE (date de l'épreuve,
 * enseignants), lus dans le même appel (aucun appel de plus). L'outil gratuit garde `EXO_SCHEMA`.
 */
export const INDEX_SCHEMA = {
  ...EXO_SCHEMA,
  properties: {
    exam_date: { type: ["string", "null"], description: "Date de l'épreuve écrite sur la page de garde, au format AAAA-MM-JJ ; null si aucune date n'y est écrite." },
    teachers: { type: "array", items: { type: "string" }, description: "Noms des enseignants écrits sur la page de garde, tels quels ; [] si aucun nom n'y est écrit. N'invente aucun nom." },
    ...EXO_SCHEMA.properties,
  },
} as const;

/** Ce que l'indexation a lu sur la page de garde d'une épreuve. */
export type CoverInfo = { date: string | null; teachers: string[] };

type RawExo = { page?: number; topic?: string; method?: string; exo_type?: string; trap?: string; archetype?: string; statement?: string; points?: number; mold?: string; figure_kind?: string | null };

/** Construit le lien « passage de cours associé » : recherche scopée (topic+method) → meilleur hit de cours.
 *  Exporté : réutilisé par scripts/index-from-bank.ts (même lien que l'indexation en vision). */
export async function courseHrefFor(course: string, topic: string, method: string | null): Promise<string | null> {
  try {
    const groups = await search(`${topic} ${method ?? ""}`.trim(), 12, "or");
    const flat = groups.flatMap((g) => g.hits.map((h) => ({ ...h, sourceType: g.sourceType })));
    // priorité au matériel de COURS (slides/cours/review/site), pas aux finals eux-mêmes
    const PREF = ["course_pdf", "course", "cours", "review", "site", "serie", "cheatsheet"];
    const best = flat.filter((h) => PREF.includes(h.sourceType)).sort((a, b) => PREF.indexOf(a.sourceType) - PREF.indexOf(b.sourceType))[0]
      || flat.find((h) => h.sourceType !== "final" && h.sourceType !== "midterm");
    if (!best) return null;
    return sourceHref(course, best.sourcePath, best.anchor);
  } catch { return null; }
}

/** Indexe UN examen : rend ses pages, vision → chaque exo, calcule les 2 liens. Résilient (retourne []). */
async function indexOneExam(course: string, src: { path: string; title: string; year: number | null }, step: (m: string, p: number) => void, prog: number, lang: string): Promise<{ rows: Omit<ExamExercise, "id" | "topicId">[]; cover: CoverInfo }> {
  const basename = path.basename(src.path);
  const pages = renderExamPages(course, basename);
  if (!pages.length) { step(`${src.title} : pages non rendues (ignoré)`, prog); return { rows: [], cover: { date: null, teachers: [] } }; }
  const p = profile();
  const archetypeList = p.archetypes.map((a) => `  - id="${a.id}" · ${a.concept} (${a.topics.join(", ")})`).join("\n");
  const prompt = [
    p.qaIntro?.() ?? "Tu es l'équipe enseignante du cours.",
    `Voici TOUTES les pages d'UN vrai examen : « ${src.title} »${src.year ? ` (${src.year})` : ""}. Ouvre-les (outil Read) et lis l'examen EN ENTIER.`,
    ...pages.map((pg) => `  - page ${pg.page} : ${pg.rel}`),
    ``,
    `EXTRAIS CHAQUE exercice / problème / question (et sous-question si elle teste une technique distincte). N'en OUBLIE AUCUN. Pour chacun : la PAGE où il commence, un topic COURT en ${lang} qui nomme le GESTE principal demandé (ce que l'étudiant doit faire, au niveau de la technique et non du chapitre ; un seul, le dominant), la méthode, le format réel (exo_type), le piège, l'archétype le plus proche, un énoncé fidèle COURT, le barème si indiqué, le MOULE générique et le type de figure éventuel.`,
    ``,
    `Lis aussi la PAGE DE GARDE : "exam_date" = la date de l'épreuve qui y est écrite (AAAA-MM-JJ), sinon null ; "teachers" = les noms des enseignants qui y sont écrits, tels quels, sinon []. N'invente rien : ni date déduite du nom du fichier, ni nom déduit du cours.`,
    ``,
    `═══ TAXONOMIE DES MOULES (champ "mold" — un par exo, le dominant) ═══`,
    moldTaxonomyBlock(),
    ``,
    `═══ ARCHÉTYPES (rattache via "archetype", "" si aucun) ═══`,
    archetypeList,
    ``,
    // Une grille d'évaluation classée en annale (HUM-285, 27/10) devenait des « exercices » D1/D2/D3.
    COURSE_MATTER_RULE,
    `  - Un document qui n'est qu'une grille ou des critères d'évaluation, un barème ou des consignes ne contient AUCUN exercice : rends alors { "exercises": [] }.`,
    ``,
    `Réponds UNIQUEMENT avec l'objet JSON { "exam_date": …, "teachers": [ … ], "exercises": [ … ] }. Aucun texte autour.`,
    JSON.stringify(INDEX_SCHEMA, null, 2),
  ].join("\n");
  const dirs = Array.from(new Set(pages.map((pg) => path.dirname(path.resolve(pg.rel)))));
  let raw: RawExo[] = [];
  let cover: CoverInfo = { date: null, teachers: [] };
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const text = await completeText({ prompt, model: "sonnet", timeoutMs: 600_000, addDirs: dirs });
      const parsed = extractJson<{ exercises?: RawExo[]; exam_date?: unknown; teachers?: unknown }>(text);
      raw = parsed?.exercises ?? [];
      cover = {
        date: validDate(parsed?.exam_date),
        teachers: Array.isArray(parsed?.teachers) ? uniqueTeachers(parsed.teachers.filter((t): t is string => typeof t === "string")).slice(0, 6) : [],
      };
      if (raw.length) break;
    } catch (e) {
      step(`${src.title} : extraction échouée${attempt < 2 ? ", réessai" : ", ignoré"} (${(e as Error).message.slice(0, 50)})`, prog);
    }
  }
  const knownArche = new Set(p.archetypes.map((a) => a.id));
  const out: Omit<ExamExercise, "id" | "topicId">[] = [];
  for (const e of raw) {
    const topic = (e.topic ?? "").trim();
    if (!topic) continue;
    const page = Math.max(1, Math.round(Number(e.page) || 1));
    const method = (e.method ?? "").trim() || null;
    out.push({
      examTitle: src.title,
      examYear: src.year,
      examPage: page,
      topic: topic.slice(0, 160),
      method: method?.slice(0, 300) ?? null,
      exoType: (e.exo_type ?? "").slice(0, 200) || null,
      trap: (e.trap ?? "").slice(0, 400) || null,
      archetype: e.archetype && knownArche.has(e.archetype) ? e.archetype : null,
      statement: (e.statement ?? "").slice(0, 600) || null,
      points: Number(e.points) > 0 ? Number(e.points) : null,
      examHref: sourceHref(course, src.path, `${src.path}#page=${page}`),
      courseHref: await courseHrefFor(course, topic, method),
      mold: normalizeMold(e.mold),
      figureKind: normalizeFigureKind(e.figure_kind),
    });
  }
  step(`${src.title} : ${out.length} exo(s) extraits`, prog);
  return { rows: out, cover };
}

/** Exporté : réutilisé par le scan de figures de lib/exam-dna.ts. */
export { pickEnonces };

export type IndexResult = { exams: number; exercises: number };

/**
 * Les annales du cours (une ligne par chemin) avec le texte de leurs pages, page 1 en tête : de quoi
 * les regrouper en épreuves (lib/exam-sessions) sans modèle.
 */
export async function examSourcesWithPages(): Promise<SessionSource[]> {
  await q.ensureTable("sources");
  await q.ensureTable("items");
  const rows = await q.all<{ id: number; path: string; title: string; year: number | string | null; kind: string }>(
    `SELECT id, path, title, year, type AS kind FROM sources WHERE type IN ('final','midterm') AND ${EXAM_SOURCE_DEDUP}
     ORDER BY (year IS NULL), year, title`,
  );
  if (!rows.length) return [];
  const items = await q.all<{ sid: number; anchor: string | null; text: string | null; id: number }>(
    `SELECT source_id AS sid, anchor, text, id FROM items WHERE source_id IN (${rows.map(() => "?").join(",")}) ORDER BY id`,
    ...rows.map((r) => r.id),
  );
  const pageOf = (a: string | null) => Number(/#page=(\d+)/.exec(a ?? "")?.[1] ?? 0);
  const bySource = new Map<number, { page: number; text: string }[]>();
  for (const it of items) {
    if (!bySource.has(Number(it.sid))) bySource.set(Number(it.sid), []);
    bySource.get(Number(it.sid))!.push({ page: pageOf(it.anchor), text: it.text ?? "" });
  }
  return rows.map((r) => ({
    path: r.path, title: r.title, year: r.year == null ? null : Number(r.year), kind: r.kind,
    pages: (bySource.get(Number(r.id)) ?? []).sort((a, b) => a.page - b.page).map((p) => p.text),
  }));
}

/** Les enseignants déclarés d'un cours (« mon prof ») ; [] pour un cours inconnu. */
export function courseTeachersOf(course: string): string[] {
  try { return getCourse(course).profs ?? []; } catch { return []; }
}

/** Les épreuves du cours courant (regroupement sans modèle), d'après ses enseignants déclarés. */
export async function currentSessions(): Promise<ExamSession[]> {
  return groupSessions(await examSourcesWithPages(), courseTeachersOf(currentCourse()));
}

type SessionRow = { key: string; title: string; kind: string; mock: number; examYear: number | null; examDate: string | null; teachers: string[]; versions: { path: string; title: string }[]; solutions: { path: string; title: string }[]; repPath: string };

/**
 * Indexe CHAQUE ÉPREUVE du cours (une session : versions et corrigé ensemble, lib/exam-sessions), exo par
 * exo, en un appel par épreuve — celui qui lit aussi sa page de garde (date, enseignants). Écrit les
 * épreuves dans `exam_sessions` et rattache chaque exercice à la sienne (`session_key`). Résilient.
 */
export async function indexExamExercises(opts: { onStep?: (m: string, p: number) => void } = {}): Promise<IndexResult> {
  await ensureIndexSchema();
  const step = opts.onStep ?? (() => {});
  const course = currentCourse();
  const sessions = await currentSessions();
  // Annale dont l'original est resté sur l'ordinateur d'un compte gratuit (lib/originals) : ses
  // pages ne se relisent plus, son index exercice par exercice reste EN PLACE (jamais effacé puis
  // réécrit : un job tué entre les deux le perdrait, sans original pour le refaire).
  const onComputer = await pathsOnComputer();
  const kept = new Map<string, number>();
  const exams: (SessionSource & { session: ExamSession })[] = [];
  for (const s of sessions) {
    // Le fichier lu pour l'épreuve : une version déjà indexée qui ne se relit plus est gardée telle quelle ;
    // sinon le représentant s'il se relit, sinon une autre version lisible ; sinon le représentant (pages non lues).
    const pool = s.versions.length ? s.versions : s.solutions;
    let file = s.rep, rowsKept = 0;
    for (const v of pool.filter((x) => onComputer.has(x.path))) {
      const n = Number((await q.get<{ n: number | string }>(`SELECT count(*) n FROM exam_exercises WHERE exam_title = ?`, v.title))?.n ?? 0);
      if (n > rowsKept) { file = v; rowsKept = n; }
    }
    if (!rowsKept && onComputer.has(s.rep.path)) file = pool.find((v) => !onComputer.has(v.path)) ?? s.rep;
    if (onComputer.has(file.path)) kept.set(file.title, rowsKept);
    exams.push({ ...file, session: s });
  }
  // Ce que la page de garde disait à la passe précédente : gardé pour une épreuve qui ne se relit plus.
  const before = new Map<string, { examDate: string | null; teachers: string | null }>();
  for (const r of await q.all<{ key: string; examDate: string | null; teachers: string | null }>(`SELECT session_key AS key, exam_date AS "examDate", teachers AS teachers FROM exam_sessions`)) before.set(r.key, r);
  // Index reconstruit à chaque passe, y compris quand il n'y a plus d'annale : une source
  // reclassée (grille d'évaluation de HUM-285, d'abord classée midterm) n'y laisse rien.
  const keptTitles = [...kept.keys()];
  if (keptTitles.length) await q.run(`DELETE FROM exam_exercises WHERE exam_title NOT IN (${keptTitles.map(() => "?").join(",")})`, ...keptTitles);
  else await q.exec(`DELETE FROM exam_exercises`);
  const written: SessionRow[] = [];
  const lang = exams.length ? await courseLanguageName() : "";
  let total = 0;
  for (let i = 0; i < exams.length; i++) {
    const e = exams[i];
    const s = e.session;
    const prog = 8 + Math.round((i / exams.length) * 82);
    const previous = kept.get(e.title);
    let cover: CoverInfo = { date: null, teachers: [] };
    let rows: Omit<ExamExercise, "id" | "topicId">[] = [];
    if (previous !== undefined) {
      step(previous
        ? `${e.title} : fichier sur ton ordinateur, index précédent gardé (${previous} exercices)`
        : `${e.title} : fichier sur ton ordinateur, pages non lues. Renvoie-le depuis Sources pour l'indexer exercice par exercice.`, prog);
      const old = before.get(s.key);
      cover = { date: validDate(old?.examDate), teachers: jsonArray(old?.teachers).filter((t): t is string => typeof t === "string") };
      total += previous;
    } else {
      step(`Indexation ${i + 1}/${exams.length} : ${e.title}…`, prog);
      try { ({ rows, cover } = await indexOneExam(course, e, step, prog, lang)); } catch (err) { step(`${e.title} : ignoré (${(err as Error).message.slice(0, 50)})`, prog); }
    }
    // Année : la date de la page de garde (lue par le modèle, sinon par le code), sinon le nom du fichier.
    const date = cover.date ?? s.date;
    const year = date ? Number(date.slice(0, 4)) : s.year;
    // Enseignants : ceux que la page de garde du fichier lu nomme, sinon un enseignant du cours nommé dans son
    // nom ou sa page de garde ; plus ceux des autres versions du même examen (un examen donné à deux sections).
    const own = cover.teachers.length ? cover.teachers : s.teachersByPath[e.path] ?? [];
    const teachers = uniqueTeachers([...own, ...s.versions.filter((v) => v.path !== e.path).flatMap((v) => s.teachersByPath[v.path] ?? [])]);
    written.push({
      key: s.key, title: e.title, kind: s.kind, mock: s.mock ? 1 : 0, examYear: year, examDate: date, teachers,
      versions: s.versions.map((v) => ({ path: v.path, title: v.title })), solutions: s.solutions.map((v) => ({ path: v.path, title: v.title })), repPath: e.path,
    });
    await q.tx(async () => {
      if (previous !== undefined) await q.run(`UPDATE exam_exercises SET session_key = ?, exam_year = ? WHERE exam_title = ?`, s.key, year, e.title);
      for (const r of rows) {
        await q.run(
          `INSERT INTO exam_exercises (exam_title, exam_year, exam_page, topic, method, exo_type, trap, archetype, statement, points, exam_href, course_href, mold, figure_kind, session_key) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          r.examTitle, year, r.examPage, r.topic, r.method, r.exoType, r.trap, r.archetype, r.statement, r.points, r.examHref, r.courseHref, r.mold, r.figureKind, s.key,
        );
      }
    });
    total += rows.length;
  }
  const repeats = await markRepeats(exams);
  if (repeats) step(`${repeats} exercice(s) repris à l'identique d'une épreuve à l'autre`, 91);
  await q.tx(async () => {
    await q.exec(`DELETE FROM exam_sessions`);
    for (const w of written) {
      await q.run(
        `INSERT INTO exam_sessions (session_key, title, kind, mock, exam_year, exam_date, teachers, versions, solutions, rep_path) VALUES (?,?,?,?,?,?,?,?,?,?)`,
        w.key, w.title, w.kind, w.mock, w.examYear, w.examDate, JSON.stringify(w.teachers), JSON.stringify(w.versions), JSON.stringify(w.solutions), w.repPath,
      );
    }
  });
  if (!exams.length) { step("Aucun final ingéré : index vide.", 100); return { exams: 0, exercises: 0 }; }
  step(`Index : ${total} exos sur ${exams.length} examens`, 92);
  return { exams: exams.length, exercises: total };
}

/**
 * EXERCICES REPRIS À L'IDENTIQUE, sans modèle : chaque exercice indexé est le texte de ses pages dans le
 * fichier lu pour son épreuve (de sa page de départ à la veille de l'exercice suivant) ; des épreuves
 * différentes (blancs compris) dont des exercices se recouvrent (lib/exam-sessions `findRepeats`) partagent
 * un même `repeat_group`. Calculé ici, une fois par indexation, pour que la lecture des chiffres reste légère.
 * Rend le nombre d'exercices marqués.
 */
async function markRepeats(exams: (SessionSource & { session: ExamSession })[]): Promise<number> {
  const units: (ExerciseUnit & { ids: number[] })[] = [];
  for (const e of exams) {
    if (!e.pages.length) continue;
    const rows = await q.all<{ id: number | string; page: number | string | null }>(`SELECT id, exam_page AS page FROM exam_exercises WHERE session_key = ?`, e.session.key);
    const pageOf = (r: { page: number | string | null }) => Math.max(1, Number(r.page) || 1);
    const starts = [...new Set(rows.map(pageOf))].sort((a, b) => a - b);
    starts.forEach((p, i) => {
      const end = Math.max(p, (starts[i + 1] ?? e.pages.length + 1) - 1);
      units.push({ session: e.session.key, page: p, text: e.pages.slice(p - 1, end).join("\n"), ids: rows.filter((r) => pageOf(r) === p).map((r) => Number(r.id)) });
    });
  }
  const groups = findRepeats(units);
  let marked = 0;
  await q.tx(async () => {
    await q.exec(`UPDATE exam_exercises SET repeat_group = NULL WHERE repeat_group IS NOT NULL`);
    for (const [k, g] of groups.entries()) {
      const ids = g.flatMap((u) => u.ids);
      marked += ids.length;
      if (ids.length) await q.run(`UPDATE exam_exercises SET repeat_group = ? WHERE id IN (${ids.map(() => "?").join(",")})`, k + 1, ...ids);
    }
  });
  return marked;
}


// ---------------- Requêtes sur l'index ----------------

export async function indexStats(): Promise<{ exercises: number; exams: number }> {
  await ensureIndexSchema();
  const exercises = (await q.get<{ n: number }>(`SELECT count(*) n FROM exam_exercises`))!.n;
  const exams = (await q.get<{ n: number }>(`SELECT count(DISTINCT exam_title) n FROM exam_exercises`))!.n;
  return { exercises, exams };
}

/** Les exos indexés rattachés à un type (par topic_id). */
export async function exercisesForTopic(topicId: number): Promise<ExamExercise[]> {
  await ensureIndexSchema();
  const rows = await q.all<any>(
    `SELECT id, exam_title AS "examTitle", exam_year AS "examYear", exam_page AS "examPage", topic, method, exo_type AS "exoType", trap, archetype, statement, points, exam_href AS "examHref", course_href AS "courseHref", topic_id AS "topicId", mold, figure_kind AS "figureKind"
     FROM exam_exercises WHERE topic_id = ? ORDER BY (exam_year IS NULL), exam_year, exam_page`,
    topicId,
  );
  const course = currentCourse();
  return rows.map((r) => ({ ...r, examHref: liveSourceHref(course, r.examHref), courseHref: liveSourceHref(course, r.courseHref) }));
}
