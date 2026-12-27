/**
 * RELANCES, textes des 9 mails (lib/relances/mails) : FR + EN portés du prototype validé par Ben,
 * versionnés, sans prix ni lien vers les tarifs dans un conseil ou un rappel. Module pur.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { mailVersion, renderMail, type MailInput } from "../lib/relances/mails";
import { RULE_ORDER, RULES } from "../lib/relances/rules";
import type { RuleId } from "../lib/relances/types";

const D = 24 * 3_600_000;
const NOW = Date.UTC(2027, 0, 4, 9, 0);

function input(rule: RuleId, locale: "fr" | "en", over: Partial<MailInput> = {}): MailInput {
  return {
    rule, locale, firstName: "Léa", now: NOW, timezone: null,
    course: "CS-202", courseId: "c1",
    exams: [{ course: "CS-202", courseId: "c1", at: NOW + 7 * D }, { course: "MATH-203", courseId: "c2", at: NOW + 9 * D }],
    link: (path) => `https://app.test/api/relances/clic?to=${encodeURIComponent(path)}`,
    unsubscribeUrl: RULES[rule].category === "service" ? null : "https://app.test/desinscription?t=abc",
    ...over,
  };
}

const PRICE = /€|\$|CHF|\bprix\b|\bprice|tarif|pricing|cr[ée]dit|\bpay|paiement|achat|acheter|abonnement|offre|\boffer/i;
const PRICE_PATHS = /compte(%23|#)credits|tarif|pricing|prix|checkout|billing/i;

test("les 9 mails existent en FR et en EN, sans variable oubliée, sans tiret cadratin, avec leur version", () => {
  for (const rule of RULE_ORDER) {
    for (const locale of ["fr", "en"] as const) {
      const m = renderMail(input(rule, locale));
      const all = `${m.subject}\n${m.text}\n${m.html}`;
      assert.ok(m.subject.length > 3 && m.text.length > 40, `${rule}/${locale} : vide`);
      assert.doesNotMatch(all, /\{\{|\}\}|\[\[|\]\]/, `${rule}/${locale} : variable ou bouton non rempli`);
      assert.doesNotMatch(all, /—/, `${rule}/${locale} : tiret cadratin`);
      assert.match(m.text, /https:\/\/app\.test\/api\/relances\/clic/, `${rule}/${locale} : un bouton au moins`);
      assert.equal(m.version, mailVersion(rule, locale));
      assert.match(m.version, new RegExp(`^${rule}/${locale}/v\\d+$`));
      assert.match(m.html, /^<!doctype html>/);
    }
  }
});

test("prénom, cours, échéance : remplis ; sans prénom, la salutation reste correcte", () => {
  const fr = renderMail(input("examen_proche", "fr"));
  assert.equal(fr.subject, "CS-202 dans 7 jours");
  assert.match(fr.text, /^Salut Léa,/);
  assert.match(fr.text, /CS-202, 11 janvier/);
  assert.match(fr.text, /MATH-203, 13 janvier/);
  const en = renderMail(input("examen_proche", "en", { firstName: null }));
  assert.equal(en.subject, "CS-202 in 7 days");
  assert.match(en.text, /^Hi,\n/);
  assert.match(en.text, /CS-202, 11 January/);
  const one = renderMail(input("examen_proche", "fr", { exams: [{ course: "CS-202", at: NOW + 1 * D }] }));
  assert.equal(one.subject, "CS-202 dans 1 jour");
  const html = renderMail(input("premier_cours", "fr", { firstName: "<b>x</b>" })).html;
  assert.doesNotMatch(html, /<b>x<\/b>/, "le prénom est échappé dans le HTML");
});

test("points faibles inconnus : la phrase qui les cite disparaît, le reste tient", () => {
  const withWeak = renderMail(input("sept_jours", "fr", { weak: ["Pagination", "Mémoire virtuelle"] }));
  assert.match(withWeak.text, /ton point le plus faible en CS-202 : Pagination\./);
  const without = renderMail(input("sept_jours", "fr"));
  assert.match(without.text, /voici un exercice en CS-202\./);
  const exam = renderMail(input("examen_proche", "en"));
  assert.doesNotMatch(exam.text, /weak points/);
});

test("aucun prix ni lien vers les tarifs dans un conseil ou un rappel", () => {
  const seen: string[] = [];
  for (const rule of RULE_ORDER.filter((r) => RULES[r].category === "conseil" || RULES[r].category === "rappel")) {
    for (const locale of ["fr", "en"] as const) {
      const paths: string[] = [];
      const m = renderMail(input(rule, locale, { link: (p) => { paths.push(p); return `https://app.test/r?to=${encodeURIComponent(p)}`; } }));
      assert.doesNotMatch(`${m.subject}\n${m.text}\n${m.html}`, PRICE, `${rule}/${locale} parle d'argent`);
      for (const p of paths) assert.doesNotMatch(p, PRICE_PATHS, `${rule}/${locale} mène aux tarifs : ${p}`);
      seen.push(rule);
    }
  }
  assert.equal(new Set(seen).size, 6, "les 5 conseils et le rappel sont tous vérifiés");
  // Contrôle du contrôle : une offre, elle, peut mener à l'achat.
  const paths: string[] = [];
  renderMail(input("credits_bas", "fr", { link: (p) => { paths.push(p); return p; } }));
  assert.ok(paths.some((p) => PRICE_PATHS.test(p)));
});

test("chaque bouton mène à un chemin interne ; le pied dit comment se désinscrire, sauf pour le service", () => {
  for (const rule of RULE_ORDER) {
    const paths: string[] = [];
    const m = renderMail(input(rule, "fr", { link: (p) => { paths.push(p); return `https://app.test/r?to=${encodeURIComponent(p)}`; } }));
    assert.ok(paths.length >= 1);
    for (const p of paths) assert.match(p, /^\/[a-z]/, `${rule} : ${p}`);
    if (RULES[rule].category === "service") assert.doesNotMatch(m.text, /desinscription/);
    else assert.match(m.text, /https:\/\/app\.test\/desinscription\?t=abc/);
  }
  const quit: string[] = [];
  renderMail(input("pro_resilie", "en", { link: (p) => { quit.push(p); return p; } }));
  assert.equal(quit.length, 4, "quatre réponses en un clic");
  assert.equal(new Set(quit).size, 4);
});
