/**
 * LE DOSSIER LU DANS LE NAVIGATEUR (local-first, docs/LOCAL-FIRST.md) — seams : `readCourseFolder`, `openLocalCourse`,
 * `readLocalSemester`, `localFolderView` et `sendPlan` (lib/local-folder), sur un faux dossier File System Access
 * en mémoire. Aucun cours réel : matières et contenus inventés.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { DirHandle, FileHandle } from "../lib/ux/local-file";
import { localFolderView, openLocalCourse, readCourseFolder, readLocalSemester, sendPlan } from "../lib/local-folder";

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

/** Les dossiers proposés quand aucun ne correspond, par leur nom. */
const names = (r: Awaited<ReturnType<typeof openLocalCourse>>) => (r.status === "not_found" ? r.folders.map((f) => f.name) : r.status);

/**
 * Un dossier tel qu'un étudiant l'a rangé, sans rien devoir à Cortex : nom qui ne dit ni le code ni le nom du cours,
 * README sans en-tête, notes sous ses propres noms, annales mêlées aux séries, images par centaines.
 */
const telQuel = () => dir("OrgaMachines", [
  file("README.md", "# Mon cours\nCarte du dossier.\n"),
  file("plan-revision.md", "# Plan\n"),
  dir("notes", [
    file("avancement.md", "# Avancement\n\n## 2026-12-09\n- Fait : 1a\n- Ensuite : 1b, ex. 2\n"),
    file("faiblesses.md", "# Faiblesses\n\n## Pipeline\n- Oublier la bulle après un chargement (×3)\n- Confondre index et étiquette du cache\n\n| Point | État |\n|---|---|\n| Hexa | à refaire |\n"),
    file("A-REVOIR-AVANT-EXAM.md", "# À revoir\n- Exceptions\n"),
    file("ce-qui-tombe.md", "# Ce qui tombe\n"),
    file("cours-1a.md", "# 1a\n"),
    dir("raw", [
      ...Array.from({ length: 2_500 }, (_, i) => file(`page-${i}.png`, 10)),
      file("transcription.md", "# Brut\n"),
    ]),
  ]),
  dir("series", [
    file("README.md", "# Séries\n"), file("Feuille_ISA.pdf", 900), file("OrgaMachinesMidterm2024.pdf", 800),
    file("Livre_exercices.pdf", 14 * 1024 * 1024), dir("2024-2025", [dir("Exercises 1", [file("Caches_Solutions.pdf", 700)])]),
  ]),
  dir("annales", [dir("PartieI", [dir("Solutions", [file("Final 2021 solution.pdf", 600)])])]),
  dir("cours", [dir("2025-2026", [dir("1. Jeu d'instructions", [file("1a. Jeu d'instructions.pdf", 500), file("resume.md", "# Résumé\n")])])]),
  dir("A imprimer", [file("carte de référence.pdf", 400), file("fig.png", 10)]),
  dir("ressources", [dir("livres", [file("Manuel.pdf", 55 * 1024 * 1024)])]),
  dir("entrainement-asm", [file("README.md", "# Entraînement\n"), file("exo.s", "nop"), dir("exo.dSYM", [file("Info.md", "généré")])]),
  dir("site", [file("index.html", "<p>"), dir("node_modules", [dir("lib", [file("README.md", "paquet")])])]),
  dir(".git", [file("notes.md", "caché")]),
]);

test("un dossier choisi pour ce cours est lu entier, tel que l'étudiant l'a rangé : tous ses .md, sans ce qui n'est pas du cours, et des milliers d'images ne le tronquent pas", async () => {
  const folder = await readCourseFolder(telQuel());
  assert.equal(folder.name, "OrgaMachines");
  assert.deepEqual(folder.notes.map((n) => n.path), [
    "cours/2025-2026/1. Jeu d'instructions/resume.md", "entrainement-asm/README.md",
    "notes/A-REVOIR-AVANT-EXAM.md", "notes/avancement.md", "notes/ce-qui-tombe.md", "notes/cours-1a.md", "notes/faiblesses.md",
    "notes/raw/transcription.md", "plan-revision.md", "README.md", "series/README.md",
  ]);
  assert.equal(folder.truncated, false);
});

