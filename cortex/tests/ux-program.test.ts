import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildPlan,
  entryForLecture,
  entryNumber,
  fallenShare,
  lectureFromSearch,
  planEntries,
  searchWithLecture,
  sectionBlocks,
  sectionEntries,
  type ProgramChapter,
  type UiType,
} from "../lib/ux/program";

/**
 * Programme en deux panneaux : la liste de gauche est une suite d'entrées (chapitres du plan,
 * bloc « Non rattaché », thèmes de repli) et le lien profond `?chapitre=` en choisit une.
 */

const t = (key: string) => (key === "unattached" ? "Non rattaché à une lecture" : key);

const notion = (key: number, over: Partial<UiType> = {}): UiType => ({
  key,
  title: `Notion ${key}`,
  desc: null,
  section: null,
  chapterId: null,
  count: 0,
  courseHref: null,
  courseOrder: null,
  occurrences: [],
  ...over,
});

const chapter = (id: number, seq: number, lectureNo: number | null, title: string): ProgramChapter => ({
  id,
  seq,
  lectureNo,
  title,
  subtitle: null,
  summary: null,
  sourceHref: null,
  notionCount: 0,
  fallenCount: 0,
  occurrenceCount: 0,
});

test("planEntries : une entrée par chapitre, dans l'ordre du prof, puis le bloc non rattaché", () => {
  const types = [notion(1, { chapterId: 11, count: 2 }), notion(2, { chapterId: 10 }), notion(3, { count: 1 })];
  const plan = buildPlan(types, [chapter(11, 2, 4, "Bayes"), chapter(10, 1, 3, "Variance")], t);
  const entries = planEntries(plan);
  assert.deepEqual(entries.map((e) => [e.key, e.title]), [
    ["c10", "Variance"],
    ["c11", "Bayes"],
    ["orphan", "Non rattaché à une lecture"],
  ]);
  assert.deepEqual(entries.map((e) => e.approx), [false, false, false]);
  assert.deepEqual(entries[1].notions.map((n) => n.key), [1]);
});

test("sectionEntries : sans plan de cours, une entrée par thème, le thème absent prend le nom donné", () => {
  const types = [
    notion(1, { section: "Probabilités", courseOrder: 2, count: 3 }),
    notion(2, { section: "Probabilités", count: 0 }),
    notion(3, { section: null, courseOrder: 1, count: 1 }),
  ];
  const entries = sectionEntries(sectionBlocks(types), "Sans thème");
  assert.deepEqual(entries.map((e) => [e.key, e.title, e.notions.length, e.fallenCount, e.occurrenceCount, e.approx]), [
    ["s0", "Sans thème", 1, 1, 1, false],
    ["s1", "Probabilités", 2, 1, 3, true],
  ]);
  assert.deepEqual(entries.map((e) => [e.id, e.lectureNo, e.sourceHref]), [[null, null, null], [null, null, null]]);
});

test("entryNumber : le numéro de lecture sur deux chiffres, rien quand il manque", () => {
  assert.equal(entryNumber(4), "04");
  assert.equal(entryNumber(12), "12");
  assert.equal(entryNumber(null), null);
});

test("fallenShare : la part des notions tombées, bornée, zéro sans notion", () => {
  assert.equal(fallenShare({ notions: [1, 2, 3, 4], fallenCount: 2 }), 0.5);
  assert.equal(fallenShare({ notions: [], fallenCount: 0 }), 0);
  assert.equal(fallenShare({ notions: [1], fallenCount: 5 }), 1);
});

test("lien profond : ?chapitre= désigne l'entrée de cette lecture, sinon aucune", () => {
  const plan = buildPlan([notion(1, { chapterId: 11 })], [chapter(10, 1, 3, "Variance"), chapter(11, 2, 4, "Bayes")], t);
  const entries = planEntries(plan);
  assert.equal(lectureFromSearch("?course=demo-101&chapitre=4"), 4);
  assert.equal(lectureFromSearch("?chapitre=abc"), null);
  assert.equal(lectureFromSearch("?chapitre=0"), null);
  assert.equal(lectureFromSearch(""), null);
  assert.equal(entryForLecture(entries, 4)?.key, "c11");
  assert.equal(entryForLecture(entries, 9), null);
  assert.equal(entryForLecture(entries, null), null);
});

test("searchWithLecture : pose ou retire ?chapitre= sans toucher aux autres paramètres", () => {
  assert.equal(searchWithLecture("?course=demo-101", 4), "?course=demo-101&chapitre=4");
  assert.equal(searchWithLecture("?course=demo-101&chapitre=2", 4), "?course=demo-101&chapitre=4");
  assert.equal(searchWithLecture("?chapitre=2&course=demo-101", null), "?course=demo-101");
  assert.equal(searchWithLecture("?chapitre=2", null), "");
  assert.equal(searchWithLecture("", null), "");
});
