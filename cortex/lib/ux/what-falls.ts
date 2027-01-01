/**
 * CE QUI TOMBE, L'ÉCRAN (lot 2, 28/12/2026) — ce que la page Programme montre des chiffres d'annales.
 *
 * Aucune part ni aucun rang n'est calculé ici : comptes, parts des points, rangs « Priorité » et « Mon prof », type
 * maîtrisé, erreurs notées et séries viennent tels quels de lib/what-falls (seuls deux totaux d'affichage sont faits
 * ici : les points d'une case de la frise et le nombre de questions lues) (la seule source, partagée avec get_study_plan et
 * ce-qui-tombe.md). Ce module range ces chiffres pour l'écran : colonnes de la frise (une par épreuve comptée, de la
 * plus ancienne à la plus récente), lignes triées par le rang reçu et groupées, ronds, panneau de détail, exercices
 * repris, et l'épreuve qu'on garde pour un examen blanc (énoncés masqués, comptes gardés). Chaque élément cliquable
 * a une cible ; sans cible, il n'est pas rendu cliquable.
 */
import type { FallOccurrence, FallSession, FallType, WhatFalls } from "@/lib/what-falls";
import { trainHref } from "@/lib/ux/next-up";

export type FallSort = "priority" | "mine" | "chapter";

/** Une colonne de la frise : une épreuve comptée (jamais un blanc). */
export type FallColumn = { key: string; label: string; title: string; year: number | null; mine: boolean; teachers: string[] };

export type FallCell =
  | { session: string; label: string; hit: false; mine: boolean }
  | { session: string; label: string; hit: true; mine: boolean; size: number; pct: number | null; points: number | null; exerciseId: number };

export type FallRow = {
  topicId: number;
  label: string;
  /** Épreuves où le type tombe, sur `counted` (fraction) ; chez mon prof, sur `myCounted` (null : prof inconnu). */
  exams: number;
  counted: number;
  myExams: number | null;
  myCounted: number | null;
  /** Part moyenne des points (%), null quand aucune épreuve n'a de barème : jamais de faux pourcentage. */
  pct: number | null;
  myPct: number | null;
  /** La part qui fait le rang « Priorité » (colonne Points de ce tri et de « Par chapitre »). */
  priorityPct: number | null;
  errors: number;
  mastered: boolean;
  cells: FallCell[];
};

export type FallGroup = { kind: "main" | "notYetMine" | "chapter" | "unattached"; title: string | null; rows: FallRow[] };

export type ChapterRef = { id: number; seq: number; title: string };

const counted = (f: WhatFalls) => f.sessions.filter((s) => !s.mock && s.exercises > 0);

/** Les tris proposés : « Mon prof » seulement quand le prof des épreuves est connu. */
export function sortsOf(f: WhatFalls): FallSort[] {
  return f.teacherKnown ? ["priority", "mine", "chapter"] : ["priority", "chapter"];
}

/** Libellé court d'une épreuve : son année, et la lettre de son titre (« 2024 b ») quand deux épreuves la partagent. */
function labels(list: FallSession[]): Map<string, string> {
  const out = new Map<string, string>();
  const byYear = new Map<string, FallSession[]>();
  for (const s of list) {
    const y = s.year == null ? `?${s.key}` : String(s.year);
    if (!byYear.has(y)) byYear.set(y, []);
    byYear.get(y)!.push(s);
  }
  for (const [y, same] of byYear) {
    if (y.startsWith("?")) { for (const s of same) out.set(s.key, s.title.slice(0, 10)); continue; }
    if (same.length === 1) { out.set(same[0].key, y); continue; }
    // La lettre du titre (« Final 2024 b ») ; s'il en manque une ou que deux se répètent : a, b, c… dans l'ordre.
    const read = same.map((s) => /\b(?:19|20)\d\d\s*([a-z])\b/i.exec(s.title)?.[1]?.toLowerCase() ?? null);
    const usable = read.every((l) => l != null) && new Set(read).size === read.length;
    same.forEach((s, i) => out.set(s.key, `${y} ${usable ? read[i] : String.fromCharCode(97 + i)}`));
  }
  return out;
}

const chrono = (a: FallSession, b: FallSession) => (a.year ?? 0) - (b.year ?? 0) || (a.date ?? "").localeCompare(b.date ?? "") || a.title.localeCompare(b.title);

/** Colonnes de la frise : les épreuves comptées, de la plus ancienne à la plus récente. */
export function columnsOf(f: WhatFalls): FallColumn[] {
  const list = [...counted(f)].sort(chrono);
  const label = labels(list);
  return list.map((s) => ({ key: s.key, label: label.get(s.key)!, title: s.title, year: s.year, mine: f.teacherKnown && s.mine === true, teachers: s.teachers }));
}

