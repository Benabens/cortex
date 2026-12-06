/**
 * CONSOLE ADMIN — alertes en cours (bandeau du cockpit), sur les faits : compte payant en perte
 * (la règle de Ben : un compte reste en bénéfice), plafond IA du mois, pic d'échecs des
 * générations, jobs bloqués, prix Stripe illisibles, tenants illisibles. Seuils par défaut ici ;
 * le lot « alertes » les rend réglables.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { envThresholds } from "../lib/admin/alert-settings";
import { evaluateAlerts, type AlertInput } from "../lib/admin/alerts";

/** Les seuils d'une console jamais réglée, sans variable : ceux du bilan e-mail. */
const DEFAULT_THRESHOLDS = envThresholds({});

const NOW = Date.parse("2026-12-05T12:00:00Z");
const H = 3_600_000;

function base(): AlertInput {
  return {
    now: NOW,
    users: [
      { id: "owner", owner: true, internal: true, email: "ben@example.com" },
      { id: "u1", owner: false, internal: false, email: "a@example.com" },
      { id: "u2", owner: false, internal: false, email: "b@example.com" },
    ],
    payments: [{ userId: "u1", kind: "subscription", paidAt: NOW - 10 * 24 * H, grossUsd: 30, netUsd: 29 }],
    costs: [
      { userId: "u1", at: NOW - 2 * H, usd: 12, calls: 3 },
      { userId: "u2", at: NOW - 2 * H, usd: 3, calls: 1 },
      { userId: "owner", at: NOW - 2 * H, usd: 80, calls: 30 },
    ],
    spend: { monthUsd: 20, capUsd: 50 },
    jobs: [],
    jobsRead: { tenants: 3, skipped: 0, degraded: 0 },
    stripe: { configured: false, prices: [] },
    unreadable: [],
    fx: { configured: true, foreign: 0 },
  };
}
const keys = (i: AlertInput) => evaluateAlerts(i, DEFAULT_THRESHOLDS).map((a) => a.key);

test("tout va bien : aucune alerte (le propriétaire qui dépense et un gratuit qui coûte n'en sont pas)", () => {
  assert.deepEqual(keys(base()), []);
});

test("un compte payant dont le modèle a coûté plus que l'encaissé est critique, et nommé", () => {
  const i = base();
  i.costs.push({ userId: "u1", at: NOW - H, usd: 20, calls: 4 });
  const [a] = evaluateAlerts(i, DEFAULT_THRESHOLDS);
  assert.equal(a.key, "paying_loss");
  assert.equal(a.severity, "critical");
  assert.equal(a.count, 1);
  assert.deepEqual(a.users, ["u1"]);
});

test("plafond IA : avertissement à 80 %, critique à 100 %", () => {
  const i = base();
  i.spend = { monthUsd: 41, capUsd: 50 };
  assert.deepEqual(evaluateAlerts(i, DEFAULT_THRESHOLDS).map((a) => [a.key, a.severity]), [["cap", "warning"]]);
  i.spend = { monthUsd: 50, capUsd: 50 };
  assert.deepEqual(evaluateAlerts(i, DEFAULT_THRESHOLDS).map((a) => [a.key, a.severity]), [["cap", "critical"]]);
  i.spend = { monthUsd: 500, capUsd: null };
  assert.deepEqual(keys(i), [], "sans plafond, rien à mesurer");
});

test("échecs des générations sur 24 h : alerte au-delà du seuil, seulement sur assez de jobs", () => {
  const i = base();
  const job = (status: string, type = "exam") => ({ owner: "u1", type, status, created: NOW - 3 * H, updated: NOW - 2 * H, alive: NOW - 2 * H, code: status === "error" ? "x" : null, shortfall: null, ref: null, via: null });
  i.jobs = [job("error"), job("done"), job("done"), job("done")];
  assert.deepEqual(keys(i), [], "4 jobs : trop peu pour conclure");
  i.jobs.push(job("done"), job("error", "ingest"));
  const fail = evaluateAlerts(i, DEFAULT_THRESHOLDS).find((a) => a.key === "fail_rate");
  assert.ok(fail, "1 échec sur 5 générations = 20 %");
  assert.equal(fail.count, 1);
  assert.equal(fail.base, 5, "l'import échoué ne compte pas");
});

test("seuils et règles de la console : au-delà du taux seulement, comme le bilan ; une règle coupée disparaît, une lecture ratée jamais", () => {
  const i = base();
  const job = (status: string) => ({ owner: "u1", type: "qcm", status, created: NOW - 3 * H, updated: NOW - 2 * H, alive: NOW - 2 * H, code: status === "error" ? "x" : null, shortfall: null, ref: null, via: null });
  i.jobs = [job("error"), ...Array.from({ length: 9 }, () => job("done"))];
  assert.deepEqual(keys(i), ["fail_rate"], "10 % > 5 %");
  assert.deepEqual(evaluateAlerts(i, { ...DEFAULT_THRESHOLDS, failRate: 0.1 }).map((a) => a.key), [], "égal au seuil : pas au-delà");
  i.unreadable = ["stripe"];
  assert.deepEqual(evaluateAlerts(i, DEFAULT_THRESHOLDS, ["fail_rate"]).map((a) => a.key), ["sources_unreadable"]);
});

test("job bloqué : en cours sans signe de vie depuis plus d'une heure", () => {
  const i = base();
  i.jobs = [{ owner: "u2", type: "qcm", status: "running", created: NOW - 3 * H, updated: NOW - 2 * H, alive: NOW - 2 * H, code: null, shortfall: null, ref: null, via: "web" }];
  assert.deepEqual(keys(i), ["stuck"]);
  i.jobs[0].alive = NOW - 10 * 60_000;
  assert.deepEqual(keys(i), []);
});

test("Stripe configuré mais aucun prix lu ; tenants illisibles", () => {
  const i = base();
  i.stripe = { configured: true, prices: [] };
  i.jobsRead = { tenants: 3, skipped: 1, degraded: 0 };
  assert.deepEqual(keys(i).sort(), ["jobs_unreadable", "stripe_prices"]);
});

test("un compte remboursé en entier qui consomme reste un compte payant en perte", () => {
  const f = base();
  f.payments = [{ userId: "u2", kind: "pack", paidAt: NOW - 5 * 24 * H, grossUsd: 10, netUsd: 0 }];
  const loss = evaluateAlerts(f, DEFAULT_THRESHOLDS).find((a) => a.key === "paying_loss");
  assert.deepEqual(loss?.users, ["u2"], "net à 0 après remboursement, 3 $ de modèle : en perte");
});

test("une source illisible est dite, pas affichée comme un zéro", () => {
  const f = base();
  f.unreadable = ["paiements", "jobs"];
  const a = evaluateAlerts(f, DEFAULT_THRESHOLDS).find((x) => x.key === "sources_unreadable");
  assert.equal(a?.severity, "critical");
  assert.deepEqual(a?.sources, ["paiements", "jobs"]);
});

test("sans taux de change réglé, les euros comptés au pair sont signalés", () => {
  const f = base();
  f.fx = { configured: false, foreign: 3 };
  assert.equal(evaluateAlerts(f, DEFAULT_THRESHOLDS).find((a) => a.key === "fx_default")?.count, 3);
  f.fx = { configured: true, foreign: 3 };
  assert.equal(evaluateAlerts(f, DEFAULT_THRESHOLDS).find((a) => a.key === "fx_default"), undefined);
});
