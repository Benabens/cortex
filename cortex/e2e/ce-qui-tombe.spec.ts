import fs from "node:fs";
import path from "node:path";
import { test, expect, type Page } from "@playwright/test";
import { expectNoHorizontalScroll, loginPersona } from "./helpers";
import { programFixture } from "./ce-qui-tombe-fixtures";

/**
 * CE QUI TOMBE, L'ÉCRAN (lot 2, 28/12/2026) — la page Programme quand des annales sont lues. Réponse /api/program
 * servie par interception (cours et épreuves fictifs, e2e/ce-qui-tombe-fixtures) : aucune génération.
 *
 * Aux quatre tailles (ordi, iPad debout et couché, iPhone) : chaque cible de l'écran fait au moins 44 × 44 px,
 * chaque lien a une cible, la page ne défile pas de côté. À l'ordi : chaque rond ouvre son type, l'examen blanc
 * gardé masque les énoncés sans changer les comptes (et le reste au rechargement). Cas : prof inconnu, barème
 * absent, une seule épreuve, 24 épreuves (la frise défile seule).
 *
 * Captures (vérification visuelle) : `FALLS_CAPTURE_DIR=<dossier> npx playwright test e2e/ce-qui-tombe.spec.ts`.
 */

const SIZES = [
  { name: "ordi", width: 1440, height: 900, touch: false },
  { name: "ipad-portrait", width: 820, height: 1180, touch: true },
  { name: "ipad-paysage", width: 1180, height: 820, touch: true },
  { name: "iphone", width: 390, height: 844, touch: true },
] as const;
const CAPTURE = process.env.FALLS_CAPTURE_DIR;

type Opts = Parameters<typeof programFixture>[1];

async function openFalls(page: Page, persona: string, opts: Opts = {}, theme: "dark" | "light" = "dark") {
  // Le thème est posé explicitement : sans clé, il suit prefers-color-scheme (clair par défaut dans Playwright).
  await page.addInitScript((t) => { try { localStorage.setItem("cortex-theme", t); } catch { /* */ } }, theme);
  await loginPersona(page, `${persona}-${Date.now()}`);
  const exam = new Date(Date.now() + 18 * 86_400_000).toISOString().slice(0, 10);
  const course = await page.evaluate(async (examDate) => {
    const res = await fetch("/api/courses", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Analyse fictive", code: "FIC-203", teachers: ["Claire Martin"], examDate, examFormat: { kind: "exercises", questionCount: 4, durationMin: 180, language: null } }),
    });
    return ((await res.json()) as { course: { id: string } | null }).course?.id ?? null;
  }, exam);
  expect(course).toBeTruthy();
  const body = programFixture(course!, opts);
  await page.route(/\/api\/program(\?|$)/, (route) => route.fulfill({ json: body }));
  await page.goto(`/programme?course=${course}`);
  await expect(page.getByRole("heading", { level: 1, name: "Ce qui tombe en Analyse fictive" })).toBeVisible();
  return { course: course!, body };
}

/** Les cibles de l'écran (hors action de page au pied) plus petites que 44 × 44 px, et les liens sans cible. */
async function auditTargets(page: Page) {
  return page.evaluate(() => {
    const root = document.querySelector("[data-falls]")!;
    const small: string[] = [];
    const dead: string[] = [];
    for (const el of root.querySelectorAll<HTMLElement>("button, a, [role=switch], [role=radio]")) {
      if (el.closest("[data-falls-footer]") || el.tabIndex < 0 || el.closest("dialog:not([open])")) continue;
      const box = (el.matches("input[role=switch]") ? el.closest("label") ?? el : el).getBoundingClientRect();
      if (!box.width && !box.height) continue;
      const name = (el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 50);
      if (box.width < 43.5 || box.height < 43.5) small.push(`${name} ${Math.round(box.width)}×${Math.round(box.height)}`);
      if (el.tagName === "A") {
        const href = el.getAttribute("href") ?? "";
        if (!href.startsWith("/") || href === "/" || href.endsWith("#")) dead.push(`${name} → « ${href} »`);
      }
    }
    return { small, dead };
  });
}

