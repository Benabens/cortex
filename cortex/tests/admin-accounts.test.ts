/**
 * CONSOLE ADMIN — table des comptes : une ligne par compte (internes montrés mais marqués),
 * filtres et tri lus dans l'URL (vue partageable), export CSV sans injection de formule,
 * frise d'un compte. Faits écrits à la main.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { accountQueryString, accountRows, accountSeries, accountsCsv, cohortHref, parseAccountQuery, selectAccounts, timeline } from "../lib/admin/accounts";
import type { UsageRow } from "../lib/admin/economics";
import type { FactPayment, FactUser } from "../lib/admin/types";

const d = (s: string) => Date.parse(`${s}T00:00:00Z`);
const user = (id: string, extra: Partial<FactUser> = {}): FactUser => ({
  id, email: `${id}@example.com`, createdAt: d("2026-11-01"), createdEstimated: false, method: "google",
  internal: false, owner: false, mcp: false, country: "CH", plan: null, lastActiveAt: d("2026-12-01"), firstGenerationAt: null, ...extra,
});
const pay = (userId: string, day: string, kind: "pack" | "subscription", netUsd: number): FactPayment => ({ userId, kind, paidAt: d(day), grossUsd: netUsd + 2, netUsd });
const usageRow = (userId: string, day: string, usd: number): UsageRow => ({ userId, day: d(day), model: "claude-sonnet-5-5", site: "exam:writeExam", usd, calls: 1 });

const facts = {
  users: [
    user("owner", { owner: true, internal: true, email: "ben@cortexexam.com" }),
    user("ana", { country: "FR", mcp: true, createdAt: d("2026-11-20") }),
    user("bob", { plan: "pro_monthly", createdAt: d("2026-10-01") }),
    user("cyd", { email: null, country: null, lastActiveAt: null }),
  ],
  payments: [pay("ana", "2026-11-21", "pack", 10), pay("bob", "2026-11-02", "subscription", 26)],
  usage: [usageRow("ana", "2026-11-22", 14), usageRow("bob", "2026-11-03", 5), usageRow("owner", "2026-11-03", 90)],
  generations: [
    { userId: "ana", kind: "exam", via: "mcp" as const, at: d("2026-11-22") },
    { userId: "ana", kind: "qcm", via: "web" as const, at: d("2026-11-23") },
    { userId: "bob", kind: "exam", via: "web" as const, at: d("2026-11-03") },
  ],
  grants: [{ userId: "ana", at: d("2026-11-21"), client: "Claude" }],
  courses: [{ userId: "ana", at: d("2026-11-20") }],
  reports: [{ userId: "bob", at: d("2026-11-04"), kind: "qcm" }],
};

test("une ligne par compte : formule, générations, encaissé, coût, marge ; internes marqués", () => {
  const rows = accountRows(facts);
  assert.equal(rows.length, 4);
  const ana = rows.find((r) => r.id === "ana")!;
  assert.deepEqual([ana.plan, ana.generations, ana.collectedUsd, ana.costUsd, ana.marginUsd, ana.losing, ana.mcp], ["pack", 2, 10, 14, -4, true, true]);
  const owner = rows.find((r) => r.id === "owner")!;
  assert.equal(owner.internal, true);
  assert.equal(owner.losing, false, "un compte interne n'est jamais « en perte » : il ne paie pas");
  assert.equal(owner.marginUsd, null);
});

test("URL → requête : valeurs inconnues ignorées, tri et sens par défaut", () => {
  assert.deepEqual(parseAccountQuery({}), { q: "", plan: null, flag: null, from: null, to: null, sort: "createdAt", dir: "desc", page: 1 });
  assert.deepEqual(parseAccountQuery({ q: "  Ana ", plan: "pack", f: "losing", sort: "margin", dir: "asc", page: "2" }),
    { q: "ana", plan: "pack", flag: "losing", from: null, to: null, sort: "margin", dir: "asc", page: 2 });
  assert.deepEqual(parseAccountQuery({ plan: "gold", f: "x", sort: "drop table", dir: "up", page: "-3" }),
    { q: "", plan: null, flag: null, from: null, to: null, sort: "createdAt", dir: "desc", page: 1 });
});

test("filtres, recherche et tri ; les comptes sans valeur vont en fin quel que soit le sens", () => {
  const rows = accountRows(facts);
  const ids = (q: Record<string, string>) => selectAccounts(rows, parseAccountQuery(q)).rows.map((r) => r.id);
  assert.deepEqual(ids({ f: "losing" }), ["ana"]);
  assert.deepEqual(ids({ f: "mcp" }), ["ana"]);
  assert.deepEqual(ids({ f: "internal" }), ["owner"]);
  assert.deepEqual(ids({ plan: "pro_monthly" }), ["bob"]);
  assert.deepEqual(ids({ q: "fr" }), ["ana"], "recherche dans l'e-mail, l'id et le pays");
  // Marge d'un compte interne : sans objet (il ne paie pas), donc en fin de liste comme les valeurs absentes.
  assert.deepEqual(ids({ sort: "margin", dir: "asc" }), ["ana", "cyd", "bob", "owner"]);
  assert.deepEqual(ids({ sort: "margin", dir: "desc" }), ["bob", "cyd", "ana", "owner"]);
  assert.deepEqual(ids({ sort: "lastActiveAt", dir: "asc" }).at(-1), "cyd", "jamais vu : en fin de liste");
  assert.deepEqual(ids({ sort: "lastActiveAt", dir: "desc" }).at(-1), "cyd");
});

test("pagination : 50 par page, total et nombre de pages", () => {
  const many = accountRows({ ...facts, users: Array.from({ length: 120 }, (_, i) => user(`u${i}`)) });
  const p3 = selectAccounts(many, parseAccountQuery({ page: "3" }));
  assert.deepEqual([p3.total, p3.pages, p3.page, p3.rows.length], [120, 3, 3, 20]);
  assert.equal(selectAccounts(many, parseAccountQuery({ page: "9" })).page, 3, "page trop loin : la dernière");
});

test("CSV : en-tête, guillemets échappés, aucune cellule qui commence par une formule", () => {
  const rows = accountRows({ ...facts, users: [user("x", { email: '=HYPERLINK("http://evil")', country: "+41" }), user("y", { email: 'a"b@example.com' })] });
  const csv = accountsCsv(rows);
  const lines = csv.trim().split("\r\n");
  assert.equal(lines[0].split(",")[0], "id");
  assert.ok(lines.some((l) => l.includes(`"'=HYPERLINK(""http://evil"")"`)), "formule neutralisée par une apostrophe");
  assert.ok(lines.some((l) => l.includes(`"'+41"`)));
  assert.ok(lines.some((l) => l.includes(`"a""b@example.com"`)));
  const ana = accountsCsv(accountRows(facts)).split("\r\n").find((l) => l.startsWith(`"ana"`))!;
  assert.ok(ana.includes(",-4.00,"), "un nombre négatif reste un nombre (pas d'apostrophe), point décimal");
  assert.ok(csv.startsWith("\uFEFF"), "BOM : Excel lit l'UTF-8");
  const down = accountsCsv(accountRows(facts), { money: true, generations: false }).split("\r\n").find((l) => l.startsWith(`"ana"`))!;
  assert.ok(down.endsWith(",,,,"), `argent illisible : cellules vides, jamais un faux 0 (${down})`);
});

test("requête d'URL : défauts omis, aller-retour avec parseAccountQuery", () => {
  const q = parseAccountQuery({ q: "Ana", plan: "pro_monthly", f: "paying", sort: "margin", dir: "asc", page: "2" });
  assert.equal(accountQueryString(q), "q=ana&plan=pro_monthly&f=paying&sort=margin&dir=asc");
  assert.equal(accountQueryString(q, { page: 3 }), "q=ana&plan=pro_monthly&f=paying&sort=margin&dir=asc&page=3");
  assert.equal(accountQueryString(parseAccountQuery({})), "");
  assert.deepEqual(parseAccountQuery(Object.fromEntries(new URLSearchParams(accountQueryString(q)))), { ...q, page: 1 });
});

test("frise d'un compte : tous les événements datés, du plus récent au plus ancien", () => {
  const t = timeline(facts, "ana");
  assert.deepEqual(t.map((e) => e.kind), ["generation", "generation", "payment", "grant", "course", "signup"]);
  assert.equal(t[0].text, "QCM (web)");
  assert.equal(t[1].text, "Examen écrit (assistant)");
  assert.equal(t[3].text, "Assistant connecté : Claude");
  assert.deepEqual(timeline(facts, "nobody"), []);
});

test("frise : échecs de job, crédits offerts par la console, part remboursée d'un paiement", () => {
  const withMore = {
    ...facts,
    payments: [{ ...pay("ana", "2026-11-21", "pack", 10), refundedUsd: 4 }],
    jobs: [
      { owner: "ana", type: "qcm", status: "error", updated: d("2026-11-23"), code: "llm_timeout", via: "mcp" as const },
      { owner: "ana", type: "exam", status: "done", updated: d("2026-11-24"), code: null, via: "web" as const },
      { owner: "bob", type: "qcm", status: "error", updated: d("2026-11-23"), code: "x", via: null },
    ],
  };
  const gestures = [{ id: 1, at: "2026-11-25 09:00:00", actorId: "owner", action: "grant_credits", detail: { credits: 5, reason: "panne" } }];
  const t = timeline(withMore, "ana", gestures);
  const offered = t.find((e) => e.kind === "offered");
  assert.deepEqual([offered?.text, offered?.detail], ["5 crédits offerts (console)", "panne"]);
  const failure = t.find((e) => e.kind === "failure");
  assert.deepEqual([failure?.text, failure?.detail], ["Échec : QCM (assistant)", "llm_timeout"]);
  assert.equal(t.filter((e) => e.kind === "failure").length, 1, "un job réussi n'est pas un échec, ceux de bob restent à bob");
  assert.match(t.find((e) => e.kind === "payment")!.detail!, /4,00 \$ remboursés/);
});

test("série d'un compte : encaissé et coût cumulés par jour, de l'inscription à maintenant", () => {
  const s = accountSeries(facts, "ana", d("2026-11-24"));
  assert.equal(s.bucket, "day");
  assert.deepEqual(s.points.map((p) => p.t), [d("2026-11-20"), d("2026-11-21"), d("2026-11-22"), d("2026-11-23"), d("2026-11-24")]);
  assert.deepEqual(s.points.map((p) => [p.collectedUsd, p.costUsd]), [[0, 0], [10, 0], [10, 14], [10, 14], [10, 14]]);
  const long = accountSeries({ ...facts, users: [user("old", { createdAt: d("2026-01-01") })] }, "old", d("2026-12-01"));
  assert.equal(long.bucket, "week", "plus de 120 jours : par semaine");
  assert.equal(accountSeries(facts, "nobody", d("2026-11-24")).points.length, 0);
});

test("cohorte dans l'URL : inscrits du … au … (jours de Zurich, bornes comprises), lien depuis la rétention", () => {
  const q = parseAccountQuery({ du: "2026-11-01", au: "2026-11-01" });
  assert.deepEqual([q.from, q.to], ["2026-11-01", "2026-11-01"]);
  assert.deepEqual([parseAccountQuery({ du: "2026-13-40", au: "x" }).from, parseAccountQuery({ du: "2026-13-40" }).to], [null, null], "date invalide ignorée");
  const base = accountRows(facts)[0];
  const row = (id: string, at: string, extra: Partial<typeof base> = {}) => ({ ...base, id, createdAt: Date.parse(at), createdEstimated: false, internal: false, ...extra });
  const rows = [
    row("matin", "2026-11-01T10:00:00Z"),
    row("minuit-passe", "2026-10-31T23:30:00Z"), // 00 h 30 à Zurich, le 1er
    row("veille", "2026-10-31T22:30:00Z"), // 23 h 30 à Zurich, le 31
    row("lendemain", "2026-11-01T23:30:00Z"),
    row("interne", "2026-11-01T10:00:00Z", { internal: true }),
    row("date-estimee", "2026-11-01T10:00:00Z", { createdEstimated: true }),
  ];
  assert.deepEqual(selectAccounts(rows, q).all.map((r) => r.id).sort(), ["matin", "minuit-passe"],
    "même cohorte que la carte de chaleur : comptes clients à la date d'inscription réelle");
  assert.equal(selectAccounts(rows, parseAccountQuery({})).all.length, 6, "sans cohorte, rien n'est retiré");
  assert.equal(accountQueryString(q), "du=2026-11-01&au=2026-11-01");
  assert.equal(cohortHref(Date.parse("2026-11-01T23:00:00Z"), Date.parse("2026-11-08T23:00:00Z")), "/admin/comptes?du=2026-11-02&au=2026-11-08");
});