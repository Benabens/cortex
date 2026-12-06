// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
/**
 * CONSOLE ADMIN — garde lexical des requêtes de la page « Données ». Première barrière seulement :
 * la requête passe ensuite dans une transaction en lecture seule, avec un délai maximum, et Postgres
 * vérifie sur son plan qu'elle ne lit que les tables exposées (lib/admin/sql-run). Ici on refuse ce qui
 * n'est pas une lecture, ce qui sort des tables du produit et ce qui atteint le serveur lui-même.
 *
 * Les chaînes, les identifiants entre guillemets et les commentaires sont lus comme tels : un mot
 * interdit dans une chaîne ne gêne pas, un nom de fonction entre guillemets ne passe pas.
 */

export type SqlCheck = { ok: true; sql: string } | { ok: false; reason: string };

/** Longueur maximale d'une requête : de quoi écrire une vraie analyse, pas un fichier. */
export const MAX_SQL_CHARS = 10_000;

type Token = { kind: "word" | "quoted" | "string" | "number" | "punct"; text: string };

/**
 * Les seules écritures possibles dans UNE instruction qui commence par SELECT ou WITH : un CTE qui
 * modifie (INSERT, UPDATE, DELETE, MERGE ; aussi après WITH en SQLite), SELECT INTO, FOR UPDATE. Les
 * autres commandes (DROP, COPY, SET, PRAGMA…) ne peuvent qu'ouvrir une instruction, déjà refusée : on
 * ne les interdit pas comme mots, sinon des colonnes comme `comment` ou `owner` deviendraient illisibles.
 */
const WRITE_WORDS = new Set(["insert", "update", "delete", "merge", "into"]);

/** Fonctions qui lisent des fichiers, exécutent du SQL écrit dans une chaîne, verrouillent ou changent la session. */
const SERVER_FUNCTIONS = new Set([
  "ts_stat", "ts_rewrite", "set_config", "current_setting", "nextval", "setval", "currval", "lastval",
  "load_extension", "readfile", "writefile", "edit", "fts3_tokenizer",
]);
const SERVER_PREFIXES = ["lo_", "dblink", "txid_", "query_to_", "cursor_to_", "table_to_", "schema_to_", "database_to_"];
/** Les seules fonctions `pg_*` utiles à une analyse, et sans effet. */
const SAFE_PG_FUNCTIONS = new Set(["pg_size_pretty", "pg_typeof"]);
/** Catalogues et objets du serveur : rien à y lire depuis la console. */
const isSystemName = (name: string) =>
  name === "pg_catalog" || name === "information_schema" || /^(pg_|sqlite_|pragma_)/.test(name);

/** Fonction refusée par la console, qu'elle soit écrite dans la requête ou trouvée dans le plan de Postgres. */
export const isServerFunction = (name: string): boolean =>
  SERVER_FUNCTIONS.has(name) || SERVER_PREFIXES.some((p) => name.startsWith(p)) || (isSystemName(name) && !SAFE_PG_FUNCTIONS.has(name));

