/**
 * Coquille M2 : la carte de navigation (components/shell/nav.ts) que lisent la barre latérale,
 * le tiroir, la barre d'onglets du téléphone et le fil d'Ariane. Les valeurs attendues sont
 * recopiées du brief et de la navigation d'avant la refonte, jamais recalculées depuis le module.
 */
import assert from "node:assert/strict";
import { createElement } from "react";
import { test } from "node:test";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { BARE_ROUTES, MOBILE_TABS, NAV, NAV_GROUPS, courseScoped, crumbFor, isActive } from "../components/shell/nav";
import { PillLink } from "../components/generation/GenerationPill";
import { NavList } from "../components/shell/NavList";
import { Sidebar } from "../components/shell/Sidebar";
import { TabBar } from "../components/shell/TabBar";
import { Topbar } from "../components/shell/Topbar";
import { MESSAGES } from "../lib/i18n/messages";
import { CourseProvider } from "../lib/ux/api";
import { renderIntl, withRouter } from "./helpers/intl";

/** Les onze pages de la navigation d'avant la refonte : aucune ne doit se perdre. */
const BEFORE = [
  "/", "/tableau-de-bord", "/recherche", "/programme", "/faiblesses", "/examens",
  "/entrainement", "/cours/dossier", "/semestre", "/sources", "/compte",
];

test("barre latérale : trois groupes dans l'ordre choisi, chaque page une seule fois", () => {
  assert.deepEqual(
    NAV_GROUPS.map((g) => [g.key, g.items.map((i) => i.href)]),
    [
      ["revise", ["/", "/programme", "/faiblesses", "/examens", "/entrainement"]],
      ["track", ["/tableau-de-bord", "/recherche", "/cours/dossier", "/semestre"]],
      ["settings", ["/sources", "/compte"]],
    ],
  );
});

test("aucune page de la navigation d'avant ne se perd, aucune n'apparaît deux fois", () => {
  const hrefs = NAV.map((i) => i.href);
  assert.deepEqual([...hrefs].sort(), [...BEFORE].sort());
  assert.equal(new Set(hrefs).size, hrefs.length);
});

test("téléphone : cinq onglets, les cinq écrans du groupe Réviser", () => {
  assert.deepEqual(
    MOBILE_TABS.map((i) => i.href),
    ["/", "/programme", "/faiblesses", "/examens", "/entrainement"],
  );
});

test("libellés de groupe en casse normale, en français et en anglais", () => {
  assert.deepEqual(
    [MESSAGES.fr.nav.groupRevise, MESSAGES.fr.nav.groupTrack, MESSAGES.fr.nav.groupSettings],
    ["Réviser", "Suivre", "Réglages"],
  );
  assert.deepEqual(
    [MESSAGES.en.nav.groupRevise, MESSAGES.en.nav.groupTrack, MESSAGES.en.nav.groupSettings],
    ["Study", "Track", "Settings"],
  );
});

test("fil d'Ariane : la page courante, sous-pages et pages hors navigation comprises", () => {
  assert.deepEqual(crumbFor("/"), { ns: "nav", key: "method" });
  assert.deepEqual(crumbFor("/examens"), { ns: "nav", key: "exams" });
  assert.deepEqual(crumbFor("/mock/42"), { ns: "nav", key: "exams" });
  assert.deepEqual(crumbFor("/compte/assistants"), { ns: "nav", key: "account" });
  assert.deepEqual(crumbFor("/sources/locale"), { ns: "nav", key: "sources" });
  assert.deepEqual(crumbFor("/cours/dossier"), { ns: "nav", key: "folder" });
  assert.deepEqual(crumbFor("/cours"), { ns: "shell", key: "manageCourses" });
  assert.deepEqual(crumbFor("/cours/nouveau"), { ns: "shell", key: "manageCourses" });
  assert.deepEqual(crumbFor("/revision"), { ns: "revisionPage", key: "title" });
  assert.deepEqual(crumbFor("/signalements"), { ns: "reportsPage", key: "title" });
  assert.deepEqual(crumbFor("/qa"), { ns: "qa", key: "title" });
  // Inconnue (404) : pas de libellé plutôt qu'un faux.
  assert.equal(crumbFor("/page-qui-n-existe-pas"), null);
  assert.equal(crumbFor(null), null);
});

