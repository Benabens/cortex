/**
 * L'EXAMEN BLANC PREND LA MISE EN PAGE DE LA DERNIÈRE ANNALE (28/12/2026), pour tous les cours, EPFL
 * compris : la préparation relève l'énoncé le plus récent du genre préparé (lib/exam-layout-model),
 * jamais un corrigé, et l'examen suivant la reprend (garde, en-tête, titres, sous-questions,
 * espace de réponse, figures). Annales FICTIVES (tests/fixtures/annales/derniere, compilées depuis
 * leurs .tex), examen inventé (tests/helpers/derniere-annale). Faux fournisseur LLM local : aucun
 * appel payant ; le relevé, lui, n'en fait aucun.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { ANNALES, ANNALES_DIR, inventedExam } from "./helpers/derniere-annale";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-exam-layout-derniere-"));
process.env.CORTEX_DATA_DIR = tmp;
process.env.LLM_PROVIDER = "openai-compatible";
process.env.LLM_API_KEY = "test";
process.env.LLM_MODEL_OPUS = "claude-sonnet-5-5";
process.env.LLM_MAX_RETRIES = "0";
process.env.CORTEX_LLM_TEST_AUTH = "1";

const PROFILE = {
  format_summary: "2 exercices rédigés à sous-questions.", has_mcq: false,
  question_types: [{ type: "calc", approx_count: 2, share_pct: 100, points_each: 25, note: "" }],
  duration_min: 180, total_points: 45, sections: [], topics_emphasis: [],
};
let llm: http.Server;
const tools = !spawnSync("pdftotext", ["-v"]).error && !spawnSync("pdftoppm", ["-v"]).error;

before(async () => {
  delete process.env.CORTEX_USER;
  llm = http.createServer((req, res) => {
    req.on("data", () => {});
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      // Une connexion par appel : entre deux préparations, tectonic compile plus longtemps que le keep-alive du serveur.
      res.setHeader("connection", "close");
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(PROFILE) } }], usage: { prompt_tokens: 10, completion_tokens: 10 } }));
    });
  });
  await new Promise<void>((r) => llm.listen(0, "127.0.0.1", r));
  process.env.LLM_BASE_URL = `http://127.0.0.1:${(llm.address() as AddressInfo).port}/v1`;
  const { ensureCoursesLoaded } = await import("../lib/courses");
  await ensureCoursesLoaded();
});

after(async () => {
  await new Promise((r) => llm.close(r));
  for (const k of ["CORTEX_DATA_DIR", "LLM_PROVIDER", "LLM_API_KEY", "LLM_MODEL_OPUS", "LLM_MAX_RETRIES", "LLM_BASE_URL", "CORTEX_LLM_TEST_AUTH"]) delete process.env[k];
  fs.rmSync(tmp, { recursive: true, force: true });
});

// Un propriétaire par cours : la limite de créations par heure (10) vaut par propriétaire.
let owners = 0;

/**
 * Un cours de l'EPFL inventé, en français, avec ses annales fictives dans refs/ et en base. Sans
 * `ingest`, les lignes `sources` sont rangées ailleurs (`exams/…`, genre et année tirés du nom) :
 * aucune ne se rattache à un fichier de refs/. Avec `ingest` (nom → texte de sa première page), chaque
 * annale passe par la vraie ingestion (lib/sources `writeRef` : ligne `refs/<nom>`, genre du nom,
 * sinon du titre, exam_refs), après le choix de l'étudiant s'il y en a un (`labels`, exam_labels).
 */
