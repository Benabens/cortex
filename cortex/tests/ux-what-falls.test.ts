/**
 * CE QUI TOMBE, LOT 2 : CE QUE L'ÉCRAN MONTRE (lib/ux/what-falls, pur). Les chiffres viennent tels quels de
 * lib/what-falls (rangs, parts, comptes) ; ici, ce qui se lit et se clique : colonnes de la frise, tris et
 * groupes, ronds, panneau de détail, exercices repris, examen blanc gardé, et une cible pour chaque clic.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { FallSession, FallType, WhatFalls } from "../lib/what-falls";
import {
  columnsOf, detailOf, dotSize, groupsOf, lastFinal, neverFallen, pctText, repeatsOf, sortsOf, topPicks,
} from "../lib/ux/what-falls";

const sess = (key: string, year: number, mine: boolean | null, points: number | null, extra: Partial<FallSession> = {}): FallSession => ({
  key, title: key, year, date: null, kind: "final", mock: false, teachers: mine ? ["C. Martin"] : mine === false ? ["P. Durand"] : [],
  mine, versions: [key], href: `/csrc?course=c&p=exams%2F${key}.pdf`, solutionHref: null, points, exercises: 3, onComputer: false, ...extra,
});
const occ = (exerciseId: number, session: string, page: number, points: number | null, statement = `Énoncé ${exerciseId}`) =>
  ({ exerciseId, session, page, points, href: `/csrc?course=c&p=exams%2F${session}.pdf#page=${page}`, statement });
const type = (topicId: number, label: string, o: Partial<FallType>): FallType => ({
  topicId, label, exams: 0, myExams: 0, shares: [], occurrences: [], mockOccurrences: [], lastYear: null,
  avgPct: 0, myAvgPct: 0, priorityPct: 0, rank: topicId, myRank: topicId, mastered: false, errors: [], series: [], ...o,
});

/** Trois finals (2021 et 2023 de mon prof), un blanc ; Stokes premier, Laplace maîtrisé, Param jamais tombé. */
function falls(): WhatFalls {
  const sessions = [
    sess("Final 2024", 2024, false, 20),
    sess("Final 2023", 2023, true, 20, { solutionHref: "/csrc?course=c&p=exams%2Fcorr-2023.pdf" }),
    sess("Examen blanc 2022", 2022, null, null, { mock: true }),
    sess("Final 2021", 2021, true, 20),
  ];
  return {
    sessions, counted: 3, myCounted: 2, teacherKnown: true, scored: 3, myScored: 2,
    types: [
      type(1, "Stokes", {
        exams: 3, myExams: 2, avgPct: 32, myAvgPct: 45, priorityPct: 39, rank: 1, myRank: 1, errors: ["Orientation du bord."],
        shares: [{ session: "Final 2024", pct: 5 }, { session: "Final 2023", pct: 40 }, { session: "Final 2021", pct: 50 }],
        occurrences: [occ(11, "Final 2024", 2, 1), occ(12, "Final 2023", 2, 8), occ(13, "Final 2021", 2, 10)],
        mockOccurrences: [occ(14, "Examen blanc 2022", 3, null)],
        series: [{ title: "Série 9", href: "/csrc?course=c&p=series%2Fs9.pdf" }],
      }),
      type(2, "Laplace", {
        exams: 1, myExams: 0, avgPct: 17, myAvgPct: 0, rank: 3, myRank: 3, mastered: true,
        shares: [{ session: "Final 2024", pct: 50 }], occurrences: [occ(21, "Final 2024", 3, 10)],
      }),
      type(3, "EDO", {
        exams: 2, myExams: 1, avgPct: 20, myAvgPct: 15, rank: 2, myRank: 2,
        shares: [{ session: "Final 2024", pct: 30 }, { session: "Final 2023", pct: 30 }],
        occurrences: [occ(31, "Final 2024", 4, 6), occ(32, "Final 2023", 4, 6, "Même énoncé repris")],
      }),
      type(4, "Param", { exams: 0, myExams: 0, avgPct: 0, myAvgPct: 0, rank: 4, myRank: 4 }),
    ],
    repeats: [{ occurrences: [{ session: "Final 2023", page: 4, exerciseIds: [32] }, { session: "Final 2024", page: 4, exerciseIds: [31] }] }],
  };
}

test("frise : une colonne par épreuve comptée, de la plus ancienne à la plus récente, blancs exclus, prof marqué", () => {
  const cols = columnsOf(falls());
  assert.deepEqual(cols.map((c) => [c.label, c.mine]), [["2021", true], ["2023", true], ["2024", false]]);
  // Deux examens la même année : la lettre du titre les sépare, sinon a, b, c…
  const two = { ...falls(), sessions: [sess("Final 2024 c", 2024, false, 20), sess("Final 2024 b", 2024, false, 20), sess("Final 2023", 2023, null, 20, { title: "Examen" })] };
  assert.deepEqual(columnsOf(two).map((c) => c.label), ["2023", "2024 b", "2024 c"]);
  // Une lettre au titre et une épreuve sans lettre la même année : jamais deux colonnes au même libellé.
  const mixed = { ...falls(), sessions: [sess("Final 2024 b", 2024, false, 20), sess("Final 2024", 2024, false, 20)] };
  const labels = columnsOf(mixed).map((c) => c.label);
  assert.equal(new Set(labels).size, 2, labels.join(", "));
});

