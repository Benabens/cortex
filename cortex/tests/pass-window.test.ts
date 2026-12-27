/**
 * FENÊTRE DU PASS EXAMENS (24/12/2026) : 6 semaines AVANT la date d'examen, fin = fin de la
 * journée d'examen à Zurich ; début = max(achat, fin − 42 jours). Date absente, passée ou
 * invalide → [achat, achat + 42 jours]. Fonctions pures (aussi utilisées par l'écran).
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { lastDayOfEnd, PASS_DAYS, passWindow, validExamDate, zurichDate } from "../lib/billing/pass-window";

const at = "2026-12-24 10:00:00";

test("examen à plus de 6 semaines : fenêtre = les 42 jours avant la fin du jour d'examen (heure de Zurich)", () => {
  // 15/03/2027 : heure d'hiver (UTC+1) → fin du jour = 15/03 23:00 UTC (exclusive : minuit à Zurich).
  const w = passWindow({ examDate: "2027-03-15", purchasedAt: at });
  assert.equal(w.examDate, "2027-03-15");
  assert.equal(w.endsAt, "2027-03-15 23:00:00");
  assert.equal(w.startsAt, "2027-02-01 23:00:00");
  assert.equal(w.lastDay, "2027-03-15");
  assert.equal(PASS_DAYS, 42);
});

test("examen en été : la fin suit l'heure d'été de Zurich (UTC+2)", () => {
  const w = passWindow({ examDate: "2027-06-20", purchasedAt: "2027-06-01 08:00:00" });
  assert.equal(w.endsAt, "2027-06-20 22:00:00");
  // Moins de 6 semaines avant l'examen : le pass commence à l'achat.
  assert.equal(w.startsAt, "2027-06-01 08:00:00");
  assert.equal(w.lastDay, "2027-06-20");
});

test("examen à moins de 6 semaines : début = achat, fin = fin du jour d'examen", () => {
  const w = passWindow({ examDate: "2027-01-10", purchasedAt: at });
  assert.equal(w.startsAt, at);
  assert.equal(w.endsAt, "2027-01-10 23:00:00");
});

test("examen aujourd'hui : pass valable jusqu'à minuit (Zurich)", () => {
  const w = passWindow({ examDate: "2026-12-24", purchasedAt: at });
  assert.equal(w.startsAt, at);
  assert.equal(w.endsAt, "2026-12-24 23:00:00");
});

test("date inconnue, passée, invalide ou trop lointaine → 42 jours à partir de l'achat", () => {
  for (const examDate of [null, undefined, "", "2026-12-23", "2026-02-30", "demain", "2027-13-01", "2028-06-01"]) {
    const w = passWindow({ examDate, purchasedAt: at });
    assert.equal(w.examDate, null, String(examDate));
    assert.equal(w.startsAt, at, String(examDate));
    assert.equal(w.endsAt, "2027-02-04 10:00:00", String(examDate));
    // Les crédits cessent le 04/02 à 11 h (Zurich) : le dernier jour ENTIER, que l'écran annonce
    // « inclus », est le 03/02.
    assert.equal(w.lastDay, "2027-02-03", String(examDate));
  }
});

test("dernier jour : celui que lastDayOfEnd donne pour la fin enregistrée, minuit compris", () => {
  assert.equal(lastDayOfEnd("2027-02-04 10:00:00"), "2027-02-03");
  assert.equal(lastDayOfEnd("2027-01-20 23:00:00"), "2027-01-20", "fin à minuit (Zurich, hiver) : le jour qui se termine");
  assert.equal(lastDayOfEnd("2027-06-20 22:00:00"), "2027-06-20", "fin à minuit (Zurich, été)");
  assert.equal(lastDayOfEnd("2027-01-20 23:00:01"), "2027-01-20");
});

test("validExamDate : AAAA-MM-JJ réelle, pas avant aujourd'hui (Zurich), au plus un an devant", () => {
  assert.equal(validExamDate("2027-01-15", at), "2027-01-15");
  assert.equal(validExamDate(" 2027-01-15 ", at), "2027-01-15");
  assert.equal(validExamDate("2026-12-24", at), "2026-12-24");
  assert.equal(validExamDate("2026-12-23", at), null);
  assert.equal(validExamDate("2027-02-29", at), null);
  assert.equal(validExamDate("2027-12-24", at), "2027-12-24");
  assert.equal(validExamDate("2027-12-26", at), null);
  assert.equal(validExamDate(20270115, at), null);
  // 23 h 30 UTC le 24/12 = déjà le 25 à Zurich : le 24 est passé.
  assert.equal(validExamDate("2026-12-24", "2026-12-24 23:30:00"), null);
});

test("zurichDate : date civile à Zurich d'un instant UTC", () => {
  assert.equal(zurichDate("2026-12-24 22:59:59"), "2026-12-24");
  assert.equal(zurichDate("2026-12-24 23:00:00"), "2026-12-25");
  assert.equal(zurichDate("2027-06-20 21:59:59"), "2027-06-20");
});

test("changement d'heure dans la fenêtre (examen fin avril) : le début tombe à minuit à Zurich, 42 jours CALENDAIRES avant la fin", () => {
  // Fin : 28/04/2027 à minuit (heure d'été, UTC+2) = 22:00 UTC. 42 jours avant : 18/03 à 00:00 (heure
  // d'hiver, UTC+1) = 17/03 23:00 UTC — et non 22:00 UTC (23 h à Zurich), ce que donnerait 42 × 24 h.
  const w = passWindow({ examDate: "2027-04-28", purchasedAt: "2027-01-04 09:00:00" });
  assert.equal(w.endsAt, "2027-04-28 22:00:00");
  assert.equal(w.startsAt, "2027-03-17 23:00:00");
  // Sens inverse (examen fin octobre, retour à l'heure d'hiver le 31/10/2027).
  const o = passWindow({ examDate: "2027-11-05", purchasedAt: "2027-08-01 09:00:00" });
  assert.equal(o.endsAt, "2027-11-05 23:00:00");
  assert.equal(o.startsAt, "2027-09-24 22:00:00");
});
