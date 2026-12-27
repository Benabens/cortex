import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import type { CourseFiles, FileEntry, FileStat, PutOptions, ServeOptions } from "@/lib/storage";
import { isNotFound, isTaken, type ObjectBucket, type S3Object } from "@/lib/storage/bucket";
import { evictLocalCopies, holdLocalFiles, type EvictReport } from "@/lib/storage/cache-evict";
import { parseRange, rangedResponse, serveLocalFile } from "@/lib/storage/http";
import { TRANSIT_PREFIX, isObjectStored, relativeToRoot } from "@/lib/storage/keys";
import { statLocal, walkFiles, writeLocal } from "@/lib/storage/local";
import { clearSynced, isSynced, markSynced } from "@/lib/storage/synced";
import { clearTransit, inTransit, markTransit, transitFiles } from "@/lib/storage/transit";

/**
 * ADAPTATEUR SEAU : le seau fait foi, le dossier de données local en est le cache.
 *
 * Écriture : envoi au seau, PUIS copie locale (un envoi raté ne laisse pas de
 * fichier qui aurait l'air présent). La copie locale est datée APRÈS l'envoi :
 * elle n'est pas plus vieille que l'objet, donc jamais retéléchargée pour rien.
 *
 * Lecture : le seau d'abord ; un fichier absent du seau mais présent sur le disque
 * est un fichier qu'un worker du MÊME conteneur vient d'écrire et dont l'envoi
 * n'est pas fini (le job passe « terminé » juste avant) : il est lu sur le disque.
 * Exception, avec le transit partagé seulement (deux conteneurs possibles) : une copie que le seau
 * a eue, inchangée depuis (lib/storage/synced), vient d'un objet supprimé par un autre conteneur.
 * Elle est ignorée, et effacée au rapatriement, sauf si le seau semble vidé ou mal désigné.
 *
 * withLocalDir : rapatrie ce qui manque ou a changé dans le seau (taille, ou objet
 * plus récent que la copie), photographie le disque, lance le moteur, puis renvoie
 * tout fichier nouveau ou modifié et supprime du seau ce que le moteur a effacé.
 * Le rapatriement n'efface jamais un fichier écrit ici et pas encore envoyé : un autre
 * job du même conteneur peut être en train de le finir.
 *
 * Transit partagé (STORAGE_TRANSIT=bucket, lib/storage/transit) : un original en transit
 * vit sous `_transit/<clé>`. Un fichier gardé de même nom passe toujours avant lui.
 */

export type S3StoreOptions = {
  bucket: ObjectBucket;
  /** Dossier de données local (cache), même arborescence que les clés. */
  root: string;
  /** Préfixe des clés ("" ou « x/ »). */
  prefix: string;
  /** Navigation vers un PDF → URL présignée. */
  presign: boolean;
  /** Originaux en transit partagés par le seau (STORAGE_TRANSIT=bucket). Défaut : ce disque seulement. */
  sharedTransit?: boolean;
};

const PRESIGN_TTL_SEC = 300;
const PARALLEL = 8;

const MIME: Record<string, string> = {
  pdf: "application/pdf", html: "text/html", htm: "text/html", txt: "text/plain", md: "text/plain",
  tex: "text/plain", c: "text/plain", h: "text/plain", json: "application/json", csv: "text/csv",
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml",
  zip: "application/zip",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};
export const contentTypeOf = (file: string) => MIME[path.extname(file).slice(1).toLowerCase()] ?? "application/octet-stream";

/** Dernier instant de la seconde d'un LastModified (tronqué à la seconde). */
const latest = (d: Date) => d.getTime() + 999;

/**
 * Version exacte d'un fichier du disque ; null s'il n'y est pas. Toute réécriture la change (ctime à la
 * nanoseconde), même à taille et date égales : c'est elle qu'on compare juste avant d'effacer ou d'écraser.
 */
function versionOf(file: string): string | null {
  try {
    const s = fs.statSync(file, { bigint: true });
    return `${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`;
  } catch { return null; }
}

/** Un fichier, ou tous ceux d'un dossier. */
function localFiles(abs: string): FileEntry[] {
  const one = statLocal(abs);
  return one ? [{ path: abs, ...one }] : walkFiles(abs);
}

