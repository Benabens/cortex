import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { extractText, getDocumentProxy } from "unpdf";
import { ocrSignature, withOcr } from "@/lib/ocr";
import { pageCacheDirFor } from "@/lib/page-cache";

/**
 * CACHE D'EXTRACTION DES PDF (chantier extraction-cache, 21/12/2026).
 *
 * L'ingestion reconstruit tout le corpus d'un cours depuis le disque. Avant ce cache, chaque
 * ingestion relisait TOUS les PDF (unpdf, et l'OCR des pages scannées : jusqu'à 20 s la page) : avec
 * `cortex push`, un dossier de 100 PDF était donc réextrait en entier à chaque fichier ajouté.
 *
 * Ce qui est gardé : la sortie brute de l'extracteur, page par page, AVANT tout nettoyage ou
 * découpage en chapitres (le nettoyage dépend du type du support, qui peut changer sans que le PDF
 * change) — donc le texte de chaque page et si elle vient de l'OCR. Clé : sha256 du contenu +
 * version de l'extracteur + options qui changent le texte lu (modèles OCR de la langue du cours).
 * Un PDF modifié, une version ou une option changée → autre clé → extraction ; un fichier de cache
 * absent, illisible ou d'une autre forme → extraction, sans erreur.
 *
 * Ce qui n'est PAS gardé : une extraction qui échoue (le PDF illisible est signalé au rapport, il
 * se relira la fois suivante), un résultat sans aucune page, et une lecture OCR arrêtée par une
 * borne de temps (elle dépend de cette passe, la suivante peut aller plus loin).
 *
 * Où : dans le cache des pages du cours (lib/page-cache, `…/<compte>/<cours>/refs/.extraction/`).
 * Un dossier par compte ET par cours : aucun cache partagé, qui révélerait qu'un autre compte a
 * déjà déposé le même PDF. Hors quota, hors sauvegarde, vidé avec les images de pages quand le
 * volume est presque plein, avec le cours (lib/course-deletion) et avec le compte
 * (lib/account-deletion). Borné par cours (CORTEX_EXTRACT_CACHE_MB, 64 par défaut) : les entrées
 * les moins récemment utilisées partent d'abord.
 */

/** À incrémenter quand l'extraction change de forme ou de façon de lire (nouvelle version de unpdf comprise). */
export const EXTRACTOR_VERSION = "unpdf-1.6/1";
const SUBDIR = ".extraction";

export type PdfExtraction = { texts: string[]; ocr: boolean[] };

/** Compteurs de ce processus : combien de PDF ont été extraits, combien relus depuis le cache. */
export const extractionStats = { extracted: 0, cached: 0 };

/** Entrées utilisées (lues ou écrites) par ce processus : ce que pruneUnusedExtractions garde. */
const used = new Set<string>();

const maxBytes = () => {
  const mb = Number(process.env.CORTEX_EXTRACT_CACHE_MB);
  return (Number.isFinite(mb) && mb > 0 ? mb : 64) * 1024 * 1024;
};

const sha = (data: Uint8Array | string) => createHash("sha256").update(data).digest("hex");

function cacheDir(course: string): string {
  return path.join(pageCacheDirFor(course), SUBDIR);
}

function entryName(contentSha: string, options: string): string {
  return `${contentSha}-${sha(options).slice(0, 12)}.json`;
}

type Entry = { v: 1; sha: string; options: string; texts: string[]; ocr: boolean[] };

function readEntry(file: string, contentSha: string, options: string): PdfExtraction | null {
  try {
    const e = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<Entry>;
    if (e.v !== 1 || e.sha !== contentSha || e.options !== options) return null;
    if (!Array.isArray(e.texts) || !Array.isArray(e.ocr) || !e.texts.length || e.texts.length !== e.ocr.length) return null;
    if (!e.texts.every((t) => typeof t === "string") || !e.ocr.every((o) => typeof o === "boolean")) return null;
    return { texts: e.texts, ocr: e.ocr };
  } catch {
    return null; // absent, tronqué, illisible : on réextrait
  }
}

function writeEntry(dir: string, file: string, entry: Entry): void {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(entry));
    fs.renameSync(tmp, file);
    trim(dir, maxBytes());
  } catch {
    /* cache en lecture seule ou volume plein : l'ingestion n'en dépend pas */
  }
}

/** Retire les entrées les moins récemment utilisées jusqu'à tenir sous `limit` octets (les fichiers temporaires orphelins aussi). */
function trim(dir: string, limit: number): void {
  let names: string[];
  try { names = fs.readdirSync(dir); } catch { return; }
  const files = names.flatMap((n) => {
    try {
      const st = fs.statSync(path.join(dir, n));
      return [{ n, size: st.size, at: st.mtimeMs }];
    } catch { return []; }
  });
  let total = files.reduce((s, f) => s + f.size, 0);
  for (const f of files.sort((a, b) => a.at - b.at)) {
    if (total <= limit) break;
    try { fs.rmSync(path.join(dir, f.n), { force: true }); total -= f.size; } catch { /* disparu */ }
  }
}

/**
 * Le texte de chaque page d'un PDF, lu une seule fois par contenu. `ocr` : les pages sans couche
 * texte passent par l'OCR (processus d'ingestion seulement, jamais dans une requête HTTP). Lève si
 * le PDF ne se lit pas, comme unpdf ; ne garde alors rien.
 */
export async function extractPdfPages(course: string, buf: Uint8Array, opts: { ocr: { language: string; label: string } | null }): Promise<PdfExtraction> {
  const options = `${EXTRACTOR_VERSION}|ocr=${opts.ocr ? ocrSignature(opts.ocr.language) : "none"}`;
  const contentSha = sha(buf);
  let dir: string | null = null;
  let file = "";
  try {
    dir = cacheDir(course);
    file = path.join(dir, entryName(contentSha, options));
    const hit = readEntry(file, contentSha, options);
    if (hit) {
      extractionStats.cached++;
      used.add(file);
      try { const now = new Date(); fs.utimesSync(file, now, now); } catch { /* récence perdue, sans conséquence */ }
      return hit;
    }
  } catch {
    dir = null; // cours inconnu du catalogue : pas de cache, extraction directe
  }

  const pdf = await getDocumentProxy(new Uint8Array(buf));
  const { text } = await extractText(pdf, { mergePages: false });
  const texts = Array.isArray(text) ? text : [text];
  let read: PdfExtraction & { complete: boolean } = { texts, ocr: texts.map(() => false), complete: true };
  if (opts.ocr) read = await withOcr(pdf, buf, texts, opts.ocr);
  extractionStats.extracted++;
  if (dir && read.complete && read.texts.length) {
    used.add(file);
    writeEntry(dir, file, { v: 1, sha: contentSha, options, texts: read.texts, ocr: read.ocr });
  }
  return { texts: read.texts, ocr: read.ocr };
}


/**
 * Fin d'une ingestion complète : retire du cache du cours les entrées que cette passe n'a pas
 * utilisées (PDF retiré du cours, ou remplacé par une autre version). Le cache ne garde ainsi jamais
 * le texte d'un fichier que l'étudiant a supprimé. À n'appeler qu'après avoir lu TOUS les PDF du cours.
 */
export function pruneUnusedExtractions(course: string): number {
  let removed = 0;
  try {
    const dir = cacheDir(course);
    for (const n of fs.readdirSync(dir)) {
      const f = path.join(dir, n);
      if (used.has(f)) continue;
      try { fs.rmSync(f, { force: true }); removed++; } catch { /* disparu */ }
    }
  } catch { /* pas de cache */ }
  return removed;
}
