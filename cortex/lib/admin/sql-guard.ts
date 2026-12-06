// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
/**
 * CONSOLE ADMIN — garde lexical des requêtes de la page « Données ». Première barrière seulement :
 * la requête passe ensuite dans une transaction en lecture seule, avec un délai maximum, et Postgres
 * vérifie sur son plan qu'elle ne lit que les tables exposées (lib/admin/sql-run). Ici on refuse ce qui
 * n'est pas une lecture, ce qui sort des tables du produit et ce qui atteint le serveur lui-même.
 *
 * Les chaînes, les identifiants entre guillemets et les commentaires sont lus comme tels : un mot
 * interdit dans une chaîne ne gêne pas, un nom de fonction entre guillemets ne passe pas.
 *
 * Le garde ne lit que ce que Postgres et SQLite lisent de la même façon ; le reste est refusé plutôt
 * que deviné (sinon un bout de requête que le garde croit commenté serait du code pour la base) :
 * commentaires imbriqués, chaînes « dollar » et E'…', identifiants [x] et `x`, échappements U&.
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
      // Postgres ferme « -- » sur \n comme sur \r : s'arrêter au premier des deux.
      while (i < n && sql[i] !== "\n" && sql[i] !== "\r") i++;
      continue;
    }
    if (c === "/" && sql[i + 1] === "*") {
      // Postgres imbrique les commentaires de bloc, SQLite non : un « /* » dedans est refusé.
      const end = sql.indexOf("*/", i + 2);
      if (end < 0) return "commentaire non fermé";
      if (sql.slice(i + 2, end).includes("/*")) return "commentaires imbriqués refusés";
      i = end + 2;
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
    // $$…$$ (Postgres) est une variable pour SQLite ; [x] et `x` (SQLite) ne se lisent pas en Postgres.
    if (c === "$") return "« $ » refusé (chaînes « dollar » et paramètres) : écris la chaîne entre apostrophes";
    if (c === "[" || c === "]" || c === "`") return `« ${c} » refusé : mets les identifiants entre guillemets doubles`;
    if (/[A-Za-z_À-￿]/.test(c)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_$À-￿]/.test(sql[j])) j++;
      const word = sql.slice(i, j);
      // E'…' : l'antislash y échappe en Postgres, pas en SQLite ; U&'…' : échappements Unicode.
      if ((word === "E" || word === "e") && sql[j] === "'") return "chaînes E'…' refusées : écris la chaîne sans échappement";
      if ((word === "U" || word === "u") && sql[j] === "&") return "échappements Unicode (U&) refusés";
      out.push({ kind: "word", text: word.toLowerCase() });
      i = j;
      continue;
    }
    // Un nombre commence par un chiffre (ou « . » suivi d'un chiffre) : `main.accounts` reste deux mots.
    if (/[0-9]/.test(c) || (c === "." && /[0-9]/.test(sql[i + 1] ?? ""))) {
      const m = /^(0[xX][0-9a-fA-F_]+|[0-9_]*\.?[0-9_]+(?:[eE][+-]?[0-9_]+)?|[0-9_]+\.)/.exec(sql.slice(i));
      const len = m ? m[0].length : 1;
      out.push({ kind: "number", text: sql.slice(i, i + len) });
      i += len;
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
    // SQLite lit `FROM 'jetons'` comme un nom de table : une chaîne qui nomme une table cachée est refusée.
    if (t.kind === "string" && hidden.has(t.text.toLowerCase())) {
      return { ok: false, reason: `« ${t.text} » nomme une table qui n'est pas exposée à la console, même entre apostrophes.` };
    }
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
    if (isSystemName(t.text) && !(called && SAFE_PG_FUNCTIONS.has(t.text))) {
      return { ok: false, reason: `« ${t.text} » : catalogues et fonctions du serveur hors d'atteinte ; seules les tables du produit se lisent.` };
    }
    if (called && isServerFunction(t.text)) {
      return { ok: false, reason: `« ${t.text} » : fonction du serveur refusée (fichiers, SQL dans une chaîne, verrous ou réglages).` };
    }
    // Juste après AS vient un nom que la requête donne (colonne, sous-requête), jamais une table lue.
    const named = prev?.kind === "word" && prev.text === "as";
    if (hidden.has(t.text) && !named) {
      return { ok: false, reason: `« ${t.text} » n'est pas exposée à la console (jetons, secrets ou état interne). Si c'est un alias, renomme-le.` };
    }
  }
  return { ok: true, sql };
}
