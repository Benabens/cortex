export type Inline =
  | { t: "text"; v: string }
  | { t: "strong"; c: Inline[] }
  | { t: "em"; c: Inline[] }
  | { t: "code"; v: string }
  | { t: "math"; v: string }
  | { t: "link"; href: string; c: Inline[] };

export type ListItem = { c: Inline[]; checked: boolean | null; children: Block[] };
export type Block =
  | { t: "heading"; level: 1 | 2 | 3 | 4; c: Inline[] }
  | { t: "para"; c: Inline[] }
  | { t: "list"; ordered: boolean; start: number; items: ListItem[] }
  | { t: "code"; lang: string; v: string }
  | { t: "math"; v: string }
  | { t: "quote"; c: Block[] }
  | { t: "table"; head: Inline[][]; rows: Inline[][][] }
  | { t: "hr" };

const MAX_INPUT = 200_000;
const MAX_BLOCKS = 2_000;
const MAX_DEPTH = 6;
const ESCAPABLE = "*_ $`[\\".replace(" ", "");

function pushText(out: Inline[], value: string): void {
  if (!value) return;
  const last = out[out.length - 1];
  if (last?.t === "text") last.v += value;
  else out.push({ t: "text", v: value });
}

function closing(text: string, marker: string, from: number): number {
  for (let i = from; i <= text.length - marker.length; i++) {
    if (text[i] === "\\") {
      i++;
      continue;
    }
    if (text.startsWith(marker, i)) return i;
  }
  return -1;
}

const HREF_MAX = 2_000;

/** Fin de l'adresse d'un lien ; une adresse de plus de 2 000 caractères n'en est pas une (borne la relecture). */
function linkClosing(text: string, from: number): number {
  let depth = 0;
  for (let i = from; i < Math.min(text.length, from + HREF_MAX); i++) {
    if (text[i] === "\\") {
      i++;
    } else if (text[i] === "(") {
      depth++;
    } else if (text[i] === ")") {
      if (depth === 0) return i;
      depth--;
    }
  }
  return -1;
}