async function epflCourse(files: [string, string][], language: "fr" | "en" = "fr", opts: { ingest?: Map<string, string>; labels?: Map<string, { kind: string; year: number }>; genre?: "midterm" } = {}): Promise<string> {
  const { buildCourseRow } = await import("../lib/course-create");
  const { insertCourse } = await import("../db/courses-store");
  const { reloadCourses, coursePaths } = await import("../lib/courses");
  const { runWithCourse } = await import("../db/client");
  const { q } = await import("../db/q");
  const row = buildCourseRow({ name: `Mécanique fictive ${Math.random().toString(36).slice(2, 6)}`, code: "XYZ-101", university: "EPFL", teachers: "Dr. Personne", language, examFormat: { kind: "exercises", ...(opts.genre ? { genre: opts.genre } : {}) } } as never, `owner-${++owners}`);
  await insertCourse(row);
  await reloadCourses();
  const refs = coursePaths(row.id).refsDir;
  fs.mkdirSync(refs, { recursive: true });
  await runWithCourse(row.id, async () => {
    await q.ensureTable("sources");
    await q.ensureTable("items");
    for (const [file, name] of files) {
      fs.copyFileSync(path.join(ANNALES_DIR, file), path.join(refs, name));
      if (opts.ingest) {
        const { writeRef } = await import("../lib/sources");
        const { ensureCorpusTables } = await import("../lib/corpus-sync");
        await ensureCorpusTables();
        await q.ensureTable("exam_refs");
        await q.ensureTable("exam_labels");
        const label = opts.labels?.get(name);
        if (label) await q.run(`INSERT INTO exam_labels (path, kind, year) VALUES (?,?,?)`, `refs/${name}`, label.kind, label.year);
        await writeRef({ relPath: `refs/${name}`, title: name, pages: [opts.ingest.get(name)!] });
        continue;
      }
      const type = /midterm/.test(name) ? "midterm" : "final";
      const year = Number(/(\d{4})/.exec(name)![1]);
      const sid = await q.insert(`INSERT INTO sources (type, title, path, year, recency_weight) VALUES (?,?,?,?,?)`, type, name, `exams/${name}`, year, 1);
      await q.insert(`INSERT INTO items (source_id, type, title, text) VALUES (?,?,?,?)`, sid, type, name, "Exercice 1 (25 points). Un chariot roule sur un rail incliné ; a) donnez son accélération.");
    }
  });
  return row.id;
}

async function prepare(id: string) {
  const { runWithCourse } = await import("../db/client");
  const { detectFormat } = await import("../lib/format");
  await runWithCourse(id, () => detectFormat());
}

async function render(id: string, lang: "fr" | "en" = "fr") {
  const { runWithCourse } = await import("../db/client");
  const { renderExamTex } = await import("../lib/exam-latex");
  const { examLayout } = await import("../lib/exam-layout");
  const { readStoredProfile } = await import("../lib/exam-format");
  return runWithCourse(id, async () => ({
    layout: await examLayout(),
    model: (await readStoredProfile())?.layout?.model,
    enonce: await renderExamTex(inventedExam(lang) as never, "2026-12-28", false),
    corrige: await renderExamTex(inventedExam(lang) as never, "2026-12-28", true),
  }));
}

/** Le corps du document, sans le préambule commun (qui définit les macros de l'EPFL pour cs-202). */
const body = (tex: string) => tex.slice(tex.indexOf(String.raw`\pagestyle{fancy}\fancyhf{}`, tex.indexOf("\\fancypagestyle{cover}")));

test("cours de l'EPFL : l'énoncé final 2025 donne la mise en page, pas le corrigé, ni le partiel 2026, ni le QCM de 2014", async (t) => {
  if (!tools) return t.skip("poppler absent");
  const id = await epflCourse(ANNALES);
  await prepare(id);
  const { layout, model, enonce, corrige } = await render(id);
  assert.equal(model, "XYZ-101_2025_examen_enonce.pdf");
  assert.equal(layout.source, "annale");
  assert.deepEqual(layout.page, { paper: "letter", cover: false });
  assert.deepEqual(layout.numbering, { prefix: "Exercice", style: "arabic" });
  assert.equal(layout.points, "inline");
  assert.deepEqual(layout.subq, { label: "a)", title: false, points: false });
  assert.equal(layout.answerSpace, "none");
  assert.deepEqual(layout.figures, { place: "right", caption: false });
  assert.deepEqual(layout.band, { headRule: true, footRule: false, bold: true, footBold: false });
  assert.equal(layout.exercise.keyAfter, true);
  assert.equal(layout.hints, true);

  const e = body(enonce);
  // Pas de garde, ni champ à remplir, ni marque de l'EPFL ; « Exercice 1 (25 points) » en gras.
  assert.doesNotMatch(enonce.slice(enonce.lastIndexOf(String.raw`\begin{document}`)), /SCIPER|\\epfllogo|qrcode|Anonymi|thispagestyle\{empty\}|\\hrulefill/);
  assert.match(enonce, /\\documentclass\[11pt,letterpaper\]/);
  assert.match(e, /\\renewcommand\{\\examq\}\[3\]\{\\clearpage[^\n]*\\textbf\{Exercice #1 \(#3 points\)\}/);
  // Sous-questions a) b) c), sans points ni titre dans l'énoncé ; aucune ligne de réponse.
  assert.match(e, /\\subq\{a\)\}\{Acceleration\}\{8\}/);
  assert.match(e, /\\subq\{c\)\}\{Spring\}\{10\}/);
  assert.match(e, /de la question b\)/, "le renvoi suit la numérotation de l'annale");
  assert.match(e, /\\renewcommand\{\\rulelines\}\[1\]\{\\par\\smallskip\}/);
  assert.doesNotMatch(e, /\\cortexkeytrue\\fi/, "l'énoncé ne montre pas les points des sous-questions");
  // Figure à droite, sans légende sauf quand l'exercice y renvoie (« voir Figure 1 »).
  assert.match(e, /\\begin\{minipage\}\[t\]\{0\.6\\linewidth\}\\vspace\{0pt\}Un chariot/);
  assert.match(e, /\\figcaption\{Figure 1\}/);
  assert.doesNotMatch(e, /la roue et la masse suspendue/, "légende sans renvoi : retirée");
  assert.match(e, /\\textbf\{Indications~:\}/);
  // Honnêteté : « Examen blanc » et la date de génération en en-tête ; ni l'enseignant, ni la date de l'annale.
  assert.match(e, /\\fancyhead\[L\]\{\\bfseries XYZ--101 -- Mécanique fictive \w+ -- Examen blanc\}/);
  assert.match(e, /\\fancyhead\[R\]\{\\bfseries\\FOOTDATE\}/);
  assert.match(enonce, /\\newcommand\{\\FOOTDATE\}\{28 décembre 2026\}/);
  assert.doesNotMatch(enonce, /Personne|12 janvier 2025/);

  // Corrigé : l'énoncé de l'exercice (points montrés), puis « Corrigé » centré, puis la solution.
  const c = body(corrige);
  assert.match(c, /\\ifdefined\\cortexkeytrue\\cortexkeytrue\\fi/);
  assert.match(c, /\\begin\{center\}\\textbf\{Corrigé\}\\end\{center\}\\par\\smallskip\n\\textbf\{a\)\} \$a = g/);
  assert.doesNotMatch(c, /\\textbf\{Solutions\}/, "pas d'annexe de solutions : le corrigé suit chaque exercice");
});

