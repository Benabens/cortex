import { test, expect, type Page } from "@playwright/test";
import { expectNoHorizontalScroll, loginPersona } from "./helpers";

/**
 * Intro du premier login (/bienvenue, lib/onboarding/intro). Les personas « intro-… » naissent
 * comme une vraie inscription (intro en attente) ; les autres sont des comptes d'avant.
 * L'état vit sur le compte : un deuxième navigateur ne la revoit pas.
 */

const fresh = (tag: string) => `intro-${tag}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

/** Connexion d'un compte neuf : l'accueil l'envoie sur l'intro, qui s'enregistre comme vue. */
async function loginFresh(page: Page, tag: string): Promise<string> {
  const name = fresh(tag);
  const shown = page.waitForResponse((r) => r.url().endsWith("/api/account/intro") && r.request().postData()?.includes("shown") === true);
  await loginPersona(page, name);
  await expect(page).toHaveURL(/\/bienvenue$/);
  expect((await shown).status()).toBe(200);
  return name;
}

test("un compte neuf voit l'intro une fois, puis plus jamais", async ({ page }) => {
  await loginFresh(page, "once");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Bienvenue sur Cortex.");
  await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
  await page.goto("/");
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByText("Commence par créer ta première matière.")).toBeVisible();
});

test("Passer mène à l'Accueil, avec la liste Premiers pas", async ({ page }) => {
  await loginFresh(page, "skip");
  await page.getByRole("button", { name: "Passer" }).click();
  await expect(page).toHaveURL(/\/$/);
  const steps = page.getByRole("region", { name: "Premiers pas" });
  await expect(steps).toBeVisible();
  await expect(steps).toContainText("0 sur 4");
});

test("Échap passe l'intro", async ({ page }) => {
  await loginFresh(page, "esc");
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByText("Commence par créer ta première matière.")).toBeVisible();
});

test("un compte d'avant ne la voit pas ; ?intro=1 la rouvre", async ({ page }) => {
  await loginPersona(page, "alice");
  await page.goto("/");
  await expect(page).toHaveURL(/\/$/);
  await page.goto("/?intro=1");
  await expect(page).toHaveURL(/\/bienvenue$/);
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/$/);
  // Ni l'intro ni la liste n'ont créé d'état sur ce compte.
  await page.goto("/");
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("region", { name: "Premiers pas" })).toHaveCount(0);
});

test("un deuxième appareil ne revoit pas l'intro", async ({ page, browser }) => {
  const name = await loginFresh(page, "device");
  const other = await browser.newContext({ locale: "fr-FR" });
  const second = await other.newPage();
  await loginPersona(second, name);
  await second.goto("/");
  await expect(second).toHaveURL(/\/$/);
  await other.close();
});

test("chemin app : « Créer ma matière » ouvre le formulaire", async ({ page }) => {
  await loginFresh(page, "app");
  await page.getByRole("button", { name: "C’est parti" }).click();
  await expect(page.getByRole("heading", { level: 2 })).toBeFocused();
  await page.getByRole("button", { name: "Créer ma matière" }).click();
  await expect(page).toHaveURL(/\/cours\/nouveau$/);
});

test("chemin connecteur : adresse, étapes, « C'est fait » vérifie la connexion", async ({ page }) => {
  await loginFresh(page, "mcp");
  await page.getByRole("button", { name: "C’est parti" }).click();
  await page.getByRole("button", { name: "Connecter Claude ou ChatGPT" }).click();
  await expect(page.getByRole("heading", { name: /Branche Cortex sur ton assistant/ })).toBeFocused();
  await expect(page.getByText(/\/mcp$/)).toBeVisible();
  await expect(page.getByRole("link", { name: "les connecteurs de Claude" })).toHaveAttribute("href", "https://claude.ai/settings/connectors");
  await page.getByRole("tab", { name: "ChatGPT" }).click();
  await expect(page.getByRole("link", { name: "les plugins de ChatGPT" })).toHaveAttribute("href", "https://chatgpt.com/plugins");
  // Aucune application connectée sur ce compte : la vérification le dit, sans bloquer.
  await page.getByRole("button", { name: "C’est fait" }).click();
  await expect(page.getByRole("status")).toContainText("pas encore");
  await page.getByRole("button", { name: "Continuer quand même" }).click();
  await expect(page).toHaveURL(/\/$/);
});

test("la liste Premiers pas se coche depuis la base, et se masque pour toujours", async ({ page }) => {
  await loginFresh(page, "steps");
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/$/);
  const created = await page.evaluate(async () => {
    const r = await fetch("/api/courses", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Analyse E2E intro" }) });
    return r.status;
  });
  expect(created).toBeLessThan(300);
  await page.goto("/");
  const steps = page.getByRole("region", { name: "Premiers pas" });
  await expect(steps).toContainText("1 sur 4");
  await expect(steps.getByText("Créer ta matière")).toContainText("fait");
  await steps.getByRole("button", { name: "Masquer les premiers pas" }).click();
  await expect(steps).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("region", { name: "Premiers pas" })).toHaveCount(0);
});

test.describe("iPhone (390 px)", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("les trois écrans tiennent sans défiler de côté", async ({ page }) => {
    await loginFresh(page, "phone");
    await expectNoHorizontalScroll(page);
    await page.getByRole("button", { name: "C’est parti" }).click();
    await expectNoHorizontalScroll(page);
    await page.getByRole("button", { name: "Connecter Claude ou ChatGPT" }).click();
    await expectNoHorizontalScroll(page);
    await expect(page.getByRole("button", { name: "C’est fait" })).toBeVisible();
  });
});
