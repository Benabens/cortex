/**
 * CE QUI TOMBE, LOT 2 : LES CHIFFRES DE L'ÉCRAN (28/12/2026), toujours dans le module unique lib/what-falls.
 *
 * L'écran trie par « Priorité » : moitié la part moyenne des points sur toutes les épreuves comptées, moitié sur
 * celles de mon prof ; un type maîtrisé passe après ceux à travailler. Autre tri : « Mon prof ». Sans barème, pas
 * de faux pourcentage : le rang suit la part des épreuves où le type tombe. Sans prof connu, ni rang « Mon prof »
 * ni part chez lui. L'écran montre aussi les erreurs notées (faiblesses, journal d'erreurs), les séries que la
 * carte cite pour le type, et les épreuves dont le PDF est resté sur l'ordinateur.
 *
 * Corpus synthétique du lot 1 (tests/helpers/ce-qui-tombe.ts), barème complet : chaque épreuve vaut 20 points.
 *   Final 2021 (Martin) : Stokes 10, EDO 10 · Final 2023 (Martin) : Stokes 8, Laplace 6, Coefs 6
 *   Final 2024 b (Durand) : Param 10, Laplace 10 · Final 2024 c (Durand) : Stokes 5, Coefs 6, EDO 9
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { FAKE_CLAUDE_ENV, startFakeClaude } from "./helpers/programme-index";
import { COEFS, LAPLACE, ODE, PARAM, STOKES, answer, createCourse, prepare } from "./helpers/ce-qui-tombe";
import type { FallSession, FallType, WhatFalls } from "../lib/what-falls";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-ce-qui-tombe-ecran-"));
process.env.CORTEX_DATA_DIR = tmp;
process.env.MAX_COURSES_CREATED_PER_HOUR = "unlimited";

let fake: { close: () => void };
before(async () => {
  fake = await startFakeClaude(tmp, answer);
  delete process.env.CORTEX_USER;
  const { ensureCoursesLoaded } = await import("../lib/courses");
  await ensureCoursesLoaded();
});

after(() => {
  fake.close();
  for (const k of ["CORTEX_DATA_DIR", "MAX_COURSES_CREATED_PER_HOUR", ...FAKE_CLAUDE_ENV]) delete process.env[k];
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function fallsOf(course: string): Promise<WhatFalls> {
  const { runWithCourse } = await import("../db/client");
  const { programOverview } = await import("../lib/program");
  return runWithCourse(course, async () => (await programOverview()).falls);
}

const byLabel = (f: WhatFalls, label: string): FallType => {
  const t = f.types.find((x) => x.label === label);
  assert.ok(t, `type ${label} : ${JSON.stringify(f.types.map((x) => x.label))}`);
  return t;
};
const order = (f: WhatFalls, key: "rank" | "myRank") => [...f.types].sort((a, b) => (a[key] ?? 99) - (b[key] ?? 99)).map((t) => t.label);

test("Priorité : moitié toutes les épreuves, moitié celles de mon prof ; Mon prof ; un type maîtrisé descend", async () => {
  const course = await createCourse();
  await prepare(course);
  let f = await fallsOf(course);

  assert.equal(f.scored, 4, "les 4 épreuves comptées ont un barème complet");
  assert.equal(f.myScored, 2);
  // Parts moyennes des points (%), à la main : Stokes (50 + 40 + 0 + 25) / 4 ; chez Martin (50 + 40) / 2.
  const avg = Object.fromEntries([STOKES, ODE, LAPLACE, COEFS, PARAM].map((l) => [l, [byLabel(f, l).avgPct, byLabel(f, l).myAvgPct]]));
  assert.deepEqual(avg, { [STOKES]: [29, 45], [ODE]: [24, 25], [LAPLACE]: [20, 15], [COEFS]: [15, 15], [PARAM]: [13, 0] });
  // Priorité = (part sur tout + part chez le prof) / 2 : 36,9 · 24,4 · 17,5 · 15 · 6,3.
  assert.deepEqual(order(f, "rank"), [STOKES, ODE, LAPLACE, COEFS, PARAM]);
  // Mon prof : part chez lui d'abord, la part sur tout départage Laplace et Coefs (15 et 15).
  assert.deepEqual(order(f, "myRank"), [STOKES, ODE, LAPLACE, COEFS, PARAM]);
  assert.equal(byLabel(f, STOKES).mastered, false);

  // Stokes maîtrisé (8/10) : il passe après tous les types à travailler, ses chiffres ne changent pas.
  const { runWithCourse } = await import("../db/client");
  const { q } = await import("../db/q");
  await runWithCourse(course, async () => {
    await q.ensureTable("mastery");
    await q.run(`INSERT INTO mastery (topic_id, score, attempts) VALUES (?, 8, 3)`, byLabel(f, STOKES).topicId);
  });
  f = await fallsOf(course);
  assert.equal(byLabel(f, STOKES).mastered, true);
  assert.deepEqual(order(f, "rank"), [ODE, LAPLACE, COEFS, PARAM, STOKES]);
  assert.equal(byLabel(f, STOKES).exams, 3);
  assert.equal(byLabel(f, STOKES).avgPct, 29);
});

test("erreurs notées (faiblesses, journal), séries citées, PDF resté sur l'ordinateur ; rien si rien", async () => {
  const course = await createCourse();
  await prepare(course);
  const { runWithCourse } = await import("../db/client");
  const { q } = await import("../db/q");
  let f = await fallsOf(course);
  assert.deepEqual(f.types.map((t) => [t.errors.length, t.series.length]), f.types.map(() => [0, 0]), "rien noté, rien cité : rien");
  assert.ok(f.sessions.every((s) => s.onComputer === false));

  await runWithCourse(course, async () => {
    const { createWeakness, ensureSchema } = await import("../lib/weaknesses");
    await ensureSchema();
    await createWeakness({ topic: STOKES.toUpperCase(), description: "Oublié l'orientation du bord.", severity: 2, source: "manual", analyzed: true });
    await createWeakness({ topic: "Intégrales doubles", description: "Bornes inversées.", severity: 2, source: "manual", analyzed: true });
    const { writeNote } = await import("../lib/method/notes");
    await writeNote("notes/journal-erreurs.md", [
      "# Journal d'erreurs",
      `- 2026-12-20 · ${PARAM}, ex. 2 — ✗ normale rentrante · ✓ normale sortante · ⇒ Toujours évaluer la normale en un point. (×2)`,
      "- 2026-12-21 · Série 3, ex. 1 — ✗ signe · ✓ moins · ⇒ Relire le signe avant de conclure. (×1)",
    ].join("\n"));
    // Une série du cours, citée par la carte pour l'EDO (topics.supports, clé de lib/program-supports).
    const sid = await q.insert(`INSERT INTO sources (type, title, path, year, recency_weight) VALUES (?,?,?,?,?)`, "serie", "Série 12", "series/serie-12.pdf", 2025, 1);
    await q.ensureColumns("topics", ["supports"]);
    await q.run(`UPDATE topics SET supports = ? WHERE label = ?`, JSON.stringify([`series:${sid}`, "chapter:99:1"]), ODE);
    const { recordLocal } = await import("../lib/originals/registry");
    await recordLocal({ path: "exams/final-2024-b.pdf", name: "final-2024-b.pdf", sha256: "0".repeat(64), size: 9, origin: "upload" });
  });

  f = await fallsOf(course);
  assert.deepEqual(byLabel(f, STOKES).errors, ["Oublié l'orientation du bord."], "faiblesse au libellé du type (casse ignorée)");
  assert.deepEqual(byLabel(f, PARAM).errors, ["Toujours évaluer la normale en un point."], "règle du journal notée sous le type");
  assert.deepEqual(byLabel(f, LAPLACE).errors, [], "rien noté pour ce type : rien");
  const series = byLabel(f, ODE).series;
  assert.equal(series.length, 1, JSON.stringify(series));
  assert.equal(series[0].title, "Série 12");
  assert.match(series[0].href, /^\/csrc\?course=.*&p=series%2Fserie-12\.pdf$/);
  const at = (t: string): FallSession => f.sessions.find((s) => s.title === t)!;
  assert.equal(at("Final 2024 b").onComputer, true, "l'original de cette épreuve est resté sur l'ordinateur");
  assert.equal(at("Final 2024 c").onComputer, false);
});

test("barème absent : aucun pourcentage, rang par part des épreuves ; prof inconnu : ni part ni rang chez lui", async () => {
  const { rankFalls } = await import("../lib/what-falls");
  const sess = (key: string, mine: boolean | null, points: number | null): FallSession => ({
    key, title: key, year: 2020, date: null, kind: "final", mock: false, teachers: [], mine, versions: [key], href: null,
    solutionHref: null, points, exercises: 2, onComputer: false,
  });
  const type = (topicId: number, label: string, sessions: string[], myExams: number | null): Parameters<typeof rankFalls>[0]["types"][number] => ({
    topicId, label, exams: sessions.length, myExams, shares: sessions.map((session) => ({ session, pct: null })),
  });

  // Aucun barème, prof connu (A et B à lui) : rang = moitié part des 4 épreuves, moitié part des 2 du prof.
  const noPoints = rankFalls({
    sessions: [sess("A", true, null), sess("B", true, null), sess("C", false, null), sess("D", false, null)],
    teacherKnown: true,
    types: [type(1, "X", ["C", "D"], 0), type(2, "Y", ["A"], 1), type(3, "Z", ["A", "B", "C"], 2)],
  }, new Set());
  assert.equal(noPoints.scored, 0);
  assert.deepEqual(noPoints.types.map((t) => [t.label, t.avgPct, t.myAvgPct]), [["X", null, null], ["Y", null, null], ["Z", null, null]], "jamais de faux pourcentage");
  // X : (2/4 + 0/2) / 2 = 25 % · Y : (1/4 + 1/2) / 2 = 37,5 % · Z : (3/4 + 2/2) / 2 = 87,5 %.
  assert.deepEqual([...noPoints.types].sort((a, b) => a.rank - b.rank).map((t) => t.label), ["Z", "Y", "X"]);

  // Prof inconnu (aucune épreuve n'a de prof lu) : ni part chez lui, ni rang « Mon prof ».
  const unknown = rankFalls({
    sessions: [sess("A", null, 20), sess("B", null, 20)],
    teacherKnown: false,
    types: [
      { topicId: 1, label: "X", exams: 1, myExams: null, shares: [{ session: "A", pct: 50 }] },
      { topicId: 2, label: "Y", exams: 2, myExams: null, shares: [{ session: "A", pct: 10 }, { session: "B", pct: 20 }] },
    ],
  }, new Set());
  assert.equal(unknown.myScored, null);
  assert.deepEqual(unknown.types.map((t) => [t.label, t.avgPct, t.myAvgPct, t.myRank]), [["X", 25, null, null], ["Y", 15, null, null]]);
  assert.deepEqual([...unknown.types].sort((a, b) => a.rank - b.rank).map((t) => t.label), ["X", "Y"], "les points priment sur le nombre d'épreuves");
});

test("part Priorité affichée ; épreuves du prof sans barème : rang Mon prof par nombre d'épreuves, aucun pourcentage chez lui", async () => {
  const { rankFalls } = await import("../lib/what-falls");
  const sess = (key: string, mine: boolean, points: number | null): FallSession => ({
    key, title: key, year: 2020, date: null, kind: "final", mock: false, teachers: [], mine, versions: [key], href: null,
    solutionHref: null, points, exercises: 2, onComputer: false,
  });
  // Barème partout : la part Priorité est la moyenne des deux moitiés.
  const both = rankFalls({
    sessions: [sess("A", true, 20), sess("B", false, 20)],
    teacherKnown: true,
    types: [{ topicId: 1, label: "X", exams: 2, myExams: 1, shares: [{ session: "A", pct: 40 }, { session: "B", pct: 20 }] }],
  }, new Set());
  // toutes : (40 + 20) / 2 = 30 · prof : 40 · Priorité : 35.
  assert.deepEqual(both.types.map((t) => [t.avgPct, t.myAvgPct, t.priorityPct]), [[30, 40, 35]]);

  // Les épreuves du prof (A, B) n'ont pas de barème, C et D en ont un.
  const r = rankFalls({
    sessions: [sess("A", true, null), sess("B", true, null), sess("C", false, 20), sess("D", false, 20)],
    teacherKnown: true,
    types: [
      { topicId: 1, label: "X", exams: 2, myExams: 0, shares: [{ session: "C", pct: 60 }, { session: "D", pct: 60 }] },
      { topicId: 2, label: "Y", exams: 3, myExams: 2, shares: [{ session: "A", pct: null }, { session: "B", pct: null }, { session: "C", pct: 10 }] },
    ],
  }, new Set());
  assert.equal(r.myScored, 0);
  assert.deepEqual(r.types.map((t) => [t.label, t.avgPct, t.myAvgPct, t.priorityPct]), [["X", 60, null, 60], ["Y", 5, null, 5]]);
  assert.deepEqual([...r.types].sort((a, b) => a.myRank! - b.myRank!).map((t) => t.label), ["Y", "X"], "Mon prof : là où il l'a posé, pas la part globale");
});

test("erreurs notées : sujet contenu dans le libellé (mot entier, assez long), toutes comptées", async () => {
  const { notedErrors } = await import("../lib/what-falls");
  const label = "Vérifier le théorème de Stokes";
  const weaknesses = [
    { topic: "Théorème de Stokes", description: "Oublie l'orientation du bord" },
    { topic: "Stokes", description: null },
    { topic: "de", description: "trop court, jamais rapproché" },
    { topic: "Stokesien", description: "pas un mot entier" },
    ...Array.from({ length: 6 }, (_, i) => ({ topic: label, description: `note ${i}` })),
  ];
  const out = notedErrors(label, { weaknesses, rules: [] });
  assert.ok(out.includes("Oublie l'orientation du bord"));
  assert.ok(out.includes("Stokes"));
  assert.ok(!out.some((e) => e.includes("trop court") || e.includes("pas un mot entier")));
  assert.equal(out.length, 8, "aucun plafond : le compte affiché est le vrai");
});