test("une annale plus récente ajoutée puis la préparation relancée : la mise en page des examens suivants change", async (t) => {
  if (!tools) return t.skip("poppler absent");
  const id = await epflCourse(ANNALES);
  await prepare(id);
  assert.equal((await render(id)).layout.page.cover, false);
  // Un final 2026 au style du partiel (garde, « Question n », lignes de réponse).
  const { coursePaths } = await import("../lib/courses");
  fs.copyFileSync(path.join(ANNALES_DIR, "xyz-midterm-2026.pdf"), path.join(coursePaths(id).refsDir, "XYZ-101_2026_examen_enonce.pdf"));
  await prepare(id);
  const { layout, model, enonce } = await render(id);
  assert.equal(model, "XYZ-101_2026_examen_enonce.pdf");
  assert.deepEqual(layout.page, { paper: "a4", cover: true });
  assert.equal(layout.numbering.prefix, "Question");
  assert.equal(layout.answerSpace, "lines");
  assert.match(body(enonce), /Prénom :/, "la garde de la nouvelle annale, avec ses champs");
});

/**
 * Les noms d'un vrai cours (chaînes seulement ; PDF FICTIFS de tests/fixtures/annales/derniere), et le
 * titre de leur première page : le document de 2026 n'a ni « final » ni « midterm » dans son nom, son
 * titre en fait un partiel ; « phys-201a-2022 » n'a de genre ni dans son nom ni dans son titre.
 */
const COURSE_FILES: [file: string, name: string, title: string][] = [
  ["xyz-final-2025.pdf", "final-2025-avino.pdf", "Examen final de physique générale, janvier 2025"],
  ["xyz-final-2025-corrige.pdf", "final-2025-avino-solution.pdf", "Examen final, janvier 2025 : corrigé"],
  ["xyz-midterm-2026.pdf", "mi-semestre-octobre-2025-avino.pdf", "Examen de mi-semestre, octobre 2025"],
  ["xyz-midterm-2026.pdf", "test-blanc-octobre-2026-avino.pdf", "Test de mi-semestre blanc, octobre 2026"],
  ["xyz-midterm-2026.pdf", "mi-semestre-octobre-2024-avino.pdf", "Examen de mi-semestre, octobre 2024"],
  ["xyz-final-2014-qcm.pdf", "phys-114-final-2017.pdf", "Examen final, 2017"],
  ["xyz-final-2014-qcm.pdf", "phys-201a-2020.pdf", "Physique générale, session 2020"],
  ["xyz-final-2014-qcm.pdf", "phys-201a-2022.pdf", "Physique générale, session 2022"],
];
const BODY = "\nExercice 1 (25 points). Un chariot de masse m roule sans frottement sur un rail incliné d'un angle alpha ; il part du repos en haut de la pente. a) Donnez son accélération. b) Donnez sa vitesse en bas.";
const courseFiles = (extra: [string, string, string][] = []) => [...COURSE_FILES, ...extra].map(([file, name]) => [file, name] as [string, string]);
const ingest = (extra: [string, string, string][] = []) => new Map([...COURSE_FILES, ...extra].map(([, name, title]) => [name, title + BODY]));

