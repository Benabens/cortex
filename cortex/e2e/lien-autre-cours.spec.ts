import { test, expect, type Page } from "@playwright/test";
import { loginPersona } from "./helpers";

/**
 * LIEN VERS UN AUTRE COURS — un lien interne qui porte `?course=` (pastille, notification de fin,
 * dossier d'une matière) ouvre CE cours : le cours affiché, le contenu et les requêtes le suivent.
 * Avant le 14/12/2026, seule l'adresse changeait. Aucune génération : le job est servi par interception.
 */

/** Un cours avec une annale à son nom : le contenu de Sources dit quel cours est affiché. */
async function newCourse(page: Page, code: string): Promise<string> {
  const created = await page.request.post("/api/courses", {
    data: { name: `Cours ${code}`, code, examFormat: { kind: "exercises", questionCount: 4, durationMin: 180, language: null } },
  });
  expect(created.status()).toBe(201);
  const id = ((await created.json()) as { course: { id: string } }).course.id;
  const added = await page.request.post(`/api/sources/add?course=${encodeURIComponent(id)}&category=past_exam`, {
    multipart: { file: { name: `annale-${code}.txt`, mimeType: "text/plain", buffer: Buffer.from(`Annale ${code}. Exercice 1 (10 points) : ondes amorties.`) } },
  });
  expect(added.status()).toBe(200);
  return id;
}

/** La pastille suit la préparation de `course`. */
async function serveRunningJob(page: Page, course: string) {
  await page.route("**/api/jobs/running", (route) => route.fulfill({
    json: {
      jobs: [{
        id: 9401, type: "prepare", status: "running", progress: 45, target: null, course, courseLabel: "Cours AUT-202",
        currentStep: "Lecture des annales", stepInfo: null, eta: null, etaRange: null, etaLate: false,
        createdAt: new Date().toISOString().slice(0, 19).replace("T", " "), charged: true,
      }],
    },
  }));
}

/** Compte connecté, avec deux cours ; une génération tourne dans `other`. */
async function accountWithTwoCourses(page: Page, persona = `lien-cours-${Date.now()}`): Promise<{ here: string; other: string }> {
  await loginPersona(page, persona);
  const other = await newCourse(page, "AUT-202");
  const here = await newCourse(page, "ICI-101");
  await serveRunningJob(page, other);
  return { here, other };
}

/** Les requêtes d'API envoyées pour `course` à partir de maintenant. */
function requestsFor(page: Page, course: string): string[] {
  const urls: string[] = [];
  page.on("request", (r) => { if (r.url().includes("/api/") && r.url().includes(`course=${course}`)) urls.push(r.url()); });
  return urls;
}

/*
 * `test.fixme` ci-dessous : comportements de la refonte v1 (marques d'historique par entrée, cours gardé par onglet,
 * liste relue quand un lien vise un cours créé ailleurs, aucune requête pour le cours quitté) que le CourseProvider de
 * main (#93 : `?course=` suivi par CourseFromUrl, choix mémorisé pour le navigateur) ne porte pas. La fusion garde le
 * comportement de main ; ces scénarios restent écrits pour la PR qui les reportera.
 */
type Code = "ICI-101" | "AUT-202" | "NEU-303";
const pill = (page: Page) => page.getByRole("link", { name: /Ouvrir le suivi/ });
/** Le bouton du cours ouvert, en haut de la barre latérale (ordinateur) : il ouvre le panneau des cours. */
const courseButton = (page: Page) => page.getByRole("complementary").getByRole("button", { name: /changer de cours/ });

/** Le cours affiché : le nom porté par le bouton de la barre. */
async function expectCourse(page: Page, code: Code) {
  await expect(courseButton(page)).toContainText(`Cours ${code}`);
}

/** Choisir un cours dans le panneau de la barre. */
async function pickCourse(page: Page, code: Code) {
  await courseButton(page).click();
  await page.getByRole("listbox", { name: "Mes cours" }).getByRole("option", { name: new RegExp(`Cours ${code}`) }).click();
}

/** Sources du cours `code` : la liste ET le contenu. */
async function expectSourcesOf(page: Page, _id: string, code: Code) {
  await expectCourse(page, code);
  const main = page.getByRole("main");
  // Le nom affiché est lisible (« Annale ICI-101 ») ; le fichier reste nommé dans le lien qui l'ouvre.
  await expect(main.getByRole("link", { name: `Voir annale-${code} (nouvel onglet)` })).toBeVisible();
  for (const absent of ["ICI-101", "AUT-202", "NEU-303"].filter((c) => c !== code)) await expect(main.getByRole("link", { name: `Voir annale-${absent} (nouvel onglet)` })).toHaveCount(0);
}