function lex(sql: string): Token[] | string {
  const out: Token[] = [];
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const c = sql[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === "-" && sql[i + 1] === "-") {
      while (i < n && sql[i] !== "\n") i++;
      continue;
    }
    if (c === "/" && sql[i + 1] === "*") {
      // Postgres imbrique les commentaires de bloc : on compte la profondeur.
      let depth = 1;
      i += 2;
      while (i < n && depth > 0) {
        if (sql[i] === "/" && sql[i + 1] === "*") { depth++; i += 2; }
        else if (sql[i] === "*" && sql[i + 1] === "/") { depth--; i += 2; }
        else i++;
      }
      if (depth > 0) return "commentaire non fermé";
      continue;
    }
    if (c === "'") {
      let j = i + 1;
      for (;;) {
        if (j >= n) return "chaîne non fermée";
        if (sql[j] === "'" && sql[j + 1] === "'") { j += 2; continue; }
        if (sql[j] === "'") break;
        j++;
      }
      out.push({ kind: "string", text: sql.slice(i + 1, j) });
      i = j + 1;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      for (;;) {
        if (j >= n) return "identifiant entre guillemets non fermé";
        if (sql[j] === '"' && sql[j + 1] === '"') { j += 2; continue; }
        if (sql[j] === '"') break;
        j++;
      }
      out.push({ kind: "quoted", text: sql.slice(i + 1, j).replace(/""/g, '"').toLowerCase() });
      i = j + 1;
      continue;
    }
    if (c === "$") {
      // Chaîne « dollar » de Postgres : $$…$$ ou $balise$…$balise$ (un paramètre $1 n'a rien à faire ici).
      const tag = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i));
      if (!tag) return "« $ » inattendu";
      const end = sql.indexOf(tag[0], i + tag[0].length);
      if (end < 0) return "chaîne non fermée";
      out.push({ kind: "string", text: sql.slice(i + tag[0].length, end) });
      i = end + tag[0].length;
      continue;
    }
    if (/[A-Za-z_À-￿]/.test(c)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_$À-￿]/.test(sql[j])) j++;
      const word = sql.slice(i, j);
      // E'…' : antislash d'échappement ; U&'…' ou U&"…" : échappements Unicode, refusés plutôt que décodés.
      if ((word === "E" || word === "e") && sql[j] === "'") {
        let k = j + 1;
        for (;;) {
          if (k >= n) return "chaîne non fermée";
          if (sql[k] === "\\") { k += 2; continue; }
          if (sql[k] === "'" && sql[k + 1] === "'") { k += 2; continue; }
          if (sql[k] === "'") break;
          k++;
        }
        out.push({ kind: "string", text: sql.slice(j + 1, k) });
        i = k + 1;
        continue;
      }
      if ((word === "U" || word === "u") && sql[j] === "&") return "échappements Unicode (U&) refusés";
      out.push({ kind: "word", text: word.toLowerCase() });
      i = j;
      continue;
    }
    if (/[0-9.]/.test(c)) {
      let j = i + 1;
      while (j < n && /[0-9.eE_xXa-fA-F]/.test(sql[j])) j++;
      out.push({ kind: "number", text: sql.slice(i, j) });
      i = j;
      continue;
    }
    out.push({ kind: "punct", text: c });
    i++;
  }
  return out;
}

/**
 * Vérifie qu'une requête n'est qu'une lecture des tables exposées. `hidden` : les tables de la base qui
 * ne le sont pas (lues à l'exécution, donc une table nouvelle est cachée tant qu'on ne l'expose pas).
 */
export function checkReadOnlySql(input: string, hidden: ReadonlySet<string>): SqlCheck {
  const sql = input.trim().replace(/;\s*$/, "").trim();
  if (!sql) return { ok: false, reason: "Requête vide." };
  if (sql.length > MAX_SQL_CHARS) return { ok: false, reason: `Requête trop longue (${MAX_SQL_CHARS} caractères au plus).` };
  const tokens = lex(sql);
  if (typeof tokens === "string") return { ok: false, reason: `Requête illisible : ${tokens}.` };
  if (tokens.some((t) => t.kind === "punct" && t.text === ";")) return { ok: false, reason: "Une seule instruction à la fois." };

  const first = tokens[0];
  if (first?.kind !== "word" || (first.text !== "select" && first.text !== "with")) {
    return { ok: false, reason: "Lecture seulement : la requête commence par SELECT ou WITH." };
  }

  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k];
    if (t.kind !== "word" && t.kind !== "quoted") continue;
    const next = tokens[k + 1];
    const prev = tokens[k - 1];
    const called = next?.kind === "punct" && next.text === "(";
    if (t.kind === "word") {
      if (WRITE_WORDS.has(t.text)) return { ok: false, reason: `Lecture seulement : « ${t.text} » écrit ou change la base.` };
      if (t.text === "for" && next?.kind === "word" && (next.text === "share" || next.text === "key" || next.text === "no")) {
        return { ok: false, reason: "Lecture seulement : pas de verrou sur les lignes (FOR SHARE)." };
      }
    }
    if (called && (SERVER_FUNCTIONS.has(t.text) || SERVER_PREFIXES.some((p) => t.text.startsWith(p)))) {
      return { ok: false, reason: `« ${t.text} » : fonction du serveur refusée (fichiers, SQL dans une chaîne, verrous ou réglages).` };
    }
    if (isSystemName(t.text) && !(called && SAFE_PG_FUNCTIONS.has(t.text))) {
      return { ok: false, reason: `« ${t.text} » : catalogues et fonctions du serveur hors d'atteinte ; seules les tables du produit se lisent.` };
    }
    // Juste après AS vient un nom que la requête donne (colonne, sous-requête), jamais une table lue.
    const named = prev?.kind === "word" && prev.text === "as";
    if (hidden.has(t.text) && !named) {
      return { ok: false, reason: `« ${t.text} » n'est pas exposée à la console (jetons, secrets ou état interne). Si c'est un alias, renomme-le.` };
    }
  }
  return { ok: true, sql };
}