test("genre et année de la base : le final 2025 est le modèle du relevé, des images et des extraits ; en partiel, le document de 2026 que son titre range en partiel", async (t) => {
  if (!tools) return t.skip("poppler absent");
  const { runWithCourse } = await import("../db/client");
  const { annaleExtracts, refsByModelRule, knownRefsOrder } = await import("../lib/exam-layout-model");
  const { referencePaths } = await import("../lib/sources");

  const final = await epflCourse(courseFiles(), "fr", { ingest: ingest() });
  await prepare(final);
  assert.equal((await render(final)).model, "final-2025-avino.pdf");
  await runWithCourse(final, async () => {
    // Les finals connus, puis les documents sans genre (« phys-201a »), puis les partiels.
    assert.deepEqual(await refsByModelRule("final"), [
      "final-2025-avino.pdf", "phys-114-final-2017.pdf", "phys-201a-2022.pdf", "phys-201a-2020.pdf",
      "test-blanc-octobre-2026-avino.pdf", "mi-semestre-octobre-2025-avino.pdf", "mi-semestre-octobre-2024-avino.pdf",
    ]);
    assert.equal((await refsByModelRule("final", "final-2025-avino.pdf"))[0], "final-2025-avino.pdf", "images de la génération");
    const refs = await referencePaths();
    assert.equal(refs.length, COURSE_FILES.length, "les annales de référence (exam_refs, écrites par l'ingestion)");
    assert.equal((await annaleExtracts(refs, "final-2025-avino.pdf", "final"))[0].src, "final-2025-avino.pdf", "extraits à imiter");
    assert.equal((await annaleExtracts(refs, null, "final"))[0].src, "final-2025-avino.pdf", "extraits, avant tout relevé");
  });
  // L'ordre gardé pour les profils synchrones (images de la génération) commence par l'annale relevée.
  assert.equal(knownRefsOrder(final)?.[0], "final-2025-avino.pdf");

  const midterm = await epflCourse(courseFiles(), "fr", { ingest: ingest(), genre: "midterm" });
  await prepare(midterm);
  assert.equal((await render(midterm)).model, "test-blanc-octobre-2026-avino.pdf");
  await runWithCourse(midterm, async () => {
    assert.equal((await refsByModelRule("midterm"))[0], "test-blanc-octobre-2026-avino.pdf");
    assert.equal((await annaleExtracts(await referencePaths(), null, "midterm"))[0].src, "test-blanc-octobre-2026-avino.pdf");
  });
});

test("un document plus récent rangé « final » par défaut (ni nom ni titre ne le disent) ne passe pas devant le final 2025 ; rangé final par l'étudiant, il devient le modèle", async (t) => {
  if (!tools) return t.skip("poppler absent");
  const extra: [string, string, string][] = [["xyz-final-2014-qcm.pdf", "phys-201a-2026.pdf", "Physique générale, session 2026"]];
  const quiet = await epflCourse(courseFiles(extra), "fr", { ingest: ingest(extra) });
  await prepare(quiet);
  assert.equal((await render(quiet)).model, "final-2025-avino.pdf");
  const labelled = await epflCourse(courseFiles(extra), "fr", { ingest: ingest(extra), labels: new Map([["phys-201a-2026.pdf", { kind: "final", year: 2026 }]]) });
  await prepare(labelled);
  assert.equal((await render(labelled)).model, "phys-201a-2026.pdf");
});

test("un final 2026 ajouté devient le modèle", async (t) => {
  if (!tools) return t.skip("poppler absent");
  const extra: [string, string, string][] = [["xyz-final-2025.pdf", "final-2026-avino.pdf", "Examen final de physique générale, janvier 2026"]];
  const id = await epflCourse(courseFiles(extra), "fr", { ingest: ingest(extra) });
  await prepare(id);
  assert.equal((await render(id)).model, "final-2026-avino.pdf");
});

test("aucune ligne de la base rattachée à refs/ : pas d'erreur, la règle prend les noms, et le dit", async (t) => {
  if (!tools) return t.skip("poppler absent");
  const id = await epflCourse(courseFiles());
  const warned: string[] = [];
  const warn = console.warn;
  console.warn = (m: string) => { warned.push(String(m)); };
  try {
    await prepare(id);
  } finally {
    console.warn = warn;
  }
  assert.equal((await render(id)).model, "final-2025-avino.pdf");
  assert.ok(warned.some((w) => w.includes("sans ligne en base") && w.includes("test-blanc-octobre-2026-avino.pdf")), warned.join("\n"));
});

