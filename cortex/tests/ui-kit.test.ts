/**
 * Kit partagé de la refonte (components/ui, components/viz) : ce qu'un écran peut attendre des
 * composants, et les règles de forme de docs/DESIGN_SYSTEM.md que leur rendu doit tenir. Les
 * valeurs attendues viennent du brief et du design system, jamais recalculées depuis le composant.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { test } from "node:test";
import { Badge } from "../components/ui/Badge";
import { Button, IconButton } from "../components/ui/Button";
import { Alert, StatusLine } from "../components/ui/Notice";
import { PageHeader } from "../components/ui/PageHeader";
import { Wordmark } from "../components/shell/Logo";
import { TwoPane, enterDetail, leaveDetail, closesDetail, returnTarget } from "../components/ui/TwoPane";
import { EmptyState, Field, Input, ProgressBar, Row, Select, Skeleton, Textarea } from "../components/ui/primitives";
import { SeverityMeter } from "../components/viz/SeverityMeter";

const UI = path.join(__dirname, "..", "components", "ui");
const count = (html: string, needle: string) => html.split(needle).length - 1;

test("Button : principal, secondaire, discret, danger (et l'ancien subtle) rendent un bouton, jamais une pilule", () => {
  for (const variant of ["primary", "secondary", "ghost", "subtle", "danger"] as const) {
    const html = renderToStaticMarkup(h(Button, { variant, children: "Lancer" }));
    assert.match(html, /^<button /, variant);
    assert.match(html, />Lancer<\/button>$/, variant);
    assert.doesNotMatch(html, /rounded-full/, variant);
  }
});

test("Button principal : blanc plein à texte sombre par les jetons, jamais bleu", () => {
  const html = renderToStaticMarkup(h(Button, { variant: "primary", children: "Composer" }));
  assert.match(html, /\bbg-primary\b/);
  assert.match(html, /\btext-on-primary\b/);
  assert.doesNotMatch(html, /bg-accent/);
});

test("Button : href rend un lien, loading désactive le bouton et annonce l'attente", () => {
  const link = renderToStaticMarkup(h(Button, { href: "/examens", children: "Examens" }));
  assert.match(link, /^<a [^>]*href="\/examens"/);
  const busy = renderToStaticMarkup(h(Button, { loading: true, children: "Envoi" }));
  assert.match(busy, /disabled=""/);
  assert.match(busy, /aria-busy="true"/);
});

test("IconButton : un vrai bouton nommé, 32 px à la souris et 44 px au doigt", () => {
  const html = renderToStaticMarkup(h(IconButton, { "aria-label": "Retirer la capture", children: h("svg") }));
  assert.match(html, /^<button type="button"/, "jamais un envoi de formulaire par défaut");
  assert.match(html, /aria-label="Retirer la capture"/);
  assert.match(html, /\bsize-8\b/);
  assert.match(html, /pointer-coarse:size-11/);
  assert.match(renderToStaticMarkup(h(IconButton, { "aria-label": "Retirer", disabled: true, children: h("svg") })), /\sdisabled=""/);
});

test("Alert : une erreur est annoncée et garde son message entier ; hors ligne, c'est un avertissement", () => {
  const error = renderToStaticMarkup(h(Alert, { children: "La génération a échoué." }));
  assert.match(error, /^<div role="alert"/);
  assert.match(error, /La génération a échoué\./);
  assert.match(error, /<svg[^>]*aria-hidden="true"/);
  assert.match(error, /--color-danger/);
  const offline = renderToStaticMarkup(h(Alert, { offline: true, children: "Connexion perdue." }));
  assert.match(offline, /--color-warning/);
  assert.doesNotMatch(offline, /danger/);
});

test("StatusLine : le succès se dit sans interrompre, l'échec est annoncé tout de suite", () => {
  const done = renderToStaticMarkup(h(StatusLine, { children: "Fichier reçu." }));
  assert.match(done, /^<p [^>]*aria-live="polite"/);
  assert.doesNotMatch(done, /role="alert"/);
  const failed = renderToStaticMarkup(h(StatusLine, { tone: "error", children: "Envoi refusé." }));
  assert.match(failed, /^<p [^>]*role="alert"/);
  assert.match(failed, /text-danger-hi/);
});

test("Badge : une étiquette à angles doux, pas une pilule", () => {
  const html = renderToStaticMarkup(h(Badge, { tone: "accent", children: "Prêt" }));
  assert.match(html, />Prêt<\/span>$/);
  assert.doesNotMatch(html, /rounded-full/);
});

test("PageHeader compact (M2) : un seul h1, la description et les actions, sans contexte de cours à fournir", () => {
  const html = renderToStaticMarkup(
    h(PageHeader, { title: "Faiblesses", description: "Tes erreurs, classées.", children: h("button", null, "Ajouter") }),
  );
  assert.equal(count(html, "<h1"), 1);
  assert.match(html, /<h1[^>]*>Faiblesses<\/h1>/);
  assert.match(html, /Tes erreurs, classées\./);
  assert.match(html, /<button>Ajouter<\/button>/);
  assert.doesNotMatch(html, /ph-dots/);
  // Densité M2 : le chapeau est au corps de l'interface (13 px), pas un cran au-dessus.
  assert.match(html, /<p class="[^"]*text-\[0\.8125rem\][^"]*">Tes erreurs, classées\.<\/p>/);
});

test("Wordmark : l'écart entre le symbole et le mot se règle, sans toucher aux appels existants", () => {
  assert.match(renderToStaticMarkup(h(Wordmark, {})), /^<span class="inline-flex items-center" style="gap:0\.625rem">/);
  assert.match(renderToStaticMarkup(h(Wordmark, { gap: "0.4375rem" })), /^<span class="inline-flex items-center" style="gap:0\.4375rem">/);
});

test("bouton de thème : l'icône montre le thème où l'on va, soleil en sombre et lune en clair (M2)", () => {
  const css = fs.readFileSync(path.join(__dirname, "..", "app", "globals.css"), "utf8");
  assert.match(css, /\.theme-icon-moon,\s*:root\[data-theme="light"\] \.theme-icon-sun \{\s*opacity: 0;/);
  assert.match(css, /:root\[data-theme="light"\] \.theme-icon-moon \{\s*opacity: 1;/);
});

test("PageHeader display (M1, Examens) : grand titre et champ de points purement décoratif", () => {
  const html = renderToStaticMarkup(h(PageHeader, { variant: "display", title: "Examens", description: "Compose un examen blanc." }));
  assert.equal(count(html, "<h1"), 1);
  assert.match(html, /<h1[^>]*>Examens<\/h1>/);
  assert.match(html, /<div[^>]*class="[^"]*ph-dots[^"]*"[^>]*aria-hidden="true"|<div[^>]*aria-hidden="true"[^>]*class="[^"]*ph-dots/);
  assert.match(html, /Compose un examen blanc\./);
});

const twoPane = (extra: Record<string, unknown> = {}) =>
  renderToStaticMarkup(
    h(TwoPane, {
      header: h("h1", null, "Programme"),
      list: h("ul", null, h("li", null, "Chapitre 1")),
      detail: h("article", null, "Détail du chapitre"),
      listLabel: "Chapitres",
      detailLabel: "Graphes et parcours",
      ...extra,
    }),
  );

/** Nom accessible du panneau de détail : le texte de l'élément que son `aria-labelledby` désigne. */
function detailName(html: string): string | null {
  const id = html.match(/<section[^>]*aria-labelledby="([^"]+)"[^>]*class="two-pane-detail"/)?.[1];
  if (!id) return null;
  const at = html.indexOf(`id="${id}"`);
  return at < 0 ? null : html.slice(html.indexOf(">", at) + 1, html.indexOf("<", at));
}

