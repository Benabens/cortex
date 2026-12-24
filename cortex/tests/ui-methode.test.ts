/**
 * Écrans Méthode et Tableau de bord de la refonte (maquette M2) : ce que leurs composants doivent
 * rendre dans chaque état. Les attendus viennent du brief (plus de bleu : dossiers, état installé,
 * étapes) et de docs/DESIGN_SYSTEM.md (pas de pilule, pas de carte dans une carte), jamais
 * recalculés depuis le composant.
 */
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { test } from "node:test";
import { DashboardBody } from "../components/dashboard/DashboardView";
import { FirstRunHero } from "../components/dashboard/FirstRunHero";
import { FirstStepsList } from "../components/dashboard/FirstSteps";
import { JobFailure } from "../components/dashboard/JobBanner";
import { InstallBox } from "../components/method/InstallBox";
import { fmt } from "../lib/i18n/format";
import { translator } from "../lib/i18n/translate";
import type { InstallState } from "../lib/method/install-state";
import type { Dash } from "../lib/ux/types";
import { renderIntl } from "./helpers/intl";

type Tr = (key: string, values?: Record<string, string | number>) => string;
const scoped = (ns: string, locale: "fr" | "en" = "fr"): Tr => {
  const t = translator(locale) as unknown as Tr;
  return (key, values) => t(`${ns}.${key}`, values);
};
const count = (html: string, needle: string) => html.split(needle).length - 1;

const install = (state: InstallState, locale: "fr" | "en" = "fr") =>
  renderIntl(h(InstallBox, { state, mcpAddress: "https://app.example.test/mcp", t: scoped("method.install", locale), f: fmt(locale) }), locale);

test("Installation, rien de fait : l'état est dit sans bleu, un bouton « Installer » ouvre deux étapes numérotées en bleu, l'adresse et la phrase à copier", () => {
  const html = install({ status: "none", localFolder: null, courses: [] });
  assert.match(html, /<h2[^>]*id="install-title"[^>]*>Installation<\/h2>/);
  assert.match(html, /data-status="none"[^>]*>.*Pas encore installée/);
  assert.doesNotMatch(html, /data-status="none"[^>]*text-accent-hi/);
  // Le bouton principal (bleu plein) ouvre les étapes sans rien charger : un <summary> de <details>.
  assert.match(html, /<details[^>]*><summary[^>]*bg-primary[^>]*>.*Installer<\/summary>/);
  assert.equal(count(html, "bg-primary "), 1, "un seul bouton principal");
  assert.match(html, /<a (?=[^>]*target="_blank")[^>]*href="https:\/\/claude\.ai\/directory\/connectors\/cortex-exam"[^>]*>Ajouter à Claude/);
  assert.match(html, />Ajouter à ChatGPT/);
  assert.equal(count(html, 'data-step=""'), 2);
  assert.match(html, /<span[^>]*data-step=""[^>]*text-accent-hi[^>]*>1<\/span>/);
  // L'adresse est entière, et ne se coupe qu'après « / » ou « . ».
  assert.ok(html.replaceAll("<wbr/>", "").includes("https://app.example.test/mcp"));
  assert.match(html, /example\.<wbr\/>test\/<wbr\/>mcp/);
  assert.match(html, /Installe Cortex\./);
  assert.match(html, /aria-label="Copier l’adresse du connecteur"/);
  assert.match(html, /aria-label="Copier la phrase"/);
  assert.match(html, /<a [^>]*href="\/compte\/assistants"[^>]*>Pas à pas pour chaque assistant/);
  assert.doesNotMatch(html, /d2-card|rounded-full|rounded-lg/);
});

test("Installation commencée : la phrase pour reprendre passe devant les étapes", () => {
  const html = install({ status: "started", localFolder: null, courses: [] });
  assert.match(html, /data-status="started"[^>]*>.*Commencée/);
  assert.match(html, /Ton installation a commencé\. Pour la reprendre, dis à ton assistant :/);
  assert.match(html, /aria-label="Copier la phrase pour reprendre"/);
  assert.ok(html.indexOf("Reprends l’installation de Cortex.") < html.indexOf("Branche Cortex sur Claude ou ChatGPT"));
  assert.equal(count(html, 'data-step=""'), 2);
});

