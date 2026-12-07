/** Console « Données » : le garde lexical laisse passer une lecture, refuse tout le reste en nommant pourquoi. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkReadOnlySql } from "../lib/admin/sql-guard";

const HIDDEN = new Set(["accounts", "oauth_tokens", "app_meta"]);
const refused = (sql: string) => {
  const r = checkReadOnlySql(sql, HIDDEN);
  assert.equal(r.ok, false, `devait être refusé : ${sql}`);
  return r.ok ? "" : r.reason;
};

test("une lecture passe, sans le point-virgule final", () => {
  assert.deepEqual(checkReadOnlySql("SELECT id, email FROM users ORDER BY created_at DESC;", HIDDEN), {
    ok: true,
    sql: "SELECT id, email FROM users ORDER BY created_at DESC",
  });
  assert.equal(checkReadOnlySql("with x as (select 1 as n) select n from x", HIDDEN).ok, true);
});

test("une écriture ou une commande est refusée, avec le mot fautif", () => {
  assert.match(refused("DELETE FROM users"), /SELECT ou WITH/);
  assert.match(refused("WITH d AS (DELETE FROM users RETURNING id) SELECT * FROM d"), /« delete »/);
  assert.match(refused("SELECT * INTO copie FROM users"), /« into »/);
  assert.match(refused("SELECT * FROM users FOR UPDATE"), /« update »/);
  assert.match(refused("SELECT * FROM users FOR SHARE"), /verrou/);
  assert.match(refused("SELECT 1; DROP TABLE users"), /seule instruction/);
  assert.match(refused("WITH x AS (SELECT 1) REPLACE INTO users (id) VALUES ('u')"), /« into »/);
  assert.match(refused("PRAGMA writable_schema = 1"), /SELECT ou WITH/);
  assert.match(refused(""), /vide/);
});

test("un mot interdit dans une chaîne, un commentaire ou un nom entre guillemets ne gêne pas", () => {
  const ok = (sql: string) => assert.equal(checkReadOnlySql(sql, HIDDEN).ok, true, sql);
  ok("SELECT 'delete; drop table users' AS texte FROM users");
  ok("SELECT count(*) AS n -- puis delete\nFROM users");
  ok("SELECT /* update ; delete */ id FROM users");
  ok("SELECT \"update\" FROM (SELECT 1 AS \"update\") t");
  ok("SELECT 'it''s ; insert' AS t FROM users");
  ok("SELECT substr(created_at, 1, 10) AS jour, count(*) FROM users GROUP BY 1 ORDER BY 1");
  ok("SELECT pg_size_pretty(1024::bigint), pg_typeof(1)");
  ok("SELECT comment, owner, lock, set FROM (SELECT 1 AS comment, 2 AS owner, 3 AS lock, 4 AS set) t");
  assert.match(refused("SELECT 'non fermée"), /chaîne non fermée/);
  assert.match(refused("SELECT 1 /* jamais fermé"), /commentaire non fermé/);
});

test("les fonctions qui lisent le serveur, exécutent du SQL ou verrouillent sont refusées", () => {
  assert.match(refused("SELECT pg_read_file('/etc/passwd')"), /« pg_read_file »/);
  assert.match(refused("SELECT \"pg_read_file\"('/etc/passwd')"), /« pg_read_file »/);
  assert.match(refused("SELECT pg_catalog.pg_ls_dir('.')"), /pg_catalog/);
  assert.match(refused("SELECT query_to_xml('select * from accounts', true, true, '')"), /« query_to_xml »/);
  assert.match(refused("SELECT * FROM ts_stat('select 1')"), /« ts_stat »/);
  assert.match(refused("SELECT pg_advisory_lock(1)"), /« pg_advisory_lock »/);
  assert.match(refused("SELECT set_config('x', 'y', false)"), /« set_config »/);
  assert.match(refused("SELECT current_setting('data_directory')"), /« current_setting »/);
  assert.match(refused("SELECT lo_get(1)"), /« lo_get »/);
  assert.match(refused("SELECT nextval('users_id_seq')"), /« nextval »/);
  assert.match(refused("SELECT load_extension('x')"), /« load_extension »/);
  assert.match(refused("SELECT * FROM dblink('x', 'y') AS t(a int)"), /« dblink »/);
  assert.match(refused("SELECT U&'\\0064elete'"), /Unicode/);
});

test("les tables système et les tables non exposées sont refusées, même entre guillemets", () => {
  assert.match(refused("SELECT * FROM pg_shadow"), /« pg_shadow »/);
  assert.match(refused("SELECT * FROM information_schema.tables"), /« information_schema »/);
  assert.match(refused("SELECT * FROM sqlite_master"), /« sqlite_master »/);
  assert.match(refused("SELECT * FROM pragma_table_info('users')"), /« pragma_table_info »/);
  assert.match(refused("SELECT access_token FROM accounts"), /« accounts » n'est pas exposée/);
  assert.match(refused("SELECT * FROM \"OAuth_Tokens\""), /« oauth_tokens » n'est pas exposée/);
  assert.match(refused("WITH x AS (SELECT * FROM app_meta) SELECT * FROM x"), /« app_meta »/);
  // Juste après AS, c'est un nom donné par la requête, pas une table.
  assert.equal(checkReadOnlySql("SELECT count(*) AS accounts FROM users", HIDDEN).ok, true);
});

test("ce que Postgres et SQLite lisent autrement est refusé : rien ne se cache derrière un faux commentaire ou une fausse chaîne", () => {
  const hidden = new Set(["oauth_tokens", "accounts"]);
  const no = (sql: string) => assert.equal(checkReadOnlySql(sql, hidden).ok, false, sql);
  // « -- » se ferme aussi sur \r en Postgres.
  no("SELECT 1 --\r; COMMIT; UPDATE users SET email = 'x'; --");
  no("SELECT --\rquery_to_xml('select 1', true, false, '') AS x");
  // SQLite n'imbrique pas les commentaires.
  no("SELECT 1 /* /* */ , (SELECT token_hash FROM oauth_tokens) AS t -- */");
  // Identifiants SQLite [x] et `x`, chaînes dollar et E'…'.
  no("SELECT 1 AS [a'], (SELECT token_hash FROM oauth_tokens) AS [b']");
  no("SELECT 1 AS `a'`, (SELECT token_hash FROM oauth_tokens) AS `b'`");
  no("SELECT $a$, (SELECT token_hash FROM oauth_tokens), $a$");
  no("SELECT E'\\', (SELECT token_hash FROM oauth_tokens) AS t, ''");
  // Nom de table entre apostrophes (SQLite), qualifié par son schéma.
  no("SELECT * FROM 'oauth_tokens'");
  no("SELECT * FROM main.accounts");
  no("SELECT * FROM public.oauth_tokens");
  no('SELECT * FROM "public"."accounts"');
  // Les nombres restent lisibles.
  assert.equal(checkReadOnlySql("SELECT 1.5, .5, 1e3, 0x1F, u.created_at FROM users u", hidden).ok, true);
});