test("pastille d'un autre cours : le cours affiché et le contenu sont ceux du lien, sans requête pour l'ancien", async ({ page }) => {
  const { here, other } = await accountWithTwoCourses(page);
  await page.goto(`/sources?course=${here}`);
  await expectSourcesOf(page, here, "ICI-101");

  const stale = requestsFor(page, here);
  await pill(page).click();
  await expect(page).toHaveURL(new RegExp(`/sources\\?course=${other}`));
  await expectSourcesOf(page, other, "AUT-202");
  await page.waitForLoadState("networkidle");
  expect(stale, "requêtes parties avec l'ancien cours après le clic").toEqual([]);
});

test("notification de fin d'un autre cours : « Ouvrir » mène au cours de la génération", async ({ page }) => {
  const { here, other } = await accountWithTwoCourses(page);
  await page.goto(`/examens?course=${here}`);
  await expect(pill(page)).toBeVisible();
  // La génération sort de la liste, finie : le tour suivant du suivi la relit et l'annonce.
  await page.route(`**/api/jobs/9401?course=${other}`, (route) => route.fulfill({ json: { status: "done", resultPath: null, error: null } }));
  await page.route("**/api/jobs/running", (route) => route.fulfill({ json: { jobs: [] } }));
  await page.getByRole("link", { name: "Ouvrir", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/sources\\?course=${other}`));
  await expectSourcesOf(page, other, "AUT-202");
});

test.fixme("Précédent et Suivant : chaque page revient avec le cours qu'elle montrait, même sans cours dans l'adresse", async ({ page }) => {
  const { here, other } = await accountWithTwoCourses(page);
  await page.goto(`/sources?course=${here}`);
  await expectSourcesOf(page, here, "ICI-101");
  await page.getByRole("navigation").getByRole("link", { name: "Examens", exact: true }).click();
  await expect(page).toHaveURL(/\/examens$/);
  await pill(page).click();
  await expectSourcesOf(page, other, "AUT-202");

  const stale = requestsFor(page, other);
  await page.goBack();
  await expect(page).toHaveURL(/\/examens$/);
  await expectCourse(page, "ICI-101");
  await page.waitForLoadState("networkidle");
  expect(stale, "requêtes parties avec le cours quitté").toEqual([]);
  await page.goBack();
  await expectSourcesOf(page, here, "ICI-101");
  await page.goForward();
  await page.goForward();
  await expect(page).toHaveURL(new RegExp(`/sources\\?course=${other}`));
  await expectSourcesOf(page, other, "AUT-202");
});

test("liste des cours après ce clic : elle l'emporte sur l'adresse, tient au rechargement et au retour, et le lien marche encore", async ({ page }) => {
  const { here, other } = await accountWithTwoCourses(page);
  await page.goto(`/examens?course=${here}`);
  await pill(page).click();
  await expectSourcesOf(page, other, "AUT-202");

  await pickCourse(page, "ICI-101");
  await expectSourcesOf(page, here, "ICI-101");
  await page.reload();
  await expectSourcesOf(page, here, "ICI-101");
  await pill(page).click();
  await expectSourcesOf(page, other, "AUT-202");

  // Un choix dans la liste n'est pas défait par Précédent sur une page sans cours dans l'adresse.
  const menu = page.getByRole("navigation");
  await menu.getByRole("link", { name: "Examens", exact: true }).click();
  await expect(page).toHaveURL(/\/examens$/);
  await expectCourse(page, "AUT-202");
  await menu.getByRole("link", { name: "Sources", exact: true }).click();
  await expect(page).toHaveURL(/\/sources$/);
  await pickCourse(page, "ICI-101");
  await page.goBack();
  await expect(page).toHaveURL(/\/examens$/);
  await expectCourse(page, "ICI-101");
});

test.fixme("téléphone : un choix dans la feuille des cours, détail ouvert, tient au retour à la liste", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { here, other } = await accountWithTwoCourses(page);
  // Un programme par cours, servi par interception : un vrai demanderait une analyse.
  await page.route("**/api/program?**", (route) => {
    const code = new URL(route.request().url()).searchParams.get("course") === here ? "ICI-101" : "AUT-202";
    return route.fulfill({
      json: {
        topics: [{
          id: 1, label: `Notion ${code}`, method: null, exoType: null, trap: null, category: `Thème ${code}`, archetype: null, examWeight: 1,
          examCount: 1, source: null, description: null, mastery: null, attempts: 0, status: "new", occurrences_all: [],
        }],
        chapters: [], planOk: false, stats: {},
      },
    });
  });
  await page.goto(`/programme?course=${here}`);
  await page.getByRole("button", { name: /Thème ICI-101/ }).click();
  const back = page.getByRole("button", { name: "Tous les thèmes" });
  await expect(back).toBeVisible();

  // Téléphone : le nom du cours, en haut de la page, ouvre la feuille des cours ; un choix la ferme.
  await page.getByRole("button", { name: /changer de cours/ }).click();
  await page.getByRole("dialog", { name: "Changer de cours" }).getByRole("option", { name: /Cours AUT-202/ }).click();
  await expect(page.getByRole("button", { name: /Thème AUT-202/ })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/programme\\?course=${other}`));
  await expect(page.getByRole("button", { name: /Thème AUT-202/ })).toBeVisible();
  await expect(page.getByRole("main").getByText("ICI-101")).toHaveCount(0);
});