for (const size of SIZES) {
  test.describe(`taille ${size.name}`, () => {
    test.use({ viewport: { width: size.width, height: size.height }, hasTouch: size.touch });

    test(`${size.name} : cibles d'au moins 44 px, liens non morts, rien ne déborde`, async ({ page }) => {
      await openFalls(page, `falls-${size.name}`);
      // Le détail : à côté de la liste à l'ordi, en feuille ailleurs ; ouvert, il est audité aussi.
      const first = page.getByRole("region", { name: "À travailler d’abord" }).getByRole("listitem").first();
      const name = (await first.getByRole("button").first().innerText()).trim();
      if (!size.touch) await expect(page.getByRole("complementary").getByRole("heading", { level: 2 })).toHaveText(name);
      let audit = await auditTargets(page);
      expect(audit.small, "cibles trop petites").toEqual([]);
      expect(audit.dead, "liens sans cible").toEqual([]);
      await expectNoHorizontalScroll(page);
      if (CAPTURE) {
        fs.mkdirSync(CAPTURE, { recursive: true });
        await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
        await page.screenshot({ path: path.join(CAPTURE, `${size.name}-sombre.png`), fullPage: true });
      }
      if (size.touch) {
        await first.getByRole("button").first().click();
        const sheet = page.getByRole("dialog", { name });
        await expect(sheet).toBeVisible();
        audit = await auditTargets(page);
        expect(audit.small, "cibles trop petites dans la feuille").toEqual([]);
        expect(audit.dead, "liens sans cible dans la feuille").toEqual([]);
        if (CAPTURE) await page.screenshot({ path: path.join(CAPTURE, `${size.name}-sombre-detail.png`) });
        await sheet.getByRole("button", { name: "Fermer", exact: true }).click();
        await expect(sheet).toBeHidden();
      }
    });

    test(`${size.name} : thème clair`, async ({ page }) => {
      test.skip(!CAPTURE, "captures seulement");
      await openFalls(page, `falls-clair-${size.name}`, {}, "light");
      await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
      await page.screenshot({ path: path.join(CAPTURE!, `${size.name}-clair.png`), fullPage: true });
    });
  });
}

