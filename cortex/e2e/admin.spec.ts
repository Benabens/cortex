import { expect, test } from "@playwright/test";
import { expectNoHorizontalScroll, loginPersona } from "./helpers";

/**
 * Console admin (/admin) : le compte propriétaire (CORTEX_OWNER_EMAIL = owner@e2e.cortex.test
 * dans playwright.config) la lit ; tout autre compte reçoit un 404, pages comme API.
 */
const PAGES = ["/admin", "/admin/revenus", "/admin/acquisition", "/admin/retention", "/admin/produit", "/admin/comptes", "/admin/relances", "/admin/sante", "/admin/alertes", "/admin/donnees"];
const APIS = ["/api/admin", "/api/admin/activity", "/api/admin/accounts/export"];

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

test("la page Comptes : filtres dans l'URL, tri, export CSV, fiche du compte, crédits offerts avec confirmation", async ({ page }) => {
  const target = `admin-grant-${Date.now()}`;
  await loginPersona(page, target); // le compte doit exister avant d'être cherché
  await loginPersona(page, "owner");
  // Les faits sont gardés 20 s : un compte tout juste créé apparaît après « Actualiser ».
  expect((await page.request.post("/api/admin/refresh")).status()).toBe(200);

  expect((await page.goto("/admin/comptes"))?.status()).toBe(200);
  await expect(page.getByRole("heading", { level: 1, name: "Comptes" })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Source/ })).toHaveCount(10); // 5 chiffres + 5 colonnes chiffrées
  await page.getByRole("searchbox", { name: /Chercher un compte/ }).fill(target);
  await expect(page).toHaveURL(new RegExp(`q=${target}`));
  const table = page.getByRole("table");
  await expect(table.getByRole("row")).toHaveCount(2); // en-tête + le compte
  await table.getByRole("link", { name: "Marge" }).click();
  await expect(page).toHaveURL(/sort=margin/);
  await expect(page).toHaveURL(new RegExp(`q=${target}`));

  const csv = await page.request.get(`/api/admin/accounts/export?q=${target}`);
  expect(csv.status()).toBe(200);
  expect(csv.headers()["content-type"]).toContain("text/csv");
  const body = await csv.text();
  expect(body.split("\r\n").filter(Boolean)).toHaveLength(2);
  expect(body).toContain(`${target}@e2e.cortex.test`);

  await table.getByRole("link", { name: `${target}@e2e.cortex.test` }).click();
  await expect(page.getByRole("heading", { level: 1, name: `${target}@e2e.cortex.test` })).toBeVisible();
  for (const name of ["Encaissé et coût cumulés", "Crédits", "Frise", "Journal de la console"]) {
    await expect(page.getByRole("heading", { level: 2, name })).toBeVisible();
  }
  await expect(page.getByText("Aucun geste de la console sur ce compte.")).toBeVisible();

  await page.getByRole("button", { name: "Offrir des crédits" }).click();
  const dialog = page.getByRole("dialog", { name: "Offrir des crédits" });
  await dialog.getByLabel(/^Crédits/).fill("2");
  await dialog.getByLabel(/^Motif/).fill("geste e2e");
  await dialog.getByRole("button", { name: "Vérifier" }).click();
  const confirm = page.getByRole("dialog", { name: "Confirmer" });
  await expect(confirm.getByRole("heading", { name: "Confirmer" })).toBeFocused(); // le focus ne tombe pas sur <body>
  await expect(confirm.getByText("geste e2e", { exact: false })).toBeVisible();
  await confirm.getByRole("button", { name: "Offrir 2 crédits" }).click();
  await expect(page.getByRole("status").filter({ hasText: "2 crédits offerts" })).toBeVisible();
  await expect(page.getByText("« geste e2e »")).toBeVisible();
  await expect(page.getByText("Crédits offerts", { exact: true }).first()).toBeVisible(); // ligne du ledger, libellé client
  await expect(page.getByText("2 crédits offerts (console)")).toBeVisible(); // et dans la frise

  // La route qui écrit : même origine et JSON exigés, même pour le propriétaire.
  const accountId = decodeURIComponent(new URL(page.url()).pathname.split("/").pop()!);
  const grantUrl = `/api/admin/accounts/${encodeURIComponent(accountId)}/grant`;
  const data = { credits: 1, reason: "essai interdit", nonce: `csrf-${Date.now()}` };
  const crossSite = await page.request.post(grantUrl, { headers: { origin: "https://evil.example" }, data });
  expect(crossSite.status()).toBe(403);
  const notJson = await page.request.post(grantUrl, { headers: { origin: new URL(page.url()).origin, "content-type": "text/plain" }, data: JSON.stringify(data) });
  expect(notJson.status()).toBe(415);

  await page.setViewportSize({ width: 390, height: 844 });
  await expectNoHorizontalScroll(page);
  await page.goto("/admin/comptes");
  await expectNoHorizontalScroll(page);
});

