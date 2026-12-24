/**
 * Écrans Entraînement, Faiblesses, Révision et Signalements de la refonte (maquettes M4 et M2) : ce
 * que leurs composants doivent rendre dans chaque état. Les attendus viennent du brief (bouton plein,
 * énoncé long, sévérité à l'encre, état vide qui dit où aller) et de docs/DESIGN_SYSTEM.md (pas de
 * pilule, pas de carte dans une carte), jamais recalculés depuis le composant.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement as h } from "react";
import { test } from "node:test";
import { BankItem, Coverage, EmptyTab, PlanItem, TopicGroup, type BankQuestion, type PlanQuestion } from "../app/revision/RevisionParts";
import { ReportsBody, type Report } from "../app/signalements/ReportsParts";
import { CheckRubric, OpenResponse } from "../components/exam/OpenResponse";
import { DrillExercise, StudioForm } from "../components/entrainement/TrainingStudio";
import { WeaknessBase } from "../components/faiblesses/WeaknessBase";
import { WeaknessInbox } from "../components/faiblesses/WeaknessInbox";
import { CourseProvider } from "../lib/ux/api";
import { statementOfTarget } from "../lib/ux/generation";
import { drillStatementText, statementSize } from "../lib/ux/training";
import type { CheckResult } from "../lib/check-solution";
import type { Weakness } from "../lib/ux/weaknesses";
import { renderIntl, withRouter } from "./helpers/intl";

const count = (html: string, needle: string) => html.split(needle).length - 1;
/** La balise ouvrante du premier élément qui contient ce texte. */
const tagOf = (html: string, text: string) => html.match(new RegExp(`<[^<>]*>(?:<[^<>/][^<>]*>)*${text}`))?.[0] ?? "";
/** La balise ouvrante du bouton qui porte ce texte (une icône peut le précéder). */
const buttonOf = (html: string, text: string) => {
  const at = html.indexOf(text);
  const from = at < 0 ? -1 : html.lastIndexOf("<button", at);
  return from < 0 ? "" : html.slice(from, html.indexOf(">", from) + 1);
};

test("énoncé d'un exercice en texte : balises retirées, blocs sur des lignes, formules et entités intactes", () => {
  assert.equal(
    drillStatementText("<p>Soit <strong>X</strong> une variable de loi $\\mathcal{N}(0,1)$.</p><p>Calcule $P(X &gt; 1)$ &amp; conclus.</p>"),
    "Soit X une variable de loi $\\mathcal{N}(0,1)$.\nCalcule $P(X > 1)$ & conclus.",
  );
  assert.equal(drillStatementText("<ol><li>Pose l&#39;hypoth&egrave;se.</li><li>D&eacute;rive&nbsp;le r&eacute;sultat<br>ligne par ligne.</li></ol>"), "1. Pose l'hypothèse.\n2. Dérive le résultat\nligne par ligne.");
  assert.equal(drillStatementText("  <div>\n\n  Un   seul\tbloc  </div>  "), "Un seul bloc");
  // Le HTML mis en page (retours, retraits entre balises) donne le même texte que le HTML serré.
  assert.equal(drillStatementText("<p>\n  Soit X.\n</p>\n<p>\n  Calcule Y.\n</p>"), "Soit X.\nCalcule Y.");
  assert.equal(statementSize("<p>\n  Soit X.\n</p>\n<p>\n  Calcule Y.\n</p>"), "title");
  // Ce qui porte du sens reste : exposants et indices, retraits du code, cellules d'un tableau.
  assert.equal(drillStatementText("<p>Calcule 2<sup>16</sup> et x<sub>t+1</sub>.</p>"), "Calcule 2^16 et x_(t+1).");
  assert.equal(drillStatementText("<pre>for i in range(n):\n    x += i</pre>"), "for i in range(n):\n    x += i");
  assert.equal(drillStatementText("<table><tr><td>A</td><td>3</td></tr><tr><td>B</td><td>5</td></tr></table>"), "A | 3\nB | 5");
  assert.equal(drillStatementText(""), "");
});

