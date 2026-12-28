/**
 * RELANCES, la tâche d'envoi (lib/relances/send) sur une vraie base : SQLite (relances-send.test.ts)
 * et un vrai Postgres (relances-send-pg.test.ts, CORTEX_TEST_PG_URL). Faux transport partout : rien
 * ne part. L'environnement de la base est posé par le fichier appelant AVANT l'import de ce module.
 *
 * Chaque cas a son propre étudiant ; tout est en mode « Avec mon accord », donc seul le mail validé
 * par le cas peut partir (les autres étudiants de la base restent « à valider »).
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { OutgoingMail } from "../lib/relances/send";

const H = 3_600_000;
const D = 24 * H;
export const SEND_START = Date.UTC(2027, 0, 4, 8, 0); // lundi : première mise en marche
export const SEND_NOW = Date.UTC(2027, 0, 5, 9, 0); // mardi, 10 h à Paris
const iso = (t: number) => new Date(t).toISOString();
export const SEND_ENV = { RELANCES_ENABLED: "1", AUTH_SECRET: "secret-de-test-relances", AUTH_URL: "https://app.test", RELANCES_REPLY_TO: "ben@example.test", RELANCES_FROM: "Ben from Cortex <ben@example.test>" };

export function sendCases(opts: { label: string; skip?: string | false }) {
  const t = (name: string, fn: () => Promise<void>) => test(`${opts.label} : ${name}`, { skip: opts.skip }, async () => { await setup(); await fn(); });
  const send = () => import("../lib/relances/send");
  const store = () => import("../lib/relances/store");
  const planning = () => import("../lib/relances/planning");

  /** Un nouvel inscrit (3 h avant NOW) : « Premier cours » est dû depuis une heure, à valider. */
  async function student(id: string, opts: { approve?: boolean } = {}): Promise<string> {
    const { authRun } = await import("../db/auth-store");
    await authRun(`INSERT INTO users (id, email, name, created_at, locale) VALUES (?, ?, ?, ?, ?)`, id, `${id}@example.test`, `Léa ${id}`, iso(SEND_NOW - 3 * H), "fr");
    const key = `${id}|premier_cours|${iso(SEND_NOW - 3 * H).slice(0, 16)}`;
    if (opts.approve !== false) await (await store()).setOverride(key, id, "approve", "owner", SEND_NOW - 30 * 60_000);
    return key;
  }
  function fake(result: () => { ok: true; id?: string } | { ok: false; reason: string; uncertain?: true } = () => ({ ok: true, id: "re_fake" })) {
    const sent: OutgoingMail[] = [];
    return { sent, transport: async (m: OutgoingMail) => { sent.push(m); return result(); } };
  }

  // Mise en place paresseuse (une fois) : un `before` ici passerait avant celui du fichier appelant
  // qui recrée le schéma Postgres.
  let ready: Promise<void> | null = null;
  const setup = () => (ready ??= (async () => {
    process.env.CORTEX_OWNER_USER_ID = "owner";
    await (await store()).readSettings(); // crée le schéma (authTx ne le fait pas sur Postgres)
    await (await store()).saveSettings({ enabled: true }, "owner", SEND_START);
  })());

  t("variable RELANCES_ENABLED absente : rien ne part, même validé et interrupteur allumé", async () => {
    const key = await student("s-novar");
    const f = fake();
    const r = await (await send()).relancesTick({ now: SEND_NOW, env: { ...SEND_ENV, RELANCES_ENABLED: undefined }, transport: f.transport });
    assert.equal(f.sent.length, 0);
    assert.equal(r.live, false);
    assert.equal((await (await store()).readHistory(["s-novar"])).get("s-novar"), undefined);
    const claim = await (await store()).claimSend({ key, userId: "s-novar", rule: "premier_cours" }, SEND_NOW);
    assert.equal(claim.state, "won", "aucune réclamation laissée");
    if (claim.state === "won") await (await store()).releaseSend(key, claim.token);
  });

  t("interrupteur en pause : rien ne part, même avec la variable", async () => {
    await student("s-pause");
    const { saveSettings } = await store();
    await saveSettings({ enabled: false }, "owner", SEND_NOW - H);
    try {
      const f = fake();
      const r = await (await send()).relancesTick({ now: SEND_NOW, env: SEND_ENV, transport: f.transport });
      assert.equal(f.sent.length, 0);
      assert.equal(r.live, false);
    } finally {
      await saveSettings({ enabled: true }, "owner", SEND_NOW - H);
    }
  });

  t("validé, tout allumé : UN envoi, désinscription en un clic, clé d'idempotence, journal ; le passage suivant ne renvoie rien", async () => {
    const key = await student("s-ok");
    const { idempotencyKey, readHistory, readJournal } = await store();
    const f = fake();
    const r = await (await send()).relancesTick({ now: SEND_NOW, env: SEND_ENV, transport: f.transport });
    const mine = f.sent.filter((m) => m.to === "s-ok@example.test");
    assert.equal(mine.length, 1, JSON.stringify(r));
    const m = mine[0];
    assert.equal(m.idempotencyKey, idempotencyKey(key));
    assert.equal(m.subject, "Ton premier cours prend 2 minutes");
    assert.match(m.text, /^Salut Léa,/);
    assert.match(m.headers["List-Unsubscribe"], /^<https:\/\/app\.test\/api\/relances\/desinscription\?t=[\w.-]+>$/);
    assert.equal(m.headers["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");
    assert.match(m.text, /https:\/\/app\.test\/api\/relances\/clic\?t=/);
    assert.deepEqual(m.tags, [{ name: "relance", value: idempotencyKey(key) }]);
    assert.equal(m.replyTo, "ben@example.test", "« réponds à ce mail » arrive chez Ben");
    assert.equal(m.from, "Ben from Cortex <ben@example.test>", "l'expéditeur des relances remplace le noreply");
    const h = (await readHistory(["s-ok"])).get("s-ok") ?? [];
    assert.deepEqual(h.map((x) => [x.key, x.sentAt]), [[key, SEND_NOW]]);
    const j = await readJournal({ userId: "s-ok" });
    assert.deepEqual(j.map((x) => [x.key, x.status]), [[key, "envoye"]]);
    const { readSend } = await store();
    assert.equal((await readSend(key))?.detail?.version, "premier_cours/fr/v1", "la version du texte est gardée avec l'envoi");
    assert.equal((await readSend(key))?.providerId, "re_fake");
    const again = fake();
    await (await send()).relancesTick({ now: SEND_NOW + 30 * 60_000, env: SEND_ENV, transport: again.transport });
    assert.equal(again.sent.filter((x) => x.to === "s-ok@example.test").length, 0);
  });

  t("désinscrit entre la validation et l'envoi : pas d'envoi, la raison va au journal, la clé est rendue", async () => {
    const key = await student("s-unsub");
    const { planAll } = await planning();
    const stale = await planAll({ now: SEND_NOW }); // la validation voit « à envoyer »
    assert.equal(stale.decisions.find((d) => d.key === key)?.status, "a_envoyer");
    const { savePrefs, readJournal, readHistory } = await store();
    await savePrefs("s-unsub", { tipsOff: true }, SEND_NOW - 60_000); // puis il se désinscrit
    const f = fake();
    await (await send()).relancesTick({ now: SEND_NOW, env: SEND_ENV, transport: f.transport, plan: async () => stale });
    assert.equal(f.sent.filter((m) => m.to === "s-unsub@example.test").length, 0);
    assert.equal((await readHistory(["s-unsub"])).get("s-unsub"), undefined);
    const j = await readJournal({ userId: "s-unsub" });
    assert.deepEqual(j.map((x) => [x.status, x.reason]), [["retenu", "refuse_conseils"]]);
  });

  t("refus net du transport : rien n'est parti, la clé est rendue, le passage suivant réessaie", async () => {
    const key = await student("s-refus");
    let n = 0;
    const f = fake(() => (n++ === 0 ? { ok: false, reason: "HTTP 422" } : { ok: true, id: "re_2" }));
    const only = async (m: OutgoingMail) => (m.to === "s-refus@example.test" ? f.transport(m) : { ok: true as const });
    await (await send()).relancesTick({ now: SEND_NOW, env: SEND_ENV, transport: only });
    assert.equal((await (await store()).readHistory(["s-refus"])).get("s-refus"), undefined);
    await (await send()).relancesTick({ now: SEND_NOW + 60_000, env: SEND_ENV, transport: only });
    assert.deepEqual(((await (await store()).readHistory(["s-refus"])).get("s-refus") ?? []).map((x) => x.key), [key]);
    assert.equal(f.sent.length, 2);
  });

  t("sans AUTH_SECRET (liens impossibles à signer) : rien ne part", async () => {
    await student("s-nosecret");
    const f = fake();
    const r = await (await send()).relancesTick({ now: SEND_NOW, env: { ...SEND_ENV, AUTH_SECRET: undefined }, transport: f.transport });
    assert.equal(f.sent.filter((m) => m.to === "s-nosecret@example.test").length, 0);
    assert.match(r.blocked ?? "", /AUTH_SECRET/);
  });

  t("interrupteur coupé entre le planning et l'envoi : rien ne part, la clé est rendue", async () => {
    const key = await student("s-coupe");
    const { saveSettings, claimSend, releaseSend } = await store();
    const { planAll } = await planning();
    // Le planning voit l'interrupteur allumé ; l'admin le coupe juste après (avant le claim).
    const plan: typeof planAll = async (o) => {
      const p = await planAll(o);
      await saveSettings({ enabled: false }, "owner", SEND_NOW - 60_000);
      return p;
    };
    try {
      const f = fake();
      const r = await (await send()).relancesTick({ now: SEND_NOW, env: SEND_ENV, transport: f.transport, plan });
      assert.equal(f.sent.length, 0);
      assert.equal(r.live, false);
      const claim = await claimSend({ key, userId: "s-coupe", rule: "premier_cours" }, SEND_NOW);
      assert.equal(claim.state, "won", "aucune réclamation laissée");
      if (claim.state === "won") await releaseSend(key, claim.token);
    } finally {
      await saveSettings({ enabled: true }, "owner", SEND_NOW - 60_000);
    }
  });

  t("jours et dates comptés dans le fuseau de l'étudiant, pas celui de Paris", async () => {
    // Examen le 7 janvier à 16 h UTC : le 8 à 1 h à Tokyo, le 7 à 17 h à Paris. Passage le 6 à 10 h à Tokyo.
    const now = Date.UTC(2027, 0, 6, 1, 0);
    const { authRun } = await import("../db/auth-store");
    await authRun(`INSERT INTO users (id, email, name, created_at, locale) VALUES (?, ?, ?, ?, ?)`, "s-tz", "s-tz@example.test", "Aiko", iso(now - 20 * D), "fr");
    await authRun(`INSERT INTO courses (id, owner_user_id, name, short, exam_date, created_at) VALUES (?, ?, ?, ?, ?, ?)`, "s-tz-c", "s-tz", "Réseaux", "COM-208", "2027-01-07T16:00:00Z", iso(now - 19 * D));
    const { savePrefs, setOverride } = await store();
    await savePrefs("s-tz", { timezone: "Asia/Tokyo" }, now - 19 * D);
    const { decisions } = await (await planning()).planAll({ now });
    const d = decisions.find((x) => x.studentId === "s-tz" && x.rule === "examen_proche" && x.status === "a_valider");
    assert.ok(d, JSON.stringify(decisions.filter((x) => x.studentId === "s-tz").map((x) => [x.rule, x.status, x.reason])));
    await setOverride(d.key, "s-tz", "approve", "owner", now - 60_000);
    const f = fake();
    await (await send()).relancesTick({ now, env: SEND_ENV, transport: f.transport });
    const mine = f.sent.filter((m) => m.to === "s-tz@example.test");
    assert.equal(mine.length, 1);
    assert.equal(mine[0].subject, "COM-208 dans 2 jours");
    assert.match(mine[0].text, /8 janvier/);
  });

  /** Un inscrit à `at - 3 h` qui a résilié à `at - 2 h` : « Premier cours » et « Pro résilié » dus avant `at`, validés. */
  async function canceller(id: string, at: number): Promise<{ tip: string; cancel: string }> {
    const { authRun } = await import("../db/auth-store");
    await authRun(`INSERT INTO users (id, email, name, created_at, locale) VALUES (?, ?, ?, ?, ?)`, id, `${id}@example.test`, `Léa ${id}`, iso(at - 3 * H), "fr");
    await authRun(`INSERT INTO subscriptions (user_id, status, plan, cancel_at_period_end, status_at, updated_at) VALUES (?, 'active', 'pro_monthly', 1, ?, ?)`, id, iso(at - 2 * H), iso(at - 2 * H));
    const tip = `${id}|premier_cours|${iso(at - 3 * H).slice(0, 16)}`;
    const cancel = `${id}|pro_resilie|${iso(at - 2 * H).slice(0, 16)}`;
    for (const k of [tip, cancel]) await (await store()).setOverride(k, id, "approve", "owner", at - 2 * H);
    return { tip, cancel };
  }

  t("pause puis reprise : le conseil validé, dû pendant la pause, ne part pas à la reprise ; « en pause » au journal", async () => {
    const at = SEND_NOW + 20 * D; // lundi 25/01, 10 h à Paris
    const { authRun } = await import("../db/auth-store");
    await authRun(`INSERT INTO users (id, email, name, created_at, locale) VALUES (?, ?, ?, ?, ?)`, "s-pause2", "s-pause2@example.test", "Léa s-pause2", iso(at - 3 * H), "fr");
    const key = `s-pause2|premier_cours|${iso(at - 3 * H).slice(0, 16)}`; // dû à at - 1 h
    const { saveSettings, setOverride, readJournal } = await store();
    await setOverride(key, "s-pause2", "approve", "owner", at - 2 * H);
    await saveSettings({ enabled: false }, "owner", at - 150 * 60_000);
    await saveSettings({ enabled: true }, "owner", at - 30 * 60_000);
    const f = fake();
    await (await send()).relancesTick({ now: at, env: SEND_ENV, transport: f.transport });
    assert.equal(f.sent.filter((m) => m.to === "s-pause2@example.test").length, 0);
    const [row] = await readJournal({ userId: "s-pause2" });
    assert.equal(row?.status, "retenu");
    assert.equal(row?.reason, "en_pause");
  });

  t("pause en cours : « Pro résilié » validé part quand même, le conseil validé non", async () => {
    const at = SEND_NOW + 40 * D; // dimanche 14/02 : le service part aussi le dimanche
    const { tip, cancel } = await canceller("s-cancel", at);
    const { saveSettings, readHistory } = await store();
    await saveSettings({ enabled: false }, "owner", at - 150 * 60_000);
    try {
      const f = fake();
      const r = await (await send()).relancesTick({ now: at, env: SEND_ENV, transport: f.transport });
      const mine = f.sent.filter((m) => m.to === "s-cancel@example.test");
      assert.equal(mine.length, 1, JSON.stringify(r));
      const keys = ((await readHistory(["s-cancel"])).get("s-cancel") ?? []).map((m) => m.key);
      assert.deepEqual(keys, [cancel]);
      assert.ok(!keys.includes(tip));
    } finally {
      await saveSettings({ enabled: true }, "owner", at + H);
    }
  });

  t("variable RELANCES_ENABLED absente : même « Pro résilié » validé ne part pas", async () => {
    const at = SEND_NOW + 60 * D;
    await canceller("s-cancel-novar", at);
    const f = fake();
    const r = await (await send()).relancesTick({ now: at, env: { ...SEND_ENV, RELANCES_ENABLED: undefined }, transport: f.transport });
    assert.equal(f.sent.length, 0);
    assert.equal(r.live, false);
  });

  t("deux processus = un envoi (vrai chemin d'envoi, vraie base)", async () => {
    await student("s-race");
    const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cortex-relances-race-")), "boite.jsonl");
    const startAt = Date.now() + 1500;
    const child = () => new Promise<void>((resolve, reject) => {
      const p = spawn(process.execPath, ["--import", "tsx", path.join(__dirname, "fixtures", "relances-tick.ts"), out, String(startAt), String(SEND_NOW)], {
        env: { ...process.env, ...SEND_ENV }, stdio: ["ignore", "pipe", "pipe"],
      });
      let err = "";
      p.stderr.on("data", (b) => (err += b));
      p.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`enfant ${code} : ${err.slice(-600)}`))));
    });
    await Promise.all([child(), child()]);
    const lines = fs.readFileSync(out, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as { to: string });
    assert.equal(lines.filter((l) => l.to === "s-race@example.test").length, 1, fs.readFileSync(out, "utf8"));
    fs.rmSync(path.dirname(out), { recursive: true, force: true });
  });
}