/** Les routes de app/ (dossiers qui portent un page.tsx), un segment dynamique remplacé par « 1 ». */
function appRoutes(dir = join(process.cwd(), "app"), base = ""): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isFile() && e.name === "page.tsx") out.push(base || "/");
    if (e.isDirectory() && e.name !== "api") {
      out.push(...appRoutes(join(dir, e.name), `${base}/${e.name.startsWith("[") ? "1" : e.name}`));
    }
  }
  return out;
}

test("fil d'Ariane : chaque page servie dans la coquille a son libellé", () => {
  const bare = (r: string) => BARE_ROUTES.some((p) => r === p || r.startsWith(p + "/"));
  const inShell = appRoutes().filter((r) => !bare(r));
  // Garde-fou du test lui-même : la liste vient bien du dossier app/.
  for (const r of ["/", "/examens", "/mock/1", "/qa", "/compte/assistants"]) assert.ok(inShell.includes(r), r);
  assert.ok(!inShell.includes("/login") && !inShell.some((r) => r.startsWith("/admin")));
  for (const r of inShell) assert.notEqual(crumbFor(r), null, `pas de libellé pour ${r}`);
});

test("fil d'Ariane : le code du cours seulement sur les pages qui dépendent du cours ouvert", () => {
  for (const p of ["/", "/programme", "/faiblesses", "/examens", "/mock/42", "/entrainement", "/tableau-de-bord", "/recherche", "/cours/dossier", "/sources", "/sources/locale", "/revision"]) {
    assert.equal(courseScoped(p), true, p);
  }
  for (const p of ["/cours", "/cours/nouveau", "/compte", "/compte/assistants", "/semestre", "/signalements", "/qa"]) {
    assert.equal(courseScoped(p), false, p);
  }
});

test("page active : exacte pour l'accueil, par préfixe ailleurs, sans planter hors route", () => {
  assert.equal(isActive("/", "/"), true);
  assert.equal(isActive("/examens", "/"), false);
  assert.equal(isActive("/compte/assistants", "/compte"), true);
  assert.equal(isActive("/cours", "/cours/dossier"), false);
  assert.equal(isActive("/coursx", "/cours"), false);
  // Un sujet ouvert (/mock/…) fait partie des Examens, dans la barre latérale comme dans les onglets.
  assert.equal(isActive("/mock/42", "/examens"), true);
  assert.equal(isActive("/mockup", "/examens"), false);
  assert.deepEqual(NAV.filter((i) => isActive("/mock/42", i.href)).map((i) => i.href), ["/examens"]);
  assert.equal(isActive(null, "/"), false);
});

const links = (html: string) => [...html.matchAll(/<a [^>]*href="([^"]+)"/g)].map((m) => m[1]);

