import fs from "node:fs";
import path from "node:path";
import { userSlug } from "@/db/context";
import { dataRoot } from "@/lib/courses";
import { floatLimit, guardsActive, intLimit } from "@/lib/billing/env";
import { log } from "@/lib/metrics";
import { captureError } from "@/lib/observability";
import { refusal, type Refusal } from "@/lib/i18n/user-error";
import { purgePageCache } from "@/lib/page-cache";
import { storage } from "@/lib/storage";

/**
 * QUOTA DE STOCKAGE PAR UTILISATEUR + GARDE D'ESPACE LIBRE DU VOLUME.
 *
 * Les fichiers d'un compte vivent sous data/u/<slug>/ (cours créés depuis
 * l'interface : annales, sources, examens, captures ; artefacts personnels des
 * cours historiques). Les images de pages rendues n'y sont plus (lib/page-cache).
 *
 * Quota d'un compte, lié à ce qu'il a payé (audit du 14/11/2026, axe 2) :
 *  - base modeste pour un compte gratuit : STORAGE_QUOTA_MB (défaut 150 ;
 *    « unlimited » lève tout quota ; hors déploiement gardé, aucun plafond), au
 *    plus STORAGE_FREE_VOLUME_PERCENT (défaut 5) % du volume ;
 *  - + STORAGE_QUOTA_MB_PER_USD (défaut 100) Mo par dollar de revenu net sur 12
 *    mois glissants (lib/billing/revenue) ;
 *  - plafonné à STORAGE_QUOTA_MAX_MB (défaut 3072), que le propriétaire a d'office,
 *    et à STORAGE_ACCOUNT_MAX_VOLUME_PERCENT (défaut 20) % du volume par compte
 *    client : un payant ne remplit pas le disque de tous ;
 *  - jamais plus que la place utile du volume (hors marge d'espace libre).
 * Revenu illisible (base indisponible) : la base s'applique. En stockage objet
 * (lib/storage, STORAGE_S3_BUCKET), les bornes liées au volume tombent : seuls la
 * base, la croissance par le revenu et STORAGE_QUOTA_MAX_MB restent.
 *
 * Et quel que soit le compte, aucun envoi n'est accepté si le volume (en stockage
 * objet : le disque local du conteneur, qui reçoit la copie de chaque envoi) garde
 * moins de 10 % d'espace libre : un conteneur unique dont le disque est plein tombe
 * pour tout le monde. Avant de refuser, le cache des images de pages (régénérable,
 * lib/page-cache) est vidé et le volume mesuré de nouveau. Sans volume (stockage objet seul), le
 * disque mesuré est celui de la machine hôte, partagé avec d'autres : son pourcentage ne dit rien de
 * Cortex, seule compte la place absolue pour la copie d'un envoi (CONTAINER_MIN_FREE_BYTES). Contrôlé AVANT de lire ou d'écrire, sur la taille
 * annoncée (Content-Length) — la lecture réelle reste bornée par
 * lib/upload-limit.
 */

export const MiB = 1024 * 1024;
export const MIN_FREE_RATIO = 0.10;

export function storageMinFreeRatio(env: Partial<NodeJS.ProcessEnv> = process.env): number {
  const raw = env.STORAGE_MIN_FREE_PERCENT;
  if (raw == null || raw.trim() === "") return MIN_FREE_RATIO;
  const percent = Number(raw);
  return Number.isFinite(percent) && percent >= 0 && percent <= 100 ? percent / 100 : MIN_FREE_RATIO;
}

/** Base du quota (compte gratuit, avant la borne du volume) ; null = aucun quota. */
export function storageQuotaBytes(): number | null {
  const mb = intLimit("STORAGE_QUOTA_MB", 150);
  return mb === null ? null : mb * MiB;
}

type StatFs = (p: string) => { free: number; total: number };
let _statfs: StatFs | null = null;
/** (tests) remplace la mesure du disque ; null = mesure réelle. */
export function setStatfsForTests(fn: StatFs | null): void { _statfs = fn; }

function diskSpace(p: string): { free: number; total: number } | null {
  if (_statfs) return _statfs(p);
  try {
    const s = fs.statfsSync(p);
    return { free: Number(s.bavail) * Number(s.bsize), total: Number(s.blocks) * Number(s.bsize) };
  } catch { return null; }
}

/** Disque du dossier de données : le volume, ou en stockage objet le disque local du conteneur (cache). */
function volume(): { free: number; total: number } | null {
  const root = dataRoot();
  const disk = diskSpace(fs.existsSync(root) ? root : path.dirname(root));
  return disk && disk.total > 0 ? disk : null;
}

