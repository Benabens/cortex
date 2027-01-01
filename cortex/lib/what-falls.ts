import { currentCourse } from "@/db/client";
import { q } from "@/db/q";
import { liveSourceHref, sourceHref } from "@/lib/deeplink";
import { courseTeachersOf, ensureIndexSchema } from "@/lib/exam-index";
import { courseTeachersIn, isMockName, jsonArray, sameTeacher } from "@/lib/exam-sessions";
import { rankedRules, type ErrorRule } from "@/lib/method/error-log";
import { readKeyNote } from "@/lib/method/key-notes";
import { localOriginals } from "@/lib/originals/registry";
import { normalize } from "@/lib/text";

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
 *
 * Pour l'écran (lot 2, 28/12/2026) : la part moyenne des points (sur tout, chez mon prof), les rangs des tris
 * « Priorité » et « Mon prof » (règle : `rankFalls`), le type maîtrisé, les erreurs notées (faiblesses et journal
 * d'erreurs, sans modèle : `notedErrors`), les séries que la carte cite pour le type, et l'épreuve dont le PDF est
 * resté sur l'ordinateur. L'écran ne recalcule rien : il lit ces champs.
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
  /** Le PDF de l'épreuve est resté sur l'ordinateur (compte gratuit, lib/originals) : `href` mène à la page qui l'y ouvre. */
  onComputer: boolean;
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
  /** Part moyenne des points (%, arrondie) sur les épreuves comptées dont le barème est complet ; null : aucun barème. */
  avgPct: number | null;
  /** La même sur les épreuves de mon prof ; null : prof inconnu, ou aucune de ses épreuves n'a de barème. */
  myAvgPct: number | null;
  /** Part qui fait le rang « Priorité » : moyenne de `avgPct` et `myAvgPct` (ou `avgPct` seule) ; null : aucun barème. */
  priorityPct: number | null;
  /** Rang dans le tri « Priorité » (1 = d'abord), voir `rankFalls`. */
  rank: number;
  /** Rang dans le tri « Mon prof » (par points, ou par nombre de ses épreuves quand elles n'ont pas de barème) ; null quand le prof des épreuves est inconnu. */
  myRank: number | null;
  /** Maîtrisé (score d'entraînement au seuil) : passe après les types à travailler. */
  mastered: boolean;
  /** Erreurs notées sur ce type (faiblesses, journal d'erreurs) ; [] si rien. */
  errors: string[];
  /** Séries du cours que la carte cite pour ce type. */
  series: { title: string; href: string }[];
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
  /** Épreuves comptées dont le barème est complet (base des pourcentages) ; dont celles de mon prof (null : inconnu). */
  scored: number;
  myScored: number | null;
  types: FallType[];
  repeats: FallRepeat[];
};

export const EMPTY_FALLS: WhatFalls = { sessions: [], counted: 0, myCounted: null, teacherKnown: false, scored: 0, myScored: null, types: [], repeats: [] };

type ExoRow = { id: number; topicId: number | null; sessionKey: string | null; repeatGroup: number | string | null; examTitle: string | null; examYear: number | string | null; examPage: number | string | null; points: number | string | null; examHref: string | null; statement: string | null };
type SessRow = { key: string; title: string; kind: string; mock: number | string; examYear: number | string | null; examDate: string | null; teachers: string | null; versions: string | null; solutions: string | null; repPath: string | null };

const num = (x: number | string | null | undefined) => (x == null ? null : Number(x));
const files = (json: string | null) => jsonArray(json).filter((v): v is { path: string; title: string } => !!v && typeof v === "object" && typeof (v as { path?: unknown }).path === "string");
const names = (json: string | null) => jsonArray(json).filter((v): v is string => typeof v === "string");

/**
 * Les chiffres d'annales du cours courant. Un cours sans index rend des listes vides. `mastered` : les notions
 * maîtrisées (programOverview les connaît), qui passent après les autres dans le tri « Priorité ».
 */