test("liste de navigation : les trois groupes titrés et les onze liens, dans les deux langues", () => {
  const fr = renderIntl(createElement(NavList), "fr");
  const en = renderIntl(createElement(NavList), "en");
  assert.deepEqual(links(fr), ["/", "/programme", "/faiblesses", "/examens", "/entrainement", "/tableau-de-bord", "/recherche", "/cours/dossier", "/semestre", "/sources", "/compte"]);
  for (const label of ["Réviser", "Suivre", "Réglages", "Méthode", "Tableau de bord", "Compte"]) assert.ok(fr.includes(label), label);
  for (const label of ["Study", "Track", "Settings", "Method", "Dashboard", "Account"]) assert.ok(en.includes(label), label);
  // Un titre de groupe étiquette sa liste : le lecteur d'écran annonce « Réviser, liste, 5 éléments ».
  const labelled = [...fr.matchAll(/<ul [^>]*aria-labelledby="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(labelled).size, 3);
  for (const id of labelled) assert.ok(fr.includes(`id="${id}"`), id);
});

test("barre d'onglets du téléphone : une navigation nommée, cinq liens", () => {
  const fr = renderIntl(createElement(TabBar), "fr");
  assert.match(fr, /<nav [^>]*aria-label="Écrans de révision"/);
  assert.deepEqual(links(fr), ["/", "/programme", "/faiblesses", "/examens", "/entrainement"]);
  assert.match(renderIntl(createElement(TabBar), "en"), /<nav [^>]*aria-label="Study screens"/);
});

test("téléphone : la barre du haut offre 44 px de zone tactile à chaque commande", () => {
  // Rendu statique : le fournisseur de cours ne charge rien (aucun effet ne tourne).
  const html = renderIntl(withRouter(createElement(CourseProvider, null, createElement(Topbar, { onOpenMenu: () => {} }))), "fr");
  const controls = [...html.matchAll(/<(a|button) [^>]*class="([^"]*)"/g)].map((m) => m[2]);
  // Symbole (accueil), thème, menu. La pastille de génération n'existe qu'avec un job en cours.
  assert.equal(controls.length, 3);
  for (const cls of controls) assert.match(cls, /(^| )size-11( |$)/, cls);
});

/** Un examen écrit de CS-202 pendant que l'on regarde un autre cours, et une seconde génération. */
const RUNNING = {
  href: "/examens?course=cs-202", course: "CS-202 Computer Systems", tag: "CS-202",
  step: "Rédaction des questions", progress: 45, more: "+1", eta: "Encore 6 à 19 min",
};
/** Le texte d'un rendu, sans les balises : ce qu'un lecteur d'écran enchaîne. */
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
/** Ce qui se voit : sans les textes réservés aux lecteurs d'écran. */
const seen = (html: string) => text(html.replace(/<span class="sr-only">[^<]*<\/span>/g, ""));

test("pastille du téléphone : le code du cours quand le job est d'un autre cours, 44 px au doigt", () => {
  const html = renderIntl(createElement(PillLink, { ...RUNNING, placement: "topbar" }), "fr");
  assert.match(seen(html), /CS-202.*45 %/);
  const link = html.match(/<a [^>]*class="([^"]*)"/)![1];
  assert.match(link, /(^| )h-11( |$)/);
  assert.match(link, /(^| )min-w-11( |$)/);
  // Le pourcentage suit la langue de l'interface.
  assert.match(seen(renderIntl(createElement(PillLink, { ...RUNNING, placement: "topbar" }), "en")), /CS-202.*45%/);
  // Même cours que celui affiché : pas de code, le fil d'Ariane le dit déjà.
  assert.doesNotMatch(seen(renderIntl(createElement(PillLink, { ...RUNNING, tag: null, placement: "topbar" }), "fr")), /CS-202/);
});

test("pastille : son nom accessible dit l'étape, le cours, l'action et tout ce qui se lit à l'écran", () => {
  for (const placement of ["topbar", "sidebar"] as const) {
    const html = renderIntl(createElement(PillLink, { ...RUNNING, placement }), "fr");
    // Pas d'aria-label : il remplacerait le texte visible (code du cours, pourcentage, temps restant).
    assert.doesNotMatch(html.match(/<a [^>]*>/)![0], /aria-label/);
    const name = text(html.replace(/<span[^>]*aria-hidden="true"[^>]*>[^<]*<\/span>/g, ""));
    for (const part of ["Rédaction des questions, CS-202 Computer Systems. Ouvrir le suivi.", "CS-202", "45 %", "+1"]) {
      assert.ok(name.includes(part), `${placement} : ${part} absent de « ${name} »`);
    }
    // L'étape ne se lit pas deux fois.
    assert.equal(name.split("Rédaction des questions").length, 2, name);
  }
  assert.match(text(renderIntl(createElement(PillLink, { ...RUNNING, placement: "sidebar" }), "fr")), /Encore 6 à 19 min/);
});

test("barre latérale : un repère nommé, distinct des colonnes latérales des pages", () => {
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  const bar = createElement(CourseProvider, null, createElement(Sidebar));
  const html = renderIntl(createElement(AppRouterContext.Provider, { value: router as never }, bar), "fr");
  assert.match(html, /^<aside [^>]*aria-label="Navigation"/);
});
