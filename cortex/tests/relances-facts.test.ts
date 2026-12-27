/**
 * RELANCES : lecture des faits depuis la base (lib/relances/facts), sur SQLite jetable. Exclus :
 * propriétaire, personas de test (e2e), relecteur, comptes supprimés, comptes sans adresse.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-relances-facts-"));
process.env.CORTEX_DATA_DIR = tmp;
delete process.env.DB_DRIVER;
delete process.env.DATABASE_URL;
process.env.CORTEX_OWNER_USER_ID = "owner";
delete process.env.CORTEX_OWNER_EMAIL;
// Coût d'un examen blanc figé ici (le vrai prix peut changer sans toucher à ce test).
process.env.CREDITS_COST_JSON = JSON.stringify({ exam: 6 });

const T = (s: string) => Date.parse(s);
const NOW = T("2027-01-10T09:00:00Z");
let run: (sql: string, ...p: Array<string | number | null>) => Promise<void>;

before(async () => {
  ({ authRun: run } = await import("../db/auth-store"));
  const user = (id: string, email: string | null, created: string | null, method: string | null = "google", locale: string | null = null) =>
    run(`INSERT INTO users (id, email, name, created_at, signup_method, locale) VALUES (?,?,?,?,?,?)`, id, email, id, created, method, locale);
  await user("stu", "stu@example.test", "2027-01-02T10:00:00.000Z", "google", "en");
  await user("owner", "ben@example.test", "2026-09-01T10:00:00.000Z");
  await user("persona", "e2e@example.test", "2027-01-02T10:00:00.000Z", "e2e-test");
  await user("reviewer", "review@example.test", "2027-01-02T10:00:00.000Z", null);
  await run(`INSERT INTO accounts (provider, provider_account_id, user_id, type) VALUES ('review', 'r1', 'reviewer', 'credentials')`);
  await user("noaddr", null, "2027-01-02T10:00:00.000Z");
  // Les faits de l'étudiant.
  await run(`INSERT INTO course_creation_events (course_id, user_id, created_at) VALUES ('stu-cs202', 'stu', '2027-01-02 11:00:00')`);
  await run(`INSERT INTO courses (id, owner_user_id, name, short, exam_date, created_at) VALUES ('stu-cs202', 'stu', 'OS', 'CS-202', '2027-01-25', '2027-01-02 11:00:00')`);
  await run(`INSERT INTO courses (id, owner_user_id, name, short, exam_date, created_at) VALUES ('stu-math', 'stu', 'Analyse', 'MATH-101', '2027-01-28T13:30:00Z', '2027-01-03 11:00:00')`);
  await run(`INSERT INTO oauth_grants (id, user_id, client_id, scope, resource, created_at, last_used_at) VALUES ('g1', 'stu', 'claude', 'mcp', 'r', '2027-01-03 09:00:00', '2027-01-08 18:00:00')`);
  await run(`INSERT INTO gen_events (user_id, bucket, kind, course, day, created_at) VALUES ('stu', 'gen', 'exam', 'stu-cs202', '2027-01-04', '2027-01-04 15:00:00')`);
  await run(`INSERT INTO gen_events (user_id, bucket, kind, course, day, created_at) VALUES ('stu', 'assist', 'drill', 'stu-cs202', '2027-01-06', '2027-01-06 20:00:00')`);
  await run(`INSERT INTO tenants (user_id, course, schema_name, last_seen) VALUES ('stu', 'stu-cs202', 't_x', '2027-01-09 08:00:00')`);
  await run(`INSERT INTO checkout_locks (user_id, session_id, created_at) VALUES ('stu', 'cs_1', '2027-01-07 10:00:00')`);
  await run(`INSERT INTO stripe_purchases (session_id, user_id, credits_centi, created_at) VALUES ('cs_0', 'stu', 1000, '2027-01-05 10:00:00')`);
  await run(`INSERT INTO credit_transactions (user_id, delta, reason, ref, unit, created_at) VALUES ('stu', 1000, 'purchase', 'p1', 'centi', '2027-01-05 10:00:00')`);
  await run(`INSERT INTO credit_transactions (user_id, delta, reason, ref, unit, created_at) VALUES ('stu', -600, 'gen', 'j1', 'centi', '2027-01-06 10:00:00')`);
  await run(`INSERT INTO subscriptions (user_id, status, plan, cancel_at_period_end, status_at, updated_at) VALUES ('stu', 'active', 'pro_monthly', 1, '2027-01-08 12:00:00', '2027-01-08 12:00:00')`);
  await run(`INSERT INTO relance_prefs (user_id, tips_off_at, offers_optin, timezone, updated_at) VALUES ('stu', '2027-01-09T10:00:00.000Z', 1, 'America/New_York', '2027-01-09T10:00:00.000Z')`);
  // Les mêmes faits chez les comptes exclus : ils ne doivent rien faire apparaître.
  for (const u of ["owner", "persona", "reviewer", "noaddr"]) {
    await run(`INSERT INTO course_creation_events (course_id, user_id, created_at) VALUES (?, ?, '2027-01-02 11:00:00')`, `${u}-c`, u);
  }
});

after(() => {
  for (const k of ["CORTEX_DATA_DIR", "CORTEX_OWNER_USER_ID", "CREDITS_COST_JSON"]) delete process.env[k];
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("date d'examen sans heure : 8 h à Paris, été comme hiver", async () => {
  const { examStamp } = await import("../lib/relances/facts");
  assert.equal(examStamp("2027-01-25"), T("2027-01-25T07:00:00Z"));
  assert.equal(examStamp("2027-06-15"), T("2027-06-15T06:00:00Z"));
  assert.equal(examStamp("2027-06-15T13:30:00Z"), T("2027-06-15T13:30:00Z"));
});

test("seuls les vrais étudiants : ni propriétaire, ni persona, ni relecteur, ni compte sans adresse", async () => {
  const { loadStudents } = await import("../lib/relances/facts");
  const list = await loadStudents(NOW);
  assert.deepEqual(list.map((s) => s.id), ["stu"]);
});

test("les faits de l'étudiant, tels que le moteur les attend", async () => {
  const { loadStudents } = await import("../lib/relances/facts");
  const [s] = await loadStudents(NOW);
  const first = (k: string) => s.facts.filter((f) => f.kind === k).map((f) => f.at).sort((a, b) => a - b)[0];
  assert.equal(first("signup"), T("2027-01-02T10:00:00Z"));
  assert.equal(first("course"), T("2027-01-02T11:00:00Z"));
  assert.equal(first("mcp"), T("2027-01-03T09:00:00Z"));
  assert.equal(first("mock"), T("2027-01-04T15:00:00Z"));
  assert.equal(first("checkout"), T("2027-01-07T10:00:00Z"));
  assert.equal(first("purchase"), T("2027-01-05T10:00:00Z"));
  assert.equal(first("cancel"), T("2027-01-08T12:00:00Z"));
  // 10 crédits achetés, 6 dépensés : il en reste 4, moins qu'un examen blanc (6 ici).
  assert.equal(first("credits_low"), T("2027-01-06T10:00:00Z"));
  const visits = s.facts.filter((f) => f.kind === "activity").map((f) => f.at);
  assert.ok(visits.includes(T("2027-01-06T20:00:00Z")), "une aide compte comme une venue");
  assert.ok(visits.includes(T("2027-01-08T18:00:00Z")), "l'assistant utilisé compte comme une venue");
  assert.ok(visits.includes(T("2027-01-09T08:00:00Z")), "la dernière visite d'un cours compte");
  assert.deepEqual(s.exams.map((x) => x.course), ["CS-202", "MATH-101"]);
  assert.deepEqual(s.exams.map((x) => x.courseId), ["stu-cs202", "stu-math"]);
  assert.equal(s.exams[0].at, T("2027-01-25T07:00:00Z"), "un jour seul : 8 h à Paris (hiver)");
  assert.equal(s.offersOffAt, null);
  assert.equal(s.exams[1].at, T("2027-01-28T13:30:00Z"));
  assert.equal(s.paid, true);
  assert.equal(s.offersOptIn, true);
  assert.equal(s.tipsOffAt, T("2027-01-09T10:00:00Z"));
  assert.equal(s.timezone, "America/New_York");
  assert.equal(s.locale, "en");
  assert.ok(s.facts.every((f) => f.at <= NOW));
});

test("résiliation : datée à sa première observation, pas par le dernier événement Stripe (un seul « Pro résilié »)", async () => {
  const { loadStudents } = await import("../lib/relances/facts");
  const cancelAt = async () => (await loadStudents(NOW))[0].facts.filter((f) => f.kind === "cancel").map((f) => f.at);
  // Vu une première fois (résiliation programmée le 8) : c'est sa date.
  assert.deepEqual(await cancelAt(), [T("2027-01-08T12:00:00Z")]);
  // Fin de période : Stripe supprime l'abonnement et réécrit status_at. Le fait ne bouge pas : même clé, pas de second mail,
  // et une résiliation programmée avant la première mise en marche ne devient pas un fait récent.
  await run(`UPDATE subscriptions SET status = 'canceled', status_at = '2027-01-09 23:00:00', updated_at = '2027-01-09 23:00:00' WHERE user_id = 'stu'`);
  assert.deepEqual(await cancelAt(), [T("2027-01-08T12:00:00Z")]);
  // Réabonné (plus de résiliation en cours) : plus de fait « cancel ».
  await run(`UPDATE subscriptions SET status = 'active', cancel_at_period_end = 0 WHERE user_id = 'stu'`);
  assert.deepEqual(await cancelAt(), []);
  await run(`UPDATE subscriptions SET status = 'active', cancel_at_period_end = 1, status_at = '2027-01-08 12:00:00' WHERE user_id = 'stu'`);
});

test("l'export des données du compte contient ses préférences et ses mails de relance", async () => {
  const { writeAccountExport } = await import("../lib/account-export");
  const { recordDecision } = await import("../lib/relances/store");
  await recordDecision({ key: "stu|sept_jours|e", rule: "sept_jours", studentId: "stu", factAt: 1, dueAt: 1, at: T("2027-01-09T09:00:00Z"), status: "retenu", reason: "refuse_conseils", log: [] });
  const dir = fs.mkdtempSync(path.join(tmp, "export-"));
  const r = await writeAccountExport("stu", dir);
  assert.ok(r.files.includes("export/relances.json"));
  const data = JSON.parse(fs.readFileSync(path.join(dir, "export", "relances.json"), "utf8"));
  assert.equal(data.preferences.timezone, "America/New_York");
  assert.equal(data.preferences.offers_optin, 1);
  assert.deepEqual(data.decisions.map((d: { rule: string; reason: string }) => [d.rule, d.reason]), [["sept_jours", "refuse_conseils"]]);
});

test("un compte supprimé disparaît avec ses lignes de relances", async () => {
  const { deleteAccount } = await import("../lib/account-deletion");
  const { claimSend, recordDecision, readPrefs, readJournal } = await import("../lib/relances/store");
  const { loadStudents } = await import("../lib/relances/facts");
  await claimSend({ key: "stu|premier_cours|x", userId: "stu", rule: "premier_cours" });
  await recordDecision({ key: "stu|premier_cours|x", rule: "premier_cours", studentId: "stu", factAt: 1, dueAt: 1, at: 1, status: "retenu", reason: "suspendu", log: [] });
  const r = await deleteAccount("stu");
  assert.equal(r.deleted, true);
  assert.equal((await readPrefs()).has("stu"), false);
  assert.equal((await readJournal({ userId: "stu" })).length, 0);
  assert.equal((await claimSend({ key: "stu|premier_cours|x", userId: "stu", rule: "premier_cours" })).state, "won", "plus aucune trace de l'envoi");
  assert.deepEqual((await loadStudents(NOW)).map((s) => s.id), []);
  const { authAll } = await import("../db/auth-store");
  assert.deepEqual(await authAll(`SELECT user_id FROM relance_cancels WHERE user_id = 'stu'`), [], "la résiliation mémorisée part avec le compte");
});