test("TwoPane : en-tête, liste puis détail dans l'ordre de lecture, deux régions nommées", () => {
  const html = twoPane();
  const at = (s: string) => html.indexOf(s);
  assert.ok(at("Programme") >= 0 && at("Chapitre 1") > at("Programme") && at("Détail du chapitre") > at("Chapitre 1"));
  assert.match(html, /<section[^>]*aria-label="Chapitres"/);
  assert.equal(detailName(html), "Graphes et parcours");
  // Sans `open`, les deux panneaux restent empilés : ni état, ni retour.
  assert.doesNotMatch(html, /data-open/);
  assert.doesNotMatch(html, /two-pane-back/);
});

test("TwoPane : l'ordre à l'écran est celui du document, à toutes les largeurs", () => {
  const css = fs.readFileSync(path.join(__dirname, "..", "app", "globals.css"), "utf8");
  const rules = css.match(/\.two-pane[^{]*\{[^}]*\}/g) ?? [];
  assert.ok(rules.length > 4, "les règles du gabarit sont dans globals.css");
  for (const rule of rules) assert.doesNotMatch(rule, /(^|[\s;{])order\s*:/, rule);
  assert.doesNotMatch(css, /\.two-pane[^{]*\{[^}]*flex-direction:\s*(column|row)-reverse/);
});

test("TwoPane au téléphone : la liste seule tant que rien n'est ouvert, puis le détail seul", () => {
  const css = fs.readFileSync(path.join(__dirname, "..", "app", "globals.css"), "utf8");
  // Règle de base (téléphone d'abord) : un seul des deux panneaux est rendu selon `data-open`.
  assert.match(css, /\.two-pane\[data-open="true"\] > \.two-pane-side,\s*\.two-pane\[data-open="false"\] > \.two-pane-detail \{\s*display: none;/);
  const wide = css.slice(css.indexOf("@media (min-width: 64rem)", css.indexOf(".two-pane {")));
  // Dès 1024 px les deux panneaux reviennent côte à côte et le retour disparaît.
  assert.match(wide, /\.two-pane\[data-open\] > \.two-pane-side \{\s*display: flex;/);
  assert.match(wide, /\.two-pane\[data-open\] > \.two-pane-detail \{\s*display: block;/);
  assert.match(wide, /\.two-pane-back \{\s*display: none;/);

  assert.match(twoPane({ open: false, onClose() {}, backLabel: "Tous les chapitres" }), /class="two-pane" data-open="false"/);
  assert.match(twoPane({ open: true, onClose() {}, backLabel: "Tous les chapitres" }), /class="two-pane" data-open="true"/);
});

test("TwoPane ouvert : un retour nommé en tête du détail, qui peut recevoir le focus", () => {
  const html = twoPane({ open: true, onClose() {}, backLabel: "Tous les chapitres" });
  const detail = html.slice(html.indexOf('class="two-pane-detail"') - 200);
  assert.equal(detailName(html), "Graphes et parcours");
  assert.match(html, /<section[^>]*tabindex="-1"[^>]*class="two-pane-detail"/);
  assert.match(detail, /<button[^>]*type="button"[^>]*class="two-pane-back"[^>]*>.*Tous les chapitres<\/button>/);
  assert.ok(detail.indexOf("Tous les chapitres") < detail.indexOf("Détail du chapitre"), "le retour précède le contenu");
});

test("TwoPane ouvert au téléphone : le titre de la page reste lu, une seule fois, en tête du détail", () => {
  // L'en-tête est masqué avec la liste : sans ce rappel, l'écran n'aurait plus de titre de niveau 1.
  const html = twoPane({ open: true, onClose() {}, backLabel: "Tous les chapitres", title: "Programme" });
  const detail = html.slice(html.indexOf('class="two-pane-detail"'));
  const heading = detail.match(/<h1 class="([^"]*)">Programme<\/h1>/);
  assert.ok(heading, "titre de niveau 1 dans le détail");
  assert.ok(detail.indexOf("<h1") < detail.indexOf("Détail du chapitre"), "avant le contenu");
  // Sur grand écran l'en-tête est visible : le rappel n'existe plus, sinon deux titres de page.
  assert.match(heading[1], /\bsr-only\b/);
  assert.match(heading[1], /\blg:hidden\b/);
  // Rien d'ouvert : l'en-tête suffit.
  const closed = twoPane({ open: false, onClose() {}, backLabel: "Retour", title: "Programme" });
  assert.equal(count(closed, "<h1"), 1);
});

test("TwoPane : le détail ouvert est annoncé depuis la colonne de la liste, le pied suit la liste", () => {
  const html = twoPane({ open: true, onClose() {}, backLabel: "Retour", footer: h("button", null, "Ré-analyser") });
  const side = html.slice(html.indexOf('class="two-pane-side"'), html.indexOf('class="two-pane-detail"'));
  assert.match(side, /<p[^>]*role="status"[^>]*>Graphes et parcours<\/p>/);
  assert.ok(side.indexOf("Chapitre 1") < side.indexOf("Ré-analyser"), "le pied vient après la liste");
  // Rien d'ouvert : rien à annoncer.
  assert.match(twoPane({ open: false, onClose() {}, backLabel: "Retour" }), /<p[^>]*role="status"[^>]*><\/p>/);
});

test("TwoPane : un titre de contenu annoncé porte sa langue, sans l'imposer au panneau", () => {
  const html = twoPane({ open: true, onClose() {}, backLabel: "All chapters", detailLang: "fr" });
  // L'annonce et le nom du panneau disent le titre du cours, dans la langue du cours.
  assert.match(html, /<p[^>]*role="status"[^>]*lang="fr"[^>]*>Graphes et parcours<\/p>/);
  assert.match(html, /<span[^>]*hidden=""[^>]*lang="fr"[^>]*>Graphes et parcours<\/span>/);
  // Le panneau garde la langue de l'interface : ni `lang`, ni titre de cours dans un `aria-label`.
  const section = html.match(/<section[^>]*class="two-pane-detail"[^>]*>/)?.[0] ?? "";
  assert.doesNotMatch(section, /\slang=/);
  assert.doesNotMatch(html, /aria-label="Graphes et parcours"/);
  // Sans langue déclarée, rien n'est posé.
  assert.doesNotMatch(twoPane({ open: true, onClose() {}, backLabel: "Retour" }), /\slang=/);
  // Rien d'ouvert : l'annonce est vide, elle ne porte pas de langue.
  assert.match(twoPane({ open: false, onClose() {}, backLabel: "Retour", detailLang: "fr" }), /<p role="status" class="sr-only"><\/p>/);
});

test("TwoPane, retour à la liste : le focus revient à la ligne d'origine, sinon à la liste", () => {
  const list = { isConnected: true };
  const row = { isConnected: true };
  assert.equal(returnTarget(row, list), row);
  // Détail ouvert par un lien profond (aucune ligne d'origine), ou ligne disparue entre-temps :
  // le focus ne tombe pas sur la page, il va à la liste.
  assert.equal(returnTarget(null, list), list);
  assert.equal(returnTarget({ isConnected: false }, list), list);
  // La liste peut donc recevoir le focus, seulement quand le gabarit gère l'ouverture.
  assert.match(twoPane({ open: false, onClose() {}, backLabel: "Retour" }), /<section[^>]*aria-label="Chapitres"[^>]*tabindex="-1"/);
  assert.doesNotMatch(twoPane(), /tabindex/);
});

/** Historique de navigateur minimal : une pile d'états et un curseur. */
function fakeHistory(initial: unknown = null) {
  const stack: unknown[] = [initial];
  let at = 0;
  return {
    get state() { return stack[at]; },
    get length() { return stack.length; },
    pushState(data: unknown) { stack.splice(at + 1); stack.push(data); at = stack.length - 1; },
    back() { if (at > 0) at -= 1; },
    forward() { if (at < stack.length - 1) at += 1; },
  };
}

test("TwoPane et le bouton Précédent : ouvrir un détail ajoute une seule entrée, Précédent le referme", () => {
  const history = fakeHistory({ __NA: true });
  enterDetail(history);
  assert.equal(history.length, 2);
  assert.deepEqual(history.state, { __NA: true, twoPaneDetail: true }, "l'état du routeur est conservé");
  // Déjà sur l'entrée du détail (retour en avant, second rendu) : pas de doublon.
  enterDetail(history);
  assert.equal(history.length, 2);

  history.back();
  assert.equal(closesDetail(history.state), true, "revenu sur l'entrée de la liste : le détail se ferme");
  history.forward();
  assert.equal(closesDetail(history.state), false, "sur l'entrée du détail : il reste ouvert");
});

test("TwoPane, retour à l'écran : il rejoue Précédent si une entrée a été ajoutée, sinon il ferme", () => {
  // Détail ouvert par un geste : le retour passe par l'historique (le navigateur reste cohérent).
  const pushed = fakeHistory({ __NA: true });
  enterDetail(pushed);
  let closed = 0;
  leaveDetail(pushed, () => { closed += 1; });
  assert.equal(closesDetail(pushed.state), true);
  assert.equal(closed, 0, "c'est le popstate qui fermera");

  // Détail ouvert par un lien profond : aucune entrée à dépiler, on ferme sur place.
  const direct = fakeHistory({ __NA: true });
  leaveDetail(direct, () => { closed += 1; });
  assert.equal(closed, 1);
  assert.equal(direct.length, 1);
});

test("Field : le libellé, l'aide et l'erreur sont reliés au champ", () => {
  const html = renderToStaticMarkup(
    h(Field, {
      label: "Nom du cours", hint: "Tel qu'il apparaît sur ta fiche.", error: "Nom trop court.",
      children: (control) => h(Input, { ...control, defaultValue: "A" }),
    }),
  );
  const id = /<input[^>]*\bid="([^"]+)"/.exec(html)?.[1];
  assert.ok(id, "le champ porte un id");
  assert.match(html, new RegExp(`<label[^>]*for="${id}"[^>]*>Nom du cours</label>`));
  const describedBy = /<input[^>]*aria-describedby="([^"]+)"/.exec(html)?.[1].split(" ") ?? [];
  assert.equal(describedBy.length, 2);
  for (const ref of describedBy) assert.match(html, new RegExp(`id="${ref}"`));
  assert.match(html, /<input[^>]*aria-invalid="true"/);
  assert.match(html, /<p[^>]*role="alert"[^>]*>Nom trop court\.<\/p>/);
});

test("Field sans erreur : ni aria-invalid ni alerte ; Select et Textarea prennent les mêmes attributs", () => {
  const select = renderToStaticMarkup(
    h(Field, { label: "Langue", children: (control) => h(Select, control, h("option", null, "Français")) }),
  );
  assert.match(select, /<select[^>]*\bid="/);
  assert.doesNotMatch(select, / aria-invalid=| role="alert"| aria-describedby=/);
  const area = renderToStaticMarkup(
    h(Field, { label: "Notes", hint: "Facultatif.", children: (control) => h(Textarea, control) }),
  );
  assert.match(area, /<textarea[^>]*aria-describedby="[^" ]+"/);
});

test("ProgressBar : rôle, bornes et valeur lisibles, valeur bornée entre 0 et 100", () => {
  const html = renderToStaticMarkup(h(ProgressBar, { value: 0.46, label: "Avancement du cours" }));
  assert.match(html, /role="progressbar"/);
  assert.match(html, /aria-valuemin="0"/);
  assert.match(html, /aria-valuemax="100"/);
  assert.match(html, /aria-valuenow="46"/);
  assert.match(html, /aria-label="Avancement du cours"/);
  assert.match(renderToStaticMarkup(h(ProgressBar, { value: 1.4, label: "x" })), /aria-valuenow="100"/);
  assert.match(renderToStaticMarkup(h(ProgressBar, { value: -2, label: "x" })), /aria-valuenow="0"/);
});

test("EmptyState : dit ce qui manque, pourquoi, et porte l'action pour commencer", () => {
  const html = renderToStaticMarkup(
    h(EmptyState, { title: "Aucun examen", hint: "Compose ton premier examen blanc.", children: h("a", { href: "/examens" }, "Composer") }),
  );
  assert.match(html, /Aucun examen/);
  assert.match(html, /Compose ton premier examen blanc\./);
  assert.match(html, /<a href="\/examens">Composer<\/a>/);
});

test("Skeleton : décor de chargement, caché aux lecteurs d'écran", () => {
  assert.match(renderToStaticMarkup(h(Skeleton, { className: "h-4 w-40" })), /aria-hidden="true"/);
});

test("Row : une ligne de liste ; avec href c'est un lien entier", () => {
  assert.match(renderToStaticMarkup(h(Row, { children: "Chapitre 1" })), /^<div [^>]*>Chapitre 1<\/div>$/);
  assert.match(renderToStaticMarkup(h(Row, { href: "/programme", children: "Chapitre 1" })), /^<a [^>]*href="\/programme"[^>]*>Chapitre 1<\/a>$/);
});

test("Row as=\"button\" : une entrée qui se choisit sans changer de page est un vrai bouton, jamais un div dans un bouton", () => {
  const html = renderToStaticMarkup(h(Row, { as: "button", variant: "item", selected: true, children: "Chapitre 1" }));
  assert.match(html, /^<button type="button"[^>]*aria-current="true"[^>]*>Chapitre 1<\/button>$/);
  assert.doesNotMatch(renderToStaticMarkup(h(Row, { as: "button", children: "Chapitre 2" })), /aria-current/);
});

// « Jamais de dégradé bleu » vaut aussi pour les graphiques : une courbe, une jauge ou une aire
// se dessinent en aplat.
test("viz : aucun dégradé dans les graphiques partagés", () => {
  const VIZ = path.join(UI, "../viz");
  for (const file of fs.readdirSync(VIZ).filter((f) => f.endsWith(".tsx"))) {
    assert.doesNotMatch(fs.readFileSync(path.join(VIZ, file), "utf8"), /linearGradient|radialGradient|bg-gradient|bg-linear/, `${file} : pas de dégradé`);
  }
});

// Les durées du socle sont des jetons (0,2 / 0,4 / 0,8 s) : un composant du kit ou de la coquille
// écrit `duration-quick`, pas un nombre de millisecondes à lui.
test("mouvement : le kit et la coquille prennent leurs durées dans les jetons", () => {
  const css = fs.readFileSync(path.join(UI, "../../app/globals.css"), "utf8");
  assert.match(css, /--transition-duration-quick:\s*var\(--duration-quick\)/);
  for (const dir of [UI, path.join(UI, "../shell")]) {
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".tsx"))) {
      assert.doesNotMatch(fs.readFileSync(path.join(dir, file), "utf8"), /\bduration-\d+/, `${file} : durée en dur`);
    }
  }
});

