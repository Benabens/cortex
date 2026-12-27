import path from "node:path";
import { authGet, authRun } from "@/db/auth-store";
import { runWithCourse } from "@/db/client";
import { runWithUser, userSlug } from "@/db/context";
import { nowStr, q } from "@/db/q";
import { coursePaths, dataRoot, ensureCoursesLoaded, getCourse, listCourses } from "@/lib/courses";
import { log } from "@/lib/metrics";
import { purgePdfPages } from "@/lib/page-cache";
import { coursePathOf, settleOriginals, sha256, transitHours } from "@/lib/originals/intake";
import { originalsPolicy, originalsRuleActive, type OriginalsPolicy } from "@/lib/originals/policy";
import { isIndexed, localOriginals, recordLocal, recordTransit } from "@/lib/originals/registry";
import { storage } from "@/lib/storage";

/**
 * RÉTENTION DES ORIGINAUX D'UN COMPTE QUI N'EST PLUS (OU PAS) PREMIUM — règle annoncée :
 * les originaux déjà rangés dans le cloud y restent RETENTION_DAYS (30) jours après la fin du
 * Premium (lib/originals/policy, `cloudUntil`), puis sont supprimés ; leur index reste, et le
 * fichier peut être renvoyé depuis l'ordinateur. Un compte qui n'a jamais été Premium et avait des
 * fichiers d'avant la règle : 30 jours après l'entrée en vigueur de la règle (app_meta
 * `originals_rule_since`, posé au premier passage). Les examens générés par Cortex ne sont pas
 * des originaux : ils restent. Le passage est horaire, sur chaque instance (le transit est sur
 * son disque) ; il est idempotent, et saute un cours dont un job tourne.
 *
 * La suppression des fichiers déjà dans le cloud est armée à part (ORIGINALS_PURGE=1) : sans elle,
 * rien n'est annoncé ni supprimé, et le délai de 30 jours ne court qu'à partir de l'armement. Le
 * transit des nouveaux envois d'un gratuit, lui, suit la règle (lib/originals/policy).
 */

export const RETENTION_DAYS = 30;
const DAY_MS = 86400_000;
const RULE_KEY = "originals_rule_since";
const TICK_MS = 3600_000;

const parse = (s: string) => Date.parse(`${s.slice(0, 19).replace(" ", "T")}Z`);
const stamp = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace("T", " ");

/** Suppression des originaux déjà dans le cloud des comptes gratuits armée (ORIGINALS_PURGE=1). */
export function cloudPurgeArmed(env: Partial<NodeJS.ProcessEnv> = process.env): boolean {
  return env.ORIGINALS_PURGE?.trim() === "1" && originalsRuleActive(env);
}

/** Date d'entrée en vigueur de la purge (posée une fois, au premier appel une fois armée). */
export async function ruleSince(now: string = nowStr()): Promise<string | null> {
  if (!cloudPurgeArmed()) return null;
  await authRun(`INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO NOTHING`, RULE_KEY, now);
  return (await authGet<{ value: string }>(`SELECT value FROM app_meta WHERE key = ?`, RULE_KEY))?.value ?? now;
}

/** Jour où les originaux encore dans le cloud d'un compte gratuit sont supprimés ; null = jamais (Premium). */
export function purgeDate(policy: OriginalsPolicy, since: string | null): string | null {
  if (policy.home !== "local" || !since) return null;
  const base = [policy.cloudUntil, since].filter((d): d is string => !!d).sort().at(-1)!;
  return stamp(parse(base) + RETENTION_DAYS * DAY_MS);
}

/** Ce que l'interface annonce à un compte : où vont ses originaux, et jusqu'à quand le cloud les garde. */
export type OriginalsNotice = {
  home: OriginalsPolicy["home"]; reason: OriginalsPolicy["reason"]; wasPremium: boolean; purgeOn: string | null;
  /** Heures de transit au plus d'un original de compte gratuit (FREE_TRANSIT_HOURS). */
  transitHours: number;
};

export async function originalsNotice(userId: string): Promise<OriginalsNotice> {
  const policy = await originalsPolicy(userId);
  const purgeOn = policy.home === "local" ? purgeDate(policy, await ruleSince().catch(() => null)) : null;
  return { home: policy.home, reason: policy.reason, wasPremium: !!policy.cloudUntil, purgeOn, transitHours: transitHours() };
}

