/**
 * CONSOLE ADMIN — la période choisie (24 h, 7 j, 30 j, 90 j, tout) et sa comparaison. Les jours sont
 * ceux de Zurich (heure de l'app), changement d'heure compris ; la période précédente couvre la même
 * durée écoulée, pour comparer à armes égales une période en cours.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { bucketIndex, parsePeriod } from "../lib/admin/period";

const iso = (t: number | null) => (t === null ? null : new Date(t).toISOString());

test("7 jours : sept jours de Zurich, le changement d'heure d'octobre compris", () => {
  const now = Date.parse("2026-10-28T10:00:00Z"); // 11:00 à Zurich (CET)
  const p = parsePeriod({ p: "7d" }, now);
  assert.equal(p.key, "7d");
  assert.equal(p.bucket, "day");
  assert.deepEqual(p.buckets.map(iso), [
    "2026-10-21T22:00:00.000Z", // 22 oct. 00:00 CEST
    "2026-10-22T22:00:00.000Z",
    "2026-10-23T22:00:00.000Z",
    "2026-10-24T22:00:00.000Z", // 25 oct. : jour de 25 h
    "2026-10-25T23:00:00.000Z", // 26 oct. 00:00 CET
    "2026-10-26T23:00:00.000Z",
    "2026-10-27T23:00:00.000Z",
  ]);
  assert.equal(iso(p.start), "2026-10-21T22:00:00.000Z");
  assert.equal(p.end, now);
  // Période précédente : sept jours plus tôt, sur la même durée écoulée (6 j 12 h).
  assert.equal(iso(p.prevStart), "2026-10-14T22:00:00.000Z");
  assert.equal(iso(p.prevEnd), "2026-10-21T10:00:00.000Z");
  assert.equal(p.prevBuckets.length, 7);
  assert.equal(iso(p.prevBuckets[0]), "2026-10-14T22:00:00.000Z");
});

test("un instant tombe dans le jour de Zurich qui le contient, même le jour de 25 h", () => {
  const now = Date.parse("2026-10-28T10:00:00Z");
  const p = parsePeriod({ p: "7d" }, now);
  assert.equal(bucketIndex(p.buckets, p.bucket, Date.parse("2026-10-25T22:30:00Z")), 3, "23:30 CET le 25 → jour du 25");
  assert.equal(bucketIndex(p.buckets, p.bucket, Date.parse("2026-10-25T23:00:00Z")), 4, "minuit CET → jour du 26");
  assert.equal(bucketIndex(p.buckets, p.bucket, Date.parse("2026-10-21T21:59:59Z")), -1, "avant la période");
  assert.equal(bucketIndex(p.buckets, p.bucket, Date.parse("2026-10-28T23:00:00Z")), -1, "après la dernière tranche (minuit du 29)");
});

test("24 h : vingt-quatre heures pleines, la dernière en cours ; précédente = 24 h plus tôt", () => {
  const now = Date.parse("2026-12-05T22:41:00Z");
  const p = parsePeriod({ p: "24h" }, now);
  assert.equal(p.bucket, "hour");
  assert.equal(p.buckets.length, 24);
  assert.equal(iso(p.buckets[0]), "2026-12-04T23:00:00.000Z");
  assert.equal(iso(p.buckets[23]), "2026-12-05T22:00:00.000Z");
  assert.equal(iso(p.prevStart), "2026-12-03T23:00:00.000Z");
  assert.equal(iso(p.prevEnd), "2026-12-04T22:41:00.000Z");
});

test("par défaut et pour une valeur inconnue : 30 jours, comparés", () => {
  const now = Date.parse("2026-12-05T12:00:00Z");
  for (const p of [parsePeriod({}, now), parsePeriod({ p: "1y" }, now), parsePeriod({ p: ["7d", "x"] }, now)]) {
    assert.ok(["30d", "7d"].includes(p.key));
  }
  const d = parsePeriod({}, now);
  assert.equal(d.key, "30d");
  assert.equal(d.buckets.length, 30);
  assert.equal(d.compare, true);
});

test("sans comparaison demandée : aucune période précédente", () => {
  const p = parsePeriod({ p: "90d", cmp: "none" }, Date.parse("2026-12-05T12:00:00Z"));
  assert.equal(p.compare, false);
  assert.equal(p.prevStart, null);
  assert.equal(p.prevEnd, null);
  assert.deepEqual(p.prevBuckets, []);
});

test("tout : depuis la première donnée, en semaines au-delà de 120 jours, sans comparaison", () => {
  const now = Date.parse("2026-12-05T12:00:00Z");
  const long = parsePeriod({ p: "all" }, now, Date.parse("2026-03-10T09:00:00Z"));
  assert.equal(long.bucket, "week");
  assert.equal(iso(long.buckets[0]), "2026-03-08T23:00:00.000Z", "lundi 9 mars 00:00 à Zurich");
  assert.equal(long.prevStart, null);
  assert.equal(long.compare, false);
  const short = parsePeriod({ p: "all" }, now, Date.parse("2026-11-20T09:00:00Z"));
  assert.equal(short.bucket, "day");
  assert.equal(iso(short.start), "2026-11-19T23:00:00.000Z");
  // Sans aucune donnée : 30 derniers jours, pour ne pas dessiner un axe vide d'un jour.
  assert.equal(parsePeriod({ p: "all" }, now, null).buckets.length, 30);
});