test("journal d'erreurs et « à revoir » sous le nom de l'étudiant : devinés, classés avec les notes clés, règles en texte libre", async () => {
  const folder = await readCourseFolder(telQuel());
  const view = localFolderView(folder, "notes/faiblesses.md");
  assert.deepEqual(view.notes.filter((n) => n.key).map((n) => [n.path, n.type]), [
    ["README.md", "readme"], ["notes/avancement.md", "avancement"], ["notes/A-REVOIR-AVANT-EXAM.md", "a-revoir"],
    ["notes/faiblesses.md", "journal-erreurs"], ["notes/ce-qui-tombe.md", "ce-qui-tombe"],
  ]);
  assert.deepEqual(view.file?.rules?.map((r) => [r.rule, r.count, r.where]), [
    ["Oublier la bulle après un chargement", 3, "Pipeline"], ["Confondre index et étiquette du cache", 1, "Pipeline"],
  ]);
  const toReview = localFolderView(folder, "notes/A-REVOIR-AVANT-EXAM.md").file;
  assert.deepEqual([toReview?.path, toReview?.type, toReview?.rules, toReview?.blocks.length], ["notes/A-REVOIR-AVANT-EXAM.md", "a-revoir", null, 2]);
});

test("le nom noté dans la fiche l'emporte sur le nom habituel, comme sur le serveur", async () => {
  const folder = await readCourseFolder(dir("Cours", [
    file("mes-pieges.md", "- Signe de la dérivée\n"),
    dir("notes", [file("journal-erreurs.md", "- Autre chose\n")]),
  ]));
  const rules = (path: string, keys?: { error_log?: string | null }) => localFolderView(folder, path, keys).file?.rules?.map((r) => r.rule) ?? null;
  assert.deepEqual(rules("mes-pieges.md", { error_log: "mes-pieges.md" }), ["Signe de la dérivée"]);
  assert.equal(rules("notes/journal-erreurs.md", { error_log: "mes-pieges.md" }), null);
  assert.deepEqual(rules("notes/journal-erreurs.md"), ["Autre chose"]);
});

test("un nom accentué tel que macOS l'écrit (lettres décomposées) est reconnu", async () => {
  const folder = await readCourseFolder(dir("Cours", [dir("notes", [file("À revoir.md".normalize("NFD"), "- x\n")])]));
  assert.deepEqual(localFolderView(folder).notes.map((n) => [n.path, n.type, n.key]), [["notes/À revoir.md".normalize("NFC"), "a-revoir", true]]);
});

test("un plafond atteint se dit : trop de notes et de PDF, ou dossiers trop profonds", async () => {
  const many = await readCourseFolder(dir("Cours", [dir("notes", Array.from({ length: 2_001 }, (_, i) => file(`n${i}.md`, "x")))]));
  assert.deepEqual([many.notes.length, many.truncated], [2_000, true]);
  let deep = dir("fond", [file("fin.md", "x")]);
  for (let i = 0; i < 10; i++) deep = dir(`d${i}`, [deep]);
  assert.deepEqual((({ notes, truncated }) => [notes.length, truncated])(await readCourseFolder(dir("Cours", [deep]))), [0, true]);
});

test("relire : seuls les fichiers dont la date ou la taille a changé sont rouverts ; rien de changé rend le même dossier", async () => {
  const reads: string[] = [];
  const disk = new Map([["README.md", { body: "# A", at: DAY }], ["notes.md", { body: "- un", at: DAY }], ["autre.md", { body: "x", at: DAY }]]);
  const live: DirHandle = {
    kind: "directory", name: "Cours",
    values: async function* () {
      for (const [name, f] of disk) {
        yield { kind: "file" as const, name, getFile: async () => {
          const at = disk.get(name);
          if (!at) throw new DOMException("parti", "NotFoundError");
          return { name, size: f.body.length, lastModified: f.at, text: async () => { reads.push(name); return f.body; } } as unknown as File;
        } };
      }
    },
  };
  const first = await readCourseFolder(live);
  assert.equal(await readCourseFolder(live, first), first, "rien de changé : le même objet, donc aucun nouveau rendu");
  assert.deepEqual(reads.splice(0).sort(), ["README.md", "autre.md", "notes.md"], "un seul passage sur le contenu");
  disk.set("notes.md", { body: "- un\n- deux", at: DAY + 1_000 });
  const second = await readCourseFolder(live, first);
  assert.deepEqual(reads.splice(0), ["notes.md"]);
  assert.equal(second.notes.find((n) => n.path === "notes.md")?.content, "- un\n- deux");
  assert.equal(second.notes.find((n) => n.path === "README.md"), first.notes.find((n) => n.path === "README.md"));
  disk.delete("autre.md");
  const third = await readCourseFolder(live, second);
  assert.deepEqual(third.notes.map((n) => n.path), ["notes.md", "README.md"], "un fichier supprimé disparaît");
  disk.set("nouveau.md", { body: "n", at: DAY });
  assert.equal((await readCourseFolder(live, third)).notes.length, 3, "un fichier ajouté apparaît");
});

