import { normalize } from "@/lib/text";

/**
 * LE JOURNAL D'ERREURS (`notes/journal-erreurs.md`) — son format, écrit et relu au même endroit.
 * Une entrée par ligne : `- <jour> · <feuille>, ex. <n> — ✗ écrit · ✓ attendu · ⇒ règle (×N)`.
 * L'assistant colle l'entrée que rendent check_answer / reveal_solution, puis augmente le compteur
 * quand l'erreur revient (playbook exercises.md). Le fichier vit chez l'étudiant (D3) : Cortex en lit
 * la copie, et tolère une ligne retouchée à la main (sans compteur = ×1, sans règle = ignorée).
 */

export const ERROR_LOG_PATH = "notes/journal-erreurs.md";

/**
 * Entrée prête pour le journal : ✗ ce que l'étudiant a écrit · ✓ l'attendu · ⇒ la règle.
 * `expected` absent (corrigé pas encore révélé) : l'attendu renvoie à reveal_solution.
 */
export function journalEntry(e: { day: string; sheet: { title: string }; n: number; wrote: string; expected?: string | null; rule: string }): string {
  const one = (s: string, max: number) => s.replace(/\s+/g, " ").trim().slice(0, max);
  const expected = e.expected?.trim() ? one(e.expected, 300) : "(reveal_solution)";
  return `- ${e.day} · ${one(e.sheet.title, 80)}, ex. ${e.n} — ✗ ${one(e.wrote, 300) || "?"} · ✓ ${expected} · ⇒ ${one(e.rule, 300) || "?"} (×1)`;
}

export type ErrorRule = { rule: string; count: number; where: string | null; line: number };

const COUNTER = /\s*\(\s*[×x]\s*(\d{1,4})\s*\)\s*$/i;
/** Une entrée est un élément de liste ; un titre ou un paragraphe qui décrit le format n'en est pas une. */
const ENTRY = /^\s*(?:[-*+]|\d{1,3}[.)])\s/;

/**
 * Les règles du journal, une par erreur distincte, classées par coût : le compteur (une erreur qui
 * revient coûte plus de points), puis la plus récente (le journal s'écrit vers le bas). Deux lignes
 * qui portent la même règle s'additionnent. Seuls les éléments de liste comptent.
 */
export function rankedRules(content: string): ErrorRule[] {
  const byRule = new Map<string, ErrorRule>();
  content.split("\n").forEach((raw, line) => {
    const at = raw.indexOf("⇒");
    if (at < 0 || !ENTRY.test(raw)) return;
    const tail = raw.slice(at + 1);
    const count = Number(COUNTER.exec(tail)?.[1] ?? 1) || 1;
    const rule = tail.replace(COUNTER, "").replace(/\s+/g, " ").trim();
    if (rule.length < 3 || rule === "?") return;
    // « jour · feuille, ex. n » : d'où vient l'erreur, quand la ligne suit le format.
    const where = /·\s*([^—]+?)\s*—/.exec(raw.slice(0, at))?.[1]?.trim() ?? null;
    const key = normalize(rule).replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    const seen = byRule.get(key);
    byRule.set(key, seen ? { ...seen, count: seen.count + count, line } : { rule, count, where, line });
  });
  return [...byRule.values()].sort((a, b) => b.count - a.count || b.line - a.line);
}
