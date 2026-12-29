/**
 * Billing — tests hermétiques, sans réseau ni LLM :
 *  - mapping économe : « opus » → Sonnet sur le provider anthropic sauf opt-in ;
 *  - estimation de coût par modèle (tarifs publics corrigés 09/2026, Sonnet 2/10) ;
 *  - recordUsage n'écrit pas pour claude-code (dev €0) et écrit pour anthropic ;
 *  - kill-switch SPEND_CAP_USD : coupe au plafond du mois (code SPEND_CAP), jamais claude-code.
 *
 * Le store auth (llm_usage) est relogé dans un dossier jetable via CORTEX_DATA_DIR.
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-billing-"));
process.env.CORTEX_DATA_DIR = tmp; // AVANT tout import des modules db/lib (DATA figé au chargement)

// Imports DYNAMIQUES dans before() : lib/courses fige dataRoot() au chargement
// du module — un import statique serait hoisté au-dessus de l'env ci-dessus.
let mapModel: typeof import("../lib/llm/config").mapModel;
let billing: typeof import("../lib/billing/usage");
let authAll: typeof import("../db/auth-store").authAll;

before(async () => {
  delete process.env.LLM_ALLOW_OPUS;
  delete process.env.LLM_MODEL_OPUS;
  delete process.env.SPEND_CAP_USD;
  // Ces tests franchissent le plafond : sans clé Resend, aucune alerte ne peut partir pour de vrai.
  delete process.env.RESEND_API_KEY;
  ({ mapModel } = await import("../lib/llm/config"));
  billing = await import("../lib/billing/usage");
  ({ authAll } = await import("../db/auth-store"));
});

after(() => {
  delete process.env.CORTEX_DATA_DIR;
  delete process.env.SPEND_CAP_USD;
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("mapping économe : opus → Sonnet 5 par défaut sur anthropic ; Opus si LLM_ALLOW_OPUS=1 ; claude-code intact", () => {
  assert.equal(mapModel("opus", "anthropic"), "claude-sonnet-5-6");
  process.env.LLM_ALLOW_OPUS = "1";
  assert.equal(mapModel("opus", "anthropic"), "claude-opus-5-6");
  delete process.env.LLM_ALLOW_OPUS;
  // LLM_MODEL_OPUS explicite prime toujours (mapping choisi par l'opérateur)
  process.env.LLM_MODEL_OPUS = "claude-haiku-5-5";
  assert.equal(mapModel("opus", "anthropic"), "claude-haiku-5-5");
  delete process.env.LLM_MODEL_OPUS;
  // dev €0 : passthrough historique du CLI
  assert.equal(mapModel("opus", "claude-code"), "opus");
  assert.equal(mapModel("sonnet", "anthropic"), "claude-sonnet-5-6");
  assert.equal(mapModel("haiku", "anthropic"), "claude-haiku-5-5");
});

test("estimateCostUsd : tarifs par préfixe, inconnu → tarif le plus cher de la grille", () => {
  // sonnet 5.5 : 2 $/MTok in + 10 $/MTok out
  assert.ok(Math.abs(billing.estimateCostUsd("claude-sonnet-5-5", 1_000_000, 1_000_000) - 12) < 1e-9);
  // opus (lignes anciennes, Opus 4.8) : 5 + 25
  assert.ok(Math.abs(billing.estimateCostUsd("claude-opus-4-8", 1_000_000, 1_000_000) - 30) < 1e-9);
  // haiku 4.5 (lignes anciennes) : 1 + 5
  assert.ok(Math.abs(billing.estimateCostUsd("claude-haiku-4-5-20251001", 1_000_000, 1_000_000) - 6) < 1e-9);
  // inconnu → surestimation volontaire : le tarif le PLUS CHER de la grille (Opus 4 / 4.1 : 15 $/MTok in)
  assert.ok(Math.abs(billing.estimateCostUsd("mystere-9000", 1_000_000, 0) - 15) < 1e-9);
  // tokens absents → 0, jamais NaN
  assert.equal(billing.estimateCostUsd("claude-sonnet-5-5"), 0);
});

test("Opus 5.6 et Sonnet 5.6 : tarif de la doc (21/12/2026), cache compris ; les 5.5 gardent le leur pour l'historique", () => {
  // Doc platform.claude.com (models/opus-5-6, models/sonnet-5-6) : mêmes prix que les 5.5.
  assert.deepEqual(billing.rateFor("claude-opus-5-6"), { inPerM: 4, outPerM: 20, cacheReadPerM: 0.2, cacheWritePerM: 5 });
  assert.deepEqual(billing.rateFor("claude-sonnet-5-6"), { inPerM: 2, outPerM: 10, cacheReadPerM: 0.1, cacheWritePerM: 2.5 });
  // 1 M d'entrée + 1 M de sortie + 1 M lus + 1 M écrits.
  assert.ok(Math.abs(billing.estimateCostUsd("claude-opus-5-6", 1e6, 1e6, 1e6, 1e6) - 29.2) < 1e-9);
  assert.ok(Math.abs(billing.estimateCostUsd("claude-sonnet-5-6", 1e6, 1e6, 1e6, 1e6) - 14.6) < 1e-9);
  // Lignes anciennes de llm_usage : toujours au tarif 5.5.
  assert.ok(Math.abs(billing.estimateCostUsd("claude-opus-5-5", 1e6, 1e6, 1e6, 1e6) - 29.2) < 1e-9);
  assert.ok(Math.abs(billing.estimateCostUsd("claude-sonnet-5-5", 1e6, 1e6, 1e6, 1e6) - 14.6) < 1e-9);
});

test("Opus 4 et Opus 4.1 (lignes historiques de llm_usage) : leur tarif de la doc, pas celui des Opus récents", () => {
  for (const id of ["claude-opus-4-1", "claude-opus-4-1-20250805", "claude-opus-4", "claude-opus-4-20250514"]) {
    assert.deepEqual(billing.rateFor(id), { inPerM: 15, outPerM: 75, cacheReadPerM: 1.5, cacheWritePerM: 18.75 }, id);
  }
});

test("id inconnu (futur modèle, faute de frappe) : chaque compteur au tarif le plus cher de la grille, jamais sous-compté", () => {
  // Valeur de référence indépendante du code : Opus 4 / Opus 4.1, la ligne la plus chère de la doc (15 / 75 / 1,5 / 18,75).
  for (const id of ["claude-opus-7", "claude-sonnet-9-1", "mystere-9000", "claude-haiku-3-9"]) {
    const r = billing.rateFor(id);
    assert.deepEqual({ in: r.inPerM, out: r.outPerM, read: r.cacheReadPerM, write: r.cacheWritePerM }, { in: 15, out: 75, read: 1.5, write: 18.75 }, id);
  }
  // Un futur Opus sans ligne à lui ne retombe PAS sur la ligne générique « claude-opus » (5 / 25).
  assert.ok(billing.estimateCostUsd("claude-opus-7", 1e6, 1e6) >= billing.estimateCostUsd("claude-fable-5", 1e6, 1e6));
});

test("recordUsage : les CLI locaux (€0) n'écrivent RIEN ; anthropic écrit coût + user + cours", async () => {
  await billing.recordUsage({ provider: "claude-code", model: "opus", tokensIn: 1000, tokensOut: 1000 });
  await billing.recordUsage({ provider: "codex-cli", model: "gpt-5.6-sol", tokensIn: 1000, tokensOut: 1000 });
  let rows = await authAll<{ n: number }>("SELECT count(*) n FROM llm_usage");
  assert.equal(Number(rows[0].n), 0);

  await billing.recordUsage({ provider: "anthropic", model: "claude-sonnet-5-5", tokensIn: 200_000, tokensOut: 100_000 });
  rows = await authAll<{ n: number }>("SELECT count(*) n FROM llm_usage");
  assert.equal(Number(rows[0].n), 1);
  const row = (await authAll<{ user_id: string; course: string; cost_usd: number }>(
    "SELECT user_id, course, cost_usd FROM llm_usage"
  ))[0];
  assert.equal(row.user_id, "owner");
  assert.equal(row.course, "cs-202");
  // 0,2 MTok × 2 + 0,1 MTok × 10 = 1,4 $ (Sonnet 5 corrigé 2/10)
  assert.ok(Math.abs(Number(row.cost_usd) - 1.4) < 1e-9);
});

test("kill-switch : sous le plafond → passe ; plafond atteint → LlmError SPEND_CAP ; claude-code jamais bloqué", async () => {
  billing.resetSpendCache();
  // dépense courante : 1,4 $ (test précédent)
  process.env.SPEND_CAP_USD = "10";
  await billing.assertSpendCap("anthropic"); // ne jette pas

  process.env.SPEND_CAP_USD = "1";
  billing.resetSpendCache();
  await assert.rejects(
    () => billing.assertSpendCap("anthropic"),
    // Message étudiant générique (repris mot pour mot jusqu'à l'app et au connecteur
    // MCP) : jamais de montant ni de nom de variable (constat prod du 14/11).
    (e: Error & { code?: string }) => e.code === "SPEND_CAP" && /Limite de génération/.test(e.message) && !/\$/.test(e.message),
  );
  // le dev €0 n'est JAMAIS coupé
  await billing.assertSpendCap("claude-code");
  await billing.assertSpendCap("codex-cli");

  // SPEND_CAP_USD=0 = kill-switch d'URGENCE : tout appel payant coupé
  process.env.SPEND_CAP_USD = "0";
  billing.resetSpendCache();
  await assert.rejects(() => billing.assertSpendCap("anthropic"), (e: Error & { code?: string }) => e.code === "SPEND_CAP");
  await billing.assertSpendCap("claude-code"); // dev €0 toujours intact
  await billing.assertSpendCap("codex-cli");

  // sans plafond → no-op
  delete process.env.SPEND_CAP_USD;
  billing.resetSpendCache();
  await billing.assertSpendCap("anthropic");
});

test("monthSpendUsd : somme du mois lue en DB (source de vérité cross-process)", async () => {
  billing.resetSpendCache();
  const total = await billing.monthSpendUsd();
  assert.ok(Math.abs(total - 1.4) < 1e-9);
});

test("Haiku 5.5 : tarif à deux paliers selon la longueur du prompt (cache compris)", () => {
  // Avant le 07/12/2026, Haiku 5.5 tombait sur le préfixe « claude-haiku » au tarif de Haiku 4.5 : coût ×10.
  // Prompt ≤ 100 000 tokens : 0,10 $ in, 0,50 $ out, 0,01 $ lecture, 0,125 $ écriture de cache.
  const short = billing.estimateCostUsd("claude-haiku-5-5", 50_000, 10_000, 40_000, 8_000);
  assert.ok(Math.abs(short - (0.05 * 0.1 + 0.01 * 0.5 + 0.04 * 0.01 + 0.008 * 0.125)) < 1e-12, String(short));
  assert.equal(billing.rateFor("claude-haiku-5-5", 100_000).inPerM, 0.1, "100 000 tout juste : palier bas");
  // Au-delà de 100 000 (entrée + cache) : TOUT l'appel au palier haut (0,50 / 2,50 / 0,05 / 0,625).
  const long = billing.estimateCostUsd("claude-haiku-5-5", 60_000, 10_000, 40_000, 1_000);
  assert.ok(Math.abs(long - (0.06 * 0.5 + 0.01 * 2.5 + 0.04 * 0.05 + 0.001 * 0.625)) < 1e-12, String(long));
  assert.deepEqual(billing.rateFor("claude-haiku-5-5", 100_001), { overTokens: 100_000, inPerM: 0.5, outPerM: 2.5, cacheReadPerM: 0.05, cacheWritePerM: 0.625 });
  // Haiku 4.5 n'a qu'un palier.
  assert.equal(billing.rateFor("claude-haiku-4-5-20251001", 500_000).inPerM, 1);
});
