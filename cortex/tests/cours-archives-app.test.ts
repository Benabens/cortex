/**
 * COURS ARCHIVÉ DANS L'APP (réponse de Ben du 16/12 au point 1 de la PR #71) : un cours archivé disparaît
 * de la liste où l'on choisit un cours (sélecteur, page des cours, pastille de génération : tous lisent
 * `courses` de /api/courses), et reste visible à part pour être désarchivé. L'app archive et désarchive
 * par la même écriture que update_course (coursePatchOf).
 *
 * Seam : les handlers de /api/courses et /api/courses/[id], sur PGlite. Aucun appel de modèle.
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { NextRequest } from "next/server";

process.env.DB_DRIVER = "postgres";
process.env.DATABASE_URL = "pglite://memory";
process.env.CORTEX_MIGRATE_LEGACY_COURSES = "0";

const ANNA = "usr_anna_archives";
const LEO = "usr_leo_archives";

type Dto = { id: string; name: string };
type Listing = { courses: Dto[]; archived?: Dto[] };

const req = (path: string, user: string, init: { method?: string; body?: unknown } = {}) =>
  new NextRequest(`http://cortex.test${path}`, {
    method: init.method ?? "GET",
    headers: { "content-type": "application/json", "x-cortex-user": user, "accept-language": "fr" },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });

async function list(user: string): Promise<Listing> {
  const { GET } = await import("../app/api/courses/route");
  const res = await GET(req("/api/courses", user));
  assert.equal(res.status, 200);
  return (await res.json()) as Listing;
}

async function create(user: string, name: string, code: string): Promise<string> {
  const { POST } = await import("../app/api/courses/route");
  const res = await POST(req("/api/courses", user, { method: "POST", body: { name, code } }));
  assert.equal(res.status, 201, await res.clone().text());
  return ((await res.json()) as { course: Dto }).course.id;
}

async function patch(user: string, id: string, body: unknown): Promise<Response> {
  const { PATCH } = await import("../app/api/courses/[id]/route");
  return PATCH(req(`/api/courses/${id}`, user, { method: "PATCH", body }), { params: Promise.resolve({ id }) });
}

before(async () => {
  const { authRun } = await import("../db/auth-store");
  await authRun(`INSERT INTO users (id, email) VALUES (?, ?)`, ANNA, "anna@example.com");
  await authRun(`INSERT INTO users (id, email) VALUES (?, ?)`, LEO, "leo@example.com");
});

after(async () => {
  const { closePostgres } = await import("../db/driver-postgres");
  await closePostgres();
  for (const k of ["DB_DRIVER", "DATABASE_URL", "CORTEX_MIGRATE_LEGACY_COURSES"]) delete process.env[k];
});

test("un cours archivé sort de la liste où l'on choisit un cours et reste listé à part ; désarchivé, il revient", async () => {
  const algebre = await create(ANNA, "Algèbre linéaire", "MATH-111");
  const histoire = await create(ANNA, "Histoire des sciences", "HUM-201");

  const archived = await patch(ANNA, histoire, { archived: true });
  assert.equal(archived.status, 200);

  const after1 = await list(ANNA);
  assert.deepEqual(after1.courses.map((c) => c.id), [algebre], "seul le cours actif est choisissable");
  assert.deepEqual(after1.archived?.map((c) => c.id), [histoire], "l'archivé est listé à part");

  assert.equal((await patch(ANNA, histoire, { archived: false })).status, 200);
  const after2 = await list(ANNA);
  assert.deepEqual(after2.courses.map((c) => c.id).sort(), [algebre, histoire].sort());
  assert.deepEqual(after2.archived, []);
});

test("archiver : une valeur qui n'est pas un booléen est refusée, et le cours d'un autre compte n'existe pas", async () => {
  const id = await create(LEO, "Mécanique", "PHYS-101");
  assert.equal((await patch(LEO, id, { archived: "oui" })).status, 400);
  assert.equal((await patch(ANNA, id, { archived: true })).status, 404);
  assert.deepEqual((await list(LEO)).courses.map((c) => c.id), [id], "rien n'a changé");
});
