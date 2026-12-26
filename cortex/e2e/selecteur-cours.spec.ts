import { expect, test, type Locator, type Page } from "@playwright/test";
import { APP_TIME_ZONE } from "../lib/i18n/messages";
import { expectNoHorizontalScroll, loginPersona } from "./helpers";

/**
 * CHANGER DE COURS — la liste permanente de la barre latérale (ordinateur), la feuille du bas (iPhone) et la page
 * Mes cours. Verrouillé : choisir écrit `?course=` (rechargement et lien partagé gardent le cours), seule la liste
 * défile, archiver se fait d'un geste et s'annule, un archivé se réactive sur place, tout marche au clavier.
 * Cours fictifs, un compte neuf par test.
 */
// Date de calendrier à Zurich, comme `daysToFinal` : en UTC, entre minuit et 1 h, « dans 12 j » devenait « 11 j ».
const zurichDay = new Intl.DateTimeFormat("en-CA", { timeZone: APP_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" });
const day = (n: number) => zurichDay.format(new Date(Date.now() + n * 86_400_000));

const COURSES = [
  { name: "Chimie des couleurs", code: "CH-110" },
  { name: "Systèmes imaginaires", code: "CS-901", examDate: day(40) },
  { name: "Méthodes numériques pour l'image et la vision", code: "CS-902", examDate: day(12) },
  { name: "Algèbre des nuages", code: "MA-903", examDate: day(25) },
  { name: "Histoire des cartes", code: "HU-904", examDate: day(60) },
  { name: "Physique des vagues", code: "PH-905", examDate: day(33) },
  { name: "Probabilités du quotidien", code: "MA-906", examDate: day(18) },
  { name: "Réseaux de papier", code: "CO-907", examDate: day(50) },
  { name: "Botanique urbaine", code: "BI-908" },
  { name: "Optique du matin", code: "PH-909", examDate: day(70) },
];
const FIRST = "Méthodes numériques pour l'image et la vision";

/** Compte neuf avec ces cours ; rend les identifiants par nom. */
async function account(page: Page, courses: readonly { name: string; code: string; examDate?: string }[]): Promise<Record<string, string>> {
  await loginPersona(page, `selecteur-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`);
  return page.evaluate(async (list) => {
    const ids: Record<string, string> = {};
    for (const body of list) {
      const r = await fetch("/api/courses", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      if (!r.ok) throw new Error(`création refusée (${r.status}) : ${await r.text()}`);
      ids[body.name] = ((await r.json()) as { course: { id: string } }).course.id;
    }
    return ids;
  }, courses as { name: string; code: string; examDate?: string }[]);
}

const option = (root: Locator, name: string) => root.getByRole("option", { name: new RegExp(name) });
const courseParam = (page: Page) => new URL(page.url()).searchParams.get("course");

test.describe("ordinateur", () => {
  test("choisir dans la barre écrit l'adresse, archiver s'annule, réactiver ramène le cours", async ({ page }) => {
    const ids = await account(page, COURSES);
    await page.goto(`/examens?course=${ids["Chimie des couleurs"]}`);
    const rail = page.getByRole("complementary");
    const list = rail.getByRole("listbox", { name: "Mes cours" });

    // Ordre : prochain final d'abord, sans date à la fin par nom.
    await expect(list.getByRole("option")).toHaveCount(10);
    const names = await list.getByRole("option").allInnerTexts();
    expect(names[0]).toContain(FIRST);
    expect(names[0]).toContain("CS-902 · final dans 12 j");
    expect(names[8]).toContain("Botanique urbaine");
    expect(names[9]).toContain("Chimie des couleurs");

    // Le cours ouvert (dernier de la liste) est visible sans défiler, et seule la liste défile.
    await expect(option(list, "Chimie des couleurs")).toHaveAttribute("aria-selected", "true");
    await expect(option(list, "Chimie des couleurs")).toBeInViewport({ ratio: 0.9 });
    const nav = rail.getByRole("navigation", { name: "Navigation principale" });
    const before = await nav.boundingBox();
    await option(list, "Chimie des couleurs").hover();
    await page.mouse.wheel(0, -2000);
    await expect(option(list, FIRST)).toBeInViewport({ ratio: 0.9 });
    expect(await nav.boundingBox()).toEqual(before);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);

    // Choisir : l'adresse porte le cours, un rechargement le garde.
    await option(list, "Algèbre des nuages").click();
    await expect.poll(() => courseParam(page)).toBe(ids["Algèbre des nuages"]);
    await page.reload();
    await expect(option(list, "Algèbre des nuages")).toHaveAttribute("aria-selected", "true");

    // Filtre.
    await rail.getByRole("searchbox", { name: "Filtrer mes cours" }).fill("ma906");
    await expect(list.getByRole("option")).toHaveCount(1);
    await rail.getByRole("searchbox", { name: "Filtrer mes cours" }).fill("");

    // Archiver le cours ouvert : le prochain final prend sa place ; Annuler le ramène, ouvert.
    await option(list, "Algèbre des nuages").hover();
    await rail.getByRole("button", { name: "Archiver Algèbre des nuages" }).click();
    await expect(option(list, "Algèbre des nuages")).toHaveCount(0);
    await expect(option(list, FIRST)).toHaveAttribute("aria-selected", "true");
    await expect.poll(() => courseParam(page)).toBe(ids[FIRST]);
    await page.getByRole("button", { name: "Annuler" }).click();
    await expect(option(list, "Algèbre des nuages")).toHaveAttribute("aria-selected", "true");

    // Archiver un autre cours, le retrouver dans Archivés, le réactiver : le cours ouvert ne bouge pas.
    await option(list, "Probabilités du quotidien").hover();
    await rail.getByRole("button", { name: "Archiver Probabilités du quotidien" }).click();
    const archived = rail.getByRole("button", { name: "Archivés (1)" });
    await archived.click();
    await expect(archived).toHaveAttribute("aria-expanded", "true");
    await rail.getByRole("button", { name: "Réactiver Probabilités du quotidien" }).click();
    await expect(option(list, "Probabilités du quotidien")).toHaveCount(1);
    await expect(archived).toHaveCount(0);
    await expect(option(list, "Algèbre des nuages")).toHaveAttribute("aria-selected", "true");
  });

  test("clavier : les flèches parcourent sans changer de cours, Entrée choisit, Échap revient au cours ouvert", async ({ page }) => {
    const ids = await account(page, COURSES.slice(1, 5));
    await page.goto(`/examens?course=${ids[FIRST]}`);
    const list = page.getByRole("complementary").getByRole("listbox", { name: "Mes cours" });
    await option(list, FIRST).focus();
    await page.keyboard.press("ArrowDown");
    await expect(option(list, "Algèbre des nuages")).toBeFocused();
    await expect(option(list, FIRST)).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Escape");
    await expect(option(list, FIRST)).toBeFocused();
    await page.keyboard.press("End");
    await expect(option(list, "Histoire des cartes")).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Enter");
    await expect(option(list, "Systèmes imaginaires")).toHaveAttribute("aria-selected", "true");
    await expect.poll(() => courseParam(page)).toBe(ids["Systèmes imaginaires"]);
    // La touche Tab mène à l'action de la ligne : tout se fait sans souris.
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Archiver Systèmes imaginaires" })).toBeFocused();
  });

  test("un seul cours : son nom, sans liste ni choix promis", async ({ page }) => {
    await account(page, COURSES.slice(1, 2));
    await page.goto("/examens");
    const rail = page.getByRole("complementary");
    await expect(rail.getByText("Systèmes imaginaires")).toBeVisible();
    await expect(rail.getByRole("listbox")).toHaveCount(0);
    await expect(rail.getByRole("link", { name: "Ajouter un cours" })).toBeVisible();
  });

  test("Mes cours : la ligne ouvre le cours, « En cours » le marque, le menu archive et l'on réactive", async ({ page }) => {
    const ids = await account(page, COURSES.slice(1, 5));
    await page.goto(`/cours?course=${ids[FIRST]}`);
    const main = page.getByRole("main");
    const row = (name: string) => main.getByRole("listitem").filter({ hasText: name });
    await expect(row(FIRST).getByText("En cours")).toBeVisible();
    await expect(main.getByText(ids["Histoire des cartes"], { exact: false })).toHaveCount(0); // plus de slug

    await row("Histoire des cartes").getByRole("button", { name: "Actions pour Histoire des cartes" }).click();
    await page.getByRole("menuitem", { name: "Archiver" }).click();
    await expect(main.getByRole("link", { name: "Histoire des cartes" })).toHaveCount(0);
    await main.getByText("Archivés (1)").click();
    await main.getByRole("button", { name: "Réactiver Histoire des cartes" }).click();

    await main.getByRole("link", { name: "Histoire des cartes" }).click();
    await expect(page).toHaveURL(new RegExp(`/tableau-de-bord\\?course=${ids["Histoire des cartes"]}$`));
    await expect(option(page.getByRole("complementary"), "Histoire des cartes")).toHaveAttribute("aria-selected", "true");
  });
});

test.describe("iPhone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("le nom du cours ouvre la feuille ; choisir la ferme ; archiver et réactiver s'y font", async ({ page }) => {
    const ids = await account(page, COURSES);
    await page.goto(`/examens?course=${ids[FIRST]}`);
    const trigger = page.getByRole("button", { name: /changer de cours/ });
    await expect(trigger).toContainText(FIRST);
    await trigger.tap();
    const sheet = page.getByRole("dialog", { name: "Changer de cours" });
    const list = sheet.getByRole("listbox", { name: "Mes cours" });
    await expect(option(list, FIRST)).toBeFocused();

    // Cibles tactiles ≥ 44 px, y compris l'action d'archivage, visible sans survol.
    for (const target of [option(list, FIRST), sheet.getByRole("button", { name: `Archiver ${FIRST}` }), sheet.getByRole("button", { name: "Fermer", exact: true }), sheet.getByRole("link", { name: "Ajouter un cours" }), trigger]) {
      const box = (await target.boundingBox())!;
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
    }
    await expectNoHorizontalScroll(page);

    await sheet.getByRole("button", { name: "Archiver Algèbre des nuages" }).tap();
    await expect(option(list, "Algèbre des nuages")).toHaveCount(0);
    await sheet.getByRole("button", { name: "Annuler" }).tap(); // le message est dans la feuille, donc atteignable
    await expect(option(list, "Algèbre des nuages")).toHaveCount(1);

    await sheet.getByRole("button", { name: "Archiver Algèbre des nuages" }).tap();
    await sheet.getByRole("button", { name: "Archivés (1)" }).tap();
    await sheet.getByRole("button", { name: "Réactiver Algèbre des nuages" }).tap();
    await option(list, "Algèbre des nuages").tap();
    await expect(sheet).toBeHidden();
    await expect(trigger).toContainText("Algèbre des nuages");
    await expect.poll(() => courseParam(page)).toBe(ids["Algèbre des nuages"]);

    // Échap ferme la feuille et rend le focus au bouton.
    await trigger.tap();
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    await expect(trigger).toBeFocused();
  });
});
