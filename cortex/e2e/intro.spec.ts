import { test, expect, type Page } from "@playwright/test";
import { expectNoHorizontalScroll, loginPersona } from "./helpers";

/**
 * Intro du premier login (/bienvenue, lib/onboarding/intro). Les personas « intro-… » naissent
 * comme une vraie inscription (intro en attente) ; les autres sont des comptes d'avant.
 * L'état vit sur le compte : un deuxième navigateur ne la revoit pas. L'accueil (« / ») est la page
 * Méthode ; le tableau de bord, avec la liste Premiers pas, est sur /tableau-de-bord.
 */

const METHOD_HEADING = { name: "La méthode", level: 1 } as const;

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
  await expect(page.getByRole("heading", METHOD_HEADING)).toBeVisible();
  await page.goto("/tableau-de-bord");
  await expect(page.getByText("Commence par créer ta première matière.")).toBeVisible();
});

test("Passer mène à la Méthode, verrouillée pour un compte gratuit ; le tableau de bord porte la liste Premiers pas", async ({ page }) => {
  await loginFresh(page, "skip");
  await page.getByRole("button", { name: "Passer" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("heading", METHOD_HEADING)).toBeVisible();
  // Compte neuf = gratuit (BILLING_ENABLED=1) : carte de verrou vers /compte, la box est floutée et hors de l'arbre d'accessibilité.
  await expect(page.getByRole("heading", { name: "La méthode fait partie de Pro" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Voir l’offre Pro" })).toHaveAttribute("href", "/compte");
  await expect(page.getByRole("heading", { name: "Installation", exact: true })).toHaveCount(0);
  await page.goto("/tableau-de-bord");
  const steps = page.getByRole("region", { name: "Premiers pas" });
  await expect(steps).toBeVisible();
  await expect(steps).toContainText("0 sur 4");
});

test("Pro (propriétaire) : la Méthode sans verrou, avec la box Installation", async ({ page }) => {
  await loginPersona(page, "owner");
  await page.goto("/");
  await expect(page.getByRole("heading", METHOD_HEADING)).toBeVisible();
  await expect(page.getByRole("heading", { name: "Installation", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "La méthode fait partie de Pro" })).toHaveCount(0);
});

test("Échap passe l'intro", async ({ page }) => {
  await loginFresh(page, "esc");
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("heading", METHOD_HEADING)).toBeVisible();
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
  await page.goto("/tableau-de-bord");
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

test("écran 2 : une touche termine la démo et met le focus sur « Brancher sur Claude »", async ({ page }) => {
  await loginFresh(page, "demo-key");
  await page.getByRole("button", { name: "C’est parti" }).click();
  await expect(page.getByRole("heading", { level: 2 })).toBeFocused();
  // Inerte pendant la démo : ni focus ni lecteur d'écran.
  await expect(page.getByRole("button", { name: "Brancher sur Claude" }).locator("xpath=ancestor::*[@inert]")).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Brancher sur Claude" })).toBeFocused();
  await expect(page.getByText("Qu’est-ce que je dois revoir avant le midterm d’Analyse\u00a0III\u00a0?", { exact: true })).toBeVisible();
  // La boucle : faiblesses, prochaine série, examen blanc en dernier.
  // Le lecteur d'écran lit la démo d'une traite (texte masqué) : la liste visible est hors de l'arbre d'accessibilité.
  const answer = page.getByRole("list", { name: "Réponse de Cortex", includeHidden: true });
  const items = answer.getByRole("listitem", { includeHidden: true });
  await expect(items).toHaveCount(3);
  await expect(items.nth(0)).toContainText("2 faiblesses");
  await expect(items.nth(1)).toContainText("série");
  await expect(items.nth(2)).toContainText("examen blanc");
});

test("écran 2 : Échap passe toujours l'intro pendant la démo", async ({ page }) => {
  await loginFresh(page, "demo-esc");
  await page.getByRole("button", { name: "C’est parti" }).click();
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/$/);
});

test("écran 2 : le lien mène au chemin app", async ({ page }) => {
  await loginFresh(page, "app");
  await page.getByRole("button", { name: "C’est parti" }).click();
  await page.mouse.click(10, 400); // un clic termine la démo
  await page.getByRole("button", { name: "commencer directement dans Cortex" }).click();
  await expect(page).toHaveURL(/\/cours\/nouveau$/);
});

test("moins de mouvement : la démo s'affiche d'emblée, dans son état final", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await loginFresh(page, "demo-reduce");
  await page.getByRole("button", { name: "C’est parti" }).click();
  await expect(page.getByRole("button", { name: "Brancher sur ChatGPT" })).toBeVisible({ timeout: 1000 });
  const answer = page.getByRole("list", { name: "Réponse de Cortex", includeHidden: true });
  await expect(answer.getByText("2 faiblesses", { exact: true })).toBeVisible();
  await expect(answer.getByText(/examen blanc au format du midterm/)).toBeVisible();
});

test("« Brancher sur ChatGPT » ouvre la connexion sur l'onglet ChatGPT", async ({ page }) => {
  await loginFresh(page, "mcp-gpt");
  await page.getByRole("button", { name: "C’est parti" }).click();
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Brancher sur ChatGPT" }).click();
  await expect(page.getByRole("heading", { name: /Branche Cortex sur ton assistant/ })).toBeFocused();
  await expect(page.getByRole("tab", { name: "ChatGPT" })).toHaveAttribute("aria-selected", "true");
  // D'abord la fiche publiée du plugin ; l'ajout à la main reste replié dessous.
  await expect(page.getByRole("link", { name: "Ouvrir dans ChatGPT" })).toHaveAttribute("href", /chatgpt\.com\/plugins\/plugin_asdk_app_/);
  await page.getByText("Ou ajoute-le à la main avec l’adresse").click();
  await expect(page.getByRole("link", { name: "les plugins de ChatGPT" })).toHaveAttribute("href", "https://chatgpt.com/plugins");
  await expect(page.getByText(/Create as a plugin/)).toBeVisible();
  await expect(page.getByText(/Sur ChatGPT web/)).toBeVisible();
});

test("« Brancher sur Claude » : adresse, étapes, « C'est fait » vérifie la connexion", async ({ page }) => {
  await loginFresh(page, "mcp");
  await page.getByRole("button", { name: "C’est parti" }).click();
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Brancher sur Claude" }).click();
  await expect(page.getByRole("heading", { name: /Branche Cortex sur ton assistant/ })).toBeFocused();
  await expect(page.getByRole("tab", { name: "Claude" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("link", { name: "Ouvrir dans Claude" })).toHaveAttribute("href", "https://claude.ai/directory/connectors/cortex-exam");
  await page.getByText("Ou ajoute-le à la main avec l’adresse").click();
  await expect(page.getByText(/\/mcp$/)).toBeVisible();
  await expect(page.getByRole("link", { name: "les connecteurs de Claude" })).toHaveAttribute("href", "https://claude.ai/settings/connectors");
  // Aucune application connectée sur ce compte : la vérification le dit, sans bloquer.
  await page.getByRole("button", { name: "C’est fait" }).click();
  await expect(page.getByRole("status")).toContainText("pas encore");
  await page.getByRole("button", { name: "Continuer quand même" }).click();
  // Pas de fin sèche : le premier message à envoyer dans l'assistant, puis l'entrée dans l'app.
  await expectFirstMessage(page, "Claude");
  await page.getByRole("button", { name: "Continuer vers Cortex" }).click();
  await expect(page).toHaveURL(/\/$/);
});

/** Étape « premier message » : titre focalisé, message à copier, Cortex se présentera dans la conversation. */
async function expectFirstMessage(page: Page, assistant: string): Promise<void> {
  await expect(page.getByRole("heading", { name: `Plus qu’à lancer la conversation dans ${assistant}.` })).toBeFocused();
  await expect(page.getByText("Salut Cortex, on met en place mes cours.", { exact: true })).toBeVisible();
  await expect(page.getByText(/Cortex se présentera/)).toBeVisible();
}

test("« C'est fait » vérifié : le premier message à copier (Copier → Copié), et Échap entre dans l'app comme terminé", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.route("**/api/account/connected-apps", (r) => r.fulfill({ json: { apps: [{ id: "g-e2e", name: "ChatGPT" }] } }));
  await loginFresh(page, "first-msg");
  await page.getByRole("button", { name: "C’est parti" }).click();
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Brancher sur ChatGPT" }).click();
  await page.getByRole("button", { name: "C’est fait" }).click();
  await expectFirstMessage(page, "ChatGPT");
  // Dans ChatGPT, le plugin se choisit avec @ avant d'écrire.
  await expect(page.getByText(/tape d’abord @/)).toBeVisible();
  await page.getByRole("button", { name: "Copier le message" }).click();
  await expect(page.getByRole("button", { name: "Copié" })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("Salut Cortex, on met en place mes cours.");
  const completed = page.waitForRequest((r) => r.url().endsWith("/api/account/intro") && r.postData()?.includes("completed") === true);
  await page.keyboard.press("Escape");
  expect((await completed).postDataJSON()).toEqual({ event: "completed", path: "mcp" });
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
  await page.goto("/tableau-de-bord");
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
    await page.locator("[data-done]").waitFor({ timeout: 15_000 }); // démo jouée en entier
    await expectNoHorizontalScroll(page);
    await page.getByRole("button", { name: "Brancher sur Claude" }).click();
    await expectNoHorizontalScroll(page);
    await expect(page.getByRole("button", { name: "C’est fait" })).toBeVisible();
    await page.getByRole("button", { name: "C’est fait" }).click();
    await page.getByRole("button", { name: "Continuer quand même" }).click();
    await expect(page.getByRole("button", { name: "Copier le message" })).toBeVisible();
    await expectNoHorizontalScroll(page);
    const box = await page.getByRole("button", { name: "Copier le message" }).boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
  });
});
