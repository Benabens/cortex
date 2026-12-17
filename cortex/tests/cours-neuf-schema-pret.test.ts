/**
 * COURS NEUF CRÉÉ DANS L'APP : son schéma est prêt quand POST /api/courses répond.
 *
 * Juste après la création, l'interface ouvre /sources, qui lance plusieurs requêtes sur ce cours
 * (/api/dashboard, /api/jobs ×3, /api/sources), et l'étudiant dépose souvent son annale aussitôt
 * (/api/refs/upload). Si le schéma n'est pas encore là, chacune de ces requêtes l'amorce à son tour.
 * Une amorce rejouée pendant que le dépôt tient sa transaction attend le verrou du dépôt, et le dépôt
 * attend dans Node une promesse partagée : interblocage que Postgres ne voit pas, cours bloqué sans
 * fin (e2e de la PR #75, 16/12/2026 ; mécanisme décrit dans la PR #64).
 *
 * Amorcer le schéma pendant la création ferme cette fenêtre : quand l'interface bascule sur le cours,
 * il est déjà amorcé, et les requêtes simultanées ne rejouent plus la DDL.
 *
 * Seam : le handler POST de /api/courses, sur PGlite. Aucun appel de modèle.
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { NextRequest } from "next/server";

process.env.DB_DRIVER = "postgres";
process.env.DATABASE_URL = "pglite://memory";
process.env.CORTEX_MIGRATE_LEGACY_COURSES = "0";

const NINA = "usr_nina_coursneuf";

before(async () => {
  const { authRun } = await import("../db/auth-store");
  await authRun(`INSERT INTO users (id, email) VALUES (?, ?)`, NINA, "nina.coursneuf@example.com");
});

after(async () => {
  const { closePostgres } = await import("../db/driver-postgres");
  await closePostgres();
  for (const k of ["DB_DRIVER", "DATABASE_URL", "CORTEX_MIGRATE_LEGACY_COURSES"]) delete process.env[k];
});

test("un cours créé depuis l'app a son schéma prêt (sources, items, exam_refs) avant la réponse", async () => {
  const { POST } = await import("../app/api/courses/route");
  const res = await POST(new NextRequest("http://cortex.test/api/courses", {
    method: "POST",
    headers: { "content-type": "application/json", "x-cortex-user": NINA, "accept-language": "fr" },
    body: JSON.stringify({ name: "Topologie fictive", code: "TOPO-101" }),
  }));
  assert.equal(res.status, 201, await res.clone().text());
  const id = ((await res.json()) as { course: { id: string } }).course.id;

  const { tenantSchema } = await import("../db/context");
  const { authAll } = await import("../db/auth-store");
  const tables = (await authAll<{ table_name: string }>(
    `SELECT table_name FROM information_schema.tables WHERE table_schema = ? AND table_name IN ('sources', 'items', 'exam_refs')`,
    tenantSchema(NINA, id),
  )).map((r) => r.table_name).sort();
  assert.deepEqual(tables, ["exam_refs", "items", "sources"]);
});
