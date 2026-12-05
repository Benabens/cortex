import { expect, test } from "@playwright/test";
import { expectNoHorizontalScroll, loginPersona } from "./helpers";

/**
 * Console admin (/admin) : le compte propriétaire (CORTEX_OWNER_EMAIL = owner@e2e.cortex.test
 * dans playwright.config) la lit ; tout autre compte reçoit un 404, pages comme API.
 */
const PAGES = ["/admin", "/admin/revenus", "/admin/retention", "/admin/produit", "/admin/comptes"];
const APIS = ["/api/admin", "/api/admin/activity"];

test("le propriétaire lit le cockpit et ses pages, sans défilement de côté sur mobile", async ({ page }) => {
  await loginPersona(page, "owner");
  const res = await page.goto("/admin");
  expect(res?.status()).toBe(200);
  await expect(page.getByRole("heading", { level: 1, name: "Cockpit" })).toBeVisible();
  // Une tuile par métrique nord, chacune avec sa source ; la tuile choisie pilote le graphique (URL partageable).
  const tiles = page.getByRole("navigation", { name: "Métriques nord" });
  await expect(tiles.getByRole("button", { name: /^Source/ })).toHaveCount(8);
  await tiles.getByRole("link", { name: "Inscrits" }).click();
  await expect(page).toHaveURL(/m=signups/);
  await expect(page.getByRole("heading", { level: 2, name: /^Inscrits/ })).toBeVisible();
  await page.getByRole("navigation", { name: "Période" }).getByRole("link", { name: "7 derniers jours" }).click();
  await expect(page).toHaveURL(/p=7d/);
  await expect(page).toHaveURL(/m=signups/);
  await expect(page.getByRole("heading", { name: "Activité" })).toBeVisible();
  await expect(page.getByRole("link", { name: /PostHog/ })).toHaveAttribute("href", /posthog\.com/);
  expect((await page.request.get("/api/admin/activity")).status()).toBe(200);

  await page.getByRole("navigation", { name: "Console" }).getByRole("link", { name: "Comptes" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Comptes" })).toBeVisible();
  await expect(page).toHaveURL(/\/admin\/comptes\?p=7d/);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/admin");
  await expectNoHorizontalScroll(page);
});

test("la page Revenus et coûts : abonnements, mouvements du MRR, économie unitaire, état vide honnête", async ({ page }) => {
  await loginPersona(page, "owner");
  expect((await page.goto("/admin/revenus?p=90d"))?.status()).toBe(200);
  await expect(page.getByRole("heading", { level: 1, name: "Revenus et coûts" })).toBeVisible();
  // Chaque chiffre des abonnements dit sa source ; la LTV ne s'invente pas sans taux de perte publiable.
  const subs = page.getByLabel("Abonnements, à l'instant");
  await expect(subs.getByRole("button", { name: /^Source/ })).toHaveCount(6);
  await expect(page.getByRole("group", { name: /^Mouvements du MRR/ })).toBeVisible();
  await expect(page.getByRole("heading", { level: 2, name: "Du brut au net" })).toBeVisible();
  await expect(page.getByRole("heading", { level: 2, name: "Prévision à 3 mois" })).toBeVisible();
  await expect(page.getByText("Hypothèses", { exact: true })).toBeVisible();
  for (const name of ["Plafond IA du mois", "Marge par formule", "Coût par modèle", "Coût par type de génération", "Comptes les moins rentables"]) {
    await expect(page.getByRole("heading", { level: 2, name })).toBeVisible();
  }
  // La période choisie suit la navigation.
  await page.getByRole("navigation", { name: "Console" }).getByRole("link", { name: "Cockpit" }).click();
  await expect(page).toHaveURL(/\/admin\?p=90d/);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/admin/revenus");
  await expectNoHorizontalScroll(page);
});

test("un autre compte reçoit un 404 sur chaque page et chaque API", async ({ page }) => {
  await loginPersona(page, `admin-other-${Date.now()}`);
  for (const path of PAGES) expect((await page.goto(path))?.status(), path).toBe(404);
  for (const path of APIS) expect((await page.request.get(path)).status(), path).toBe(404);
  expect((await page.request.post("/api/admin/refresh")).status()).toBe(404);
});

test("un visiteur anonyme reçoit aussi un 404 (ni redirection vers /login, ni 401)", async ({ page }) => {
  for (const path of PAGES) {
    expect((await page.goto(path))?.status(), path).toBe(404);
    expect(page.url()).not.toContain("/login");
  }
  for (const path of APIS) expect((await page.request.get(path)).status(), path).toBe(404);
});
