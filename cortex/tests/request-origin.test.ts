import assert from "node:assert/strict";
import { test } from "node:test";
import { isSameOrigin } from "../lib/request-origin";

const req = (headers: Record<string, string> = {}) => new Request("http://10.0.0.7:8080/api/x", { method: "POST", headers });

test("même origine : hôte de la requête, hôte public derrière le proxy, AUTH_URL", () => {
  assert.equal(isSameOrigin(req(), "http://10.0.0.7:8080", {}), true);
  assert.equal(isSameOrigin(req({ "x-forwarded-host": "app.cortexexam.com" }), "https://app.cortexexam.com", {}), true);
  assert.equal(isSameOrigin(req(), "https://app.cortexexam.com", { AUTH_URL: "https://app.cortexexam.com" }), true);
});

test("autre origine, Origin absente ou illisible : refusée", () => {
  assert.equal(isSameOrigin(req({ "x-forwarded-host": "app.cortexexam.com" }), "https://evil.example", {}), false);
  assert.equal(isSameOrigin(req(), null, {}), false);
  assert.equal(isSameOrigin(req(), "null", {}), false);
  assert.equal(isSameOrigin(req(), "https://app.cortexexam.com", { AUTH_URL: "pas une url" }), false);
});