test("énoncé d'un exercice en texte : une comparaison n'est pas une balise, rien ne se perd", () => {
  // Écrits sans être échappés (un modèle le fait) : le texte entre « < » et « > » reste.
  assert.equal(drillStatementText("<p>Montre que a < b et c > d.</p>"), "Montre que a < b et c > d.");
  assert.equal(drillStatementText("<p>Si 0<x et y>1, alors $x<y$ ou $2<3>1$.</p>"), "Si 0<x et y>1, alors $x<y$ ou $2<3>1$.");
  assert.equal(drillStatementText("<p>Suppose a<b et c>d.</p>"), "Suppose a<b et c>d.");
  assert.equal(drillStatementText("<p>Pour i <= n, x <- 3 puis y -> 4.</p>"), "Pour i <= n, x <- 3 puis y -> 4.");
  // Les vraies balises partent toujours, attributs, commentaires et écriture en capitales compris.
  assert.equal(drillStatementText('<DIV class="x" data-a="1 > 0">Soit <em lang="fr">f</em><!-- note --> continue.</DIV>'), "Soit f continue.");
  assert.equal(drillStatementText('<p>Voir <a href="https://exemple.org/a?b=1">la série</a>, <code>a&lt;b</code>.</p>'), "Voir la série, a<b.");
});

test("énoncé d'un exercice en texte : borné à ce que la correction accepte (8000 caractères)", () => {
  const text = drillStatementText(`<p>${"a".repeat(9000)}</p>`);
  assert.equal(text.length, 8000);
});

test("taille de l'énoncé : un énoncé court se lit comme un titre, un énoncé de 15 lignes comme un texte", () => {
  // Une question d'une phrase : le titre du panneau (maquette M4).
  assert.equal(statementSize("<p>Un test détecte 98 % des malades. Quelle est la probabilité d'être malade si le test est positif ?</p>"), "title");
  // Quelques phrases : un chapeau, plus petit qu'un titre.
  assert.equal(statementSize(`<p>${"Une phrase de mise en situation qui pose les données du problème. ".repeat(5)}</p>`), "lead");
  // Quinze lignes (liste de sous-questions) : du texte courant, jamais un titre de 30 px.
  assert.equal(statementSize(`<ol>${Array.from({ length: 15 }, (_, i) => `<li>Sous-question ${i + 1}.</li>`).join("")}</ol>`), "body");
  // Du code ou un tableau, même courts : jamais en taille de titre.
  assert.equal(statementSize("<p>Que renvoie ce programme ?</p><pre>fork(); fork();</pre>"), "body");
  assert.equal(statementSize("<table><tr><td>1</td></tr></table>"), "body");
});

const CHECK: CheckResult = {
  verdict: "partial",
  feedback: "La formule de Bayes est posée, le dénominateur manque.",
  correct_solution: "",
  criteria: [
    { label: "Formule de Bayes posée", points: 1, achieved: true, essential: false, justification: "Écrite à la première ligne." },
    { label: "Probabilité totale au dénominateur", points: 2, achieved: false, essential: true, justification: "Le terme des faux positifs manque." },
    { label: "Application numérique", points: 1, achieved: false, essential: false, justification: "Résultat absent." },
  ],
  score: { earned: 1, total: 4 },
};

test("réponse à un exercice : à l'entraînement « Vérifier ma réponse » est le bouton plein, dans un examen il reste secondaire", () => {
  const response = (variant?: "focus") => renderIntl(withRouter(h(CourseProvider, null, h(OpenResponse, {
    questionId: 0, statement: "Calcule P(M | +).", courseId: "fake", graded: false, solution: null, variant,
  }))));
  const focus = tagOf(response("focus"), "Vérifier ma réponse");
  assert.match(focus, /<button/);
  assert.match(focus, /\bbg-primary\b/, "aplat plein : le bouton principal bleu");
  assert.match(focus, /\bh-11\b/, "44 px : c'est l'action de l'écran");
  const inline = tagOf(response(), "Vérifier ma réponse");
  assert.match(inline, /\bbg-card-active\b/);
  assert.doesNotMatch(inline, /\bbg-primary\b/);
});

test("correction par critères : à l'entraînement la note s'écrit en grand en chasse fixe, sans carte autour", () => {
  const focus = renderIntl(h(CheckRubric, { check: CHECK, variant: "focus" }));
  assert.match(focus, /Correction détaillée par critères/);
  const figure = tagOf(focus, "1");
  assert.match(figure, /\bfont-data\b/);
  assert.match(focus, /text-\[2rem\]/, "grand score mono de la maquette M4");
  assert.doesNotMatch(focus, /\bbg-wash\b|\bd2-card\b/, "pas de carte dans le panneau");
  assert.equal(count(focus, "<li"), 3, "un critère par ligne");
  assert.match(focus, /Le terme des faux positifs manque\./);
  assert.match(focus, /La formule de Bayes est posée, le dénominateur manque\./);
  // Dans un examen : le même barème, en encadré, note en ligne.
  const inline = renderIntl(h(CheckRubric, { check: CHECK }));
  assert.match(inline, /\bbg-wash\b/);
  assert.doesNotMatch(inline, /text-\[2rem\]/);
  assert.equal(count(inline, "<li"), 3);
});

