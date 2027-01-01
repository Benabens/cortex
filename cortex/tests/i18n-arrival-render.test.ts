/** Rendus anglais des principaux composants du parcours d’arrivée. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement, type ReactElement } from "react";
import { LoginCard } from "../app/login/LoginCard";
import { CourseForm } from "../components/cours/CourseForm";
import { ImportPanel } from "../components/sources/ImportPanel";
import { legalEnglishLinks } from "../lib/legal";
import { CourseProvider } from "../lib/ux/api";
import { renderIntl, withRouter } from "./helpers/intl";

function withCourse(child: ReactElement): ReactElement {
  return createElement(CourseProvider, null, child);
}

const french = /\b(Connexion|Révise|conditions|Mentions|Créer|matière|Établissement|Annuler|Importer|Annales|Glisse|Préparer|Fichiers)\b/i;

test("LoginCard se rend entièrement en anglais", () => {
  const html = renderIntl(withRouter(createElement(LoginCard, {
    error: "AccessDenied", callbackUrl: "/", google: true, email: true, e2eTest: false,
    review: false, landing: "https://example.test", english: legalEnglishLinks("https://example.test"), contact: "hello@example.test",
  })), "en");
  assert.match(html, /Sign in to Cortex/);
  assert.match(html, /Continue with Google/);
  assert.doesNotMatch(html.replace(/<[^>]+>/g, " "), french);
});

test("CourseForm se rend entièrement en anglais", () => {
  const html = renderIntl(withRouter(withCourse(createElement(CourseForm))), "en");
  assert.match(html, /Create course/);
  assert.match(html, /Exam format/);
  assert.doesNotMatch(html, french);
});

test("ImportPanel se rend entièrement en anglais", () => {
  const html = renderIntl(withRouter(withCourse(createElement(ImportPanel, { onChanged() {} }))), "en");
  assert.match(html, /Import/);
  assert.match(html, /Prepare course/);
  assert.doesNotMatch(html, french);
});

test("LoginCard : en anglais, les liens légaux mènent à leur traduction ; en français, aux documents qui font foi", () => {
  const props = {
    error: null, callbackUrl: "/", google: true, email: false, e2eTest: false, review: false,
    legal: { terms: "https://example.test/terms", privacy: "https://example.test/privacy", notice: "https://example.test/mentions-legales" },
    landing: "https://example.test", english: legalEnglishLinks("https://example.test"), contact: "hello@example.test",
  };
  const en = renderIntl(withRouter(createElement(LoginCard, props)), "en");
  const fr = renderIntl(withRouter(createElement(LoginCard, props)), "fr");
  for (const [doc, text] of [["terms-en", "terms"], ["privacy-en", "privacy policy"], ["legal-notice-en", "Legal notice"]]) {
    assert.match(en, new RegExp(`<a href="https://example\\.test/${doc}"[^>]*>${text}</a>`), text);
  }
  assert.doesNotMatch(en, /href="https:\/\/example\.test\/(terms|privacy|mentions-legales)"/);
  assert.match(fr, /href="https:\/\/example\.test\/terms"/);
  assert.doesNotMatch(fr, /(terms|privacy|legal-notice)-en/);
});
