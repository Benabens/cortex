/**
 * RELANCES, page /desinscription (rendu statique, sans navigateur ni base) : elle affiche la
 * question dans la langue du mail et un formulaire POST qui porte le jeton ; l'afficher ne
 * désinscrit pas (aucune écriture possible : pas de base dans ce test).
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

process.env.AUTH_SECRET = "secret-de-test-relances";

test("confirmation : question de la catégorie, formulaire POST avec le jeton ; puis « c'est fait »", async () => {
  const { default: Page } = await import("../app/desinscription/page");
  const { unsubToken } = await import("../lib/relances/links");
  const tok = unsubToken({ userId: "u1", category: "rappel", locale: "en" })!;
  const html = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ t: tok }) }));
  assert.match(html, /Stop getting exam reminders\?/);
  assert.match(html, /<form action="\/api\/relances\/desinscription" method="post">/);
  assert.match(html, new RegExp(`name="t" value="${tok.replace(/[.]/g, "\\.")}"`));
  const done = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ t: tok, fait: "1" }) }));
  assert.match(done, /Done: no more exam reminders\./);
  assert.doesNotMatch(done, /<form/);
  const fr = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ t: unsubToken({ userId: "u1", category: "conseil", locale: "fr" })! }) }));
  assert.match(fr, /Ne plus recevoir de conseils \?/);
});
