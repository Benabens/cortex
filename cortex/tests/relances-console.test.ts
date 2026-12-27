/**
 * RELANCES, la console (lot C) : ce que les écrans montrent, calculé à partir des décisions du
 * moteur (engine.ts) sans aucune règle propre. Pur : pas de base, pas d'horloge.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Decision, RuleId, Status } from "../lib/relances/types";

const H = 3_600_000;
const D = 24 * H;
/** Lundi 28 décembre 2026, 9 h 12 à Paris (8 h 12 UTC). */
const NOW = Date.UTC(2026, 11, 28, 8, 12);

function dec(studentId: string, rule: RuleId, at: number, status: Status, extra: Partial<Decision> = {}): Decision {
  return { key: `${studentId}|${rule}|${at}`, rule, studentId, factAt: at - H, dueAt: at, at, status, reason: null, log: [], ...extra };
}

test("À venir : les mails à valider d'abord, puis les deux prochains jours groupés par jour (Paris) et par mail", async () => {
  const { upcoming } = await import("../lib/relances/console");
  const ds: Decision[] = [
    dec("a", "premier_cours", NOW + 5 * H, "a_valider"),
    dec("b", "premier_cours", NOW + 2 * H, "a_valider"),
    // Aujourd'hui : deux « Brancher » regroupés, un retiré qui reste visible (pour le remettre).
    dec("c", "brancher_assistant", NOW + 3 * H, "prevu"),
    dec("d", "brancher_assistant", NOW + 4 * H, "retire", { reason: "retire" }),
    dec("e", "examen_proche", NOW + 1 * H, "prevu"),
    // Demain, 7 h UTC = 8 h à Paris.
    dec("f", "apres_examens", Date.UTC(2026, 11, 29, 7), "prevu"),
    // Après-demain : hors des deux jours ; un rappel d'examen déjà daté compte dans « plus tard ».
    dec("g", "examen_proche", NOW + 3 * D, "prevu"),
    dec("h", "premier_cours", NOW + 3 * D, "prevu"),
    // Ni parti, ni retenu, ni annulé dans « À venir ».
    dec("i", "premier_cours", NOW - H, "envoye"),
    dec("j", "premier_cours", NOW + H, "retenu", { reason: "suspendu" }),
    dec("k", "premier_cours", NOW + H, "annule", { reason: "deja_fait" }),
    // Dû maintenant : part au prochain passage, montré aujourd'hui.
    dec("l", "sept_jours", NOW, "a_envoyer"),
  ];
  const v = upcoming(ds, NOW);
  assert.deepEqual(v.toApprove.map((d) => d.studentId), ["b", "a"]);
  assert.deepEqual(v.days.map((x) => x.label), ["Aujourd'hui", "Demain"]);
  const today = v.days[0];
  assert.deepEqual(today.groups.map((g) => [g.rule, g.items.map((d) => d.studentId)]), [
    ["sept_jours", ["l"]],
    ["examen_proche", ["e"]],
    ["brancher_assistant", ["c", "d"]],
  ]);
  assert.equal(today.count, 3, "le mail retiré ne compte pas");
  assert.equal(v.days[1].groups[0].rule, "apres_examens");
  assert.equal(v.laterReminders, 1);
});

test("À venir : rien de prévu, des jours vides ne sont pas inventés", async () => {
  const { upcoming } = await import("../lib/relances/console");
  const v = upcoming([], NOW);
  assert.deepEqual(v, { toApprove: [], days: [], laterReminders: 0 });
});

// ---------------- journal ----------------

type Entry = import("../lib/relances/console").JournalEntry;
const entry = (studentId: string, rule: RuleId, at: number, status: Status, extra: Partial<Entry> = {}): Entry =>
  ({ key: `${studentId}|${rule}|${at}`, studentId, rule, status, reason: null, at, ...extra });