/** Exécute `fn` sur chaque élément, au plus `n` à la fois. */
async function eachLimit<T>(items: T[], n: number, fn: (x: T) => Promise<void>): Promise<void> {
  let i = 0;
  const workers = Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) await fn(items[i++]);
  });
  await Promise.all(workers);
}

export class S3Store implements CourseFiles {
  readonly kind = "s3" as const;
  private readonly bucket: ObjectBucket;
  private readonly root: string;
  private readonly prefix: string;
  private readonly presign: boolean;
  readonly sharedTransit: boolean;

  constructor(opts: S3StoreOptions) {
    this.bucket = opts.bucket;
    this.root = path.resolve(opts.root);
    this.prefix = opts.prefix;
    this.presign = opts.presign;
    this.sharedTransit = opts.sharedTransit ?? false;
  }

  /** Clé d'un fichier de cours ; null = fichier purement local (hors données, cache, base). */
  private keyOf(file: string): string | null {
    const rel = relativeToRoot(this.root, file);
    return rel && isObjectStored(rel) ? this.prefix + rel : null;
  }

  /** Clé de transit d'un fichier ; null sans transit partagé, ou pour un fichier purement local. */
  private transitKeyOf(file: string): string | null {
    const key = this.sharedTransit ? this.keyOf(file) : null;
    return key && this.prefix + TRANSIT_PREFIX + key.slice(this.prefix.length);
  }

  /** Chemin local d'une clé du seau ; null = clé hors arborescence (« .. », vide) : jamais écrite. */
  private localOf(key: string, prefix = this.prefix): string | null {
    const parts = key.slice(prefix.length).split("/");
    if (!key.startsWith(prefix) || parts.some((p) => p === "" || p === "." || p === "..")) return null;
    return path.join(this.root, ...parts);
  }

  /** Objets du seau sous `key` (la clé elle-même, ou ce qui est rangé dessous). */
  private async objectsUnder(key: string): Promise<S3Object[]> {
    return (await this.bucket.list(key)).filter((o) => o.key === key || o.key.startsWith(`${key}/`));
  }

  /** Originaux en transit sous `target`, avec leur chemin local. */
  private async transitUnder(target: string): Promise<(S3Object & { dest: string })[]> {
    const key = this.transitKeyOf(target);
    if (!key) return [];
    return (await this.objectsUnder(key)).flatMap((o) => {
      const dest = this.localOf(o.key, this.prefix + TRANSIT_PREFIX);
      return dest ? [{ ...o, dest }] : [];
    });
  }

  /** L'objet d'un fichier : le fichier gardé, sinon l'original en transit. */
  private async locate(file: string): Promise<{ key: string; size: number; lastModified: Date; transit: boolean } | null> {
    const key = this.keyOf(file);
    const kept = key ? await this.bucket.head(key) : null;
    if (key && kept) return { key, ...kept, transit: false };
    const transitKey = this.transitKeyOf(file);
    const moving = transitKey ? await this.bucket.head(transitKey) : null;
    return transitKey && moving ? { key: transitKey, ...moving, transit: true } : null;
  }

  /**
   * Copie, inchangée, d'un objet que le seau a eu. Jugé seulement avec le transit partagé : sans lui un seul
   * conteneur écrit, un fichier du disque absent du seau est toujours lu et jamais effacé.
   */
  private isCopy(file: string): boolean {
    return this.sharedTransit && isSynced(this.root, file, statLocal(file));
  }

  /** Repère une copie (lib/storage/synced) ; rien sans transit partagé. */
  private mark(file: string): void {
    if (this.sharedTransit) markSynced(this.root, file);
  }

  /** Copies de `files` (absentes d'un listage) que le seau n'a vraiment plus, avec la version jugée. */
  private async outdated(files: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    await eachLimit(files, PARALLEL, async (f) => {
      const version = versionOf(f);
      if (version && this.isCopy(f) && !(await this.locate(f))) out.set(f, version);
    });
    return out;
  }

