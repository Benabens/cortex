/** Export CSV d'une requête de la page « Données » : lisible par Excel, aucune formule exécutée. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { resultCsv } from "../lib/admin/csv";

test("nombres tels quels, NULL vide, texte entre guillemets, formules neutralisées, même dans les en-têtes", () => {
  const csv = resultCsv(["email", "=cout"], [["a@x.test", -3.5], ['=HYPERLINK("x")', null], ['dit "oui"', 0]]);
  assert.equal(csv, '﻿"email","\'=cout"\r\n"a@x.test",-3.5\r\n"\'=HYPERLINK(""x"")",\r\n"dit ""oui""",0\r\n');
});