test("correction d'un exercice d'entraînement : retrouvée par son énoncé, jamais confondue avec celle d'une question d'examen", () => {
  assert.equal(statementOfTarget(JSON.stringify({ statement: "Calcule P(M | +).", answer: "0,09", from: "web" })), "Calcule P(M | +).");
  assert.equal(statementOfTarget(JSON.stringify({ statement: "Calcule P(M | +).", answer: "0,09", question: { examId: 4, questionId: 2 }, from: "web" })), null);
  assert.equal(statementOfTarget(JSON.stringify({ statement: "Réponse courte", answer: "x", part: { examId: 4, partId: 2 }, from: "web" })), null);
  assert.equal(statementOfTarget(JSON.stringify({ statement: "Série 3, exercice 2", answer: "x", exercise: { sheetId: 3, n: 2 } })), null);
  assert.equal(statementOfTarget("pas du json"), null);
  assert.equal(statementOfTarget(null), null);
});

const noop = () => {};
const studio = (over: Partial<Parameters<typeof StudioForm>[0]> = {}) => renderIntl(h(StudioForm, {
  input: "", onInput: noop, image: null, onImage: noop, prefilled: false, onClearPrefill: noop,
  suggestions: { loading: false, failed: false, due: [], weaknesses: [], onReload: noop },
  onSubmit: noop, busy: false, allowed: true, error: null, exerciseOnScreen: false, ...over,
}));

test("studio : « Générer l’exercice » est le bouton plein tant qu'aucun exercice n'est à l'écran, secondaire ensuite", () => {
  const alone = buttonOf(studio(), "Générer l’exercice");
  assert.match(alone, /\bbg-primary\b/);
  const beside = buttonOf(studio({ exerciseOnScreen: true }), "Générer l’exercice");
  assert.match(beside, /\bbg-card-active\b/, "un seul bouton plein par écran : c'est « Vérifier ma réponse »");
  assert.doesNotMatch(beside, /\bbg-primary\b/);
});

test("studio : faiblesses et notions dues en puces carrées, la puce choisie est dite (aria-pressed)", () => {
  const html = studio({ input: "Théorème de Bayes", suggestions: { loading: false, failed: false, due: ["Chaînes de Markov"], weaknesses: ["Théorème de Bayes"], onReload: noop } });
  assert.match(html, /À réviser \(dus\)/);
  assert.match(html, /Tes faiblesses/);
  // La consigne porte le même texte que la puce choisie : la puce se reconnaît à son titre.
  const picked = buttonOf(html, 'title="Théorème de Bayes"');
  assert.match(picked, /aria-pressed="true"/);
  assert.match(picked, /\brounded-xs\b/);
  const other = buttonOf(html, 'title="Chaînes de Markov"');
  assert.match(other, /aria-pressed="false"/);
  assert.doesNotMatch(picked + other, /rounded-full/, "angles à 4 px, jamais de pilule");
});

test("studio : sans suggestions (chargement raté), le message et le bouton pour les recharger", () => {
  const html = studio({ suggestions: { loading: false, failed: true, due: [], weaknesses: [], onReload: noop } });
  assert.match(html, /Les suggestions de révision ne sont pas disponibles\./);
  assert.match(buttonOf(html, "Recharger les suggestions"), /<button/);
});

const DRILL = {
  concept: "Théorème de Bayes",
  statement_html: "<p>Un test détecte 98 % des malades. Quelle est la probabilité d’être malade si le test est positif ?</p>",
  hints: ["Pose la formule de Bayes.", "Calcule le dénominateur par la probabilité totale."],
  solution_html: "<p>La probabilité cherchée vaut environ 0,09.</p>",
};
const exercise = (over: Partial<Parameters<typeof DrillExercise>[0]> = {}) => renderIntl(withRouter(h(CourseProvider, null, h(DrillExercise, {
  drill: DRILL, jobId: 12, courseId: "fake", language: "fr", shownHints: 0, onNextHint: noop, showSolution: false, onShowSolution: noop, feedback: null, ...over,
}))));