  /**
   * Efface du disque les copies que le seau n'a plus. Un seau vidé, un autre seau ou un préfixe changé
   * donnent la même absence : si le cours n'a plus aucun objet, ou si plus de la moitié de ses copies
   * manquent à la fois, rien n'est effacé et c'est dit. Dans le doute, un fichier de trop.
   */
  private async dropOutdated(unlisted: string[]): Promise<void> {
    const courses = new Map<string, [string, string][]>();
    for (const [f, version] of await this.outdated(unlisted)) {
      const parts = relativeToRoot(this.root, f)!.split("/");
      const course = parts.slice(0, parts[0] === "u" ? 3 : 1).join("/");
      courses.set(course, [...(courses.get(course) ?? []), [f, version]]);
    }
    for (const [course, files] of courses) {
      const dir = path.join(this.root, ...course.split("/"));
      const listed = new Set([
        ...(await this.objectsUnder(this.prefix + course)).map((o) => this.localOf(o.key)),
        ...(await this.transitUnder(dir)).map((o) => o.dest),
      ]);
      const copies = localFiles(dir).filter((f) => this.isCopy(f.path));
      const missing = copies.filter((f) => !listed.has(f.path)).length;
      if (!listed.size || missing * 2 > copies.length) {
        console.error(`[storage] ${course} : ${missing} copie(s) locale(s) sur ${copies.length} absente(s) du seau (${listed.size} objet(s)). Rien n'est effacé : seau vidé, ou STORAGE_S3_BUCKET / STORAGE_S3_PREFIX changés ?`);
        continue;
      }
      // Rien d'asynchrone entre la vérification et l'effacement : réécrit depuis, il reste.
      for (const [f, version] of files) if (versionOf(f) === version && this.isCopy(f)) this.dropLocal(f);
    }
  }

  /** L'objet a-t-il exactement ce contenu ? */
  private async holds(key: string, body: Buffer): Promise<boolean> {
    try { return (await this.bucket.get(key)).equals(body); } catch (e) { if (isNotFound(e)) return false; throw e; }
  }

  /**
   * Envoi si la clé est libre ; false si elle est prise. Une clé refusée qui contient déjà ces octets est la
   * nôtre : le premier envoi a abouti, sa réponse s'est perdue et le SDK l'a rejoué.
   */
  private async putIfAbsent(key: string, body: Buffer, file: string): Promise<boolean> {
    try {
      await this.bucket.put(key, body, contentTypeOf(file), { ifAbsent: true });
      return true;
    } catch (e) {
      if (!isTaken(e)) throw e;
      return this.holds(key, body);
    }
  }

  private dropLocal(file: string): void {
    fs.rmSync(file, { force: true });
    clearSynced(this.root, file);
    clearTransit(this.root, file);
  }

  /** Date la copie locale de l'instant présent : jamais plus vieille que l'objet envoyé. */
  private touch(file: string): void {
    const now = new Date();
    try { fs.utimesSync(file, now, now); } catch { /* disparu entre-temps */ }
  }

  async put(file: string, body: Buffer | Uint8Array | string, opts: PutOptions = {}) {
    const key = this.keyOf(file);
    if (!key) return writeLocal(file, body, opts.exclusive);
    const transitKey = this.transitKeyOf(file);
    if (opts.localOnly && transitKey) return this.putSharedTransit(file, key, transitKey, body, opts.exclusive);
    if (opts.localOnly) {
      // Transit : jamais au seau. Un nom déjà pris dans le seau reste pris (pas d'écrasement Premium).
      if (opts.exclusive && (await this.bucket.head(key))) return false;
      // Repère AVANT le fichier : aucun job en cours ne le voit sans repère (lib/storage/transit).
      const fresh = !inTransit(this.root, file);
      markTransit(this.root, file);
      const ok = writeLocal(file, body, opts.exclusive);
      if (!ok && fresh) clearTransit(this.root, file);
      return ok;
    }
    if (opts.exclusive) {
      if (await this.locate(file)) return false;
      // Le disque tranche entre deux écritures concurrentes du même conteneur (O_EXCL), le seau
      // entre deux conteneurs (If-None-Match).
      if (!writeLocal(file, body, true)) return false;
      const mine = versionOf(file);
      let sent = false;
      try {
        sent = await this.putIfAbsent(key, Buffer.from(body), file);
      } finally {
        // Seulement le fichier qu'on vient d'écrire : réécrit depuis, il n'est plus à nous.
        if (!sent && versionOf(file) === mine) try { fs.unlinkSync(file); } catch { /* déjà parti */ }
      }
      if (!sent) return false;
      this.touch(file);
      this.mark(file);
      clearTransit(this.root, file);
      return true;
    }
    await this.bucket.put(key, Buffer.from(body), contentTypeOf(file));
    writeLocal(file, body);
    this.mark(file);
    clearTransit(this.root, file); // renvoyé hors transit (devenu Premium) : suit désormais le seau
    if (transitKey) await this.bucket.remove([transitKey]);
    return true;
  }