test("Installation terminée : l'état est en bleu, le dossier se copie, chaque matière dit sa synchro et ouvre sa copie", () => {
  const html = install({
    status: "done",
    localFolder: "~/Etudes/automne-2026",
    courses: [
      { profileId: "p1", cortexId: "cs-202", name: "Computer Systems", code: "CS-202", lastSync: "2026-12-09 10:00:00" },
      { profileId: "p2", cortexId: "hum-285", name: "Enjeux mondiaux", code: "HUM-285", lastSync: null },
      { profileId: "p3", cortexId: null, name: "Analyse III", code: "Analyse III", lastSync: null },
    ],
  });
  assert.match(html, /<[a-z]+[^>]*data-status="done"[^>]*text-accent-hi[^>]*>.*Installée/);
  assert.match(html, /Ton assistant a terminé l’installation\./);
  assert.match(html, /Dossier sur ton ordinateur/);
  assert.match(html, /aria-label="Copier le chemin du dossier"/);
  assert.match(html, /Pour l’ouvrir sur Mac/);
  assert.match(html, /Synchronisée le 9 décembre 2026/);
  assert.match(html, /Jamais synchronisée/);
  assert.match(html, /Pas encore sur Cortex/);
  const copyLink = html.match(/<a [^>]*href="\/cours\/dossier\?course=cs-202"[^>]*>/)?.[0] ?? "";
  assert.match(copyLink, /aria-label="Voir la copie de CS-202 · Computer Systems"/);
  assert.equal(count(html, "Voir la copie</a>"), 2);
  // Un code égal au nom n'est pas répété.
  assert.equal(count(html, "Analyse III"), 1);
  assert.doesNotMatch(html, /d2-card|rounded-full|rounded-lg/);
});

test("Installation terminée mais une matière jamais synchronisée : « à mettre à jour » en ambre, la phrase qui finit, les chiffres", () => {
  const html = install({
    status: "done",
    localFolder: "~/Etudes/automne-2026",
    toUpdate: 1,
    courses: [
      { profileId: "p1", cortexId: "cs-202", name: "Computer Systems", code: "CS-202", lastSync: "2026-12-09 10:00:00" },
      { profileId: "p2", cortexId: "hum-285", name: "Enjeux mondiaux", code: "HUM-285", lastSync: null },
    ],
  });
  assert.match(html, /data-status="update"[^>]*text-warning[^>]*>.*À mettre à jour/);
  assert.match(html, /Une matière n’est pas encore à jour dans Cortex\. Pour finir, dis à ton assistant :/);
  assert.match(html, /aria-label="Copier la phrase de mise à jour"/);
  assert.match(html, /Mets à jour mes matières dans Cortex\./);
  assert.match(html, />2 matières</);
  assert.match(html, />9 décembre 2026</, "la dernière synchro est la plus récente des matières");
  assert.doesNotMatch(html, /bg-primary/, "rien à installer : pas de bouton principal");
});

test("Installation terminée et tout à jour : ni ambre ni phrase de mise à jour", () => {
  const html = install({
    status: "done",
    localFolder: null,
    toUpdate: 0,
    courses: [{ profileId: "p1", cortexId: "cs-202", name: "Computer Systems", code: "CS-202", lastSync: "2026-12-09 10:00:00" }],
  });
  assert.match(html, /data-status="done"/);
  assert.doesNotMatch(html, /text-warning|Mets à jour mes matières/);
  assert.match(html, />1 matière</);
});

test("Installation terminée sans dossier local ni matière : la box le dit", () => {
  const html = install({ status: "done", localFolder: null, courses: [] });
  assert.match(html, /Ta fiche n’indique pas de dossier sur ton ordinateur/);
  assert.match(html, /Aucune matière dans ta fiche pour l’instant\./);
});

/* ------------------------------------------------------------------ Tableau de bord */

const OLD_STYLE = /d2-hero|on-hero|hero-btn|rounded-full|rounded-lg|rounded-xl|emerald|cyan/;