test("journal : un mail parti dit « L'a fait » ou « A cliqué », jamais « a marché » ; un mail retenu dit pourquoi", async () => {
  const { statusText } = await import("../lib/relances/console");
  assert.deepEqual(statusText(entry("a", "premier_cours", NOW, "envoye", { outcome: "fait" })), { pill: "L'a fait", tone: "done", detail: "il crée son premier cours" });
  assert.deepEqual(statusText(entry("a", "premier_cours", NOW, "envoye", { outcome: "clic" })), { pill: "A cliqué", tone: "accent", detail: "" });
  assert.deepEqual(statusText(entry("a", "premier_cours", NOW, "envoye", { outcome: "trop_tot" })), { pill: "Parti", tone: "neutral", detail: "trop tôt pour savoir" });
  assert.deepEqual(statusText(entry("a", "premier_cours", NOW, "envoye", { outcome: "sans_suite" })), { pill: "Parti", tone: "neutral", detail: "sans suite" });
  assert.deepEqual(statusText(entry("a", "premier_cours", NOW, "retenu", { reason: "trop_de_mails_semaine", count: 3 })), { pill: "Retenu", tone: "warn", detail: "Déjà 3 mails en 7 jours, abandonné" });
  assert.deepEqual(statusText(entry("a", "premier_cours", NOW, "annule", { reason: "deja_fait" })), { pill: "Inutile", tone: "neutral", detail: "L'a déjà fait tout seul" });
  assert.deepEqual(statusText(entry("a", "premier_cours", NOW, "retire", { reason: "retire" })), { pill: "Retiré", tone: "neutral", detail: "Tu l'as retiré" });
  const all = ["fait", "clic", "trop_tot", "sans_suite"].map((o) => statusText(entry("a", "examen_proche", NOW, "envoye", { outcome: o as Entry["outcome"] })));
  assert.ok(all.every((s) => !/marché/i.test(`${s.pill} ${s.detail}`)));
});

test("journal : recherche (nom, mail, adresse), filtre partis / non envoyés, filtre par raison regroupée", async () => {
  const { journalView } = await import("../lib/relances/console");
  const rows = [
    entry("a", "premier_cours", NOW - H, "envoye", { outcome: "clic" }),
    entry("b", "brancher_assistant", NOW - 2 * H, "retenu", { reason: "deja_un_mail_ce_jour", count: 1 }),
    entry("c", "premier_cours", NOW - 3 * H, "retenu", { reason: "trop_de_mails_semaine", count: 2 }),
    entry("a", "sept_jours", NOW - 4 * H, "retenu", { reason: "sans_clic", count: 3 }),
  ];
  const people = new Map([["a", "Léa M. lea@example.test"], ["b", "Hugo P. hugo@example.test"], ["c", "Inès K. ines@example.test"]]);
  const all = journalView(rows, people, { q: "", status: "tous", why: "" });
  assert.deepEqual(all.counts, { tous: 4, partis: 1, non: 3 });
  assert.equal(journalView(rows, people, { q: "lea", status: "tous", why: "" }).rows.length, 2, "par nom, sans accent ni majuscule");
  assert.equal(journalView(rows, people, { q: "brancher", status: "tous", why: "" }).rows[0].studentId, "b", "par nom de mail");
  assert.equal(journalView(rows, people, { q: "", status: "partis", why: "" }).rows.length, 1);
  const tooMany = journalView(rows, people, { q: "", status: "non", why: "Aurait fait trop de mails" });
  assert.deepEqual(tooMany.rows.map((r) => r.studentId), ["b", "c"]);
  assert.deepEqual(tooMany.counts, { tous: 2, partis: 0, non: 2 });
});

