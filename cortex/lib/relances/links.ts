import { createHmac, timingSafeEqual } from "node:crypto";
import type { Category } from "./types";

/**
 * RELANCES, les liens des mails : la redirection du clic (vers un chemin INTERNE seulement) et la
 * désinscription sans connexion. Jetons « corps.signature » en base64url, HMAC-SHA256 avec une clé
 * dérivée d'AUTH_SECRET (déjà posée en prod) ; sans AUTH_SECRET, aucun lien n'est signé et la tâche
 * d'envoi ne part pas. Le type du jeton est dans la signature : un jeton de clic ne désinscrit pas.
 * Pas d'expiration : un vieux mail doit pouvoir désinscrire (RFC 8058).
 */

type Env = Partial<Record<string, string | undefined>>;
type Kind = "clic" | "desinscription";

function secret(env: Env): Buffer | null {
  const s = env.AUTH_SECRET;
  return s ? createHmac("sha256", s).update("cortex-relances-liens-v1").digest() : null;
}

function sign(kind: Kind, body: string, key: Buffer): string {
  return createHmac("sha256", key).update(`${kind}.${body}`).digest("base64url");
}

function seal(kind: Kind, payload: Record<string, string>, env: Env): string | null {
  const key = secret(env);
  if (!key) return null;
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${body}.${sign(kind, body, key)}`;
}

function open(kind: Kind, token: string, env: Env): Record<string, unknown> | null {
  const key = secret(env);
  const m = /^([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(token ?? "");
  if (!key || !m) return null;
  const a = Buffer.from(m[2]);
  const b = Buffer.from(sign(kind, m[1], key));
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const v: unknown = JSON.parse(Buffer.from(m[1], "base64url").toString("utf8"));
    return v && typeof v === "object" ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * Le chemin s'il est INTERNE à l'app (« /… »), sinon null : toute URL avec schéma, tout chemin qui
 * commence par « // » ou « /\ » (le navigateur y lit un autre site), tout caractère de contrôle ou
 * séparateur encodé ambigu est refusé. Vérifié à la signature ET à la redirection.
 */
export function internalPath(p: string): string | null {
  if (typeof p !== "string" || !p.startsWith("/") || p.length > 512) return null;
  if (/^\/[\\/]/.test(p) || /[\u0000-\u001f\u007f\\]/.test(p) || /%(2f|5c|00|0a|0d|09)/i.test(p)) return null;
  try {
    const base = "https://cortex.invalid";
    const u = new URL(p, base);
    return u.origin === base ? p : null;
  } catch {
    return null;
  }
}

export function clickToken(c: { key: string; path: string }, env: Env = process.env): string | null {
  return internalPath(c.path) ? seal("clic", { k: c.key, p: c.path }, env) : null;
}

export function readClickToken(token: string, env: Env = process.env): { key: string; path: string } | null {
  const v = open("clic", token, env);
  if (!v || typeof v.k !== "string" || typeof v.p !== "string") return null;
  const path = internalPath(v.p);
  return path ? { key: v.k, path } : null;
}

/** Catégories qui se refusent par lien (le service n'a pas de désinscription : il ne vit que d'un fait de l'étudiant). */
export type UnsubCategory = Exclude<Category, "service">;
export type UnsubLink = { userId: string; category: UnsubCategory; locale: "fr" | "en" };
const UNSUB: ReadonlySet<string> = new Set(["conseil", "rappel", "offre"]);

export function unsubToken(u: { userId: string; category: Category; locale: "fr" | "en" }, env: Env = process.env): string | null {
  return UNSUB.has(u.category) ? seal("desinscription", { u: u.userId, c: u.category, l: u.locale }, env) : null;
}

export function readUnsubToken(token: string, env: Env = process.env): UnsubLink | null {
  const v = open("desinscription", token, env);
  if (!v || typeof v.u !== "string" || !v.u || typeof v.c !== "string" || !UNSUB.has(v.c)) return null;
  return { userId: v.u, category: v.c as UnsubCategory, locale: v.l === "en" ? "en" : "fr" };
}