test("le relevé dit l'annale passée au profit de la suivante, et garde le nom de celle relevée", async (t) => {
  if (!tools) return t.skip("poppler absent");
  const { surveyAnnalePdfs } = await import("../lib/exam-layout-survey");
  const bad = path.join(tmp, "final-2026-illisible.pdf");
  fs.writeFileSync(bad, "pas un PDF");
  const warned: string[] = [];
  const warn = console.warn;
  console.warn = (m: string) => { warned.push(String(m)); };
  try {
    const got = surveyAnnalePdfs([bad, path.join(ANNALES_DIR, "xyz-final-2025.pdf")]);
    assert.equal(got?.model, "xyz-final-2025.pdf");
  } finally {
    console.warn = warn;
  }
  assert.ok(warned.some((w) => w.includes("annale modèle : xyz-final-2025.pdf") && w.includes("final-2026-illisible.pdf (illisible)")), warned.join("\n"));
});

test("cours de l'EPFL sans annale exploitable : son gabarit EPFL ; un relevé d'avant (sans annale nommée) aussi", async () => {
  const { runWithCourse } = await import("../db/client");
  const { examLayout, EPFL_LAYOUT } = await import("../lib/exam-layout");
  const { q } = await import("../db/q");
  const bare = await epflCourse([]);
  await prepare(bare);
  assert.deepEqual(await runWithCourse(bare, () => examLayout()), EPFL_LAYOUT);
  // Un profil relevé avant le 28/12/2026 (première annale par ordre alphabétique, sans `model`).
  const old = await epflCourse([]);
  await runWithCourse(old, async () => {
    await q.ensureTable("format_profile");
    await q.run(`INSERT INTO format_profile (json) VALUES (?)`, JSON.stringify({ ...PROFILE, basis: "annales", layout: { numbering: { prefix: "Q", style: "arabic" } } }));
  });
  assert.deepEqual(await runWithCourse(old, () => examLayout()), EPFL_LAYOUT);
});

test("PDF compilés (tectonic) : énoncé et corrigé, français et anglais", async (t) => {
  if (!tools || spawnSync("tectonic", ["--version"]).error) return t.skip("tectonic ou poppler absent");
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-derniere-pdf-"));
  try {
    for (const lang of ["fr", "en"] as const) {
      const id = await epflCourse(ANNALES, lang);
      await prepare(id);
      const { enonce, corrige } = await render(id, lang);
      const { assertTexSafe } = await import("../lib/tex-guard");
      for (const [name, tex] of [[`enonce-${lang}`, enonce], [`corrige-${lang}`, corrige]] as const) {
        assertTexSafe(tex);
        fs.writeFileSync(path.join(out, `${name}.tex`), tex);
        const c = spawnSync("tectonic", ["--untrusted", "-o", out, path.join(out, `${name}.tex`)], { encoding: "utf8", timeout: 300_000, cwd: path.join(__dirname, "..", "latex") });
        if (c.status !== 0) return t.skip(`tectonic n'a pas compilé ${name} (paquets hors du cache ?) : ${c.stderr.slice(-300)}`);
        const text = spawnSync("pdftotext", [path.join(out, `${name}.pdf`), "-"], { encoding: "utf8" }).stdout;
        assert.match(text, lang === "fr" ? /Exercice 1 \(25 points\)/ : /Exercise 1 \(25 points\)/, name);
        assert.match(text, lang === "fr" ? /Examen blanc/ : /Mock exam/, name);
        if (name.startsWith("enonce")) assert.doesNotMatch(text, /\(8 points\)/, `${name} : points des sous-questions cachés`);
        else assert.match(text, /\(8 points\)/, `${name} : points des sous-questions dans le corrigé`);
      }
    }
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test("le mot de numérotation de l'annale suit la langue de l'examen", async () => {
  const { annaleLayout } = await import("../lib/exam-layout");
  const n = (prefix: string, lang: "fr" | "en" | "de") => annaleLayout({ numbering: { prefix, style: "arabic" } }, lang).numbering.prefix;
  assert.equal(n("Exercice", "en"), "Exercise");
  assert.equal(n("Exercice", "fr"), "Exercice");
  assert.equal(n("Problem", "fr"), "Problème");
  assert.equal(n("Question", "de"), null, "« Question » hors du français et de l'anglais : le mot de l'examen");
  assert.equal(n("Q", "de"), "Q");
});
