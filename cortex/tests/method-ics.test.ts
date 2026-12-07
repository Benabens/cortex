import assert from "node:assert/strict";
import test from "node:test";

import { looksLikeExam, matchCourse, parseIcs, type CalEvent } from "../lib/method/ics";

const event = (summary: string, description = ""): CalEvent => ({
  summary,
  description,
  location: "",
  date: "2027-01-20",
  time: "09:00",
  durationMin: null,
  tz: null,
});

test("déplie et déséchappe les textes", () => {
  const parsed = parseIcs("BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nDTSTART:20270120T090000\r\nSUMMARY:Examen de probabi\r\n lités\\, avancées\r\nDESCRIPTION:Première ligne\\nDeuxième ligne\r\nLOCATION:Salle\\; A\r\nEND:VEVENT\r\nEND:VCALENDAR");
  assert.deepEqual(parsed, [{
    summary: "Examen de probabilités, avancées",
    description: "Première ligne\nDeuxième ligne",
    location: "Salle; A",
    date: "2027-01-20",
    time: "09:00",
    durationMin: null,
    tz: null,
  }]);
});

test("conserve l'heure murale TZID et calcule DTEND", () => {
  const parsed = parseIcs("BEGIN:VEVENT\nDTSTART;TZID=Europe/Zurich:20270120T090000\nDTEND;TZID=Europe/Zurich:20270120T120000\nEND:VEVENT");
  assert.deepEqual(parsed[0], {
    summary: "",
    description: "",
    location: "",
    date: "2027-01-20",
    time: "09:00",
    durationMin: 180,
    tz: "Europe/Zurich",
  });
});

test("convertit UTC selon le fuseau et la saison", () => {
  const winter = "BEGIN:VEVENT\nDTSTART:20270120T080000Z\nEND:VEVENT";
  const summer = "BEGIN:VEVENT\nDTSTART:20270615T080000Z\nEND:VEVENT";
  assert.equal(parseIcs(winter, { timezone: "Europe/Zurich" })[0].time, "09:00");
  assert.equal(parseIcs(winter, { timezone: "Europe/Zurich" })[0].tz, "Europe/Zurich");
  assert.equal(parseIcs(winter)[0].time, "08:00");
  assert.equal(parseIcs(winter)[0].tz, "UTC");
  assert.equal(parseIcs(summer, { timezone: "Europe/Zurich" })[0].time, "10:00");
});

test("gère les journées entières et DURATION", () => {
  const parsed = parseIcs("BEGIN:VEVENT\nDTSTART;VALUE=DATE:20270120\nDURATION:P1D\nEND:VEVENT\nBEGIN:VEVENT\nDTSTART:20270121T090000\nDURATION:PT1H30M\nEND:VEVENT");
  assert.equal(parsed[0].time, null);
  assert.equal(parsed[0].durationMin, null);
  assert.equal(parsed[0].tz, null);
  assert.equal(parsed[1].durationMin, 90);
});

test("trie par date et ignore un texte quelconque", () => {
  const parsed = parseIcs("BEGIN:VEVENT\nDTSTART:20270201T100000\nEND:VEVENT\nBEGIN:VEVENT\nDTSTART;VALUE=DATE:20270101\nEND:VEVENT\nBEGIN:VEVENT\nDTSTART:20270101T080000\nEND:VEVENT");
  assert.deepEqual(parsed.map((item) => [item.date, item.time]), [
    ["2027-01-01", null],
    ["2027-01-01", "08:00"],
    ["2027-02-01", "10:00"],
  ]);
  assert.deepEqual(parseIcs("hello"), []);
});

test("reconnaît les événements d'examen", () => {
  assert.equal(looksLikeExam(event("Examen écrit")), true);
  assert.equal(looksLikeExam(event("Cours magistral")), false);
  assert.equal(looksLikeExam(event("Final exam")), true);
});

test("apparie les codes et les noms de cours", () => {
  const courses = [
    { id: "math", names: ["PROB-901"] },
    { id: "stats", names: ["Probabilités et statistique"] },
  ];
  assert.equal(matchCourse(event("Examen PROB 901 Probabilités"), courses), "math");
  assert.equal(matchCourse(event("Examen écrit : probabilites et statistique"), courses), "stats");
  assert.equal(matchCourse(event("Examen PROB-901"), [
    { id: "one", names: ["PROB 901"] },
    { id: "two", names: ["PROB-901"] },
  ]), null);
  assert.equal(matchCourse(event("Cours sans rapport"), courses), null);
  assert.equal(matchCourse(event("Examen PROB-9010"), [{ id: "math", names: ["PROB-901"] }]), null);
});
