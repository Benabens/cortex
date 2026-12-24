/**
 * ANNONCE DU NOUVEAU DESIGN (lib/onboarding/redesign-notice) — banc Postgres (PGlite).
 * Le marquage `pending` des comptes existants ne passe qu'UNE fois dans la vie de la base : un compte
 * inscrit après le premier démarrage ne voit jamais l'annonce, quel que soit le nombre de redémarrages.
 * L'état vit sur le compte : un deuxième appareil ne la revoit pas ; seul le premier verdict reste.
 */
import assert from "node:assert/strict";
import { before, test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-redesign-"));
process.env.CORTEX_DATA_DIR = tmp;
process.env.DB_DRIVER = "postgres";
process.env.DATABASE_URL = "pglite://memory";
process.env.AUTH_ENABLED = "1";
delete process.env.CORTEX_USER;
delete process.env.LOOPS_API_KEY;

type Row = { redesign_notice: string | null; redesign_notice_at: string | null };

async function state(id: string): Promise<Row | undefined> {
  const { authGet } = await import("../db/auth-store");
  return authGet<Row>(`SELECT redesign_notice, redesign_notice_at FROM users WHERE id = ?`, id);
}

function post(body: unknown, user: string | null): NextRequest {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (user) headers["x-cortex-user"] = user;
  return new NextRequest("http://localhost/api/account/redesign-notice", { method: "POST", headers, body: JSON.stringify(body) });
}

/** Une base d'avant ce code : la clé du marquage n'existe pas encore, les comptes sont là. */
async function baseFromBefore(): Promise<void> {
  const { authRun } = await import("../db/auth-store");
  const { REDESIGN_NOTICE_MARK_KEY } = await import("../lib/onboarding/redesign-notice-config");
  await authRun(`DELETE FROM app_meta WHERE key = ?`, REDESIGN_NOTICE_MARK_KEY);
  await authRun(`UPDATE users SET redesign_notice = NULL, redesign_notice_at = NULL`);
}

let fresh = "";

before(async () => {
  const { authRun } = await import("../db/auth-store");
  await authRun(`INSERT INTO users (id, email, name) VALUES (?, ?, ?)`, "u-old", "old@example.test", "Ancien");
  await authRun(`INSERT INTO users (id, email, name, created_at) VALUES (?, ?, ?, ?)`, "u-pro", "pro@example.test", "Pro", "2026-10-02T09:00:00.000Z");
  await authRun(`INSERT INTO users (id, email, name, intro_state) VALUES (?, ?, ?, ?)`, "u-intro", "intro@example.test", "Intro en attente", "pending");
  await authRun(`INSERT INTO users (id, email, name, created_at) VALUES (?, ?, ?, ?)`, "u-between", "between@example.test", "Entre deux", "2026-12-20T08:00:00.000Z");
});

test("premier démarrage : les comptes existants sont marqués, sauf celui dont l'intro attend", async () => {
  const { markRedesignNoticeOnce } = await import("../db/auth-store");
  await baseFromBefore();
  assert.equal(await markRedesignNoticeOnce(null), 3);
  assert.equal((await state("u-old"))?.redesign_notice, "pending");
  assert.equal((await state("u-pro"))?.redesign_notice, "pending");
  assert.equal((await state("u-between"))?.redesign_notice, "pending");
  assert.equal((await state("u-intro"))?.redesign_notice, null, "l'intro et l'annonce ne se cumulent jamais");
});

test("deux démarrages de suite avec une inscription entre les deux : le nouveau compte ne voit rien", async () => {
  const { markRedesignNoticeOnce } = await import("../db/auth-store");
  const { cortexAdapter } = await import("../lib/auth");
  const { redesignNoticeDue } = await import("../lib/onboarding/redesign-notice");
  await baseFromBefore();
  assert.equal(await markRedesignNoticeOnce(null), 3, "premier démarrage");
  const created = await cortexAdapter().createUser!({ id: "", email: "lea@example.test", name: "Léa Martin", image: null, emailVerified: null });
  fresh = created.id;
  assert.equal(await markRedesignNoticeOnce(null), null, "deuxième démarrage : la clé est déjà posée, rien n'est relu");
  assert.equal(await markRedesignNoticeOnce(null), null, "troisième démarrage, pareil");
  assert.equal((await state(fresh))?.redesign_notice, null);
  assert.equal(await redesignNoticeDue(fresh), false);
  assert.equal(await redesignNoticeDue("u-old"), true);
});

test("mise en ligne du design connue : un compte créé après n'est pas marqué, une date inconnue l'est", async () => {
  const { markRedesignNoticeOnce } = await import("../db/auth-store");
  await baseFromBefore();
  assert.equal(await markRedesignNoticeOnce("2026-12-15 00:00:00"), 2);
  assert.equal((await state("u-old"))?.redesign_notice, "pending", "created_at NULL : compte d'avant la console");
  assert.equal((await state("u-pro"))?.redesign_notice, "pending", "créé avant la mise en ligne");
  assert.equal((await state("u-between"))?.redesign_notice, null, "créé entre la #113 et l'annonce");
});

test("deux processus qui démarrent ensemble ne marquent qu'une fois", async () => {
  const { markRedesignNoticeOnce } = await import("../db/auth-store");
  await baseFromBefore();
  const results = await Promise.all([markRedesignNoticeOnce(null), markRedesignNoticeOnce(null)]);
  assert.deepEqual(results.filter((n) => n !== null), [3]);
});

test("les colonnes arrivent nullables, sans défaut : l'ancien code lit la table comme avant", async () => {
  const { authAll } = await import("../db/auth-store");
  const cols = await authAll<{ column_name: string; is_nullable: string; column_default: string | null }>(
    `SELECT column_name, is_nullable, column_default FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'users' AND column_name LIKE 'redesign_notice%'`,
  );
  assert.equal(cols.length, 2);
  for (const c of cols) {
    assert.equal(c.is_nullable, "YES");
    assert.equal(c.column_default, null);
  }
});

test("affichée sur un appareil : plus jamais due, sur aucun ; le premier verdict reste", async () => {
  const { markRedesignNoticeOnce } = await import("../db/auth-store");
  const { POST } = await import("../app/api/account/redesign-notice/route");
  const { redesignNoticeDue } = await import("../lib/onboarding/redesign-notice");
  await baseFromBefore();
  await markRedesignNoticeOnce(null);
  assert.equal((await POST(post({ event: "shown" }, "u-old"))).status, 200);
  assert.equal(await redesignNoticeDue("u-old"), false, "un deuxième navigateur lit le même état");
  const shown = await state("u-old");
  assert.equal(shown?.redesign_notice, "shown");
  assert.ok(shown?.redesign_notice_at);
  assert.equal((await POST(post({ event: "skipped" }, "u-old"))).status, 200);
  assert.equal((await POST(post({ event: "done" }, "u-old"))).status, 200);
  const final = await state("u-old");
  assert.equal(final?.redesign_notice, "skipped", "le premier verdict reste");
  assert.equal(final?.redesign_notice_at, shown?.redesign_notice_at, "la date du premier affichage reste");
});

test("une revue (« Nouveautés ») ou un compte jamais marqué n'écrit rien", async () => {
  const { POST } = await import("../app/api/account/redesign-notice/route");
  assert.equal((await POST(post({ event: "done" }, fresh))).status, 200);
  assert.equal((await state(fresh))?.redesign_notice, null);
});

test("sans session : 401 ; événement inconnu : 400 traduit", async () => {
  const { POST } = await import("../app/api/account/redesign-notice/route");
  assert.equal((await POST(post({ event: "shown" }, null))).status, 401);
  const bad = await POST(post({ event: "replay" }, "u-pro"));
  assert.equal(bad.status, 400);
  assert.equal(((await bad.json()) as { code?: string }).code, "redesign_notice_event_invalid");
});

test("une base illisible ne bloque pas l'app : la visite n'est simplement pas due", async () => {
  const { redesignNoticeDue } = await import("../lib/onboarding/redesign-notice");
  assert.equal(await redesignNoticeDue(""), false);
  assert.equal(await redesignNoticeDue("inconnu"), false);
});