test("un fichier remplacé pendant la lecture (enregistrement d'un éditeur) garde sa version précédente, sans faire tomber le dossier", async () => {
  const saving: FileHandle = { kind: "file", name: "avancement.md", getFile: async () => { throw new DOMException("en cours", "NotFoundError"); } };
  const before = await readCourseFolder(dir("Cours", [file("avancement.md", "## jour 1"), file("README.md", "# C")]));
  const during = await readCourseFolder(dir("Cours", [saving, file("README.md", "# C")]), before);
  assert.equal(during.notes.find((n) => n.path === "avancement.md")?.content, "## jour 1");
  const never = await readCourseFolder(dir("Cours", [saving, file("README.md", "# C")]));
  assert.deepEqual([never.notes.map((n) => n.path), never.truncated], [["README.md"], true]);
});

test("un dossier choisi devenu illisible est une erreur, pas un cours vide", async () => {
  const gone: DirHandle = { kind: "directory", name: "Cours", values: async function* () { throw new DOMException("retiré", "NotAllowedError"); } };
  await assert.rejects(readCourseFolder(gone));
});

test("étanchéité : le dossier d'un autre nom n'est jamais pris par la racine commune ; il est proposé, et c'est le choix qui le relie", async () => {
  const cortex = () => dir("Cortex", [algebre(), telQuel()]);
  const r = await openLocalCourse(cortex(), { code: "ORG-200", name: "Architecture imaginaire" });
  assert.deepEqual(names(r), ["Algèbre fictive", "OrgaMachines"]);
  if (r.status !== "not_found") return;
  const linked = await readCourseFolder(r.folders[1]);
  assert.equal(linked.name, "OrgaMachines");
  assert.ok(linked.notes.every((n) => !n.content.includes("ALG-101")), "aucune note de l'autre cours");
});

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
  assert.deepEqual(names(await openLocalCourse(algebre(), { code: "XYZ-999", name: "Autre chose" })), ["Algèbre fictive"], "un autre cours de l'app n'affiche pas ces notes ni ne propose d'y envoyer ces PDF");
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
  assert.deepEqual(names(await openLocalCourse(root(), { code: "MEC-300", name: "Mécanique" })), ["Algèbre fictive", "Probas imaginaires"]);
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

test("bornes : fichiers et dossiers cachés et notes de plus de 1 Mo ne sont pas lus", async () => {
  const big = "x".repeat(1024 * 1024 + 1);
  const course = dir("Cours", [
    file("README.md", "# Cours"),
    file("brouillon.md", "nom libre"),
    dir("notes", [file("enorme.md", big), file(".cache.md", "caché"), file("avancement.md", "## jour 1")]),
    dir(".git", [file("notes.md", "caché")]),
  ]);
  const r = await openLocalCourse(course, { name: "Cours" });
  assert.equal(r.status, "found");
  if (r.status !== "found") return;
  assert.deepEqual(r.folder.notes.map((n) => n.path).sort(), ["README.md", "brouillon.md", "notes/avancement.md"]);
  assert.equal(r.folder.truncated, true);
});

