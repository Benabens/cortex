/**
 * Page Usage, vues PURES (app/compte/UsageAccount) rendues côté serveur, sans navigateur :
 * deux soldes séparés, jauge Pro avec sa remise à zéro (absente sans Pro et pour le
 * propriétaire, « Illimité »), historique lisible (action, cours, coût signé, remboursement
 * apparié, origine app / client MCP), « Voir plus », en français et en anglais.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderIntl } from "./helpers/intl";
import type { UsageAccount, UsageEntry } from "../lib/billing/usage-history";

const NOW = "2026-12-16T10:00:00Z";
const account = (over: Partial<UsageAccount> = {}): UsageAccount => ({
  now: NOW, billing: true, owner: false,
  balance: { pro: 12, packs: 14, pass: 0, total: 26 },
  month: { since: "2026-12-11T00:00:00Z", pro: { used: 18, granted: 30, resetAt: "2027-01-11T00:00:00Z", ends: false }, packsUsed: 18 },
  ...over,
});
const entry = (over: Partial<UsageEntry> = {}): UsageEntry => ({
  id: 1, at: "2026-12-15T09:30:00Z", action: "exam", course: { id: "ml", short: "ML" },
  credits: -30, fromPro: 0, fromPacks: 30, fromPass: 0, refund: null, origin: { channel: "web", client: null }, ...over,
});

async function balance(a: UsageAccount, locale: "fr" | "en" = "fr") {
  const { UsageBalanceView } = await import("../app/compte/UsageAccount");
  return renderIntl(createElement(UsageBalanceView, { account: a }), locale);
}
async function history(entries: UsageEntry[], o: { hasMore?: boolean; failed?: boolean } = {}, locale: "fr" | "en" = "fr") {
  const { UsageHistoryView } = await import("../app/compte/UsageAccount");
  return renderIntl(createElement(UsageHistoryView, { entries, hasMore: !!o.hasMore, loading: false, failed: !!o.failed, onMore: () => {} }), locale);
}
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

test("Pro + packs : deux soldes séparés, jauge 18 / 30 et date de remise à zéro", async () => {
  const html = await balance(account());
  assert.match(html, /data-pocket="pro"[\s\S]*>12</);
  assert.match(html, /data-pocket="packs"[\s\S]*>14</);
  assert.match(html, /role="progressbar"[^>]*aria-valuemax="30"[^>]*aria-valuenow="18"/);
  assert.match(text(html), /Remise à 30 le 11 janvier 2027/);
  assert.match(text(html), /26 crédits disponibles au total/);
});

test("packs seuls : pas de jauge, et c'est dit : rien ne se remet à zéro", async () => {
  const html = await balance(account({ balance: { pro: 0, packs: 7, pass: 0, total: 7 }, month: { since: "2026-12-01T00:00:00Z", pro: null, packsUsed: 3 } }));
  assert.doesNotMatch(html, /progressbar/);
  assert.match(text(html), /sans abonnement Pro/);
  assert.match(text(html), /rien ne se remet à zéro/);
  assert.match(text(html), /depuis le 1 déc\. : 3 crédits/);
});

test("résiliation programmée : la date de fin, pas une remise à zéro", async () => {
  const html = await balance(account({ month: { since: "2026-12-11T00:00:00Z", pro: { used: 0, granted: 30, resetAt: "2027-01-11T00:00:00Z", ends: true }, packsUsed: 0 } }));
  assert.match(text(html), /s’arrête le 11 janvier 2027/);
});

test("propriétaire : « Illimité », aucune jauge ni solde chiffré", async () => {
  const html = await balance(account({ owner: true, balance: null, month: null }));
  assert.match(text(html), /Illimité/);
  assert.doesNotMatch(html, /progressbar|data-pocket/);
});

test("facturation coupée : rien n'est affiché", async () => {
  assert.equal(await balance(account({ billing: false, balance: null, month: null })), "");
});

test("historique : action, cours, coût signé, part Pro, remboursement apparié, origine", async () => {
  const html = await history([
    entry({ id: 3, action: "qcm", credits: -18, fromPro: 12, fromPacks: 6, origin: { channel: "mcp", client: "Claude" }, refund: { credits: 6, at: "2026-12-15T10:00:00Z", partial: true } }),
    entry({ id: 2, action: "drill", course: null, credits: -0.5, fromPro: 0, fromPacks: 0.5, origin: { channel: "mcp", client: null } }),
    entry({ id: 1, action: "purchase", course: null, credits: 40, fromPacks: 0, origin: null }),
  ], { hasMore: true });
  const t = text(html);
  assert.match(t, /Examen QCM · ML/);
  assert.match(t, /−18/);
  assert.match(t, /12 Pro · 6 packs/);
  assert.match(t, /Remboursé en partie : \+6 le 15 déc\./);
  assert.match(t, /depuis Claude/);
  assert.match(t, /depuis un assistant IA/);
  assert.match(t, /−0,5/);
  assert.match(t, /Achat de crédits/);
  assert.match(t, /\+40/);
  assert.match(t, /Voir plus/);
});

test("historique vide : une phrase qui dit ce qui apparaîtra ; pas de « Voir plus » sans suite", async () => {
  const html = await history([]);
  assert.match(html, /data-history-empty/);
  assert.doesNotMatch(text(html), /Voir plus/);
});

test("anglais : mêmes informations, traduites", async () => {
  const b = text(await balance(account(), "en"));
  assert.match(b, /Back to 30 on 11 January 2027/);
  assert.match(b, /Pack credits/);
  const h = text(await history([entry({ origin: { channel: "web", client: null }, refund: { credits: 30, at: "2026-12-15T10:00:00Z", partial: false } })], {}, "en"));
  assert.match(h, /Written exam · ML/);
  assert.match(h, /from the app/);
  assert.match(h, /Refunded: \+30/);
});