test("Toggle : ni pilule ni disque, anneau de focus du bleu lisible", () => {
  const css = fs.readFileSync(path.join(UI, "../../app/globals.css"), "utf8");
  const block = css.slice(css.indexOf(".switch {"), css.indexOf(".switch-text {"));
  assert.ok(block.length > 0, "bloc du Toggle absent de globals.css");
  assert.doesNotMatch(block, /border-radius:\s*999px/);
  assert.match(block, /input:focus-visible \+ \.switch-track \{\s*outline: 2px solid var\(--color-accent-hi\)/);
  // Au doigt, la zone tactile fait 44 px de haut ; le rail dessiné garde ses 24 px.
  assert.match(block, /@media \(pointer: coarse\) \{\s*\.switch \{\s*min-height: 2\.75rem;/);
});

test("SeverityMeter : trois barres, autant de pleines que le niveau, en encre (pas d'ambre ni de rouge)", () => {
  for (const level of [1, 2, 3] as const) {
    const html = renderToStaticMarkup(h(SeverityMeter, { level, tone: "warning" }));
    assert.equal(count(html, "<span"), 3);
    assert.equal(count(html, 'data-on="true"'), level);
    assert.doesNotMatch(html, /warning|danger/);
  }
});

test("règles de forme : aucune pilule ni déplacement au survol dans les composants du kit", () => {
  for (const file of fs.readdirSync(UI).filter((f) => f.endsWith(".tsx"))) {
    const src = fs.readFileSync(path.join(UI, file), "utf8");
    assert.doesNotMatch(src, /hover:-?(translate|scale)/, `${file} : pas de transform au survol`);
    if (file === "ImageTextArea.tsx") continue; // le bouton rond « retirer l'image » reste un disque
    assert.doesNotMatch(src, /rounded-full/, `${file} : pas de pilule`);
  }
});

// Une règle hors couche gagne sur toute classe utilitaire, quelle que soit sa spécificité. La
// couleur de bordure par défaut doit donc vivre dans @layer base : écrite hors couche, elle
// annulait border-transparent, border-line-strong, border-danger… dans toute l'app.
test("la couleur de bordure par défaut ne bat pas les classes utilitaires", () => {
  const css = fs.readFileSync(path.join(UI, "../../app/globals.css"), "utf8");
  // On retire les blocs @layer (accolades équilibrées) : il ne doit rester aucun border-color sur « * ».
  let unlayered = "";
  for (let i = 0; i < css.length; ) {
    const at = css.indexOf("@layer", i);
    if (at === -1) { unlayered += css.slice(i); break; }
    unlayered += css.slice(i, at);
    const open = css.indexOf("{", at);
    const semi = css.indexOf(";", at);
    if (open === -1 || (semi !== -1 && semi < open)) { i = semi + 1; continue; } // déclaration d'ordre, sans bloc
    let depth = 1;
    let j = open + 1;
    for (; j < css.length && depth > 0; j++) depth += css[j] === "{" ? 1 : css[j] === "}" ? -1 : 0;
    i = j;
  }
  const bare = unlayered.replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(bare, /(^|\})\s*\*\s*\{[^}]*border-color/, "« * { border-color } » hors couche");
  assert.match(css, /@layer base\s*\{[^}]*\*\s*\{\s*border-color:\s*var\(--color-line\);/, "défaut posé dans @layer base");
  // Même règle pour les titres : leur police, leur encre et leur interlettrage par défaut cèdent
  // devant font-display, text-ink-3 ou tracking-tight posés sur un h1, h2, h3 ou h4.
  assert.doesNotMatch(bare, /(^|\})\s*h[1-4]\b[^{}]*\{/, "défaut de titre (h1 à h4) hors couche");
});
