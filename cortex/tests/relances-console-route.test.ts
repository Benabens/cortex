/**
 * RELANCES, les gestes de la console (/api/admin/relances) : valider, retirer, remettre, tout
 * valider, régler, suspendre un étudiant. Propriétaire seulement (404 pour tout autre compte), même
 * origine et corps JSON exigés (CSRF, comme les autres routes /admin), chaque geste tracé dans
 * admin_audit. Aucun mail ne part : « valider » pose un accord, l'envoi (lot B) fera le reste.
 * Postgres réel (PGlite).
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { NextRequest } from "next/server";

process.env.DB_DRIVER = "postgres";
process.env.DATABASE_URL = "pglite://memory";
process.env.CORTEX_OWNER_EMAIL = "ben@example.com";
delete process.env.CORTEX_OWNER_USER_ID;
delete process.env.RELANCES_ENABLED;

const OWNER = "usr_rel_owner";
const OTHER = "usr_rel_other";
const STUDENT = "usr_rel_student";
const H = 3_600_000;

before(async () => {
  const { authRun } = await import("../db/auth-store");
  const { saveSettings } = await import("../lib/relances/store");
  const iso = (t: number) => new Date(t).toISOString();
  await authRun(`INSERT INTO users (id, email, name, created_at) VALUES (?,?,?,?)`, OWNER, "ben@example.com", "Ben", iso(Date.now() - 900 * H));
  await authRun(`INSERT INTO users (id, email, name, created_at) VALUES (?,?,?,?)`, OTHER, "alice@example.com", "Alice", iso(Date.now() - 900 * H));
  // Mise en marche il y a deux heures ; l'étudiant s'est inscrit après : « Premier cours » attend l'accord.
  // (Pas de pause : ce qui devient dû pendant une pause générale est retenu « en pause ». La route n'envoie rien.)
  await saveSettings({ enabled: true }, "setup", Date.now() - 2 * H);
  await authRun(`INSERT INTO users (id, email, name, created_at) VALUES (?,?,?,?)`, STUDENT, "leo@example.com", "Léo", iso(Date.now() - H));
  await authRun(`DELETE FROM admin_audit`);
});

after(async () => {
  const { closePostgres } = await import("../db/driver-postgres");
  await closePostgres();
  for (const k of ["DB_DRIVER", "DATABASE_URL", "CORTEX_OWNER_EMAIL"]) delete process.env[k];
});

type Opts = { user?: string | null; origin?: string | null; type?: string; method?: string };

async function call(body: unknown, { user = OWNER, origin = "http://cortex.test", type = "application/json", method = "POST" }: Opts = {}) {
  const mod = await import("../app/api/admin/relances/route");
  const headers = new Headers({ "accept-language": "fr", "content-type": type });
  if (user) headers.set("x-cortex-user", user);
  if (origin) headers.set("origin", origin);
  const req = new NextRequest("http://cortex.test/api/admin/relances", { method, headers, ...(method === "POST" ? { body: JSON.stringify(body) } : {}) });
  const handler = (mod as unknown as Record<string, (r: NextRequest) => Promise<Response> | Response>)[method];
  return handler(req);
}

async function pendingKey(): Promise<string> {
  const { planAll } = await import("../lib/relances/planning");
  const { decisions } = await planAll();
  const d = decisions.find((x) => x.studentId === STUDENT && x.status === "a_valider");
  assert.ok(d, "le fixture doit produire un mail à valider");
  return d.key;
}

async function audit(): Promise<Array<{ action: string; actor_id: string; target_user_id: string | null }>> {
  const { authAll } = await import("../db/auth-store");
  return authAll(`SELECT action, actor_id, target_user_id FROM admin_audit ORDER BY id`);
}

test("un autre compte, ou un anonyme, reçoit 404 et rien n'est écrit", async () => {
  const key = await pendingKey();
  for (const user of [OTHER, null]) {
    const res = await call({ action: "approve", key }, { user });
    assert.equal(res.status, 404);
  }
  assert.deepEqual(await audit(), []);
  const { readOverrides } = await import("../lib/relances/store");
  assert.equal((await readOverrides()).approved.size, 0);
});

test("CSRF : sans origine, d'une autre origine, ou sans corps JSON, le propriétaire est refusé", async () => {
  const key = await pendingKey();
  assert.equal((await call({ action: "approve", key }, { origin: null })).status, 403);
  assert.equal((await call({ action: "approve", key }, { origin: "https://evil.example" })).status, 403);
  assert.equal((await call({ action: "approve", key }, { type: "text/plain" })).status, 415);
  assert.deepEqual(await audit(), []);
});

test("toute autre méthode : 404, comme une adresse inconnue", async () => {
  assert.equal((await call(null, { method: "GET" })).status, 404);
  assert.equal((await call(null, { method: "DELETE" })).status, 404);
});

test("valider : l'accord est posé (le mail passe de « à valider » à prévu), le geste est tracé, rien ne part", async () => {
  const key = await pendingKey();
  const res = await call({ action: "approve", key });
  assert.equal(res.status, 200);
  const { planAll } = await import("../lib/relances/planning");
  const d = (await planAll()).decisions.find((x) => x.key === key);
  assert.ok(d && d.status !== "a_valider", `statut après accord : ${d?.status}`);
  const { readHistory } = await import("../lib/relances/store");
  assert.equal((await readHistory()).size, 0, "aucun envoi");
  assert.deepEqual((await audit()).at(-1), { action: "relances_override", actor_id: OWNER, target_user_id: STUDENT });
  assert.equal((await call({ action: "restore", key })).status, 200, "remis en attente pour la suite");
});

test("retirer puis remettre : retiré, puis de nouveau en attente ; deux traces", async () => {
  const key = await pendingKey();
  assert.equal((await call({ action: "skip", key })).status, 200);
  const { planAll } = await import("../lib/relances/planning");
  assert.equal((await planAll()).decisions.find((x) => x.key === key)?.status, "retire");
  assert.equal((await call({ action: "restore", key })).status, 200);
  assert.equal((await planAll()).decisions.find((x) => x.key === key)?.status, "a_valider");
  const last = (await audit()).slice(-2);
  assert.deepEqual(last.map((r) => r.action), ["relances_override", "relances_override"]);
});

test("tout valider : seulement les clés du planning ; une clé inconnue fait tout refuser", async () => {
  const key = await pendingKey();
  const bad = await call({ action: "approve_all", keys: [key, `${STUDENT}|premier_cours|inventee`] });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).field, "keys");
  const { readOverrides } = await import("../lib/relances/store");
  assert.equal((await readOverrides()).approved.has(key), false, "rien n'est posé si une clé est refusée");
  assert.equal((await call({ action: "approve_all", keys: [key] })).status, 200);
  assert.equal((await readOverrides()).approved.has(key), true);
  // « Annuler » après « Tout valider » : un seul geste remet tout en attente.
  assert.equal((await call({ action: "restore_all", keys: [key] })).status, 200);
  assert.equal((await readOverrides()).approved.has(key), false);
  assert.equal((await call({ action: "restore_all", keys: [`${STUDENT}|inconnue|x`] })).status, 400);
});

test("valider ne porte que sur un mail qui attend ton accord ; un mail retiré se remet, il ne se valide pas", async () => {
  const key = await pendingKey();
  assert.equal((await call({ action: "skip", key })).status, 200);
  const res = await call({ action: "approve", key });
  assert.equal(res.status, 400, "un mail retiré n'attend plus d'accord");
  assert.equal((await res.json()).field, "key");
  assert.equal((await call({ action: "approve_all", keys: [key] })).status, 400);
  assert.equal((await call({ action: "restore", key })).status, 200);
});

test("valider ou retirer une clé hors du planning : refusé en nommant le champ", async () => {
  const res = await call({ action: "skip", key: `${STUDENT}|premier_cours|2020-01-01T00:00` });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.field, "key");
  assert.equal(body.code, "admin_relances_action", "un geste refusé n'est pas présenté comme un réglage hors bornes");
  const junk = await call({ action: "launch" });
  assert.equal(junk.status, 400);
  assert.equal((await junk.json()).field, "action");
  const half = await call({ action: "pause_student", userId: STUDENT, paused: "oui" });
  assert.equal((await half.json()).field, "paused");
  const bad = await call({ action: "settings", patch: { weeklyMax: "beaucoup" } });
  assert.equal((await bad.json()).code, "admin_alerts_field", "un réglage refusé garde son message de réglage");
});

test("régler : modes, limite, heures, interrupteur ; un champ illisible est refusé sans rien écrire", async () => {
  const { readSettings } = await import("../lib/relances/store");
  const res = await call({ action: "settings", patch: { modes: { premier_cours: "auto" }, weeklyMax: 4, hourFrom: 9, sunday: true, holdout: true, delays: { sept_jours: 10 } } });
  assert.equal(res.status, 200);
  const s = await readSettings();
  assert.equal(s.modes.premier_cours, "auto");
  assert.equal(s.modes.brancher_assistant, "ask", "les autres modes ne bougent pas");
  assert.equal(s.weeklyMax, 4);
  assert.equal(s.hourFrom, 9);
  assert.equal(s.sunday, true);
  assert.equal(s.holdout, true);
  assert.deepEqual(s.delays, { sept_jours: 10 });
  assert.equal((await audit()).at(-1)?.action, "relances_settings");

  for (const patch of [{ weeklyMax: "beaucoup" }, { modes: { premier_cours: "toujours" } }, { modes: { inconnu: "auto" } }, { firstStartedAt: 0 }, { delays: { sept_jours: -3 } }]) {
    const r = await call({ action: "settings", patch });
    assert.equal(r.status, 400, JSON.stringify(patch));
  }
  assert.equal((await readSettings()).weeklyMax, 4);
});

test("suspendre un étudiant : ses relances sont retenues, le geste est tracé ; un compte hors relances est refusé", async () => {
  const res = await call({ action: "pause_student", userId: STUDENT, paused: true });
  assert.equal(res.status, 200);
  const { readPrefs } = await import("../lib/relances/store");
  assert.ok((await readPrefs()).get(STUDENT)?.pausedAt);
  assert.deepEqual((await audit()).at(-1), { action: "relances_pause", actor_id: OWNER, target_user_id: STUDENT });
  const { planAll } = await import("../lib/relances/planning");
  assert.equal((await planAll()).decisions.find((x) => x.studentId === STUDENT)?.reason, "suspendu");
  assert.equal((await call({ action: "pause_student", userId: STUDENT, paused: false })).status, 200);
  assert.equal((await readPrefs()).get(STUDENT)?.pausedAt, null);
  // Le propriétaire n'est pas un étudiant des relances.
  const r = await call({ action: "pause_student", userId: OWNER, paused: true });
  assert.equal(r.status, 400);
});