const dash = (over: Partial<Dash> = {}): Dash => ({
  course: { id: "probabilites-demo", name: "Probabilités", short: "Proba", examCode: "DEMO-101", examKind: "final" },
  analyzed: true,
  stats: { total: 12, covered: 7, mastered: 3, due: 5, coveragePct: 64, masteryPct: 31 },
  next: { id: 1, label: "Théorème de Bayes", category: null, examWeight: 14, status: "never", mastery: null, count: 9, chapter: { lectureNo: 11, title: "Probabilités conditionnelles" } },
  upNext: [{ id: 2, label: "Variables aléatoires", category: null, examWeight: 9, status: "due", mastery: 4, count: 7, chapter: { lectureNo: 3, title: "Lois usuelles" } }],
  cover: null,
  schedule: { total: 20, due: 5 },
  exams: [
    { id: 12, createdAt: "2026-12-09 10:00:00", status: "ready", kind: "qcm", questionCount: 12, verifySummary: "8 exercices vérifiés", url: "/exam/exam-12.pdf?course=probabilites-demo", solutionsUrl: "/exam/exam-12-corrige.pdf?course=probabilites-demo", onlineUrl: "/mock/12?course=probabilites-demo" },
    { id: 11, createdAt: "2026-12-01 09:00:00", status: "generating", kind: "blocks", questionCount: 0, verifySummary: null, url: null, solutionsUrl: null, onlineUrl: "/mock/11?course=probabilites-demo" },
  ],
  weaknesses: { count: 3, top: [] },
  countdown: { date: "2027-01-20", days: 37 },
  job: null,
  ...over,
});
const body = (data: Dash, locale: "fr" | "en" = "fr") => renderIntl(h(DashboardBody, { data, onRefetch: () => {} }), locale);
/** Position d'un texte dans le rendu ; échoue s'il manque (un ordre ne se juge pas sur -1). */
const at = (html: string, needle: string) => {
  const i = html.indexOf(needle);
  assert.ok(i >= 0, `absent du rendu : ${needle}`);
  return i;
};

test("Tableau de bord, cours prêt : la prochaine chose à faire d'abord, puis échéance, couverture, dernières générations", () => {
  const html = body(dash());
  const order = ["À travailler maintenant", "Échéance", "Couverture", "Dernières générations"].map((s) => at(html, s));
  assert.deepEqual(order, [...order].sort((a, b) => a - b));

  // La prochaine chose à faire : la notion, la raison (le fait clé en bleu), un seul bouton principal, le lien vers le programme.
  assert.match(html, /<section[^>]*aria-labelledby="priority-title"/);
  assert.match(html, /<h3[^>]*>Théorème de Bayes<\/h3>/, "la notion reste un titre, sous « À travailler maintenant »");
  assert.match(html, /<strong[^>]*text-accent-hi[^>]*>9 fois<\/strong>/);
  assert.ok(html.includes("et tu ne l’as jamais travaillée."));
  assert.ok(html.includes("Chapitre L11 : Probabilités conditionnelles."));
  assert.match(html, /<a[^>]*href="\/entrainement\?prefill=Th%C3%A9or%C3%A8me%20de%20Bayes"[^>]*>M’entraîner/);
  assert.match(html, /<a[^>]*href="\/programme\?chapitre=11"[^>]*>Voir dans le programme<\/a>/);
  assert.equal(count(html, " bg-primary "), 1, "un seul bouton principal");

  // Ensuite : chaque ligne ouvre l'entraînement sur sa notion, les faits à droite et leur version parlée.
  assert.match(html, /<a[^>]*href="\/entrainement\?prefill=Variables%20al%C3%A9atoires"/);
  assert.ok(html.includes("L3 · tombé 7 fois · 9\u00a0%"));
  assert.ok(html.includes("lecture 3, tombé 7 fois, 9\u00a0% des questions"));

  // Échéance : la date et les jours restants, le chiffre en bleu.
  assert.match(html, /Date du final<\/dt><dd[^>]*>20 janv\./);
  assert.match(html, /Jours restants<\/dt><dd[^>]*text-accent-hi[^>]*>37<\/dd>/);

  // Couverture : la part de l'examen abordée en barre et en chiffre, puis les notions travaillées et maîtrisées.
  // La barre double le chiffre pour l'œil : la part n'est dite qu'une fois, par la ligne qui la chiffre.
  assert.match(html, /gen-track[^>]*aria-hidden="true"[^>]*><span[^>]*scaleX\(0\.64\)/);
  assert.equal(count(html, "Part de l’examen abordée"), 1, "la part de l'examen n'est annoncée qu'une fois");
  assert.match(html, /Part de l’examen abordée<\/dt><dd[^>]*text-accent-hi[^>]*>64\u00a0%<\/dd>/);
  assert.match(html, /Notions travaillées<\/dt><dd[^>]*>7 sur 12<\/dd>/);
  assert.match(html, /Notions maîtrisées<\/dt><dd[^>]*>3 sur 12<\/dd>/);

  // Dernières générations : l'examen s'ouvre en ligne, énoncé et corrigé dans un nouvel onglet, l'état quand il n'est pas prêt.
  assert.match(html, /<a[^>]*href="\/mock\/12\?course=probabilites-demo"[^>]*>Examen 12<\/a>/);
  assert.match(html, /<a(?=[^>]*href="\/exam\/exam-12\.pdf\?course=probabilites-demo")(?=[^>]*target="_blank")[^>]*>Énoncé/);
  assert.match(html, /<a(?=[^>]*href="\/exam\/exam-12-corrige\.pdf\?course=probabilites-demo")(?=[^>]*target="_blank")[^>]*>Corrigé/);
  assert.ok(html.includes("12 questions"));
  assert.ok(html.includes("PDF en cours"));
  assert.match(html, /<a[^>]*href="\/examens"/);
  assert.ok(!/vérifié/.test(html), "aucun libellé de vérification");

  // En attente ailleurs : les deux portes, seulement parce qu'elles ont du contenu.
  assert.match(html, /<nav[^>]*aria-label="En attente ailleurs"/);
  assert.match(html, /<a[^>]*href="\/faiblesses"[^>]*>.*?3 faiblesses à traiter/);
  assert.match(html, /<a[^>]*href="\/entrainement"[^>]*>.*?5 révisions dues/);

  assert.ok(!OLD_STYLE.test(html), "aucun reste de l'ancien style (héros bleu, pilules)");
  assert.ok(!html.includes("—"), "pas de tiret cadratin");
});

