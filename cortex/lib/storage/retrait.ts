import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ObjectBucket } from "@/lib/storage/bucket";
import { SYNCED_DIR, TRANSIT_PREFIX, isObjectStored } from "@/lib/storage/keys";
import { verdictOf, type References } from "@/lib/storage/references";
import { isSynced } from "@/lib/storage/synced";
import { TRANSIT_DIR, transitFiles } from "@/lib/storage/transit";

/**
 * AVANT DE RETIRER LE VOLUME (npm run storage:migrate -- --avant-retrait) : tout ce qui est sur le
 * dossier de données et disparaîtrait avec lui. LECTURE SEULE, sur le disque, dans le seau et en base.
 *
 * `lost` et `unclear` font échouer le rapport : un fichier dont le disque a la seule copie (ou la plus
 * récente), que l'app utilise ou dont rien ne prouve qu'il a été supprimé. Le reste est classé, jamais tu.
 */
export type Line = { rel: string; size: number; why: string };

export type DetachReport = {
  files: number;
  /** Même contenu dans le seau. */
  same: number;
  /** PERTE : absent du seau, ou plus récent que l'objet. */
  lost: Line[];
  /** Absent du seau, la base ne dit ni qu'il sert ni qu'il a été supprimé : à décider à la main. */
  unclear: Line[];
  /** Absent du seau, et la base prouve qu'il a été retiré. */
  dropped: Line[];
  /** Copie plus ancienne que l'objet du seau. */
  outdated: Line[];
  /** Originaux en transit dont le seau a la copie (STORAGE_TRANSIT=bucket). */
  transit: Line[];
  /** Livrés avec l'image : recopiés au premier démarrage sur un disque neuf. */
  shipped: Line[];
  cache: Line[];
  markers: Line[];
  /** Bases SQLite, inutilisées avec Postgres. */
  sqlite: Line[];
  backups: Line[];
};

export type DetachOptions = {
  bucket: ObjectBucket;
  root: string;
  prefix: string;
  references: References | null;
  /** L'app tourne sur SQLite : ses bases sont sur ce disque. */
  sqliteInUse: boolean;
  /** Dossier `data` de l'image (scripts/prod-boot, initVolume). */
  shippedDir?: string;
  log?: (msg: string) => void;
};

const isCache = (rel: string) => /^\.(page-cache|export-tmp)\//.test(rel) || /(^|\/)\.DS_Store$/.test(rel) || /\.cortex-dl-[0-9a-f]+$/.test(rel);
const isMarker = (rel: string) => rel.startsWith(`${TRANSIT_DIR}/`) || rel.startsWith(`${SYNCED_DIR}/`) || /^\.(cortex-volume-initialise|cortex-write-probe|seed-done-[^/]+)$/.test(rel);
const isSqlite = (rel: string) => /\.(db|sqlite3?)(-wal|-shm|-journal)?$/i.test(rel);

type Entry = { rel: string; abs: string; size: number; mtimeMs: number; odd?: string };

/** TOUT ce qui est sous `root` : rien d'écarté (lib/storage/local walkFiles saute des dossiers et les liens). */
function everything(root: string): Entry[] {
  const out: Entry[] = [];
  const walk = (dir: string, rel: string) => {
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) {
      if (rel !== "lost+found") out.push({ rel: rel || ".", abs: dir, size: 0, mtimeMs: 0, odd: `dossier illisible (${(e as NodeJS.ErrnoException).code})` });
      return;
    }
    for (const e of entries) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) { walk(abs, r); continue; }
      let s: fs.Stats;
      try { s = fs.lstatSync(abs); } catch { continue; } // disparu entre-temps
      out.push({ rel: r, abs, size: s.size, mtimeMs: s.mtimeMs, ...(e.isFile() ? {} : { odd: e.isSymbolicLink() ? "lien symbolique" : "ni fichier ni dossier" }) });
    }
  };
  walk(root, "");
  return out.sort((a, b) => (a.rel < b.rel ? -1 : 1));
}

async function digest(body: AsyncIterable<unknown>): Promise<string> {
  const h = createHash("sha256");
  for await (const chunk of body) h.update(chunk as Buffer);
  return h.digest("hex");
}
const fileDigest = (abs: string) => digest(fs.createReadStream(abs));

