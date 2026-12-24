import { q } from "@/db/q";
import { localOriginals } from "@/lib/originals/registry";
import { corpusOrderBy } from "@/lib/corpus-order";
import type { CorpusSource } from "@/lib/corpus-sync";

/**
 * SOURCES « INDEX SEUL » : l'original est resté sur l'ordinateur d'un compte gratuit, Cortex n'en
 * garde que l'index. L'ingestion reconstruit le corpus depuis le disque (scripts/ingest.ts) : sans
 * ce module, chaque ré-ingestion ou re-préparation effaçait ces sources pour de bon. Elles sont lues
 * dans l'index puis réécrites telles quelles avec le reste du corpus, dans la même transaction (mêmes
 * textes, ancres, types et identifiants : lib/corpus-sync).
 */

type ItemRow = { type: string; lecture_id: string | null; title: string | null; text: string; html: string | null; images: string | null; tags: string | null; anchor: string | null };

/** Une liste rangée en JSON (images, tags d'un passage) ; null si la colonne est vide ou illisible. */
function list(raw: string | null): string[] | null {
  if (raw == null) return null;
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.map(String) : null;
  } catch {
    return null;
  }
}

/** Chemins du cours dont l'original n'est plus sur le serveur : il est resté sur l'ordinateur. */
export async function pathsOnComputer(): Promise<Set<string>> {
  return new Set((await localOriginals("local")).map((o) => o.path));
}

/**
 * Sources inscrites au registre des originaux que cette ingestion n'a pas relues sur le disque, telles
 * qu'elles sont dans l'index : l'ingestion les réécrit avec le reste du corpus (lib/corpus-sync), où elles
 * gardent leurs identifiants.
 */
export async function readIndexOnlySources(readPaths: Set<string>): Promise<CorpusSource[]> {
  const paths = (await localOriginals()).map((o) => o.path).filter((p) => !readPaths.has(p));
  if (!paths.length) return [];
  await q.ensureTable("sources");
  await q.ensureTable("items");
  const kept: CorpusSource[] = [];
  for (const p of paths) {
    const sources = await q.all<{ id: number; type: string; title: string; path: string; year: number | null; recency_weight: number }>(
      `SELECT id, type, title, path, year, recency_weight FROM sources WHERE path = ? ORDER BY ${await corpusOrderBy({ sources: "" })}`, p,
    );
    for (const s of sources) {
      const items = await q.all<ItemRow>(
        `SELECT type, lecture_id, title, text, html, images, tags, anchor FROM items WHERE source_id = ? ORDER BY ${await corpusOrderBy({ items: "" })}`, s.id,
      );
      kept.push({
        type: s.type, title: s.title, path: s.path, year: s.year == null ? null : Number(s.year), recencyWeight: Number(s.recency_weight),
        items: items.map((it) => ({ type: it.type, lectureId: it.lecture_id, title: it.title, text: it.text, html: it.html, images: list(it.images), tags: list(it.tags), anchor: it.anchor })),
      });
    }
  }
  return kept;
}
