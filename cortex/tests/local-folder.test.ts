/**
 * LE DOSSIER CORTEX LU DANS LE NAVIGATEUR (local-first, docs/LOCAL-FIRST.md) — seams : `openLocalCourse`,
 * `readLocalSemester`, `localFolderView` et `sendPlan` (lib/local-folder), sur un faux dossier File System Access
 * en mémoire. Aucun cours réel : matières et contenus inventés.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { DirHandle, FileHandle } from "../lib/ux/local-file";
import { localFolderView, openLocalCourse, readLocalSemester, sendPlan } from "../lib/local-folder";

const DAY = Date.parse("2026-12-10T08:00:00Z");
const file = (name: string, body: string | number, lastModified = DAY): FileHandle => ({
  kind: "file", name,
  getFile: async () => (typeof body === "number"
    ? ({ name, size: body, lastModified, text: async () => "", arrayBuffer: async () => new ArrayBuffer(0) } as unknown as File)
    : new File([body], name, { lastModified })),
});
const dir = (name: string, children: (DirHandle | FileHandle)[]): DirHandle => ({
  kind: "directory", name, values: async function* () { yield* children; },
});
const head = (matiere: string, type: string, extra = "") => `---\nmatiere: ${matiere}\ntype: ${type}\nsemaine: -\nmaj: 2026-12-09\n---\n${extra}`;

const algebre = () => dir("Algèbre fictive", [
  file("README.md", head("ALG-101", "readme", "# Algèbre fictive\n")),
  dir("notes", [
    file("cours-s03.md", head("ALG-101", "cours", "# Semaine 3\n")),
    file("journal-erreurs.md", head("ALG-101", "journal-erreurs",
      "- 2026-12-01 · série 2, ex. 1 — ✗ det(A+B) = det A + det B · ✓ pas linéaire · ⇒ le déterminant n'est pas additif (×2)\n")),
    file("avancement.md", head("ALG-101", "avancement", "## 2026-12-09\n- Fait : série 2\n- Ensuite : série 3, ex. 1\n")),
    file("a-revoir.md", "# À revoir\n- rang (×3)\n"),
  ]),
  dir("annales", [file("final-2024.pdf", 2048), file("final-2024.md", head("ALG-101", "annale"))]),
  dir("series", [file("serie-3.pdf", 1024), dir("corriges", [file("corrige-3.pdf", 512)])]),
  dir("cours", [file("slides-s3.pdf", 40 * 1024 * 1024)]),
  dir("fiches", [file("fiche.pdf", 100)]),
  file(".DS_Store", "x"),
]);
const root = () => dir("Cortex", [
  file("README.md", "# Plan de demain\n1. ALG-101 · exercises · série 3, ex. 1-3\n"),
  algebre(),
  dir("Probas imaginaires", [file("README.md", head("PRB-200", "readme")), dir("notes", [file("avancement.md", head("PRB-200", "avancement", "## 2026-12-08\n- Next: chapitre 4\n"))])]),
  dir("Photos", [file("vacances.pdf", 10)]),
]);

test("le dossier Cortex/ entier : le cours est retrouvé par son code, ses notes viennent dans l'ordre du dossier matière", async () => {
  const r = await openLocalCourse(root(), { code: "ALG-101", name: "Algèbre linéaire" });
  assert.equal(r.status, "found");
  if (r.status !== "found") return;
  assert.equal(r.folder.name, "Algèbre fictive");
  const view = localFolderView(r.folder);
  assert.deepEqual(view.notes.map((n) => n.path), [
    "README.md", "notes/avancement.md", "notes/a-revoir.md", "notes/journal-erreurs.md",
    "notes/cours-s03.md", "annales/final-2024.md",
  ]);
});

test("un dossier de cours choisi seul : c'est lui s'il correspond au cours ouvert, jamais celui d'un autre cours", async () => {
  const r = await openLocalCourse(algebre(), { code: "ALG-101", name: "Autre nom" });
  assert.equal(r.status === "found" && r.folder.name, "Algèbre fictive", "par le matiere: du README");
  assert.deepEqual(await openLocalCourse(algebre(), { code: "XYZ-999", name: "Autre chose" }), {
    status: "not_found", folders: ["Algèbre fictive"],
  }, "un autre cours de l'app n'affiche pas ces notes ni ne propose d'y envoyer ces PDF");
  const readme = dir("Algèbre fictive", [file("Readme.md", head("ALG-101", "readme", "# Lis-moi\n")), dir("notes", [])]);
  const lower = await openLocalCourse(readme, { code: "ALG-101", name: "?" });
  assert.deepEqual(lower.status === "found" && lower.folder.notes.map((n) => n.path), ["Readme.md"], "README en casse libre");
});

test("le cours est aussi retrouvé par le matiere: de son README, ou par un nom de dossier qui commence par le code", async () => {
  const byHeader = await openLocalCourse(root(), { code: "PRB-200", name: "Probabilités" });
  assert.equal(byHeader.status === "found" && byHeader.folder.name, "Probas imaginaires");
  const prefixed = dir("Cortex", [dir("ALG-101 Algèbre", [dir("notes", [])])]);
  const byPrefix = await openLocalCourse(prefixed, { code: "alg 101", name: "?" });
  assert.equal(byPrefix.status === "found" && byPrefix.folder.name, "ALG-101 Algèbre");
});

test("aucun dossier ne correspond : la liste des dossiers de cours trouvés (pas les autres dossiers)", async () => {
  assert.deepEqual(await openLocalCourse(root(), { code: "MEC-300", name: "Mécanique" }), {
    status: "not_found", folders: ["Algèbre fictive", "Probas imaginaires"],
  });
});

test("la vue : en-tête facultatif (type tiré du chemin), règles classées du journal, note choisie ou première", async () => {
  const r = await openLocalCourse(root(), { code: "ALG-101", name: "" });
  assert.equal(r.status, "found");
  if (r.status !== "found") return;
  const first = localFolderView(r.folder);
  assert.equal(first.file?.path, "README.md");
  const revoir = first.notes.find((n) => n.path === "notes/a-revoir.md");
  assert.equal(revoir?.type, "a-revoir");
  const journal = localFolderView(r.folder, "notes/journal-erreurs.md").file;
  assert.equal(journal?.rules?.[0]?.rule, "le déterminant n'est pas additif");
  assert.equal(journal?.rules?.[0]?.count, 2);
  assert.equal(localFolderView(r.folder, "notes/a-revoir.md").file?.rules, null);
  assert.equal(localFolderView(r.folder, "../../etc/passwd").file?.path, "README.md");
  assert.equal(journal?.modified, "2026-12-10T08:00:00.000Z");
});

test("bornes : fichiers cachés, fichiers hors du format à la racine du cours et notes de plus de 1 Mo ne sont pas lus", async () => {
  const big = "x".repeat(1024 * 1024 + 1);
  const course = dir("Cours", [
    file("README.md", "# Cours"),
    file("brouillon.md", "hors format"),
    dir("notes", [file("enorme.md", big), file(".cache.md", "caché"), file("avancement.md", "## jour 1")]),
    dir("perso", [file("journal-intime.md", "privé")]),
  ]);
  const r = await openLocalCourse(course, { name: "Cours" });
  assert.equal(r.status, "found");
  if (r.status !== "found") return;
  assert.deepEqual(r.folder.notes.map((n) => n.path).sort(), ["README.md", "notes/avancement.md"]);
  assert.equal(r.folder.truncated, true);
});

test("plan d'envoi : seuls les PDF d'annales, de séries et de cours, avec leur catégorie ; déjà sur Cortex ou trop gros", async () => {
  const r = await openLocalCourse(root(), { code: "ALG-101", name: "" });
  assert.equal(r.status, "found");
  if (r.status !== "found") return;
  assert.deepEqual(sendPlan(r.folder.sources, ["exercises/Serie-3.PDF"]).map((i) => [i.path, i.category, i.status]), [
    ["annales/final-2024.pdf", "past_exam", "new"],
    ["cours/slides-s3.pdf", "lecture", "too_large"],
    ["series/corriges/corrige-3.pdf", "exercises", "new"],
    ["series/serie-3.pdf", "exercises", "on_cortex"],
  ]);
  const opened = await r.folder.sources.find((s) => s.name === "final-2024.pdf")!.open();
  assert.equal(opened.size, 2048);
});

test("le plafond d'envoi est celui du dépôt de l'app", async () => {
  const { SOURCE_MAX_BYTES } = await import("../lib/course-source");
  const { SEND_MAX_BYTES } = await import("../lib/local-folder");
  assert.equal(SEND_MAX_BYTES, SOURCE_MAX_BYTES);
});

test("le semestre depuis le dossier : plan du jour du README de Cortex/ et dernière entrée d'avancement de chaque cours", async () => {
  const s = await readLocalSemester(root());
  assert.equal(s.plan, "# Plan de demain\n1. ALG-101 · exercises · série 3, ex. 1-3");
  assert.deepEqual(s.courses.map((c) => [c.folder, c.matiere, c.next]), [
    ["Algèbre fictive", "ALG-101", "série 3, ex. 1"],
    ["Probas imaginaires", "PRB-200", "chapitre 4"],
  ]);
  assert.match(s.courses[0].progress ?? "", /^## 2026-12-09/);
  const single = await readLocalSemester(algebre());
  assert.equal(single.plan, null);
  assert.equal(single.courses.length, 1);
});

test("déjà sur Cortex : reconnu malgré le nom assaini au dépôt (accents, espaces), et seulement le même nom", () => {
  const sources = [
    { path: "series/Série 4 (corrigé).pdf", name: "Série 4 (corrigé).pdf", size: 10 },
    { path: "annales/Final 2023.pdf", name: "Final 2023.pdf", size: 10 },
  ];
  const stored = ["exercises/S_rie_4_corrig.pdf", "past_exams/Final_2022.pdf"];
  assert.deepEqual(sendPlan(sources, stored).map((i) => [i.name, i.status]), [
    ["Final 2023.pdf", "new"],
    ["Série 4 (corrigé).pdf", "on_cortex"],
  ]);
});
