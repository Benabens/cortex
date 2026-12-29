import { defineConfig, devices } from "@playwright/test";
import { baseURL, googleBaseURL, localPort as port, remoteBaseURL, smokeBaseURL } from "./e2e/base-url";
import { REVIEW_E2E_EMAIL, reviewE2eHash } from "./e2e/review-credentials";

const e2eDatabaseUrl = process.env.E2E_DATABASE_URL;
// Tests visant un site DÉJÀ en ligne — vrai Google et smoke de la prod, ou preview d'une PR
// (E2E_BASE_URL) : aucun serveur local.
const external = process.env.E2E_GOOGLE_ONLY === "1" || process.env.E2E_EXTERNAL === "1" || !!remoteBaseURL;

export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.spec.ts",
  fullyParallel: false,
  workers: process.env.CI ? 1 : undefined,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  retries: process.env.CI ? 1 : 0,
  reporter: [["html", { open: "never" }], ["list"]],
  // Langue du navigateur : français, comme les libellés que cherchent les parcours (l'app suit
  // Accept-Language). e2e/i18n.spec.ts change de langue lui-même.
  use: { baseURL, locale: "fr-FR", trace: "retain-on-failure", screenshot: "only-on-failure",
    // Machine sans accès au CDN de Playwright (scripts/ci-cloud.sh) : Chrome déjà installé.
    ...(process.env.E2E_CHROMIUM ? { launchOptions: { executablePath: process.env.E2E_CHROMIUM } } : {}) },
  webServer: external ? undefined : [{
    command: `tsx e2e/reset-runtime.ts && npm run build && npm run start -- --hostname 127.0.0.1 --port ${port}`,
    url: `http://localhost:${port}/api/health`, reuseExistingServer: !process.env.CI, timeout: 300_000,
    env: {
      ...process.env,
      AUTH_ENABLED: "1", AUTH_SECRET: "e2e-only-secret-not-for-production", AUTH_URL: baseURL,
      E2E_TEST_AUTH: "1", E2E_TEST_RUN: "1", E2E_ALLOW_LOCAL_POSTGRES: e2eDatabaseUrl ? "1" : "0", DB_DRIVER: e2eDatabaseUrl ? "postgres" : "sqlite",
      ...(e2eDatabaseUrl ? { DATABASE_URL: e2eDatabaseUrl } : {}), CORTEX_DATA_DIR: `${process.cwd()}/e2e/.runtime/data`,
      STORAGE_MIN_FREE_PERCENT: "0",
      LLM_PROVIDER: "openai-compatible", LLM_BASE_URL: `${baseURL}/api/e2e-llm`, LLM_API_KEY: "e2e-hermetic",
      LLM_MODEL_OPUS: "e2e", LLM_MODEL_SONNET: "e2e", LLM_MODEL_HAIKU: "e2e", LLM_MAX_RETRIES: "0",
      MCP_ENABLED: "1", PUSH_ENABLED: "1", BILLING_ENABLED: "1", SIGNUP_FREE_CREDITS: "0",
      // Dossier de l'ordinateur lu par l'app (local-first) : e2e/dossier-local.spec.ts.
      CORTEX_LOCAL_FOLDER: "1",
      AUTH_EMAIL_ENABLED: "1", AUTH_EMAIL_ENDPOINT: "http://127.0.0.1:3211/capture",
      CORTEX_OWNER_EMAIL: "owner@e2e.cortex.test", RATE_LIMIT_PER_MIN: "unlimited",
      // Sélecteur de cours à 12 cours (e2e/selecteur-cours.spec.ts) : au-delà des 10 créations par heure de la prod.
      MAX_COURSES_CREATED_PER_HOUR: "unlimited",
      // Connexion relecteur (e2e/review-login.spec.ts) : identifiants inventés pour le banc.
      REVIEW_LOGIN_EMAIL: REVIEW_E2E_EMAIL, REVIEW_LOGIN_PASSWORD_HASH: reviewE2eHash(),
    },
  }, {
    command: "tsx e2e/mail-receiver.ts", url: "http://127.0.0.1:3211/health",
    reuseExistingServer: !process.env.CI, timeout: 30_000,
  }],
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] }, grepInvert: /@google|@smoke/ },
    { name: "iphone", use: { ...devices["iPhone 13"], browserName: "chromium" }, grep: /@principal/, grepInvert: /@google/ },
    // Safari de bureau : parcours étiquetés @webkit (sélecteur de cours en verre). À la main :
    // `npx playwright install webkit && npx playwright test --project=webkit`.
    { name: "webkit", use: { ...devices["Desktop Safari"] }, grep: /@webkit/, grepInvert: /@google|@smoke/ },
    { name: "google", use: { channel: "chrome", baseURL: googleBaseURL }, grep: /@google\b/ },
    { name: "google-redirect", use: { ...devices["Desktop Chrome"], baseURL: googleBaseURL }, grep: /@googleredirect/ },
    // Après chaque déploiement de la prod (post-deploy.yml) : lecture seule, voir e2e/smoke.spec.ts.
    { name: "smoke", use: { ...devices["Desktop Chrome"], baseURL: smokeBaseURL }, grep: /@smoke/ },
  ],
});
