import { test, expect, type Page } from "@playwright/test";
import { loginPersona } from "./helpers";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";

async function api<T>(page: Page, path: string, init: RequestInit = {}): Promise<{ status: number; body: T }> {
  return page.evaluate(async ({ path, init }) => {
    const response = await fetch(path, { ...init, headers: { "content-type": "application/json", ...(init.headers ?? {}) } });
    return { status: response.status, body: await response.json() };
  }, { path, init });
}

/** Le job fini (status done), interrogé comme le fait la page ; échoue s'il rate ou dépasse 2 min. */
async function finishedJob<T>(page: Page, jobId: number, course: string): Promise<T> {
  let job: { status: string } & T = { status: "queued" } as { status: string } & T;
  await expect.poll(async () => {
    job = (await api<{ status: string } & T>(page, `/api/jobs/${jobId}?course=${encodeURIComponent(course)}`)).body;
    return job.status;
  }, { timeout: 120_000, intervals: [1_000] }).toMatch(/^(done|failed|canceled)$/);
  expect(job.status).toBe("done");
  return job;
}

function minimalPdf(): Buffer {
  const stream = "BT /F1 12 Tf 30 100 Td (Annale integrales E2E) Tj ET\n";
  const objects = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n",
    `4 0 obj\n<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}endstream\nendobj\n`,
    "5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
  ];
  let text = "%PDF-1.4\n", offset = text.length; const offsets = [0];
  for (const object of objects) { offsets.push(offset); text += object; offset += object.length; }
  const xref = offset;
  text += `xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map((n) => `${String(n).padStart(10, "0")} 00000 n `).join("\n")}\n`;
  text += `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(text);
}

test("@principal onboarding complet, PDF, préparation, drill, correction et examen blanc", async ({ page }) => {
  await loginPersona(page, "owner");
  await page.goto("/cours/nouveau");
  const courseName = `Analyse E2E ${Date.now()}`;
  await page.getByRole("textbox").first().fill(courseName);
  await page.getByRole("button", { name: "Créer le cours" }).click();
  await expect(page).toHaveURL(/\/sources/);

  const pdf = minimalPdf();
  await page.locator('input[type="file"]').first().setInputFiles({ name: "annale-e2e.pdf", mimeType: "application/pdf", buffer: pdf });
  await expect(page.getByText(/fichier.*ingéré/i)).toBeVisible();
  await page.getByRole("button", { name: "Préparer le cours" }).click();
  await expect(page.getByText(/Cours préparé/i)).toBeVisible();
  const catalog = await api<{ courses: Array<{ id: string; name: string }> }>(page, "/api/courses");
  const course = catalog.body.courses.find((item) => item.name === courseName)?.id; expect(course).toBeTruthy();

  // Exercice ciblé et correction : des jobs (lib/drill-job, lib/check-job), lus une fois finis sur /api/jobs/<id>.
  const drillStart = await api<{ jobId: number }>(page, `/api/drill?course=${encodeURIComponent(course!)}`, { method: "POST", body: JSON.stringify({ concept: "intégrales" }) });
  expect(drillStart.status).toBe(200);
  const drill = await finishedJob<{ drill: { statement_html: string } }>(page, drillStart.body.jobId, course!);
  expect(drill.drill.statement_html).toContain("Calcule");
  const checkStart = await api<{ jobId: number }>(page, `/api/check-solution?course=${encodeURIComponent(course!)}`, { method: "POST", body: JSON.stringify({ statement: "Calcule ∫₀¹ x dx", answer: "1" }) });
  expect(checkStart.status).toBe(200);
  const correction = await finishedJob<{ check: { verdict: string } }>(page, checkStart.body.jobId, course!);
  expect(correction.check.verdict).toBe("wrong");
  const exam = await api<{ ok: boolean }>(page, `/api/exams/generate?dry=1&course=${encodeURIComponent(course!)}`, { method: "POST", body: "{}" });
  expect(exam.status).toBe(200); expect(exam.body.ok).toBeTruthy();
  await page.goto("/examens"); await expect(page.getByRole("heading", { name: "Examens prêts" })).toBeVisible();
});

test("@principal importe un dossier de 60 Mo par fichiers bornés et signale un fichier trop gros", async ({ page }) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-folder-e2e-"));
  try {
    const chapter = path.join(root, "chapitre-1");
    const scans = path.join(root, "scans");
    fs.mkdirSync(chapter); fs.mkdirSync(scans);
    for (let index = 0; index < 4; index++) {
      const destination = index < 2 ? chapter : scans;
      fs.writeFileSync(path.join(destination, `notes-${index}.txt`), Buffer.alloc(15 * 1024 * 1024, 0x61 + index));
    }
    fs.writeFileSync(path.join(root, ".DS_Store"), "ignoré");

    await loginPersona(page, "owner");
    await page.goto("/cours/nouveau");
    await page.getByRole("textbox").first().fill(`Dossier E2E ${Date.now()}`);
    await page.getByRole("button", { name: "Créer le cours" }).click();
    const folder = page.getByLabel("Dossier de cours à importer");
    await page.route("**/api/sources/import?**", async (route) => {
      if (new URL(route.request().url()).searchParams.get("action") === "finish") {
        await new Promise((resolve) => setTimeout(resolve, 3_000));
      }
      await route.continue();
    });
    await folder.setInputFiles(root);
    await expect(page.getByText(/Envoi de 4\/4 fichiers/)).toBeVisible();
    await expect(page.getByText(/4 fichiers déposés/)).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText(/Dossier ingéré/)).toBeVisible({ timeout: 60_000 });
    await page.getByRole("radio", { name: /note 2/i }).click();
    // Le nom affiché est lisible (« Notes 2 ») ; le nom du fichier reste celui du lien qui l'ouvre.
    await expect(page.getByRole("link", { name: /Voir notes-2\.txt/ })).toBeVisible();

    const oversized = path.join(root, "trop-gros.pdf");
    fs.writeFileSync(oversized, Buffer.alloc(30 * 1024 * 1024 + 1));
    await folder.setInputFiles(root);
    await expect(page.getByText(/trop-gros\.pdf.*30 Mo maximum par fichier/)).toBeVisible();

    await page.getByRole("button", { name: "Préparer le cours" }).click();
    await expect(page.getByText(/Cours préparé/)).toBeVisible({ timeout: 60_000 });
    await page.goto("/programme");
    await expect(page.getByRole("heading", { name: "Programme" })).toBeVisible();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("@principal importe les sources d'une archive Moodle de 80 Mo dans un dossier", async ({ page }) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-zip-e2e-"));
  try {
    const zip = new JSZip();
    zip.file("Analyse 3/polycopie.pdf", minimalPdf());
    zip.file("Analyse 3/series/serie-1.txt", "Exercice E2E sur les intégrales.");
    zip.file("Analyse 3/__MACOSX/._polycopie.pdf", "metadata");
    zip.file("export-moodle.bin", Buffer.alloc(80 * 1024 * 1024), { compression: "STORE" });
    const archivePath = path.join(root, "export-moodle.zip");
    await new Promise<void>((resolve, reject) => {
      zip.generateNodeStream({ streamFiles: true, compression: "DEFLATE" })
        .pipe(fs.createWriteStream(archivePath))
        .on("finish", resolve)
        .on("error", reject);
    });
    expect(fs.statSync(archivePath).size).toBeGreaterThan(79 * 1024 * 1024);

    await loginPersona(page, "owner");
    await page.goto("/cours/nouveau");
    await page.getByRole("textbox").first().fill(`Archive Moodle E2E ${Date.now()}`);
    await page.getByRole("button", { name: "Créer le cours" }).click();
    await page.getByLabel("Dossier de cours à importer").setInputFiles(root);
    await expect(page.getByText(/2 fichiers déposés/)).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText(/Dossier ingéré/)).toBeVisible({ timeout: 60_000 });
    await page.getByRole("radio", { name: /série/i }).click();
    await expect(page.getByRole("link", { name: /Voir serie-1\.txt/ })).toBeVisible();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("annales de plus de 10 Mo puis de plus de 32 Mo en un envoi : passent le proxy sans troncature", async ({ page }) => {
  // Prod, 13/11/2026 : « Request body exceeded 10MB » puis 400 au bout de 30 s. Le
  // proxy tronquait le corps sous le plafond de la route (annales : 64 Mio).
  const annale = (name: string, mb: number) => ({
    name, mimeType: "text/plain",
    buffer: Buffer.alloc(mb * 1024 * 1024, "Annale intégrales E2E, exercice 1. "),
  });
  await loginPersona(page, "owner");
  await page.goto("/cours/nouveau");
  await page.getByRole("textbox").first().fill(`Annales lourdes E2E ${Date.now()}`);
  await page.getByRole("button", { name: "Créer le cours" }).click();
  await expect(page).toHaveURL(/\/sources/);
  const drop = page.locator('input[type="file"]').first();
  // Déposer une annale est gratuit, dit avant le dépôt ; relire son format est proposé après, à la demande.
  await expect(page.getByTestId("annale-cost")).toContainText("Le dépôt est gratuit");

  const single = page.waitForResponse((r) => r.url().includes("/api/refs/upload"));
  await drop.setInputFiles([annale("annale-12mo.txt", 12)]);
  expect((await single).status()).toBe(200);
  await expect(page.getByText("1 fichier ingéré.")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole("button", { name: /^Relire le format/ })).toBeVisible();

  const pair = page.waitForResponse((r) => r.url().includes("/api/refs/upload"));
  await drop.setInputFiles([annale("annale-2024.txt", 20), annale("annale-2025.txt", 20)]);
  expect((await pair).status()).toBe(200);
  await expect(page.getByText("2 fichiers ingérés.")).toBeVisible({ timeout: 60_000 });
});

test("nouveau compte à 0 crédit : import et consultation gratuits, préparation et génération paywallées", async ({ page }) => {
  await loginPersona(page, `nocredit-${Date.now()}`);
  const normal = await api<{ quotas: { gen: number | null }; balance: number }>(page, "/api/billing");
  expect(normal.body.balance).toBe(0); expect(normal.body.quotas.gen).not.toBeNull();
  const created = await api<{ course: { id: string } }>(page, "/api/courses", { method: "POST", body: JSON.stringify({ name: `Cours sans crédit ${Date.now()}` }) });
  expect(created.status).toBe(201);

  const imported = await page.request.post(`/api/sources/add?course=${encodeURIComponent(created.body.course.id)}&category=lecture`, {
    multipart: { file: { name: "cours.txt", mimeType: "text/plain", buffer: Buffer.from("Cours E2E sur les limites et les intégrales.") } },
  });
  expect(imported.status()).toBe(200);
  const catalog = await api<{ courses: unknown[] }>(page, "/api/courses");
  expect(catalog.status).toBe(200); expect(catalog.body.courses.length).toBeGreaterThan(0);

  await page.goto(`/sources?course=${encodeURIComponent(created.body.course.id)}`);
  // Le bouton est coupé AVANT le clic, l'encart d'achat dit pourquoi (même verdict que la route).
  await expect(page.getByRole("button", { name: "Préparer le cours" })).toBeDisabled();
  // Encart dans la page (pas une boîte modale) : annoncé comme statut.
  // Le manque en crédits (coût de la préparation − solde 0), puis les deux façons de recharger.
  const paywall = page.getByRole("status").filter({ hasText: "Il te manque 2 crédits" });
  await expect(paywall).toBeVisible();
  await expect(paywall).toContainText("Cette génération coûte 2 crédits, ton solde est de 0.");
  await expect(paywall.getByRole("link", { name: "Acheter un pack" })).toHaveAttribute("href", "/compte#offre-credits_10");
  await expect(paywall.getByRole("link", { name: "Passer au Pro" })).toHaveAttribute("href", "/compte#offre-pro_monthly");

  // Mon usage : mêmes chiffres que le bouton (GET /api/usage), aucun montant en dollars.
  await page.goto("/compte#usage");
  const usage = page.locator("#usage");
  await expect(usage.getByRole("heading", { name: "Mon usage" })).toBeVisible();
  await expect(usage.locator('[data-kind="prepare"]')).toContainText("Il te faut 2 crédits");
  await expect(usage.locator('[data-limit="credits"]')).toContainText("0 crédits");
  await expect(usage).not.toContainText("$");

  // Refus au clic (course entre deux onglets) : le manque en chiffres et les liens de l'app, pas seulement la phrase.
  const denied = await api<{ error: string; needed: number; balance: number; cost: number; links: { packs: string; pro: string } }>(page, `/api/exams/generate?course=${encodeURIComponent(created.body.course.id)}`, { method: "POST", body: "{}" });
  expect(denied.status).toBe(402); expect(denied.body.error).toMatch(/12 crédit/i);
  expect([denied.body.needed, denied.body.balance, denied.body.cost]).toEqual([12, 0, 12]);
  expect(denied.body.links).toEqual({ packs: "/compte#offre-credits_10", pro: "/compte#offre-pro_monthly" });

  await page.context().clearCookies(); await loginPersona(page, "owner");
  const owner = await api<{ quotas: { gen: number | null; assist: number | null; ingest: number | null } }>(page, "/api/billing");
  expect(owner.body.quotas).toEqual({ gen: null, assist: null, ingest: null });
});

test("suppression du compte déconnecte et efface l'accès", async ({ page }) => {
  await loginPersona(page, `delete-${Date.now()}`);
  await page.goto("/compte");
  await page.getByRole("button", { name: "Supprimer mon compte" }).click();
  await page.getByLabel(/Pour confirmer/).fill("SUPPRIMER");
  await page.getByRole("button", { name: "Supprimer définitivement" }).click();
  await expect(page).toHaveURL(/\/login|\/$/);
  const response = await page.request.get("/api/courses"); expect(response.status()).toBe(401);
});

test("un visiteur sans session ne peut pas appeler les API privées", async ({ request }) => {
  expect((await request.get("/api/courses")).status()).toBe(401);
});