test("plan d'envoi : tous les PDF du dossier, avec leur catégorie devinée ; déjà sur Cortex ou trop gros", async () => {
  const r = await openLocalCourse(root(), { code: "ALG-101", name: "" });
  assert.equal(r.status, "found");
  if (r.status !== "found") return;
  assert.deepEqual(sendPlan(r.folder.sources, ["exercises/Serie-3.PDF"]).map((i) => [i.path, i.category, i.status]), [
    ["annales/final-2024.pdf", "past_exam", "new"],
    ["cours/slides-s3.pdf", "lecture", "too_large"],
    ["fiches/fiche.pdf", "notes", "new"],
    ["series/corriges/corrige-3.pdf", "exercises", "new"],
    ["series/serie-3.pdf", "exercises", "on_cortex"],
  ]);
  assert.deepEqual(sendPlan((await readCourseFolder(telQuel())).sources, []).map((i) => [i.path, i.category, i.status]), [
    ["A imprimer/carte de référence.pdf", "notes", "new"],
    ["annales/PartieI/Solutions/Final 2021 solution.pdf", "past_exam", "new"],
    ["cours/2025-2026/1. Jeu d'instructions/1a. Jeu d'instructions.pdf", "lecture", "new"],
    ["ressources/livres/Manuel.pdf", "notes", "too_large"],
    ["series/2024-2025/Exercises 1/Caches_Solutions.pdf", "exercises", "new"],
    ["series/Feuille_ISA.pdf", "exercises", "new"],
    ["series/Livre_exercices.pdf", "exercises", "new"],
    ["series/OrgaMachinesMidterm2024.pdf", "past_exam", "new"],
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

test("le semestre compte aussi les cours reliés par leur propre dossier, une seule fois, avec ou sans racine commune", async () => {
  const org = { course: { code: "ORG-200", name: "Architecture imaginaire" }, dir: telQuel() };
  const alone = await readLocalSemester(null, [org]);
  assert.deepEqual([alone.plan, alone.courses.map((c) => [c.folder, c.matiere, c.next])], [null, [["OrgaMachines", "ORG-200", "1b, ex. 2"]]]);
  // Le même cours dans la racine (par son nom) et relié à son dossier : le dossier relié l'emporte.
  const alg = { course: { code: "ALG-101", name: "Algèbre" }, dir: dir("maths-perso", [dir("notes", [file("avancement.md", "## 2026-12-10\n- Next: perso\n")])]) };
  const both = await readLocalSemester(root(), [alg, org]);
  assert.deepEqual(both.courses.map((c) => [c.folder, c.next]), [["maths-perso", "perso"], ["OrgaMachines", "1b, ex. 2"], ["Probas imaginaires", "chapitre 4"]]);
  assert.match(both.plan ?? "", /^# Plan de demain/);
  // Un sous-dossier de la racine relié à un cours dont il ne porte pas le nom : compté une fois.
  const same: DirHandle = { ...telQuel(), isSameEntry: async (o) => o.name === "OrgaMachines" };
  const nested = await readLocalSemester(dir("Cortex", [algebre(), telQuel()]), [{ ...org, dir: same }]);
  assert.deepEqual(nested.courses.map((c) => c.folder), ["OrgaMachines", "Algèbre fictive"]);
  // Un dossier relié disparu du disque n'emporte pas les autres.
  const gone: DirHandle = { kind: "directory", name: "Parti", values: async function* () { throw new DOMException("x", "NotFoundError"); } };
  assert.deepEqual((await readLocalSemester(null, [{ course: { name: "Parti" }, dir: gone }, org])).courses.map((c) => c.folder), ["OrgaMachines"]);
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

test("sous-dossier libre (chantier sync-format) : ses notes .md s'affichent, rangées en « autre » ; ses PDF peuvent partir aussi", async () => {
  const course = dir("Cours", [
    file("README.md", head("ASM-1", "readme", "# Cours\n")),
    dir("entrainement-asm", [file("README.md", "# Entraînement\n"), file("exo1.md", "# Exo 1\n"), file("enonce.pdf", 100)]),
    dir("notes", [file("avancement.md", head("ASM-1", "avancement", "## 2026-12-09\n- Fait : exo 1\n"))]),
  ]);
  const r = await openLocalCourse(course, { name: "Cours" });
  assert.equal(r.status, "found");
  if (r.status !== "found") return;
  assert.deepEqual(r.folder.notes.map((n) => n.path).sort(), ["README.md", "entrainement-asm/README.md", "entrainement-asm/exo1.md", "notes/avancement.md"]);
  assert.deepEqual(r.folder.sources.map((s) => s.path), ["entrainement-asm/enonce.pdf"]);
  const view = localFolderView(r.folder);
  const free = view.notes.filter((n) => n.path.startsWith("entrainement-asm/"));
  assert.deepEqual(free.map((n) => [n.path, n.type, n.folder]), [["entrainement-asm/exo1.md", "autre", ""], ["entrainement-asm/README.md", "readme", ""]]);
});

test("racine commune : le dossier au nom du cours est retrouvé même sans README ni notes/ ; sans aucun dossier de cours, ses sous-dossiers sont proposés", async () => {
  const pdfs = () => dir("Fac", [dir("ALG 101", [file("poly.pdf", 10)]), dir("Physique", [file("td.pdf", 10)]), dir(".cache", [])]);
  const found = await openLocalCourse(pdfs(), { code: "ALG-101", name: "?" });
  assert.deepEqual(found.status === "found" && found.folder.sources.map((x) => x.path), ["poly.pdf"]);
  assert.deepEqual(names(await openLocalCourse(pdfs(), { code: "MEC-300", name: "Mécanique" })), ["ALG 101", "Physique"]);
});

test("racine commune : un README en cours d'enregistrement ou un voisin illisible ne font pas tomber la lecture, et le dossier trouvé est rendu pour être relu seul", async () => {
  const busy: FileHandle = { kind: "file", name: "README.md", getFile: async () => { throw new DOMException("en cours", "NotFoundError"); } };
  const closed: DirHandle = { kind: "directory", name: "Fermé", values: async function* () { throw new DOMException("x", "NotAllowedError"); } };
  const prb = dir("Probas", [file("README.md", head("PRB-200", "readme"))]);
  const r = await openLocalCourse(dir("Cortex", [dir("Autre", [busy, dir("notes", [])]), closed, prb]), { code: "PRB-200", name: "?" });
  assert.equal(r.status === "found" && r.dir, prb);
});

test("semestre : une racine commune disparue ne cache pas les cours reliés, et un dossier relié illisible laisse voir sa copie dans la racine", async () => {
  const gone = (name: string): DirHandle => ({ kind: "directory", name, values: async function* () { throw new DOMException("x", "NotFoundError"); } });
  const org = { course: { code: "ORG-200", name: "Architecture imaginaire" }, dir: telQuel() };
  assert.deepEqual((await readLocalSemester(gone("Cortex"), [org])).courses.map((c) => c.folder), ["OrgaMachines"]);
  const alg = { course: { code: "ALG-101", name: "Algèbre" }, dir: gone("maths-perso") };
  assert.deepEqual((await readLocalSemester(root(), [alg])).courses.map((c) => c.folder), ["Algèbre fictive", "Probas imaginaires"]);
});

test("deux PDF du même nom dans deux dossiers : l'un déjà sur Cortex ne bloque pas l'envoi de l'autre", () => {
  const sources = ["series/2023/Serie1.pdf", "series/2024/Serie1.pdf", "series/2024/Serie2.pdf"].map((path) => ({ path, name: path.split("/").pop()!, size: 10 }));
  assert.deepEqual(sendPlan(sources, ["exercises/Serie1.pdf", "exercises/Serie2.pdf"]).map((i) => i.status), ["same_name", "same_name", "on_cortex"]);
  assert.deepEqual(sendPlan(sources, []).map((i) => i.status), ["new", "new", "new"]);
});

test("ce que l'app dit copier sur Cortex est ce que l'assistant copie : avancement, journal d'erreurs ET liste « à revoir »", async () => {
  const { default: fr } = await import("../messages/fr.json");
  const { default: en } = await import("../messages/en.json");
  const said = (m: typeof fr) => [m.folder.local.localOnly, m.folder.local.send.body];
  for (const text of said(fr)) for (const word of [/avancement/, /journal d’erreurs/, /liste «\s*à revoir\s*»/]) assert.match(text, word);
  for (const text of said(en as typeof fr)) for (const word of [/progress log/, /error log/, /to-review list/]) assert.match(text, word);
});