test("exercice à l'écran : énoncé, indices un par un, solution à la demande, réponse et son bouton plein", () => {
  const html = exercise();
  assert.match(html, /Exo prêt/);
  assert.match(html, /au format du final/);
  assert.match(html, /Théorème de Bayes/);
  assert.match(html, /Un test détecte 98 % des malades\./);
  assert.match(buttonOf(html, "Indice suivant (0/2)"), /<button/);
  assert.match(buttonOf(html, "Voir la solution"), /<button/);
  assert.doesNotMatch(html, /Pose la formule de Bayes\./, "aucun indice avant de le demander");
  assert.doesNotMatch(html, /La probabilité cherchée/, "la solution reste cachée");
  assert.match(html, /Ta réponse/);
  assert.match(buttonOf(html, "Vérifier ma réponse"), /\bbg-primary\b/);

  const helped = exercise({ shownHints: 1, showSolution: true });
  assert.match(helped, /Pose la formule de Bayes\./);
  assert.doesNotMatch(helped, /Calcule le dénominateur/);
  assert.match(buttonOf(helped, "Indice suivant (1/2)"), /<button/);
  assert.match(helped, /La probabilité cherchée vaut environ 0,09\./);
  assert.equal(buttonOf(helped, "Voir la solution"), "", "solution affichée : plus de bouton pour la demander");
});

test("exercice à l'écran : un énoncé court se lit en taille de titre, un énoncé de 15 lignes en texte courant", () => {
  const TITLE = /text-\[clamp\(1\.375rem,2\.2vw,1\.75rem\)\]/;
  assert.match(exercise(), TITLE, "taille de la maquette M4");
  const long = exercise({ drill: { ...DRILL, statement_html: `<ol>${Array.from({ length: 15 }, (_, i) => `<li>Sous-question ${i + 1} de l’exercice.</li>`).join("")}</ol>` } });
  assert.doesNotMatch(long, TITLE, "15 lignes à 28 px : illisible");
  assert.match(long, /Sous-question 15 de l’exercice\./);
});

/** La balise ouvrante du lien qui mène à cette adresse. */
const linkTo = (html: string, href: string) => html.match(new RegExp(`<a [^>]*href="${href.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"[^>]*>`))?.[0] ?? "";
/** Ce que l'ancien habillage laissait sur ces écrans : pilules, cartes, couleurs hors palette. */
const OLD_LOOK = /rounded-full|rounded-2xl|d2-card|emerald|cyan|on-hero/;

const WEAK: Weakness[] = [
  { id: 1, topic: "Intégration par parties", description: "Oublie le signe du second terme.", screenshotPath: null, screenshotUrl: null, severity: 1, analyzed: true, source: "manual", theme: "Intégration", timesSeen: 1, loggedAt: "2026-11-02T10:00:00Z", lastReviewedAt: null, related: [] },
  { id: 2, topic: "Théorème de Bayes", description: "Confond P(A|B) et P(B|A).", screenshotPath: null, screenshotUrl: "/api/weaknesses/file/2.pdf", severity: 3, analyzed: true, source: "conversation", theme: "Probabilités", timesSeen: 3, loggedAt: "2026-11-20T10:00:00Z", lastReviewedAt: null, related: ["serie-04.pdf", { label: "final-2023.pdf" }] },
  { id: 3, topic: "(à analyser)", description: null, screenshotPath: "x.png", screenshotUrl: "/api/weaknesses/file/3.png", severity: 2, analyzed: false, source: "screenshot", theme: null, timesSeen: 1, loggedAt: null, lastReviewedAt: null, related: [] },
];
const base = (weaknesses: Weakness[] = WEAK) => renderIntl(withRouter(h(CourseProvider, null, h(WeaknessBase, { weaknesses, onChanged: noop, language: "fr" }))));

test("base des faiblesses : une ligne par lacune, la plus sévère d'abord, avec tout ce qu'elle disait avant", () => {
  const html = base();
  assert.ok(html.indexOf("Théorème de Bayes") < html.indexOf("Intégration par parties"), "sévère avant légère");
  assert.match(html, /Confond P\(A\|B\) et P\(B\|A\)\./);
  // Provenance, date, nombre de fois vue, pièce jointe.
  assert.match(html, /Discussion importée/);
  assert.match(html, /vue 3 fois/);
  assert.match(linkTo(html, "/api/weaknesses/file/2.pdf"), /target="_blank"/);
  assert.match(html, /Ajout manuel/);
  // Chapitre et documents reliés restent lisibles (ils étaient des pilules).
  assert.match(html, /Probabilités/);
  assert.match(html, /serie-04\.pdf/);
  assert.match(html, /final-2023\.pdf/);
  // La capture pas encore analysée le dit.
  assert.match(html, /À analyser/);
});

test("base des faiblesses : la sévérité se lit sans la jauge (lecteur d'écran), jamais en rouge ni en ambre", () => {
  const html = base();
  // « Sévères » est le filtre ; « Sévère » seul est le niveau de la ligne.
  assert.equal(count(html, ">Sévère<"), 1);
  assert.equal(count(html, ">Moyen<"), 1);
  assert.equal(count(html, ">Léger<"), 1);
  assert.doesNotMatch(html, /text-warning|text-danger-hi|var\(--color-warning\)|var\(--color-danger\)/, "une faiblesse n'est pas une erreur");
});

