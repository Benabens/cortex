/**
 * COÛT ANNONCÉ ET SOLDE INSUFFISANT — ce que l'étudiant voit avant et après le clic :
 *  - GET /api/usage donne le coût en crédits de CHAQUE type lançable (sans `kind`, par type ;
 *    avec `kind`, pour la composition exacte), lu dans la grille (CREDITS_COST_JSON), jamais en dur ;
 *  - un refus pour solde rend, en plus du message, `needed` (ce qui manque), `balance`, `cost`
 *    et les liens d'achat de l'app ; le verdict affiché avant le clic porte le même manque ;
 *  - le propriétaire ne voit aucun coût.
 * Postgres réel (PGlite), facturation active.
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { NextRequest } from "next/server";

const ENV: Record<string, string> = {
  DB_DRIVER: "postgres",
  DATABASE_URL: "pglite://memory",
  BILLING_ENABLED: "1",
  SIGNUP_FREE_CREDITS: "0",
  DAILY_GEN_QUOTA: "unlimited",
  DAILY_ASSIST_QUOTA: "unlimited",
  RATE_LIMIT_PER_USER_MIN: "unlimited",
  MAX_ACTIVE_JOBS: "unlimited",
  AI_BUDGET_MARGIN: "unlimited",
  CREDITS_COST_JSON: JSON.stringify({ exam: 30, qcm: 18, exercise: 8, "lab-exercise": 8, prepare: 4, format: 1.5, blueprint: 1, assist: 0.5 }),
  CORTEX_OWNER_USER_ID: "boss",
};
Object.assign(process.env, ENV);

import { runWithCourse } from "../db/client";
import { runWithUser } from "../db/context";

let credits: typeof import("../lib/billing/credits");
let limits: typeof import("../lib/billing/limits");

before(async () => {
  delete process.env.CORTEX_USER;
  const { ensureCoursesLoaded } = await import("../lib/courses");
  await ensureCoursesLoaded();
  credits = await import("../lib/billing/credits");
  limits = await import("../lib/billing/limits");
});
after(async () => {
  const { closePostgres } = await import("../db/driver-postgres");
  await closePostgres?.();
  for (const k of Object.keys(ENV)) delete process.env[k];
});

const inMl = <T,>(user: string, fn: () => Promise<T>) => runWithUser(user, () => runWithCourse("ml", fn));

async function usage(user: string, kind?: string): Promise<import("../lib/billing/limits-text").UsageLimits> {
  const { GET } = await import("../app/api/usage/route");
  const url = `http://localhost/api/usage${kind ? `?kind=${encodeURIComponent(kind)}` : ""}`;
  const res = await inMl(user, () => GET(new NextRequest(url, { headers: { "x-cortex-user": user } })));
  assert.equal(res.status, 200, `GET ${url}`);
  return res.json() as never;
}

test("GET /api/usage : le coût de chaque type lançable, tel que la grille le facture", async () => {
  await credits.addTransaction("ana", 100 * 100, "purchase", "purchase:ana");
  const all = await usage("ana");
  // Valeurs de la grille posée plus haut (CREDITS_COST_JSON), pas recalculées par le code.
  const expected = { exam: 30, qcm: 18, exercise: 8, prepare: 4, check: 0.5, drill: 0.5, hint: 0, series: 4, figure: 0.5 };
  for (const [kind, cost] of Object.entries(expected)) {
    assert.equal(all.generations[kind as keyof typeof all.generations].costCredits, cost, `coût de ${kind}`);
  }
  // Avec `kind` : la composition exacte, y compris les types que seule l'app lance.
  const exact = { exam: 30, qcm: 18, exercise: 8, "lab-exercise": 8, prepare: 4, format: 1.5, blueprint: 1, drill: 0.5, check: 0.5 };
  for (const [kind, cost] of Object.entries(exact)) {
    const one = await usage("ana", kind);
    assert.equal(one.check?.costCredits, cost, `coût exact de ${kind}`);
    assert.equal(one.check?.allowed, true);
    assert.equal(one.check?.shortfall, null, "solde suffisant : aucun manque");
  }
});

test("solde insuffisant : le verdict avant le clic donne le manque, le solde et le coût", async () => {
  await credits.addTransaction("ben", 12 * 100, "purchase", "purchase:ben");
  const exam = (await usage("ben", "exam")).check;
  assert.equal(exam?.allowed, false);
  assert.equal(exam?.blockedBy, "credits");
  assert.deepEqual(exam?.shortfall, { needed: 18, balance: 12, cost: 30, subscribed: false, purchasedOnly: false });
  // Une aide à 0,5 passe encore : le manque ne vaut que pour ce qu'on lance.
  assert.equal((await usage("ben", "drill")).check?.shortfall, null);
});

test("refus de l'API (course entre deux onglets) : needed, balance, cost et les liens d'achat de l'app", async () => {
  await credits.addTransaction("chloe", 5 * 100, "purchase", "purchase:chloe");
  const { costForJob } = await import("../lib/jobs");
  const refusal = await inMl("chloe", () => limits.launchGate(limits.jobSpec("qcm", costForJob("qcm"))));
  assert.ok(refusal);
  const { apiError } = await import("../lib/i18n/api-error");
  const res = apiError(new Request("http://localhost/api/qcm/generate", { headers: { cookie: "cortex_locale=fr" } }), refusal, refusal.status);
  assert.equal(res.status, 402);
  const body = await res.json() as { code: string; error: string; needed: number; balance: number; cost: number; links: { packs: string; pro: string } };
  assert.equal(body.code, "billing_balance_insufficient");
  assert.equal(body.needed, 13);
  assert.equal(body.balance, 5);
  assert.equal(body.cost, 18);
  assert.match(body.links.packs, /^\/compte#/);
  assert.match(body.links.pro, /^\/compte#/);
  assert.match(body.error, /13/, "la phrase dit aussi le manque");

  // Un autre refus (pas une question de solde) ne porte pas ces champs.
  const other = apiError(new Request("http://localhost/x"), { code: "corpus_not_ingested" }, 409);
  const otherBody = await other.json() as Record<string, unknown>;
  assert.equal("needed" in otherBody, false);
  assert.equal("links" in otherBody, false);
});

test("propriétaire : aucun coût annoncé, aucun manque", async () => {
  const all = await usage("boss");
  for (const g of Object.values(all.generations)) {
    assert.equal(g.costCredits, 0, `${g.kind} : rien d'affiché pour le propriétaire`);
    assert.equal(g.shortfall, null);
  }
});

test("sous le bouton : le coût avant le clic, l'encart « il te manque » quand le solde ne suffit pas (FR, EN)", async () => {
  const { UsageLine } = await import("../components/billing/UsageIndicator");
  const { renderIntl } = await import("./helpers/intl");
  const { createElement } = await import("react");
  const now = "2026-12-16T10:00:00.000Z";
  const base = { kind: "exam", label: "examen écrit", plural: "examens écrits", costCredits: 30, remaining: null, limitedBy: null, resetAt: null,
    allowed: true, reason: null, blockedBy: null, blockedUntil: null, status: null, shortfall: null } satisfies import("../lib/billing/limits-text").KindUsage;

  const open = renderIntl(createElement(UsageLine, { usage: base, now }));
  assert.match(open, /Coût : 30 crédits/);
  assert.equal(renderIntl(createElement(UsageLine, { usage: base, now, showCost: false })), "", "le bouton dit déjà son prix : rien en double");
  assert.equal(renderIntl(createElement(UsageLine, { usage: { ...base, costCredits: 0 }, now })), "", "propriétaire : rien d'affiché");
  assert.match(renderIntl(createElement(UsageLine, { usage: { ...base, costCredits: 0.5 }, now })), /Coût : 0,5 crédit</);

  const short = { ...base, allowed: false, blockedBy: "credits" as const, reason: "Solde insuffisant…", status: 402,
    shortfall: { needed: 18, balance: 12, cost: 30, subscribed: false, purchasedOnly: false } };
  const fr = renderIntl(createElement(UsageLine, { usage: short, now }));
  assert.match(fr, /Il te manque 18 crédits/);
  assert.match(fr, /Cette génération coûte 30 crédits, ton solde est de 12\./);
  assert.match(fr, /href="\/compte#offre-credits_10"[^>]*>Acheter un pack</);
  assert.match(fr, /href="\/compte#offre-pro_monthly"[^>]*>Passer au Pro</);
  assert.doesNotMatch(fr, /Solde insuffisant…|https?:\/\//, "ni la phrase brute ni son URL");
  const subscribed = renderIntl(createElement(UsageLine, { usage: { ...short, shortfall: { ...short.shortfall, subscribed: true } }, now }));
  assert.doesNotMatch(subscribed, /Passer au Pro/, "abonnement en cours : on ne propose pas le Pro");
  const en = renderIntl(createElement(UsageLine, { usage: short, now }), "en");
  assert.match(en, /You’re 18 credits short/);
  assert.match(en, />Buy a pack</);
  assert.match(renderIntl(createElement(UsageLine, { usage: base, now }), "en"), /Cost: 30 credits/);
});

test("MCP : chaque outil qui dépense des crédits annonce son coût par un devis confirmé avant toute dépense", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const dir = path.join(process.cwd(), "lib/mcp/tools");
  const spending = fs.readdirSync(dir).filter((f) => f.endsWith(".ts")).map((f) => ({ f, src: fs.readFileSync(path.join(dir, f), "utf8") }))
    .filter(({ src }) => /annotations:\s*SPENDING_HINTS/.test(src));
  assert.deepEqual(spending.map((s) => s.f).sort(), ["check-answer.ts", "generate-drill.ts", "generate-figure.ts", "generate-mock-exam.ts", "prepare-course.ts", "prepare-series.ts"]);
  for (const { f, src } of spending) {
    assert.match(src, /paidCall\(/, `${f} : la description dit le comportement payant (sans prix)`);
    assert.match(src, /ctx\.confirm\(/, `${f} : devis et confirmation avant la dépense`);
  }
});