/**
 * État des originaux du cours courant pour la page Sources : où vont les nouveaux fichiers, ceux
 * restés sur l'ordinateur, et combien attendent encore leur suppression du cloud (fin du Premium).
 */
export async function courseOriginals(userId: string, courseId: string): Promise<OriginalsNotice & { onComputer: string[]; cloudFiles: number }> {
  const notice = await originalsNotice(userId);
  const rows = await localOriginals();
  const onComputer = rows.filter((o) => o.state === "local").map((o) => o.path);
  let cloudFiles = 0;
  if (notice.home === "local" && notice.purgeOn && !getCourse(courseId).paths) {
    const known = new Set(rows.map((o) => o.path));
    await q.ensureTable("sources");
    cloudFiles = (await q.all<{ path: string }>(`SELECT DISTINCT path FROM sources`)).filter((r) => !known.has(r.path)).length;
  }
  return { ...notice, onComputer, cloudFiles };
}

type CourseReport = { transitPurged: number; cloudPurged: number };

/** Supprime les originaux du cloud du cours courant ; garde au registre ceux qui ont un index. */
async function purgeCloudOriginals(courseId: string): Promise<number> {
  const { refsDir, contentRoot, uploadsDir } = coursePaths(courseId);
  const inTransit = new Set((await localOriginals("transit")).map((o) => o.path));
  let n = 0;
  for (const dir of [refsDir, contentRoot, uploadsDir]) {
    for (const f of await storage().list(dir)) {
      const coursePath = coursePathOf(courseId, f.path);
      // Arrivé depuis, pas encore au registre : le disque ou le seau le disent.
      if ((coursePath && inTransit.has(coursePath)) || (await storage().isTransit(f.path))) continue;
      if (coursePath && !coursePath.startsWith("uploads/")) {
        const indexed = await isIndexed(coursePath);
        const data = indexed ? await storage().read(f.path) : null;
        if (data) {
          await recordLocal({
            path: coursePath, name: path.basename(f.path), sha256: sha256(data),
            size: data.length, origin: "purge",
          });
        }
      }
      await storage().remove(f.path);
      if (coursePath?.startsWith("refs/")) purgePdfPages(courseId, path.basename(f.path));
      n++;
    }
  }
  return n;
}

/** Un passage sur les cours d'un compte : transit échu, puis cloud échu. */
export async function sweepAccount(userId: string, now: string = nowStr()): Promise<CourseReport> {
  const out: CourseReport = { transitPurged: 0, cloudPurged: 0 };
  const policy = await originalsPolicy(userId, now);
  if (policy.home !== "local") return out;
  const due = purgeDate(policy, await ruleSince(now));
  const cloudDue = !!due && now >= due;
  for (const c of listCourses().filter((x) => x.ownerUserId === userId && !x.paths)) {
    await runWithUser(userId, () => runWithCourse(c.id, async () => {
      const { activeJob } = await import("@/lib/jobs");
      if (await activeJob()) return;
      // Lot de `cortex push` pas encore indexé (commande coupée, quota d'imports du jour) : il le sera.
      const { holdsTransit } = await import("@/lib/push/batch");
      if (await holdsTransit(userId, c.id)) return;
      const settled = await settleOriginals({ after: "expiry", now });
      out.transitPurged += settled.purged + settled.dropped;
      // Relu cours par cours : un paiement arrivé pendant le passage garde les originaux.
      if (cloudDue && (await originalsPolicy(userId, now)).home === "local") out.cloudPurged += await purgeCloudOriginals(c.id);
    }));
  }
  return out;
}

/**
 * Transit partagé (préfixe `_transit/` du seau) : ce qu'aucun passage par compte ne réglerait. Un objet plus
 * vieux que le transit et sans ligne « en transit » au registre est un reste (conteneur mort entre
 * l'envoi et l'inscription, cours ou compte supprimé pendant un envoi). Son cours existe : il est d'abord
 * inscrit (`transit`, une échéance de plus pour être lu ; `local` et effacé si l'index en vient déjà). Plus de
 * cours : effacé. Aucun cours du tout en base : mauvaise base, rien ne bouge. Celui d'un compte devenu Premium,
 * qu'aucun job n'a relu depuis, part au cloud. Les autres suivent leur ligne (sweepAccount). Passe aussi
 * quand le réglage a été coupé : le préfixe se vide quand même.
 */
