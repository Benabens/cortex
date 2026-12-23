/**
 * LOT 4-3 / B10 — export des données du compte : GET /api/account/export
 * (self-only, auth obligatoire) renvoie une archive tar.gz EN FLUX avec le
 * profil, les cours possédés, le contenu des schémas tenant (JSON par table),
 * l'historique de crédits/abonnement et les fichiers data/u/<slug>/. Rien
 * d'un autre compte n'y figure ; une archive trop grosse est refusée (413).
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { NextRequest } from "next/server";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-export-"));
process.env.CORTEX_DATA_DIR = tmp;
process.env.DB_DRIVER = "postgres";
process.env.DATABASE_URL = "pglite://memory";
process.env.AUTH_ENABLED = "1";
process.env.BILLING_ENABLED = "1";
process.env.SIGNUP_FREE_CREDITS = "0";
delete process.env.CORTEX_USER;

async function ownedCourse(id: string, owner: string, name: string) {
  const { insertCourse } = await import("../db/courses-store");
  await insertCourse({
    id, owner_user_id: owner, name, short: id.toUpperCase(), code: null, exam_name: name, exam_kind: "Final", university: null,
    university_lines: "[]", faculty: null, teachers: "[]", language: "fr", profile_id: null, duration_min: 120, exam_date: null,
    db_file: null, refs_rel: null, exams_rel: null, uploads_rel: null, content_rel: null, created_at: "2026-09-01 00:00:00",
  });
}

before(async () => {
  const { authRun } = await import("../db/auth-store");
  const { runWithUser, userSlug } = await import("../db/context");
  const { runWithCourse } = await import("../db/client");
  const { q } = await import("../db/q");
  const { ensureCoursesLoaded, reloadCourses } = await import("../lib/courses");
  const credits = await import("../lib/billing/credits");
  await ensureCoursesLoaded();
  await authRun(`INSERT INTO users (id, email, name) VALUES (?,?,?)`, "alice", "alice@example.com", "Alice");
  await authRun(`INSERT INTO users (id, email, name) VALUES (?,?,?)`, "bob", "bob@example.com", "Bob");
  await ownedCourse("reseaux", "alice", "Réseaux");
  await ownedCourse("bobcours", "bob", "Cours de Bob");
  await reloadCourses();
  await runWithUser("alice", () => runWithCourse("reseaux", () => q.run(`INSERT INTO weaknesses (topic, severity) VALUES (?, ?)`, "sous-réseaux alice", 3)));
  await runWithUser("bob", () => runWithCourse("bobcours", () => q.run(`INSERT INTO weaknesses (topic, severity) VALUES (?, ?)`, "bob-secret-topic", 3)));
  await credits.addTransaction("alice", 1000, "achat", "test:alice");
  await authRun(`INSERT INTO terms_acceptances (user_id, version, accepted_at) VALUES (?,?,?)`, "alice", "2026-10", "2026-10-01 10:00:00");
  await authRun(`INSERT INTO purchase_consents (stripe_session_id, user_id, purchase_type, terms_version, consented_at) VALUES (?,?,?,?,?)`, "cs_export", "alice", "pack", "2026-10", "2026-10-01 10:01:00");
  await authRun(`INSERT INTO withdrawal_requests (id, user_id, email, purchase_type, purchase_id, requested_at, status) VALUES (?,?,?,?,?,?,?)`, "wr_export", "alice", "alice@example.com", "pack", "cs_export", "2026-10-02 10:00:00", "reçue");
  await authRun(`INSERT INTO entitlements (user_id, kind, source, stripe_ref, payment_intent, granted_at) VALUES (?,?,?,?,?,?)`, "alice", "methode", "purchase", "cs_methode_alice", "pi_methode_alice", "2026-12-16 10:00:00");
  await authRun(`INSERT INTO entitlements (user_id, kind, source, granted_at) VALUES (?,?,?,?)`, "bob", "methode", "grant", "2026-12-16 10:00:00");
  await credits.addTransaction("bob", 500, "achat", "test:bob");
  // Gestes de la console : le motif écrit sur un compte est une donnée sur cette personne.
  await authRun(`INSERT INTO admin_audit (actor_id, action, target_user_id, detail_json, created_at) VALUES (?,?,?,?,?)`, "owner", "grant_credits", "alice", JSON.stringify({ credits: 3, reason: "panne du 04/12", ref: "admin_grant:abcdefgh", actorEmail: "owner@example.com" }), "2026-12-04 10:00:00");
  await authRun(`INSERT INTO admin_audit (actor_id, action, target_user_id, detail_json, created_at) VALUES (?,?,?,?,?)`, "owner", "grant_credits", "bob", JSON.stringify({ credits: 2, reason: "geste pour bob", ref: "admin_grant:bbbbbbbb", actorEmail: "owner@example.com" }), "2026-12-04 10:00:00");
  for (const [u, c] of [["alice", "reseaux"], ["bob", "bobcours"]]) {
    const dir = path.join(tmp, "u", userSlug(u), c, "refs");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${u}-annale.pdf`), `%PDF ${u}`);
  }
});
after(async () => {
  const { closePostgres } = await import("../db/driver-postgres");
  await closePostgres();
  for (const k of ["CORTEX_DATA_DIR", "DB_DRIVER", "DATABASE_URL", "AUTH_ENABLED", "BILLING_ENABLED", "SIGNUP_FREE_CREDITS", "EXPORT_MAX_MB"]) delete process.env[k];
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("writeAccountExport : profil, cours, crédits, tables du tenant en JSON — rien de bob", async () => {
  const { writeAccountExport } = await import("../lib/account-export");
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-export-out-"));
  const r = await writeAccountExport("alice", out);
  assert.deepEqual(r.courses, ["reseaux"]);
  const profil = JSON.parse(fs.readFileSync(path.join(out, "export", "profil.json"), "utf8"));
  assert.equal(profil.user.email, "alice@example.com");
  assert.equal(profil.consents[0].purchase_type, "pack");
  assert.equal(profil.withdrawals[0].status, "reçue");
  assert.deepEqual(profil.entitlements, [{ kind: "methode", source: "purchase", stripe_ref: "cs_methode_alice", granted_at: "2026-12-16 10:00:00", revoked_at: null, revoked_why: null }], "droits du compte (méthode à vie), rien de bob");
  const cours = JSON.parse(fs.readFileSync(path.join(out, "export", "cours.json"), "utf8"));
  assert.deepEqual(cours.map((c: { id: string }) => c.id), ["reseaux"]);
  const credits = JSON.parse(fs.readFileSync(path.join(out, "export", "credits.json"), "utf8"));
  assert.equal(credits.transactions.length, 1);
  assert.equal(credits.transactions[0].delta_centi, 1000);
  const gestes = JSON.parse(fs.readFileSync(path.join(out, "export", "gestes-console.json"), "utf8"));
  assert.deepEqual(gestes, [{ action: "grant_credits", credits: 3, reason: "panne du 04/12", created_at: "2026-12-04 10:00:00" }], "le motif, sans l'identité ni l'e-mail de qui l'a écrit");
  const weak = JSON.parse(fs.readFileSync(path.join(out, "export", "cours", "reseaux", "weaknesses.json"), "utf8"));
  assert.equal(weak.length, 1);
  assert.equal(weak[0].topic, "sous-réseaux alice");
  assert.ok(fs.existsSync(path.join(out, "export", "cours", "reseaux", "items.json")), "une table vide donne un tableau vide, pas une absence");
  let hits = "";
  try { hits = execFileSync("grep", ["-rl", "bob", out], { encoding: "utf8" }).trim(); } catch { hits = ""; } // grep : 1 = aucune occurrence
  assert.equal(hits, "", `données de bob présentes : ${hits}`);
  fs.rmSync(out, { recursive: true, force: true });
});

test("GET /api/account/export : 401 sans session ; 200 tar.gz en flux avec export/ et fichiers/ ; 413 au-delà de EXPORT_MAX_MB", async () => {
  const { GET } = await import("../app/api/account/export/route");
  const r401 = await GET(new NextRequest("http://cortex.test/api/account/export"));
  assert.equal(r401.status, 401);
  const r = await GET(new NextRequest("http://cortex.test/api/account/export", { headers: { "x-cortex-user": "alice" } }));
  assert.equal(r.status, 200, await r.clone().text());
  assert.equal(r.headers.get("content-type"), "application/gzip");
  assert.match(r.headers.get("content-disposition") ?? "", /attachment; filename="cortex-export-.*\.tar\.gz"/);
  const archive = path.join(tmp, "alice.tar.gz");
  fs.writeFileSync(archive, Buffer.from(await r.arrayBuffer()));
  const list = execFileSync("tar", ["-tzf", archive], { encoding: "utf8" });
  assert.match(list, /export\/profil\.json/);
  assert.match(list, /export\/cours\/reseaux\/weaknesses\.json/);
  assert.match(list, /fichiers\/reseaux\/refs\/alice-annale\.pdf/);
  assert.ok(!/bob/.test(list), list);
  await new Promise((r) => setTimeout(r, 300)); // le processus tar se ferme juste après la fin du flux
  process.env.EXPORT_MAX_MB = "0";
  const r413 = await GET(new NextRequest("http://cortex.test/api/account/export", { headers: { "x-cortex-user": "alice" } }));
  assert.equal(r413.status, 413);
  delete process.env.EXPORT_MAX_MB;
});

test("4b-3 : un lien symbolique sous data/u/<slug>/ n'est pas suivi ; l'export ne crée ni schéma ni tenant ; le temporaire est nettoyé ; limite globale", async () => {
  const { GET } = await import("../app/api/account/export/route");
  const { userSlug } = await import("../db/context");
  const { authGet, authAll } = await import("../db/auth-store");
  const { reloadCourses } = await import("../lib/courses");
  const outside = path.join(os.tmpdir(), `hors-dossier-${process.pid}.txt`);
  fs.writeFileSync(outside, "HORS-DOSSIER-SECRET-TOKEN");
  fs.symlinkSync(outside, path.join(tmp, "u", userSlug("alice"), "reseaux", "refs", "lien.txt"));
  fs.symlinkSync(path.dirname(outside), path.join(tmp, "u", userSlug("alice"), "reseaux", "lien-dossier"));
  await ownedCourse("jamais-ouvert", "alice", "Jamais ouvert"); await reloadCourses();
  try {
    const r = await GET(new NextRequest("http://cortex.test/api/account/export", { headers: { "x-cortex-user": "alice" } }));
    assert.equal(r.status, 200, await r.clone().text());
    const buf = Buffer.from(await r.arrayBuffer());
    const archive = path.join(tmp, "alice2.tar.gz");
    fs.writeFileSync(archive, buf);
    const list = execFileSync("tar", ["-tzf", archive], { encoding: "utf8" });
    assert.ok(!/lien\.txt|lien-dossier/.test(list), `liens symboliques présents : ${list}`);
    const extracted = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-export-x-"));
    execFileSync("tar", ["-xzf", archive, "-C", extracted]);
    let hits = "";
    try { hits = execFileSync("grep", ["-rl", "HORS-DOSSIER-SECRET-TOKEN", extracted], { encoding: "utf8" }).trim(); } catch { hits = ""; }
    assert.equal(hits, "", "le contenu du fichier hors dossier a fui");
    fs.rmSync(extracted, { recursive: true, force: true });
    assert.match(list, /fichiers\/reseaux\/refs\/alice-annale\.pdf/, "les vrais fichiers sont bien là");
    // Aucun effet de bord : pas de tenant ni de schéma pour le cours jamais ouvert.
    assert.equal(await authGet(`SELECT 1 FROM tenants WHERE user_id = ? AND course = ?`, "alice", "jamais-ouvert"), undefined);
    const { tenantSchema } = await import("../db/context");
    assert.deepEqual(await authAll(`SELECT 1 FROM information_schema.schemata WHERE schema_name = ?`, tenantSchema("alice", "jamais-ouvert")), []);
    await new Promise((res) => setTimeout(res, 300));
    const tmpRoot = path.join(tmp, ".export-tmp");
    assert.ok(!fs.existsSync(tmpRoot) || fs.readdirSync(tmpRoot).length === 0, "temporaire nettoyé");
    process.env.EXPORT_MAX_CONCURRENT = "0";
    const r429 = await GET(new NextRequest("http://cortex.test/api/account/export", { headers: { "x-cortex-user": "alice" } }));
    assert.equal(r429.status, 429);
  } finally {
    delete process.env.EXPORT_MAX_CONCURRENT;
    fs.rmSync(outside, { force: true });
  }
});

/**
 * AUDIT FUITES DU 17/11, I6 — l'export se relançait sans fin : chaque archive (jusqu'à 2 Go)
 * sort par le serveur, à payer. Désormais EXPORTS_PER_DAY exports par compte et par jour
 * (défaut 3), comptés en base ; au-delà, 429 avec la remise à zéro. Un autre compte n'est pas touché.
 */
test("I6 : EXPORTS_PER_DAY exports par compte et par jour, puis 429 « demain » ; un autre compte garde les siens", async () => {
  const { authRun } = await import("../db/auth-store");
  await authRun(`DELETE FROM app_meta WHERE key LIKE 'export:%'`);
  process.env.EXPORTS_PER_DAY = "2";
  try {
    const { GET } = await import("../app/api/account/export/route");
    const exportAs = async (user: string) => {
      const r = await GET(new NextRequest("http://cortex.test/api/account/export", { headers: { "x-cortex-user": user, "accept-language": "fr" } }));
      if (r.status === 200) { await r.arrayBuffer(); await new Promise((ok) => setTimeout(ok, 300)); }
      return r;
    };
    assert.equal((await exportAs("bob")).status, 200);
    assert.equal((await exportAs("bob")).status, 200);
    const refused = await exportAs("bob");
    assert.equal(refused.status, 429);
    assert.match((await refused.json()).error, /2 exports aujourd.hui.*demain/i);
    assert.equal((await exportAs("alice")).status, 200, "un autre compte n'est pas touché");
  } finally {
    delete process.env.EXPORTS_PER_DAY;
  }
});