let _onVolume: boolean | null = null;
/** (tests) impose la présence d'un volume ; null = détection réelle. */
export function setOnVolumeForTests(v: boolean | null): void { _onVolume = v; }

/** Stockage objet sans volume : le dossier de données est sur le disque du conteneur, celui de `/`. */
function onContainerDisk(): boolean {
  if (storage().kind !== "s3") return false;
  if (_onVolume !== null) return !_onVolume;
  try {
    const root = dataRoot();
    return fs.statSync(fs.existsSync(root) ? root : path.dirname(root)).dev === fs.statSync("/").dev;
  } catch { return false; }
}

/** Place exigée d'un envoi sur le disque du conteneur, une fois sa copie écrite. */
export const CONTAINER_MIN_FREE_BYTES = 512 * MiB;

/** Espace du volume de données (octets libres et total), ou null hors mesure (sans volume) : lu par le bilan d'exploitation. */
export function volumeSpace(): { free: number; total: number } | null {
  return onContainerDisk() ? null : volume();
}

/** Marge d'espace libre exigée d'un envoi (fraction du volume). */
function minFreeRatio(): number {
  return _statfs ? MIN_FREE_RATIO : storageMinFreeRatio();
}

/**
 * Quota de stockage de CE compte (octets), lié à son revenu net — cf. l'en-tête.
 * null = aucun quota (STORAGE_QUOTA_MB=unlimited, ou dev sans garde-fous).
 */
export async function storageQuotaBytesFor(userId: string): Promise<number | null> {
  const base = storageQuotaBytes();
  if (base === null) return null;
  // Stockage objet : les fichiers ne sont plus bornés par un volume, les parts
  // « % du volume » ne s'appliquent plus (le disque local n'est qu'un cache).
  const disk = storage().kind === "local" ? volume() : null;
  const usable = disk ? Math.floor((1 - minFreeRatio()) * disk.total) : Infinity;
  const maxMb = intLimit("STORAGE_QUOTA_MAX_MB", 3072);
  const max = maxMb === null ? Infinity : Math.max(base, maxMb * MiB);
  const { isOwner } = await import("@/lib/billing/owner");
  let quota: number;
  if (await isOwner(userId)) quota = max;
  else {
    const percent = floatLimit("STORAGE_FREE_VOLUME_PERCENT", 5);
    const freeBase = disk && percent !== null ? Math.min(base, Math.floor((percent / 100) * disk.total)) : base;
    let netUsd = 0;
    if (guardsActive()) {
      try {
        const { accountRevenue } = await import("@/lib/billing/revenue");
        netUsd = Math.max(0, (await accountRevenue(userId)).netUsd);
      } catch { /* revenu illisible : la base s'applique */ }
    }
    const perUsd = floatLimit("STORAGE_QUOTA_MB_PER_USD", 100);
    const growth = netUsd <= 0 ? 0 : perUsd === null ? Infinity : Math.floor(perUsd * netUsd * MiB);
    const share = floatLimit("STORAGE_ACCOUNT_MAX_VOLUME_PERCENT", 20);
    const shareCap = disk && share !== null ? Math.max(freeBase, Math.floor((Math.min(100, share) / 100) * disk.total)) : Infinity;
    quota = Math.min(max, shareCap, freeBase + growth);
  }
  quota = Math.min(quota, usable);
  return Number.isFinite(quota) ? quota : null;
}

/** Taille totale (octets) des fichiers d'un utilisateur sous data/u/<slug>/ (disque ou seau). */
export async function userStorageBytes(userId: string): Promise<number> {
  return storage().usageBytes(path.join(dataRoot(), "u", userSlug(userId)));
}

export type StorageRefusal = Refusal<413>;

/**
 * Volume plein = panne pour tout le monde : Sentry est prévenu, une fois par heure et par
 * process au plus (un refus par envoi noierait l'alerte). Le quota d'UN compte n'alerte pas.
 */
const VOLUME_ALERT_EVERY_MS = 3600_000;
let lastVolumeAlert = 0;
function alertVolumeFull(d: { free: number; total: number }, incomingBytes: number): void {
  log("error", "storage.volume_full", { freeBytes: d.free, totalBytes: d.total, incomingBytes });
  const now = Date.now();
  if (now - lastVolumeAlert < VOLUME_ALERT_EVERY_MS) return;
  lastVolumeAlert = now;
  const pct = Math.round((d.free / d.total) * 1000) / 10;
  captureError(new Error(`Volume presque plein : ${pct} % libre, envois et générations refusés`), { area: "storage", alert: "volume_full" });
}
/**
 * Volume sous le DOUBLE de la marge (20 % libres par défaut) : rien n'est encore refusé, mais
 * Sentry prévient (une alerte par 6 h) pour agrandir le volume avant que les envois soient
 * refusés à tout le monde, payants compris (audit fuites I7).
 */