function inlines(text: string, depth = 0): Inline[] {
  if (depth > 12) return text ? [{ t: "text", v: text }] : [];
  const out: Inline[] = [];
  // Marqueur sans fermeture à partir d'une position : aucune fermeture plus loin non plus. Sans ce
  // mémo, une ligne de 100 000 « [ » relisait la ligne à chaque crochet (10 s, quadratique).
  const none = new Map<string, number>();
  const find = (marker: string, from: number): number => {
    if (from >= (none.get(marker) ?? Infinity)) return -1;
    const at = closing(text, marker, from);
    if (at < 0) none.set(marker, Math.min(from, none.get(marker) ?? Infinity));
    return at;
  };
  // Prochaine « ) » brute (mémo qui n'avance qu'avec la lecture) : sans « ) » dans la fenêtre d'une adresse, pas
  // de relecture ; une ligne de 50 000 « [a]( » ne coûte plus 2 000 caractères par crochet.
  let paren = -2;
  const parenWithin = (from: number): boolean => {
    if (paren === -2 || (paren >= 0 && paren < from)) paren = text.indexOf(")", from);
    return paren >= 0 && paren < from + HREF_MAX;
  };
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "\\" && i + 1 < text.length && ESCAPABLE.includes(text[i + 1])) {
      pushText(out, text[i + 1]);
      i += 2;
      continue;
    }
    if (ch === "`") {
      const end = find("`", i + 1);
      if (end >= 0) {
        out.push({ t: "code", v: text.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }
    // Règle de Pandoc : pas d'espace juste après le « $ » ouvrant ni juste avant le fermant, et un fermant
    // suivi d'un chiffre n'en est pas un (« $5 et $10 » reste du texte, « $1/p$ » est une formule).
    if (ch === "$" && text[i + 1] && !/\s/.test(text[i + 1])) {
      const end = find("$", i + 1);
      if (end > i + 1 && !/\s/.test(text[end - 1]) && !/[0-9]/.test(text[end + 1] ?? "")) {
        out.push({ t: "math", v: text.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }
    if (ch === "[") {
      const labelEnd = find("]", i + 1);
      if (labelEnd >= 0 && text[labelEnd + 1] === "(") {
        const hrefEnd = parenWithin(labelEnd + 2) ? linkClosing(text, labelEnd + 2) : -1;
        if (hrefEnd >= 0) {
          const label = text.slice(i + 1, labelEnd);
          const href = text.slice(labelEnd + 2, hrefEnd);
          if (/^https?:\/\//i.test(href)) out.push({ t: "link", href, c: inlines(label, depth + 1) });
          else pushText(out, label);
          i = hrefEnd + 1;
          continue;
        }
      }
    }
    const double = text.slice(i, i + 2);
    if (double === "**" || double === "__") {
      const end = find(double, i + 2);
      const insideWord = double === "__" && i > 0 && /[\p{L}\p{N}]/u.test(text[i - 1]) && /[\p{L}\p{N}]/u.test(text[i + 2] ?? "");
      const closesInWord = double === "__" && end >= 0 && /[\p{L}\p{N}]/u.test(text[end - 1] ?? "") && /[\p{L}\p{N}]/u.test(text[end + 2] ?? "");
      if (end > i + 2 && !insideWord && !closesInWord) {
        out.push({ t: "strong", c: inlines(text.slice(i + 2, end), depth + 1) });
        i = end + 2;
        continue;
      }
    }
    if (ch === "*" || ch === "_") {
      const insideWord = ch === "_" && i > 0 && /[\p{L}\p{N}]/u.test(text[i - 1]) && /[\p{L}\p{N}]/u.test(text[i + 1] ?? "");
      if (!insideWord) {
        const end = find(ch, i + 1);
        const badEnd = ch === "_" && end >= 0 && /[\p{L}\p{N}]/u.test(text[end - 1] ?? "") && /[\p{L}\p{N}]/u.test(text[end + 1] ?? "");
        if (end > i + 1 && !badEnd) {
          out.push({ t: "em", c: inlines(text.slice(i + 1, end), depth + 1) });
          i = end + 1;
          continue;
        }
      }
    }
    pushText(out, ch);
    i++;
  }
  return out;
}

type ListMatch = { indent: number; ordered: boolean; start: number; body: string };

function listMatch(line: string): ListMatch | null {
  let indent = 0;
  while (line[indent] === " ") indent++;
  const rest = line.slice(indent);
  if ((rest[0] === "-" || rest[0] === "*" || rest[0] === "+") && rest[1] === " ") {
    return { indent, ordered: false, start: 1, body: rest.slice(2) };
  }
  let p = 0;
  while (p < rest.length && /[0-9]/.test(rest[p])) p++;
  if (p && (rest[p] === "." || rest[p] === ")") && rest[p + 1] === " ") {
    return { indent, ordered: true, start: Number(rest.slice(0, p)), body: rest.slice(p + 2) };
  }
  return null;
}

function cells(line: string): string[] {
  let value = line.trim();
  if (value.startsWith("|")) value = value.slice(1);
  if (value.endsWith("|") && !value.endsWith("\\|")) value = value.slice(0, -1);
  const out: string[] = [];
  let cell = "";
  for (let i = 0; i < value.length; i++) {
    if (value[i] === "\\" && value[i + 1] === "|") {
      cell += "|";
      i++;
    } else if (value[i] === "|") {
      out.push(cell.trim());
      cell = "";
    } else cell += value[i];
  }
  out.push(cell.trim());
  return out;
}

function separator(line: string): boolean {
  const parts = cells(line);
  return parts.length > 0 && parts.every((part) => {
    const s = part.trim();
    let a = 0;
    let b = s.length;
    if (s[a] === ":") a++;
    if (s[b - 1] === ":") b--;
    return b - a >= 3 && s.slice(a, b).split("").every((c) => c === "-");
  });
}

function parseList(lines: string[], at: number, depth: number): [Block, number] {
  const first = listMatch(lines[at])!;
  const items: ListItem[] = [];
  let i = at;
  while (i < lines.length) {
    const match = listMatch(lines[i]);
    if (!match || match.indent !== first.indent || match.ordered !== first.ordered) break;
    let body = match.body;
    let checked: boolean | null = null;
    const task = /^\[([ xX])\]\s+/.exec(body);
    if (task) {
      checked = task[1].toLowerCase() === "x";
      body = body.slice(task[0].length);
    }
    i++;
    const childLines: string[] = [];
    while (i < lines.length) {
      const next = listMatch(lines[i]);
      const spaces = lines[i].search(/\S|$/);
      if (next && next.indent === first.indent) break;
      if (lines[i].trim() && spaces < first.indent + 2) break;
      childLines.push(lines[i].slice(Math.min(first.indent + 2, lines[i].length)));
      i++;
    }
    const children = childLines.length
      ? depth < MAX_DEPTH ? parseBlocks(childLines, depth + 1) : [{ t: "para", c: inlines(childLines.join(" ").trim()) } as Block]
      : [];
    items.push({ c: inlines(body), checked, children });
  }
  return [{ t: "list", ordered: first.ordered, start: first.start, items }, i];
}

function parseBlocks(lines: string[], depth: number): Block[] {
  const out: Block[] = [];
  let i = 0;
  while (i < lines.length && out.length < MAX_BLOCKS) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    if (line.startsWith("```")) {
      const lang = line.slice(3).trim();
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i].startsWith("```")) body.push(lines[i++]);
      if (i < lines.length) i++;
      out.push({ t: "code", lang, v: body.join("\n") });
      continue;
    }
    if (line.trim().startsWith("$$")) {
      const trimmed = line.trim();
      if (trimmed.length > 4 && trimmed.endsWith("$$")) {
        out.push({ t: "math", v: trimmed.slice(2, -2) });
        i++;
      } else {
        const body = [trimmed.slice(2)];
        i++;
        while (i < lines.length && !lines[i].trim().endsWith("$$")) body.push(lines[i++]);
        if (i < lines.length) {
          body.push(lines[i].trim().slice(0, -2));
          i++;
        }
        out.push({ t: "math", v: body.join("\n") });
      }
      continue;
    }
    if (line.trim().startsWith("\\[")) {
      const trimmed = line.trim();
      if (trimmed.length > 4 && trimmed.endsWith("\\]")) {
        out.push({ t: "math", v: trimmed.slice(2, -2) });
        i++;
      } else {
        const body = [trimmed.slice(2)];
        i++;
        while (i < lines.length && !lines[i].trim().endsWith("\\]")) body.push(lines[i++]);
        if (i < lines.length) {
          body.push(lines[i].trim().slice(0, -2));
          i++;
        }
        out.push({ t: "math", v: body.join("\n") });
      }
      continue;
    }
    const heading = /^(#{1,})\s+(.*)$/.exec(line);
    if (heading) {
      out.push({ t: "heading", level: Math.min(4, heading[1].length) as 1 | 2 | 3 | 4, c: inlines(heading[2]) });
      i++;
      continue;
    }
    if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      out.push({ t: "hr" });
      i++;
      continue;
    }
    if (depth < MAX_DEPTH && listMatch(line)) {
      const parsed = parseList(lines, i, depth);
      out.push(parsed[0]);
      i = parsed[1];
      continue;
    }
    if (depth < MAX_DEPTH && /^\s*>/.test(line)) {
      const quoted: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) quoted.push(lines[i++].replace(/^\s*> ?/, ""));
      out.push({ t: "quote", c: parseBlocks(quoted, depth + 1) });
      continue;
    }
    if (i + 1 < lines.length && line.includes("|") && separator(lines[i + 1])) {
      const head = cells(line).map(inlines);
      const rows: Inline[][][] = [];
      i += 2;
      while (i < lines.length && lines[i].trim()) {
        const row = cells(lines[i++]);
        while (row.length < head.length) row.push("");
        rows.push(row.slice(0, head.length).map(inlines));
      }
      out.push({ t: "table", head, rows });
      continue;
    }
    const para = [line.trim()];
    i++;
    while (i < lines.length && lines[i].trim()) {
      if (lines[i].startsWith("```") || /^(#{1,})\s+/.test(lines[i]) || /^\s*>/.test(lines[i]) || listMatch(lines[i])) break;
      if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(lines[i])) break;
      if (i + 1 < lines.length && lines[i].includes("|") && separator(lines[i + 1])) break;
      para.push(lines[i++].trim());
    }
    out.push({ t: "para", c: inlines(para.join(" ")) });
  }
  return out;
}

export function parseMarkdown(md: string): Block[] {
  try {
    const text = String(md).slice(0, MAX_INPUT).replace(/\r\n?/g, "\n");
    let lines = text.split("\n");
    if (lines[0] === "---") {
      const end = lines.indexOf("---", 1);
      if (end >= 0) lines = lines.slice(end + 1);
    }
    return parseBlocks(lines, 0).slice(0, MAX_BLOCKS);
  } catch {
    // Toute entrée doit rester affichable, même pathologique.
    return [];
  }
}