test("ces 7 derniers jours : partis, non envoyés par raison regroupée, et l'étudiant le plus sollicité (hors service)", async () => {
  const { lastWeek } = await import("../lib/relances/console");
  const rows = [
    entry("a", "premier_cours", NOW - 1 * D, "envoye"),
    entry("a", "examen_proche", NOW - 2 * D, "envoye"),
    entry("a", "pro_resilie", NOW - 2 * D, "envoye"),
    entry("b", "premier_cours", NOW - 3 * D, "envoye"),
    entry("b", "brancher_assistant", NOW - 3 * D, "retenu", { reason: "trop_de_mails_semaine", count: 2 }),
    entry("c", "brancher_assistant", NOW - 4 * D, "retenu", { reason: "deja_un_mail_ce_jour", count: 1 }),
    entry("c", "premier_cours", NOW - 4 * D, "annule", { reason: "deja_fait" }),
    entry("d", "premier_cours", NOW - 8 * D, "envoye"),
  ];
  const w = lastWeek(rows, NOW);
  assert.equal(w.sent, 4);
  assert.equal(w.held, 3);
  assert.deepEqual(w.reasons, [{ label: "Aurait fait trop de mails", n: 2 }, { label: "L'a déjà fait tout seul", n: 1 }]);
  assert.deepEqual(w.top, { studentId: "a", n: 2 });
  assert.equal(lastWeek([], NOW).top, null);
});

// ---------------- réglages : pression ----------------

test("pression : pour chaque étudiant, le plus de mails reçus sur 7 jours glissants (hors service), en histogramme 0, 1, 2, 3, 4+", async () => {
  const { pressure } = await import("../lib/relances/console");
  const ds = [
    // a : 3 conseils en 6 jours, puis un 4e 10 jours plus tard → pire semaine = 3.
    dec("a", "premier_cours", NOW - 20 * D, "envoye"),
    dec("a", "brancher_assistant", NOW - 17 * D, "envoye"),
    dec("a", "apres_premier_examen", NOW - 14.5 * D, "envoye"),
    dec("a", "sept_jours", NOW - 4 * D, "envoye"),
    // b : un mail de service seul ne compte pas ; un mail retenu non plus.
    dec("b", "pro_resilie", NOW - 2 * D, "envoye"),
    dec("b", "premier_cours", NOW - 2 * D, "retenu", { reason: "suspendu" }),
    // c : 1.
    dec("c", "examen_proche", NOW - 1 * D, "envoye"),
  ];
  const p = pressure(ds, ["a", "b", "c", "d"]);
  assert.deepEqual(p.histogram, [2, 1, 0, 1, 0]);
  assert.equal(p.total, 5);
  assert.equal(p.top, 3);
});

// ---------------- parcours : phrases et simulateur ----------------

test("parcours : la phrase de chaque mail suit le délai réglé", async () => {
  const { ruleSentence } = await import("../lib/relances/console");
  const { DEFAULT_SETTINGS } = await import("../lib/relances/rules");
  assert.equal(ruleSentence("premier_cours", DEFAULT_SETTINGS), "2 heures après qu'il s'inscrit, s'il n'a créé aucun cours.");
  assert.equal(ruleSentence("brancher_assistant", DEFAULT_SETTINGS), "Un jour après qu'il crée son premier cours, s'il n'a branché ni Claude ni ChatGPT.");
  assert.equal(ruleSentence("pro_resilie", DEFAULT_SETTINGS), "1 heure après qu'il résilie son abonnement.");
  assert.equal(ruleSentence("examen_proche", DEFAULT_SETTINGS), "14, 7 et 2 jours avant un examen. Tous les examens proches dans un seul mail.");
  assert.equal(ruleSentence("sept_jours", { ...DEFAULT_SETTINGS, delays: { sept_jours: 10 } }), "Il ne vient plus depuis 10 jours et il a un examen dans les 60 jours.");
  assert.equal(ruleSentence("brancher_assistant", { ...DEFAULT_SETTINGS, delays: { brancher_assistant: 48 } }).startsWith("Deux jours après"), true);
});