test("base des faiblesses : s'entraîner et retirer, sur chaque ligne, en boutons à angles de 4 px", () => {
  const html = base();
  const train = linkTo(html, "/entrainement?prefill=Th%C3%A9or%C3%A8me%20de%20Bayes");
  assert.match(train, /aria-label="S(&#x27;|')entraîner sur : Théorème de Bayes"/);
  assert.match(train, /\brounded-xs\b/);
  const remove = buttonOf(html, 'aria-label="Retirer du suivi : Théorème de Bayes"');
  assert.match(remove, /\brounded-xs\b/);
  // La capture en attente garde ses deux actions, nommées par son libellé d'attente.
  assert.match(linkTo(html, "/entrainement?prefill=(%C3%A0%20analyser)"), /aria-label="S(&#x27;|')entraîner sur : \(à analyser\)"/);
  assert.match(buttonOf(html, 'aria-label="Retirer du suivi : (à analyser)"'), /<button/);
  assert.doesNotMatch(html, OLD_LOOK);
});

test("base des faiblesses : filtres par sévérité avec leurs comptes, et vue en liste ou par chapitre", () => {
  const html = base();
  assert.match(html, /role="radiogroup" aria-label="Filtrer par sévérité"/);
  for (const [label, n] of [["Toutes", 3], ["Sévères", 1], ["Moyennes", 1], ["Légères", 1]] as const) {
    assert.match(html, new RegExp(`${label}</span><span[^>]*>${n}</span>`), `${label} : ${n}`);
  }
  assert.match(html, /role="radiogroup" aria-label="Organiser la base"/);
  assert.match(html, />Liste</);
  assert.match(html, />Par chapitre</);
  assert.match(html, /<h2[^>]*>Base des faiblesses<\/h2>/);
});

test("base des faiblesses : vide, elle dit quoi faire, sans carte autour ni filtre inutile", () => {
  const html = base([]);
  assert.match(html, /Aucune faiblesse suivie/);
  assert.match(html, /Ajoute ta première lacune ci-dessus/);
  assert.doesNotMatch(html, /role="radiogroup"/, "rien à filtrer");
  assert.doesNotMatch(html, OLD_LOOK);
});

test("ajout d'une faiblesse : une seule zone (texte, capture, fichier), la sévérité, un seul bouton plein", () => {
  const html = renderIntl(withRouter(h(CourseProvider, null, h(WeaknessInbox, { onAdded: noop }))));
  // Le titre nomme le champ : un clic dessus y mène.
  const field = html.match(/<textarea[^>]*>/)?.[0] ?? "";
  const id = field.match(/ id="([^"]+)"/)?.[1] ?? "";
  assert.ok(id, "la zone de saisie a un identifiant");
  assert.match(html, new RegExp(`<label for="${id}">Ajoute ce qui t’a piégé</label>`));
  assert.equal(count(html, "<textarea"), 1);
  assert.match(field, /placeholder="Colle un énoncé, une discussion ChatGPT ou une capture, ou glisse ici un PDF, PNG, JPG"/);
  // Un vrai sélecteur de fichier derrière un bouton (clavier, téléphone).
  assert.match(html, /<input[^>]*type="file"[^>]*accept="\.pdf,application\/pdf,image\/png,image\/jpeg,image\/gif,image\/webp"/);
  const choose = buttonOf(html, "Choisir un fichier");
  assert.match(choose, /\bbg-card-active\b/);
  // Sévérité : trois niveaux, « Moyen » par défaut.
  assert.match(html, /role="radiogroup" aria-label="Sévérité"/);
  assert.match(html, /aria-checked="true"[^>]*>(?:<[^>]*>)*Moyen/);
  assert.match(buttonOf(html, "Ajouter"), /\bbg-primary\b/);
  assert.equal(count(html, "bg-primary "), 1, "un seul bouton plein");
  assert.doesNotMatch(html, OLD_LOOK);
});

/* ───────────────────────────── Révision ───────────────────────────── */

const SHARES = [
  { topic: "Bayes' rule", lectureRank: 2, qcm: 0, open: 1 },
  { topic: "Tower property", lectureRank: 99, qcm: 1, open: 2 },
];

