import { expect, test, type Page } from "@playwright/test";
import { expectNoHorizontalScroll, loginPersona } from "./helpers";
import { minimalPdf } from "./i18n-helpers";

/**
 * LE DOSSIER DE L'ORDINATEUR LU PAR L'APP (local-first, docs/LOCAL-FIRST.md) — un dossier `Cortex/` fictif est
 * écrit dans le système de fichiers privé de Chromium (OPFS : de vrais handles File System Access, gardables dans
 * IndexedDB), et `showDirectoryPicker` est simulé pour le rendre (la fenêtre native ne se pilote pas). Aucune
 * donnée réelle de cours.
 *
 * Deux portées : la racine commune à tous les cours, et le dossier relié à UN cours, tel que l'étudiant l'a rangé
 * (nom, sous-dossiers et noms de fichiers à lui).
 *
 * Verrouillé : les notes s'affichent sans qu'aucune requête n'en porte le contenu ; seule la date de lecture part ;
 * un PDF ne part que coché puis envoyé ; au retour sur la page, le dossier est relu sans rien redemander ; sans
 * File System Access (Safari, Firefox), la page le dit et garde la copie de l'assistant.
 */

/** Nom unique par passage : le compte propriétaire (méthode ouverte) est partagé entre les parcours. */
const COURSE = `Algèbre fictive E2E ${Date.now().toString(36)}`;
/** E2E_SHOTS_DIR=<dossier> : écrit aussi les captures de la page (revue visuelle). */
const shot = async (page: Page, name: string) => {
  if (process.env.E2E_SHOTS_DIR) await page.screenshot({ path: `${process.env.E2E_SHOTS_DIR}/dossier-local-${name}.png`, fullPage: true });
};
const MARKER = "phrase-témoin-jamais-envoyée";

const FILES: Record<string, string> = {
  "README.md": "# Plan de demain\n1. Algèbre fictive · exercises · série 3",
  [`${COURSE}/README.md`]: `---\nmatiere: ${COURSE}\ntype: readme\nsemaine: -\nmaj: 2026-12-10\n---\n# ${COURSE}\n${MARKER}\n`,
  [`${COURSE}/notes/avancement.md`]: "# Avancement\n\n## 2026-12-10\n- Fait : série 2\n- Ensuite : série 3, ex. 1\n",
  [`${COURSE}/notes/journal-erreurs.md`]:
    "# Journal\n- 2026-12-09 · série 2, ex. 1 — ✗ det(A+B) = det A + det B · ✓ pas linéaire · ⇒ Le déterminant n'est pas additif (×2)\n",
};

/** Un dossier de cours réel par sa forme : rien ne dit le cours, noms de l'étudiant, 850 images, 60 PDF, 40 notes. */
const OWN = "OrgaMachines";
const OWN_FILES: Record<string, string> = {
  "README.md": "# Mon cours de machines\nCarte du dossier.\n",
  "notes/avancement.md": "# Avancement\n\n## 2026-12-10\n- Fait : 1a\n- Ensuite : 1b, ex. 2\n",
  "notes/faiblesses.md": `# Faiblesses\n\n## Pipeline\n- Oublier la bulle après un chargement (×3)\n- Confondre index et étiquette du cache\n\n${"Un paragraphe de contexte, pour que la note défile. ".repeat(20)}\n\n`
    + Array.from({ length: 40 }, (_, i) => `## Partie ${i + 1}\n\n| Point | État |\n|---|---|\n| Exemple ${i + 1} | à refaire |\n`).join("\n"),
  "notes/A-REVOIR-AVANT-EXAM.md": "# À revoir avant l'examen\n- Exceptions et interruptions\n",
  "notes/ce-qui-tombe.md": "# Ce qui tombe\n- Caches\n",
  "entrainement-asm/README.md": "# Entraînement\n",
  ...Object.fromEntries(Array.from({ length: 34 }, (_, i) => [`notes/cours-${i + 1}.md`, `# Cours ${i + 1}\n${"Du texte de cours. ".repeat(200)}`])),
};
const OWN_PDFS = [
  "series/OrgaMachinesMidterm2024.pdf", "series/Feuille_ISA.pdf", "annales/PartieI/Solutions/Final 2021 solution.pdf",
  "A imprimer/carte de reference.pdf", ...Array.from({ length: 56 }, (_, i) => `cours/2025-2026/${i % 6}. Partie/chapitre-${i}.pdf`),
];

