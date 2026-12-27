/**
 * RELANCES : le moteur pur (lib/relances/engine). Chaque règle du prototype validé par Ben a son
 * test ici. Instants en UTC ; NOW = lundi 28/12/2026 9 h 12 UTC (10 h 12 à Paris, hiver UTC+1).
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { plan } from "../lib/relances/engine";
import { DEFAULT_SETTINGS } from "../lib/relances/rules";
import type { Decision, Fact, RuleId, Settings, StudentFacts } from "../lib/relances/types";

const H = 3_600_000;
const D = 24 * H;
const NOW = Date.UTC(2026, 11, 28, 9, 12);

const ALL_AUTO: Settings = {
  ...DEFAULT_SETTINGS,
  enabled: true,
  firstStartedAt: NOW - 60 * D,
  modes: Object.fromEntries(Object.keys(DEFAULT_SETTINGS.modes).map((k) => [k, "auto"])) as Settings["modes"],
};

function student(over: Partial<StudentFacts> = {}): StudentFacts {
  return {
    id: "s1", locale: "fr", timezone: "Europe/Paris", facts: [], exams: [], paid: false, offersOptIn: false, offersOffAt: null,
    tipsOffAt: null, remindersOffAt: null, bouncedAt: null, pausedAt: null, ...over,
  };
}
const f = (kind: Fact["kind"], at: number): Fact => ({ kind, at });
const of = (ds: Decision[], rule: RuleId) => ds.filter((d) => d.rule === rule);

test("premier cours : inscrit sans cours, le conseil est prévu deux heures après l'inscription", () => {
  const ds = plan({ student: student({ facts: [f("signup", NOW - H)] }), settings: ALL_AUTO, now: NOW, until: NOW + 10 * D });
  const [d] = of(ds, "premier_cours");
  assert.equal(d.status, "prevu");
  assert.equal(d.at, NOW + H);
  assert.equal(d.factAt, NOW - H);
});

// ---------- Fenêtre d'envoi : 8 h - 20 h dans le fuseau de l'étudiant, sinon Paris ; pas le dimanche ----------

test("fenêtre : un mail dû la nuit part le lendemain entre 8 h et 9 h, heure de Paris", () => {
  // Inscrit à 21 h 30 Paris (20 h 30 UTC) le lundi : dû à 23 h 30, décalé au mardi matin.
  const signup = Date.UTC(2026, 11, 28, 20, 30);
  const [d] = of(plan({ student: student({ facts: [f("signup", signup)] }), settings: ALL_AUTO, now: NOW, until: NOW + 10 * D }), "premier_cours");
  const tuesday8Paris = Date.UTC(2026, 11, 29, 7, 0);
  assert.ok(d.at >= tuesday8Paris && d.at < tuesday8Paris + H, new Date(d.at).toISOString());
  assert.deepEqual(d.log.map((l) => l.event), ["hors_heures"]);
});

test("fenêtre : le fuseau du navigateur de l'étudiant fait foi (New York)", () => {
  // Dû à 12 h UTC : 13 h à Paris (dans la fenêtre), mais 7 h à New York : décalé entre 8 h et 9 h de New York.
  const s = student({ timezone: "America/New_York", facts: [f("signup", Date.UTC(2026, 11, 28, 10, 0))] });
  const [d] = of(plan({ student: s, settings: ALL_AUTO, now: NOW, until: NOW + 10 * D }), "premier_cours");
  const ny8 = Date.UTC(2026, 11, 28, 13, 0);
  assert.ok(d.at >= ny8 && d.at < ny8 + H, new Date(d.at).toISOString());
  const paris = of(plan({ student: { ...s, timezone: "Europe/Paris" }, settings: ALL_AUTO, now: NOW, until: NOW + 10 * D }), "premier_cours")[0];
  assert.equal(paris.at, Date.UTC(2026, 11, 28, 12, 0));
});

test("fenêtre : un fuseau inconnu retombe sur Paris", () => {
  const signup = Date.UTC(2026, 11, 28, 20, 30);
  const a = of(plan({ student: student({ timezone: "Mars/Olympus", facts: [f("signup", signup)] }), settings: ALL_AUTO, now: NOW, until: NOW + 10 * D }), "premier_cours")[0];
  const b = of(plan({ student: student({ timezone: null, facts: [f("signup", signup)] }), settings: ALL_AUTO, now: NOW, until: NOW + 10 * D }), "premier_cours")[0];
  const c = of(plan({ student: student({ facts: [f("signup", signup)] }), settings: ALL_AUTO, now: NOW, until: NOW + 10 * D }), "premier_cours")[0];
  assert.equal(a.at, c.at);
  assert.equal(b.at, c.at);
});

test("dimanche : un conseil dû le dimanche part le lundi ; le service, lui, part le dimanche", () => {
  const sunday10 = Date.UTC(2027, 0, 3, 9, 0); // dimanche 3 janvier, 10 h Paris
  const [tip] = of(plan({ student: student({ facts: [f("signup", sunday10 - 2 * H)] }), settings: ALL_AUTO, now: NOW, until: NOW + 30 * D }), "premier_cours");
  const monday8 = Date.UTC(2027, 0, 4, 7, 0);
  assert.ok(tip.at >= monday8 && tip.at < monday8 + H, new Date(tip.at).toISOString());
  const s = student({ paid: true, facts: [f("signup", NOW - 40 * D), f("course", NOW - 40 * D), f("purchase", NOW - 20 * D), f("cancel", sunday10 - H)] });
  const [svc] = of(plan({ student: s, settings: ALL_AUTO, now: NOW, until: NOW + 30 * D }), "pro_resilie");
  assert.equal(svc.at, sunday10);
});

test("dimanche permis par les réglages : le conseil part le dimanche", () => {
  const sunday10 = Date.UTC(2027, 0, 3, 9, 0);
  const [tip] = of(plan({ student: student({ facts: [f("signup", sunday10 - 2 * H)] }), settings: { ...ALL_AUTO, sunday: true }, now: NOW, until: NOW + 30 * D }), "premier_cours");
  assert.equal(tip.at, sunday10);
});

// ---------- Les neuf règles : quand elles se déclenchent ----------

test("brancher l'assistant : 24 h après le premier cours", () => {
  const s = student({ facts: [f("signup", NOW - 3 * D), f("course", NOW - 2 * H)] });
  const [d] = of(plan({ student: s, settings: ALL_AUTO, now: NOW, until: NOW + 10 * D }), "brancher_assistant");
  assert.equal(d.at, NOW + 22 * H);
});

test("après le premier examen blanc : une heure après", () => {
  const s = student({ facts: [f("signup", NOW - 9 * D), f("course", NOW - 9 * D), f("mcp", NOW - 9 * D), f("mock", NOW - 30 * 60_000)] });
  const [d] = of(plan({ student: s, settings: ALL_AUTO, now: NOW, until: NOW + 10 * D }), "apres_premier_examen");
  assert.equal(d.at, NOW + 30 * 60_000);
});

test("sept jours sans venir : seulement avec un examen dans les 60 jours, sept jours après la dernière venue", () => {
  const facts = [f("signup", NOW - 6 * D), f("course", NOW - 6 * D), f("activity", NOW - 4 * D), f("activity", NOW - 2 * D)];
  const withExam = plan({ student: student({ facts, exams: [{ course: "CS-202", at: NOW + 40 * D }] }), settings: ALL_AUTO, now: NOW, until: NOW + 10 * D });
  const [d] = of(withExam, "sept_jours");
  assert.equal(d.at, NOW + 5 * D);
  const noExam = plan({ student: student({ facts, exams: [{ course: "CS-202", at: NOW + 90 * D }] }), settings: ALL_AUTO, now: NOW, until: NOW + 10 * D });
  assert.equal(of(noExam, "sept_jours").length, 0);
});

test("l'examen approche : à 14, 7 et 2 jours de l'examen", () => {
  const exam = Date.UTC(2027, 0, 20, 8, 30); // mercredi
  const s = student({ facts: [f("signup", NOW - 10 * D), f("course", NOW - 10 * D)], exams: [{ course: "CS-202", at: exam }] });
  const ds = of(plan({ student: s, settings: ALL_AUTO, now: NOW, until: exam }), "examen_proche");
  assert.deepEqual(ds.map((d) => d.daysBefore), [14, 7, 2]);
  assert.deepEqual(ds.map((d) => d.at), [exam - 14 * D, exam - 7 * D, exam - 2 * D]);
});

test("après les examens : le lendemain du dernier examen de la session, pas s'il en reste un dans les 10 jours", () => {
  const e1 = Date.UTC(2027, 0, 12, 8, 30);
  const e2 = Date.UTC(2027, 0, 19, 8, 30);
  const s = student({ facts: [f("signup", NOW - 10 * D), f("course", NOW - 10 * D)], exams: [{ course: "A", at: e1 }, { course: "B", at: e2 }] });
  const ds = of(plan({ student: s, settings: ALL_AUTO, now: NOW, until: e2 + 5 * D }), "apres_examens");
  assert.equal(ds.length, 1);
  assert.equal(ds[0].at, e2 + D + 1.5 * H);
});

test("paiement interrompu : trois heures après le paiement commencé", () => {
  const s = student({ offersOptIn: true, facts: [f("signup", NOW - 10 * D), f("course", NOW - 10 * D), f("checkout", NOW - H)] });
  const [d] = of(plan({ student: s, settings: ALL_AUTO, now: NOW, until: NOW + 10 * D }), "paiement_interrompu");
  assert.equal(d.at, NOW + 2 * H);
});

test("crédits presque épuisés : une heure après, et coupé au premier démarrage", () => {
  const s = student({ offersOptIn: true, facts: [f("signup", NOW - 10 * D), f("course", NOW - 10 * D), f("credits_low", NOW)] });
  const [d] = of(plan({ student: s, settings: ALL_AUTO, now: NOW, until: NOW + 10 * D }), "credits_bas");
  assert.equal(d.at, NOW + H);
  const off = plan({ student: s, settings: { ...DEFAULT_SETTINGS, firstStartedAt: NOW - 60 * D }, now: NOW, until: NOW + 10 * D });
  assert.equal(of(off, "credits_bas").length, 0);
});

test("pro résilié : une heure après la résiliation", () => {
  const s = student({ paid: true, facts: [f("signup", NOW - 40 * D), f("purchase", NOW - 30 * D), f("cancel", NOW - 30 * 60_000)] });
  const [d] = of(plan({ student: s, settings: ALL_AUTO, now: NOW, until: NOW + 10 * D }), "pro_resilie");
  assert.equal(d.at, NOW + 30 * 60_000);
});

test("délai modifié dans les réglages : pris en compte", () => {
  const s = student({ facts: [f("signup", NOW - H)] });
  const [d] = of(plan({ student: s, settings: { ...ALL_AUTO, delays: { premier_cours: 5 } }, now: NOW, until: NOW + 10 * D }), "premier_cours");
  assert.equal(d.at, NOW + 4 * H);
});

// ---------- Ce qui retient ou annule un mail ----------

const one = (s: StudentFacts, rule: RuleId, settings: Settings = ALL_AUTO, now = NOW) =>
  of(plan({ student: s, settings, now, until: now + 30 * D }), rule)[0];

test("action déjà faite : premier cours créé avant l'heure du conseil, rien ne part", () => {
  const d = one(student({ facts: [f("signup", NOW - 3 * H), f("course", NOW - 2.5 * H)] }), "premier_cours");
  assert.equal(d.status, "annule");
  assert.equal(d.reason, "deja_fait");
});

test("action déjà faite : assistant branché, deuxième examen lancé, revenu, acheté", () => {
  const base = [f("signup", NOW - 20 * D), f("course", NOW - 2 * D)];
  assert.equal(one(student({ facts: [...base, f("mcp", NOW - 1.5 * D)] }), "brancher_assistant").reason, "deja_fait");
  const mocks = [...base, f("mcp", NOW - 2 * D), f("mock", NOW - 2 * H), f("mock", NOW - 1.5 * H)];
  assert.equal(one(student({ facts: mocks }), "apres_premier_examen").reason, "deja_fait");
  const visits = [f("signup", NOW - 9 * D), f("course", NOW - 9 * D), f("activity", NOW - 8 * D), f("activity", NOW - 30 * 60_000)];
  const ex = [{ course: "X", at: NOW + 30 * D }];
  assert.equal(one(student({ facts: visits, exams: ex }), "sept_jours", ALL_AUTO, NOW).reason, "deja_fait");
  const bought = [...base, f("checkout", NOW - 4 * H), f("purchase", NOW - 3.5 * H)];
  assert.equal(one(student({ offersOptIn: true, facts: bought }), "paiement_interrompu").reason, "deja_fait");
  const recharged = [...base, f("credits_low", NOW - 2 * H), f("purchase", NOW - 1.5 * H)];
  assert.equal(one(student({ offersOptIn: true, facts: recharged }), "credits_bas").reason, "deja_fait");
});

test("refus des conseils : les conseils sont retenus, les rappels d'examen partent", () => {
  const exam = NOW + 10 * D;
  const s = student({ tipsOffAt: NOW - D, facts: [f("signup", NOW - H), f("course", NOW - 30 * 60_000)], exams: [{ course: "X", at: exam }] });
  const ds = plan({ student: s, settings: ALL_AUTO, now: NOW, until: NOW + 30 * D });
  assert.equal(of(ds, "brancher_assistant")[0].reason, "refuse_conseils");
  assert.equal(of(ds, "examen_proche")[0].status, "prevu");
});

test("refus des rappels : les rappels sont retenus, les conseils partent", () => {
  const s = student({ remindersOffAt: NOW - D, facts: [f("signup", NOW - H), f("course", NOW - 30 * 60_000)], exams: [{ course: "X", at: NOW + 10 * D }] });
  const ds = plan({ student: s, settings: ALL_AUTO, now: NOW, until: NOW + 30 * D });
  assert.equal(of(ds, "examen_proche")[0].reason, "refuse_rappels");
  assert.equal(of(ds, "brancher_assistant")[0].status, "prevu");
});

test("offres : sans case cochée ni achat, retenue ; client ou case cochée, elle part", () => {
  const facts = [f("signup", NOW - 10 * D), f("course", NOW - 10 * D), f("checkout", NOW - H)];
  assert.equal(one(student({ facts }), "paiement_interrompu").reason, "offre_sans_accord");
  assert.equal(one(student({ facts, offersOptIn: true }), "paiement_interrompu").status, "prevu");
  assert.equal(one(student({ facts, paid: true }), "paiement_interrompu").status, "prevu");
});

test("adresse rejetée : plus rien ne part, pas même le service", () => {
  const s = student({ paid: true, bouncedAt: NOW - D, facts: [f("signup", NOW - 40 * D), f("cancel", NOW - H)] });
  assert.equal(one(s, "pro_resilie").reason, "adresse_rejetee");
});

test("relances suspendues par l'admin pour cet étudiant : retenues", () => {
  const s = student({ pausedAt: NOW - D, facts: [f("signup", NOW - H)] });
  assert.equal(one(s, "premier_cours").reason, "suspendu");
});

test("groupe témoin allumé : un étudiant du groupe ne reçoit ni conseil ni offre, mais ses rappels", async () => {
  const { inHoldout } = await import("../lib/relances/engine");
  let id = "";
  for (let i = 0; i < 500 && !id; i++) if (inHoldout(`u${i}`, 0.1)) id = `u${i}`;
  assert.ok(id, "au moins un étudiant sur 500 tombe dans un groupe de 10 %");
  const s = student({ id, facts: [f("signup", NOW - H), f("course", NOW - 30 * 60_000)], exams: [{ course: "X", at: NOW + 10 * D }] });
  const on = plan({ student: s, settings: { ...ALL_AUTO, holdout: true }, now: NOW, until: NOW + 30 * D });
  assert.equal(of(on, "brancher_assistant")[0].reason, "groupe_temoin");
  assert.equal(of(on, "examen_proche")[0].status, "prevu");
  const off = plan({ student: s, settings: ALL_AUTO, now: NOW, until: NOW + 30 * D });
  assert.equal(of(off, "brancher_assistant")[0].status, "prevu");
});

test("groupe témoin : environ la part demandée, et toujours les mêmes étudiants", async () => {
  const { inHoldout } = await import("../lib/relances/engine");
  const ids = Array.from({ length: 4000 }, (_, i) => `user-${i}`);
  const share = ids.filter((x) => inHoldout(x, 0.1)).length / ids.length;
  assert.ok(share > 0.08 && share < 0.12, String(share));
  assert.deepEqual(ids.map((x) => inHoldout(x, 0.1)), ids.map((x) => inHoldout(x, 0.1)));
});

// ---------- Rappels d'examen : regroupés, un par tranche de 3 jours ----------

test("cinq examens proches = un seul rappel, qui les cite tous", () => {
  // Cinq examens entre J+15 et J+16,6 : les rappels « à 14 jours » tombent entre J+1 et J+2,6.
  const exams = [15, 15.4, 15.8, 16.2, 16.6].map((d, i) => ({ course: `C${i}`, at: NOW + d * D }));
  const s = student({ facts: [f("signup", NOW - 20 * D), f("course", NOW - 20 * D)], exams });
  const ds = of(plan({ student: s, settings: ALL_AUTO, now: NOW, until: NOW + 4 * D }), "examen_proche");
  const going = ds.filter((d) => d.status === "prevu");
  assert.equal(going.length, 1);
  assert.deepEqual(going[0].exams?.map((x) => x.course), ["C0", "C1", "C2", "C3", "C4"]);
  assert.ok(ds.filter((d) => d.status !== "prevu").every((d) => d.status === "annule" && d.reason === "regroupe"));
  assert.equal(ds.length, 5);
});

test("rappels : au plus un par tranche de 3 jours, sur toute la session", () => {
  const exams = [15, 15.4, 15.8, 16.2, 16.6].map((d, i) => ({ course: `C${i}`, at: NOW + d * D }));
  const s = student({ facts: [f("signup", NOW - 20 * D), f("course", NOW - 20 * D)], exams });
  const going = of(plan({ student: s, settings: ALL_AUTO, now: NOW, until: NOW + 20 * D }), "examen_proche").filter((d) => d.status === "prevu");
  for (let i = 1; i < going.length; i++) assert.ok(going[i].at - going[i - 1].at >= 3 * D);
  assert.equal(going.length, 3); // une tranche à 14 jours, une à 7, une à 2
});

// ---------- Limites : 2 mails par 7 jours glissants, 1 par jour ----------

test("limite du jour : deux conseils le même jour, le second est reporté au lendemain", () => {
  // Inscrit et premier cours à 9 h 12 Paris : premier cours (annulé : déjà fait) ; brancher à J+1.
  // Ici : un conseil « premier cours » à 11 h 12 et « après le premier examen » à 11 h 42.
  const s = student({ facts: [f("signup", NOW - H), f("mock", NOW - 30 * 60_000 + H)] });
  const ds = plan({ student: s, settings: ALL_AUTO, now: NOW, until: NOW + 10 * D });
  const first = of(ds, "premier_cours")[0];
  const second = of(ds, "apres_premier_examen")[0];
  assert.equal(first.status, "prevu");
  assert.equal(second.status, "prevu");
  const tomorrow8 = Date.UTC(2026, 11, 29, 7, 0);
  assert.equal(second.at, tomorrow8);
  assert.deepEqual(second.log.map((l) => l.event), ["reporte_jour"]);
});

test("limite des 7 jours : un troisième mail dans la semaine attend que la fenêtre glisse", () => {
  const s = student({
    offersOptIn: true,
    facts: [f("signup", NOW - H), f("course", NOW + 22 * H), f("checkout", NOW + 2 * D - 3 * H)],
  });
  const ds = plan({ student: s, settings: { ...ALL_AUTO, keepDays: 10 }, now: NOW, until: NOW + 10 * D });
  // premier_cours n'est pas annulé : en vrai, le cours de NOW+22h n'est pas encore connu. Il part à NOW+1h.
  const sent = ds.filter((d) => d.status === "prevu").sort((a, b) => a.at - b.at);
  assert.equal(sent.length, 3);
  assert.ok(sent[2].at >= sent[0].at + 7 * D, "le troisième attend sept jours après le premier");
  assert.ok(sent[2].log.some((l) => l.event === "reporte_semaine"));
});

test("report au-delà de 4 jours : le mail est abandonné, avec la raison", () => {
  const s = student({ facts: [f("signup", NOW - H), f("mock", NOW + 2 * D), f("checkout", NOW + 3 * D)], offersOptIn: true });
  const ds = plan({ student: s, settings: { ...ALL_AUTO, weeklyMax: 1 }, now: NOW, until: NOW + 20 * D });
  const late = of(ds, "apres_premier_examen")[0];
  assert.equal(late.status, "retenu");
  assert.equal(late.reason, "trop_de_mails_semaine");
  assert.equal(late.count, 1);
});

test("les rappels d'examen comptent dans la limite mais passent toujours", () => {
  const exam = NOW + 2 * D + 2 * H; // rappel « à 2 jours » aujourd'hui à 11 h 12 Paris
  const s = student({ facts: [f("signup", NOW - 20 * D), f("course", NOW - 20 * D), f("mock", NOW - 30 * 60_000)], exams: [{ course: "X", at: exam }] });
  const ds = plan({ student: s, settings: ALL_AUTO, now: NOW, until: NOW + 3 * D, since: NOW - D });
  const tip = of(ds, "apres_premier_examen")[0];
  const rem = of(ds, "examen_proche")[0];
  assert.equal(tip.status, "prevu");
  assert.equal(rem.status, "prevu");
  assert.equal(rem.at, exam - 2 * D); // même jour que le conseil : le rappel passe quand même
  // Un conseil dû juste après le rappel, le même jour, est reporté : le rappel a compté.
  const s2 = student({ facts: [f("signup", NOW - 20 * D), f("course", NOW - 20 * D), f("mock", exam - 2 * D)], exams: [{ course: "X", at: exam }] });
  const tip2 = of(plan({ student: s2, settings: ALL_AUTO, now: NOW, until: NOW + 3 * D, since: NOW - D }), "apres_premier_examen")[0];
  assert.ok(tip2.log.some((l) => l.event === "reporte_jour"));
});

test("le mail de résiliation est hors limite : il part même après deux mails le même jour", () => {
  const s = student({ paid: true, facts: [f("signup", NOW - H), f("mock", NOW - 30 * 60_000 + H), f("cancel", NOW + 2 * H)] });
  const ds = plan({ student: s, settings: { ...ALL_AUTO, weeklyMax: 1 }, now: NOW, until: NOW + 10 * D });
  const svc = of(ds, "pro_resilie")[0];
  assert.equal(svc.status, "prevu");
  assert.equal(svc.at, NOW + 3 * H);
});

// ---------- Pas de rattrapage : seuls les faits postérieurs à la première mise en marche ----------

test("ancien compte = rien : tous ses faits sont antérieurs à la première mise en marche", () => {
  const started = NOW - 5 * D;
  const s = student({
    paid: true, offersOptIn: true,
    facts: [f("signup", NOW - 40 * D), f("course", NOW - 39 * D), f("mock", NOW - 30 * D), f("checkout", NOW - 20 * D), f("cancel", NOW - 10 * D), f("activity", NOW - 9 * D)],
  });
  const ds = plan({ student: s, settings: { ...ALL_AUTO, firstStartedAt: started }, now: NOW, until: NOW + 30 * D });
  assert.deepEqual(ds, []);
});

test("jamais allumé : le planning ne montre que ce qu'appelleront les faits à venir", () => {
  const s = student({ facts: [f("signup", NOW - H)] });
  assert.deepEqual(plan({ student: s, settings: { ...ALL_AUTO, firstStartedAt: null }, now: NOW, until: NOW + 30 * D }), []);
});

// ---------- Mode réel : historique, accord, retrait, expiration ----------

const keyOf = (s: StudentFacts, rule: RuleId, settings: Settings = ALL_AUTO) =>
  of(plan({ student: s, settings, now: NOW, until: NOW + 30 * D, simulate: { click: () => false } }), rule)[0].key;

test("dû et pas encore parti : « à envoyer » ; en mode accord, « à valider » jusqu'à l'accord", () => {
  const s = student({ facts: [f("signup", NOW - 3 * H)] });
  assert.equal(one(s, "premier_cours").status, "a_envoyer");
  const ask = { ...ALL_AUTO, modes: { ...ALL_AUTO.modes, premier_cours: "ask" as const } };
  assert.equal(one(s, "premier_cours", ask).status, "a_valider");
  const key = keyOf(s, "premier_cours");
  const ok = of(plan({ student: s, settings: ask, now: NOW, until: NOW + D, approved: new Set([key]) }), "premier_cours")[0];
  assert.equal(ok.status, "a_envoyer");
});

test("déjà parti : « envoyé », jamais une seconde fois, et il compte dans la limite du jour", () => {
  const s = student({ facts: [f("signup", NOW - 3 * H), f("mock", NOW - 30 * 60_000)] });
  const key = keyOf(s, "premier_cours");
  const history = [{ key, rule: "premier_cours" as const, sentAt: NOW - H, deliveredAt: NOW - H + 1000, clickedAt: null }];
  const ds = plan({ student: s, settings: ALL_AUTO, now: NOW, until: NOW + 5 * D, history });
  const sent = of(ds, "premier_cours");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].status, "envoye");
  assert.equal(sent[0].at, NOW - H);
  const tip = of(ds, "apres_premier_examen")[0];
  assert.equal(tip.status, "prevu");
  assert.ok(tip.log.some((l) => l.event === "reporte_jour"));
});

test("retiré par l'admin : ne part pas et ne compte pas dans la limite", () => {
  const s = student({ facts: [f("signup", NOW - H), f("mock", NOW)] });
  const key = keyOf(s, "premier_cours");
  const ds = plan({ student: s, settings: ALL_AUTO, now: NOW, until: NOW + 5 * D, skipped: new Set([key]) });
  assert.equal(of(ds, "premier_cours")[0].status, "retire");
  const tip = of(ds, "apres_premier_examen")[0];
  assert.equal(tip.at, NOW + H);
  assert.equal(tip.log.length, 0);
});

test("dû depuis plus de 4 jours sans être parti : trop tard (ou pas validé à temps), rien ne part en retard", () => {
  const s = student({ facts: [f("signup", NOW - 5 * D)] });
  const late = one(s, "premier_cours");
  assert.equal(late.status, "retenu");
  assert.equal(late.reason, "trop_tard");
  const ask = { ...ALL_AUTO, modes: { ...ALL_AUTO.modes, premier_cours: "ask" as const } };
  assert.equal(one(s, "premier_cours", ask).reason, "pas_valide_a_temps");
});

// ---------- Trois conseils sans clic : plus de conseils pendant 60 jours ; clic de robot ignoré ----------

function threeTipsSent(click: (i: number) => number | null) {
  const s = student({ facts: [f("signup", NOW - 20 * D), f("course", NOW - 19 * D), f("mock", NOW - 10 * D), f("checkout", NOW - H)], offersOptIn: true });
  const keys = ["premier_cours", "brancher_assistant", "apres_premier_examen"] as const;
  const at = [NOW - 20 * D + 2 * H, NOW - 18 * D, NOW - 10 * D + H];
  const history = keys.map((rule, i) => {
    const sentAt = at[i];
    const c = click(i);
    return { key: `hist-${i}`, rule, sentAt, deliveredAt: sentAt + 1000, clickedAt: c === null ? null : sentAt + 1000 + c };
  });
  return { s, history };
}

test("trois conseils d'affilée sans clic : le suivant est retenu", () => {
  const { s, history } = threeTipsSent(() => null);
  // Un quatrième conseil : « après les examens » demain.
  const exam = NOW - 2 * H;
  const s2 = { ...s, exams: [{ course: "X", at: exam }] };
  const d = of(plan({ student: s2, settings: ALL_AUTO, now: NOW, until: NOW + 5 * D, history }), "apres_examens")[0];
  assert.equal(d.status, "retenu");
  assert.equal(d.reason, "sans_clic");
  // Une offre n'est pas un conseil : elle part.
  assert.equal(of(plan({ student: s2, settings: ALL_AUTO, now: NOW, until: NOW + 5 * D, history }), "paiement_interrompu")[0].status, "prevu");
});

test("un vrai clic sur l'un des trois conseils : le suivant part", () => {
  const { s, history } = threeTipsSent((i) => (i === 1 ? 5 * 60_000 : null));
  const s2 = { ...s, exams: [{ course: "X", at: NOW - 2 * H }] };
  assert.equal(of(plan({ student: s2, settings: ALL_AUTO, now: NOW, until: NOW + 5 * D, history }), "apres_examens")[0].status, "prevu");
});

test("clic de robot (quelques secondes après la livraison) : ne compte pas", () => {
  const { s, history } = threeTipsSent((i) => (i === 1 ? 2000 : null));
  const s2 = { ...s, exams: [{ course: "X", at: NOW - 2 * H }] };
  assert.equal(of(plan({ student: s2, settings: ALL_AUTO, now: NOW, until: NOW + 5 * D, history }), "apres_examens")[0].reason, "sans_clic");
});

test("passé 60 jours après le dernier conseil sans clic, les conseils reprennent", () => {
  const { s, history } = threeTipsSent(() => null);
  const later = NOW + 55 * D; // dernier conseil à NOW-10j : 65 jours plus tard
  const s2 = { ...s, exams: [{ course: "X", at: later - 2 * H }] };
  const d = of(plan({ student: s2, settings: ALL_AUTO, now: later, until: later + 5 * D, history }), "apres_examens")[0];
  assert.equal(d.status, "prevu");
});

// ---------- Après coup : « l'a fait », « a cliqué », trop tôt, sans suite ----------

test("issue d'un mail parti : l'a fait, a cliqué, trop tôt pour savoir, sans suite", () => {
  const sentAt = NOW - 2 * D;
  const base = [f("signup", sentAt - 2 * H)];
  const run = (facts: Fact[], clickedAt: number | null, now = NOW) => {
    const s = student({ facts });
    const key = keyOf(s, "premier_cours");
    const history = [{ key, rule: "premier_cours" as const, sentAt, deliveredAt: sentAt + 1000, clickedAt }];
    return of(plan({ student: s, settings: ALL_AUTO, now, until: now + D, history }), "premier_cours")[0].outcome;
  };
  assert.equal(run([...base, f("course", sentAt + D)], null), "fait");
  assert.equal(run(base, sentAt + H), "clic");
  assert.equal(run(base, null), "trop_tot");
  assert.equal(run(base, null, sentAt + 4 * D), "sans_suite");
});

// ---------- Simulation : le simulateur et la relecture des 30 jours ----------

test("simulation : un mail passé compte comme parti, même en mode accord, et son clic vient du simulateur", () => {
  const s = student({ facts: [f("signup", NOW - 10 * D), f("course", NOW - 9 * D)] });
  const ask = { ...ALL_AUTO, modes: { ...ALL_AUTO.modes, brancher_assistant: "ask" as const } };
  const ds = plan({ student: s, settings: ask, now: NOW, until: NOW + D, since: NOW - 30 * D, simulate: { click: () => true } });
  const d = of(ds, "brancher_assistant")[0];
  assert.equal(d.status, "envoye");
  assert.equal(d.outcome, "clic");
});

test("rappel d'un examen déjà passé : il ne part plus, même dû depuis moins de 4 jours", () => {
  const exam = NOW - H;
  const s = student({ facts: [f("signup", NOW - 20 * D), f("course", NOW - 20 * D)], exams: [{ course: "X", at: exam }] });
  const ds = of(plan({ student: s, settings: ALL_AUTO, now: NOW, until: NOW + D, since: NOW - 3 * D }), "examen_proche");
  assert.equal(ds.length, 1);
  assert.equal(ds[0].daysBefore, 2);
  assert.equal(ds[0].reason, "trop_tard");
});

// ---------- Juste avant l'envoi : tous les contrôles refaits ----------

test("désinscrit entre la validation et l'envoi : pas d'envoi", async () => {
  const { checkBeforeSend } = await import("../lib/relances/engine");
  const ask = { ...ALL_AUTO, modes: { ...ALL_AUTO.modes, brancher_assistant: "ask" as const } };
  const s = student({ facts: [f("signup", NOW - 2 * D), f("course", NOW - 25 * H)] });
  const key = keyOf(s, "brancher_assistant");
  const approved = new Set([key]);
  const at = NOW;
  assert.deepEqual(checkBeforeSend({ student: s, settings: ask, now: at, approved }, key).ok, true);
  const unsubscribed = { ...s, tipsOffAt: NOW - 60_000 };
  const r = checkBeforeSend({ student: unsubscribed, settings: ask, now: at, approved }, key);
  assert.equal(r.ok, false);
  assert.equal(r.decision?.reason, "refuse_conseils");
});

test("juste avant l'envoi : action faite entre-temps, accord manquant, déjà parti, fait disparu = pas d'envoi", async () => {
  const { checkBeforeSend } = await import("../lib/relances/engine");
  const s = student({ facts: [f("signup", NOW - 2 * D), f("course", NOW - 25 * H)] });
  const key = keyOf(s, "brancher_assistant");
  assert.equal(checkBeforeSend({ student: { ...s, facts: [...s.facts, f("mcp", NOW - 60_000)] }, settings: ALL_AUTO, now: NOW }, key).decision?.reason, "deja_fait");
  const ask = { ...ALL_AUTO, modes: { ...ALL_AUTO.modes, brancher_assistant: "ask" as const } };
  assert.equal(checkBeforeSend({ student: s, settings: ask, now: NOW }, key).decision?.status, "a_valider");
  const history = [{ key, rule: "brancher_assistant" as const, sentAt: NOW - H, deliveredAt: null, clickedAt: null }];
  assert.equal(checkBeforeSend({ student: s, settings: ALL_AUTO, now: NOW, history }, key).ok, false);
  const r = checkBeforeSend({ student: { ...s, facts: [f("signup", NOW - 2 * D)] }, settings: ALL_AUTO, now: NOW }, key);
  assert.equal(r.ok, false);
  assert.equal(r.decision, null);
  const off = { ...ALL_AUTO, modes: { ...ALL_AUTO.modes, brancher_assistant: "off" as const } };
  assert.equal(checkBeforeSend({ student: s, settings: off, now: NOW }, key).ok, false);
});

// ---------- Rien ne part sans la variable ET l'interrupteur ----------

test("variable RELANCES_ENABLED absente = rien ne part, même interrupteur allumé", async () => {
  const { canSend } = await import("../lib/relances/engine");
  assert.equal(canSend({ ...ALL_AUTO, enabled: true }, {}), false);
  assert.equal(canSend({ ...ALL_AUTO, enabled: true }, { RELANCES_ENABLED: "0" }), false);
  assert.equal(canSend({ ...ALL_AUTO, enabled: false }, { RELANCES_ENABLED: "1" }), false);
  assert.equal(canSend({ ...ALL_AUTO, enabled: true }, { RELANCES_ENABLED: "1" }), true);
  assert.equal(canSend(DEFAULT_SETTINGS, { RELANCES_ENABLED: "1" }), false, "au premier démarrage, l'interrupteur est en pause");
});

// ---------- Corrections de la revue ----------

test("validé en retard : il part à la prochaine heure permise, pas d'un coup hors fenêtre", () => {
  // Dû le samedi 26/12 à 11 h ; accord donné le dimanche 27 à 21 h (Paris) : il part le lundi matin.
  const s = student({ facts: [f("signup", Date.UTC(2026, 11, 26, 8, 0))] });
  const ask = { ...ALL_AUTO, modes: { ...ALL_AUTO.modes, premier_cours: "ask" as const } };
  const key = keyOf(s, "premier_cours", ask);
  const sundayNight = Date.UTC(2026, 11, 27, 20, 0);
  const d = of(plan({ student: s, settings: ask, now: sundayNight, until: sundayNight + D, approved: new Set([key]) }), "premier_cours")[0];
  assert.equal(d.status, "prevu");
  const monday8 = Date.UTC(2026, 11, 28, 7, 0);
  assert.ok(d.at >= monday8 && d.at < monday8 + H, new Date(d.at).toISOString());
});

test("validés en retard à deux : la limite du jour vaut au moment réel de l'envoi", () => {
  // Dus samedi (premier cours) et lundi 8 h (après le premier examen), validés lundi 10 h : un seul part maintenant.
  const s = student({ facts: [f("signup", NOW - 2 * D - 2 * H), f("mock", NOW - D - 3 * H)] });
  const ask = { ...ALL_AUTO, modes: { ...ALL_AUTO.modes, premier_cours: "ask" as const, apres_premier_examen: "ask" as const } };
  const ks = plan({ student: s, settings: ask, now: NOW - 3 * D, until: NOW + D, since: NOW - 4 * D, simulate: { click: () => false } }).map((d) => d.key);
  const ds = plan({ student: s, settings: ask, now: NOW, until: NOW + 5 * D, approved: new Set(ks) });
  const now = ds.filter((d) => d.status === "a_envoyer");
  assert.equal(now.length, 1, JSON.stringify(ds.map((d) => [d.rule, d.status, d.reason])));
});

test("sept jours sans venir : jamais deux en 30 jours, même si la venue d'avant n'est plus connue", () => {
  const exam = [{ course: "X", at: NOW + 40 * D }];
  // Un mail « sept jours » est parti il y a 10 jours ; la venue qui l'avait appelé a été écrasée.
  const history = [{ key: "s1|sept_jours|ancienne", rule: "sept_jours" as const, sentAt: NOW - 10 * D, deliveredAt: null, clickedAt: null }];
  const s = student({ facts: [f("signup", NOW - 30 * D), f("course", NOW - 30 * D), f("activity", NOW - 8 * D)], exams: exam });
  const ds = plan({ student: s, settings: ALL_AUTO, now: NOW, until: NOW + 10 * D, history });
  assert.equal(of(ds, "sept_jours").length, 0);
  // Sans cet envoi, la même venue appelle bien un mail.
  assert.equal(of(plan({ student: s, settings: ALL_AUTO, now: NOW, until: NOW + 10 * D }), "sept_jours").length, 1);
});

test("suspension par l'admin : retient ce qui n'est pas parti, pas le passé rejoué", () => {
  const s = student({ pausedAt: NOW - D, facts: [f("signup", NOW - 10 * D)] });
  const replayed = of(plan({ student: s, settings: ALL_AUTO, now: NOW, until: NOW, since: NOW - 30 * D, simulate: { click: () => false } }), "premier_cours")[0];
  assert.equal(replayed.status, "envoye");
  assert.equal(one(student({ pausedAt: NOW - D, facts: [f("signup", NOW - H)] }), "premier_cours").reason, "suspendu");
});

test("refus des offres : un client peut les refuser, et le refus l'emporte", () => {
  const facts = [f("signup", NOW - 10 * D), f("course", NOW - 10 * D), f("checkout", NOW - H)];
  const d = one(student({ facts, paid: true, offersOffAt: NOW - D }), "paiement_interrompu");
  assert.equal(d.status, "retenu");
  assert.equal(d.reason, "refuse_offres");
});

test("rappel d'examen : la clé suit le cours, pas son code (renommer le code ne renvoie rien)", () => {
  const base = { facts: [f("signup", NOW - 20 * D), f("course", NOW - 20 * D)] };
  const a = of(plan({ student: student({ ...base, exams: [{ course: "CS-202", courseId: "c1", at: NOW + 7 * D + H }] }), settings: ALL_AUTO, now: NOW, until: NOW + 2 * D }), "examen_proche")[0];
  const b = of(plan({ student: student({ ...base, exams: [{ course: "CS-202b", courseId: "c1", at: NOW + 7 * D + H }] }), settings: ALL_AUTO, now: NOW, until: NOW + 2 * D }), "examen_proche")[0];
  assert.equal(a.key, b.key);
});

// ---------- Pause générale et durée de validité (consigne du 27/12, prototype + règle dure 2) ----------

test("pause générale : un conseil dû pendant la pause est retenu « en pause » et ne part pas à la reprise", () => {
  const signup = NOW - 5 * H; // conseil « premier cours » dû à NOW - 3 h, dans la fenêtre
  const s = student({ facts: [f("signup", signup)] });
  const without = one(s, "premier_cours");
  assert.equal(without.status, "a_envoyer", "sans pause, il part maintenant");
  const ds = plan({ student: s, settings: ALL_AUTO, now: NOW, until: NOW + 10 * D, pauses: [{ from: NOW - 4 * H, to: NOW - H }] });
  const [d] = of(ds, "premier_cours");
  assert.equal(d.status, "retenu");
  assert.equal(d.reason, "en_pause");
});

test("pause générale : une offre ou un rappel dû pendant la pause ne part pas non plus à la reprise", () => {
  const exam = NOW + 7 * D - 3 * H; // palier J-7 dû à NOW - 3 h
  const s = student({ paid: true, facts: [f("signup", NOW - 20 * D), f("course", NOW - 20 * D), f("checkout", NOW - 6 * H)], exams: [{ course: "CS-202", at: exam }] });
  const ds = plan({ student: s, settings: ALL_AUTO, now: NOW, until: NOW + 10 * D, pauses: [{ from: NOW - 8 * H, to: NOW - H }] });
  const reminder = of(ds, "examen_proche").find((d) => d.daysBefore === 7)!;
  assert.equal(reminder.status, "retenu");
  assert.equal(reminder.reason, "en_pause");
  const [offer] = of(ds, "paiement_interrompu");
  assert.equal(offer.status, "retenu");
  assert.equal(offer.reason, "en_pause");
});

test("pause ouverte : conseils, offres et rappels ne sont plus prévus ; « Pro résilié » suit son propre mode", () => {
  const s = student({ paid: true, facts: [f("signup", NOW - 30 * 60_000), f("purchase", NOW - 30 * D), f("cancel", NOW - 30 * 60_000)] });
  const ds = plan({ student: s, settings: { ...ALL_AUTO, enabled: false }, now: NOW, until: NOW + 10 * D, pauses: [{ from: NOW - H, to: null }] });
  // Pas encore dû : rien n'est annoncé (comme le prototype) ; il partira si la reprise vient avant sa date.
  assert.deepEqual(of(ds, "premier_cours"), []);
  const dueNow = plan({ student: student({ facts: [f("signup", NOW - 3 * H)] }), settings: { ...ALL_AUTO, enabled: false }, now: NOW, until: NOW + 10 * D, pauses: [{ from: NOW - 2 * H, to: null }] });
  const [tip] = of(dueNow, "premier_cours");
  assert.equal(tip.status, "retenu");
  assert.equal(tip.reason, "en_pause", "déjà dû pendant la pause ouverte : retenu");
  const [cancel] = of(ds, "pro_resilie");
  assert.equal(cancel.status, "prevu", "le mail de résiliation n'est pas arrêté par la pause");
  assert.equal(cancel.at, NOW + 30 * 60_000);
  const off = of(plan({ student: s, settings: { ...ALL_AUTO, enabled: false, modes: { ...ALL_AUTO.modes, pro_resilie: "off" } }, now: NOW, until: NOW + 10 * D, pauses: [{ from: NOW - H, to: null }] }), "pro_resilie");
  assert.deepEqual(off, [], "son propre mode : coupé, il ne part pas");
});

test("pause générale : un mail déjà dû et pas parti quand la pause commence ne part pas à la reprise (accord donné entre-temps)", () => {
  const s = student({ facts: [f("signup", NOW - 12 * H)] }); // dû à NOW - 10 h
  const ask = { ...ALL_AUTO, modes: { ...ALL_AUTO.modes, premier_cours: "ask" as const } };
  const key = one(s, "premier_cours", ask).key;
  const pauses = [{ from: NOW - 8 * H, to: NOW - H }];
  const [d] = of(plan({ student: s, settings: ask, now: NOW, until: NOW + D, approved: new Set([key]), pauses }), "premier_cours");
  assert.equal(d.status, "retenu");
  assert.equal(d.reason, "en_pause");
  const [auto] = of(plan({ student: s, settings: ALL_AUTO, now: NOW, until: NOW + D, pauses }), "premier_cours");
  assert.equal(auto.reason, "en_pause", "en automatique aussi (décalé hors heures puis rattrapé par la pause)");
});

test("pause générale : un mail déjà expiré avant la pause garde sa raison", () => {
  const s = student({ facts: [f("signup", NOW - 6 * D)] }); // dû il y a 6 jours, validité 4 jours
  const [d] = of(plan({ student: s, settings: ALL_AUTO, now: NOW, until: NOW + D, pauses: [{ from: NOW - H, to: null }] }), "premier_cours");
  assert.equal(d.status, "retenu");
  assert.equal(d.reason, "trop_tard");
});

test("pause de durée nulle (coupé puis rallumé au même instant) : rien n'est retenu", () => {
  const s = student({ facts: [f("signup", NOW - 3 * H)] }); // dû à NOW - 1 h
  const [d] = of(plan({ student: s, settings: ALL_AUTO, now: NOW, until: NOW + D, pauses: [{ from: NOW - 60_000, to: NOW - 60_000 }] }), "premier_cours");
  assert.equal(d.status, "a_envoyer");
});

test("après la reprise : un mail dû après la fin de la pause part normalement", () => {
  const s = student({ facts: [f("signup", NOW - 3 * H)] }); // dû à NOW - 1 h, après la reprise
  const [d] = of(plan({ student: s, settings: ALL_AUTO, now: NOW, until: NOW + 10 * D, pauses: [{ from: NOW - 10 * H, to: NOW - 2 * H }] }), "premier_cours");
  assert.equal(d.status, "a_envoyer");
});

test("« Pro résilié » : valable 4 jours, comme les autres", () => {
  const s = student({ paid: true, facts: [f("signup", NOW - 40 * D), f("purchase", NOW - 30 * D), f("cancel", NOW - 5 * D)] });
  const [d] = of(plan({ student: s, settings: ALL_AUTO, now: NOW, until: NOW + 10 * D }), "pro_resilie");
  assert.equal(d.status, "retenu");
  assert.equal(d.reason, "trop_tard");
});

test("rappel d'examen : il perd son sens dès que le palier suivant est dû, même dans la durée de validité", () => {
  const exam = NOW + 7 * D - H; // J-7 dû à NOW - 1 h ; J-14 dû il y a 7 jours
  const s = student({ facts: [f("signup", NOW - 30 * D), f("course", NOW - 30 * D)], exams: [{ course: "CS-202", at: exam }] });
  const settings: Settings = { ...ALL_AUTO, keepDays: 10, modes: { ...ALL_AUTO.modes, examen_proche: "ask" } };
  // J-14 validé seulement maintenant : le palier J-7 est déjà dû, le J-14 ne part plus.
  const ds = of(plan({ student: s, settings, now: NOW, until: NOW + 10 * D, approved: new Set([`s1|examen_proche|CS-202@${new Date(exam).toISOString().slice(0, 16)}#J14`]) }), "examen_proche");
  const j14 = ds.find((d) => d.daysBefore === 14)!;
  assert.equal(j14.status, "retenu");
  assert.equal(j14.reason, "trop_tard");
});
