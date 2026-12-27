/**
 * RELANCES, liens des mails (lib/relances/links) : redirection signée vers un chemin INTERNE
 * seulement, et désinscription signée sans connexion. Aucune base, aucun réseau.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { clickToken, internalPath, readClickToken, readUnsubToken, unsubToken } from "../lib/relances/links";

const ENV = { AUTH_SECRET: "secret-de-test-relances" };

test("chemin interne : un chemin de l'app passe, toute URL externe ou ambiguë est refusée", () => {
  assert.equal(internalPath("/cours/nouveau"), "/cours/nouveau");
  assert.equal(internalPath("/entrainement?course=c1#top"), "/entrainement?course=c1#top");
  for (const bad of [
    "https://evil.example/", "http://evil.example", "//evil.example/x", "/\\evil.example", "\\\\evil.example",
    "javascript:alert(1)", "evil.example", "", " /cours", "/%2F%2Fevil.example", "/\tevil", "mailto:x@y.z", "/cours\n//evil",
  ]) assert.equal(internalPath(bad), null, `refusé : ${JSON.stringify(bad)}`);
});

test("clic : le jeton signé rend la clé et le chemin ; altéré, d'une autre clé secrète ou vers l'extérieur = refusé", () => {
  const key = "u1|premier_cours|2027-01-04T09:00";
  const tok = clickToken({ key, path: "/cours/nouveau" }, ENV);
  assert.ok(tok);
  assert.deepEqual(readClickToken(tok!, ENV), { key, path: "/cours/nouveau" });
  assert.equal(readClickToken(tok!, { AUTH_SECRET: "autre" }), null);
  const [body, sig] = tok!.split(".");
  const forged = Buffer.from(JSON.stringify({ k: key, p: "//evil.example" })).toString("base64url");
  assert.equal(readClickToken(`${forged}.${sig}`, ENV), null);
  assert.equal(readClickToken(`${body}x.${sig}`, ENV), null);
  assert.equal(readClickToken("n'importe quoi", ENV), null);
  assert.equal(clickToken({ key, path: "https://evil.example" }, ENV), null, "on ne signe jamais une URL externe");
  assert.equal(clickToken({ key, path: "/cours" }, {}), null, "sans secret, aucun lien");
});

test("désinscription : jeton propre, qui ne vaut pas jeton de clic (et inversement)", () => {
  const tok = unsubToken({ userId: "u1", category: "conseil", locale: "en" }, ENV)!;
  assert.deepEqual(readUnsubToken(tok, ENV), { userId: "u1", category: "conseil", locale: "en" });
  assert.equal(readClickToken(tok, ENV), null);
  const click = clickToken({ key: "u1|x|y", path: "/" }, ENV)!;
  assert.equal(readUnsubToken(click, ENV), null);
  assert.equal(unsubToken({ userId: "u1", category: "service", locale: "fr" }, ENV), null, "un mail de service n'a pas de désinscription");
});