test("simulateur : un étudiant inventé passe par le moteur ; ce qu'il recevrait en six semaines, jour par jour", async () => {
  const { simulate } = await import("../lib/relances/console");
  const { DEFAULT_SETTINGS, RULE_ORDER } = await import("../lib/relances/rules");
  const { localDay } = await import("../lib/relances/time");
  const auto = { ...DEFAULT_SETTINGS, modes: Object.fromEntries(RULE_ORDER.map((r) => [r, "auto"])) as typeof DEFAULT_SETTINGS.modes };
  // Lundi 28 décembre 2026, 14 h à Paris.
  const T = Date.UTC(2026, 11, 28, 13);
  // Examen blanc au jour 8 : sa venue ouvre « Sept jours » (jour 15), reporté d'une heure par la
  // limite de 2 par semaine (jours 8 et 10 déjà comptés), puis parti le jour même.
  const sim = { course: 2, mcp: 30, mock: 8, exam: 24, weekly: false, click: true };
  const r = simulate(auto, sim, T);
  const day = (t: number) => localDay(t, "Europe/Paris") - localDay(T, "Europe/Paris");
  assert.deepEqual(r.sent.map((d) => [day(d.at), d.rule]), [
    [0, "premier_cours"],
    [3, "brancher_assistant"],
    [8, "apres_premier_examen"],
    [10, "examen_proche"],
    [15, "sept_jours"],
    [17, "examen_proche"],
    [22, "examen_proche"],
    [25, "apres_examens"],
  ]);
  // Le même étudiant qui branche son assistant le jour même : plus de « Brancher ».
  assert.ok(!simulate(auto, { ...sim, mcp: 0 }, T).sent.some((d) => d.rule === "brancher_assistant"));
  // Un mail coupé n'apparaît nulle part.
  const off = simulate({ ...auto, modes: { ...auto.modes, examen_proche: "off" } }, sim, T);
  assert.ok(![...off.sent, ...off.held].some((d) => d.rule === "examen_proche"));
  // Sans clic, après trois conseils : retenu, avec la raison.
  const cold = simulate(auto, { ...sim, click: false }, T);
  assert.ok(cold.held.some((d) => d.reason === "sans_clic"));
});

// ---------------- pourquoi, et l'histoire d'un étudiant ----------------

const student = (facts: Array<[import("../lib/relances/types").FactKind, number]>, exams: Array<[string, number]> = []) => ({
  id: "s1", locale: "fr" as const, timezone: null, facts: facts.map(([kind, at]) => ({ kind, at })), exams: exams.map(([course, at]) => ({ course, courseId: course, at })),
  paid: false, offersOptIn: false, offersOffAt: null, tipsOffAt: null, remindersOffAt: null, bouncedAt: null, pausedAt: null,
});

test("pourquoi : chaque mail dit sur quoi il part, depuis les faits de l'étudiant", async () => {
  const { whyLine } = await import("../lib/relances/console");
  const s = student([["signup", NOW - 3 * H]]);
  // Mesuré au moment du départ du mail (passé ou à venir), pas au moment où la console est ouverte.
  assert.equal(whyLine(dec("s1", "premier_cours", NOW + H, "a_valider"), s), "Inscrit depuis 4 h, aucun cours");
  assert.equal(whyLine(dec("s1", "premier_cours", NOW - H, "envoye"), s), "Inscrit depuis 2 h, aucun cours");
  assert.equal(whyLine(dec("s1", "premier_cours", NOW + H, "a_valider"), student([["signup", NOW - 2 * D]])), "Inscrit depuis 2 jours, aucun cours");
  const exams = [{ course: "CS-202", at: NOW + 7 * D }, { course: "MATH-203", at: NOW + 9 * D }];
  assert.equal(whyLine(dec("s1", "examen_proche", NOW, "prevu", { exams, daysBefore: 7 }), s), "CS-202 dans 7 jours, MATH-203 dans 9 jours");
  assert.equal(whyLine(dec("s1", "sept_jours", NOW, "prevu", { factAt: NOW - 7 * D, exams: [{ course: "PHYS-101", at: NOW + 20 * D }] }), s), "Pas venu depuis 7 jours, PHYS-101 dans 20 jours");
  assert.equal(whyLine(dec("s1", "apres_examens", NOW, "prevu", { exams: [{ course: "ECON 110", at: NOW - D }] }), s), "Son dernier examen (ECON 110) est passé");
  const pushed = dec("s1", "brancher_assistant", NOW, "prevu", { log: [{ at: NOW - H, event: "reporte_jour" }] });
  assert.equal(whyLine(pushed, s), "Cours créé, ni Claude ni ChatGPT branché. Reporté pour ne pas en envoyer deux de suite");
});

