/**
 * CONSOLE ADMIN — les huit métriques nord du cockpit, sur la période choisie et comparées à la
 * précédente. Faits écrits à la main (aucune base) : chaque attendu se recompte sur le scénario.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { computeCockpit } from "../lib/admin/cockpit";
import { parsePeriod } from "../lib/admin/period";
import { indexMrr } from "../lib/admin/revenue";
import type { CockpitInput, FactUser } from "../lib/admin/types";

const NOW = Date.parse("2026-12-05T12:00:00Z");
const d = (s: string) => Date.parse(`${s}T10:00:00Z`);
const user = (id: string, created: string | null, extra: Partial<FactUser> = {}): FactUser => ({
  id, email: `${id}@example.com`, createdAt: created ? d(created) : null, createdEstimated: false, method: "google",
  internal: false, owner: false, mcp: false, country: null, plan: null, lastActiveAt: null, firstGenerationAt: null, ...extra,
});

// Période « 7 jours » : du 29 nov. 00:00 (Zurich) à maintenant ; précédente : du 22 nov. au 28 nov. 12:00 UTC.
function scenario(): CockpitInput {
  const users = [
    user("owner", "2026-09-01", { owner: true, internal: true, lastActiveAt: NOW - 60_000 }),
    user("u1", "2026-12-01", { firstGenerationAt: d("2026-12-02") }),
    user("u2", "2026-12-03", { lastActiveAt: NOW - 5 * 60_000 }),
    user("u3", "2026-11-25", { firstGenerationAt: d("2026-11-26") }),
    user("e2e", "2026-12-02", { method: "e2e", internal: true, firstGenerationAt: d("2026-12-02") }),
    user("u4", "2026-10-01"),
    user("u5", "2026-10-20"),
    user("u6", "2026-10-25"),
    user("u7", "2026-11-16"),
  ];
  const payments = [
    { userId: "u1", kind: "pack" as const, paidAt: d("2026-12-02"), grossUsd: 36, netUsd: 34 },
    { userId: "u1", kind: "subscription" as const, paidAt: d("2026-12-04"), grossUsd: 30, netUsd: 29.5 },
    { userId: "u3", kind: "subscription" as const, paidAt: d("2026-11-26"), grossUsd: 30, netUsd: 29.5 },
    // Pack remboursé en entier : ni encaissé, ni payant.
    { userId: "u4", kind: "pack" as const, paidAt: d("2026-12-01"), grossUsd: 10, netUsd: 0 },
  ];
  const mrr = indexMrr(
    [
      { userId: "u1", paidAt: d("2026-12-04"), basisUsd: 30, interval: "month" },
      { userId: "u3", paidAt: d("2026-11-26"), basisUsd: 30, interval: "month" },
    ],
    [],
    new Set(["owner"]),
  );
  return {
    now: NOW,
    users,
    payments,
    mrr,
    costs: [
      { userId: "u1", at: d("2026-12-02"), usd: 2, calls: 4 },
      { userId: "u3", at: d("2026-11-26"), usd: 1, calls: 2 },
      { userId: "owner", at: d("2026-12-03"), usd: 10, calls: 9 },
      { userId: "free-tool", at: d("2026-12-03"), usd: 0.5, calls: 1 },
    ],
    activity: [
      { userId: "u1", at: d("2026-12-02") },
      { userId: "u3", at: d("2026-11-26") },
      { userId: "u4", at: d("2026-10-30") },
      { userId: "u5", at: d("2026-11-18") },
    ],
  };
}

const metric = (key: string) => {
  const c = computeCockpit(scenario(), parsePeriod({ p: "7d" }, NOW));
  const m = c.metrics.find((x) => x.key === key);
  assert.ok(m, `métrique ${key}`);
  return m;
};

test("MRR : stock à la fin de chaque période, reconstruit depuis les factures", () => {
  const m = metric("mrr");
  assert.equal(m.value, 60);
  assert.equal(m.previous, 30);
  assert.equal(m.series.at(-1), 60);
  assert.equal(m.series[0], 30, "fin du 29 nov. : seul u3 paie");
});

test("encaissé net : flux de la période, hors propriétaire", () => {
  const net = metric("revenue");
  assert.equal(net.value, 63.5);
  assert.equal(net.previous, 29.5);
});

test("payants : comptes avec un paiement non remboursé dans les 30 jours qui précèdent", () => {
  const payers = metric("payers");
  assert.equal(payers.value, 2, "u1 (deux paiements, compté une fois) et u3 ; u4 remboursé en entier ne compte pas");
  assert.equal(payers.previous, 1, "au 28 nov. : u3 seul");
  assert.equal(payers.rollingDays, 30);
});

test("inscrits : hors propriétaire, relecteurs et personas de test ; série par jour de Zurich", () => {
  const m = metric("signups");
  assert.equal(m.value, 2);
  assert.equal(m.previous, 1);
  assert.deepEqual(m.series, [0, 0, 1, 0, 1, 0, 0]);
});

test("activation : sur les inscrits dont les 7 jours se sont écoulés dans la fenêtre ; les plus récents à part", () => {
  const m = metric("activation");
  assert.equal(m.value, 1, "fenêtre close du 28 nov. au 5 déc. : u3 (inscrit le 25, actif le 26)");
  assert.equal(m.previous, 0, "7 jours d'avant : u7 (inscrit le 16) jamais actif");
  assert.equal(m.detail?.base, 1);
  assert.equal(m.detail?.pending, 1, "u2 a encore jusqu'au 10 déc. ; u1 déjà activé n'attend plus");
});

test("courbe d'un taux : à chaque date, le taux sur les 7 jours glissants (pas un taux par jour)", () => {
  const m = metric("activation");
  assert.equal(m.rollingDays, 7);
  assert.equal(m.series.at(-1), 1, "au 5 déc. : cohorte du 28 nov. au 5 déc. moins 7 jours, u3");
  assert.equal(m.series[0], 0, "au 29 nov. : cohorte du 15 au 22 nov., u7 non activé");
});

test("taux sur une fenêtre élargie : comparé à la fenêtre d'avant de même longueur, sans recouvrement", () => {
  const c = computeCockpit(scenario(), parsePeriod({ p: "24h" }, NOW));
  const r = c.metrics.find((x) => x.key === "retention")!;
  assert.equal(r.prevOffsetDays, 28, "24 h élargies à 28 jours : la comparaison est aux 28 jours d'avant");
  assert.equal(r.prevSeries.at(-1), r.previous, "le dernier point comparé est la valeur précédente de la tuile");
});

test("rétention S+4 : comptes dont la 4e semaine s'est close dans les 28 derniers jours au moins", () => {
  const m = metric("retention");
  assert.equal(m.value, 0.5, "u5 revenu en S+4, u6 non ; u4 mûr trop tôt pour la fenêtre");
  assert.equal(m.previous, 1, "les 28 jours d'avant : u4, revenu en S+4");
  assert.equal(m.detail?.base, 2);
});

test("marge IA : encaissé net − coût du modèle des clients ; propriétaire, tests et outil gratuit à part", () => {
  const m = metric("margin");
  assert.equal(m.value, 61.5);
  assert.equal(m.previous, 28.5);
  assert.equal(m.detail?.costUsd, 2);
  assert.equal(m.detail?.asideUsd, 10.5, "10 $ du propriétaire + 0,50 $ de l'outil gratuit, hors marge mais montrés");
});

test("actifs maintenant : clients actifs dans les 15 dernières minutes, sans comparaison", () => {
  const m = metric("active");
  assert.equal(m.value, 1, "u2 ; le propriétaire ne compte pas");
  assert.equal(m.previous, null);
});

test("sans comparaison : aucune valeur ni série précédente", () => {
  const c = computeCockpit(scenario(), parsePeriod({ p: "7d", cmp: "none" }, NOW));
  for (const m of c.metrics) {
    assert.equal(m.previous, null, m.key);
    assert.deepEqual(m.prevSeries, [], m.key);
  }
});
