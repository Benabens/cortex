import crypto from "node:crypto";
import { parseHeader } from "./note-format";
import { readNote, writeNote } from "./notes";

/**
 * NOTE ÉCRITE PAR CORTEX dans la copie de l'étudiant (« ce qui tombe », fiche de préparation…) — D3 :
 * aucune perte de ses notes. En-tête `genere_par: cortex` + `empreinte:` (sha256 du reste) : la note
 * n'est remplacée que si elle est encore exactement celle de Cortex ; retouchée (même en gardant
 * l'en-tête), elle ne l'est jamais et la nouvelle version va à côté (`<nom>-cortex.md`), sous la même
 * règle, puis dans une version datée (`<nom>-cortex-AAAA-MM-JJ.md`) si celle d'à côté l'est aussi : la
 * note de Cortex est toujours livrée. Le même contenu au jour près n'est pas réécrit (rien de nouveau).
 */

const GENERATED_BY = "cortex";
const EMPREINTE_LINE = /^empreinte: .*\n/m;
const fingerprint = (s: string) => crypto.createHash("sha256").update(s, "utf8").digest("hex").slice(0, 16);

/** La note complète : `header` (champs YAML sans les `---`), `genere_par`, empreinte, puis le corps. */
export function stampGenerated(header: string[], body: string): string {
  const head = ["---", ...header, `genere_par: ${GENERATED_BY}`];
  const text = `${head.join("\n")}\n---\n\n${body.endsWith("\n") ? body : `${body}\n`}`;
  return `${head.join("\n")}\nempreinte: ${fingerprint(text)}\n${text.slice(head.join("\n").length + 1)}`;
}

/** Encore exactement ce que Cortex a écrit : son en-tête le dit et l'empreinte du reste tient. */
export function untouchedByStudent(content: string): boolean {
  const h = parseHeader(content);
  return h?.genere_par === GENERATED_BY && !!h.empreinte && fingerprint(content.replace(EMPREINTE_LINE, "")) === h.empreinte;
}

/** Pied d'une note de Cortex : qui l'a écrite et quand, puis `detail` (d'où elle vient, ce qu'on peut en faire). */
export function cortexFooter(lang: "fr" | "en", day: string, detail: string): string {
  return `_${lang === "fr" ? `Écrit par Cortex le ${day}.` : `Written by Cortex on ${day}.`} ${detail}_`;
}

/** Même note au jour près : la date seule (en-tête, empreinte, pied) ne justifie pas une nouvelle version. */
const withoutDay = (s: string) => s.replace(/^maj: .*$/m, "").replace(EMPREINTE_LINE, "").replace(/^_(?:Écrit par Cortex le|Written by Cortex on) \S+\./m, "");

/** `notes/x.md` → `notes/x-cortex.md`. */
export const besidePath = (path: string) => path.replace(/\.md$/, "-cortex.md");

/**
 * Écrit `text` (fait par stampGenerated) à `path`, à côté si l'étudiant a retouché la sienne, sinon dans
 * une version datée du jour `maj:`. Rend le chemin de la note de Cortex et si elle a été (ré)écrite :
 * `written: false` = la même note y est déjà (rien de nouveau à rapatrier).
 */
export async function writeGenerated(path: string, text: string): Promise<{ path: string; written: boolean }> {
  const day = /^maj: (\S+)$/m.exec(text)?.[1] ?? new Date().toISOString().slice(0, 10);
  const dated = Array.from({ length: 9 }, (_, i) => path.replace(/\.md$/, `-cortex-${day}${i ? `-${i + 1}` : ""}.md`));
  for (const p of [path, besidePath(path), ...dated]) {
    const cur = await readNote(p);
    if (cur && !untouchedByStudent(cur.content)) continue;
    if (cur && withoutDay(cur.content) === withoutDay(text)) return { path: p, written: false };
    await writeNote(p, text);
    return { path: p, written: true };
  }
  throw new Error(`${path} : toutes les versions de Cortex de ce jour ont été retouchées`);
}
