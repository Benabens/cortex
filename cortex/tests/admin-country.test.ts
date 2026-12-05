/** PAYS D'UN VISITEUR (lib/analytics/country) : en-tête de plateforme, sinon région de la langue, jamais l'IP. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { countryFromHeaders } from "../lib/analytics/country";

const h = (o: Record<string, string>) => new Headers(o);

test("le code posé par la plateforme passe avant la langue", () => {
  assert.deepEqual(countryFromHeaders(h({ "cf-ipcountry": "ch", "accept-language": "fr-FR" })), { country: "CH", source: "platform" });
  assert.deepEqual(countryFromHeaders(h({ "x-vercel-ip-country": "IL" })), { country: "IL", source: "platform" });
});

test("codes inconnus de Cloudflare et valeurs malformées : on passe à la langue", () => {
  assert.deepEqual(countryFromHeaders(h({ "cf-ipcountry": "XX", "accept-language": "de-CH,de;q=0.9" })), { country: "CH", source: "language" });
  assert.deepEqual(countryFromHeaders(h({ "cf-ipcountry": "T1", "x-country": "<script>" })), null);
});

test("langue : première région à deux lettres ; sans région, pas de pays", () => {
  assert.deepEqual(countryFromHeaders(h({ "accept-language": "fr,en-US;q=0.8" })), { country: "US", source: "language" });
  assert.deepEqual(countryFromHeaders(h({ "accept-language": "zh-Hant-TW" })), { country: "TW", source: "language" });
  assert.equal(countryFromHeaders(h({ "accept-language": "es-419,fr" })), null);
  assert.equal(countryFromHeaders(h({})), null);
});