/** Diamètre d'un rond (px) : sa surface suit la part des points ; barème absent = taille unique. */
export function dotSize(pct: number | null): number {
  if (pct == null) return 14;
  return Math.round(10 + 20 * Math.sqrt(Math.min(100, Math.max(0, pct)) / 100));
}

/** « 32 % » (fr), « 32% » (en) ; « < 1 % » pour une part non nulle sous 1 ; null sans barème. */
export function pctText(pct: number | null, locale: string): string | null {
  if (pct == null) return null;
  const nf = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 });
  return pct > 0 && pct < 1 ? `< ${nf.format(0.01)}` : nf.format(Math.round(pct) / 100);
}

function rowOf(f: WhatFalls, t: FallType, cols: FallColumn[]): FallRow {
  const cells = cols.map((c): FallCell => {
    const share = t.shares.find((s) => s.session === c.key);
    if (!share) return { session: c.key, label: c.label, hit: false, mine: c.mine };
    const here = t.occurrences.filter((o) => o.session === c.key);
    const best = [...here].sort((a, b) => (b.points ?? 0) - (a.points ?? 0))[0];
    const points = here.length && here.every((o) => o.points != null) ? here.reduce((a, o) => a + (o.points ?? 0), 0) : null;
    return { session: c.key, label: c.label, hit: true, mine: c.mine, size: dotSize(share.pct), pct: share.pct, points, exerciseId: best?.exerciseId ?? 0 };
  });
  return {
    topicId: t.topicId, label: t.label, exams: t.exams, counted: f.counted, myExams: f.teacherKnown ? t.myExams : null,
    myCounted: f.teacherKnown ? f.myCounted : null, pct: t.avgPct, myPct: f.teacherKnown ? t.myAvgPct : null,
    priorityPct: t.priorityPct,
    errors: t.errors.length, mastered: t.mastered, cells,
  };
}

/** Les lignes de la liste, groupées selon le tri. Un type jamais tombé n'a pas de ligne (voir `neverFallen`). */
export function groupsOf(f: WhatFalls, sort: FallSort, plan: { chapters: ChapterRef[]; chapterOf: Map<number, number | null> }): FallGroup[] {
  const cols = columnsOf(f);
  const fallen = f.types.filter((t) => t.exams > 0);
  if (!fallen.length) return [];
  const byRank = (a: FallType, b: FallType) => a.rank - b.rank;
  const rows = (list: FallType[]) => list.map((t) => rowOf(f, t, cols));
  if (sort === "mine" && f.teacherKnown) {
    const byMine = (a: FallType, b: FallType) => (a.myRank ?? 0) - (b.myRank ?? 0);
    const asked = fallen.filter((t) => (t.myExams ?? 0) > 0).sort(byMine);
    const notYet = fallen.filter((t) => (t.myExams ?? 0) === 0).sort(byMine);
    return [{ kind: "main" as const, title: null, rows: rows(asked) }, { kind: "notYetMine" as const, title: null, rows: rows(notYet) }].filter((g) => g.rows.length);
  }
  if (sort === "chapter") {
    const groups: FallGroup[] = [...plan.chapters].sort((a, b) => a.seq - b.seq).map((c) => ({
      kind: "chapter" as const, title: c.title, rows: rows(fallen.filter((t) => plan.chapterOf.get(t.topicId) === c.id).sort(byRank)),
    }));
    const known = new Set(plan.chapters.map((c) => c.id));
    const orphans = fallen.filter((t) => { const c = plan.chapterOf.get(t.topicId); return c == null || !known.has(c); }).sort(byRank);
    groups.push({ kind: "unattached", title: null, rows: rows(orphans) });
    return groups.filter((g) => g.rows.length);
  }
  return [{ kind: "main", title: null, rows: rows([...fallen].sort(byRank)) }];
}

/** Au programme mais jamais tombé dans les épreuves comptées. */
export function neverFallen(f: WhatFalls): string[] {
  return f.types.filter((t) => t.exams === 0).map((t) => t.label);
}

/** « À travailler d'abord » : les 3 premiers du tri Priorité, tombés et pas encore maîtrisés. */
export function topPicks(f: WhatFalls): FallType[] {
  return f.types.filter((t) => t.exams > 0 && !t.mastered).sort((a, b) => a.rank - b.rank).slice(0, 3);
}

/** Le dernier final compté (à défaut, la dernière épreuve comptée) : celui qu'on peut garder pour un examen blanc. */
export function lastFinal(f: WhatFalls): FallSession | null {
  const list = counted(f);
  return list.find((s) => s.kind === "final") ?? list[0] ?? null;
}

export type FallPlace = { session: string; title: string; page: number | null; mock: boolean };

