import { expect, test, type Locator, type Page } from "@playwright/test";
import { APP_TIME_ZONE } from "../lib/i18n/messages";
import { expectNoHorizontalScroll, loginPersona } from "./helpers";

/**
 * CHANGER DE COURS — le bouton du cours ouvert et son panneau de verre (barre latérale, ordinateur), la feuille du
 * bas (iPhone) et la page Mes cours. Verrouillé : choisir écrit `?course=` (rechargement et lien partagé gardent le
 * cours), le panneau défile seul, archiver se fait d'un geste et s'annule, un archivé se réactive sur place, tout
 * marche au clavier, un clic en plein mouvement repart sans attendre.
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
/** Ordinateur : le bouton du cours ouvert, en haut de la barre latérale, et la liste de son panneau de verre. */
const railButton = (page: Page) => page.getByRole("complementary").getByRole("button", { name: /changer de cours/ });
const panelList = (page: Page) => page.getByRole("listbox", { name: "Mes cours" });
const courseParam = (page: Page) => new URL(page.url()).searchParams.get("course");

test.describe("ordinateur", { tag: "@webkit" }, () => {
  test("le bouton ouvre le panneau ; choisir écrit l'adresse, archiver s'annule, réactiver ramène le cours", async ({ page }) => {
    const ids = await account(page, COURSES);
    await page.goto(`/examens?course=${ids["Chimie des couleurs"]}`);
    const button = railButton(page);
    await expect(button).toContainText("Chimie des couleurs");
    await expect(button).toHaveAttribute("aria-expanded", "false");
    await expect(panelList(page)).toHaveCount(0);

    await button.click();
    await expect(button).toHaveAttribute("aria-expanded", "true");
    const list = panelList(page);
    // Ordre : prochain final d'abord, sans date à la fin par nom.
    await expect(list.getByRole("option")).toHaveCount(10);
    const names = await list.getByRole("option").allInnerTexts();
    expect(names[0]).toContain(FIRST);
    expect(names[0]).toContain("CS-902 · final dans 12 j");
    expect(names[8]).toContain("Botanique urbaine");
    expect(names[9]).toContain("Chimie des couleurs");
    await expect(option(list, "Chimie des couleurs")).toHaveAttribute("aria-selected", "true");

    // Choisir : le panneau se ferme, le bouton porte le cours, l'adresse aussi, un rechargement le garde.
    await option(list, "Algèbre des nuages").click();
    await expect(button).toHaveAttribute("aria-expanded", "false");
    await expect(button).toContainText("Algèbre des nuages");
    await expect(button).toBeFocused();
    await expect.poll(() => courseParam(page)).toBe(ids["Algèbre des nuages"]);
    await page.reload();
    await expect(button).toContainText("Algèbre des nuages");

    // Filtre (dès 8 cours).
    await button.click();
    await page.getByRole("searchbox", { name: "Filtrer mes cours" }).fill("ma906");
    await expect(list.getByRole("option")).toHaveCount(1);
    await page.getByRole("searchbox", { name: "Filtrer mes cours" }).fill("");
    await expect(list.getByRole("option")).toHaveCount(10);

    // Archiver le cours ouvert : le prochain final prend sa place, le panneau reste ouvert ; Annuler le ramène.
    await option(list, "Algèbre des nuages").hover();
    await page.getByRole("button", { name: "Archiver Algèbre des nuages" }).click();
    await expect(option(list, "Algèbre des nuages")).toHaveCount(0);
    await expect(option(list, FIRST)).toHaveAttribute("aria-selected", "true");
    await expect(button).toContainText(FIRST);
    await expect.poll(() => courseParam(page)).toBe(ids[FIRST]);
    await page.getByRole("button", { name: "Annuler" }).click();
    await expect(option(list, "Algèbre des nuages")).toHaveAttribute("aria-selected", "true");
    await expect(button).toHaveAttribute("aria-expanded", "true");

    // Archiver un autre cours, le retrouver dans Archivés, le réactiver : le cours ouvert ne bouge pas.
    await option(list, "Probabilités du quotidien").hover();
    await page.getByRole("button", { name: "Archiver Probabilités du quotidien" }).click();
    const archived = page.getByRole("button", { name: "Archivés (1)" });
    await archived.click();
    await expect(archived).toHaveAttribute("aria-expanded", "true");
    await page.getByRole("button", { name: "Réactiver Probabilités du quotidien" }).click();
    await expect(option(list, "Probabilités du quotidien")).toHaveCount(1);
    await expect(archived).toHaveCount(0);
    await expect(option(list, "Algèbre des nuages")).toHaveAttribute("aria-selected", "true");

    // Clic dehors : le panneau se ferme.
    await page.getByRole("main").click({ position: { x: 700, y: 400 } });
    await expect(button).toHaveAttribute("aria-expanded", "false");
    await expect(list).toHaveCount(0);
  });

  test("clavier : Entrée ouvre sur le cours ouvert, flèches, Début, Fin, Entrée choisit, Échap ferme et rend le focus", async ({ page }) => {
    const ids = await account(page, COURSES.slice(1, 5));
    await page.goto(`/examens?course=${ids[FIRST]}`);
    const button = railButton(page);
    await button.focus();
    await page.keyboard.press("Enter");
    const list = panelList(page);
    await expect(option(list, FIRST)).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(option(list, "Algèbre des nuages")).toBeFocused();
    await expect(option(list, FIRST)).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Home");
    await expect(option(list, FIRST)).toBeFocused();
    await page.keyboard.press("End");
    await expect(option(list, "Histoire des cartes")).toBeFocused();
    // Un seul arrêt de tabulation dans la liste : Tab mène à l'action de la ligne atteinte.
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Archiver Histoire des cartes" })).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(option(list, "Histoire des cartes")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(button).toHaveAttribute("aria-expanded", "false");
    await expect(button).toBeFocused();
    await expect(button).toContainText(FIRST);

    await page.keyboard.press("Enter");
    await expect(option(list, FIRST)).toBeFocused();
    await page.keyboard.press("End");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Enter");
    await expect(button).toBeFocused();
    await expect(button).toContainText("Systèmes imaginaires");
    await expect.poll(() => courseParam(page)).toBe(ids["Systèmes imaginaires"]);
  });

  test("clic pendant l'ouverture : il referme sans attendre ; un troisième clic rouvre un panneau utilisable", async ({ page }) => {
    await account(page, COURSES.slice(1, 8));
    await page.goto("/examens");
    const button = railButton(page);
    await button.click();
    await button.click({ delay: 0 });
    await expect(button).toHaveAttribute("aria-expanded", "false");
    await expect(panelList(page)).toHaveCount(0);
    await button.click();
    await expect(button).toHaveAttribute("aria-expanded", "true");
    // Choisir tout de suite, sans attendre la fin du mouvement.
    await option(panelList(page), "Probabilités du quotidien").click();
    await expect(button).toContainText("Probabilités du quotidien");
  });

  test("clic à la main (bouton enfoncé au moment d'ouvrir) : le panneau reste aligné sur le bouton", async ({ page }) => {
    await account(page, COURSES.slice(1, 8));
    await page.goto("/examens");
    const button = railButton(page);
    // Un vrai clic dure ~100 ms : le bouton est alors rétréci par son enfoncement.
    await button.click({ delay: 160 });
    await expect(button).toHaveAttribute("aria-expanded", "true");
    const gap = () => page.evaluate(() => {
      const b = document.querySelector('aside button[aria-expanded="true"]')!.getBoundingClientRect();
      const p = document.querySelector("[data-glass-pane]")!.getBoundingClientRect();
      return { left: Math.abs(Math.round(p.left - b.left)), top: Math.round(p.top - b.bottom) };
    });
    await page.waitForTimeout(1500); // ressorts posés
    expect(await gap()).toEqual({ left: 0, top: 8 });
  });

  test("verre par défaut, « Réduire la transparence » compris ; « Augmenter le contraste » donne le fond plein", async ({ page, browserName }) => {
    test.skip(browserName !== "chromium", "le réglage de transparence ne s'émule que par CDP");
    const cdp = await page.context().newCDPSession(page);
    const media = (contrast: string) => cdp.send("Emulation.setEmulatedMedia", { features: [
      { name: "prefers-reduced-transparency", value: "reduce" }, { name: "prefers-contrast", value: contrast },
    ] });
    await media("no-preference");
    await account(page, COURSES.slice(1, 8));
    await page.goto("/examens");
    await railButton(page).click();
    const filter = () => page.locator("[data-glass-pane]").evaluate((el) => getComputedStyle(el).backdropFilter);
    await expect.poll(filter).not.toBe("none");
    await media("more");
    await expect.poll(filter).toBe("none");
  });

  for (const viewport of [{ width: 1512, height: 827 }, { width: 1280, height: 720 }]) {
    test(`${viewport.width}×${viewport.height}, 7 cours : tout le panneau se lit sans rien couper, la barre tient sans défiler`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await account(page, COURSES.slice(0, 7));
      await page.goto("/examens");
      const rail = page.getByRole("complementary");
      // Toute la navigation de la barre tient, jusqu'au compte en pied.
      const overflow = await rail.evaluate((aside) => [...aside.querySelectorAll<HTMLElement>("*")].filter((el) => el.scrollHeight > el.clientHeight + 1 && getComputedStyle(el).overflowY !== "visible").length);
      expect(overflow, "aucune zone de la barre ne défile").toBe(0);
      await expect(rail.getByRole("button", { name: "Mon compte" })).toBeInViewport({ ratio: 1 });

      await railButton(page).click();
      const options = panelList(page).getByRole("option");
      await expect(options).toHaveCount(7);
      for (const o of await options.all()) {
        await expect(o).toBeInViewport({ ratio: 1 });
        const clipped = await o.evaluate((el) => [...el.querySelectorAll<HTMLElement>("[data-course-name]")].some((n) => n.scrollHeight > n.clientHeight + 1));
        expect(clipped, "aucun nom coupé").toBe(false);
      }
      await expect(page.getByRole("link", { name: "Ajouter un cours" })).toBeInViewport({ ratio: 1 });
    });
  }

  test("12 cours : le panneau défile seul et garde le pied à portée", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await account(page, [...COURSES, { name: "Géologie des toits", code: "GE-911" }, { name: "Logique des files", code: "CS-912", examDate: day(5) }]);
    await page.goto("/examens");
    await railButton(page).click();
    const list = panelList(page);
    await expect(list.getByRole("option")).toHaveCount(12);
    await expect(page.getByRole("link", { name: "Ajouter un cours" })).toBeInViewport({ ratio: 1 });
    const last = list.getByRole("option").last();
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
  });

  test("un seul cours : son nom, sans bouton ni liste ; l'ajout reste à portée", async ({ page }) => {
    await account(page, COURSES.slice(1, 2));
    await page.goto("/examens");
    const rail = page.getByRole("complementary");
    await expect(rail.getByText("Systèmes imaginaires")).toBeVisible();
    await expect(rail.getByRole("button", { name: /changer de cours/ })).toHaveCount(0);
    await expect(page.getByRole("listbox")).toHaveCount(0);
    await expect(rail.getByRole("link", { name: "Ajouter un cours" })).toBeVisible();
    await expect(rail.getByRole("link", { name: "Gérer mes cours" })).toBeVisible();
  });

  test("aucun cours : l'ajout à la place du bouton", async ({ page }) => {
    await account(page, []);
    await page.goto("/examens");
    const rail = page.getByRole("complementary");
    await expect(rail.getByRole("link", { name: "Ajouter un cours" })).toBeVisible();
    await expect(rail.getByRole("button", { name: /changer de cours/ })).toHaveCount(0);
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
    await expect(railButton(page)).toContainText("Histoire des cartes");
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
