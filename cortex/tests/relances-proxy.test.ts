/**
 * RELANCES : les quatre chemins des mails sont servis SANS session (le destinataire n'est pas
 * connecté, Resend non plus), en égalité stricte : un futur /api/relances/… (console) reste gardé.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

test("clic, désinscription (page et POST) et webhook Resend : publics ; le reste de /api/relances, non", async () => {
  const { publicPath } = await import("../proxy");
  for (const p of ["/api/relances/clic", "/api/relances/desinscription", "/api/relances/webhook", "/desinscription"]) assert.equal(publicPath(p), true, p);
  for (const p of ["/api/relances/planning", "/api/relances", "/desinscriptions", "/desinscription/x", "/api/admin/relances"]) assert.equal(publicPath(p), false, p);
});
