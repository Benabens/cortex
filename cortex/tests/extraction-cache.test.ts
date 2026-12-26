/**
 * CACHE D'EXTRACTION DES PDF (chantier extraction-cache, 21/12/2026). Le texte d'un PDF est extrait
 * une seule fois par contenu : une 2e ingestion ne relit aucun PDF inchangé, un ajout n'en relit qu'un,
 * un PDF modifié ou une option changée réextrait, un cache illisible réextrait sans erreur, un échec
 * n'est jamais gardé, et l'index produit est le même avec et sans cache.
 *
 * Seams : lib/extraction-cache.extractPdfPages (compteur extractionStats) et le VRAI script d'ingestion
 * (ligne « • extraction : N PDF lu(s), M repris du cache »). PDF écrits à la main (tinyPdf), sans tectonic.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { ingest, newCourse } from "./helpers/ingest-course";
import { tinyPdf } from "./helpers/tiny-pdf";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-extraction-cache-"));
process.env.CORTEX_DATA_DIR = tmp;
process.env.MAX_COURSES_CREATED_PER_HOUR = "unlimited";
delete process.env.CORTEX_OCR;

after(() => {
  delete process.env.CORTEX_DATA_DIR;
  delete process.env.MAX_COURSES_CREATED_PER_HOUR;
  delete process.env.CORTEX_EXTRACT_CACHE_MB;
  fs.rmSync(tmp, { recursive: true, force: true });
});

const extraction = (output: string) => {
  const m = /• extraction\s*: (\d+) PDF lu\(s\), (\d+) repris du cache/.exec(output);
  assert.ok(m, `ligne d'extraction absente :\n${output}`);
  return { extracted: Number(m[1]), cached: Number(m[2]) };
};

/** L'index d'un cours sans les identifiants : sources, items (texte, ancre, étiquettes), dans l'ordre. */
async function snapshot(course: string): Promise<string> {
  const { runWithCourse } = await import("../db/client");
  const { q } = await import("../db/q");
  return runWithCourse(course, async () => JSON.stringify(await q.all(
    `SELECT s.type st, s.title stitle, s.path, s.year, s.recency_weight, i.type it, i.lecture_id, i.title ititle, i.text, i.tags, i.anchor
       FROM sources s LEFT JOIN items i ON i.source_id = s.id ORDER BY s.path, s.title, i.anchor, i.id`,
  )));
}

const polys = (n: number) => Array.from({ length: n }, (_, k) => ({ name: `poly-${String(k + 1).padStart(2, "0")}.pdf`, data: tinyPdf([`Chapitre ${k + 1}`, `Contenu du polycopie numero ${k + 1}.`]) }));

test("ingestion : 2e passe sans aucune extraction, un ajout n'en coûte qu'une, l'index est identique octet pour octet avec et sans cache", async () => {
  const c = await newCourse("Cache fictif");
  for (const f of polys(6)) fs.writeFileSync(path.join(c.contentRoot, "lectures", f.name), f.data);
  fs.writeFileSync(path.join(c.refsDir, "final 2024.pdf"), tinyPdf(["Final 2024", "Exercice 1. Calculer."]));

  const first = ingest(c.id);
  assert.equal(first.status, 0, first.output);
  assert.deepEqual(extraction(first.output), { extracted: 7, cached: 0 });
  const indexFirst = await snapshot(c.id);

  const second = ingest(c.id);
  assert.equal(second.status, 0, second.output);
  assert.deepEqual(extraction(second.output), { extracted: 0, cached: 7 });
  assert.equal(await snapshot(c.id), indexFirst);

  fs.writeFileSync(path.join(c.contentRoot, "lectures", "poly-07.pdf"), tinyPdf(["Chapitre 7", "Ajout."]));
  const third = ingest(c.id);
  assert.equal(third.status, 0, third.output);
  assert.deepEqual(extraction(third.output), { extracted: 1, cached: 7 });
  const indexWith = await snapshot(c.id);

  // Sans cache (vidé) : même index que la passe avec cache.
  const { pageCacheDirFor } = await import("../lib/page-cache");
  const { runWithCourse } = await import("../db/client");
  fs.rmSync(await runWithCourse(c.id, () => pageCacheDirFor(c.id)), { recursive: true, force: true });
  const bare = ingest(c.id);
  assert.deepEqual(extraction(bare.output), { extracted: 8, cached: 0 });
  assert.equal(await snapshot(c.id), indexWith);
});

test("un PDF modifié est relu, les autres non ; un cache illisible ou tronqué est réextrait sans erreur", async () => {
  const c = await newCourse("Cache modifie");
  for (const f of polys(3)) fs.writeFileSync(path.join(c.contentRoot, "lectures", f.name), f.data);
  assert.deepEqual(extraction(ingest(c.id).output), { extracted: 3, cached: 0 });

  fs.writeFileSync(path.join(c.contentRoot, "lectures", "poly-02.pdf"), tinyPdf(["Chapitre 2", "Version corrigee."]));
  assert.deepEqual(extraction(ingest(c.id).output), { extracted: 1, cached: 2 });
  const { runWithCourse } = await import("../db/client");
  const texts = await runWithCourse(c.id, async () => (await (await import("../db/q")).q.all<{ text: string }>(`SELECT text FROM items WHERE anchor LIKE '%poly-02%'`)).map((r) => r.text));
  assert.ok(texts.some((t) => t.includes("Version corrigee")), "le texte du PDF modifié est celui d'après");

  const { pageCacheDirFor } = await import("../lib/page-cache");
  const dir = path.join(await runWithCourse(c.id, () => pageCacheDirFor(c.id)), ".extraction");
  const entries = fs.readdirSync(dir).filter((n) => n.endsWith(".json"));
  assert.ok(entries.length >= 3);
  fs.writeFileSync(path.join(dir, entries[0]), "{ pas du json");
  fs.writeFileSync(path.join(dir, entries[1]), JSON.stringify({ v: 1, sha: "autre", options: "x", texts: ["a"], ocr: [false] }));
  const r = ingest(c.id);
  assert.equal(r.status, 0, r.output);
  assert.deepEqual(extraction(r.output), { extracted: 2, cached: 1 });
  assert.deepEqual(extraction(ingest(c.id).output), { extracted: 0, cached: 3 }, "les entrées réparées sont reprises");
});

