import assert from "node:assert/strict";
import { test } from "node:test";
import { isCalendarDate } from "../lib/exam-date";
import { buildCourseRow, coursePatchOf, InvalidCourseError } from "../lib/course-create";

/** Une date d'examen est une date de calendrier réelle : une seule règle, partagée par toutes les entrées. */
const BAD = ["2027-13-45", "2027-02-29", "2027-04-31", "2027-00-10", "2027-01-00", "2027-1-5", "27-01-01", "2027-01-32", "", " 2027-01-20", "2100-02-29", "abcd-ef-gh"];
const GOOD = ["2028-02-29", "2027-01-20", "2027-12-31", "2000-02-29", "2027-04-30"];

test("isCalendarDate : jours impossibles refusés, 29 février seulement les années bissextiles", () => {
  for (const d of BAD) assert.equal(isCalendarDate(d), false, d);
  for (const d of GOOD) assert.equal(isCalendarDate(d), true, d);
  for (const d of [null, undefined, 20270101, {}]) assert.equal(isCalendarDate(d as unknown as string), false);
});

test("création et modification d'un cours (app) : date impossible refusée, date réelle gardée", () => {
  // Les espaces autour d'une saisie sont retirés avant la règle : on ne teste que les chaînes déjà nettes.
  for (const d of BAD.filter((x) => x && x === x.trim())) {
    assert.throws(() => buildCourseRow({ name: "Algèbre", examDate: d }, "u1"), InvalidCourseError, `création ${d}`);
    assert.throws(() => coursePatchOf({ examDate: d }), InvalidCourseError, `patch ${d}`);
  }
  for (const d of GOOD) {
    assert.equal(buildCourseRow({ name: "Algèbre", examDate: d }, "u1").exam_date, d);
    assert.equal(coursePatchOf({ examDate: d }).exam_date, d);
  }
  assert.equal(coursePatchOf({ examDate: null }).exam_date, null);
});
