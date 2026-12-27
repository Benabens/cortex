import { expect, test } from "@playwright/test";
import { loginPersona } from "./helpers";

/**
 * Relances, le parcours complet avec un FAUX transport (app/api/e2e-relances : le vrai passage
 * d'envoi, mais le mail reste en mémoire du serveur de banc, rien ne quitte la machine) :
 * un fait (inscription) → une ligne « À venir » → valider → faux envoi → journal → fiche de
 * l'étudiant → désinscription par le lien signé (la page seule ne change rien, le bouton oui).
 */
test("relances : un fait, À venir, valider, faux envoi, journal, fiche, désinscription", async ({ page, browser, baseURL }) => {
  test.setTimeout(120_000);
  const origin = new URL(baseURL ?? "http://localhost:3000").origin;
  const bench = (data: Record<string, unknown>) => page.request.post("/api/e2e-relances", { data, headers: { origin } });

  await loginPersona(page, "owner");
  expect((await page.goto("/admin/relances"))?.status()).toBe(200);
  await expect(page.getByRole("heading", { level: 1, name: "Relances" })).toBeVisible();

  // L'interrupteur d'abord : seuls les faits postérieurs à la première mise en marche appellent un mail.
  const start = page.getByRole("button", { name: /Mettre en marche|Reprendre les envois/ }).first();
  if (await start.isVisible()) {
    await start.click();
    const confirm = page.getByRole("group", { name: "Première mise en marche" });
    if (await confirm.isVisible().catch(() => false)) await confirm.getByRole("button", { name: "Mettre en marche" }).click();
  }
  await expect(page.getByRole("button", { name: "Tout mettre en pause" })).toBeVisible();

  // Le fait : un étudiant s'inscrit maintenant.
  const created = await bench({ action: "student" });
  expect(created.status()).toBe(200);
  const student = (await created.json()) as { id: string; name: string; email: string };

  // À venir : « Premier cours » attend l'accord (mode « Avec mon accord » au premier démarrage).
  await page.reload();
  await expect(page.getByRole("tab", { name: /À venir/ })).toHaveAttribute("aria-selected", "true");
  const row = page.getByRole("listitem").filter({ hasText: student.name }).filter({ hasText: "Premier cours" })
    .filter({ has: page.getByRole("button", { name: "Valider", exact: true }) });
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: "Valider", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: `Validé pour ${student.name}` })).toBeVisible();

  // Le passage d'envoi, à l'heure prévue, avec le faux transport.
  const ticked = await bench({ action: "tick", userId: student.id });
  expect(ticked.status()).toBe(200);
  const tick = (await ticked.json()) as {
    rule: string; report: { live: boolean; sent: number };
    mails: Array<{ to: string; subject: string; listUnsubscribe: string | null; listUnsubscribePost: string | null; unsubscribePage: string | null }>;
  };
  expect(tick.rule).toBe("premier_cours");
  expect(tick.report.live).toBe(true);
  const mail = tick.mails.find((m) => m.to === student.email);
  expect(mail, "un mail pour l'étudiant, et un seul").toBeTruthy();
  expect(tick.mails.filter((m) => m.to === student.email)).toHaveLength(1);
  expect(mail!.listUnsubscribe).toMatch(/^<https?:\/\/[^>]+\/api\/relances\/desinscription\?t=[^>]+>$/);
  expect(mail!.listUnsubscribePost).toBe("List-Unsubscribe=One-Click");
  expect(mail!.unsubscribePage).toMatch(/\/desinscription\?t=/);

  // Un second passage ne renvoie rien.
  // Rien de prévu (409, réponse texte) ou un passage qui n'envoie rien.
  const againRes = await bench({ action: "tick", userId: student.id });
  if (againRes.status() === 409) expect(await againRes.text()).toContain("rien de prévu");
  else expect(((await againRes.json()) as { mails?: unknown[] }).mails ?? []).toHaveLength(0);

  // Journal : le mail parti.
  await page.reload();
  await page.getByRole("tab", { name: "Journal" }).click();
  await page.getByRole("searchbox", { name: "Chercher dans le journal" }).fill(student.name);
  const panel = page.getByRole("tabpanel");
  const entry = panel.getByRole("listitem").filter({ hasText: student.name }).filter({ hasText: "Premier cours" });
  await expect(entry.first()).toBeVisible();
  await expect(entry.first()).toContainText("Parti");

  // Fiche de l'étudiant : un mail en tout.
  await entry.first().getByRole("button").click();
  const drawer = page.getByRole("dialog", { name: student.name });
  await expect(drawer).toBeVisible();
  await expect(drawer.getByRole("region", { name: "Mails reçus" })).toContainText("1 mail en tout");
  await drawer.getByRole("button", { name: "Fermer" }).click();
  await expect(drawer).toBeHidden();

  // Désinscription, sans session : ouvrir le lien ne change rien, le bouton désinscrit.
  const outside = await browser.newContext();
  const visitor = await outside.newPage();
  await visitor.goto(mail!.unsubscribePage!);
  await expect(visitor.getByRole("heading", { name: "Ne plus recevoir de conseils ?" })).toBeVisible();
  let prefs = (await (await bench({ action: "prefs", userId: student.id })).json()) as { prefs: { tipsOffAt: number | null } | null };
  expect(prefs.prefs?.tipsOffAt ?? null, "un GET seul ne désinscrit pas").toBeNull();
  await visitor.getByRole("button", { name: "Oui, ne plus en recevoir" }).click();
  await expect(visitor.getByRole("heading", { name: "C'est fait : plus de conseils." })).toBeVisible();
  prefs = (await (await bench({ action: "prefs", userId: student.id })).json()) as { prefs: { tipsOffAt: number | null } | null };
  expect(prefs.prefs?.tipsOffAt).toEqual(expect.any(Number));
  await outside.close();
});
