/**
 * Coupe d'un polycopié en chapitres (lib/program-supports splitChapters) quand il commence par une
 * TABLE DES MATIÈRES : « Chapitre 1 … Chapitre 7 » une ligne chacun, puis le corps qui repart à
 * « Chapitre 1 ». Avant : la coupe se faisait sur la table (chapitres 1 à 6 de 30 caractères,
 * « Chapitre 7 » = tout le polycopié), donc [P7] était cité par toutes les notions et les sections
 * calculées sur le mauvais chapitre. Module pur : aucune base, aucun modèle.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { chapterSections, readSupports, splitChapters, uncoveredSupports } from "../lib/program-supports";

const TITLES = ["Courbes", "Champs de vecteurs", "Surfaces", "Théorèmes intégraux", "Séries de Fourier", "Transformée de Fourier", "Équations aux dérivées partielles"];
const filler = (n: number, tag: string) => `${tag} : texte de cours sur le thème. `.repeat(Math.ceil(n / 40)).slice(0, n);
const toc = (count: number, head = (k: number) => `Chapitre ${k}`) =>
  Array.from({ length: count }, (_, k) => `${head(k + 1)} ${TITLES[k]} ........ ${3 + 10 * k}`).join("\n");
const body = (count: number, head = (k: number) => `Chapitre ${k}`) =>
  Array.from({ length: count }, (_, k) => `${head(k + 1)} : ${TITLES[k]}\n${filler(2000, `corps ${k + 1}`)}`).join("\n");

test("table des matières puis corps : sept chapitres réels, titres pris du corps, la table va avec l'avant-propos dans le premier", () => {
  const poly = `Analyse — polycopié\nTable des matières\n${toc(7)}\nAvant-propos\n${filler(300, "préface")}\n${body(7)}`;
  const ch = splitChapters(poly);
  assert.equal(ch.length, 7);
  ch.forEach((c, k) => {
    assert.equal(c.title, `Chapitre ${k + 1} : ${TITLES[k]}`, "titre de l'en-tête du corps");
    assert.ok(c.text.includes(`corps ${k + 1} :`), `chapitre ${k + 1} porte son corps`);
    assert.ok(c.text.length > 1500, `chapitre ${k + 1} : ${c.text.length} caractères`);
  });
  assert.ok(ch[0].text.startsWith("Analyse — polycopié") && ch[0].text.includes("........"), "la table des matières est dans le premier chapitre");
  assert.ok(ch.slice(1).every((c) => !c.text.includes("........")), "aucun autre chapitre ne porte la table");
  assert.ok(ch.every((c) => (c.text.match(/corps \d :/g) ?? []).every((m) => m === `corps ${ch.indexOf(c) + 1} :`)), "aucun chapitre ne contient le corps d'un autre");
});

test("table des matières partielle (1 à 3) puis corps 1 à 7 : sept chapitres", () => {
  const ch = splitChapters(`${toc(3)}\n${body(7)}`);
  assert.equal(ch.length, 7);
  assert.ok(ch[6].text.includes("corps 7 :") && !ch[6].text.includes("corps 6 :"));
  assert.equal(ch[2].title, `Chapitre 3 : ${TITLES[2]}`);
});

test("table des matières en chiffres romains puis corps", () => {
  const roman = (k: number) => ["", "I", "II", "III", "IV", "V", "VI", "VII"][k];
  const ch = splitChapters(`${toc(7, (k) => `Chapitre ${roman(k)}`)}\n${body(7, (k) => `Chapitre ${roman(k)}`)}`);
  assert.equal(ch.length, 7);
  assert.equal(ch[3].title, `Chapitre IV : ${TITLES[3]}`);
  assert.ok(ch[6].text.includes("corps 7 :") && !ch[6].text.includes("corps 6 :"));
});

test("sans table des matières, « voir le chapitre 2 » et pied de page répété : comme avant, rien de plus", () => {
  const plain = splitChapters(body(7));
  assert.equal(plain.length, 7);
  const noisy = body(7).split("\n").flatMap((l, i) => (i % 3 === 0 && i > 0 ? [l, "Voir le chapitre 2 pour les rappels.", "Chapitre 1"] : [l])).join("\n");
  const ch = splitChapters(noisy);
  assert.equal(ch.length, 7, "ni la mention ni le pied de page « Chapitre 1 » ne coupent");
  assert.equal(ch[0].title, `Chapitre 1 : ${TITLES[0]}`);
  assert.ok(ch[6].text.includes("corps 7 :"));
  assert.deepEqual(splitChapters(`Chapitre 1 : seul\n${filler(500, "x")}`), [], "un seul chapitre : []");
  assert.deepEqual(splitChapters(`${toc(1)}\n${body(1)}`), [], "une table d'un chapitre puis un corps d'un chapitre : []");
});

test("[P7] n'est plus cité par tous : avec la bonne coupe, un chapitre non cité est signalé, et ses sections viennent du bon chapitre", () => {
  const sec = (k: number) => `${k}.1 Définitions\n${filler(300, `déf ${k}`)}\n${k}.2 Théorèmes\n${filler(300, `thm ${k}`)}`;
  const tocWith = Array.from({ length: 7 }, (_, k) => `Chapitre ${k + 1} ${TITLES[k]} ..... ${k + 3}\n${k + 1}.1 Définitions ..... ${k + 3}\n${k + 1}.2 Théorèmes ..... ${k + 4}`).join("\n");
  const bodyWith = Array.from({ length: 7 }, (_, k) => `Chapitre ${k + 1} : ${TITLES[k]}\n${sec(k + 1)}`).join("\n");
  const poly = `Table des matières\n${tocWith}\n${bodyWith}`;
  const docs = [{ sid: 1, title: "Polycopié", text: poly, solution: false }];
  const { shown } = readSupports(docs, "chapter", 6000);
  assert.deepEqual(shown.filter((s) => s.kind === "chapter").map((s) => s.mark), ["P1", "P2", "P3", "P4", "P5", "P6", "P7"]);
  const chapters = splitChapters(poly);
  assert.ok(chapters[2].text.includes("déf 3 :") && !chapters[2].text.includes("déf 4 :"), "le chapitre 3 porte son corps, pas la ligne de la table");
  assert.deepEqual(chapterSections(chapters[6].text), ["7.1 Définitions", "7.2 Théorèmes"], "sections du chapitre 7 (en-têtes du corps)");
  assert.ok(shown.some((s) => s.mark === "P7.2"), "sections du chapitre 7 montrées");
  const cited = shown.filter((s) => s.kind === "chapter" && s.mark !== "P7").map((s) => s.key);
  const un = uncoveredSupports(shown, cited);
  assert.ok(un.some((u) => u.title.includes("Équations aux dérivées partielles") || u.title.includes("Chapitre 7")), "le chapitre 7 non cité est signalé");
});