/** Écrit un dossier dans l'OPFS (remplacé s'il existe) ; `images` : autant de .png dans notes/raw/. */
async function writeFolder(page: Page, root: string, files: Record<string, string>, pdfs: string[] = [], images = 0) {
  await page.evaluate(async ({ root, files, pdfs, images, pdf }) => {
    const opfs = await navigator.storage.getDirectory();
    await opfs.removeEntry(root, { recursive: true }).catch(() => {});
    const top = await opfs.getDirectoryHandle(root, { create: true });
    const put = async (path: string, body: BlobPart) => {
      const parts = path.split("/");
      let dir = top;
      for (const p of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(p, { create: true });
      const w = await (await dir.getFileHandle(parts.at(-1)!, { create: true })).createWritable();
      await w.write(body);
      await w.close();
    };
    for (const [p, body] of Object.entries(files)) await put(p, body);
    for (const p of pdfs) await put(p, new Uint8Array(pdf));
    for (let i = 0; i < images; i++) await put(`notes/raw/page-${i}.png`, "x");
  }, { root, files, pdfs, images, pdf: [...minimalPdf()] });
}

/** Le sélecteur natif rend le dossier de l'OPFS nommé dans `window.__pick` (la fenêtre native ne se pilote pas). */
async function fakePicker(page: Page) {
  await page.addInitScript(() => {
    (window as unknown as { showDirectoryPicker: () => Promise<FileSystemDirectoryHandle> }).showDirectoryPicker =
      async () => (await navigator.storage.getDirectory()).getDirectoryHandle((window as unknown as { __pick: string }).__pick);
  });
}
const willPick = (page: Page, name: string) => page.evaluate((n) => { (window as unknown as { __pick: string }).__pick = n; }, name);

async function writeFixture(page: Page) {
  await page.evaluate(async ({ files, pdf, course }) => {
    const opfs = await navigator.storage.getDirectory();
    await opfs.removeEntry("Cortex", { recursive: true }).catch(() => {});
    const root = await opfs.getDirectoryHandle("Cortex", { create: true });
    const put = async (path: string, body: BlobPart) => {
      const parts = path.split("/");
      let dir = root;
      for (const p of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(p, { create: true });
      const w = await (await dir.getFileHandle(parts.at(-1)!, { create: true })).createWritable();
      await w.write(body);
      await w.close();
    };
    for (const [p, body] of Object.entries(files)) await put(p, body);
    await put(`${course}/annales/final-2024.pdf`, new Uint8Array(pdf));
  }, { files: FILES, pdf: [...minimalPdf()], course: COURSE });
}

async function freshCourse(page: Page, courseName = COURSE): Promise<string> {
  // Propriétaire de l'instance : la méthode (donc le dossier matière) lui est ouverte, facturation active ou non.
  await loginPersona(page, "owner");
  const id = await page.evaluate(async (name) => {
    const r = await fetch("/api/courses", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name }) });
    return ((await r.json()) as { course: { id: string } }).course.id;
  }, courseName);
  expect(id).toBeTruthy();
  // Serveur sans le drapeau (preview d'une PR sans CORTEX_LOCAL_FOLDER) : rien à vérifier ici, on le dit.
  const enabled = await page.evaluate(async (c) => {
    const r = await fetch(`/api/notes?course=${encodeURIComponent(c)}`);
    return ((await r.json()) as { method?: { local_folder?: boolean } }).method?.local_folder === true;
  }, id);
  test.skip(!enabled, "CORTEX_LOCAL_FOLDER coupé sur ce serveur");
  return id;
}