test.fixme("rechargement : l'onglet garde son cours, et Précédent ramène encore celui de la page d'avant", async ({ page, context }) => {
  const { here, other } = await accountWithTwoCourses(page);
  await page.goto(`/sources?course=${here}`);
  await expectSourcesOf(page, here, "ICI-101");
  await page.getByRole("navigation").getByRole("link", { name: "Examens", exact: true }).click();
  await expect(page).toHaveURL(/\/examens$/);

  // Un autre onglet ouvre l'autre cours, qui devient le dernier ouvert du navigateur.
  const tab = await context.newPage();
  await tab.goto(`/sources?course=${other}`);
  await expectSourcesOf(tab, other, "AUT-202");
  await page.reload();
  await expectCourse(page, "ICI-101");

  await pill(page).click();
  await expectSourcesOf(page, other, "AUT-202");
  await page.reload();
  await expectSourcesOf(page, other, "AUT-202");
  await page.goBack();
  await expect(page).toHaveURL(/\/examens$/);
  await expectCourse(page, "ICI-101");
});

test.fixme("cours créé ailleurs depuis le chargement : le lien l'ouvre, sans requête pour l'ancien", async ({ page }) => {
  const { here } = await accountWithTwoCourses(page);
  await page.goto(`/sources?course=${here}`);
  await expectSourcesOf(page, here, "ICI-101");
  const added = await newCourse(page, "NEU-303"); // par l'API, comme le ferait l'assistant : la page ne le sait pas
  await serveRunningJob(page, added);
  await expect(pill(page)).toHaveAttribute("href", new RegExp(`course=${added}`), { timeout: 30_000 });
  const stale = requestsFor(page, here);
  await pill(page).click();
  await expectSourcesOf(page, added, "NEU-303");
  await page.waitForLoadState("networkidle");
  expect(stale, "requêtes parties avec l'ancien cours après le clic").toEqual([]);
});

test("nouvel onglet : il ouvre l'autre cours, l'onglet d'origine garde le sien", async ({ page, context }) => {
  const { here, other } = await accountWithTwoCourses(page);
  await page.goto(`/sources?course=${here}`);
  await expectSourcesOf(page, here, "ICI-101");
  const opened = context.waitForEvent("page");
  await pill(page).click({ modifiers: ["ControlOrMeta"] });
  const tab = await opened;
  await expectSourcesOf(tab, other, "AUT-202");
  await expect(page).toHaveURL(new RegExp(`course=${here}`));
  await expectSourcesOf(page, here, "ICI-101");
});

test("cours absent du compte : le lien est suivi, le cours affiché ne change pas", async ({ page }) => {
  const { here } = await accountWithTwoCourses(page);
  await serveRunningJob(page, "cours-inconnu");
  await page.goto(`/examens?course=${here}`);
  const refused = requestsFor(page, "cours-inconnu");
  await pill(page).click();
  await expect(page).toHaveURL(/\/sources\?course=cours-inconnu/);
  await expectSourcesOf(page, here, "ICI-101");
  expect(refused).toEqual([]);
});

test.fixme("dossier d'une autre matière, ouvert depuis le semestre : les notes demandées sont les siennes", async ({ page }) => {
  // Le semestre et les dossiers sont réservés aux comptes Pro : le propriétaire y a accès.
  const { here, other } = await accountWithTwoCourses(page, "owner");
  const folder = page.getByRole("main").locator(`a[href="/cours/dossier?course=${other}"]`).first();
  // Page rendue par le serveur, qui relit son catalogue de cours à intervalle : les deux cours viennent de naître.
  await expect(async () => {
    await page.goto(`/semestre?course=${here}`);
    await expect(folder).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 30_000 });
  await expectCourse(page, "ICI-101");
  const notes: string[] = [];
  page.on("request", (r) => { const u = new URL(r.url()); if (u.pathname === "/api/notes") notes.push(u.searchParams.get("course") ?? ""); });
  await folder.click();
  await expect(page).toHaveURL(new RegExp(`/cours/dossier\\?course=${other}`));
  await expectCourse(page, "AUT-202");
  await expect.poll(() => notes.length).toBeGreaterThan(0);
  expect([...new Set(notes)]).toEqual([other]);
});
