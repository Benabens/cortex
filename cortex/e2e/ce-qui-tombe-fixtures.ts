/**
 * Réponse /api/program SYNTHÉTIQUE pour l'écran « Ce qui tombe » (e2e/ce-qui-tombe.spec.ts) : un cours fictif,
 * des épreuves fictives, des énoncés inventés. Aucun vrai examen. Les chiffres sont cohérents entre eux (parts
 * calculées sur les points, rangs selon la règle de lib/what-falls) pour que l'écran se lise comme en vrai.
 */
import type { FallOccurrence, FallSession, FallType, WhatFalls } from "../lib/what-falls";

type Exo = { s: string; type: string; pts: number | null; page: number; text: string };
type Opts = { sessions?: number; teacher?: boolean; scale?: boolean };

const TYPES = [
  ["Calculer une série de Fourier", 3], ["Vérifier le théorème de Stokes", 2], ["Le champ dérive-t-il d’un potentiel ?", 1],
  ["Sommer une série par Parseval", 3], ["Intégrale curviligne ou de surface", 2], ["Équation résolue par transformée", 4],
  ["Calculer une transformée de Fourier", 4], ["EDO périodique par séries de Fourier", 4], ["Orientation d’une normale ou d’un bord", 2],
  ["Paramétrer une courbe ou une surface", 2], ["Flux et théorème de la divergence", 2], ["Équation de la chaleur", 5],
] as const;
const NEVER = ["Changement de variables", "Intégrales triples seules"];

/** Pseudo-hasard stable (les captures ne bougent pas d'un passage à l'autre). */
function rng(seed: number) {
  let h = seed >>> 0;
  return () => { h = (Math.imul(h, 1103515245) + 12345) >>> 0; return (h >>> 8) / 0xffffff; };
}