test("tri Priorité : le rang du module, règle « un type maîtrisé descend » déjà dedans ; jamais tombé à part", () => {
  const f = falls();
  const [main, ...rest] = groupsOf(f, "priority", { chapters: [], chapterOf: new Map() });
  assert.deepEqual(main.rows.map((r) => r.label), ["Stokes", "EDO", "Laplace"]);
  assert.equal(rest.length, 0);
  assert.deepEqual(neverFallen(f), ["Param"]);
  // À travailler d'abord : 3 au plus, tombés, pas maîtrisés.
  assert.deepEqual(topPicks(f).map((t) => t.label), ["Stokes", "EDO"]);
  const stokes = main.rows[0];
  assert.deepEqual([stokes.exams, stokes.counted, stokes.pct], [3, 3, 32], "fraction d'épreuves, pourcentage des points");
  assert.equal(stokes.priorityPct, 39, "la part qui fait le rang, telle que le module la donne");
  assert.equal(stokes.errors, 1);
  // Un rond par colonne : la taille suit la part des points ; le prof teinte ses colonnes.
  assert.deepEqual(stokes.cells.map((c) => (c.hit ? [c.label, c.size, c.mine, c.exerciseId] : null)), [
    ["2021", dotSize(50), true, 13], ["2023", dotSize(40), true, 12], ["2024", dotSize(5), false, 11],
  ]);
  assert.ok(dotSize(50) > dotSize(5) && dotSize(100) <= 30 && dotSize(1) >= 10, "un gros rond = beaucoup de points");
});

test("tri Mon prof : son rang, et « pas encore posé par ton prof » à part ; par chapitre : l'ordre du cours", () => {
  const f = falls();
  const mine = groupsOf(f, "mine", { chapters: [], chapterOf: new Map() });
  assert.deepEqual(mine.map((g) => [g.kind, g.rows.map((r) => r.label)]), [["main", ["Stokes", "EDO"]], ["notYetMine", ["Laplace"]]]);
  const chapters = [{ id: 7, seq: 2, title: "Fourier" }, { id: 5, seq: 1, title: "Surfaces" }];
  const byCh = groupsOf(f, "chapter", { chapters, chapterOf: new Map([[1, 5], [3, 7], [2, null]]) });
  assert.deepEqual(byCh.map((g) => [g.title, g.rows.map((r) => r.label)]), [["Surfaces", ["Stokes"]], ["Fourier", ["EDO"]], [null, ["Laplace"]]]);
});

test("prof inconnu : ni tri « Mon prof », ni colonne teintée, ni part chez lui", () => {
  const f = falls();
  const unknown: WhatFalls = {
    ...f, teacherKnown: false, myCounted: null, myScored: null,
    sessions: f.sessions.map((s) => ({ ...s, mine: null, teachers: [] })),
    types: f.types.map((t) => ({ ...t, myExams: null, myAvgPct: null, myRank: null })),
  };
  assert.deepEqual(sortsOf(unknown), ["priority", "chapter"]);
  assert.deepEqual(sortsOf(f), ["priority", "mine", "chapter"]);
  assert.ok(columnsOf(unknown).every((c) => !c.mine));
  const row = groupsOf(unknown, "priority", { chapters: [], chapterOf: new Map() })[0].rows[0];
  assert.equal(row.myExams, null);
  assert.ok(row.cells.every((c) => !c.hit || !c.mine));
  // Un tri « Mon prof » resté d'une visite d'avant retombe sur Priorité.
  assert.deepEqual(groupsOf(unknown, "mine", { chapters: [], chapterOf: new Map() })[0].rows.map((r) => r.label), ["Stokes", "EDO", "Laplace"]);
});

test("barème absent : aucun pourcentage, ronds de taille égale", () => {
  const f = falls();
  const noPoints: WhatFalls = {
    ...f, scored: 0, myScored: 0, sessions: f.sessions.map((s) => ({ ...s, points: null })),
    types: f.types.map((t) => ({ ...t, avgPct: null, myAvgPct: null, shares: t.shares.map((s) => ({ ...s, pct: null })) })),
  };
  const row = groupsOf(noPoints, "priority", { chapters: [], chapterOf: new Map() })[0].rows[0];
  assert.equal(row.pct, null);
  assert.equal(pctText(null, "fr"), null);
  assert.deepEqual([...new Set(row.cells.filter((c) => c.hit).map((c) => c.size))], [dotSize(null)]);
  assert.match(pctText(32, "fr")!, /^32[\u00a0\u202f]%$/, "espace insécable avant % en français (Intl, selon la version d'ICU)");
  assert.equal(pctText(32, "en"), "32%");
  assert.match(pctText(0.4, "fr")!, /^< 1[\u00a0\u202f]%$/);
});