export async function whatFalls(opts: { mastered?: ReadonlySet<number> } = {}): Promise<WhatFalls> {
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
  const onComputer = await localPaths();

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
      onComputer: !!s.repPath && (onComputer.has(s.repPath) || onComputer.has(baseName(s.repPath))),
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
  const counts = topics.map((t) => {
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
  });
  const ranked = rankFalls({ sessions, teacherKnown, types: counts }, opts.mastered ?? new Set());
  const errors = await errorSources();
  const series = await seriesOf(course);
  const types: FallType[] = ranked.types.map((t) => ({ ...t, errors: notedErrors(t.label, errors), series: series.get(t.topicId) ?? [] }))
    .sort((a, b) => b.exams - a.exams || a.label.localeCompare(b.label));

  return {
    sessions, counted: counted.length, myCounted: teacherKnown ? counted.filter((s) => s.mine === true).length : null,
    teacherKnown, scored: ranked.scored, myScored: ranked.myScored, types, repeats: repeatsOf(exos),
  };
}

type RankInput = Pick<FallType, "topicId" | "label" | "exams" | "myExams" | "shares">;
type Ranked = Pick<FallType, "avgPct" | "myAvgPct" | "priorityPct" | "rank" | "myRank" | "mastered">;

/**
 * LA RÈGLE DES TRIS DE L'ÉCRAN (écrite telle quelle à l'écran, messages `falls.rule*`).
 *
 * Part d'un type dans une épreuve = ses points / le barème de l'épreuve (0 s'il n'y tombe pas). Seules les épreuves
 * comptées au barème complet servent : un barème absent n'invente aucun pourcentage. Sans aucun barème, la part
 * devient celle des épreuves où le type tombe (exams / comptées), chez mon prof comme sur tout.
 * - Priorité = moitié la part moyenne sur toutes les épreuves, moitié celle sur les épreuves de mon prof (sans prof
 *   connu, ou sans barème chez lui alors que d'autres en ont : la part sur toutes seule). Un type maîtrisé passe
 *   après tous ceux à travailler. À égalité : le plus d'épreuves, puis l'ordre alphabétique.
 * - Mon prof = la part chez mon prof, puis la part sur tout ; aucun rang quand le prof est inconnu.
 * Les types gardent l'ordre reçu ; `rank` et `myRank` vont de 1 au nombre de types.
 */
export function rankFalls<T extends RankInput>(
  falls: { sessions: FallSession[]; teacherKnown: boolean; types: T[] },
  mastered: ReadonlySet<number>,
): { scored: number; myScored: number | null; types: (T & Ranked)[] } {
  const counted = falls.sessions.filter((s) => !s.mock && s.exercises > 0);
  const mine = falls.teacherKnown ? counted.filter((s) => s.mine === true) : [];
  const scored = counted.filter((s) => s.points != null);
  const myScored = scored.filter((s) => mine.includes(s));
  const byPoints = scored.length > 0;
  const mean = (t: T, over: FallSession[]) => over.reduce((a, s) => a + (t.shares.find((x) => x.session === s.key)?.pct ?? 0), 0) / over.length;
  const presence = (t: T, over: FallSession[]) => (100 * over.filter((s) => t.shares.some((x) => x.session === s.key)).length) / over.length;
  const scores = falls.types.map((t) => {
    const all = byPoints ? mean(t, scored) : counted.length ? presence(t, counted) : 0;
    const my = byPoints ? (myScored.length ? mean(t, myScored) : null) : mine.length ? presence(t, mine) : null;
    // Mon prof sans barème sur ses épreuves : son tri suit là où il l'a posé (jamais mêlé à une part de points).
    const myOrder = my ?? (mine.length ? presence(t, mine) : 0);
    return { t, all, my, myOrder, priority: my == null ? all : (all + my) / 2, mastered: mastered.has(t.topicId) };
  });
  const rankOf = (sorted: typeof scores) => new Map(sorted.map((x, i) => [x.t.topicId, i + 1]));
  const rank = rankOf([...scores].sort((a, b) => Number(a.mastered) - Number(b.mastered) || b.priority - a.priority || b.t.exams - a.t.exams || a.t.label.localeCompare(b.t.label)));
  const myRank = mine.length ? rankOf([...scores].sort((a, b) => b.myOrder - a.myOrder || b.all - a.all || a.t.label.localeCompare(b.t.label))) : null;
  return {
    scored: scored.length,
    myScored: falls.teacherKnown ? myScored.length : null,
    types: scores.map(({ t, all, my, priority, mastered: m }) => ({
      ...t,
      avgPct: byPoints ? Math.round(all) : null,
      myAvgPct: byPoints && my != null ? Math.round(my) : null,
      priorityPct: byPoints ? Math.round(priority) : null,
      rank: rank.get(t.topicId)!,
      myRank: myRank?.get(t.topicId) ?? null,
      mastered: m,
    })),
  };
}