test("Tableau de bord : rien en attente, aucun examen, une seule notion : les blocs vides ne s'affichent pas", () => {
  const html = body(dash({ upNext: [], exams: [], weaknesses: { count: 0, top: [] }, schedule: { total: 0, due: 0 } }));
  assert.ok(!html.includes("Ensuite"));
  assert.ok(!html.includes("En attente ailleurs"));
  // La section des générations reste, avec ce qui manque et le chemin pour commencer.
  assert.ok(html.includes("Aucun examen généré"));
  assert.match(html, /<a[^>]*href="\/examens"/);
});

test("Échéance : sans date ou date passée, la ligne porte le lien pour la saisir", () => {
  const missing = body(dash({ countdown: null }));
  assert.match(missing, /<a[^>]*href="\/cours\?date=probabilites-demo"[^>]*>.*?ajoute la date/);
  assert.ok(!missing.includes("Jours restants"));
  const past = body(dash({ countdown: { date: "2026-12-01", days: -13 } }));
  assert.ok(past.includes("Final passé le 1 déc."));
  assert.match(past, /<a[^>]*href="\/cours\?date=probabilites-demo"[^>]*>.*?mets la date à jour/);
  assert.ok(!past.includes("Jours restants"));
});

test("Tableau de bord, cours non préparé : un seul geste, préparer le cours ; ni priorité ni couverture inventées", () => {
  const html = body(dash({ analyzed: false, next: null, upNext: [], exams: [], stats: { total: 0, covered: 0, mastered: 0, due: 0, coveragePct: 0, masteryPct: 0 }, course: { id: "analyse-i", name: "Analyse I", short: "Analyse", examCode: "MATH-101", examKind: "final" } }));
  assert.match(html, /<h2[^>]*id="onboarding-title"[^>]*>Prépare Analyse I pour savoir quoi réviser\.<\/h2>/);
  assert.match(html, /<a[^>]*href="\/sources"[^>]*>Préparer le cours/);
  assert.equal(count(html, " bg-primary "), 1);
  assert.equal(count(html, 'data-step=""'), 3);
  assert.ok(!html.includes("À travailler maintenant"));
  assert.ok(!html.includes("Couverture"));
  assert.ok(html.includes("Échéance"));
  assert.ok(!OLD_STYLE.test(html));
});

