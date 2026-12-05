import { expect, test } from "@playwright/test";
import { expectNoHorizontalScroll, loginPersona } from "./helpers";

/**
 * Console admin (/admin) : le compte propriétaire (CORTEX_OWNER_EMAIL = owner@e2e.cortex.test
 * dans playwright.config) la lit ; tout autre compte reçoit un 404, page comme API.
 */
test("le propriétaire lit la console, sans défilement de côté sur mobile", async ({ page }) => {
  await loginPersona(page, "owner");
  const res = await page.goto("/admin");
  expect(res?.status()).toBe(200);
  await expect(page.getByRole("heading", { level: 1, name: "Console" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Comptes" })).toBeVisible();
  await expect(page.getByRole("link", { name: /PostHog/ })).toHaveAttribute("href", /posthog\.com/);
  await page.setViewportSize({ width: 390, height: 844 });
  await expectNoHorizontalScroll(page);
});

test("un autre compte reçoit un 404 sur la page et sur l'API", async ({ page }) => {
  await loginPersona(page, `admin-other-${Date.now()}`);
  expect((await page.goto("/admin"))?.status()).toBe(404);
  expect((await page.request.get("/api/admin")).status()).toBe(404);
});

test("un visiteur anonyme reçoit aussi un 404 (ni redirection vers /login, ni 401)", async ({ page }) => {
  const res = await page.goto("/admin");
  expect(res?.status()).toBe(404);
  expect(page.url()).not.toContain("/login");
  expect((await page.request.get("/api/admin")).status()).toBe(404);
});
