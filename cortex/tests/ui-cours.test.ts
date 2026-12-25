/**
 * Écrans Cours, Dossier matière et Sources de la refonte (dialecte M2) : ce que leurs composants
 * rendent dans chaque état. Les attendus viennent du brief (format d'examen déclaré dans la liste,
 * chemins et identifiants en chasse fixe, bleu pour le dossier et la référence) et de
 * docs/DESIGN_SYSTEM.md (pas de pilule, pas de carte dans une carte), jamais recalculés depuis le composant.
 */
import assert from "node:assert/strict";
import { createElement as h, type ReactElement } from "react";
import { test } from "node:test";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { CourseForm } from "../components/cours/CourseForm";
import { CourseLine, NoCourse } from "../components/cours/CourseList";
import { FolderEmpty, FolderExplorer } from "../components/cours/FolderExplorer";
import { ClassifyForm, FileManager, type Reindex } from "../components/sources/FileManager";
import { ImportPanel, RefusedFiles, UnreadFiles } from "../components/sources/ImportPanel";
import { BackToCloudNote, CloudRetentionBanner, LocalImportNote } from "../components/sources/OriginalsNotes";
import SourcesPage from "../app/sources/page";
import type { OriginalsInfo, SourcesResp } from "../lib/ux/sources";
import type { FolderEntry, FolderFile } from "../lib/method/folder-view";
import { CourseProvider, type CourseInfo } from "../lib/ux/api";
import { renderIntl } from "./helpers/intl";

const OLD_STYLE = /d2-card|rounded-full|rounded-lg|rounded-xl|rounded-2xl|emerald|cyan|on-hero/;
const count = (html: string, needle: string) => html.split(needle).length - 1;
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

const router = { back() {}, forward() {}, refresh() {}, hmrRefresh() {}, push() {}, replace() {}, prefetch() {} };
const inApp = (child: ReactElement) =>
  h(AppRouterContext.Provider, { value: router as never }, h(CourseProvider, null, child));

const course = (over: Partial<CourseInfo> = {}): CourseInfo => ({
  id: "histoire-des-sciences", name: "Histoire des sciences", short: "Histoire", code: "HUM-285", university: "EPFL",
  teachers: [], language: "fr", examDate: "2027-01-20", durationMin: null,
  examFormat: { kind: "qcm", questionCount: 20, durationMin: 45, language: null }, createdAt: "2026-12-01 09:00:00",
  ...over,
});
const line = (c: CourseInfo, locale: "fr" | "en" = "fr", current = false) =>
  renderIntl(h(CourseLine, { course: c, current, onEdit() {}, onArchive() {}, onRemove() {} }), locale);

/* ------------------------------------------------------------------ Mes cours */

test("Liste des cours : chaque ligne ouvre son cours, dit le format d'examen déclaré, la date du final, et range ses actions dans un menu", () => {
  const html = line(course());
  assert.match(text(html), /Histoire des sciences/);
  assert.match(text(html), /HUM-285 · EPFL/);
  // Le format déclaré : type, nombre de questions, durée.
  assert.match(text(html), /Format de l’épreuve\s*:?\s*QCM · 20 questions · 45 min/);
  assert.match(text(html), /20 janvier 2027/);
  // La ligne ouvre le cours ; plus d'identifiant technique à l'écran.
  assert.match(html, /<a[^>]*href="\/tableau-de-bord\?course=histoire-des-sciences"[^>]*>Histoire des sciences<\/a>/);
  assert.doesNotMatch(text(html), /histoire-des-sciences/);
  // Modifier, archiver, retirer : dans le menu « … » de la ligne.
  assert.match(html, /<button[^>]*aria-label="Actions pour Histoire des sciences"[^>]*aria-haspopup="menu"[^>]*>/);
  assert.doesNotMatch(text(html), /En cours/);
  assert.doesNotMatch(html, OLD_STYLE);
});

test("Liste des cours : sans format déclaré la ligne le dit, sans date ni code elle n'invente rien", () => {
  const html = line(course({ examFormat: null, examDate: null, code: "", university: "" }));
  assert.match(text(html), /Non déclaré/);
  assert.match(text(html), /Sans code ni établissement/);
  assert.doesNotMatch(text(html), /questions|min\b|janvier/);
});