export type ErrorSources = { weaknesses: { topic: string; description: string | null }[]; rules: Pick<ErrorRule, "rule" | "where">[] };

const key = (s: string | null | undefined) => normalize(s ?? "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
/** « Feuille, ex. 3 » → « Feuille » : d'où vient une entrée du journal, sans son numéro d'exercice. */
const sheetOf = (where: string) => where.replace(/,?\s*(?:ex\.?|exercice|exercise|exo)\s*\d+[a-z]?\s*$/iu, "");

/**
 * Les erreurs notées sur un type, sans modèle et sans deviner : une faiblesse dont le sujet est le libellé du type ou y figure en mots entiers
 * (casse et accents ignorés), une règle du journal notée sous ce libellé (« <type>, ex. n », ou le titre de sa section
 * en texte libre). Une faiblesse rend sa note (à défaut son sujet), une règle rend la règle. Rien si rien.
 */
export function notedErrors(label: string, src: ErrorSources): string[] {
  const k = key(label);
  if (!k) return [];
  // Le sujet d'une faiblesse est tapé librement : il vaut s'il EST le libellé, ou s'il y figure en mots entiers
  // et assez long pour désigner ce type (« Théorème de Stokes » dans « Vérifier le théorème de Stokes »).
  const about = (topic: string) => { const w = key(topic); return w === k || (w.length >= 6 && ` ${k} `.includes(` ${w} `)); };
  const out = [
    ...src.weaknesses.filter((w) => about(w.topic)).map((w) => (w.description?.trim() || w.topic).trim()),
    ...src.rules.filter((r) => r.where && key(sheetOf(r.where)) === k).map((r) => r.rule),
  ];
  return [...new Set(out.filter(Boolean))];
}

async function errorSources(): Promise<ErrorSources> {
  const weaknesses = await q.all<{ topic: string; description: string | null }>(`SELECT topic, description FROM weaknesses ORDER BY id`).catch(() => []);
  const log = await readKeyNote("error_log").then((r) => r.note, () => null);
  return { weaknesses, rules: log ? rankedRules(log.content) : [] };
}

/** Les séries citées par la carte pour chaque type (`topics.supports`, clés `series:<id de source>`), avec leur lien. */
async function seriesOf(course: string): Promise<Map<number, { title: string; href: string }[]>> {
  const out = new Map<number, { title: string; href: string }[]>();
  const rows = await q.all<{ id: number; supports: string | null }>(`SELECT id, supports FROM topics WHERE supports IS NOT NULL`).catch(() => []);
  const ids = new Map<number, number[]>();
  for (const r of rows) {
    const sids = jsonArray(r.supports).map((k) => /^series:(\d+)$/.exec(String(k))?.[1]).filter((x): x is string => !!x).map(Number);
    if (sids.length) ids.set(Number(r.id), sids);
  }
  const all = [...new Set([...ids.values()].flat())];
  if (!all.length) return out;
  const srcs = await q.all<{ id: number; title: string; path: string }>(`SELECT id, title, path FROM sources WHERE id IN (${all.map(() => "?").join(",")})`, ...all).catch(() => []);
  const byId = new Map(srcs.map((s) => [Number(s.id), s]));
  for (const [topicId, sids] of ids) {
    const list = sids.map((sid) => byId.get(sid)).filter((s): s is { id: number; title: string; path: string } => !!s?.path)
      .map((s) => ({ title: s.title, href: sourceHref(course, s.path, s.path) }));
    if (list.length) out.set(topicId, list);
  }
  return out;
}

const baseName = (p: string) => p.split("/").pop()?.toLowerCase() ?? "";

/** Chemins (et noms de fichier) des originaux restés sur l'ordinateur ; vide sans registre. */
async function localPaths(): Promise<Set<string>> {
  const rows = await localOriginals("local").catch(() => []);
  return new Set(rows.flatMap((o) => [o.path, baseName(o.path)]));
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