test("histoire d'un étudiant : faits, mails partis et retenus, maintenant, mails à venir et examens, du plus récent au plus ancien", async () => {
  const { story } = await import("../lib/relances/console");
  const s = student(
    [["signup", NOW - 10 * D], ["course", NOW - 10 * D + H], ["activity", NOW - 6 * D], ["activity", NOW - 3 * D], ["activity", NOW - 2 * D]],
    [["CS-202", NOW + 5 * D]],
  );
  const journal = [
    entry("s1", "premier_cours", NOW - 10 * D + 2 * H, "annule", { reason: "deja_fait" }),
    entry("s1", "brancher_assistant", NOW - 9 * D, "envoye", { outcome: "sans_suite" }),
  ];
  const planned = [dec("s1", "examen_proche", NOW + 3 * D, "prevu", { exams: [{ course: "CS-202", at: NOW + 5 * D }] }), dec("s1", "apres_examens", NOW + 6 * D, "a_valider", { exams: [{ course: "CS-202", at: NOW + 5 * D }] })];
  const items = story(s, planned, journal, NOW);
  assert.deepEqual(items.map((x) => [x.kind, x.title, x.detail]), [
    ["planned", "Après les examens", "Attend ton accord"],
    ["exam", "Examen : CS-202", ""],
    ["planned", "L'examen approche", "Partira : CS-202 dans 2 jours"],
    ["now", "Maintenant", ""],
    ["fact", "S'entraîne", "dernière séance sur 3"],
    ["sent", "Brancher Claude ou ChatGPT", "Parti, sans suite"],
    ["held", "Premier cours", "Pas envoyé : l'a déjà fait tout seul"],
    ["fact", "Crée un cours", ""],
    ["fact", "S'inscrit", ""],
  ]);
});

test("histoire d'un étudiant : la page n'envoie que la dernière venue, le nombre de venues est donné à part", async () => {
  const { story } = await import("../lib/relances/console");
  const s = student([["signup", NOW - 10 * D], ["activity", NOW - D]]);
  const visit = story(s, [], [], NOW, 12).find((x) => x.title === "S'entraîne");
  assert.equal(visit?.detail, "dernière séance sur 12");
});

test("groupe témoin : la phrase suit la part réglée, au lieu d'un « sur dix » écrit en dur", async () => {
  const { holdoutLine } = await import("../lib/relances/console");
  assert.equal(holdoutLine(0.1), "Un étudiant sur dix ne reçoit ni conseil ni offre");
  assert.equal(holdoutLine(0.2), "Un étudiant sur cinq ne reçoit ni conseil ni offre");
  assert.equal(holdoutLine(0.15), "15 % des étudiants ne reçoivent ni conseil ni offre");
});

test("règles : les échéances du rappel d'examen viennent du moteur", async () => {
  const { examReminderDays } = await import("../lib/relances/console");
  const { EXAM_REMINDER_DAYS } = await import("../lib/relances/engine");
  assert.equal(examReminderDays(), `${EXAM_REMINDER_DAYS.slice(0, -1).join(", ")} et ${EXAM_REMINDER_DAYS.at(-1)} jours`);
});
