/**
 * REPLI « FORMULES EN TEXTE » SANS CAUSE (examen blanc du 02/12/2026) : le PDF est sorti avec ses
 * formules en source LaTeX, et la raison était perdue (le worker détaché n'a pas de sortie, seul
 * console.error la citait). Le repli part désormais dans Sentry avec la nature de l'erreur TeX et
 * la commande inconnue, et l'avertissement du job dit pourquoi. Cours fictif.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-tex-journal-"));
process.env.CORTEX_DATA_DIR = tmp;

type Captured = { e: unknown; tags: Record<string, string>; level?: string };
const captured: Captured[] = [];
let course = "";

before(async () => {
  delete process.env.CORTEX_USER;
  const { ensureCoursesLoaded, reloadCourses } = await import("../lib/courses");
  await ensureCoursesLoaded();
  const { buildCourseRow } = await import("../lib/course-create");
  const { insertCourse } = await import("../db/courses-store");
  const row = buildCourseRow({ name: "Statistique fictive", code: "FIC-233", university: "Université fictive", language: "fr" }, "owner");
  await insertCourse(row);
  course = row.id;
  await reloadCourses();
  process.env.SENTRY_DSN = "https://exemple@o0.ingest.sentry.io/1";
  const { initErrorTracking } = await import("../lib/observability");
  await initErrorTracking({
    load: async () => ({
      init: () => {},
      captureException: (e: unknown, hint?: Record<string, unknown>) => { captured.push({ e, tags: (hint?.tags ?? {}) as Record<string, string>, level: hint?.level as string | undefined }); },
      flush: async () => true,
    }),
  });
});
after(() => {
  delete process.env.CORTEX_DATA_DIR;
  delete process.env.SENTRY_DSN;
  fs.rmSync(tmp, { recursive: true, force: true });
});

const DOC = (body: string) => `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`;

test("une compilation en échec porte la nature de l'erreur TeX et la commande inconnue, hors du message public", async (t) => {
  const { texAvailable, compileExamPdf } = await import("../lib/exam-latex");
  if (!texAvailable()) return t.skip("tectonic/pdflatex absent");
  const { runWithCourse } = await import("../db/client");
  const { examsDir } = await import("../lib/paths");
  const err = await runWithCourse(course, async () => {
    fs.mkdirSync(examsDir(), { recursive: true });
    fs.writeFileSync(path.join(examsDir(), "panne.tex"), DOC(String.raw`Texte secret du cours et $\barX$.`));
    return compileExamPdf("panne").then(() => null, (e: Error & { texKind?: string; texCommand?: string }) => e);
  });
  assert.ok(err, "la compilation aurait dû échouer");
  assert.equal(err.texKind, "Undefined control sequence");
  assert.doesNotMatch(err.message, /Undefined|barX/, "rien du journal dans le message public (audit du 14/11)");
  assert.equal(err.texCommand, String.raw`\barX`);
  assert.ok(!err.message.includes("secret"), "le texte de la ligne fautive ne sort pas du module");
});

test("le repli « formules en texte » part dans Sentry avec sa cause, et l'avertissement du PDF la cite", async () => {
  const { formulasOrText, texInline } = await import("../lib/tex-rich");
  const { flushErrorTracking } = await import("../lib/observability");
  captured.length = 0;
  const failure = Object.assign(new Error("Échec compilation LaTeX (ligne 12 du source : Undefined control sequence)."), { texKind: "Undefined control sequence", texCommand: String.raw`\barX` });
  const r = await formulasOrText(async () => {
    const tex = texInline("soit $x^2$");
    if (!tex.includes("\\$")) throw failure;
    return tex;
  });
  await flushErrorTracking();
  assert.equal(r.asText, true);
  assert.equal(r.cause, "Undefined control sequence");
  assert.equal(captured.length, 1, JSON.stringify(captured.map((c) => c.tags)));
  assert.equal(captured[0].tags.area, "tex");
  assert.equal(captured[0].tags.fallback, "formulas_as_text");
  assert.equal(captured[0].tags.tex_kind, "Undefined control sequence");
  assert.equal(captured[0].tags.tex_command, String.raw`\barX`);
  assert.equal(captured[0].level, "warning");
});

test("chaîne réelle : un repli de formules garde sa cause dans l'avertissement du QCM", async (t) => {
  const { texAvailable } = await import("../lib/exam-latex");
  if (!texAvailable() || spawnSync("pdftotext", ["-v"]).error) return t.skip("tectonic ou pdftotext absent");
  const { runWithCourse } = await import("../db/client");
  const { buildQcmArtifact } = await import("../lib/qcm-latex");
  captured.length = 0;
  // \limits hors d'un opérateur : mathTex l'accepte, TeX le refuse (« Limit controls must follow a math operator »)
  const items = [{ topic: "Sommes", type: "scq" as const, stem: String.raw`Que vaut $x\limits^2$ ?`, options: ["$1$", "$2$"], correct: [0], misconceptions: ["", ""], explanation: "Un.", verified: 1 as const }];
  const out = await runWithCourse(course, () => buildQcmArtifact(4415, { items, open: [] }, "2026-12-02"));
  assert.equal(out.texError, undefined, out.texError);
  assert.match(out.texWarning ?? "", /formules imprimées en texte \(elles ne compilaient pas : Limit controls must follow a math operator\)/);
  const { flushErrorTracking } = await import("../lib/observability");
  await flushErrorTracking();
  assert.ok(captured.some((c) => c.tags.fallback === "formulas_as_text"), "repli non signalé");
});
