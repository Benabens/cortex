import { currentCourse } from "@/db/client";
import { q } from "@/db/q";
import { liveSourceHref, sourceHref } from "@/lib/deeplink";
import { courseTeachersOf, ensureIndexSchema } from "@/lib/exam-index";
import { courseTeachersIn, isMockName, jsonArray, sameTeacher } from "@/lib/exam-sessions";

/**
 * CE QUI TOMBE — la seule source des chiffres d'annales d'un cours (27/12/2026, lot 1) : la page
 * Programme (/api/program, via programOverview), l'outil get_study_plan et la note ce-qui-tombe.md
 * lisent tous `whatFalls()`. Aucun modèle ici : l'index des annales (lib/exam-index, une épreuve par
 * session) et les enseignants du cours suffisent.
 *
 * Par type (notion de la carte d'examen) : le nombre d'ÉPREUVES où il tombe (pas d'exercices), celles de
 * mon prof, la part des points dans chaque épreuve (seulement quand le barème de l'épreuve est complet),
 * chaque occurrence avec sa page. Les examens blancs sont listés à part et ne comptent jamais. Les
 * exercices repris à l'identique d'une épreuve à l'autre (blancs compris) sont trouvés sur le texte.
 */

export type FallSession = {
  key: string;
  title: string;
  /** Année de l'épreuve (date de sa page de garde, sinon nom du fichier). */
  year: number | null;
  date: string | null;
  kind: "final" | "midterm";
  /** Examen blanc : à part, hors comptes. */
  mock: boolean;
  /** Enseignants lus sur la page de garde (ou, à défaut, enseignants du cours nommés dans un nom de fichier). */
  teachers: string[];
  /** Épreuve d'un des enseignants du cours ; null quand on ne sait pas (aucun nom lu, ou cours sans enseignant). */
  mine: boolean | null;
  /** Titres des fichiers qui portent la même épreuve (versions, retranscriptions). */
  versions: string[];
  href: string | null;
  solutionHref: string | null;
  /** Barème total de l'épreuve, seulement quand chacun de ses exercices indexés en a un. */
  points: number | null;
  /** Exercices indexés : 0 = épreuve non lue (jamais comptée). */
  exercises: number;
};

export type FallOccurrence = { exerciseId: number; session: string; page: number | null; points: number | null; href: string | null; statement: string | null };

export type FallType = {
  topicId: number;
  label: string;
  /** Épreuves (hors blancs) où ce type tombe. */
  exams: number;
  /** Dont celles de mon prof ; null quand le prof des épreuves est inconnu. */
  myExams: number | null;
  /** Part des points du type dans chaque épreuve touchée (null : barème de l'épreuve incomplet). */
  shares: { session: string; pct: number | null }[];
  occurrences: FallOccurrence[];
  /** Occurrences dans les examens blancs : listées, jamais comptées. */
  mockOccurrences: FallOccurrence[];
  lastYear: number | null;
};

export type FallRepeat = { occurrences: { session: string; page: number | null; exerciseIds: number[] }[] };

export type WhatFalls = {
  /** Toutes les épreuves, blancs compris, de la plus récente à la plus ancienne. */
  sessions: FallSession[];
  /** Épreuves comptées : hors blancs, lues (au moins un exercice indexé). */
  counted: number;
  /** Dont celles de mon prof ; null quand on ne sait pas. */
  myCounted: number | null;
  /** Le cours a des enseignants et au moins une épreuve comptée a un prof connu. */
  teacherKnown: boolean;
  types: FallType[];
  repeats: FallRepeat[];
};

export const EMPTY_FALLS: WhatFalls = { sessions: [], counted: 0, myCounted: null, teacherKnown: false, types: [], repeats: [] };

type ExoRow = { id: number; topicId: number | null; sessionKey: string | null; repeatGroup: number | string | null; examTitle: string | null; examYear: number | string | null; examPage: number | string | null; points: number | string | null; examHref: string | null; statement: string | null };
type SessRow = { key: string; title: string; kind: string; mock: number | string; examYear: number | string | null; examDate: string | null; teachers: string | null; versions: string | null; solutions: string | null; repPath: string | null };