test("un échec d'extraction n'est pas gardé : le PDF réparé est lu à la passe suivante", async () => {
  const c = await newCourse("Cache echec");
  const file = path.join(c.contentRoot, "lectures", "casse.pdf");
  fs.writeFileSync(file, Buffer.from("%PDF-1.4 tronque"));
  fs.writeFileSync(path.join(c.contentRoot, "lectures", "bon.pdf"), tinyPdf(["Bon", "Un texte lisible."]));
  const bad = ingest(c.id);
  assert.equal(bad.status, 0, bad.output);
  assert.equal(bad.files?.find((f) => f.path.endsWith("casse.pdf"))?.status !== "indexed", true);
  assert.deepEqual(extraction(bad.output), { extracted: 1, cached: 0 });

  fs.writeFileSync(file, tinyPdf(["Repare", "Maintenant lisible."]));
  const ok = ingest(c.id);
  assert.deepEqual(extraction(ok.output), { extracted: 1, cached: 1 });
  assert.equal(ok.files?.find((f) => f.path.endsWith("casse.pdf"))?.status, "indexed");
});

test("module : la clé tient compte du contenu et de l'option OCR ; borné par cours, les moins récentes partent d'abord", async () => {
  const c = await newCourse("Cache module");
  const { extractPdfPages, extractionStats } = await import("../lib/extraction-cache");
  const a = tinyPdf(["Page A", "Texte de A."]);
  const b = tinyPdf(["Page B", "Texte de B."]);
  const r1 = await extractPdfPages(c.id, a, { ocr: null });
  assert.equal(r1.texts.length, 1);
  assert.match(r1.texts[0], /Texte de A/);
  assert.deepEqual(extractionStats, { extracted: 1, cached: 0 });
  assert.deepEqual(await extractPdfPages(c.id, a, { ocr: null }), r1);
  assert.deepEqual(extractionStats, { extracted: 1, cached: 1 });
  // Même contenu, option OCR demandée : autre clé (l'OCR change le texte lu).
  await extractPdfPages(c.id, a, { ocr: { language: "fr", label: "a.pdf" } });
  assert.deepEqual(extractionStats, { extracted: 2, cached: 1 });

  // Borne : à ~1 octet, plus rien ne reste ; la lecture marche, rien n'est repris.
  process.env.CORTEX_EXTRACT_CACHE_MB = "0.000001";
  await extractPdfPages(c.id, b, { ocr: null });
  await extractPdfPages(c.id, b, { ocr: null });
  assert.deepEqual(extractionStats, { extracted: 4, cached: 1 });
  delete process.env.CORTEX_EXTRACT_CACHE_MB;
});

test("un PDF retiré du cours ou remplacé ne laisse pas son texte dans le cache", async () => {
  const c = await newCourse("Cache retire");
  for (const f of polys(3)) fs.writeFileSync(path.join(c.contentRoot, "lectures", f.name), f.data);
  ingest(c.id);
  const { pageCacheDirFor } = await import("../lib/page-cache");
  const { runWithCourse } = await import("../db/client");
  const dir = path.join(await runWithCourse(c.id, () => pageCacheDirFor(c.id)), ".extraction");
  const names = () => fs.readdirSync(dir).filter((n) => n.endsWith(".json"));
  assert.equal(names().length, 3);

  fs.rmSync(path.join(c.contentRoot, "lectures", "poly-03.pdf"));
  fs.writeFileSync(path.join(c.contentRoot, "lectures", "poly-02.pdf"), tinyPdf(["Chapitre 2", "Autre version."]));
  const r = ingest(c.id);
  assert.deepEqual(extraction(r.output), { extracted: 1, cached: 1 });
  assert.equal(names().length, 2, "ni le PDF retiré ni l'ancienne version ne restent");
  const left = names().map((n) => fs.readFileSync(path.join(dir, n), "utf8")).join("\n");
  assert.doesNotMatch(left, /numero 3|numero 2/);
});

test("la version notée dans le cache est celle de l'unpdf installé : une montée de version oblige à changer EXTRACTOR_VERSION", async () => {
  const { EXTRACTOR_VERSION } = await import("../lib/extraction-cache");
  const { version } = JSON.parse(fs.readFileSync(path.join(process.cwd(), "node_modules", "unpdf", "package.json"), "utf8")) as { version: string };
  assert.equal(EXTRACTOR_VERSION.split("/")[0], `unpdf-${version.split(".").slice(0, 2).join(".")}`, "unpdf a changé : les textes gardés viennent de l'ancienne version, change EXTRACTOR_VERSION (lib/extraction-cache.ts)");
});