export function programFixture(course: string, opts: Opts = {}) {
  const n = opts.sessions ?? 8;
  const teacher = opts.teacher ?? true;
  const scale = opts.scale ?? true;
  const r = rng(n * 7 + (teacher ? 1 : 0));
  // Épreuves : de la plus ancienne à la plus récente ; deux la même année (« b » et « c ») quand il y en a assez.
  const years: { key: string; title: string; year: number }[] = [];
  for (let i = 0; i < n; i++) {
    const year = 2026 - n + 1 + i;
    if (n >= 6 && i === n - 4) { years.push({ key: `f${year}b`, title: `Final ${year} b`, year }, { key: `f${year}c`, title: `Final ${year} c`, year }); i++; continue; }
    years.push({ key: `f${year}`, title: `Final ${year}`, year });
  }
  const mine = new Set(teacher ? years.slice(-2).map((y) => y.key) : []);
  const exos: Exo[] = [];
  for (const y of years) {
    let page = 2;
    for (const [label, ch] of TYPES) {
      const p = ch === 5 ? 0.12 : 0.62 - ch * 0.04 + (mine.has(y.key) && ch <= 2 ? 0.25 : 0);
      if (r() > p) continue;
      const pts = Math.max(1, Math.round(2 + r() * 10));
      exos.push({ s: y.key, type: label, pts: scale ? pts : null, page, text: `${label} : énoncé fictif ${y.year}-${page}, avec $f(x) = x^${(page % 3) + 2}$ sur $[0, \\pi]$.` });
      page += 1 + Math.round(r());
    }
  }
  const sessions: FallSession[] = years.map((y) => {
    const ex = exos.filter((e) => e.s === y.key);
    return {
      key: y.key, title: y.title, year: y.year, date: `${y.year}-01-${(y.year % 20) + 8}`, kind: "final" as const, mock: false,
      teachers: teacher ? (mine.has(y.key) ? ["Claire Martin"] : ["Paul Durand"]) : [], mine: teacher ? mine.has(y.key) : null,
      versions: [y.title], href: `/csrc?course=${course}&p=exams%2F${y.key}.pdf`,
      solutionHref: y.year % 3 === 0 ? null : `/csrc?course=${course}&p=exams%2F${y.key}-corrige.pdf`,
      points: scale ? ex.reduce((a, e) => a + (e.pts ?? 0), 0) : null, exercises: ex.length, onComputer: y.year % 4 === 2,
    };
  }).reverse();
  sessions.push({ key: "blanc", title: "Examen blanc", year: 2024, date: null, kind: "final", mock: true, teachers: [], mine: null, versions: ["Examen blanc"], href: `/csrc?course=${course}&p=exams%2Fblanc.pdf`, solutionHref: null, points: null, exercises: 2, onComputer: false });
  let id = 100;
  const occ = (e: Exo): FallOccurrence => ({ exerciseId: ++id, session: e.s, page: e.page, points: e.pts, href: `/csrc?course=${course}&p=exams%2F${e.s}.pdf#page=${e.page}`, statement: e.text });
  const byKey = new Map(sessions.map((s) => [s.key, s]));
  const counted = sessions.filter((s) => !s.mock);
  const myCounted = counted.filter((s) => s.mine);
  const types: FallType[] = [...TYPES.map(([l]) => l), ...NEVER].map((label, i) => {
    const ofType = exos.filter((e) => e.type === label);
    const keys = [...new Set(ofType.map((e) => e.s))];
    const shares = keys.map((k) => {
      const total = byKey.get(k)!.points;
      const own = ofType.filter((e) => e.s === k).reduce((a, e) => a + (e.pts ?? 0), 0);
      return { session: k, pct: total ? Math.round((own / total) * 100) : null };
    });
    const mean = (over: FallSession[]) => over.length ? over.reduce((a, s) => a + (shares.find((x) => x.session === s.key)?.pct ?? 0), 0) / over.length : 0;
    const freq = (over: FallSession[]) => over.length ? (100 * over.filter((s) => keys.includes(s.key)).length) / over.length : 0;
    const all = scale ? mean(counted) : freq(counted);
    const my = teacher ? (scale ? mean(myCounted) : freq(myCounted)) : null;
    const occs = ofType.map(occ).sort((a, b) => (byKey.get(b.session)!.year ?? 0) - (byKey.get(a.session)!.year ?? 0));
    return {
      topicId: i + 1, label, exams: keys.length, myExams: teacher ? keys.filter((k) => mine.has(k)).length : null, shares,
      occurrences: occs, mockOccurrences: i === 1 ? [occ({ s: "blanc", type: label, pts: null, page: 3, text: "Énoncé fictif de l'examen blanc." })] : [],
      lastYear: keys.length ? Math.max(...keys.map((k) => byKey.get(k)!.year ?? 0)) : null,
      avgPct: scale ? Math.round(all) : null, myAvgPct: scale && my != null ? Math.round(my) : null,
      priorityPct: scale ? Math.round(my == null ? all : (all + my) / 2) : null,
      rank: 0, myRank: teacher ? 0 : null, mastered: i === 4,
      errors: i === 0 ? ["Redessiner deux périodes avant tout calcul.", "La constante est la moyenne de f."] : i === 2 ? ["Nommer le domaine avant de conclure."] : [],
      series: i < 3 ? [{ title: `Série ${i + 4}`, href: `/csrc?course=${course}&p=series%2Fserie-${i + 4}.pdf` }] : [],
      _p: my == null ? all : (all + my) / 2, _my: my ?? 0, _all: all,
    } as FallType & { _p: number; _my: number; _all: number };
  });
  const ext = types as (FallType & { _p: number; _my: number; _all: number })[];
  [...ext].sort((a, b) => Number(a.mastered) - Number(b.mastered) || b._p - a._p).forEach((t, i) => { t.rank = i + 1; });
  if (teacher) [...ext].sort((a, b) => b._my - a._my || b._all - a._all).forEach((t, i) => { t.myRank = i + 1; });
  for (const t of ext) { delete (t as Partial<typeof t>)._p; delete (t as Partial<typeof t>)._my; delete (t as Partial<typeof t>)._all; }
  // Deux exercices repris tels quels : d'une épreuve ancienne à une récente.
  const pick = (label: string) => ext.find((t) => t.label === label)?.occurrences ?? [];
  const repeats = [pick(TYPES[3][0]), pick(TYPES[2][0])].filter((o) => o.length >= 2).map((o) => ({
    occurrences: [o[o.length - 1], o[0]].map((x) => ({ session: x.session, page: x.page, exerciseIds: [x.exerciseId] })),
  }));
  const falls: WhatFalls = {
    sessions, counted: counted.length, myCounted: teacher ? myCounted.length : null, teacherKnown: teacher,
    scored: scale ? counted.length : 0, myScored: teacher ? (scale ? myCounted.length : 0) : null, types: ext, repeats,
  };
  const chapters = [
    { id: 1, seq: 1, lectureNo: 1, title: "Intégrales curvilignes et potentiels" },
    { id: 2, seq: 2, lectureNo: 2, title: "Surfaces, divergence et Stokes" },
    { id: 3, seq: 3, lectureNo: 3, title: "Séries de Fourier" },
    { id: 4, seq: 4, lectureNo: 4, title: "Transformée de Fourier" },
  ].map((c) => ({ ...c, subtitle: null, summary: null, sourceHref: null, notionCount: 0, fallenCount: 0, occurrenceCount: 0 }));
  const chapterOf = [3, 2, 1, 3, 1, 4, 4, 4, 2, 2, 2, null, 2, 4];
  const topics = types.map((t, i) => ({
    id: t.topicId, label: t.label, method: null, exoType: null, trap: null, category: null, archetype: null, examWeight: 1,
    examCount: t.exams, source: "final", description: null, mastery: t.mastered ? 8 : null, attempts: t.mastered ? 3 : 0,
    status: t.mastered ? "ok" : "never", occurrences: t.occurrences.length, chapterId: chapterOf[i] ?? null, occurrences_all: [],
  }));
  return { topics, chapters, planOk: true, stats: {}, falls, next: null, coverNext: null };
}