test("le dossier de l'ordinateur s'affiche sans que son contenu parte, et un PDF ne part que coché", async ({ page }) => {
  // Le sélecteur natif rend le dossier fictif de l'OPFS.
  await page.addInitScript(() => {
    (window as unknown as { showDirectoryPicker: () => Promise<FileSystemDirectoryHandle> }).showDirectoryPicker =
      async () => (await navigator.storage.getDirectory()).getDirectoryHandle("Cortex");
  });
  const course = await freshCourse(page);
  const bodies: string[] = [];
  page.on("request", (r) => { const b = r.postData(); if (b) bodies.push(b); });

  await page.goto(`/cours/dossier?course=${encodeURIComponent(course)}`);
  await writeFixture(page);
  const read = page.waitForRequest((r) => r.url().includes("/api/notes/local") && r.method() === "POST");
  await page.getByRole("button", { name: "Choisir le dossier de tous mes cours" }).click();

  await expect(page.getByText("Lu en direct sur cet ordinateur · dossier « Cortex »")).toBeVisible();
  await expect(page.getByText(MARKER)).toBeVisible();
  expect(JSON.parse((await read).postData() ?? "{}")).toEqual({ files: 3 });
  const nav = page.getByRole("navigation", { name: "Notes du dossier" });
  await nav.getByRole("button", { name: /Journal d’erreurs/ }).click();
  await expect(page.getByRole("heading", { name: "À retester d’abord" })).toBeVisible();
  await expect(page.getByText("Le déterminant n'est pas additif").first()).toBeVisible();
  await shot(page, "journal");

  // Envoi : rien ne part sans la case cochée.
  const send = page.getByRole("region", { name: "Envoyer des documents à Cortex" });
  await expect(send.getByText("annales/final-2024.pdf")).toBeVisible();
  await expect(send.getByRole("button", { name: "Envoyer", exact: true })).toBeDisabled();
  await send.getByRole("checkbox", { name: "annales/final-2024.pdf" }).check();
  const upload = page.waitForResponse((r) => r.url().includes("/api/sources/add") && r.url().includes("category=past_exam"));
  await send.getByRole("button", { name: "Envoyer 1 fichier" }).click();
  expect((await upload).status()).toBe(200);
  await expect(send.getByText("1 fichier envoyé")).toBeVisible();
  await expect(send.getByText("déjà sur Cortex")).toBeVisible();
  await shot(page, "envoi");

  // Aucune requête n'a porté le contenu d'une note.
  expect(bodies.filter((b) => b.includes(MARKER) || b.includes("pas additif")), "contenu de note envoyé").toEqual([]);

  // Retour sur la page : le dossier gardé est relu sans rien redemander.
  await page.reload();
  await expect(page.getByText("Lu en direct sur cet ordinateur · dossier « Cortex »")).toBeVisible();
  await expect(page.getByText(MARKER)).toBeVisible();

  // Oublier le dossier : retour à la copie de l'assistant (vide ici) et au bouton de connexion.
  await page.getByRole("button", { name: "Oublier ce dossier" }).click();
  await expect(page.getByRole("button", { name: "Choisir le dossier de ce cours" })).toBeVisible();
  await shot(page, "connexion");
  await expect(page.getByText(MARKER)).toHaveCount(0);
});

