import { test, expect, type Locator, type Page } from "@playwright/test";
import { expectNoHorizontalScroll, loginPersona } from "./helpers";

/**
 * ANNONCE DU NOUVEAU DESIGN (components/shell/RedesignTour, lib/onboarding/redesign-notice) : une
 * visite en trois arrêts, une fois par compte, aux seuls comptes d'avant. Les personas « annonce-… »
 * naissent comme un compte d'avant le nouveau design (visite en attente) ; « intro-… » comme une
 * inscription d'après (intro, jamais l'annonce). Un arrêt sans cible est sauté, le compteur suit.
 */

const TITLE = "Cortex a changé d’apparence.";
const persona = (tag: string) => `${tag}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const tour = (page: Page) => page.getByRole("dialog", { name: TITLE });
const isRecord = (url: string) => url.endsWith("/api/account/redesign-notice");

/** Connexion d'un compte d'avant : la visite s'ouvre d'elle-même sur la page d'arrivée. */
async function loginOld(page: Page, tag: string): Promise<string> {
  const name = persona(`annonce-${tag}`);
  const shown = page.waitForRequest((r) => isRecord(r.url()) && (r.postData() ?? "").includes("shown"));
  await loginPersona(page, name);
  await expect(tour(page)).toBeVisible();
  await shown;
  return name;
}

async function addCourses(page: Page, n: number): Promise<void> {
  await page.evaluate(async (count) => {
    for (let i = 0; i < count; i++) {
      const res = await fetch("/api/courses", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: `Cours annonce ${i + 1}`, code: `AN-10${i}` }),
      });
      if (!res.ok) throw new Error(`création refusée (${res.status})`);
    }
  }, n);
}

/** Le halo entoure-t-il bien la partie visible de la cible (marge de 6 px, arrondis) ? */
async function expectHaloAround(page: Page, target: Locator) {
  const halo = page.locator(".redesign-tour-halo");
  const height = page.viewportSize()?.height ?? 720;
  await expect.poll(async () => {
    const [h, t] = await Promise.all([halo.boundingBox(), target.boundingBox()]);
    if (!h || !t) return false;
    const top = Math.max(t.y, 0);
    const bottom = Math.min(t.y + t.height, height);
    return h.x <= t.x + 1 && h.y <= top + 1 && h.x + h.width >= t.x + t.width - 1 && h.y + h.height >= bottom - 5;
  }).toBe(true);
}

/** Plus de visite, même en laissant le temps à la page de la lancer. */
async function expectNoTour(page: Page) {
  await page.waitForTimeout(1500);
  await expect(tour(page)).toHaveCount(0);
}

test("un compte d'avant la voit une fois ; Échap la ferme pour de bon, sur cet appareil comme sur un autre", async ({ page, browser }) => {
  const name = await loginOld(page, "esc");
  const dialog = tour(page);
  // Sans cours, l'arrêt « tes cours » est sauté : deux arrêts, pas trois.
  await expect(dialog.getByText("1 sur 2")).toBeVisible();
  await expect(dialog.getByRole("heading", { name: TITLE })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Suivant" })).toBeFocused();
  const skipped = page.waitForRequest((r) => isRecord(r.url()) && (r.postData() ?? "").includes("skipped"));
  await page.keyboard.press("Escape");
  await skipped;
  await expect(dialog).toHaveCount(0);
  // La page reste utilisable aussitôt.
  await page.getByRole("link", { name: "Programme" }).first().click();
  await expect(page).toHaveURL(/\/programme/);
  await page.reload();
  await expectNoTour(page);

  const other = await browser.newContext();
  const second = await other.newPage();
  await loginPersona(second, name);
  await expectNoTour(second);
  await other.close();
});

test("trois arrêts avec des cours : la liste, la Méthode, le bouton principal ; « Nouveautés » la rejoue sans rien écrire", async ({ page }) => {
  await loginOld(page, "steps");
  await tour(page).getByRole("button", { name: "Passer" }).click();
  await expect(tour(page)).toHaveCount(0);
  await addCourses(page, 2);

  await page.goto("/compte");
  const writes: string[] = [];
  page.on("request", (r) => { if (isRecord(r.url())) writes.push(r.postData() ?? ""); });
  await page.getByRole("link", { name: /Nouveautés/ }).click();
  const dialog = tour(page);
  await expect(dialog).toBeVisible();
  await expect(page).toHaveURL(/\/$/);

  await expect(dialog.getByText("1 sur 3")).toBeVisible();
  await expect(dialog.getByText("Ton cours ouvert est en haut à gauche. Un clic dessus pour en changer.")).toBeVisible();
  await expectHaloAround(page, page.locator('aside [data-tour="courses"]'));

  await dialog.getByRole("button", { name: "Suivant" }).click();
  await expect(dialog.getByText("2 sur 3")).toBeVisible();
  await expect(dialog.getByText(/La Méthode : ce que ton assistant fait avec toi/)).toBeVisible();
  await expect(dialog.getByRole("heading", { name: TITLE })).toHaveCount(0);
  await expectHaloAround(page, page.locator('aside [data-tour="method"]'));

  await dialog.getByRole("button", { name: "Suivant" }).click();
  await expect(dialog.getByText("3 sur 3")).toBeVisible();
  await expect(dialog.getByText("Le bouton bleu, c’est l’action principale de la page.")).toBeVisible();
  // Compte gratuit : la Méthode est verrouillée, le bouton principal est celui de la carte de verrou.
  await expectHaloAround(page, page.getByRole("main").getByRole("link", { name: "Voir l’offre Pro" }));
  await dialog.getByRole("button", { name: "Continuer" }).click();
  await expect(dialog).toHaveCount(0);

  expect(writes, "une revue n'écrit rien sur le compte").toEqual([]);
  // Le paramètre est retiré : un rechargement ne la relance pas.
  await page.reload();
  await expectNoTour(page);
});

test("Pro (propriétaire) : l'arrêt Méthode entoure la box Installation et souligne le lien de la barre", async ({ page }) => {
  await loginPersona(page, "owner");
  await page.goto("/?annonce=1");
  const dialog = tour(page);
  await expect(dialog).toBeVisible();
  // Pas de cours pour ce compte dans les e2e : la Méthode est le premier arrêt.
  await expect(dialog.getByText(/La Méthode : ce que ton assistant fait avec toi/)).toBeVisible();
  await expectHaloAround(page, page.locator('section[aria-labelledby="install-title"]'));
  await expect(page.locator(".redesign-tour-ring")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  // Le focus revient dans la page, et la page répond.
  await expect(page.getByRole("heading", { name: "Installation", exact: true })).toBeVisible();
});

test("un compte neuf a l'intro, jamais l'annonce ; un examen en cours n'est jamais interrompu", async ({ page }) => {
  await loginPersona(page, persona("intro-annonce"));
  await expect(page).toHaveURL(/\/bienvenue$/);
  await page.goto("/");
  await expectNoTour(page);
  await page.goto("/mock/inexistant?annonce=1");
  await expectNoTour(page);
});

test("serveur en panne : la visite se ferme, l'app reste utilisable, et elle ne revient pas en boucle", async ({ page }) => {
  await page.route("**/api/account/redesign-notice", (route) => route.abort());
  await loginPersona(page, persona("annonce-panne"));
  const dialog = tour(page);
  await expect(dialog).toBeVisible();
  // Clic hors de la bulle : ferme pour de bon.
  await page.mouse.click(1200, 700);
  await expect(dialog).toHaveCount(0);
  await page.getByRole("link", { name: "Faiblesses" }).first().click();
  await expect(page).toHaveURL(/\/faiblesses/);
  await expectNoTour(page);
  // Rechargement complet : le compte attend toujours (rien n'a pu s'écrire), cet onglet ne la remontre pas.
  await page.reload();
  await expectNoTour(page);
});

test.describe("en anglais, thème clair, mouvement réduit", () => {
  test.use({ locale: "en-US", colorScheme: "light", reducedMotion: "reduce" });

  test("la visite parle anglais et se passe", async ({ page }) => {
    await page.addInitScript(() => { try { localStorage.setItem("cortex-theme", "light"); } catch { /* */ } });
    await loginPersona(page, persona("annonce-en"));
    const dialog = page.getByRole("dialog", { name: "Cortex has a new look." });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText("1 of 2")).toBeVisible();
    await dialog.getByRole("button", { name: "Skip" }).click();
    await expect(dialog).toHaveCount(0);
  });
});

test.describe("téléphone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("au téléphone : la barre d'onglets, puis la feuille des cours ; un toucher dehors ferme", async ({ page }) => {
    await loginOld(page, "tel");
    const dialog = tour(page);
    await expect(dialog.getByText("1 sur 2")).toBeVisible();
    // La Méthode se montre par son onglet, jamais par la barre latérale cachée.
    await expectHaloAround(page, page.locator('nav [data-tour="method"]').filter({ visible: true }));
    await expectNoHorizontalScroll(page);
    await page.touchscreen.tap(195, 120);
    await expect(dialog).toHaveCount(0);

    await addCourses(page, 2);
    await page.goto("/?annonce=1");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText("1 sur 3")).toBeVisible();
    await expect(dialog.getByText("Touche le nom du cours pour en changer.")).toBeVisible();
    // Le bon bouton : le nom du cours en tête de page, qui ouvre la feuille des cours.
    await expectHaloAround(page, page.getByRole("main").locator('[data-tour="courses"]'));
    const tip = page.locator(".redesign-tour-tip");
    const box = await tip.boundingBox();
    expect(box && box.x >= 0 && box.x + box.width <= 390).toBe(true);
    await dialog.getByRole("button", { name: "Suivant" }).click();
    await dialog.getByRole("button", { name: "Suivant" }).click();
    await expect(dialog.getByText("3 sur 3")).toBeVisible();
    await dialog.getByRole("button", { name: "Continuer" }).click();
    await expect(dialog).toHaveCount(0);
  });
});
