import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { chapterRecall, checkScore, lowerEffort, shuffledOrder, summarizeCopies, variantsFor, verdictScore } from "../lib/bench/sites";

// Banc par site (chantier modeles-56, 28/12/2026) : la même requête capturée part sur chaque
// variante (modèle × effort) ; les copies sont jugées dans un ordre tiré au sort et noté.

describe("variantes d'un site", () => {
  it("site Opus : 5.5 et 5.6 au même effort, 5.6 un cran plus bas", () => {
    const v = variantsFor("qcm", "medium");
    assert.deepEqual(v.map((x) => [x.model, x.effort]), [
      ["claude-opus-5-5", "medium"],
      ["claude-opus-5-6", "medium"],
      ["claude-opus-5-6", "low"],
    ]);
  });

  it("drill et correction : en plus, Sonnet 5.6 à la place d'Opus, au même effort", () => {
    for (const site of ["drill", "check"] as const) {
      const v = variantsFor(site, "high");
      assert.deepEqual(v.map((x) => [x.model, x.effort]), [
        ["claude-opus-5-5", "high"],
        ["claude-opus-5-6", "high"],
        ["claude-opus-5-6", "medium"],
        ["claude-sonnet-5-6", "high"],
      ]);
    }
  });

  it("extraction (déjà sur Sonnet) : Sonnet 5.5 contre Sonnet 5.6, même effort", () => {
    assert.deepEqual(variantsFor("plan", "low").map((x) => [x.model, x.effort]), [
      ["claude-sonnet-5-5", "low"],
      ["claude-sonnet-5-6", "low"],
    ]);
  });

  it("un site déjà à low n'a pas de variante plus basse", () => {
    assert.deepEqual(variantsFor("exam", "low").map((x) => x.model), ["claude-opus-5-5", "claude-opus-5-6"]);
  });

  it("chaque variante a un identifiant stable et distinct", () => {
    const ids = variantsFor("drill", "high").map((x) => x.id);
    assert.deepEqual(ids, ["opus-5-5@high", "opus-5-6@high", "opus-5-6@medium", "sonnet-5-6@high"]);
  });

  it("cran inférieur", () => {
    assert.equal(lowerEffort("high"), "medium");
    assert.equal(lowerEffort("medium"), "low");
    assert.equal(lowerEffort("low"), null);
  });
});

describe("ordre de jugement tiré au sort", () => {
  it("permutation complète, reproductible à graine égale", () => {
    const ids = ["a", "b", "c", "d", "e", "f", "g"];
    const o1 = shuffledOrder(ids, 42);
    assert.deepEqual([...o1].sort(), ids);
    assert.deepEqual(shuffledOrder(ids, 42), o1);
  });

  it("une autre graine donne un autre ordre", () => {
    const ids = Array.from({ length: 12 }, (_, i) => `c${i}`);
    assert.notDeepEqual(shuffledOrder(ids, 1), shuffledOrder(ids, 2));
  });
});

describe("scores", () => {
  it("verdicts du juge : clés justes, fausses, hors cours, explications incohérentes", () => {
    const s = verdictScore({
      items: [
        { key: "right", explanation: "consistent", offCourse: false },
        { key: "wrong", explanation: "inconsistent", offCourse: false },
        { key: "unsure", explanation: "consistent", offCourse: true },
        { key: "na", explanation: "na", offCourse: false },
      ],
    });
    assert.deepEqual(s, { items: 4, right: 1, wrong: 1, unsure: 1, offCourse: 1, inconsistent: 1 });
  });

  it("correction : verdict du modèle contre la vérité connue", () => {
    assert.equal(checkScore("wrong", "wrong"), 1);
    assert.equal(checkScore("correct", "correct"), 1);
    assert.equal(checkScore("partial", "wrong"), 0.5);
    assert.equal(checkScore("correct", "wrong"), 0);
    assert.equal(checkScore(undefined, "wrong"), 0);
  });

  it("extraction : part des chapitres attendus retrouvés (titres normalisés, accents et casse ignorés)", () => {
    const truth = ["Mémoire cache", "Pipeline du processeur", "Mémoire virtuelle", "Entrées-sorties"];
    const got = ["1. La mémoire CACHE", "Le pipeline du processeur", "Réseaux"];
    assert.equal(chapterRecall(truth, got), 0.5);
    assert.equal(chapterRecall([], got), 0);
  });

  it("extraction : l'étiquette « Chapitre N : » du titre attendu ne compte pas, et chaque chapitre se lit à sa place", () => {
    const truth = ["Chapitre 1 : Régimes de Dralhuneklor", "Chapitre 2 : Régimes de Dralhuneklor", "Chapter 3: Limits of Dralhuneklor"];
    assert.equal(chapterRecall(truth, ["Régimes de Dralhuneklor", "Régimes de Dralhuneklor", "Limits of Dralhuneklor"]), 1);
    // Même liste dans le désordre : un titre juste à la mauvaise place ne compte pas.
    assert.equal(chapterRecall(["Mémoire cache", "Pipeline"], ["Pipeline", "Mémoire cache"]), 0);
  });
});

describe("résumé par site et variante", () => {
  it("additionne tokens, coût et durée, compte les erreurs et moyenne la qualité", () => {
    const rows = summarizeCopies([
      { site: "drill", variant: "opus-5-6@high", ok: true, quality: 1, tokensIn: 100, tokensOut: 50, costUsd: 0.5, ms: 1000 },
      { site: "drill", variant: "opus-5-6@high", ok: true, quality: 0.5, tokensIn: 300, tokensOut: 150, costUsd: 1.5, ms: 3000 },
      { site: "drill", variant: "opus-5-6@high", ok: false, quality: 0, tokensIn: 0, tokensOut: 0, costUsd: 0, ms: 500 },
      { site: "qcm", variant: "opus-5-5@medium", ok: true, quality: 0.8, tokensIn: 10, tokensOut: 5, costUsd: 0.1, ms: 10 },
    ]);
    assert.deepEqual(rows, [
      { site: "drill", variant: "opus-5-6@high", copies: 3, errors: 1, quality: 0.5, tokensIn: 400, tokensOut: 200, costUsd: 2, ms: 4500 },
      { site: "qcm", variant: "opus-5-5@medium", copies: 1, errors: 0, quality: 0.8, tokensIn: 10, tokensOut: 5, costUsd: 0.1, ms: 10 },
    ]);
  });
});