test("révision, couverture des finals : une ligne fine par sujet, sa part écrite et dite, rang du cours sans tiret", () => {
  const html = renderIntl(h(Coverage, { topics: SHARES, qcm: 1, open: 3, language: "en" }));
  assert.match(html, /<h2[^>]*>Couverture des finals par sujet \(ordre du cours\)<\/h2>/);
  assert.match(html, /1 QCM · 3 ouvertes/, "le total de la banque reste à côté du titre");
  assert.match(html, />L2</, "rang du cours quand il est connu");
  assert.doesNotMatch(html, /—/, "pas de tiret cadratin pour un rang inconnu");
  // 1 question sur 4, puis 3 sur 4 : la part est écrite et lisible par un lecteur d'écran.
  assert.match(html, /role="img" aria-label="25\s% des questions"/);
  assert.match(html, /role="img" aria-label="75\s% des questions"/);
  assert.match(html, />75\s%</);
  assert.match(html, /0 QCM · 1 ouverte</);
  assert.match(html, /<[^>]*lang="en"[^>]*>Bayes&#x27; rule</, "le sujet est dans la langue du cours");
  assert.doesNotMatch(html, OLD_LOOK);
  assert.doesNotMatch(html, /class="[^"]*\btag\b/);
});

test("révision, sujet replié ou ouvert : un bouton qui dit son état, sans flèche en caractère", () => {
  const group = (open: boolean) => renderIntl(h(TopicGroup, { topic: "Bayes' rule", rank: "L2", showRank: true, summary: "0/1 faites", open, onToggle: noop, language: "en" }, h("p", null, "question du sujet")));
  const closed = group(false);
  assert.match(closed, /<button[^>]*aria-expanded="false"/);
  assert.match(closed, /0\/1 faites/);
  assert.match(closed, />L2</);
  assert.doesNotMatch(closed, /question du sujet/, "replié : les questions ne sont pas rendues");
  assert.doesNotMatch(closed, /[▾▸]/);
  const opened = group(true);
  const controls = opened.match(/<button[^>]*aria-expanded="true"[^>]*aria-controls="([^"]+)"/)?.[1] ?? "";
  assert.ok(controls, "le bouton désigne la zone qu'il ouvre");
  assert.match(opened, new RegExp(`id="${controls}"`));
  assert.match(opened, /question du sujet/);
  assert.doesNotMatch(opened, OLD_LOOK);
});

const BANK_Q: BankQuestion = {
  id: 7, topic: "Bayes' rule", lectureRank: 2, statement: "Calcule P(A|B) pour l'urne.", options: "A) 0,2\nB) 0,5",
  officialAnswer: "B", sourceExam: "final_2023_probas", examYear: 2023, examPage: 4, examHref: "/api/exams/3/pdf#page=4",
};
const bankItem = (over: Partial<Parameters<typeof BankItem>[0]> = {}) => renderIntl(h(BankItem, {
  q: BANK_Q, done: false, onToggleDone: noop, revealed: false, onReveal: noop, language: "fr", ...over,
}));

test("révision, question d'annale : à faire ou faite, sa provenance, son PDF, la réponse officielle à la demande", () => {
  const todo = bankItem();
  const mark = todo.match(/<button[^>]*aria-pressed="false"[^>]*>/)?.[0] ?? "";
  assert.match(mark, /title="Marquer comme fait"/);
  assert.match(mark, /\brounded-xs\b/);
  assert.match(todo, /À faire/);
  assert.match(todo, /final 2023 probas 2023 · p\.4/);
  const pdf = linkTo(todo, "/api/exams/3/pdf#page=4");
  assert.match(pdf, /target="_blank"/);
  assert.match(pdf, /rel="noopener"/);
  assert.match(pdf, /\brounded-xs\b/);
  assert.match(todo, /Ouvrir le PDF/);
  assert.match(todo, /Calcule P\(A\|B\) pour l&#x27;urne\./);
  assert.match(todo, /A\) 0,2\nB\) 0,5/);
  assert.ok(buttonOf(todo, "Révéler la réponse"), "la réponse reste cachée derrière son bouton");
  assert.doesNotMatch(todo, /Réponse officielle/);

  const done = bankItem({ done: true, revealed: true });
  assert.match(done.match(/<button[^>]*aria-pressed="true"[^>]*>/)?.[0] ?? "", /title="Fait : cliquer pour annuler"/);
  assert.match(done, /Réponse officielle :/);
  assert.equal(buttonOf(done, "Révéler la réponse"), "");
  // Ni vert ni transparence : la réponse se lit à l'encre, une question faite reste lisible.
  assert.doesNotMatch(done, /green|opacity/);
  assert.doesNotMatch(done, OLD_LOOK);

  const bare = bankItem({ q: { ...BANK_Q, officialAnswer: null, examHref: null, options: null } });
  assert.equal(buttonOf(bare, "Révéler la réponse"), "", "sans réponse officielle, rien à révéler");
  assert.doesNotMatch(bare, /Ouvrir le PDF/);
});

