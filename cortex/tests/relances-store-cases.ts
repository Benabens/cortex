/**
 * RELANCES, base de données : les mêmes cas sur SQLite (relances-store.test.ts), PGlite
 * (relances-store-pglite.test.ts) et un vrai Postgres (relances-store-pg.test.ts, CORTEX_TEST_PG_URL).
 * L'environnement de la base est posé par le fichier appelant AVANT l'import de ce module.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { test } from "node:test";
import { DEFAULT_SETTINGS } from "../lib/relances/rules";
import type { Decision } from "../lib/relances/types";

const H = 3_600_000;

export function storeCases(opts: { label: string; multiProcess: boolean; skip?: string | false }) {
  const t = (name: string, fn: () => Promise<void>) => test(`${opts.label} : ${name}`, { skip: opts.skip }, fn);
  const store = () => import("../lib/relances/store");
  const db = () => import("../db/auth-store");

  t("premier démarrage : tout « Avec mon accord », crédits coupé, interrupteur en pause", async () => {
    const { readSettings } = await store();
    const s = await readSettings();
    assert.deepEqual(s, DEFAULT_SETTINGS);
    assert.equal(s.enabled, false);
    assert.equal(s.modes.credits_bas, "off");
    assert.equal(s.modes.premier_cours, "ask");
    assert.equal(s.firstStartedAt, null);
  });

  t("réglages : la première mise en marche est datée une fois pour toutes, chaque changement est tracé", async () => {
    const { saveSettings, readSettings } = await store();
    const { authAll } = await db();
    const t0 = Date.UTC(2027, 0, 4, 9, 0);
    await saveSettings({ weeklyMax: 3, modes: { ...DEFAULT_SETTINGS.modes, sept_jours: "auto" } }, "owner", t0 - H);
    assert.equal((await readSettings()).firstStartedAt, null, "changer un réglage n'allume rien");
    await saveSettings({ enabled: true }, "owner", t0);
    await saveSettings({ enabled: false }, "owner", t0 + H);
    const s = await saveSettings({ enabled: true }, "owner", t0 + 2 * H);
    assert.equal(s.firstStartedAt, t0);
    assert.equal(s.enabled, true);
    assert.equal(s.weeklyMax, 3);
    assert.equal(s.modes.sept_jours, "auto");
    assert.equal(s.modes.credits_bas, "off");
    const audit = await authAll<{ action: string; actor_id: string }>(`SELECT action, actor_id FROM admin_audit WHERE action = 'relances_settings'`);
    assert.equal(audit.length, 4);
    assert.ok(audit.every((a) => a.actor_id === "owner"));
  });

  t("envoi unique : la seconde réclamation de la même clé perd, la clé d'idempotence est stable", async () => {
    const { claimSend, markSent, readHistory, idempotencyKey } = await store();
    const key = "u1|premier_cours|2027-01-04T09:00";
    const a = await claimSend({ key, userId: "u1", rule: "premier_cours" });
    const b = await claimSend({ key, userId: "u1", rule: "premier_cours" });
    assert.equal(a.state, "won");
    assert.equal(b.state, "taken");
    assert.equal(a.state === "won" && a.idempotencyKey, idempotencyKey(key));
    assert.match(idempotencyKey(key), /^relance-[0-9a-f]{40}$/);
    if (a.state !== "won") return;
    const sentAt = Date.UTC(2027, 0, 4, 9, 1);
    await markSent(key, a.token, { sentAt, providerId: "re_123" });
    const h = (await readHistory()).get("u1") ?? [];
    assert.deepEqual(h, [{ key, rule: "premier_cours", sentAt, deliveredAt: null, clickedAt: null }]);
    assert.equal((await claimSend({ key, userId: "u1", rule: "premier_cours" })).state, "taken");
  });

  t("refus net du transport : la clé est rendue, un nouvel essai peut partir", async () => {
    const { claimSend, releaseSend } = await store();
    const key = "u1|brancher_assistant|2027-01-04T09:00";
    const a = await claimSend({ key, userId: "u1", rule: "brancher_assistant" });
    assert.equal(a.state, "won");
    if (a.state === "won") await releaseSend(key, a.token);
    assert.equal((await claimSend({ key, userId: "u1", rule: "brancher_assistant" })).state, "won");
  });

  t("réclamation d'un processus mort (plus d'un quart d'heure) : reprise, même clé d'idempotence", async () => {
    const { claimSend } = await store();
    const key = "u1|apres_examens|X@2027-01-10T08:30";
    const t0 = Date.UTC(2027, 0, 11, 9, 0);
    const a = await claimSend({ key, userId: "u1", rule: "apres_examens" }, t0);
    assert.equal((await claimSend({ key, userId: "u1", rule: "apres_examens" }, t0 + 5 * 60_000)).state, "taken");
    const b = await claimSend({ key, userId: "u1", rule: "apres_examens" }, t0 + 16 * 60_000);
    assert.equal(b.state, "won");
    assert.ok(a.state === "won" && b.state === "won" && a.token !== b.token && a.idempotencyKey === b.idempotencyKey);
  });

  t("issue inconnue puis livraison annoncée par Resend : le mail compte comme parti, plus aucune reprise", async () => {
    const { claimSend, recordSendEvent, readHistory } = await store();
    const key = "u7|premier_cours|2027-01-04T09:00";
    const t0 = Date.UTC(2027, 0, 9, 19, 45);
    const a = await claimSend({ key, userId: "u7", rule: "premier_cours" }, t0);
    assert.equal(a.state, "won");
    // Le transport n'a pas répondu (réclamation laissée ouverte), mais Resend dit l'avoir livré.
    await recordSendEvent(key, "delivered", t0 + 60_000);
    const [m] = (await readHistory(["u7"])).get("u7") ?? [];
    assert.equal(m?.key, key, "parti : il compte dans les limites et dans le journal");
    assert.equal(m?.sentAt, t0 + 60_000);
    assert.equal((await claimSend({ key, userId: "u7", rule: "premier_cours" }, t0 + 36 * H)).state, "taken", "jamais renvoyé");
  });

  t("issue inconnue sans nouvelles pendant plus de 20 h : plus de reprise (Resend ne dédoublonne que 24 h)", async () => {
    const { claimSend } = await store();
    const key = "u8|premier_cours|2027-01-04T09:00";
    const t0 = Date.UTC(2027, 0, 9, 19, 45);
    assert.equal((await claimSend({ key, userId: "u8", rule: "premier_cours" }, t0)).state, "won");
    assert.equal((await claimSend({ key, userId: "u8", rule: "premier_cours" }, t0 + H)).state, "won", "reprise dans la fenêtre");
    assert.equal((await claimSend({ key, userId: "u8", rule: "premier_cours" }, t0 + 21 * H)).state, "taken", "compté depuis le premier essai, pas depuis la reprise");
  });

  t("retours : livraison, clic de robot remplacé par le vrai clic, rebond = adresse rejetée", async () => {
    const { claimSend, markSent, recordSendEvent, readHistory, readPrefs } = await store();
    const key = "u2|premier_cours|2027-01-04T09:00";
    const sentAt = Date.UTC(2027, 0, 4, 9, 0);
    const a = await claimSend({ key, userId: "u2", rule: "premier_cours" });
    if (a.state === "won") await markSent(key, a.token, { sentAt });
    await recordSendEvent(key, "delivered", sentAt + 1000);
    await recordSendEvent(key, "clicked", sentAt + 2000); // scanner de liens
    await recordSendEvent(key, "clicked", sentAt + H); // l'étudiant
    await recordSendEvent(key, "clicked", sentAt + 2 * H); // second clic : le premier vrai reste
    const [m] = (await readHistory()).get("u2") ?? [];
    assert.equal(m.deliveredAt, sentAt + 1000);
    assert.equal(m.clickedAt, sentAt + H);
    await recordSendEvent(key, "bounced", sentAt + 3 * H);
    assert.equal((await readPrefs()).get("u2")?.bouncedAt, sentAt + 3 * H);
  });

  t("journal : une décision = une ligne par clé, la plus récente ; un envoi ne se réécrit pas", async () => {
    const { recordDecision, readJournal } = await store();
    const d: Decision = {
      key: "u3|sept_jours|2027-01-01T10:00", rule: "sept_jours", studentId: "u3", factAt: 1, dueAt: 2, at: 3,
      status: "retenu", reason: "suspendu", log: [],
    };
    await recordDecision(d, 10);
    await recordDecision({ ...d, status: "envoye", reason: null, at: 4 }, 11);
    await recordDecision({ ...d, status: "retenu", reason: "trop_tard" }, 12);
    const rows = await readJournal({ userId: "u3" });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, "envoye");
    assert.equal(rows[0].decidedAt, 11);
    assert.equal(rows[0].at, 4);
    await recordDecision({ ...d, key: "u3|premier_cours|x", rule: "premier_cours", status: "retenu", reason: "trop_de_mails_semaine", count: 2 }, 13);
    const all = await readJournal({ userId: "u3" });
    assert.equal(all.length, 2);
    assert.equal(all[0].reason, "trop_de_mails_semaine", "le plus récent d'abord");
    assert.equal(all[0].count, 2);
  });

  t("journal : une décision inchangée garde sa date (la tâche des 30 min ne la fait pas remonter)", async () => {
    const { recordDecision, readJournal } = await store();
    const d: Decision = {
      key: "u5|sept_jours|2027-01-01T10:00", rule: "sept_jours", studentId: "u5", factAt: 1, dueAt: 2, at: 3,
      status: "retenu", reason: "refuse_conseils", log: [],
    };
    await recordDecision(d, 100);
    await recordDecision(d, 200);
    assert.equal((await readJournal({ userId: "u5" }))[0].decidedAt, 100);
    await recordDecision({ ...d, reason: "suspendu" }, 300);
    const [row] = await readJournal({ userId: "u5" });
    assert.equal(row.decidedAt, 300);
    assert.equal(row.reason, "suspendu");
  });

  t("accord et retrait de l'admin : écrits, tracés, réversibles", async () => {
    const { setOverride, readOverrides } = await store();
    const { authAll } = await db();
    await setOverride("u4|a|1", "u4", "approve", "owner");
    await setOverride("u4|b|1", "u4", "skip", "owner");
    let o = await readOverrides();
    assert.ok(o.approved.has("u4|a|1") && o.skipped.has("u4|b|1"));
    await setOverride("u4|b|1", "u4", null, "owner");
    o = await readOverrides();
    assert.equal(o.skipped.has("u4|b|1"), false);
    const audit = await authAll(`SELECT action FROM admin_audit WHERE action = 'relances_override' AND target_user_id = ?`, "u4");
    assert.equal(audit.length, 3);
  });

  t("pauses générales : chaque mise en pause après la première mise en marche est gardée, la reprise la ferme", async () => {
    const { saveSettings, readPauses } = await store();
    const t0 = Date.UTC(2027, 5, 1, 9, 0);
    await saveSettings({ enabled: true }, "owner", t0);
    await saveSettings({ enabled: false }, "owner", t0 + H);
    let last = (await readPauses()).at(-1);
    assert.deepEqual(last, { from: t0 + H, to: null }, "pause en cours");
    await saveSettings({ enabled: false, weeklyMax: 3 }, "owner", t0 + 2 * H);
    assert.equal((await readPauses()).filter((p) => p.to === null).length, 1, "un réglage pendant la pause n'en ouvre pas une autre");
    await saveSettings({ enabled: true }, "owner", t0 + 3 * H);
    last = (await readPauses()).at(-1);
    assert.deepEqual(last, { from: t0 + H, to: t0 + 3 * H });
  });

  t("préférences : refus séparés, offres non cochées par défaut, fuseau", async () => {
    const { savePrefs, readPrefs } = await store();
    const t0 = Date.UTC(2027, 0, 4, 9, 0);
    await savePrefs("u5", { timezone: "America/New_York" }, t0);
    let p = (await readPrefs()).get("u5");
    assert.equal(p?.offersOptIn, false);
    assert.equal(p?.tipsOffAt, null);
    await savePrefs("u5", { tipsOff: true, offersOptIn: true }, t0 + H);
    p = (await readPrefs()).get("u5");
    assert.equal(p?.tipsOffAt, t0 + H);
    assert.equal(p?.remindersOffAt, null);
    assert.equal(p?.offersOptIn, true);
    assert.equal(p?.timezone, "America/New_York");
    await savePrefs("u5", { tipsOff: false }, t0 + 2 * H);
    assert.equal((await readPrefs()).get("u5")?.tipsOffAt, null);
    await savePrefs("u5", { offersOff: true }, t0 + 3 * H);
    p = (await readPrefs()).get("u5");
    assert.equal(p?.offersOffAt, t0 + 3 * H);
    assert.equal(p?.offersOptIn, false, "refuser les offres décoche aussi la case");
  });

  t("préférences d'un seul compte : lues pour lui seul, rien pour un compte sans ligne", async () => {
    const { savePrefs, readPrefsOf } = await store();
    const t0 = Date.UTC(2027, 0, 4, 9, 0);
    await savePrefs("solo-a", { tipsOff: true, timezone: "Europe/Zurich" }, t0);
    await savePrefs("solo-b", { remindersOff: true, offersOptIn: true }, t0);
    const a = await readPrefsOf("solo-a");
    assert.equal(a?.tipsOffAt, t0);
    assert.equal(a?.remindersOffAt, null);
    assert.equal(a?.offersOptIn, false);
    assert.equal(a?.timezone, "Europe/Zurich");
    const b = await readPrefsOf("solo-b");
    assert.equal(b?.remindersOffAt, t0);
    assert.equal(b?.offersOptIn, true);
    assert.equal(await readPrefsOf("solo-inconnu"), null);
  });

  t("suppression des lignes de relances d'un compte : les siennes seulement", async () => {
    const { savePrefs, claimSend, recordDecision, setOverride, deleteRelancesOf, readPrefs, readHistory, readJournal, readOverrides } = await store();
    for (const u of ["del-a", "del-b"]) {
      await savePrefs(u, { tipsOff: true });
      await claimSend({ key: `${u}|premier_cours|1`, userId: u, rule: "premier_cours" });
      await recordDecision({ key: `${u}|premier_cours|1`, rule: "premier_cours", studentId: u, factAt: 1, dueAt: 1, at: 1, status: "retenu", reason: "suspendu", log: [] });
      await setOverride(`${u}|premier_cours|1`, u, "skip", "owner");
    }
    await deleteRelancesOf("del-a");
    assert.equal((await readPrefs()).has("del-a"), false);
    assert.equal((await readPrefs()).has("del-b"), true);
    assert.equal((await readJournal({ userId: "del-a" })).length, 0);
    assert.equal((await readJournal({ userId: "del-b" })).length, 1);
    assert.equal((await readOverrides()).skipped.has("del-a|premier_cours|1"), false);
    assert.equal((await readOverrides()).skipped.has("del-b|premier_cours|1"), true);
    const { claimSend: again } = await store();
    assert.equal((await again({ key: "del-a|premier_cours|1", userId: "del-a", rule: "premier_cours" })).state, "won", "plus aucune trace de l'envoi");
    void readHistory;
  });

  test(`${opts.label} : deux processus = un seul envoi`, { skip: opts.skip || (!opts.multiProcess && "base en mémoire : un seul processus") }, async () => {
    // Les tables existent avant que les enfants démarrent (la création concurrente n'est pas le sujet).
    await (await store()).readSettings();
    const key = `u-claim|premier_cours|${Date.now()}`;
    const startAt = Date.now() + 1500;
    const child = () => new Promise<string>((resolve, reject) => {
      const p = spawn(process.execPath, ["--import", "tsx", path.join(__dirname, "fixtures", "relances-claim.ts"), key, String(startAt)], { env: process.env, stdio: ["ignore", "pipe", "pipe"] });
      let out = "";
      let err = "";
      p.stdout.on("data", (b) => (out += b));
      p.stderr.on("data", (b) => (err += b));
      p.on("exit", (code) => (code === 0 ? resolve(out.trim().split("\n").pop() ?? "") : reject(new Error(`enfant ${code} : ${err.slice(-400)}`))));
    });
    const results = (await Promise.all([child(), child()])).map((l) => JSON.parse(l).state as string).sort();
    assert.deepEqual(results, ["taken", "won"]);
  });
}