export async function sweepSharedTransit(now: string = nowStr()): Promise<number> {
  const limit = parse(now) - Math.max(1, transitHours()) * 3600_000;
  const old = (await storage().transitObjects()).filter((f) => f.mtimeMs < limit);
  if (!old.length) return 0;
  const byCourse = new Map(listCourses().filter((c) => !c.paths).map((c) => [`u/${userSlug(c.ownerUserId)}/${c.id}`, c]));
  if (!byCourse.size) {
    log("error", "originals.sweep_no_course", { objects: old.length });
    return 0;
  }
  const groups = new Map<string, string[]>();
  for (const f of old) {
    const dir = path.relative(dataRoot(), f.path).split(path.sep).slice(0, 3).join("/");
    groups.set(dir, [...(groups.get(dir) ?? []), f.path]);
  }
  let n = 0;
  for (const [dir, files] of groups) {
    const c = byCourse.get(dir);
    if (!c) {
      if (await authGet(`SELECT 1 AS one FROM courses WHERE id = ?`, dir.split("/")[2] ?? "")) continue; // catalogue en retard
      for (const f of files) if (await storage().dropTransit(f, limit)) n++;
      continue;
    }
    await runWithUser(c.ownerUserId, () => runWithCourse(c.id, async () => {
      const known = new Map((await localOriginals()).map((o) => [o.path, o.state]));
      let waiting = false;
      for (const f of files) {
        const coursePath = coursePathOf(c.id, f);
        const state = coursePath ? known.get(coursePath) : undefined;
        if (state === "transit") { waiting = true; continue; }
        if (coursePath && !state) {
          const data = await storage().read(f);
          const facts = data && { path: coursePath, name: path.basename(f), sha256: sha256(data), size: data.length, origin: "upload" as const };
          if (facts && (await isIndexed(coursePath))) await recordLocal(facts);
          else if (facts && storage().sharedTransit) { await recordTransit(facts); continue; }
        }
        if (await storage().dropTransit(f, limit)) n++;
      }
      if (!waiting || (await originalsPolicy(c.ownerUserId, now)).home !== "cloud") return;
      const { activeJob } = await import("@/lib/jobs");
      if (!(await activeJob())) await settleOriginals({ after: "expiry", now });
    }));
  }
  return n;
}

/** Tous les comptes propriétaires d'un cours. */
export async function sweepOriginals(now: string = nowStr()): Promise<CourseReport> {
  const out: CourseReport = { transitPurged: 0, cloudPurged: 0 };
  if (!originalsRuleActive()) return out;
  await ensureCoursesLoaded(); // catalogue revalidé : un cours créé par un autre processus compte
  for (const userId of new Set(listCourses().filter((c) => !c.paths).map((c) => c.ownerUserId))) {
    try {
      const r = await sweepAccount(userId, now);
      out.transitPurged += r.transitPurged;
      out.cloudPurged += r.cloudPurged;
    } catch (e) {
      log("error", "originals.sweep_failed", { user: userId, message: e instanceof Error ? e.message.slice(0, 200) : String(e) });
    }
  }
  try {
    out.transitPurged += await sweepSharedTransit(now);
  } catch (e) {
    log("error", "originals.sweep_failed", { shared: true, message: e instanceof Error ? e.message.slice(0, 200) : String(e) });
  }
  if (out.transitPurged || out.cloudPurged) log("info", "originals.sweep", out);
  return out;
}

/** Démarre le passage horaire (une minuterie par process). null sans la règle. */
export function startOriginalsSweep(): NodeJS.Timeout | null {
  const g = globalThis as { __cortexOriginalsTimer?: NodeJS.Timeout };
  if (g.__cortexOriginalsTimer) clearInterval(g.__cortexOriginalsTimer);
  if (!originalsRuleActive()) return null;
  const tick = () => void sweepOriginals().catch((e) => log("error", "originals.sweep_failed", { message: e instanceof Error ? e.message.slice(0, 200) : String(e) }));
  setTimeout(tick, 120_000).unref?.();
  g.__cortexOriginalsTimer = setInterval(tick, TICK_MS);
  g.__cortexOriginalsTimer.unref?.();
  return g.__cortexOriginalsTimer;
}
