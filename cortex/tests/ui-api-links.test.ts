/**
 * Un lien vers une route d'API (export du compte, facture) n'est pas une page. Rendu par
 * <Link>, Next le précharge dès qu'il approche de l'écran, puis refait une requête de
 * navigation au clic : l'export du compte partait ainsi sans clic (réponse en flux jamais
 * lue, donc jamais terminée, et un export du jour compté). Ces liens sont des <a> simples :
 * une seule requête, au clic. <Button href> choisit lui-même la bonne balise.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createElement as h } from "react";
import { test } from "node:test";
import Link from "next/link";
import { Button } from "../components/ui/Button";
import { renderIntl } from "./helpers/intl";

const screens = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) return screens(file);
    return entry.name.endsWith(".tsx") ? [file] : [];
  });

// La balise ouvrante d'un <Link>, jusqu'à un href qui commence par /api/.
const prefetchedApiLink = /<Link\b[^<]{0,600}?\bhref=(?:"|\{"|\{`)\/api\//;

test("<Button href> : une route d'API est un <a> simple, une page passe par <Link>", () => {
  const tag = (href: string) => Button({ href, children: "Exporter" }).type;
  for (const href of ["/api/notes/export", "/api/notes/export?course=cs-202", "/api/billing/invoices/12"]) assert.equal(tag(href), "a", href);
  for (const href of ["/examens", "/cours/dossier?course=cs-202", "/apiculture", "/"]) assert.equal(tag(href), Link, href);
  // Même habillage dans les deux cas, et les attributs du lien passent (téléchargement).
  const api = renderIntl(h(Button, { href: "/api/notes/export", download: true, children: "Exporter" }));
  const page = renderIntl(h(Button, { href: "/examens", children: "Exporter" }));
  assert.match(api, /^<a [^>]*href="\/api\/notes\/export"/);
  assert.match(api, /^<a [^>]*download/);
  assert.equal(api.match(/class="([^"]*)"/)?.[1], page.match(/class="([^"]*)"/)?.[1]);
});

test("aucun <Link> vers une route d'API : un <a> simple, jamais préchargé", () => {
  const offenders = [...screens("app"), ...screens("components")]
    .filter((file) => prefetchedApiLink.test(fs.readFileSync(file, "utf8").replace(/\s+/g, " ")));
  assert.deepEqual(offenders, []);
});

test("l'export du compte reste un lien direct vers /api/account/export", () => {
  const src = fs.readFileSync("app/compte/ExportData.tsx", "utf8").replace(/\s+/g, " ");
  assert.match(src, /<a\b[^>]*\bhref="\/api\/account\/export"/);
});
