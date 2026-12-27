/**
 * lib/email : en-têtes (List-Unsubscribe des relances), étiquettes et identifiant rendu par Resend.
 * `fetch` simulé : rien ne part.
 */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { sendEmail } from "../lib/email";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  delete process.env.RESEND_API_KEY;
});

function capture(status: number, body: unknown) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return calls;
}

test("en-têtes et étiquettes passent à Resend ; l'identifiant de l'e-mail est rendu", async () => {
  process.env.RESEND_API_KEY = "re_test";
  const calls = capture(200, { id: "4ef9a417-02e9-4d39-ad75-9611e0fcc33c" });
  const r = await sendEmail({
    to: "a@example.test", subject: "s", text: "t", idempotencyKey: "relance-abc",
    headers: { "List-Unsubscribe": "<https://app.test/u?t=x>", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
    tags: [{ name: "relance", value: "relance-abc" }],
    replyTo: "ben@example.test",
  });
  assert.deepEqual(r, { ok: true, id: "4ef9a417-02e9-4d39-ad75-9611e0fcc33c" });
  const body = JSON.parse(String(calls[0].init.body));
  assert.deepEqual(body.headers, { "List-Unsubscribe": "<https://app.test/u?t=x>", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" });
  assert.deepEqual(body.tags, [{ name: "relance", value: "relance-abc" }]);
  assert.equal(body.reply_to, "ben@example.test");
  assert.equal((calls[0].init.headers as Record<string, string>)["idempotency-key"], "relance-abc");
});

test("sans en-têtes ni étiquettes, le corps envoyé ne change pas", async () => {
  process.env.RESEND_API_KEY = "re_test";
  const calls = capture(200, {});
  assert.deepEqual(await sendEmail({ to: "a@example.test", subject: "s", text: "t" }), { ok: true });
  const body = JSON.parse(String(calls[0].init.body));
  assert.deepEqual(Object.keys(body).sort(), ["from", "subject", "text", "to"]);
});