test("un dossier relié à ce cours s'affiche tel que l'étudiant l'a rangé, suit ses modifications sans clic, et ne passe jamais dans un autre cours", async ({ page }) => {
  await fakePicker(page);
  const suffix = Date.now().toString(36);
  const other = await freshCourse(page, `Optique inventée ${suffix}`);
  const course = await freshCourse(page, `Architecture inventée ${suffix}`);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`/cours/dossier?course=${encodeURIComponent(course)}`);
  await expect(page.getByRole("button", { name: "Choisir le dossier de ce cours" })).toBeVisible();
  await shot(page, "choix");
  await writeFolder(page, OWN, OWN_FILES, OWN_PDFS, 850);
  await willPick(page, OWN);
  const start = Date.now();
  await page.getByRole("button", { name: "Choisir le dossier de ce cours" }).click();
  await expect(page.getByText(`Lu en direct sur cet ordinateur · dossier « ${OWN} »`)).toBeVisible();
  test.info().annotations.push({ type: "première lecture", description: `${Date.now() - start} ms, 850 images, ${OWN_PDFS.length} PDF, ${Object.keys(OWN_FILES).length} notes` });
  await expect(page.getByText("Une partie du dossier n’a pas été lue")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Mon cours de machines" })).toBeVisible();

  // Les fichiers clés sous le nom de l'étudiant : règles classées depuis du texte libre, liste « à revoir » lisible.
  const nav = page.getByRole("navigation", { name: "Notes du dossier" });
  await nav.getByRole("button", { name: /^A-REVOIR-AVANT-EXAM/ }).click();
  await expect(page.getByText("Exceptions et interruptions")).toBeVisible();
  await nav.getByRole("button", { name: /^faiblesses/ }).click();
  const retest = page.getByRole("region", { name: "À retester d’abord" });
  await expect(retest.getByRole("listitem").first()).toContainText("Oublier la bulle après un chargement");
  await expect(nav.getByRole("button", { name: "entrainement-asm/README" })).toBeVisible();
  await shot(page, "tel-quel-1280");

  // En direct : le fichier change sur le disque, la note ouverte se met à jour sans clic, sans perdre sa place.
  await page.evaluate(() => window.scrollTo(0, 600));
  const scrolled = await page.evaluate(() => window.scrollY);
  expect(scrolled).toBeGreaterThan(300);
  await page.evaluate(async ({ own, body }) => {
    const dir = await (await (await navigator.storage.getDirectory()).getDirectoryHandle(own)).getDirectoryHandle("notes");
    const w = await (await dir.getFileHandle("faiblesses.md")).createWritable();
    await w.write(body);
    await w.close();
  }, { own: OWN, body: OWN_FILES["notes/faiblesses.md"].replace("Confondre index et étiquette du cache", "Mélanger la voie et l'ensemble (×5)") });
  await expect(retest.getByRole("listitem").first()).toContainText("Mélanger la voie et l'ensemble");
  expect(await page.evaluate(() => window.scrollY)).toBe(scrolled);
  await expect(nav.getByRole("button", { name: /^faiblesses/ })).toHaveAttribute("aria-current", "true");

  // Tous les PDF, catégorie devinée et modifiable ; le sujet rangé avec les séries est une annale.
  const send = page.getByRole("region", { name: "Envoyer des documents à Cortex" });
  await expect(send.getByRole("combobox", { name: "Catégorie de series/OrgaMachinesMidterm2024.pdf" })).toHaveValue("past_exam");
  await expect(send.getByRole("combobox", { name: "Catégorie de series/Feuille_ISA.pdf" })).toHaveValue("exercises");
  await send.getByRole("combobox", { name: "Catégorie de A imprimer/carte de reference.pdf" }).selectOption("lecture");
  await send.getByRole("checkbox", { name: "A imprimer/carte de reference.pdf" }).check();
  await send.scrollIntoViewIfNeeded();
  await shot(page, "tel-quel-pdf-1280");
  const upload = page.waitForResponse((r) => r.url().includes("/api/sources/add"));
  await send.getByRole("button", { name: "Envoyer 1 fichier" }).click();
  expect(new URL((await upload).url()).searchParams.get("category")).toBe("lecture");

  // L'autre cours n'a rien de ce dossier : ni notes, ni PDF.
  await page.goto(`/cours/dossier?course=${encodeURIComponent(other)}`);
  await expect(page.getByRole("button", { name: "Choisir le dossier de ce cours" })).toBeVisible();
  await expect(page.getByText("Mon cours de machines")).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Envoyer des documents à Cortex" })).toHaveCount(0);

  // La racine commune se remplace sans relier quoi que ce soit à ce cours : le bouton qui la change est toujours là.
  // Une racine commune sans dossier à son nom : rien n'est montré tant que l'étudiant n'a pas relié le bon.
  await writeFolder(page, "Tous", {
    "optique-perso/notes/avancement.md": "## 2026-12-11\n- Ensuite : lentilles\n", "optique-perso/README.md": "# Lentilles et miroirs\n",
    "chimie/README.md": "# Molécules\n",
  });
  await willPick(page, "Tous");
  await page.getByRole("button", { name: "Choisir le dossier de tous mes cours" }).click();
  await expect(page.getByText("Aucun de ses dossiers ne porte le code ou le nom de ce cours.")).toBeVisible();
  await expect(page.getByText("Lentilles et miroirs")).toHaveCount(0);
  await shot(page, "relier-1280");
  await page.getByRole("button", { name: "Changer le dossier de tous mes cours" }).click();
  await expect(page.getByRole("button", { name: "Changer le dossier de tous mes cours" })).toBeVisible();
  await expect(page.getByText("Aucun de ses dossiers ne porte le code ou le nom de ce cours.")).toBeVisible();
  await page.getByRole("button", { name: "Relier « optique-perso »" }).click();
  await expect(page.getByRole("button", { name: "Changer le dossier de tous mes cours" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Lentilles et miroirs" })).toBeVisible();
  await expect(page.getByText("Molécules")).toHaveCount(0);

  // Le premier cours garde son propre dossier, même avec une racine commune ; le semestre compte les deux.
  await page.goto(`/cours/dossier?course=${encodeURIComponent(course)}`);
  await expect(page.getByText(`dossier « ${OWN} »`)).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("region", { name: "Envoyer des documents à Cortex" })).toBeVisible();
  await expectNoHorizontalScroll(page);
  await shot(page, "tel-quel-390");
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/semestre");
  const semester = page.getByRole("region", { name: "Depuis ton dossier" });
  await expect(semester.getByText("Ensuite : 1b, ex. 2")).toBeVisible();
  await expect(semester.getByText("Ensuite : lentilles")).toHaveCount(1);
  await expect(semester.getByText(/chimie/)).toHaveCount(1);
  await shot(page, "semestre-1280");
});

test("sans File System Access (Safari, Firefox) : la page le dit et garde la copie de l'assistant, sans erreur", async ({ page }) => {
  await page.addInitScript(() => { Object.defineProperty(window, "showDirectoryPicker", { value: undefined, configurable: true }); });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const course = await freshCourse(page);
  await page.goto(`/cours/dossier?course=${encodeURIComponent(course)}`);
  await expect(page.getByText(/ouvre Cortex dans Chrome ou Edge sur ordinateur/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Choisir le dossier de ce cours" })).toHaveCount(0);
  // Aucune note synchronisée : l'écran habituel (connecter l'assistant), inchangé.
  await expect(page.getByRole("heading", { name: "Aucune note synchronisée pour ce cours" })).toBeVisible();
  await shot(page, "sans-fsa");
  expect(errors).toEqual([]);
});