export type DetailOccurrence = {
  exerciseId: number;
  session: string;
  title: string;
  year: number | null;
  mine: boolean;
  teachers: string[];
  page: number | null;
  points: number | null;
  /** null quand l'épreuve est gardée pour un examen blanc (`masked`) ou que l'index n'a pas l'énoncé. */
  statement: string | null;
  masked: boolean;
  /** Le PDF à la bonne page ; null sans lien enregistré (jamais un lien mort) ou quand l'épreuve est gardée. */
  pdf: { href: string; page: number | null; onComputer: boolean } | null;
  solutionHref: string | null;
  /** Les autres épreuves où cet exercice est tombé tel quel. */
  repeatedIn: FallPlace[];
};

export type FallDetail = {
  type: FallType;
  occurrences: DetailOccurrence[];
  /** Occurrences dans les examens blancs : listées, jamais comptées. */
  mocks: DetailOccurrence[];
  trainHref: string;
  series: { title: string; href: string }[];
  errors: string[];
};

function placesOf(f: WhatFalls, exerciseId: number): FallPlace[] | null {
  const group = f.repeats.find((r) => r.occurrences.some((o) => o.exerciseIds.includes(exerciseId)));
  if (!group) return null;
  const at = new Map(f.sessions.map((s) => [s.key, s]));
  return group.occurrences
    .map((o) => ({ session: o.session, title: at.get(o.session)?.title ?? o.session, page: o.page, mock: !!at.get(o.session)?.mock, year: at.get(o.session)?.year ?? 0, ids: o.exerciseIds }))
    .sort((a, b) => (a.year ?? 0) - (b.year ?? 0) || a.title.localeCompare(b.title))
    .map(({ session, title, page, mock }) => ({ session, title, page, mock }));
}

function detailOcc(f: WhatFalls, o: FallOccurrence, kept: string | null): DetailOccurrence {
  const s = f.sessions.find((x) => x.key === o.session);
  const masked = kept != null && o.session === kept;
  const group = f.repeats.find((r) => r.occurrences.some((x) => x.exerciseIds.includes(o.exerciseId)));
  const mine = group?.occurrences.find((x) => x.exerciseIds.includes(o.exerciseId));
  return {
    exerciseId: o.exerciseId, session: o.session, title: s?.title ?? o.session, year: s?.year ?? null,
    mine: f.teacherKnown && s?.mine === true, teachers: s?.teachers ?? [], page: o.page, points: o.points,
    statement: masked ? null : o.statement, masked,
    pdf: !masked && o.href ? { href: o.href, page: o.page, onComputer: !!s?.onComputer } : null,
    solutionHref: masked ? null : s?.solutionHref ?? null,
    repeatedIn: (placesOf(f, o.exerciseId) ?? []).filter((p) => !(p.session === o.session && p.page === (mine?.page ?? o.page))),
  };
}

/** Le panneau de détail d'un type : ses occurrences (les plus récentes d'abord), celles des blancs à part, ses liens. */
export function detailOf(f: WhatFalls, topicId: number, kept: string | null): FallDetail | null {
  const t = f.types.find((x) => x.topicId === topicId);
  if (!t) return null;
  return {
    type: t,
    occurrences: t.occurrences.map((o) => detailOcc(f, o, kept)),
    mocks: t.mockOccurrences.map((o) => detailOcc(f, o, kept)),
    trainHref: trainHref(t.label),
    series: t.series,
    errors: t.errors,
  };
}

export type FallRepeatView = { key: string; topicId: number | null; exerciseId: number; statement: string | null; places: FallPlace[] };

/** « Repris à l'identique » : un exercice tombé tel quel dans plusieurs épreuves, blancs compris. */
export function repeatsOf(f: WhatFalls, kept: string | null): FallRepeatView[] {
  const owner = new Map<number, { topicId: number; statement: string | null }>();
  for (const t of f.types) for (const o of [...t.occurrences, ...t.mockOccurrences]) owner.set(o.exerciseId, { topicId: t.topicId, statement: o.statement });
  return f.repeats.map((r) => {
    const ids = r.occurrences.flatMap((o) => o.exerciseIds);
    const first = ids.map((id) => ({ id, o: owner.get(id) })).find((x) => x.o) ?? { id: ids[0], o: undefined };
    const places = placesOf(f, first.id) ?? [];
    const masked = kept != null && places.some((p) => p.session === kept);
    return { key: ids.join("-"), topicId: first.o?.topicId ?? null, exerciseId: first.id, statement: masked ? null : first.o?.statement ?? null, places };
  });
}

/** Le résumé de l'en-tête : questions lues, épreuves comptées, dont celles de mon prof. */
export function summaryOf(f: WhatFalls): { questions: number; counted: number; myCounted: number | null; scored: number } {
  return { questions: counted(f).reduce((a, s) => a + s.exercises, 0), counted: f.counted, myCounted: f.teacherKnown ? f.myCounted : null, scored: f.scored };
}