export async function reportBeforeDetach(opts: DetachOptions): Promise<DetachReport> {
  const out: DetachReport = { files: 0, same: 0, lost: [], unclear: [], dropped: [], outdated: [], transit: [], shipped: [], cache: [], markers: [], sqlite: [], backups: [] };
  // Le disque d'abord : un fichier envoyé pendant le rapport est alors vu dans le seau.
  const files = everything(opts.root);
  const transit = transitFiles(opts.root);
  const remote = new Map((await opts.bucket.list(opts.prefix)).map((o) => [o.key, o]));
  out.files = files.length;

  /** Le seau a-t-il ce contenu sous cette clé ? Même taille ne suffit pas : l'objet est relu. */
  const holds = async (key: string, f: Entry): Promise<boolean> => {
    if (remote.get(key)?.size !== f.size) return false;
    const obj = await opts.bucket.stream(key);
    return !!obj && (await digest(obj.body)) === (await fileDigest(f.abs));
  };

  for (const f of files) {
    const line = (why: string): Line => ({ rel: f.rel, size: f.size, why });
    if (f.odd) { out.lost.push(line(`${f.odd} : à regarder à la main`)); continue; }
    if (isCache(f.rel)) { out.cache.push(line("régénérable")); continue; }
    if (isMarker(f.rel)) { out.markers.push(line("repère de ce disque")); continue; }
    if (f.rel.startsWith("backups/")) { out.backups.push(line("sauvegarde locale")); continue; }
    if (isSqlite(f.rel)) {
      if (opts.sqliteInUse) out.lost.push(line("base SQLite utilisée"));
      else out.sqlite.push(line("base SQLite inutilisée (Postgres)"));
      continue;
    }
    const key = opts.prefix + f.rel;
    if (transit.has(f.rel)) {
      if (await holds(opts.prefix + TRANSIT_PREFIX + f.rel, f)) out.transit.push(line("en transit, copie dans le seau"));
      else if (await holds(key, f)) out.same++;
      else out.lost.push(line("original en transit, sur ce disque seulement"));
      continue;
    }
    const object = remote.get(key);
    if (object) {
      if (await holds(key, f)) out.same++;
      // LastModified est à la seconde ; dans le doute (même seconde), c'est une perte.
      else if (isSynced(opts.root, f.abs, f) || f.mtimeMs < object.lastModified.getTime()) out.outdated.push(line("le seau a une version plus récente"));
      else out.lost.push(line("différent, et plus récent que l'objet du seau"));
      continue;
    }
    const shipped = opts.shippedDir ? path.join(opts.shippedDir, f.rel) : null;
    if (shipped && fs.existsSync(shipped) && fs.statSync(shipped).size === f.size && (await fileDigest(shipped)) === (await fileDigest(f.abs))) {
      out.shipped.push(line("livré avec l'image"));
      continue;
    }
    const v = isObjectStored(f.rel) ? verdictOf(f.rel, opts.references) : { state: "unknown" as const, why: "nom jamais envoyé au seau" };
    if (v.state === "dropped") out.dropped.push(line(v.why));
    else if (v.state === "unknown") out.unclear.push(line(`absent du seau, ${v.why}`));
    else out.lost.push(line(`absent du seau, ${v.why}`));
  }
  print(out, opts.log ?? console.log);
  return out;
}

function print(r: DetachReport, log: (msg: string) => void): void {
  const mb = (ls: Line[]) => `${(ls.reduce((n, l) => n + l.size, 0) / 1024 / 1024).toFixed(1)} Mo`;
  const say = (title: string, ls: Line[], detail: "all" | "some" | "none") => {
    log(`  ${title} : ${ls.length}${ls.length ? ` (${mb(ls)})` : ""}`);
    const shown = detail === "all" ? ls : detail === "some" ? ls.slice(0, 20) : [];
    for (const l of shown) log(`    ${l.rel} (${l.size} o) — ${l.why}`);
    if (detail === "some" && ls.length > shown.length) log(`    … et ${ls.length - shown.length} autre(s)`);
  };
  log(`[avant-retrait] ${r.files} fichier(s) sur le disque, ${r.same} identique(s) dans le seau. Rien n'a été écrit.`);
  say("PERTE RÉELLE", r.lost, "all");
  say("À VÉRIFIER (seule copie, sort inconnu)", r.unclear, "all");
  say("retirés du serveur, la base le prouve", r.dropped, "all");
  say("copies plus anciennes que le seau", r.outdated, "some");
  say("en transit, copie dans le seau", r.transit, "some");
  say("livrés avec l'image", r.shipped, "some");
  say("bases SQLite inutilisées", r.sqlite, "some");
  say("sauvegardes locales", r.backups, "some");
  say("caches régénérables", r.cache, "none");
  say("repères", r.markers, "none");
  log(r.lost.length || r.unclear.length ? `[avant-retrait] ✗ NE PAS retirer le volume : ${r.lost.length} perte(s), ${r.unclear.length} fichier(s) à vérifier.` : "[avant-retrait] ✓ rien ne serait perdu.");
}
