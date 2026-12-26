/** Carte « cortex push » de la page Compte : jeton montré une fois avec les commandes, liste, états, fr et en. */
import assert from "node:assert/strict";
import { createElement } from "react";
import { test } from "node:test";
import { PushTokensView, type PushTokensProps } from "../app/compte/PushTokens";
import { looksFrench } from "./helpers/i18n-scan";
import { renderIntl } from "./helpers/intl";

const mac = { id: "ptk_1", name: "Mac portable", createdAt: "2026-12-21 10:00:00", lastUsedAt: null, expiresAt: "2027-12-21 10:00:00", expired: false };
const old = { id: "ptk_2", name: "Ancien Mac", createdAt: "2025-12-01 10:00:00", lastUsedAt: "2026-02-03 10:00:00", expiresAt: "2026-12-01 10:00:00", expired: true };
const install = "curl -fsS https://cortex.example.test/cli/cortex";
const base: PushTokensProps = { install, tokens: [], created: null, error: null, busy: null, onCreate: () => {}, onRevoke: () => {}, onDismiss: () => {} };
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&[^;]+;/g, " ").replace(/\s+/g, " ");
const render = (p: Partial<PushTokensProps>, locale: "fr" | "en" = "fr") => renderIntl(createElement(PushTokensView, { ...base, ...p }), locale);

test("avant toute création : un champ de nom étiqueté, un bouton, aucun jeton affiché", () => {
  const html = render({});
  assert.match(html, /<label[^>]*for="push-name"/);
  assert.match(html, /<input[^>]*id="push-name"/);
  assert.match(text(html), /Créer un jeton/);
  assert.match(text(html), /Aucun jeton/);
  assert.doesNotMatch(html, /cx_push_/);
});

test("à la création : le jeton entier, l'avertissement « une seule fois », puis installer, se connecter, envoyer, dans cet ordre", () => {
  const html = render({ tokens: [mac], created: { ...mac, token: "cx_push_exemple" } });
  assert.match(html, /cx_push_exemple/);
  assert.match(text(html), /ne sera plus affiché/);
  const steps = [html.indexOf(install), html.indexOf("cortex login"), html.indexOf('id="push-send"')];
  assert.ok(steps[0] > 0 && steps[0] < steps[1] && steps[1] < steps[2], steps.join(" "));
  assert.match(text(html), /Node 20/);
  assert.doesNotMatch(html, /<details/, "les étapes sont montrées, pas repliées");
});

test("plus tard, les mêmes étapes restent à portée, repliées ; sans adresse publique, pas de ligne d'installation fausse", () => {
  const html = render({ tokens: [mac] });
  assert.match(html, /<details[\s\S]*Installer et utiliser la commande[\s\S]*cli\/cortex[\s\S]*cortex login[\s\S]*<\/details>/);
  assert.doesNotMatch(render({ install: null, tokens: [mac] }), /curl|cli\/cortex/);
});

test("la liste dit création, dernière utilisation et expiration ; un jeton expiré est nommé comme tel", () => {
  const t = text(render({ tokens: [mac, old] }));
  assert.match(t, /Mac portable .*créé le 21 décembre 2026.*jamais utilisé.*expire le 21 décembre 2027/);
  assert.match(t, /Ancien Mac .*utilisé le 3 février 2026.*expiré le 1 ?(er)? décembre 2026/);
  assert.match(render({ tokens: [mac] }), /aria-label="Révoquer le jeton Mac portable"/);
});

test("en anglais, rien de français ; une erreur est annoncée", () => {
  const html = render({ tokens: [mac, old].map((x, i) => ({ ...x, name: `Laptop ${i}` })), created: { ...mac, name: "Laptop", token: "cx_push_x" }, error: "Oops" }, "en");
  assert.equal(looksFrench(text(html)), false, text(html));
  assert.match(html, /role="alert"[^>]*>Oops/);
});
