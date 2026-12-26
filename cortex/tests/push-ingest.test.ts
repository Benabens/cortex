/**
 * `cortex push` SUR UN COMPTE GRATUIT, jusqu'à l'index — le vrai script d'ingestion. Un original
 * envoyé par push n'est sur le serveur que le temps d'être lu ; le plan suivant le reconnaît quand
 * même (rien à renvoyer), et une version modifiée remplace l'ancienne dans l'index, sans doublon.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { ingest, newCourse, sourcePaths } from "./helpers/ingest-course";
import { textPdf } from "./helpers/pdf";
import { fact, pushClient, tokenOf } from "./helpers/push";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-push-ingest-"));
const ENV: Record<string, string> = { PUSH_ENABLED: "1", CORTEX_DATA_DIR: tmp, BILLING_ENABLED: "1", STORAGE_QUOTA_MB: "unlimited", MAX_COURSES_CREATED_PER_HOUR: "unlimited" };
Object.assign(process.env, ENV);
delete process.env.CORTEX_OWNER_EMAIL;
delete process.env.CORTEX_OWNER_USER_ID;

let course: Awaited<ReturnType<typeof newCourse>>;
let c: ReturnType<typeof pushClient>;
let started = 0;

async function inCourse<T>(fn: () => Promise<T>): Promise<T> {
  const { runWithUser } = await import("../db/context");
  const { runWithCourse } = await import("../db/client");
  return runWithUser("owner", () => runWithCourse(course.id, fn));
}
const texts = () => inCourse(async () => {
  const { q } = await import("../db/q");
  return (await q.all<{ text: string }>(`SELECT text FROM items`)).map((r) => r.text).join(" | ");
});
/** L'ingestion que `finish` a lancée : le vrai script, puis le job se termine. */
async function runStarted(): Promise<void> {
  const r = ingest(course.id);
  assert.equal(r.status, 0, r.output);
  await inCourse(async () => {
    const { q } = await import("../db/q");
    await q.run(`UPDATE jobs SET status = 'done' WHERE status IN ('queued','running')`);
  });
}

before(async () => {
  course = await newCourse("Orvelle push");
  c = pushClient((await tokenOf("owner")).token);
  const { setIngestStarterForTests } = await import("../lib/method/upload");
  setIngestStarterForTests(async () => {
    const { createJob } = await import("../lib/jobs");
    started++;
    await createJob("ingest");
    return "started";
  });
});

after(async () => {
  const { setIngestStarterForTests } = await import("../lib/method/upload");
  setIngestStarterForTests(null);
  for (const k of Object.keys(ENV)) delete process.env[k];
  fs.rmSync(tmp, { recursive: true, force: true });
});

const lectures = () => path.join(course.contentRoot, "lectures");
const onDisk = () => fs.readdirSync(lectures()).filter((f) => f.endsWith(".pdf"));

test("gratuit : un lot envoyé, une ingestion, les originaux partent, l'index reste et le plan suivant ne renvoie rien", async () => {
  const a = textPdf("Les ondes de Orvelle amorties");
  const b = textPdf("La dispersion de Orvelle");
  for (const [p, d] of [["cours/ondes.pdf", a], ["cours/dispersion.pdf", b]] as const) assert.equal((await c.send(course.id, fact(p, d), d)).body.status, "stored");
  assert.equal(onDisk().length, 2, "en transit jusqu'à l'indexation");
  assert.equal((await c.finish(course.id)).body.indexing, "started");
  await runStarted();
  assert.equal(started, 1);
  assert.deepEqual(onDisk(), [], "aucun original ne reste sur le serveur");
  assert.equal((await sourcePaths(course.id)).length, 2);
  const plan = (await c.plan(course.id, [fact("cours/ondes.pdf", a), fact("autre-dossier/renomme.pdf", b)])).body;
  assert.deepEqual([plan.send, plan.unchanged], [0, 2]);
  assert.equal((await c.finish(course.id)).body.indexing, "up_to_date");
  assert.equal(started, 1);
});

test("gratuit : la version modifiée prend la place de l'ancienne dans l'index", async () => {
  const paths = await sourcePaths(course.id);
  const v2 = textPdf("Les solitons de Orvelle");
  const r = await c.send(course.id, fact("cours/ondes.pdf", v2), v2);
  assert.equal(r.body.stored?.replaced, true);
  assert.equal((await c.finish(course.id)).body.indexing, "started");
  await runStarted();
  assert.deepEqual(await sourcePaths(course.id), paths, "même nombre de documents, mêmes places");
  const t = await texts();
  assert.match(t, /solitons/);
  assert.doesNotMatch(t, /amorties/, "l'ancienne version n'est plus cherchable");
  assert.match(t, /dispersion/, "les autres documents restent");
  assert.deepEqual(onDisk(), []);
});

const intake = () => import("../lib/originals/intake");
const ondes = "cours/ondes.pdf";
const send = async (text: string) => (await c.send(course.id, fact(ondes, textPdf(text)), textPdf(text))).body.stored;
const planned = async (text: string) => (await c.plan(course.id, [fact(ondes, textPdf(text))])).body.files[0].action;

test("gratuit : une version arrivée pendant l'ingestion de la précédente n'est pas retirée avant d'être lue", async () => {
  const at = (await send("Les vortex de Orvelle"))!.path;
  const { settleOriginals, pendingTransit } = await intake();
  // Cette ingestion-là a commencé avant (démarrage de ce process) : elle a lu la version d'avant.
  await inCourse(() => settleOriginals({ after: "ingest", paths: [at] }));
  assert.equal(onDisk().length, 1, "la nouvelle version attend son tour");
  await inCourse(() => settleOriginals({ after: "prepare" }));
  assert.equal(onDisk().length, 1);
  assert.equal(await inCourse(() => pendingTransit("2020-01-01 00:00:00", new Set([at]))), 1, "le job relance une lecture");
  assert.equal((await c.finish(course.id)).body.indexing, "started");
  await runStarted();
  assert.match(await texts(), /vortex/);
  assert.deepEqual(onDisk(), []);
  assert.equal(await planned("Les vortex de Orvelle"), "unchanged");
});

test("gratuit : une version perdue ou échue avant son ingestion est redemandée, puis reprend sa place", async () => {
  const at = (await send("Les marees de Orvelle"))!.path;
  fs.rmSync(path.join(course.contentRoot, at));
  assert.equal(await planned("Les marees de Orvelle"), "send", "l'index est celui de l'ancienne version");
  assert.deepEqual(await send("Les marees de Orvelle"), { path: at, replaced: false, duplicate: false });
  // Échéance du transit sans ingestion : le fichier part, mais Cortex sait qu'il lui manque.
  const { settleOriginals } = await intake();
  await inCourse(() => settleOriginals({ after: "expiry", now: "2099-01-01 00:00:00" }));
  assert.deepEqual(onDisk(), []);
  assert.match(await texts(), /vortex/, "l'ancienne version reste cherchable en attendant");
  assert.equal(await planned("Les marees de Orvelle"), "send");
  assert.equal((await send("Les marees de Orvelle"))?.path, at);
  await c.finish(course.id);
  await runStarted();
  assert.match(await texts(), /marees/);
  assert.doesNotMatch(await texts(), /vortex/);
  assert.equal(await planned("Les marees de Orvelle"), "unchanged");
});