test("Tableau de bord en anglais : les nouveaux libellés sont traduits", () => {
  const html = body(dash(), "en");
  for (const s of ["Work on this now", "Deadline", "Final exam date", "Days left", "Coverage", "Share of the exam covered", "Notions practised", "7 of 12", "Notions mastered", "Latest generations", "Exam 12", "Pending elsewhere"]) {
    assert.ok(html.includes(s), s);
  }
});

test("Premier lancement : un titre, trois étapes numérotées en bleu, un seul geste", () => {
  const html = renderIntl(h(FirstRunHero));
  assert.match(html, /<h1[^>]*id="firstrun-title"[^>]*>Commence par créer ta première matière\.<\/h1>/);
  assert.equal(count(html, "<a "), 1, "un seul lien : créer sa matière");
  assert.match(html, /<a[^>]*href="\/cours\/nouveau"[^>]*>Créer ma matière/);
  assert.equal(count(html, 'data-step=""'), 3);
  assert.match(html, /<span[^>]*data-step=""[^>]*text-accent-hi[^>]*>1<\/span>/);
  for (const s of ["Crée ta matière", "Dépose tes annales", "Cortex apprend le format", "Étape 1 : "]) assert.ok(html.includes(s), s);
  assert.ok(!OLD_STYLE.test(html));
});

test("Premiers pas : la progression en bleu, les étapes faites cochées, les autres mènent à leur écran", () => {
  const html = renderIntl(h(FirstStepsList, { steps: { connected: false, course: true, annales: false, mockExam: false }, onHide: () => {} }));
  assert.match(html, /<section[^>]*aria-labelledby="first-steps-title"/);
  assert.match(html, /<h2[^>]*id="first-steps-title"[^>]*>Premiers pas<\/h2>/);
  assert.ok(html.includes("1 sur 4"));
  assert.match(html, /gen-fill[^>]*scaleX\(0\.25\)/);
  // L'étape faite : une coche bleue, plus de lien, et « fait » dans le même élément que son libellé.
  assert.match(html, /<span[^>]*>Créer ta matière<span class="sr-only">, fait<\/span><\/span>/);
  assert.equal(count(html, 'data-done="true"'), 1);
  assert.match(html, /<span[^>]*data-done="true"[^>]*bg-accent/);
  assert.ok(!/<a[^>]*href="\/cours\/nouveau"/.test(html));
  for (const href of ["/compte/assistants", "/sources", "/examens"]) assert.match(html, new RegExp(`<a[^>]*href="${href}"`), href);
  assert.match(html, /<button[^>]*aria-label="Masquer les premiers pas"/);
  assert.ok(!OLD_STYLE.test(html));
});

test("Génération échouée : une alerte, le message, Réessayer et Fermer en boutons du kit", () => {
  const html = renderIntl(h(JobFailure, { type: "examen", message: "Le modèle n’a pas répondu.", retrying: false, onRetry: () => {}, onClose: () => {} }));
  assert.match(html, /<section[^>]*role="alert"[^>]*aria-label="Échec de génération"|<section[^>]*aria-label="Échec de génération"[^>]*role="alert"/);
  assert.ok(html.includes("Génération échouée · examen"));
  assert.ok(html.includes("Le modèle n’a pas répondu."));
  assert.match(html, /<button[^>]*>Réessayer<\/button>/);
  assert.match(html, /<button[^>]*>Fermer<\/button>/);
  assert.ok(!html.includes("⚠"));
  assert.ok(!OLD_STYLE.test(html));
  const busy = renderIntl(h(JobFailure, { type: null, message: "x", retrying: true, onRetry: () => {}, onClose: () => {} }));
  assert.match(busy, /<button[^>]*disabled=""[^>]*>Relance…<\/button>/);
  assert.ok(busy.includes("Génération échouée") && !busy.includes("Génération échouée ·"));
});
