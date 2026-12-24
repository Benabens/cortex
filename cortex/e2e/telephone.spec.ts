import { test, expect, type Page } from "@playwright/test";
import { expectNoHorizontalScroll, loginPersona } from "./helpers";

/**
 * TÉLÉPHONE — trois défauts relevés à l'audit d'avant mise en ligne (14/12/2026) : la pastille
 * d'une génération d'un AUTRE cours ne disait plus lequel, le squelette du tableau de bord sortait
 * de l'écran, et le menu d'un téléphone couché ne laissait plus de place à la liste des pages.
 * Aucune génération : le job est servi par interception.
 */
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

const STEP = "Rédaction de la question 3 sur 4";

async function newCourse(page: Page, code: string): Promise<string> {
  const id = await page.evaluate(async (courseCode) => {
    const res = await fetch("/api/courses", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: `Cours ${courseCode}`, code: courseCode, examFormat: { kind: "exercises", questionCount: 4, durationMin: 180, language: null } }),
    });
    return ((await res.json()) as { course: { id: string } | null }).course?.id ?? null;
  }, code);
  expect(id).toBeTruthy();
  return id!;
}

test("génération d'un autre cours : son code dans l'en-tête, son étape dans le tiroir, qui se referme au clic", async ({ page }) => {
  await loginPersona(page, `telephone-${Date.now()}`);
  const other = await newCourse(page, "AUT-202");
  const here = await newCourse(page, "ICI-101");
  await page.route("**/api/jobs/running", (route) => route.fulfill({
    json: {
      jobs: [{
        id: 9401, type: "exam", status: "running", progress: 45, target: null, course: other, courseLabel: "Cours AUT-202",
        currentStep: STEP, stepInfo: null, eta: null, etaRange: { lowMs: 360_000, highMs: 1_140_000 }, etaLate: false,
        createdAt: new Date().toISOString().slice(0, 19).replace("T", " "), charged: true,
      }],
    },
  }));
  await page.goto(`/programme?course=${here}`);

  const header = page.getByRole("banner");
  const pill = header.getByRole("link", { name: /Ouvrir le suivi/ });
  await expect(pill.getByText("AUT-202", { exact: true })).toBeVisible();
  await expect(pill.getByText("45 %")).toBeVisible();
  // Le cours ouvert reste lisible à côté de celui de la génération : son nom, en haut de la page, qui ouvre la
  // feuille des cours (le fil d'Ariane ne le répète pas sous 1024 px).
  const opened = page.getByRole("button", { name: /changer de cours/ });
  await expect(opened).toContainText("Cours ICI-101");
  await expect(opened).toBeInViewport({ ratio: 1 });
  await expectNoHorizontalScroll(page);

  await header.getByRole("button", { name: "Ouvrir le menu" }).click();
  const drawer = page.getByRole("dialog", { name: "Navigation" });
  const block = drawer.getByRole("link", { name: /Ouvrir le suivi/ });
  await expect(block.getByText(STEP, { exact: true })).toBeVisible();
  await expect(block.getByText("AUT-202", { exact: true })).toBeVisible();
  // Téléphone debout : le pied du menu reste en place, sans défiler.
  await expect(drawer.getByRole("button", { name: "Se déconnecter" })).toBeInViewport({ ratio: 1 });
  await block.click();
  await expect(page).toHaveURL(new RegExp(`/examens\\?.*course=${other}`));
  await expect(drawer).toBeHidden();
});

test("tableau de bord : le squelette tient dans l'écran", async ({ page }) => {
  await loginPersona(page, `telephone-sk-${Date.now()}`);
  const course = await newCourse(page, "ICI-101");
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/dashboard*", async (route) => { await held; await route.continue(); });
  await page.goto(`/tableau-de-bord?course=${course}`);
  const skeleton = page.locator('main [aria-busy="true"]');
  await expect(skeleton).toBeVisible();
  // Mesuré bloc par bloc : ce qui dépasse est coupé par la page, la page elle-même ne défile pas.
  const right = await skeleton.evaluate((node) => Math.max(...[...node.querySelectorAll("*")].map((e) => e.getBoundingClientRect().right)));
  expect(right).toBeLessThanOrEqual(390);
  release();
  await expect(skeleton).toHaveCount(0);
});

test("téléphone couché : le menu se parcourt en entier, de la liste des pages à la déconnexion", async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 });
  await loginPersona(page, `telephone-menu-${Date.now()}`);
  const course = await newCourse(page, "ICI-101");
  await page.goto(`/programme?course=${course}`);
  await page.getByRole("banner").getByRole("button", { name: "Ouvrir le menu" }).click();
  const drawer = page.getByRole("dialog", { name: "Navigation" });
  const last = drawer.getByRole("link", { name: "Compte", exact: true });
  // La hauteur où défile la liste : au moins la moitié de l'écran, pas une fente.
  const room = await last.evaluate((node) => {
    let zone = node.parentElement;
    while (zone && !/auto|scroll/.test(getComputedStyle(zone).overflowY)) zone = zone.parentElement;
    return zone?.clientHeight ?? 0;
  });
  expect(room).toBeGreaterThanOrEqual(195);
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport({ ratio: 1 });
  const signOut = drawer.getByRole("button", { name: "Se déconnecter" });
  await signOut.scrollIntoViewIfNeeded();
  await expect(signOut).toBeInViewport({ ratio: 1 });
});