const num = (x: number | string | null | undefined) => (x == null ? null : Number(x));
const files = (json: string | null) => jsonArray(json).filter((v): v is { path: string; title: string } => !!v && typeof v === "object" && typeof (v as { path?: unknown }).path === "string");
const names = (json: string | null) => jsonArray(json).filter((v): v is string => typeof v === "string");

/** Les chiffres d'annales du cours courant. Un cours sans index rend des listes vides. */
export async function whatFalls(): Promise<WhatFalls> {
  await ensureIndexSchema();
  const course = currentCourse();
  const myTeachers = courseTeachersOf(course);
  const exos = await q.all<ExoRow>(
    `SELECT id, topic_id AS "topicId", session_key AS "sessionKey", repeat_group AS "repeatGroup", exam_title AS "examTitle", exam_year AS "examYear", exam_page AS "examPage", points, exam_href AS "examHref", statement
       FROM exam_exercises ORDER BY id`,
  );
  if (!exos.length) return EMPTY_FALLS;
  let sessionRows = await q.all<SessRow>(
    `SELECT session_key AS key, title AS title, kind AS kind, mock AS mock, exam_year AS "examYear", exam_date AS "examDate", teachers AS teachers, versions AS versions, solutions AS solutions, rep_path AS "repPath" FROM exam_sessions`,
  );
  // Index d'avant les épreuves (aucune session écrite) : une épreuve par titre et année, prof d'après le nom seulement.
  const legacyKey = (e: ExoRow) => `t:${e.examTitle ?? ""}|${e.examYear ?? ""}`;
  const known = new Set(sessionRows.map((s) => s.key));
  const orphans = exos.filter((e) => !e.sessionKey || !known.has(e.sessionKey));
  if (orphans.length) {
    const kinds = new Map<string, { type: string; path: string }>();
    try {
      for (const r of await q.all<{ title: string; type: string; path: string }>(`SELECT title AS title, type AS type, path AS path FROM sources WHERE type IN ('final','midterm')`)) if (!kinds.has(r.title)) kinds.set(r.title, r);
    } catch { /* pas de sources */ }
    const seen = new Set<string>();
    for (const e of orphans) {
      const k = legacyKey(e);
      e.sessionKey = k;
      if (seen.has(k)) continue;
      seen.add(k);
      const title = e.examTitle ?? "";
      const src = kinds.get(title);
      sessionRows = [...sessionRows, {
        key: k, title, kind: src?.type === "midterm" ? "midterm" : "final", mock: isMockName(`${src?.path ?? ""} ${title}`) ? 1 : 0,
        examYear: e.examYear, examDate: null, teachers: JSON.stringify(courseTeachersIn(`${src?.path ?? ""} ${title}`, myTeachers)),
        versions: JSON.stringify([{ path: src?.path ?? "", title }]), solutions: "[]", repPath: src?.path ?? null,
      }];
    }
  }
  const topics = await q.all<{ id: number; label: string }>(`SELECT id, label FROM topics ORDER BY id`).catch(() => [] as { id: number; label: string }[]);

  const exosBySession = new Map<string, ExoRow[]>();
  for (const e of exos) { const k = e.sessionKey!; if (!exosBySession.has(k)) exosBySession.set(k, []); exosBySession.get(k)!.push(e); }
  const sessions: FallSession[] = sessionRows.map((s): FallSession => {
    const rows = exosBySession.get(s.key) ?? [];
    const teachers = names(s.teachers);
    const pts = rows.map((r) => num(r.points));
    const sol = files(s.solutions)[0]?.path;
    return {
      key: s.key, title: s.title, year: num(s.examYear), date: s.examDate, kind: s.kind === "midterm" ? "midterm" : "final", mock: Number(s.mock) === 1,
      teachers, mine: !myTeachers.length || !teachers.length ? null : teachers.some((t) => myTeachers.some((m) => sameTeacher(t, m))),
      versions: files(s.versions).map((v) => v.title),
      href: s.repPath ? liveSourceHref(course, sourceHref(course, s.repPath, s.repPath)) : null,
      solutionHref: sol ? liveSourceHref(course, sourceHref(course, sol, sol)) : null,
      points: rows.length && pts.every((p) => p != null && p > 0) ? pts.reduce((a: number, p) => a + (p ?? 0), 0) : null,
      exercises: rows.length,
    };
  }).sort((a, b) => (b.year ?? -1) - (a.year ?? -1) || (b.date ?? "").localeCompare(a.date ?? "") || a.title.localeCompare(b.title));
  const sessionOf = new Map(sessions.map((s) => [s.key, s]));
  const counted = sessions.filter((s) => !s.mock && s.exercises > 0);
  const teacherKnown = myTeachers.length > 0 && counted.some((s) => s.mine !== null);

  const occurrence = (e: ExoRow): FallOccurrence => ({
    exerciseId: Number(e.id), session: e.sessionKey!, page: num(e.examPage), points: num(e.points),
    href: liveSourceHref(course, e.examHref), statement: e.statement,
  });
  const recentFirst = (a: FallOccurrence, b: FallOccurrence) => (sessionOf.get(b.session)?.year ?? -1) - (sessionOf.get(a.session)?.year ?? -1) || (a.page ?? 0) - (b.page ?? 0);
  const types: FallType[] = topics.map((t) => {
    const ofType = exos.filter((e) => Number(e.topicId) === Number(t.id));
    const real = ofType.filter((e) => !sessionOf.get(e.sessionKey!)?.mock);
    const keys = [...new Set(real.map((e) => e.sessionKey!))];
    const shares = keys.map((k) => {
      const total = sessionOf.get(k)?.points ?? null;
      const own = real.filter((e) => e.sessionKey === k).reduce((a, e) => a + (num(e.points) ?? 0), 0);
      return { session: k, pct: total ? Math.round((own / total) * 100) : null };
    });
    const years = keys.map((k) => sessionOf.get(k)?.year).filter((y): y is number => y != null);
    return {
      topicId: Number(t.id), label: t.label, exams: keys.length,
      myExams: teacherKnown ? keys.filter((k) => sessionOf.get(k)?.mine === true).length : null,
      shares, occurrences: real.map(occurrence).sort(recentFirst),
      mockOccurrences: ofType.filter((e) => sessionOf.get(e.sessionKey!)?.mock).map(occurrence).sort(recentFirst),
      lastYear: years.length ? Math.max(...years) : null,
    };
  }).sort((a, b) => b.exams - a.exams || a.label.localeCompare(b.label));

  return {
    sessions, counted: counted.length, myCounted: teacherKnown ? counted.filter((s) => s.mine === true).length : null,
    teacherKnown, types, repeats: repeatsOf(exos),
  };
}

/** Exercices repris (marqués à l'indexation, `repeat_group`) : un groupe par exercice, ses occurrences par épreuve et page. */
function repeatsOf(exos: ExoRow[]): FallRepeat[] {
  const groups = new Map<number, Map<string, { session: string; page: number | null; exerciseIds: number[] }>>();
  for (const e of exos) {
    const g = num(e.repeatGroup);
    if (g == null) continue;
    if (!groups.has(g)) groups.set(g, new Map());
    const k = `${e.sessionKey}|${e.examPage ?? ""}`;
    const at = groups.get(g)!;
    if (!at.has(k)) at.set(k, { session: e.sessionKey!, page: num(e.examPage), exerciseIds: [] });
    at.get(k)!.exerciseIds.push(Number(e.id));
  }
  return [...groups.values()].map((at) => ({ occurrences: [...at.values()] })).filter((r) => new Set(r.occurrences.map((o) => o.session)).size > 1);
}