const PLAN_QCM: PlanQuestion = { id: 11, kind: "qcm", topic: "Bayes' rule", lectureRank: 2, statement: "Quelle est la loi de X ?", options: "A) Binomiale\nB) Géométrique", correct: "B", explanation: "On attend le premier succès.", solution: null, verified: 1, verifyMethod: "deterministic" };
const PLAN_OPEN: PlanQuestion = { id: 12, kind: "open", topic: "Bayes' rule", lectureRank: 2, statement: "Démontre la formule des probabilités totales.", options: null, correct: null, explanation: null, solution: "On partitionne l'univers.", verified: 1, verifyMethod: "llm" };
const planItem = (q: PlanQuestion, revealed = false) => renderIntl(h(PlanItem, { q, done: false, onToggleDone: noop, revealed, onReveal: noop, language: "fr" }));

test("révision, question du parcours généré : son type, ce qu'on sait de sa réponse, la réponse ou le corrigé à la demande", () => {
  const qcm = planItem(PLAN_QCM);
  assert.match(qcm, />QCM</);
  assert.match(qcm, /title="réponse prouvée"/);
  assert.match(qcm, /✓ prouvé/);
  assert.doesNotMatch(qcm, /vérifié/i);
  assert.ok(buttonOf(qcm, "Révéler la réponse"));
  assert.doesNotMatch(qcm, /On attend le premier succès/);
  const qcmOpen = planItem(PLAN_QCM, true);
  assert.match(qcmOpen, /Réponse :/);
  assert.match(qcmOpen, /B\. (?:<[^>]*>)*On attend le premier succès\./);

  const open = planItem(PLAN_OPEN, true);
  assert.match(open, />ouverte</);
  // Décision de la refonte : aucun label « vérifié / relu » posé sur une question (une réponse
  // prouvée par le calcul reste dite, c'est un fait et non une relecture).
  assert.doesNotMatch(open, /vérifié|relecture/i);
  assert.match(open, /Corrigé :/);
  assert.match(open, /On partitionne l&#x27;univers\./);
  // Le type d'une question n'est ni un avertissement ni une erreur : pas d'ambre.
  assert.doesNotMatch(qcm + open, /amber|warning|green|tag-/);
  assert.doesNotMatch(qcm + open, OLD_LOOK);
});

test("révision, onglet sans question : il dit pourquoi et mène à l'onglet qui en a", () => {
  const qcm = renderIntl(h(EmptyTab, { tab: "qcm", onGo: noop }));
  assert.match(qcm, /Aucun QCM dans les finals de ce cours/);
  assert.match(qcm, /Banque ouvertes/, "l'aide nomme l'onglet où aller");
  assert.ok(buttonOf(qcm, "Voir les questions ouvertes"));
  const open = renderIntl(h(EmptyTab, { tab: "open", onGo: noop }));
  assert.match(open, /Aucune question ouverte dans les finals de ce cours/);
  assert.ok(buttonOf(open, "Voir les QCM"));
  const en = renderIntl(h(EmptyTab, { tab: "qcm", onGo: noop }), "en");
  assert.ok(buttonOf(en, "See open questions"));
  assert.doesNotMatch(qcm + open + en, /—/);
});

test("révision : l'écran n'a plus rien de l'ancien habillage et garde sa progression locale", () => {
  const page = readFileSync("app/revision/page.tsx", "utf8");
  const parts = readFileSync("app/revision/RevisionParts.tsx", "utf8");
  for (const src of [page, parts]) {
    assert.doesNotMatch(src, /secondary\.module\.css/, "plus de feuille de l'ancien écran");
    assert.doesNotMatch(src, /style=\{\{/, "plus de style en ligne");
    assert.doesNotMatch(src, /[—▾▸]/);
    assert.doesNotMatch(src, /\b(?:tag-blue|tag-amber|tag-green|btn-quiet|btn-sm|card-pad|empty-title|empty-sub)\b|className="tag"|className="skeleton"/);
    assert.doesNotMatch(src, /var\(--(?:green|ink|accent-ink|line)/, "les couleurs passent par les jetons");
    assert.doesNotMatch(src, OLD_LOOK);
  }
  // La coche « fait » et le filtre restent rangés par cours, aux mêmes clés qu'avant.
  assert.match(page, /cortex:revision:done:\$\{/);
  assert.match(page, /cortex:revision:hideDone:\$\{/);
});

const report = (over: Partial<Report>): Report => ({
  id: 1, userId: "compte-abcdefghij-suite", course: "hum-285", examId: 12, kind: "qcm", reasonLabel: "Réponse fausse",
  comment: null, stem: "Pourquoi les phases de Vénus réfutent-elles le système de Ptolémée ?", status: "open", refundedCenti: 0,
  createdAt: "2026-12-13 08:12:00", ...over,
});

test("signalements : une ligne fine par signalement, le motif en avant, l'état, le crédit rendu et la remarque", () => {
  const html = renderIntl(h(ReportsBody, {
    failure: null,
    onRetry: noop,
    reports: [
      report({ id: 3, comment: "La réponse donnée ne correspond pas aux notes." }),
      report({ id: 2, status: "confirmed", refundedCenti: 150, reasonLabel: "Hors programme", stem: "a".repeat(700) }),
      report({ id: 1, status: "not_confirmed", reasonLabel: "Énoncé ambigu" }),
      report({ id: 4, status: "archived" }),
    ],
  }));
  assert.equal(count(html, "<ul"), 1, "une liste");
  assert.equal(count(html, "<li"), 4, "une ligne par signalement");
  assert.match(html, /#3 · /);
  assert.match(html, /examen 12 \(qcm\)/);
  assert.match(html, /compte compte-abc…/, "le compte, coupé à 10 caractères comme avant");
  assert.match(tagOf(html, "Réponse fausse"), /^<strong[^>]*text-ink-1/, "le motif se lit en premier");
  for (const state of ["à relire", "erreur confirmée", "non confirmé", "archived"]) assert.match(html, new RegExp(state));
  assert.match(tagOf(html, "à relire"), /^<span class="text-ink-1"/, "ce qui reste à relire ressort");
  assert.doesNotMatch(tagOf(html, "erreur confirmée"), /text-ink-1/, "ce qui est tranché reste en retrait");
  assert.equal(count(html, "crédit rendu"), 1);
  assert.match(html, /1,5 crédit rendu/);
  assert.match(html, /«\u00a0La réponse donnée ne correspond pas aux notes\.\u00a0»/);
  assert.equal(count(html, "«"), 1, "pas de remarque vide");
  assert.ok(html.includes("a".repeat(600)) && !html.includes("a".repeat(601)), "énoncé coupé à 600 caractères");
  assert.doesNotMatch(html, /d2-card|rounded-2xl|style="|—/);
  assert.doesNotMatch(html, OLD_LOOK);
  const en = renderIntl(h(ReportsBody, { failure: null, onRetry: noop, reports: [report({ status: "confirmed", refundedCenti: 150 })] }), "en");
  assert.match(en, /error confirmed/);
  assert.match(en, /1\.5 credits refunded/);
});

test("signalements : en chargement, vide, réservé au propriétaire ou en échec, l'écran le dit", () => {
  const loading = renderIntl(h(ReportsBody, { reports: null, failure: null, onRetry: noop }));
  assert.match(loading, /role="status"[^>]*aria-label="Chargement des signalements"/);
  assert.doesNotMatch(loading, /<li[^>]*>[^<]/, "aucun texte tant que rien n'est chargé");
  const empty = renderIntl(h(ReportsBody, { reports: [], failure: null, onRetry: noop }));
  assert.match(empty, /Aucun signalement pour l’instant\./);
  assert.doesNotMatch(empty, /<ul/);
  const refused = renderIntl(h(ReportsBody, { reports: null, failure: "owner", onRetry: noop }));
  assert.match(refused, /role="alert"/);
  assert.match(refused, /Page réservée au propriétaire de l&#x27;instance\./);
  assert.equal(count(refused, "<button"), 0, "rien à réessayer : la page est réservée");
  const failed = renderIntl(h(ReportsBody, { reports: null, failure: "load", onRetry: noop }));
  assert.match(failed, /role="alert"/);
  assert.match(failed, /Chargement impossible\./);
  assert.ok(buttonOf(failed, "Réessayer"), "un échec de chargement se relance");
  // L'échec passe par l'état d'erreur du kit (LoadError), partagé par tous les écrans : hors de ce contrôle.
  assert.doesNotMatch(loading + empty + refused, /d2-card|rounded-2xl|style="/);
});

test("signalements : la page garde son appel et son refus, sans l'ancien habillage", () => {
  const page = readFileSync("app/signalements/page.tsx", "utf8");
  const parts = readFileSync("app/signalements/ReportsParts.tsx", "utf8");
  assert.match(page, /fetch\("\/api\/reports"\)/);
  assert.match(page, /r\.status === 404/, "404 : page réservée au propriétaire");
  for (const src of [page, parts]) {
    assert.doesNotMatch(src, /style=\{\{/, "plus de style en ligne");
    assert.doesNotMatch(src, /d2-card|rounded-2xl|className="skeleton|—/);
    assert.doesNotMatch(src, /var\(--/, "les couleurs passent par les jetons");
    assert.doesNotMatch(src, OLD_LOOK);
  }
});
