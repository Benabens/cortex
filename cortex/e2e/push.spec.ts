import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, request, test, type Page } from "@playwright/test";
import { baseURL } from "./base-url";
import { expectNoHorizontalScroll, loginPersona } from "./helpers";
import { minimalPdf } from "./i18n-helpers";

/**
 * `cortex push` (docs/PUSH.md), sur le vrai serveur — un jeton créé sur la page Compte sert à
 * envoyer un PDF en HTTP sans session ; le fichier est rangé puis indexé ; le jeton révoqué dans la page est
 * refusé à l'appel suivant. Puis la commande elle-même, installée par la ligne affichée, dans un $HOME temporaire
 * et sans trousseau.
 */
const shot = async (page: Page, name: string) => {
  if (process.env.E2E_SHOTS_DIR) await page.locator("section[aria-labelledby=push-title]").screenshot({ path: `${process.env.E2E_SHOTS_DIR}/push-${name}.png` });
};

test("jeton créé dans la page Compte, fichier envoyé et indexé, jeton révoqué", async ({ page }) => {
  await loginPersona(page, `push-${Date.now()}`);
  await page.goto("/compte");
  const card = page.getByRole("region", { name: "Envoyer un dossier depuis ton ordinateur" });
  await expect(card.getByText("Aucun jeton pour l'instant.")).toBeVisible();
  await shot(page, "vide-1280");
  await card.getByLabel("Nom du jeton").fill("Portable de test");
  await card.getByRole("button", { name: "Créer un jeton" }).click();
  const token = (await card.locator("#push-token").innerText()).trim();
  expect(token).toMatch(/^cx_push_/);
  await expect(card.getByText("cortex login")).toBeVisible();
  await shot(page, "cree-1280");
  await page.setViewportSize({ width: 390, height: 844 });
  await expectNoHorizontalScroll(page);
  await shot(page, "cree-390");
  await card.getByRole("button", { name: "J'ai copié le jeton" }).click();
  await expect(card.getByText(token)).toHaveCount(0);
  await shot(page, "liste-390");

  const course = await page.evaluate(async () => {
    const r = await fetch("/api/courses", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: `Envoi fictif ${Date.now().toString(36)}` }) });
    return ((await r.json()) as { id?: string; course?: { id: string } });
  });
  const api = await request.newContext({ baseURL, extraHTTPHeaders: { authorization: `Bearer ${token}` } });
  const courses = ((await (await api.get("/api/push/courses")).json()) as { courses: Array<{ id: string }> }).courses;
  const id = course.id ?? course.course!.id;
  expect(courses.map((c) => c.id)).toContain(id);

  const pdf = minimalPdf();
  const file = { path: "cours/chapitre-1.pdf", size: pdf.length, sha256: crypto.createHash("sha256").update(pdf).digest("hex") };
  expect((await (await api.post(`/api/push/courses/${id}/plan`, { data: { files: [file] } })).json()).send).toBe(1);
  const up = await (await api.post(`/api/push/courses/${id}/uploads`, { data: file })).json();
  const last = await api.put(`/api/push/uploads/${up.id}/parts/0`, { data: pdf, headers: { "content-type": "application/octet-stream" } });
  expect(last.status(), await last.text()).toBe(200);
  expect((await last.json()).status).toBe("stored");
  expect((await (await api.post(`/api/push/courses/${id}/finish`)).json()).indexing).toBe("started");
  await expect.poll(async () => (await (await api.get(`/api/push/courses/${id}/indexing`)).json()).indexing, { timeout: 60_000 }).toBe("up_to_date");
  expect((await (await api.post(`/api/push/courses/${id}/plan`, { data: { files: [file] } })).json()).unchanged).toBe(1);

  // Le jeton n'ouvre rien d'autre.
  for (const path of ["/api/courses", "/api/account/push-tokens"]) {
    const r = await api.get(path, { maxRedirects: 0 });
    expect(r.status(), path).toBeGreaterThanOrEqual(300);
  }

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.reload();
  await expect(card.getByText(/utilisé le/)).toBeVisible();
  await shot(page, "liste-1280");
  await card.getByRole("button", { name: "Révoquer le jeton Portable de test" }).click();
  await expect(card.getByText("Aucun jeton pour l'instant.")).toBeVisible();
  const refused = await api.get("/api/push/courses");
  expect(refused.status()).toBe(401);
  expect((await refused.json()).error).toBe("push_token_invalid");
  await api.dispose();
});

/** Un shell avec le $HOME temporaire : ni les fichiers de cet ordinateur, ni son trousseau. */
function shell(home: string, line: string, input = ""): Promise<{ code: number | null; out: string }> {
  return new Promise((done) => {
    const env = { HOME: home, PATH: `${home}/.local/bin:${path.dirname(process.execPath)}:/usr/bin:/bin`, LANG: "fr_FR.UTF-8", CORTEX_TOKEN_STORE: "file" };
    const c = spawn("/bin/sh", ["-c", line], { env: env as unknown as NodeJS.ProcessEnv, cwd: home });
    let out = "";
    c.stdout.on("data", (d) => { out += d; });
    c.stderr.on("data", (d) => { out += d; });
    c.on("close", (code) => done({ code, out }));
    c.stdin.end(input);
  });
}

test("la commande installée par la ligne affichée se connecte, envoie un dossier, puis n'envoie plus rien", async ({ page }) => {
  await loginPersona(page, `push-cli-${Date.now()}`);
  await page.goto("/compte");
  const name = `Machines fictives ${Date.now().toString(36)}`;
  await page.evaluate(async (n) => {
    await fetch("/api/courses", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: n }) });
  }, name);
  const card = page.getByRole("region", { name: "Envoyer un dossier depuis ton ordinateur" });
  await card.getByText("Installer et utiliser la commande").click();
  await expect(card.getByText("cortex login")).toBeVisible();
  await shot(page, "etapes-1280");
  await card.getByLabel("Nom du jeton").fill("Portable de test");
  await card.getByRole("button", { name: "Créer un jeton" }).click();
  const token = (await card.locator("#push-token").innerText()).trim();
  const install = (await card.locator("#push-install").innerText()).trim();

  const home = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-e2e-push-"));
  try {
    const installed = await shell(home, install);
    expect(installed.code, installed.out).toBe(0);
    const login = await shell(home, "cortex login", token);
    expect(login.code, login.out).toBe(0);
    const folder = path.join(home, name);
    for (const f of ["cours/chapitre 1.pdf", "ressources/livre.pdf"]) {
      fs.mkdirSync(path.dirname(path.join(folder, f)), { recursive: true });
      fs.writeFileSync(path.join(folder, f), minimalPdf());
    }
    fs.appendFileSync(path.join(folder, "ressources/livre.pdf"), "\n% autre fichier");
    const line = `cortex push '${folder}' --json`;
    const first = await shell(home, line);
    expect(first.code, first.out).toBe(0);
    expect(JSON.parse(first.out)).toMatchObject({ sent: 1, ignored: 1, indexing: "started" });
    const second = await shell(home, line);
    expect(JSON.parse(second.out)).toMatchObject({ exit_code: 0, sent: 0, unchanged: 1, sent_bytes: 0 });
    for (const r of [installed, login, first, second]) expect(r.out).not.toContain(token);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});