test("acquisition, rétention, produit : chaque chiffre a sa source, PostHog absent est dit, cohorte → comptes", async ({ page }) => {
  await loginPersona(page, "owner");
  expect((await page.goto("/admin/acquisition?p=30d"))?.status()).toBe(200);
  await expect(page.getByRole("heading", { level: 1, name: "Acquisition" })).toBeVisible();
  await expect(page.getByLabel("Acquisition sur la période").getByRole("button", { name: /^Source/ })).toHaveCount(6);
  await expect(page.getByRole("heading", { level: 2, name: "Entonnoir de la cohorte" })).toBeVisible();
  // Pas de clé de lecture en e2e : la page le dit et nomme la variable, sans inventer de visiteurs.
  await expect(page.getByText(/POSTHOG_PERSONAL_API_KEY/).first()).toBeVisible();
  for (const name of ["Inscriptions", "Méthode de connexion", "Pays"]) await expect(page.getByRole("heading", { level: 2, name, exact: true })).toBeVisible();

  await page.getByRole("navigation", { name: "Console" }).getByRole("link", { name: "Rétention" }).click();
  await expect(page).toHaveURL(/\/admin\/retention\?p=30d/);
  await expect(page.getByRole("heading", { level: 1, name: "Rétention" })).toBeVisible();
  await expect(page.getByLabel("Comptes actifs et rétention, à l'instant").getByRole("button", { name: /^Source/ })).toHaveCount(6);
  await expect(page.getByRole("table", { name: /Rétention par semaine d'inscription/ })).toBeVisible();
  await expect(page.getByRole("table", { name: /Rétention par mois d'inscription/ })).toBeVisible();

  await page.getByRole("navigation", { name: "Console" }).getByRole("link", { name: "Produit" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Produit" })).toBeVisible();
  await expect(page.getByLabel("Usage sur la période").getByRole("button", { name: /^Source/ })).toHaveCount(6);
  for (const name of ["Générations par famille", "Web ou assistant", "Jobs par type", "Causes d'échec", "Adoption", "Signalements"]) {
    await expect(page.getByRole("heading", { level: 2, name, exact: true })).toBeVisible();
  }

  // Le lien d'une cohorte ouvre la table filtrée ; la puce se retire.
  await page.goto("/admin/comptes?du=2026-11-02&au=2026-11-08");
  await expect(page.getByText(/Inscrits du 2 nov\. au 8 nov\./)).toBeVisible();
  await page.getByRole("link", { name: "Retirer la cohorte" }).click();
  await expect(page).not.toHaveURL(/du=/);

  await page.setViewportSize({ width: 390, height: 844 });
  for (const path of ["/admin/acquisition", "/admin/retention", "/admin/produit"]) {
    await page.goto(path);
    await expectNoHorizontalScroll(page);
  }
});

test("santé technique : composants, jobs en ce moment, latences, Sentry absent dit, déploiement", async ({ page }) => {
  await loginPersona(page, "owner");
  expect((await page.goto("/admin/sante?p=7d"))?.status()).toBe(200);
  await expect(page.getByRole("heading", { level: 1, name: /Santé technique/ })).toBeVisible();
  const infra = page.getByRole("list", { name: "État de l'infrastructure" });
  await expect(infra.getByRole("listitem")).toHaveCount(7);
  await expect(infra.getByRole("button", { name: /^Source/ })).toHaveCount(7);
  // Hors fournisseur anthropic (e2e), la version des modèles n'est pas lue : dite « non mesurée », jamais devinée.
  await expect(infra.getByRole("listitem").filter({ hasText: "Version des modèles" })).toContainText("non mesurée");
  await expect(page.getByLabel("Jobs en ce moment").getByRole("button", { name: /^Source/ })).toHaveCount(6);
  for (const name of ["Jobs terminés (clients)", "Latence du modèle (p95)", "Par type de job", "Latence par site d'appel", "Erreurs (Sentry)", "Déploiement"]) {
    await expect(page.getByRole("heading", { level: 2, name, exact: true })).toBeVisible();
  }
  // Filtre « depuis la génération seule » : dans l'URL, l'interrupteur suit.
  const since = page.getByRole("switch", { name: /Depuis la génération seule/ });
  await expect(since).toHaveAttribute("aria-checked", "false");
  await since.click();
  await expect(page).toHaveURL(/depuis=light/);
  await expect(page.getByRole("switch", { name: /Depuis la génération seule/ })).toHaveAttribute("aria-checked", "true");
  // Pas de jeton Sentry en e2e : la page nomme ce qui manque et le script qui le pose.
  await expect(page.getByText(/SENTRY_API_TOKEN/)).toBeVisible();
  await expect(page.getByText(/setup-sentry-console\.sh/)).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/admin/sante");
  await expectNoHorizontalScroll(page);
});

test("alertes : règles avec leur état, une règle coupée se garde, retour aux défauts, mail de test sans service d'envoi dit", async ({ page }) => {
  await loginPersona(page, "owner");
  expect((await page.goto("/admin/alertes"))?.status()).toBe(200);
  await expect(page.getByRole("heading", { level: 1, name: /Alertes/ })).toBeVisible();
  for (const name of ["E-mails", "Envois", "Règles"]) await expect(page.getByRole("heading", { level: 2, name, exact: true })).toBeVisible();
  // Rien d'imposé : sans OPS_DIGEST_ENABLED, les e-mails sont coupés.
  await expect(page.getByText("E-mails coupés : rien ne part")).toBeVisible();
  await expect(page.getByRole("switch", { name: /Règle active/ })).toHaveCount(11);
  await expect(page.getByText("RESEND_API_KEY absente : aucun mail ne peut partir")).toBeVisible();

  // Un seuil hors bornes est refusé côté page, en nommant le champ ; rien n'est envoyé.
  const stuck = page.getByRole("textbox", { name: "depuis plus de" });
  await stuck.fill("2");
  await page.getByRole("button", { name: "Enregistrer" }).click();
  await expect(page.getByRole("status").filter({ hasText: /jobs bloqués.*hors des bornes/ })).toBeVisible();
  await expect(stuck).toHaveAttribute("aria-invalid", "true");
  await stuck.fill("45");

  // Au clavier, comme un vrai interrupteur : Espace bascule la case.
  await page.getByRole("switch", { name: "Règle active : Remboursements" }).press("Space");
  await page.getByRole("button", { name: "Enregistrer" }).click();
  await expect(page.getByRole("status").filter({ hasText: /^Enregistré/ })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("switch", { name: "Règle active : Remboursements" })).not.toBeChecked();
  await expect(page.getByRole("textbox", { name: "depuis plus de" })).toHaveValue("45");
  await expect(page.getByText("Réglages enregistrés").first()).toBeVisible();

  // L'API refuse aussi, en nommant le champ, et n'enregistre rien.
  const origin = new URL(page.url()).origin;
  expect((await page.request.post("/api/admin/alerts", { data: {} })).status(), "sans Origin : refusé").toBe(403);
  const refused = await page.request.post("/api/admin/alerts", { headers: { origin }, data: { thresholds: { failRate: 5 } } });
  expect(refused.status()).toBe(400);
  expect((await refused.json()).field).toBe("failRate");

  await page.getByRole("button", { name: "Envoyer un test" }).click();
  await expect(page.getByText(/Pas parti : RESEND_API_KEY absente|Patiente une minute/)).toBeVisible();

  await page.getByRole("button", { name: "Revenir aux défauts" }).click();
  await page.getByRole("button", { name: "Oui, revenir aux défauts" }).click();
  await expect(page.getByRole("status").filter({ hasText: /^Enregistré/ })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("switch", { name: "Règle active : Remboursements" })).toBeChecked();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/admin/alertes");
  await expectNoHorizontalScroll(page);
});

test("données : une lecture rend un tableau, une écriture et une table de jetons sont refusées, le SQL reste dans l'URL", async ({ page }) => {
  await loginPersona(page, "owner");
  expect((await page.goto("/admin/donnees"))?.status()).toBe(200);
  await expect(page.getByRole("heading", { level: 1, name: "Données" })).toBeVisible();
  await expect(page.getByText("Choisis un exemple ou écris une requête")).toBeVisible();
  const editor = page.getByRole("textbox", { name: "Requête SQL" });

  await editor.fill("SELECT id, email FROM users ORDER BY id LIMIT 3");
  await editor.press("ControlOrMeta+Enter");
  const table = page.getByRole("region", { name: "Résultat de la requête" });
  await expect(table.getByRole("columnheader", { name: "email" })).toBeVisible();
  await expect(page.getByText(/\d+ lignes? · \d+ ms/)).toBeVisible();
  await expect(page).toHaveURL(/sql=SELECT/);
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "CSV" }).click();
  expect((await download).suggestedFilename()).toMatch(/^cortex-requete-.*\.csv$/);

  // L'annonceur de route de Next a aussi le rôle « alert » : on vise celle de la console.
  const refusal = page.getByRole("alert").filter({ hasText: /\S/ });
  await editor.fill("WITH x AS (DELETE FROM users RETURNING id) SELECT * FROM x");
  await page.getByRole("button", { name: "Exécuter" }).click();
  await expect(refusal).toContainText("Refusée avant d'atteindre la base");
  await expect(refusal).toContainText("« delete »");

  await editor.fill("SELECT * FROM oauth_tokens");
  await page.getByRole("button", { name: "Exécuter" }).click();
  await expect(refusal).toContainText("n'est pas exposée");

  // Un exemple lance sa requête ; la table « users » est listée avec ses colonnes, « accounts » non.
  await page.getByRole("button", { name: "Abonnements par plan et statut" }).click();
  await expect(table.getByRole("columnheader", { name: "statut" }).or(page.getByText("Aucune ligne"))).toBeVisible();
  const tables = page.getByRole("complementary", { name: "Exemples et tables" });
  await expect(tables.getByText("users", { exact: true })).toBeVisible();
  await expect(tables.getByText("accounts", { exact: true })).toHaveCount(0);

  // Recharger garde la requête.
  await page.reload();
  await expect(editor).toHaveValue(/subscriptions/);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/admin/donnees");
  await expectNoHorizontalScroll(page);
});

test("palette ⌘K : ouvrir, chercher, aller à une page en gardant la période ; « g » puis une lettre ; « ? » pour l'aide", async ({ page }) => {
  await loginPersona(page, "owner");
  await page.goto("/admin?p=7d");
  await expect(page.getByRole("heading", { level: 1, name: "Cockpit" })).toBeVisible();
  const palette = page.getByRole("dialog", { name: "Palette de commandes" });
  // Le titre vient du rendu serveur : le raccourci n'écoute qu'après l'hydratation (CI chargée), on réessaie.
  await expect(async () => {
    if (!(await palette.isVisible())) await page.keyboard.press("ControlOrMeta+k");
    await expect(palette).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  await page.keyboard.type("retention");
  await expect(palette.getByRole("option").first()).toHaveText(/Rétention/);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/admin\/retention\?p=7d/);
  await expect(palette).toBeHidden();

  // Un compte : ce qu'on tape part dans la recherche des comptes.
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("alice");
  await palette.getByRole("option", { name: /Chercher un compte/ }).click();
  await expect(page).toHaveURL(/\/admin\/comptes\?q=alice/);

  await page.locator("body").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("g");
  await page.keyboard.press("d");
  await expect(page.getByRole("heading", { level: 1, name: "Données" })).toBeVisible();

  // Un exemple choisi depuis Données remplit l'éditeur et part ; le redemander relance.
  const editor = page.getByLabel("Requête SQL");
  for (let i = 0; i < 2; i++) {
    await editor.fill("SELECT 1 AS rien");
    await page.keyboard.press("ControlOrMeta+k");
    await page.keyboard.type("inscriptions par jour");
    await page.keyboard.press("Enter");
    await expect(editor).toHaveValue(/FROM users/);
    await expect(page.getByRole("region", { name: "Résultat de la requête" }).or(page.getByText(/Aucune ligne/))).toBeVisible();
  }

  await page.locator("body").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("?");
  const help = page.getByRole("dialog", { name: "Raccourcis clavier" });
  await expect(help).toBeVisible();
  // Retour aux commandes : le champ reprend le focus, on peut taper tout de suite.
  await help.getByRole("button", { name: "Commandes" }).click();
  await expect(palette.getByRole("combobox")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(palette).toBeHidden();

  // Raccourcis à une touche coupés : « g » puis « c » ne fait plus rien, ⌘K reste.
  await page.keyboard.press("?");
  await help.getByRole("checkbox", { name: /Raccourcis à une touche/ }).uncheck();
  await page.keyboard.press("Escape");
  await page.keyboard.press("g");
  await page.keyboard.press("c");
  await expect(page.getByRole("heading", { level: 1, name: "Données" })).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  await expect(palette).toBeVisible();
  await page.keyboard.press("Escape");

  // Au téléphone, pas de clavier : le bouton du haut ouvre la palette.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: /Rechercher une page/ }).click();
  await expect(palette).toBeVisible();
});

test("un autre compte reçoit un 404 sur chaque page et chaque API", async ({ page }) => {
  await loginPersona(page, `admin-other-${Date.now()}`);
  for (const path of PAGES) expect((await page.goto(path))?.status(), path).toBe(404);
  for (const path of APIS) expect((await page.request.get(path)).status(), path).toBe(404);
  expect((await page.request.post("/api/admin/refresh")).status()).toBe(404);
  expect((await page.goto("/admin/comptes/owner"))?.status()).toBe(404);
  const grant = await page.request.post("/api/admin/accounts/owner/grant", { data: { credits: 5, reason: "essai", nonce: "nonce-e2e-404" } });
  expect(grant.status(), "offrir des crédits : 404 pour un autre compte").toBe(404);
  expect((await page.request.post("/api/admin/alerts", { data: { muted: ["stuck"] } })).status(), "réglages des alertes").toBe(404);
  expect((await page.request.post("/api/admin/alerts/test", { data: {} })).status(), "mail de test").toBe(404);
  expect((await page.request.post("/api/admin/sql", { data: { sql: "SELECT email FROM users" } })).status(), "requête SQL").toBe(404);
  // Une méthode que la route n'a pas : 404 aussi, pas 405 (qui dirait que la route existe).
  expect((await page.request.get("/api/admin/alerts")).status(), "GET sur une route POST").toBe(404);
  expect((await page.request.fetch("/api/admin/refresh", { method: "OPTIONS" })).status(), "OPTIONS").toBe(404);
});

test("un visiteur anonyme reçoit aussi un 404 (ni redirection vers /login, ni 401)", async ({ page }) => {
  for (const path of PAGES) {
    expect((await page.goto(path))?.status(), path).toBe(404);
    expect(page.url()).not.toContain("/login");
  }
  for (const path of APIS) expect((await page.request.get(path)).status(), path).toBe(404);
  expect((await page.request.post("/api/admin/alerts", { data: {} })).status()).toBe(404);
  expect((await page.request.post("/api/admin/sql", { data: { sql: "SELECT 1" } })).status()).toBe(404);
});