  /** Original en transit partagé : sous `_transit/` dans le seau, puis sur ce disque avec son repère. */
  private async putSharedTransit(file: string, key: string, transitKey: string, body: Buffer | Uint8Array | string, exclusive = false): Promise<boolean> {
    if (exclusive) {
      // Pris dans le seau ou sur ce disque : jamais écrasé, même par une copie qui semble périmée.
      if ((await this.locate(file)) || statLocal(file)) return false;
      if (!(await this.putIfAbsent(transitKey, Buffer.from(body), file))) return false;
    } else {
      await this.bucket.put(transitKey, Buffer.from(body), contentTypeOf(file));
    }
    markTransit(this.root, file); // avant le fichier : aucun job en cours ne le voit sans repère
    writeLocal(file, body);
    this.mark(file);
    return true;
  }

  async read(file: string) {
    for (const key of [this.keyOf(file), this.transitKeyOf(file)]) {
      if (!key) continue;
      try { return await this.bucket.get(key); } catch (e) { if (!isNotFound(e)) throw e; }
    }
    if (this.isCopy(file)) return null;
    try {
      return fs.readFileSync(file);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "EISDIR") return null;
      throw e;
    }
  }

  async stat(file: string): Promise<FileStat | null> {
    const remote = await this.locate(file);
    if (!remote) return this.isCopy(file) ? null : statLocal(file);
    if (remote.transit) {
      // settleOriginals compare cette date au début d'une lecture, à la milliseconde ; le seau ne la
      // donne qu'à la seconde. Ce disque l'a si sa copie est la bonne ; sinon, la plus tardive possible.
      const s = statLocal(file);
      const same = s && isSynced(this.root, file, s) && s.size === remote.size && remote.lastModified.getTime() <= s.mtimeMs;
      return same ? s : { size: remote.size, mtimeMs: latest(remote.lastModified) };
    }
    return { size: remote.size, mtimeMs: remote.lastModified.getTime() };
  }

  async list(dir: string): Promise<FileEntry[]> {
    const key = this.keyOf(dir);
    const local = walkFiles(dir);
    if (!key) return local;
    const out = new Map<string, FileEntry>();
    for (const o of await this.objectsUnder(key)) {
      if (o.key === key) continue; // `dir` est un fichier, pas un dossier
      const p = this.localOf(o.key);
      if (!p) continue;
      out.set(p, { path: p, size: o.size, mtimeMs: o.lastModified.getTime() });
    }
    for (const o of await this.transitUnder(dir)) {
      if (o.dest !== path.resolve(dir) && !out.has(o.dest)) out.set(o.dest, { path: o.dest, size: o.size, mtimeMs: o.lastModified.getTime() });
    }
    const unlisted = local.filter((f) => this.keyOf(f.path) && !out.has(f.path));
    const gone = await this.outdated(unlisted.map((f) => f.path));
    for (const f of unlisted) if (!gone.has(f.path)) out.set(f.path, f);
    return [...out.values()];
  }

  async remove(target: string) {
    const rel = relativeToRoot(this.root, target);
    if (rel) {
      const key = this.prefix + rel;
      const keys = [...(await this.objectsUnder(key)), ...(await this.transitUnder(target))].map((o) => o.key);
      if (keys.length) await this.bucket.remove(keys);
    }
    fs.rmSync(target, { recursive: true, force: true });
    clearSynced(this.root, target);
    clearTransit(this.root, target);
  }

  async serve(file: string, req: Request, opts: ServeOptions): Promise<Response | null> {
    const headers = { ...opts.headers, "content-type": opts.contentType };
    const remote = await this.locate(file);
    if (!remote) {
      const s = this.isCopy(file) ? null : statLocal(file);
      return s ? serveLocalFile(file, s.size, req, headers) : null;
    }
    // Navigation vers un PDF ou une image : le navigateur va le chercher dans le seau
    // (plages comprises), le serveur ne le lit plus. Jamais pour un contenu embarqué
    // (<iframe>, <img>…) : la CSP (default-src 'self') bloquerait le domaine du
    // seau ; jamais pour du HTML, qui doit garder sa CSP « sandbox ».
    const fromBucket = /^(application\/pdf|image\/(png|jpeg|gif|webp))\b/i.test(opts.contentType);
    const key = remote.key;
    // Un original en transit est relayé : une URL présignée survivrait à sa suppression.
    if (this.presign && !remote.transit && fromBucket && req.method === "GET" && req.headers.get("sec-fetch-dest") === "document") {
      const url = await this.bucket.presign(key, {
        expiresInSec: PRESIGN_TTL_SEC,
        contentType: opts.contentType,
        contentDisposition: opts.headers["content-disposition"],
        cacheControl: opts.headers["cache-control"],
      });
      return new Response(null, { status: 302, headers: { location: url, "cache-control": "private, no-store", "referrer-policy": "no-referrer" } });
    }
    const range = parseRange(req.headers.get("range"), remote.size);
    if (range === "unsatisfiable" || req.method === "HEAD") return rangedResponse(null, remote.size, range, headers);
    const obj = await this.bucket.stream(key, range ?? undefined);
    if (!obj) return null;
    return rangedResponse(obj.body, obj.size, range, headers);
  }

  async usageBytes(dir: string) {
    return (await this.list(dir)).reduce((n, f) => n + f.size, 0);
  }

  /** Libère au moins `bytes` octets de copies locales présentes à l'identique dans le seau. */
  evictLocalCopies(bytes: number): Promise<EvictReport> {
    return evictLocalCopies({ bucket: this.bucket, root: this.root, prefix: this.prefix, bytes });
  }

  async withLocalDir<T>(paths: string[], fn: () => Promise<T>): Promise<T> {
    // Tenu jusqu'au renvoi : une copie évincée pendant `fn` passerait pour une suppression.
    const release = await holdLocalFiles(this.root);
    try { return await this.withHeldDir(paths, fn); } finally { release(); }
  }

  private async withHeldDir<T>(paths: string[], fn: () => Promise<T>): Promise<T> {
    const targets = paths
      .map((p) => ({ abs: path.resolve(p), key: this.keyOf(p) }))
      .filter((t): t is { abs: string; key: string } => !!t.key);
    for (const t of targets) await this.hydrate(t.key, t.abs);
    const before = this.snapshot(targets.map((t) => t.abs));
    let result: T;
    try {
      result = await fn();
    } catch (e) {
      try { await this.flush(targets.map((t) => t.abs), before); } catch (flushErr) {
        console.error(`[storage] envoi au seau après échec impossible : ${(flushErr as Error).message}`);
      }
      throw e;
    }
    await this.flush(targets.map((t) => t.abs), before);
    return result;
  }

  /**
   * Rapatrie les objets absents du disque ou plus récents que la copie locale. Une
   * copie locale plus récente que l'objet (écrite par un worker, pas encore
   * envoyée) n'est jamais écrasée, même de taille différente. Transit partagé : une copie que
   * le seau n'a plus est effacée (dropOutdated), le moteur relirait un fichier supprimé.
   */
  private async hydrate(key: string, abs: string): Promise<void> {
    const kept = (await this.objectsUnder(key)).flatMap((o) => {
      const dest = this.localOf(o.key);
      return dest ? [{ ...o, dest, transit: false }] : [];
    });
    const present = new Set(kept.map((o) => o.dest));
    const moving = (await this.transitUnder(abs)).filter((o) => !present.has(o.dest)).map((o) => ({ ...o, transit: true }));
    for (const o of moving) present.add(o.dest);
    // Rangé pour de bon par un autre conteneur (devenu Premium) : il suit désormais le seau.
    if (this.sharedTransit) {
      for (const o of kept) if (inTransit(this.root, o.dest)) clearTransit(this.root, o.dest);
      await this.dropOutdated(localFiles(abs).map((f) => f.path).filter((f) => this.keyOf(f) && !present.has(f)));
    }
    const stale = [...kept, ...moving].flatMap((o) => {
      const version = versionOf(o.dest);
      const s = statLocal(o.dest);
      // Taille différente : remplacée ailleurs dans la même seconde (LastModified est à la seconde).
      return !s || s.mtimeMs < o.lastModified.getTime() || (s.size !== o.size && this.isCopy(o.dest)) ? [{ ...o, version }] : [];
    });
    await eachLimit(stale, PARALLEL, async (o) => {
      const dest = o.dest;
      const obj = await this.bucket.stream(o.key);
      if (!obj) return; // supprimé entre le listage et le téléchargement
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      // Temporaire + renommage : un lecteur concurrent ne voit jamais un fichier à moitié écrit.
      const tmp = `${dest}.cortex-dl-${randomBytes(4).toString("hex")}`;
      try {
        await pipeline(obj.body, fs.createWriteStream(tmp));
        const at = o.transit ? new Date(latest(o.lastModified)) : o.lastModified;
        fs.utimesSync(tmp, at, at);
        if (versionOf(dest) !== o.version) return; // écrit ici pendant le téléchargement : il reste
        if (o.transit) markTransit(this.root, dest); // avant le fichier, comme à l'écriture
        fs.renameSync(tmp, dest);
        this.mark(dest);
      } finally {
        try { fs.unlinkSync(tmp); } catch { /* renommé */ }
      }
    });
  }

  async refreshLocal(paths: string[]): Promise<void> {
    if (!this.sharedTransit) return;
    for (const p of paths) {
      const key = this.keyOf(p);
      if (key) await this.hydrate(key, path.resolve(p));
    }
  }

  async transitObjects(): Promise<FileEntry[]> {
    const prefix = this.prefix + TRANSIT_PREFIX;
    return (await this.bucket.list(prefix)).flatMap((o) => {
      const p = this.localOf(o.key, prefix);
      return p ? [{ path: p, size: o.size, mtimeMs: o.lastModified.getTime() }] : [];
    });
  }

  async dropTransit(file: string, before: number): Promise<boolean> {
    const rel = relativeToRoot(this.root, file);
    if (!rel) return false;
    const key = this.prefix + TRANSIT_PREFIX + rel;
    const o = await this.bucket.head(key);
    if (!o || o.lastModified.getTime() >= before) return false; // renvoyé depuis le listage : il reste
    await this.bucket.remove([key]);
    // La copie de ce qu'on vient d'effacer, jamais un autre contenu.
    if (inTransit(this.root, file) && isSynced(this.root, file, statLocal(file))) this.dropLocal(file);
    return true;
  }

  async isTransit(file: string): Promise<boolean> {
    if (!this.sharedTransit) return inTransit(this.root, file);
    return (await this.locate(file))?.transit ?? inTransit(this.root, file);
  }

  /** Fichiers de cours sous `abs`, hors transit (jamais au seau, même écrits pendant le job). */
  private snapshot(abs: string[]): Map<string, FileStat> {
    const out = new Map<string, FileStat>();
    const transit = transitFiles(this.root);
    for (const a of abs) {
      for (const f of localFiles(a)) {
        const key = this.keyOf(f.path);
        if (key && !transit.has(key.slice(this.prefix.length))) out.set(f.path, { size: f.size, mtimeMs: f.mtimeMs });
      }
    }
    return out;
  }

  /** Renvoie au seau ce qui a changé depuis `before`, supprime ce qui a disparu. */
  private async flush(abs: string[], before: Map<string, FileStat>): Promise<void> {
    const now = this.snapshot(abs);
    const changed = [...now].filter(([p, s]) => {
      const prev = before.get(p);
      return !prev || prev.size !== s.size || prev.mtimeMs !== s.mtimeMs;
    });
    await eachLimit(changed, PARALLEL, async ([p, s]) => {
      await this.bucket.put(this.keyOf(p)!, { path: p, size: s.size }, contentTypeOf(p));
      const after = statLocal(p);
      this.touch(p);
      // Réécrit pendant l'envoi : le seau n'a pas cette version, elle n'est pas une copie.
      if (after?.size === s.size && after.mtimeMs === s.mtimeMs) this.mark(p);
    });
    let gone = [...before.keys()].filter((p) => !now.has(p));
    if (this.sharedTransit) {
      // Remplacé par un autre conteneur depuis le début du job : le moteur a effacé l'ancienne version.
      const replaced = new Set<string>();
      await eachLimit(gone, PARALLEL, async (p) => {
        const seen = before.get(p)!;
        const o = await this.bucket.head(this.keyOf(p)!);
        if (o && (o.lastModified.getTime() > seen.mtimeMs || o.size !== seen.size)) replaced.add(p);
      });
      gone = gone.filter((p) => !replaced.has(p));
    }
    if (gone.length) await this.bucket.remove(gone.map((p) => this.keyOf(p)!));
    for (const p of gone) if (!statLocal(p)) clearSynced(this.root, p);
  }
}