test("Liste des cours : un format à exercices compte des exercices ou sujets, pas des questions", () => {
  const html = line(course({ examFormat: { kind: "exercises", questionCount: 4, durationMin: 180, language: null } }));
  assert.match(text(html), /Exercices \/ problèmes · 4 exercices ou sujets · 180 min/);
  const en = line(course({ examFormat: { kind: "qcm", questionCount: 1, durationMin: null, language: null } }), "en");
  assert.match(text(en), /Exam format\s*:?\s*Multiple-choice · 1 question(?!s)/);
});

test("Liste des cours : le cours ouvert est marqué « En cours », sans pilule", () => {
  const html = line(course(), "fr", true);
  assert.match(text(html), /En cours/);
  assert.match(html, /<a[^>]*aria-current="true"[^>]*>/);
  assert.doesNotMatch(html, OLD_STYLE);
});

test("Aucun cours : un état vide en pointillé, une seule action", () => {
  const html = renderIntl(h(NoCourse), "fr");
  assert.match(html, /border-dashed/);
  assert.match(text(html), /Aucun cours pour l’instant/);
  assert.equal(count(html, 'href="/cours/nouveau"'), 1);
  assert.match(html, /<a[^>]*href="\/cours\/nouveau"[^>]*>Créer ma première matière<\/a>/);
  assert.doesNotMatch(html, OLD_STYLE);
});

/* ------------------------------------------------------------------ Créer un cours */