test.describe("ordi", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("chaque rond ouvre son type ; M'entraîner est pré-rempli ; tri Priorité écrit, Mon prof, par chapitre", async ({ page }) => {
    await openFalls(page, "falls-ronds");
    const aside = page.getByRole("complementary");
    const dots = page.locator("[data-falls] .falls-dots button");
    const n = await dots.count();
    expect(n).toBeGreaterThan(20);
    for (let i = 0; i < n; i++) {
      const dot = dots.nth(i);
      const label = (await dot.locator("xpath=ancestor::li[1]").locator(".falls-name span").first().innerText()).trim();
      await dot.click();
      await expect(aside.getByRole("heading", { level: 2 })).toHaveText(label);
    }
    const train = aside.getByRole("link", { name: "M’entraîner sur ce type" });
    const title = (await aside.getByRole("heading", { level: 2 }).innerText()).trim();
    await expect(train).toHaveAttribute("href", `/entrainement?prefill=${encodeURIComponent(title)}`);
    await expect(page.getByText(/Classé par points : une moitié vient des \d+ épreuves, l’autre des 2 de ton prof/)).toBeVisible();
    await page.getByRole("radio", { name: "Mon prof" }).click();
    await expect(page.getByText(/Classé par points dans les 2 épreuves de ton prof/)).toBeVisible();
    await expect(page.getByRole("heading", { name: "Pas encore posé par ton prof" })).toBeVisible();
    await page.getByRole("radio", { name: "Par chapitre" }).click();
    await expect(page.getByRole("heading", { name: "Séries de Fourier" })).toBeVisible();
    // Le plan du cours reste à un clic.
    await page.getByRole("radio", { name: "Plan du cours" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Programme" })).toBeVisible();
  });

  test("garder le dernier final : énoncés masqués, comptes gardés, choix gardé au rechargement", async ({ page }) => {
    const { body } = await openFalls(page, "falls-blanc");
    const last = body.falls.sessions.find((s) => !s.mock)!;
    const type = body.falls.types.find((t) => t.occurrences[0]?.session === last.key)!;
    const row = page.locator("[data-falls] li.falls-row", { hasText: type.label }).first();
    const before = await row.locator(".falls-n").innerText();
    await row.locator(".falls-name").click();
    const aside = page.getByRole("complementary");
    await expect(aside.locator("p", { hasText: type.occurrences[0].statement!.slice(0, 50) })).toBeVisible();
    const toggle = page.getByRole("switch", { name: `Garder « ${last.title} » pour un examen blanc` });
    await toggle.check({ force: true });
    await expect(aside.getByText("Énoncé masqué : tu gardes cette épreuve pour un examen blanc.")).toBeVisible();
    // L'épreuve gardée (dépliée) ne montre plus de PDF ; une autre, dépliée, en montre un.
    await expect(aside.getByRole("link", { name: /^Ouvrir (le PDF|sur ton ordinateur)/ })).toHaveCount(0);
    const other = body.falls.sessions.find((s) => s.key === type.occurrences.find((o) => o.session !== last.key)!.session)!;
    await aside.getByRole("button", { name: new RegExp(`^${other.title}`) }).first().click();
    await expect(aside.getByRole("link", { name: /^Ouvrir (le PDF|sur ton ordinateur)/ })).toHaveCount(1);
    expect(await row.locator(".falls-n").innerText()).toBe(before);
    await page.reload();
    await expect(page.getByRole("switch", { name: `Garder « ${last.title} » pour un examen blanc` })).toBeChecked();
  });

  test("prof inconnu : ni tri Mon prof ni colonne de prof", async ({ page }) => {
    await openFalls(page, "falls-sans-prof", { teacher: false });
    await expect(page.getByRole("radio", { name: "Mon prof" })).toHaveCount(0);
    await expect(page.getByText(/Classé par part moyenne des points/)).toBeVisible();
    await expect(page.getByText(/de ton prof/)).toHaveCount(0);
    if (CAPTURE) await page.screenshot({ path: path.join(CAPTURE, "cas-prof-inconnu.png"), fullPage: true });
  });

  test("barème absent : dit, sans pourcentage", async ({ page }) => {
    await openFalls(page, "falls-sans-bareme", { scale: false });
    await expect(page.getByText(/Barème absent : classé par nombre d’épreuves/)).toBeVisible();
    await expect(page.locator("[data-falls] .falls-pct").filter({ hasText: "%" })).toHaveCount(0);
    if (CAPTURE) await page.screenshot({ path: path.join(CAPTURE, "cas-bareme-absent.png"), fullPage: true });
  });

  test("une seule épreuve : le dire ; vingt-quatre : la frise défile seule", async ({ page }) => {
    await openFalls(page, "falls-une", { sessions: 1 });
    await expect(page.getByText("Une seule épreuve lue : ces chiffres sont un indice, pas une tendance.")).toBeVisible();
    if (CAPTURE) await page.screenshot({ path: path.join(CAPTURE, "cas-une-epreuve.png"), fullPage: true });
    await openFalls(page, "falls-vingt", { sessions: 24 });
    const scroller = page.locator("[data-falls] .falls-scroll");
    expect(Number(await scroller.getAttribute("data-columns"))).toBeGreaterThanOrEqual(20);
    expect(await scroller.evaluate((n) => n.scrollWidth > n.clientWidth)).toBe(true);
    await expectNoHorizontalScroll(page);
    if (CAPTURE) await page.screenshot({ path: path.join(CAPTURE, "cas-vingt-epreuves.png"), fullPage: true });
  });
});
