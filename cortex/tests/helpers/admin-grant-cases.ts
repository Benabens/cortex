/**
 * Cas de « offrir des crédits » (lib/admin/grant), joués sur les deux pilotes :
 * tests/admin-grant.test.ts (SQLite, le défaut) et tests/admin-grant-pg.test.ts (PGlite).
 * Le fichier appelant pose DB_DRIVER et CORTEX_DATA_DIR AVANT d'appeler registerGrantCases.
 */
import assert from "node:assert/strict";
import { before, test } from "node:test";

export function registerGrantCases(): void {
  let grantCredits: typeof import("../../lib/admin/grant").grantCredits;
  let listAudit: typeof import("../../lib/admin/grant").listAudit;
  let authAll: typeof import("../../db/auth-store").authAll;
  let authRun: typeof import("../../db/auth-store").authRun;

  before(async () => {
    ({ authAll, authRun } = await import("../../db/auth-store"));
    ({ grantCredits, listAudit } = await import("../../lib/admin/grant"));
    await authRun(`INSERT INTO users (id, email, name) VALUES (?,?,?)`, "alice", "alice@example.com", "alice");
    await authRun(`INSERT INTO users (id, email, name) VALUES (?,?,?)`, "owner", "ben@example.com", "owner");
  });

  const ledger = () => authAll<{ delta: number; reason: string; ref: string; offered: number | null }>(
    `SELECT delta, reason, ref, offered FROM credit_transactions WHERE user_id = 'alice' ORDER BY id`);

  test("offrir 5 crédits : ligne offerte au ledger (raison en code), motif au journal seulement", async () => {
    const r = await grantCredits("owner", { userId: "alice", credits: 5, reason: "geste après une panne", nonce: "nonce-0001" });
    assert.deepEqual(r, { ok: true, duplicate: false, ledgerCenti: 500 });
    const rows = await ledger();
    assert.equal(rows.length, 1);
    assert.deepEqual([Number(rows[0].delta), rows[0].reason, rows[0].ref, Number(rows[0].offered)], [500, "admin_grant", "admin_grant:nonce-0001", 1]);
    const audit = await listAudit("alice");
    assert.equal(audit.length, 1);
    assert.deepEqual(
      [audit[0].action, audit[0].actorId, audit[0].detail.credits, audit[0].detail.reason, audit[0].detail.actorEmail],
      ["grant_credits", "owner", 5, "geste après une panne", "ben@example.com"],
    );
  });

  test("double clic (même jeton) : rien de plus, ni au ledger ni au journal", async () => {
    const r = await grantCredits("owner", { userId: "alice", credits: 5, reason: "geste après une panne", nonce: "nonce-0001" });
    assert.deepEqual(r, { ok: true, duplicate: true, ledgerCenti: 500 });
    assert.equal((await ledger()).length, 1);
    assert.equal((await listAudit("alice")).length, 1);
  });

  test("refus codés : montant hors bornes ou non entier, motif vide, jeton invalide, compte inconnu, soi-même, jeton d'un autre compte", async () => {
    const base = { userId: "alice", credits: 3, reason: "motif valable", nonce: "nonce-0002" };
    for (const credits of [0, 51, 2.5, Number.NaN]) {
      const r = await grantCredits("owner", { ...base, credits });
      assert.deepEqual(r.ok ? null : [r.status, r.code, r.params], [400, "admin_grant_credits", { max: 50 }], `montant ${credits}`);
    }
    const code = async (input: typeof base) => {
      const r = await grantCredits("owner", input);
      return r.ok ? null : [r.status, r.code];
    };
    assert.deepEqual(await code({ ...base, reason: "  " }), [400, "admin_grant_reason"]);
    assert.deepEqual(await code({ ...base, nonce: "x" }), [400, "admin_grant_nonce"]);
    assert.deepEqual(await code({ ...base, userId: "nobody" }), [404, "admin_account_not_found"]);
    assert.deepEqual(await code({ ...base, userId: "owner" }), [400, "admin_grant_self"]);
    await authRun(`INSERT INTO users (id, email, name) VALUES (?,?,?)`, "carol", "carol@example.com", "carol");
    assert.deepEqual(await code({ ...base, userId: "carol", nonce: "nonce-0001" }), [409, "admin_grant_nonce_conflict"]);
    assert.equal((await ledger()).length, 1, "aucun refus n'a écrit");
  });

  test("une écriture qui échoue au milieu : rien au ledger, et l'erreur remonte (pas de faux « déjà offert »)", async () => {
    await authRun(`ALTER TABLE admin_audit RENAME TO admin_audit_off`);
    try {
      await assert.rejects(grantCredits("owner", { userId: "alice", credits: 4, reason: "journal absent", nonce: "nonce-fail1" }));
    } finally {
      await authRun(`ALTER TABLE admin_audit_off RENAME TO admin_audit`);
    }
    assert.equal((await ledger()).length, 1, "le ledger n'a pas gardé la ligne sans sa trace");
  });

  test("journal : du plus récent au plus ancien", async () => {
    await grantCredits("owner", { userId: "alice", credits: 2, reason: "second geste", nonce: "nonce-0003" });
    const audit = await listAudit("alice");
    assert.deepEqual(audit.map((a) => a.detail.reason), ["second geste", "geste après une panne"]);
  });
}