test("Créer un cours : deux groupes de champs titrés, chaque champ relié à son libellé, le nom en premier", () => {
  const html = renderIntl(inApp(h(CourseForm)), "fr");
  // Deux groupes nommés par leur titre.
  for (const title of ["La matière", "Format de l’épreuve"]) {
    const id = html.match(new RegExp(`<h2[^>]*id="([^"]+)"[^>]*>${title}</h2>`))?.[1];
    assert.ok(id, `titre de groupe absent : ${title}`);
    assert.match(html, new RegExp(`role="group"[^>]*aria-labelledby="${id}"`));
  }
  // Le premier champ de saisie est le nom du cours (les e2e s'y fient), et il est obligatoire.
  const firstInput = html.match(/<input[^>]*>/)?.[0] ?? "";
  assert.match(firstInput, /required/);
  const nameId = firstInput.match(/id="([^"]+)"/)?.[1];
  assert.match(html, new RegExp(`<label[^>]*for="${nameId}"[^>]*>Nom du cours`));
  // Tous les champs ont un libellé visible relié par for / id.
  const controls = [...html.matchAll(/<(?:input|select)[^>]*id="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(controls.length, 12, "6 champs de la matière et 6 du format, genre des annales compris (sans QCM déclaré)");
  for (const id of controls) assert.match(html, new RegExp(`<label[^>]*for="${id}"`), id);
  // Sans nom, le bouton d'envoi existe et reste inactif (l'ordre des attributs ne compte pas).
  const submit = html.match(/<button[^>]*>Créer le cours<\/button>/)?.[0] ?? "";
  assert.match(submit, / type="submit"/);
  assert.match(submit, / disabled=""/);
  assert.match(text(html), /Ces informations habillent la page de garde des sujets générés\./);
  assert.doesNotMatch(html, OLD_STYLE);
});

/* ------------------------------------------------------------------ Dossier matière */

const entry = (path: string, over: Partial<FolderEntry> = {}): FolderEntry => ({
  path, type: "autre" as FolderEntry["type"], folder: "", semaine: null, updated_at: "2026-12-02T09:30:00.000Z", key: false, ...over,
});
const NOTES: FolderEntry[] = [
  entry("notes/avancement.md", { type: "avancement", folder: "notes", key: true }),
  entry("notes/journal-erreurs.md", { type: "journal-erreurs", folder: "notes", key: true }),
  entry("cours/semaine-03-variables-aleatoires.md", { folder: "cours", semaine: 3 }),
  entry("fiches/loi-binomiale.md", { folder: "fiches" }),
];
const noteFile = (over: Partial<FolderFile> = {}): FolderFile => ({
  path: "notes/avancement.md", type: "avancement", updated_at: "2026-12-02T09:30:00.000Z", origin: "local" as FolderFile["origin"],
  blocks: [{ t: "para", c: [{ t: "text", v: "Chapitre 3 terminé, série 4 à reprendre." }] }], rules: null, ...over,
});
const explorer = (over: Partial<Parameters<typeof FolderExplorer>[0]> = {}, locale: "fr" | "en" = "fr") =>
  renderIntl(h(FolderExplorer, {
    notes: NOTES, file: noteFile(), picked: null, loading: false, lastSync: "2026-12-02T09:31:00.000Z",
    exportHref: "/api/notes/export?course=probabilites-demo", syncLocked: false, onPick() {}, onClose() {}, ...over,
  }), locale);

test("Dossier : l'arbre à gauche (dossiers, notes clés nommées, fichiers en chasse fixe), la note rendue à droite", () => {
  const html = explorer();
  // Deux repères nommés : la liste (navigation, comme sur main) et la note ouverte.
  assert.match(html, /<nav[^>]*aria-label="Notes du dossier"/);
  // Les dossiers dans l'ordre reçu, chacun nommé une fois.
  const groups = [...html.matchAll(/<h2[^>]*>(?:<svg[\s\S]*?<\/svg>)?([^<]+)<\/h2>/g)].map((m) => m[1]);
  assert.deepEqual(groups.filter((g) => ["Notes clés", "Cours", "Fiches"].includes(g)), ["Notes clés", "Cours", "Fiches"]);
  // Une note clé porte son nom d'usage, un fichier son nom de fichier en chasse fixe.
  assert.match(text(html), /Avancement/);
  assert.match(text(html), /Journal d’erreurs/);
  assert.match(html, /<span[^>]*font-data[^>]*>semaine-03-variables-aleatoires<\/span>/);
  assert.match(text(html), /S3/);
  // La note ouverte est marquée dans la liste, et une seule.
  assert.equal(count(html, 'aria-current="true"'), 1);
  // À droite : le chemin en chasse fixe, la date de mise à jour, le contenu.
  assert.match(html, /<[a-z]+[^>]*font-data[^>]*>notes\/avancement\.md<\/[a-z]+>/);
  assert.match(text(html), /Mise à jour le 2 déc/);
  assert.match(text(html), /Chapitre 3 terminé, série 4 à reprendre\./);
  // L'export et la dernière synchro restent là.
  assert.match(html, /<a[^>]*href="\/api\/notes\/export\?course=probabilites-demo"[^>]*>(?:<svg[\s\S]*?<\/svg>)?Télécharger le dossier \(\.zip\)<\/a>/);
  assert.match(text(html), /Dernière synchro : 2 déc/);
  // Plus de liste déroulante de rechange ni d'ancien habillage.
  assert.doesNotMatch(html, /<select/);
  assert.doesNotMatch(html, OLD_STYLE);
});

test("Dossier : jamais synchronisé, note à rapatrier, synchro réservée à Pro : chaque état se dit", () => {
  assert.match(text(explorer({ lastSync: null })), /Jamais synchronisé depuis ton ordinateur/);
  assert.match(text(explorer({ file: noteFile({ origin: "cortex" as FolderFile["origin"] }) })), /à rapatrier/);
  assert.doesNotMatch(text(explorer()), /à rapatrier|fait partie de Pro/);
  assert.match(text(explorer({ syncLocked: true })), /La synchro depuis ton assistant fait partie de Pro\./);
});

test("Dossier : le journal d'erreurs ouvre sur les cinq règles à retester, avec leur compteur", () => {
  const rules = [5, 3, 2, 1, 1, 1].map((n, i) => ({ rule: `Règle ${i + 1}`, count: n, where: i === 0 ? "Série 4, exercice 2" : null, line: i }));
  const html = explorer({ picked: "notes/journal-erreurs.md", file: noteFile({ path: "notes/journal-erreurs.md", type: "journal-erreurs", rules }) });
  assert.match(text(html), /À retester d’abord/);
  assert.match(text(html), /Série 4, exercice 2/);
  assert.equal(count(html, "<li"), NOTES.length + 5, "les notes de la liste, puis cinq règles au plus");
  assert.match(html, /aria-label="5 fois"[^>]*>×5</);
  assert.doesNotMatch(text(html), /Règle 6/);
});

test("Dossier : pendant qu'une note charge, la liste reste et la note choisie est déjà marquée", () => {
  const html = explorer({ picked: "fiches/loi-binomiale.md", file: null, loading: true });
  assert.match(html, /<button[^>]*aria-current="true"[^>]*>[\s\S]*?loi-binomiale/);
  assert.match(html, /aria-busy="true"/);
  assert.doesNotMatch(text(html), /Chapitre 3 terminé/);
});

test("Dossier : sans note, l'état vide dit pourquoi et propose une seule action", () => {
  const connect = renderIntl(h(FolderEmpty, { locked: false }), "fr");
  assert.match(connect, /border-dashed/);
  assert.match(text(connect), /Aucune note synchronisée pour ce cours/);
  assert.match(connect, /<a[^>]*href="\/compte\/assistants"[^>]*>(?:<svg[\s\S]*?<\/svg>)?Connecter ton assistant<\/a>/);
  const locked = renderIntl(h(FolderEmpty, { locked: true }), "fr");
  assert.match(text(locked), /Le dossier matière fait partie de Pro/);
  assert.match(locked, /<a[^>]*href="\/compte"[^>]*>Voir l’offre Pro<\/a>/);
  assert.equal(count(locked, "<a "), 1);
  assert.doesNotMatch(connect + locked, OLD_STYLE);
});

test("Dossier : en anglais, aucun libellé d'interface ne reste en français", () => {
  const html = text(explorer({}, "en"));
  assert.match(html, /Download/);
  assert.doesNotMatch(html, /Notes clés|Dernière synchro|Mise à jour|Télécharger/);
});

/* ------------------------------------------------------------------ Sources */

/** La balise ouvrante qui porte `needle` (l'ordre des attributs rendus n'est pas garanti). */
const tagWith = (html: string, needle: string) => {
  const at = html.indexOf(needle);
  assert.notEqual(at, -1, `absent du rendu : ${needle}`);
  return html.slice(html.lastIndexOf("<", at), html.indexOf(">", at) + 1);
};
/** Le contenu de l'élément `name` dont la balise ouvrante porte `needle`. */
const inside = (html: string, needle: string, name: string) => {
  const at = html.indexOf(needle);
  assert.notEqual(at, -1, `absent du rendu : ${needle}`);
  return html.slice(html.indexOf(">", at) + 1, html.indexOf(`</${name}>`, at));
};
const LONG = "Final_Exam_2024-2025_with_solutions";
const originals = (over: Partial<OriginalsInfo> = {}): OriginalsInfo => ({
  home: "local", reason: "free" as never, wasPremium: false, purgeOn: null, transitHours: 24, onComputer: [], cloudFiles: 0, ...over,
});
const corpus = (over: Partial<SourcesResp> = {}): SourcesResp => ({
  exams: [
    { path: `refs/${LONG}.pdf`, title: LONG, year: 2025, kind: "final", items: 12, uploaded: true, isReference: true },
    { path: "refs/midterm_2023.md", title: "midterm_2023", year: 2023, kind: "midterm", items: 6, uploaded: false, isReference: false },
  ],
  corpus: [
    { type: "final", sources: 1, items: 12 }, { type: "midterm", sources: 1, items: 6 },
    { type: "serie", sources: 2, items: 20 }, { type: "course_pdf", sources: 1, items: 40 },
  ],
  sources: [
    { type: "final", title: LONG, path: `refs/${LONG}.pdf`, year: 2025, items: 12, href: `/refs/${LONG}.pdf` },
    { type: "midterm", title: "midterm_2023", path: "refs/midterm_2023.md", year: 2023, items: 6, href: null },
    { type: "course_pdf", title: "polycopie", path: "content/polycopie.pdf", year: null, items: 40, href: "/csrc/polycopie.pdf" },
  ],
  originals: null,
  ...over,
});
const idle: Reindex = { notice: null, running: false, start() {} };
const files = (data: SourcesResp, locale: "fr" | "en" = "fr") =>
  renderIntl(inApp(h(FileManager, { data, onChanged() {}, reindex: idle })), locale);

test("Sources : le corpus est un tableau à filets, pas une carte, avec ses filtres par type et leur compte", () => {
  const html = files(corpus());
  assert.match(text(html), /5 fichiers dans le corpus/);
  assert.match(tagWith(html, 'aria-label="Type de fichiers"'), /role="radiogroup"/);
  // Les annales d'abord, puis les types du cours dans l'ordre de lecture (cours avant séries).
  assert.match(text(html), /Annales 2 .*Cours \(PDF\) 1 .*Séries 2/);
  assert.match(text(html), /1 annale de référence cochée/);
  assert.doesNotMatch(html, OLD_STYLE);
  assert.doesNotMatch(html, /rounded-md/);
});

test("Sources : consignes et questions d'exemple déposées portent leur nom d'import, pas un identifiant technique", () => {
  const html = files(corpus({
    corpus: [
      { type: "final", sources: 1, items: 12 }, { type: "exam_info", sources: 1, items: 3 },
      { type: "sample_questions", sources: 2, items: 9 },
    ],
  }));
  assert.match(text(html), /Consignes d’examen 1/);
  assert.match(text(html), /Questions d’exemple 2/);
  assert.doesNotMatch(text(html), /exam_info|sample_questions/);
  const en = files(corpus({ corpus: [{ type: "exam_info", sources: 1, items: 3 }] }), "en");
  assert.doesNotMatch(text(en), /exam_info|Consignes/);
});

test("Sources : un nom d'annale long reste entier, l'année et l'extension sont des données en chasse fixe", () => {
  const html = files(corpus());
  // e2e « états sans issue » : l'élément titré du nom de fichier ne doit jamais être rogné.
  assert.doesNotMatch(tagWith(html, `title="${LONG}"`), /truncate|line-clamp|overflow-hidden/);
  assert.match(html, /<span[^>]*font-data[^>]*>2025<\/span>/);
  assert.match(html, /<span[^>]*font-data[^>]*>PDF<\/span>/);
  assert.doesNotMatch(html, /font-data[^"]*text-\[0\.7/);
});

test("Sources : le nom affiché se lit (sans tirets bas ni année répétée), le nom exact reste en title", () => {
  const html = files(corpus());
  assert.equal(inside(html, `title="${LONG}"`, "p").replace(/<span[\s\S]*$/, ""), "Final Exam 2024-2025 with solutions");
  assert.match(inside(html, 'title="midterm_2023"', "p"), /^Midterm<span/);
  assert.doesNotMatch(text(html), /midterm_2023|Final_Exam/);
});

test("Sources au téléphone : Voir, Référence et ⋯ ; les reclassements se déplient sous la ligne, dans l'ordre du clavier", () => {
  const html = files(corpus());
  const more = tagWith(html, `aria-label="Autres actions pour «\u00a0${LONG}\u00a0»"`);
  assert.match(more, /^<button /);
  assert.match(more, /aria-expanded="false"/);
  assert.match(more, /sm:hidden/);
  const panel = more.match(/aria-controls="([^"]+)"/)![1];
  const group = tagWith(html, `id="${panel}"`);
  assert.match(group, /max-sm:hidden/);
  assert.match(group, /sm:contents/, "au bureau, les reclassements restent dans la ligne");
  // Ordre du document = ordre du clavier : Voir, Référence, ⋯, puis ce qu'il ouvre.
  const at = (needle: string) => html.indexOf(needle);
  const see = at(`aria-label="Voir ${LONG} (nouvel onglet)"`);
  const ref = at(`aria-label="Utiliser «\u00a0${LONG}\u00a0» comme annale de référence"`);
  const dots = at(`aria-label="Autres actions pour «\u00a0${LONG}\u00a0»"`);
  const edit = at(`aria-label="Modifier l’année et le type d’épreuve de «\u00a0${LONG}\u00a0»"`);
  assert.ok(see < ref && ref < dots && dots < edit && edit > at(`id="${panel}"`), "ordre Voir, Référence, ⋯, Modifier");
});

test("Sources : chaque annale garde ses actions, la référence cochée est en bleu, seul un dépôt se retire", () => {
  const html = files(corpus());
  const see = tagWith(html, `aria-label="Voir ${LONG} (nouvel onglet)"`);
  assert.match(see, /^<a /);
  assert.match(see, /target="_blank"/);
  assert.match(see, /rel="noopener noreferrer"/);
  assert.match(see, new RegExp(`href="/refs/${LONG}\\.pdf"`));
  assert.match(tagWith(html, `aria-label="Modifier l’année et le type d’épreuve de «\u00a0${LONG}\u00a0»"`), /aria-expanded="false"/);
  assert.match(tagWith(html, `aria-label="Classer «\u00a0${LONG}\u00a0» comme support de cours"`), /^<button /);

  const on = `aria-label="Utiliser «\u00a0${LONG}\u00a0» comme annale de référence"`;
  const off = 'aria-label="Utiliser «\u00a0midterm_2023\u00a0» comme annale de référence"';
  assert.match(tagWith(html, on), /role="checkbox"/);
  assert.match(tagWith(html, on), /aria-checked="true"/);
  assert.match(tagWith(html, off), /aria-checked="false"/);
  // Le bleu dit « celle-ci compte » : la case cochée, pas l'autre.
  assert.match(tagWith(html, on) + inside(html, on, "button"), /accent/);
  assert.doesNotMatch(tagWith(html, off) + inside(html, off, "button"), /accent/);

  // Une annale livrée avec le cours ne se retire pas ; un fichier déposé, si.
  assert.equal(count(html, 'aria-label="Retirer '), 1);
  assert.match(tagWith(html, `aria-label="Retirer ${LONG}"`), /^<button /);
});

test("Sources : un fichier sans original le dit (texte seul, ou resté sur l'ordinateur)", () => {
  assert.match(text(files(corpus())), /Midterm 2023 MD texte seul/);
  const local = text(files(corpus({ originals: originals({ onComputer: ["refs/midterm_2023.md"] }) })));
  assert.match(local, /Midterm 2023 MD sur ton ordinateur/);
  assert.doesNotMatch(local, /texte seul/);
});

test("Sources : reclasser en annale demande le type (boutons radio natifs) et l'année, dans un formulaire nommé", () => {
  const form = (edit: boolean) => renderIntl(h(ClassifyForm, {
    initial: { path: "content/partiel-2021.pdf", title: "partiel-2021", kind: "midterm", year: 2021, edit }, busy: false, onCancel() {}, onSubmit() {},
  }), "fr");
  const html = form(false);
  assert.match(tagWith(html, 'aria-label="Classer «\u00a0partiel-2021\u00a0» comme annale"'), /^<form /);
  assert.match(text(html), /Type d’épreuve/);
  // Deux radios d'un même groupe : les flèches passent de l'un à l'autre (e2e « reclasser »).
  const radios = html.match(/<input[^>]*type="radio"[^>]*>/g) ?? [];
  assert.equal(radios.length, 2);
  assert.equal(new Set(radios.map((r) => r.match(/name="([^"]+)"/)?.[1])).size, 1);
  assert.match(radios.find((r) => /checked/.test(r)) ?? "", /value="midterm"/);
  const year = tagWith(html, 'type="number"');
  assert.match(year, /value="2021"/);
  assert.match(year, /font-data/);
  assert.match(text(html), /Année \(facultatif\)/);
  assert.match(text(html), /Annuler .*Classer comme annale/);
  assert.match(tagWith(html, 'type="submit"'), /^<button /);
  assert.doesNotMatch(html, OLD_STYLE);
  assert.doesNotMatch(html, /rounded-md/);

  const edited = form(true);
  assert.match(tagWith(edited, 'aria-label="Modifier l’année et le type d’épreuve de «\u00a0partiel-2021\u00a0»"'), /^<form /);
  assert.match(text(edited), /Annuler .*Enregistrer/);
});

test("Sources : la zone de dépôt est un libellé en pointillé autour du premier champ fichier, avec son coût", () => {
  const html = renderIntl(inApp(h(ImportPanel, { onChanged() {} })), "fr");
  assert.match(html, /<h2[^>]*>Importer<\/h2>/);
  assert.match(tagWith(html, 'aria-label="Ces fichiers sont"'), /role="radiogroup"/);
  assert.match(text(html), /Annales .*Questions d’exemple .*Consignes d’examen/);

  // Le premier champ fichier de la page est celui du dépôt (e2e), dans son libellé cliquable.
  const first = html.indexOf('type="file"');
  const label = html.slice(html.lastIndexOf("<label", first), html.indexOf("</label>", first));
  assert.match(label.slice(0, label.indexOf(">") + 1), /border-dashed/);
  assert.equal(count(label, 'type="file"'), 1);
  assert.doesNotMatch(label, /style="/);
  assert.match(inside(html, 'data-testid="annale-cost"', "p"), /Le dépôt est gratuit/);
  // Les formats acceptés sont des données : chasse fixe, sans boîte par format.
  assert.match(label, /<ul[^>]*font-data[^>]*>/);
  assert.match(text(label), /PDF Word PowerPoint HTML TXT MD ZIP/);

  const folder = tagWith(html, 'aria-label="Dossier de cours à importer"');
  assert.match(folder, /type="file"/);
  assert.ok(html.indexOf('aria-label="Dossier de cours à importer"') > html.indexOf("</label>", first));
  assert.match(text(html), /Choisir un dossier de cours/);
  assert.match(text(html), /Préparer le cours/);
  assert.doesNotMatch(html, OLD_STYLE);
  assert.doesNotMatch(html, /rounded-md/);
});

test("Sources : fichiers refusés et fichiers non lus sont nommés un par un, en chasse fixe, avec quoi faire", () => {
  const refused = renderIntl(h(RefusedFiles, { items: [{ name: "trop-gros.pdf", reason: "30 Mo maximum par fichier" }] }), "fr");
  assert.match(text(refused), /Fichiers non importés/);
  assert.match(text(refused), /trop-gros\.pdf.*30 Mo maximum par fichier/);
  assert.match(refused, /<span[^>]*font-data[^>]*>trop-gros\.pdf<\/span>/);

  const unread = renderIntl(h(UnreadFiles, {
    items: [{ path: "content/scan.pdf", name: "scan.pdf", status: "no_text", message: "Aucun texte lisible : dépose une version avec du texte.", short: "sans texte" }],
    onRemove() {},
  }), "fr");
  assert.match(tagWith(unread, 'role="status"'), /^<(div|section) /);
  assert.match(text(unread), /Fichiers non lus .*Les autres fichiers du cours ont été lus normalement\./);
  assert.match(unread, /<span[^>]*font-data[^>]*>scan\.pdf<\/span>/);
  assert.match(text(unread), /scan\.pdf\s*:\s*Aucun texte lisible/);
  assert.match(unread, /<button[^>]*>Retirer du cours<\/button>/);
  assert.doesNotMatch(refused + unread, OLD_STYLE);
});

test("Sources : les notes sur les originaux gardent leurs repères et ne posent aucun fond bleu", () => {
  const note = renderIntl(h(LocalImportNote, { transitHours: 24 }), "fr");
  assert.match(note, /data-testid="originals-local-note"/);
  assert.match(tagWith(note, 'href="/compte#credits"'), /^<a /);
  assert.match(text(note), /Passe Premium/);

  const ended = renderIntl(h(CloudRetentionBanner, { originals: originals({ wasPremium: true, purgeOn: "2027-01-15", cloudFiles: 3 }) }), "fr");
  assert.match(tagWith(ended, 'data-testid="originals-retention"'), /role="status"/);
  assert.match(text(ended), /Ton Premium a pris fin/);
  assert.match(text(ended), /3 fichiers déjà dans le cloud y restent jusqu’au 15 janvier 2027/);
  assert.match(text(ended), /Reprendre Premium/);
  assert.equal(count(ended, 'href="/compte#credits"'), 1);
  // Rien à annoncer sans fichier en attente de suppression.
  assert.equal(renderIntl(h(CloudRetentionBanner, { originals: originals({ purgeOn: "2027-01-15", cloudFiles: 0 }) }), "fr"), "");

  const back = renderIntl(h(BackToCloudNote, { originals: originals({ home: "cloud", onComputer: ["a.pdf", "b.pdf"] }) }), "fr");
  assert.match(tagWith(back, 'data-testid="originals-back-to-cloud"'), /role="status"/);
  assert.match(text(back), /2 fichiers sont restés sur ton ordinateur/);

  const all = note + ended + back;
  assert.doesNotMatch(all, OLD_STYLE);
  assert.doesNotMatch(all, /rounded-md|bg-accent/);
});

test("Sources : la page garde montée l'annonce des reclassements et pose l'import en panneau latéral", () => {
  const html = renderIntl(inApp(h(SourcesPage)), "fr");
  assert.match(html, /<h1[^>]*>Sources<\/h1>/);
  // Annonce toujours montée (la liste se démonte pendant son rechargement) : e2e « reclasser ».
  const status = tagWith(html, 'aria-live="polite"');
  assert.match(status, /^<p /);
  assert.match(status, /role="status"/);
  assert.match(tagWith(html, 'aria-labelledby="sources-import"'), /^<aside /);
  assert.match(html, /<h2[^>]*id="sources-import"[^>]*>Importer<\/h2>/);
  assert.doesNotMatch(html, OLD_STYLE);
});

test("Sources : en anglais, aucun libellé d'interface ne reste en français", () => {
  const html = files(corpus(), "en") + renderIntl(inApp(h(ImportPanel, { onChanged() {} })), "en");
  assert.match(text(html), /5 files in the course materials/);
  assert.doesNotMatch(text(html), /Annale|Référence|Voir|Modifier|Classer|Importer|Préparer|Choisir|fichier/);
});