test("détail : chaque occurrence mène à son PDF à la bonne page, au corrigé s'il existe ; repris marqué ; rien de mort", () => {
  const f = falls();
  const d = detailOf(f, 1, null)!;
  assert.deepEqual(d.occurrences.map((o) => [o.title, o.page, o.pdf?.href, o.solutionHref]), [
    ["Final 2024", 2, "/csrc?course=c&p=exams%2FFinal 2024.pdf#page=2", null],
    ["Final 2023", 2, "/csrc?course=c&p=exams%2FFinal 2023.pdf#page=2", "/csrc?course=c&p=exams%2Fcorr-2023.pdf"],
    ["Final 2021", 2, "/csrc?course=c&p=exams%2FFinal 2021.pdf#page=2", null],
  ]);
  assert.deepEqual(d.mocks.map((o) => o.title), ["Examen blanc 2022"], "le blanc est listé à part");
  assert.equal(d.trainHref, "/entrainement?prefill=Stokes", "M'entraîner pré-rempli sur le type");
  assert.deepEqual(d.series, [{ title: "Série 9", href: "/csrc?course=c&p=series%2Fs9.pdf" }]);
  // Un exercice repris dit où il est déjà tombé.
  const edo = detailOf(f, 3, null)!;
  assert.deepEqual(edo.occurrences.map((o) => o.repeatedIn.map((r) => `${r.title} p. ${r.page}`)), [["Final 2023 p. 4"], ["Final 2024 p. 4"]]);
  // Sans lien enregistré, pas de bouton : le PDF n'est pas cliquable plutôt que mort.
  const noHref = { ...f, types: f.types.map((t) => ({ ...t, occurrences: t.occurrences.map((o) => ({ ...o, href: null })) })) };
  assert.ok(detailOf(noHref, 1, null)!.occurrences.every((o) => o.pdf === null));
  // PDF resté sur l'ordinateur : le lien reste (il ouvre la page locale), et l'écran le dit.
  const local = { ...f, sessions: f.sessions.map((s) => (s.key === "Final 2021" ? { ...s, onComputer: true } : s)) };
  assert.equal(detailOf(local, 1, null)!.occurrences[2].pdf?.onComputer, true);
  assert.equal(detailOf(f, 99, null), null);
});

test("garder le dernier final pour un examen blanc : énoncés, PDF et corrigé masqués, comptes gardés", () => {
  const f = falls();
  const last = lastFinal(f)!;
  assert.equal(last.key, "Final 2024", "le plus récent des finals comptés (jamais un blanc)");
  const d = detailOf(f, 1, last.key)!;
  const kept = d.occurrences.find((o) => o.session === "Final 2024")!;
  assert.deepEqual([kept.masked, kept.statement, kept.pdf, kept.solutionHref], [true, null, null, null]);
  assert.equal(d.occurrences.filter((o) => !o.masked).length, 2);
  const row = groupsOf(f, "priority", { chapters: [], chapterOf: new Map() })[0].rows[0];
  assert.equal(row.exams, 3, "il compte toujours");
  const reps = repeatsOf(f, last.key);
  assert.deepEqual(reps.map((r) => [r.topicId, r.statement, r.places.map((p) => p.title)]), [[3, null, ["Final 2023", "Final 2024"]]], "son énoncé reste masqué dans « Repris »");
  assert.deepEqual(repeatsOf(f, null).map((r) => r.statement), ["Même énoncé repris"]);
});

test("aucune annale, une seule, vingt épreuves et plus", () => {
  const empty: WhatFalls = { sessions: [], counted: 0, myCounted: null, teacherKnown: false, scored: 0, myScored: null, types: [], repeats: [] };
  assert.deepEqual([columnsOf(empty), groupsOf(empty, "priority", { chapters: [], chapterOf: new Map() }), topPicks(empty), lastFinal(empty)], [[], [], [], null]);
  const f = falls();
  const one: WhatFalls = { ...f, sessions: [f.sessions[0]], counted: 1, myCounted: 0, types: [f.types[1]], repeats: [] };
  assert.equal(columnsOf(one).length, 1);
  assert.equal(groupsOf(one, "priority", { chapters: [], chapterOf: new Map() })[0].rows[0].counted, 1);
  const many: WhatFalls = { ...f, sessions: Array.from({ length: 24 }, (_, i) => sess(`Final ${2000 + i}`, 2000 + i, null, 20)), counted: 24 };
  assert.equal(columnsOf(many).length, 24);
  assert.equal(columnsOf(many)[0].label, "2000");
});
