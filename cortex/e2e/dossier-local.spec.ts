import { expect, test, type Page } from "@playwright/test";
import { loginPersona } from "./helpers";
import { minimalPdf } from "./i18n-helpers";

/**
 * LE DOSSIER DE L'ORDINATEUR LU PAR L'APP (local-first, docs/LOCAL-FIRST.md) — un dossier `Cortex/` fictif est
 * écrit dans le système de fichiers privé de Chromium (OPFS : de vrais handles File System Access, gardables dans
 * IndexedDB), et `showDirectoryPicker` est simulé pour le rendre (la fenêtre native ne se pilote pas). Aucune
 * donnée réelle de cours.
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

async function freshCourse(page: Page): Promise<string> {
  // Propriétaire de l'instance : la méthode (donc le dossier matière) lui est ouverte, facturation active ou non.
  await loginPersona(page, "owner");
  const id = await page.evaluate(async (name) => {
    const r = await fetch("/api/courses", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name }) });
    return ((await r.json()) as { course: { id: string } }).course.id;
  }, COURSE);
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
  await page.getByRole("button", { name: "Choisir mon dossier Cortex" }).click();

  await expect(page.getByText("Lu sur cet ordinateur · dossier « Cortex »")).toBeVisible();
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
  await expect(page.getByText("Lu sur cet ordinateur · dossier « Cortex »")).toBeVisible();
  await expect(page.getByText(MARKER)).toBeVisible();

  // Oublier le dossier : retour à la copie de l'assistant (vide ici) et au bouton de connexion.
  await page.getByRole("button", { name: "Oublier ce dossier" }).click();
  await expect(page.getByRole("button", { name: "Choisir mon dossier Cortex" })).toBeVisible();
  await shot(page, "connexion");
  await expect(page.getByText(MARKER)).toHaveCount(0);
});

test("sans File System Access (Safari, Firefox) : la page le dit et garde la copie de l'assistant, sans erreur", async ({ page }) => {
  await page.addInitScript(() => { Object.defineProperty(window, "showDirectoryPicker", { value: undefined, configurable: true }); });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const course = await freshCourse(page);
  await page.goto(`/cours/dossier?course=${encodeURIComponent(course)}`);
  await expect(page.getByText(/ouvre Cortex dans Chrome ou Edge sur ordinateur/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Choisir mon dossier Cortex" })).toHaveCount(0);
  // Aucune note synchronisée : l'écran habituel (connecter l'assistant), inchangé.
  await expect(page.getByRole("heading", { name: "Aucune note synchronisée pour ce cours" })).toBeVisible();
  await shot(page, "sans-fsa");
  expect(errors).toEqual([]);
});