let lastVolumeLowAlert = 0;
function warnVolumeLow(d: { free: number; total: number }): void {
  if (d.free / d.total >= 2 * minFreeRatio()) return;
  const now = Date.now();
  if (now - lastVolumeLowAlert < 6 * 3600_000) return;
  lastVolumeLowAlert = now;
  const pct = Math.round((d.free / d.total) * 1000) / 10;
  captureError(new Error(`Volume à ${pct} % libre : agrandir le volume avant ${Math.round(minFreeRatio() * 100)} %, où les envois seront refusés`), { area: "storage", alert: "volume_low" });
}

/** (tests) réarme les alertes de volume (plein, bas). */
export function resetVolumeAlertForTests(): void { lastVolumeAlert = 0; lastVolumeLowAlert = 0; }

/**
 * Marge absolue exigée pour une GÉNÉRATION (quelques artefacts : PDF d'examen,
 * corrigé, figures). La règle des 10 % convient à un ENVOI — on refuse d'ajouter
 * un gros fichier sur un volume qui se remplit — mais l'appliquer à la
 * génération bloquerait tout le monde, y compris un compte qui vient de payer,
 * dès que le volume est rempli par l'usage normal (5 Go / 150 Mo par compte =
 * une trentaine de comptes suffisent). Ici : refuser seulement quand il n'y a
 * vraiment plus de place pour écrire.
 */
export const GENERATION_MIN_FREE_BYTES = 64 * 1024 * 1024;

/**
 * Peut-on accepter `incomingBytes` de plus pour cet utilisateur ? null = oui ;
 * sinon un refus 413 avec la raison (quota du compte, ou volume presque plein).
 */
export async function checkStorage(
  userId: string,
  incomingBytes: number,
  opts: { minFreeBytes?: number; what?: "produce_exam" } = {},
): Promise<StorageRefusal | null> {
  // Envoi : 10 % du volume (on protège la marge). Génération : une marge
  // ABSOLUE (cf. GENERATION_MIN_FREE_BYTES) — sinon un volume rempli par
  // l'usage payé priverait tous les comptes de génération.
  const container = onContainerDisk();
  const minFree = opts.minFreeBytes ?? (container ? CONTAINER_MIN_FREE_BYTES : null);
  const tooFull = (d: { free: number; total: number }) => {
    const freeAfter = d.free - Math.max(0, incomingBytes);
    return minFree != null ? freeAfter < minFree : freeAfter / d.total < minFreeRatio();
  };
  let disk = volume();
  if (disk && tooFull(disk)) {
    // Le cache des pages se régénère : il part avant qu'un envoi soit refusé.
    const freed = purgePageCache();
    if (freed > 0) {
      log("warn", "storage.page_cache_purged", { freedBytes: freed });
      disk = volume();
    }
  }
  if (disk) {
    if (tooFull(disk)) {
      alertVolumeFull(disk, incomingBytes);
      return refusal(413, opts.what === "produce_exam" ? "storage_server_full_exam" : "storage_server_full_upload");
    }
    if (!container) warnVolumeLow(disk);
  }
  return (await accountRoom(userId))(incomingBytes);
}

/**
 * Le quota du compte, mesuré UNE fois, pour juger plusieurs tailles d'affilée (plan d'un envoi de
 * dossier, lib/push/plan). Ne dit rien de l'espace du volume, que checkStorage contrôle à l'envoi.
 */
export async function accountRoom(userId: string): Promise<(incomingBytes: number) => StorageRefusal | null> {
  const quota = await storageQuotaBytesFor(userId);
  if (quota === null) return () => null;
  const used = await userStorageBytes(userId);
  const mb = (n: number) => Math.round(n / MiB);
  return (incomingBytes) => (used + Math.max(0, incomingBytes) > quota ? refusal(413, "storage_quota_reached", { usedMb: mb(used), quotaMb: mb(quota) }) : null);
}

/** Taille annoncée d'une requête (Content-Length), 0 si absente. */
export function declaredBytes(req: Request): number {
  const raw = req.headers.get("content-length");
  return raw && /^\d+$/.test(raw.trim()) ? Number(raw) : 0;
}
