/**
 * MODÈLES DU BANC (chantier modeles-56, 28/12/2026). Le provider claude-code passe les alias tels
 * quels au CLI (« opus » = ce que le CLI installé appelle Opus) : un banc lancé avec l'alias ne dit
 * pas quelle version a tourné. Le banc pose donc des ids COMPLETS pour les trois alias, et le coût
 * d'un appel se lit au tarif de l'id réellement servi (rendu par le CLI), pas de l'alias.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { benchModelEnv, callRate } from "../lib/bench/models";

test("sans réglage : moteur en parité prod (« opus » → Sonnet), ids complets de la 5.6, Haiku 5.5", () => {
  assert.deepEqual(benchModelEnv({}), {
    LLM_MODEL_OPUS: "claude-sonnet-5-6",
    LLM_MODEL_SONNET: "claude-sonnet-5-6",
    LLM_MODEL_HAIKU: "claude-haiku-5-5",
  });
});

test("CORTEX_BENCH_ENGINE_MODEL en alias ou en id ; LLM_MODEL_SONNET posé : jamais d'alias passé au CLI", () => {
  assert.equal(benchModelEnv({ CORTEX_BENCH_ENGINE_MODEL: "opus" }).LLM_MODEL_OPUS, "claude-opus-5-6");
  assert.equal(benchModelEnv({ CORTEX_BENCH_ENGINE_MODEL: "claude-opus-5-5" }).LLM_MODEL_OPUS, "claude-opus-5-5");
  assert.equal(benchModelEnv({ LLM_MODEL_SONNET: "sonnet" }).LLM_MODEL_SONNET, "claude-sonnet-5-6");
  assert.equal(benchModelEnv({ LLM_MODEL_SONNET: "claude-sonnet-5-5" }).LLM_MODEL_SONNET, "claude-sonnet-5-5");
  for (const v of Object.values(benchModelEnv({ CORTEX_BENCH_ENGINE_MODEL: "haiku", LLM_MODEL_HAIKU: "haiku" })) as string[]) {
    assert.match(v, /^claude-[a-z]+-\d/, v);
  }
});

test("coût d'un appel : tarif de l'id servi s'il est connu, sinon de l'alias résolu", () => {
  const opus56 = { inPerM: 4, outPerM: 20, cacheReadPerM: 0.2, cacheWritePerM: 5 };
  const rates = { opus: { inPerM: 2, outPerM: 10, cacheReadPerM: 0.1, cacheWritePerM: 2.5 }, "claude-opus-5-6": opus56 };
  // L'alias « opus » résolu vers Sonnet, mais le CLI a servi Opus 5.6 : tarif d'Opus.
  assert.deepEqual(callRate({ model: "opus", modelId: "claude-opus-5-6" }, rates), opus56);
  assert.deepEqual(callRate({ model: "opus", modelId: "claude-inconnu" }, rates), rates.opus);
  assert.deepEqual(callRate({ model: "opus" }, rates), rates.opus);
  assert.deepEqual(callRate({ model: "inconnu" }, rates), rates.opus);
});
