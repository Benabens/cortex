import { q } from "@/db/q";

/**
 * L'ORDRE DU COURS (relecture finale de #103, 23/12/2026). Les identifiants du corpus sont stables
 * (lib/corpus-sync) : un support ajouté après coup a le plus grand, ils ne disent donc plus l'ordre du cours.
 * `syncCorpus` écrit dans `sources.seq` / `items.seq` la position de chaque support et passage à l'ingestion
 * (l'ordre que donnaient les identifiants quand tout était réinséré). Toute lecture qui veut l'ordre des
 * supports ou des passages trie ici ; un tri par `id` seul ne sert qu'à l'identité (appariement, lots).
 */

const orderOn = (alias: string, hasSeq: boolean) => {
  const a = alias ? `${alias}.` : "";
  // Une ligne sans position (écrite avant la colonne, ou hors de syncCorpus) garde l'ordre des identifiants, après les autres.
  return hasSeq ? `(${a}seq IS NULL), ${a}seq, ${a}id` : `${a}id`;
};

/**
 * La clause ORDER BY de l'ordre du cours, supports puis passages, pour les alias donnés
 * ("" = sans alias) : `ORDER BY ${await corpusOrderBy({ sources: "s", items: "i" })}`. Une base jamais
 * réingérée depuis (cs-202 committée, cours SQLite local) n'a pas la colonne `seq` : l'ordre y reste celui
 * des identifiants, exact puisque rien ne les y a encore gardés. Aucune DDL : sûr dans une transaction.
 */
export async function corpusOrderBy(on: { sources?: string; items?: string }): Promise<string> {
  const parts: string[] = [];
  if (on.sources !== undefined) parts.push(orderOn(on.sources, await q.hasColumn("sources", "seq")));
  if (on.items !== undefined) parts.push(orderOn(on.items, await q.hasColumn("items", "seq")));
  return parts.join(", ");
}
