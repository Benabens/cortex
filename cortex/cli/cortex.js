#!/usr/bin/env node
"use strict";
/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * cortex : envoie les PDF d'un dossier de cours dans Cortex, sans passer par un assistant.
 *
 *   cortex login              range le jeton personnel créé sur la page Compte
 *   cortex push <dossier>     envoie les fichiers nouveaux ou modifiés
 *   cortex logout             efface le jeton de cet ordinateur
 *
 * Un seul fichier, sans dépendance, Node 20 ou plus. Installé sans extension : il reste en CommonJS.
 * Il ne modifie jamais le dossier de cours et ne contient aucun secret. Le jeton ne part que vers l'adresse pour
 * laquelle il a été rangé, en HTTPS, sans suivre de redirection ; il n'est jamais un argument de processus.
 * Contrat de l'API et codes de sortie : docs/PUSH.md.
 */
if (Number(process.versions.node.split(".")[0]) < 20) {
  process.stderr.write(`cortex : Node 20 ou plus est nécessaire / Node 20 or later is required (${process.version}). https://nodejs.org\n`);
  process.exit(1);
}

const { spawnSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

/** Remplacée par l'adresse de l'instance qui sert ce fichier (app/cli/cortex/route.ts). */
const DEFAULT_ORIGIN = "https://app.cortexexam.com";
const VERSION = "1";
/** Formats que Cortex lit. Un dossier n'envoie que ses PDF ; --all ajoute les autres. */
const FORMATS = [".pdf", ".md", ".txt", ".html", ".htm"];
/** Dossiers qui partent d'eux-mêmes. Ailleurs, seule une annale reconnue par Cortex est prise. */
const COURSE_FOLDERS = ["annales", "series", "cours"];
const PLAN_FILES = 500;
const MAX_ENTRIES = 20_000;
const EXIT = { ok: 0, error: 1, usage: 2, token: 3, course: 4, retry: 5, refused: 6, interrupted: 130 };

// ───────────────────────────── textes ─────────────────────────────

const FR = {
  help: (o) => `cortex : envoie les PDF de tes cours dans Cortex.

  cortex login                 connecte cet ordinateur (jeton à créer sur ${o}/compte)
  cortex push <dossier>        envoie les fichiers nouveaux ou modifiés d'un cours
  cortex push <fichier.pdf>    envoie ce fichier
  cortex logout                efface le jeton de cet ordinateur

Options de push :
  --course <id, code ou nom>   choisit le cours (retenu pour ce dossier)
  --all                        envoie tout le dossier, pas seulement annales/, series/, cours/ et les annales
  --dry-run                    montre ce qui partirait, sans rien envoyer
  --json                       résultat en JSON

Un envoi coupé reprend en relançant la même commande.`,
  add_path: (d) => `Pour taper « cortex » depuis n'importe où, colle cette ligne puis ouvre un nouveau terminal :\n  ${d}`,
  usage: "Commande incomplète. Exemple : cortex push <dossier du cours>",
  unknown_option: (o) => `Option inconnue : ${o}. Lance « cortex » pour voir l'aide.`,
  unknown_command: (c) => `Commande inconnue : ${c}. Lance « cortex » pour voir l'aide.`,
  token_in_arguments: (o) => `Ne mets jamais le jeton dans la commande : il reste dans l'historique du terminal. Révoque-le sur ${o}/compte, crée-en un autre, puis lance « cortex login ».`,
  url_invalid: "CORTEX_URL doit être une adresse https (http seulement pour cet ordinateur), sans identifiant ni chemin.",
  path_missing: (p) => `Introuvable : ${p}`,
  path_unreadable: (p) => `Lecture refusée : ${p}. Vérifie les droits du dossier et l'accès du terminal à tes fichiers.`,
  path_never_sent: (p) => `Un fichier caché ou un dossier technique ne part jamais : ${p}`,
  too_many_entries: (n) => `Plus de ${n} fichiers dans ce dossier. Donne un dossier de cours, ou un sous-dossier.`,
  token_prompt: (o) => `Jeton à créer sur ${o}/compte. Colle-le ici (il ne s'affiche pas), puis Entrée : `,
  token_not_a_token: (o) => `Ce n'est pas un jeton Cortex. Il commence par cx_push_ et se crée sur ${o}/compte.`,
  push_token_invalid: (o) => `Jeton refusé : faux, expiré ou révoqué. Crée-en un autre sur ${o}/compte, puis lance « cortex login ».`,
  token_missing: (o) => `Cet ordinateur n'est pas connecté. Crée un jeton sur ${o}/compte, puis lance « cortex login ».`,
  token_store_failed: (m) => `Le jeton n'a pas pu être rangé : ${m}`,
  logged_in: (n) => `Connecté : ${n} cours dans ton compte.`,
  stored_keychain: "Jeton rangé dans le trousseau de cet ordinateur.",
  stored_file: (f) => `Jeton rangé dans ${f}, lisible par toi seul.`,
  logged_out: "Jeton effacé de cet ordinateur.",
  token_delete_failed: "Le trousseau garde encore le jeton. Efface l'entrée « cortex push » dans l'app Trousseaux d'accès.",
  logout_env: "CORTEX_PUSH_TOKEN reste défini dans ce terminal.",
  revoke_hint: (o) => `Pour le révoquer partout : ${o}/compte`,
  redirect_refused: "Le serveur renvoie vers une autre adresse. Rien n'a été envoyé là-bas ; vérifie CORTEX_URL.",
  push_disabled: "L'envoi depuis l'ordinateur n'est pas activé sur ce serveur.",
  bad_response: "Réponse inattendue du serveur. Vérifie CORTEX_URL, ou réinstalle la commande depuis la page Compte.",
  unavailable: "Cortex ne répond pas. Vérifie ta connexion, puis relance la même commande : ce qui est arrivé n'est pas renvoyé.",
  interrupted: "Interrompu. Relance la même commande pour reprendre.",
  unexpected: (m) => `Erreur inattendue : ${m}`,
  no_course: (o) => `Ton compte n'a pas encore de cours. Crées-en un sur ${o}, puis relance.`,
  course_choose: "Quel cours ? Relance avec l'une de ces lignes :",
  course_unknown: "Ce cours n'est pas dans ton compte. Relance avec l'une de ces lignes :",
  file_unreadable: "lecture impossible",
  file_changing: "le fichier change pendant l'envoi",
  server_error: "le serveur échoue sur ce fichier",
  upload_stuck: "le serveur n'a pas fini de le ranger, relance dans quelques minutes",
  course_line: (c) => `Cours : ${c}`,
  to_send: (n, b) => `À envoyer : ${n} (${b})`,
  unchanged: (n) => `Inchangés : ${n}`,
  ignored: (n) => `Ignorés : ${n}`,
  ignored_hint: "  « --all » les envoie quand Cortex sait les lire.",
  refused: (n) => `Refusés : ${n}`,
  failed: (n) => `Pas encore arrivés : ${n}. Relance la même commande.`,
  more: (n) => `  … et ${n} de plus (liste complète avec --json)`,
  nothing: "Aucun fichier à envoyer dans ce dossier.",
  sending: (i, n, f) => `[${i}/${n}] ${f}`,
  sent: (n, b) => `Envoyés : ${n} (${b})`,
  all_there: "Tout est déjà dans Cortex.",
  dry: "Essai : rien n'a été envoyé.",
  category: { past_exam: "annale", lecture: "cours", exercises: "série", notes: "notes", sample_questions: "questions types", exam_info: "infos d'examen" },
  indexing: {
    started: "Indexation lancée : les fichiers seront utilisables dans quelques minutes.",
    running: "Indexation en cours.",
    up_to_date: "Indexation à jour.",
    waiting: "Indexation en attente : Cortex la lancera seul.",
    not_started: "Quota d'imports du jour atteint : Cortex indexera ces fichiers plus tard, sans rien relancer.",
    failed: "La dernière indexation a échoué : Cortex réessaiera seul.",
  },
  not_prepared: (u) => `Ce cours n'a pas encore été préparé : pour que tes examens suivent ses notions, lance « Préparer le cours » sur ${u}`,
  units: ["o", "Ko", "Mo", "Go"],
  comma: ",",
};
const EN = {
  help: (o) => `cortex: sends the PDFs of your courses to Cortex.

  cortex login                 connects this computer (create a token at ${o}/compte)
  cortex push <folder>         sends the new or changed files of a course
  cortex push <file.pdf>       sends that file
  cortex logout                removes the token from this computer

Options for push:
  --course <id, code or name>  picks the course (remembered for this folder)
  --all                        sends the whole folder, not only annales/, series/, cours/ and past exams
  --dry-run                    shows what would be sent, sends nothing
  --json                       result as JSON

An interrupted upload resumes when you run the same command again.`,
  add_path: (d) => `To type "cortex" from anywhere, paste this line, then open a new terminal:\n  ${d}`,
  usage: "Incomplete command. Example: cortex push <course folder>",
  unknown_option: (o) => `Unknown option: ${o}. Run "cortex" for help.`,
  unknown_command: (c) => `Unknown command: ${c}. Run "cortex" for help.`,
  token_in_arguments: (o) => `Never put the token in the command: it stays in your terminal history. Revoke it at ${o}/compte, create another one, then run "cortex login".`,
  url_invalid: "CORTEX_URL must be an https address (http only for this computer), without credentials or a path.",
  path_missing: (p) => `Not found: ${p}`,
  path_unreadable: (p) => `Cannot read ${p}. Check the folder's permissions and your terminal's access to your files.`,
  path_never_sent: (p) => `Hidden files and technical folders are never sent: ${p}`,
  too_many_entries: (n) => `More than ${n} files in this folder. Give a course folder, or a subfolder.`,
  token_prompt: (o) => `Create a token at ${o}/compte. Paste it here (it stays hidden), then press Enter: `,
  token_not_a_token: (o) => `This is not a Cortex token. It starts with cx_push_ and is created at ${o}/compte.`,
  push_token_invalid: (o) => `Token refused: wrong, expired or revoked. Create another one at ${o}/compte, then run "cortex login".`,
  token_missing: (o) => `This computer is not connected. Create a token at ${o}/compte, then run "cortex login".`,
  token_store_failed: (m) => `The token could not be stored: ${m}`,
  logged_in: (n) => `Connected: ${n} course${n === 1 ? "" : "s"} in your account.`,
  stored_keychain: "Token stored in this computer's keychain.",
  stored_file: (f) => `Token stored in ${f}, readable by you only.`,
  logged_out: "Token removed from this computer.",
  token_delete_failed: "The keychain still holds the token. Delete the \"cortex push\" entry in the Keychain Access app.",
  logout_env: "CORTEX_PUSH_TOKEN is still set in this terminal.",
  revoke_hint: (o) => `To revoke it everywhere: ${o}/compte`,
  redirect_refused: "The server redirects to another address. Nothing was sent there; check CORTEX_URL.",
  push_disabled: "Sending from a computer is not enabled on this server.",
  bad_response: "Unexpected answer from the server. Check CORTEX_URL, or reinstall the command from the Account page.",
  unavailable: "Cortex is not answering. Check your connection, then run the same command again: what arrived is not sent twice.",
  interrupted: "Interrupted. Run the same command again to resume.",
  unexpected: (m) => `Unexpected error: ${m}`,
  no_course: (o) => `Your account has no course yet. Create one at ${o}, then run this again.`,
  course_choose: "Which course? Run one of these lines:",
  course_unknown: "This course is not in your account. Run one of these lines:",
  file_unreadable: "cannot be read",
  file_changing: "the file keeps changing while it is sent",
  server_error: "the server fails on this file",
  upload_stuck: "the server has not finished storing it, try again in a few minutes",
  course_line: (c) => `Course: ${c}`,
  to_send: (n, b) => `To send: ${n} (${b})`,
  unchanged: (n) => `Unchanged: ${n}`,
  ignored: (n) => `Ignored: ${n}`,
  ignored_hint: "  \"--all\" sends those Cortex can read.",
  refused: (n) => `Refused: ${n}`,
  failed: (n) => `Not there yet: ${n}. Run the same command again.`,
  more: (n) => `  … and ${n} more (full list with --json)`,
  nothing: "No file to send in this folder.",
  sending: (i, n, f) => `[${i}/${n}] ${f}`,
  sent: (n, b) => `Sent: ${n} (${b})`,
  all_there: "Everything is already in Cortex.",
  dry: "Dry run: nothing was sent.",
  category: { past_exam: "past exam", lecture: "lecture", exercises: "exercises", notes: "notes", sample_questions: "sample questions", exam_info: "exam info" },
  indexing: {
    started: "Indexing started: the files will be usable in a few minutes.",
    running: "Indexing in progress.",
    up_to_date: "Indexing up to date.",
    waiting: "Indexing pending: Cortex will start it on its own.",
    not_started: "Today's import quota is reached: Cortex will index these files later, nothing to run again.",
    failed: "The last indexing failed: Cortex will try again on its own.",
  },
  not_prepared: (u) => `This course has not been prepared yet: to have your exams follow its topics, run "Prepare course" at ${u}`,
  units: ["B", "KB", "MB", "GB"],
  comma: ".",
};
const LANG = /^fr/i.test(process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || "") ? "fr" : "en";
const T = LANG === "fr" ? FR : EN;

// ───────────────────────────── sorties : jamais le jeton, jamais un caractère de contrôle ─────────────────────────────

const mask = (s) => String(s).replace(/cx_push_[A-Za-z0-9_-]+/g, "cx_push_…");
const clean = (s) => mask(s).replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, "");
let jsonMode = false;
let progressLine = false;
const endProgress = () => { if (progressLine) { process.stderr.write("\r\u001b[K"); progressLine = false; } };
const say = (s) => { if (!jsonMode) { endProgress(); process.stdout.write(`${clean(s)}\n`); } };
const complain = (s) => { endProgress(); process.stderr.write(`${clean(s)}\n`); };
const progress = (s) => {
  if (jsonMode || !process.stderr.isTTY) return;
  process.stderr.write(`\r\u001b[K${clean(s).slice(0, Math.max(20, (process.stderr.columns || 80) - 1))}`);
  progressLine = true;
};
const size = (n) => {
  let u = 0;
  while (n >= 1000 && u < 3) { n /= 1000; u++; }
  return `${(u ? n.toFixed(1) : String(n)).replace(".", T.comma)} ${T.units[u]}`;
};

/** Arrêt de la commande : code stable pour les scripts, phrase pour l'étudiant, code de sortie. */
class Stop extends Error {
  constructor(exit, code, message, extra) { super(message); this.exit = exit; this.code = code; this.extra = extra || {}; this.answered = false; }
}
/** Ce fichier-là seulement. `later` : relancer suffit. */
class FileProblem extends Error {
  constructor(code, message, later) { super(message); this.code = code; this.later = !!later; }
}

// ───────────────────────────── réglages et rangement du jeton ─────────────────────────────

const TOKEN = /^cx_push_[A-Za-z0-9_-]+$/;
const KEYCHAIN_SERVICE = "cortex push";
const configDir = () => process.env.CORTEX_CONFIG_DIR || path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "cortex");
const tokenFile = () => path.join(configDir(), "token.json");
const foldersFile = () => path.join(configDir(), "folders.json");

function originOf(raw) {
  let u = null;
  try { u = new URL(raw); } catch { /* dit plus bas */ }
  const local = !!u && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  const ok = !!u && (u.protocol === "https:" || (u.protocol === "http:" && local)) && !u.username && !u.password && u.pathname === "/" && !u.search && !u.hash;
  if (!ok) throw new Stop(EXIT.usage, "url_invalid", T.url_invalid);
  return u.origin;
}

function readMap(file) {
  try {
    const v = JSON.parse(fs.readFileSync(file, "utf8"));
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch { return {}; }
}
/** Écriture d'un seul tenant : le fichier naît en 600 dans un dossier 700, l'ancien n'est jamais à moitié réécrit. */
function writeMap(file, map) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.chmodSync(path.dirname(file), 0o700);
  if (!Object.keys(map).length) { fs.rmSync(file, { force: true }); return; }
  const tmp = `${file}.${crypto.randomBytes(6).toString("hex")}`;
  try {
    fs.writeFileSync(tmp, `${JSON.stringify(map, null, 2)}\n`, { mode: 0o600, flag: "wx" });
    fs.renameSync(tmp, file);
  } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
}

const keychainBin = () => (process.env.CORTEX_TOKEN_STORE === "file" ? null : process.env.CORTEX_SECURITY_BIN || (process.platform === "darwin" ? "/usr/bin/security" : null));
function security(args, input) {
  const r = spawnSync(keychainBin(), args, { input, encoding: "utf8", timeout: 60_000, stdio: ["pipe", "pipe", "ignore"] });
  return r.status === 0 ? r.stdout : null;
}
function keychainRead(origin) {
  if (!keychainBin()) return null;
  const v = (security(["find-generic-password", "-a", origin, "-s", KEYCHAIN_SERVICE, "-w"]) || "").trim();
  return TOKEN.test(v) ? v : null;
}
/** Le jeton passe par l'entrée standard de `security -i` : en argument, `ps` le montrerait à tout l'ordinateur. */
function keychainWrite(origin, token) {
  if (!keychainBin() || !TOKEN.test(token) || /["\\\s]/.test(origin)) return false;
  security(["-i"], `add-generic-password -U -a "${origin}" -s "${KEYCHAIN_SERVICE}" -w "${token}"\n`);
  return keychainRead(origin) === token;
}
const keychainDelete = (origin) => { if (keychainBin()) security(["delete-generic-password", "-a", origin, "-s", KEYCHAIN_SERVICE]); };

function fileDelete(origin) {
  const map = readMap(tokenFile());
  if (!(origin in map)) return;
  delete map[origin];
  writeMap(tokenFile(), map);
}
/** Range le jeton à un seul endroit ; rend la phrase qui dit où. Le fichier n'existe que si le trousseau n'a pas voulu : il est lu d'abord. */
function storeToken(origin, token) {
  if (keychainWrite(origin, token)) { fileDelete(origin); return T.stored_keychain; }
  try { writeMap(tokenFile(), { ...readMap(tokenFile()), [origin]: token }); } catch (e) { throw new Stop(EXIT.error, "token_store_failed", T.token_store_failed(e.message)); }
  keychainDelete(origin);
  return T.stored_file(tokenFile());
}
function loadToken(origin) {
  const env = process.env.CORTEX_PUSH_TOKEN;
  if (env) {
    if (!TOKEN.test(env.trim())) throw new Stop(EXIT.token, "token_not_a_token", T.token_not_a_token(origin));
    return env.trim();
  }
  const kept = readMap(tokenFile())[origin] || keychainRead(origin);
  if (typeof kept !== "string" || !TOKEN.test(kept)) throw new Stop(EXIT.token, "token_missing", T.token_missing(origin));
  return kept;
}

/** Jeton collé sans s'afficher, ou lu sur l'entrée standard quand elle n'est pas un terminal. */
function readSecret(prompt) {
  const { stdin } = process;
  return new Promise((done, fail) => {
    let typed = "";
    const finish = (fn, v) => {
      if (stdin.isTTY) { stdin.setRawMode(false); process.stderr.write("\n"); }
      stdin.removeAllListeners("data");
      stdin.pause();
      fn(v);
    };
    stdin.setEncoding("utf8");
    if (stdin.isTTY) { process.stderr.write(prompt); stdin.setRawMode(true); }
    stdin.on("data", (s) => {
      if (!stdin.isTTY) { typed += s; if (typed.length > 4096) finish(done, ""); return; }
      for (const c of s.replace(/\u001b\[20[01]~/g, "")) {
        if (c === "\u0003" || c === "\u0004") return finish(fail, new Stop(EXIT.interrupted, "interrupted", T.interrupted));
        if (c === "\r" || c === "\n") return finish(done, typed);
        if (c === "\u007f" || c === "\b") typed = typed.slice(0, -1);
        else if (typed.length < 4096) typed += c;
      }
    });
    stdin.on("end", () => finish(done, typed));
    stdin.on("error", () => finish(done, typed));
    stdin.resume();
  });
}

// ───────────────────────────── API ─────────────────────────────

const RETRY_MS = (() => { const n = Number(process.env.CORTEX_RETRY_MS || 1000); return Number.isFinite(n) && n >= 0 && n <= 60_000 ? n : 1000; })();
const TRIES = 6;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Refus de l'API, avec le code stable du contrat. */
class ApiError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

function client(origin, token) {
  /** Une requête, rejouée sur coupure, 5xx et débit dépassé. Rend le corps JSON ou lève ApiError / Stop. */
  return async function api(method, route, { json, bytes, timeout = 120_000 } = {}) {
    for (let attempt = 1; ; attempt++) {
      let answered = false;
      let wait = Math.min(30, 2 ** (attempt - 1)) * (1 + Math.random() / 4);
      try {
        const res = await fetch(`${origin}/api/push/${route}`, {
          method,
          redirect: "manual",
          signal: AbortSignal.timeout(timeout),
          headers: {
            authorization: `Bearer ${token}`,
            "accept-language": LANG,
            "user-agent": `cortex-push/${VERSION}`,
            ...(json ? { "content-type": "application/json" } : bytes ? { "content-type": "application/octet-stream" } : {}),
          },
          body: json ? JSON.stringify(json) : bytes,
        });
        const text = await res.text();
        if (res.status >= 300 && res.status < 400) throw new Stop(EXIT.error, "redirect_refused", T.redirect_refused);
        let body = null;
        try { body = JSON.parse(text); } catch { /* panne d'un intermédiaire, ou mauvaise adresse */ }
        if (res.ok) {
          if (!body || typeof body !== "object") throw new Stop(EXIT.error, "bad_response", T.bad_response);
          return body;
        }
        const code = body && typeof body.error === "string" ? body.error : null;
        if (res.status < 500 && code !== "rate_limited" && res.status !== 408) {
          if (res.status === 401) throw new Stop(EXIT.token, "push_token_invalid", T.push_token_invalid(origin));
          if (code === "push_disabled") throw new Stop(EXIT.error, code, T.push_disabled);
          if (!code) throw new Stop(EXIT.error, "bad_response", T.bad_response);
          throw new ApiError(res.status, code, typeof body.message === "string" ? body.message.slice(0, 500) : code);
        }
        answered = res.status >= 500;
        const after = Number(res.headers.get("retry-after"));
        if (Number.isFinite(after) && after > 0) wait = Math.max(wait, Math.min(after, 120));
      } catch (e) {
        if (e instanceof Stop || e instanceof ApiError) throw e;
      }
      // `answered` : le serveur répond, mais échoue sur cette requête ; les autres fichiers ont leur chance.
      if (attempt >= TRIES) throw Object.assign(new Stop(EXIT.retry, "unavailable", T.unavailable), { answered });
      await sleep(wait * RETRY_MS);
    }
  };
}

// ───────────────────────────── quel cours, quelle racine ─────────────────────────────

const plain = (s) => String(s).normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
/** Mots d'un nom : casse, accents, ponctuation et « CS200 » / « CS-200 » ne comptent pas. */
const words = (s) => plain(String(s).normalize("NFC").replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2")).replace(/(\p{L})(\d)/gu, "$1 $2").replace(/(\d)(\p{L})/gu, "$1 $2").split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const isYear = (w) => /^(19|20)\d\d$/.test(w);
const LINKS = new Set(["a", "an", "and", "au", "aux", "d", "de", "des", "du", "en", "et", "for", "in", "l", "la", "le", "les", "of", "the", "to", "und"]);
const has = (all, part) => part.length > 0 && ` ${all.join(" ")} `.includes(` ${part.join(" ")} `);

/** Cours qu'un nom désigne, du signe le plus sûr au moins sûr ; le premier signe qui répond décide. */
function coursesNamed(name, courses) {
  const w = words(name);
  const w0 = w.filter((x) => !isYear(x));
  const same = (a, b) => a.length > 0 && a.join("") === b.join("");
  const rules = [
    (c) => [c.id, c.code, c.name].some((v) => same(w, words(v))),
    (c) => (/\d/.test(c.code) && has(w, words(c.code))) || same(w0, words(c.name)),
    // « OrgaMachines » → « Organisation des machines » : chaque mot du cours, dans l'ordre, abrégé d'au moins 3 lettres.
    (c) => {
      const full = words(c.name).filter((x) => !LINKS.has(x));
      const short = w0.filter((x) => !LINKS.has(x));
      return full.length > 1 && full.length === short.length && short.every((s, i) => s.length >= 3 && full[i].startsWith(s));
    },
  ];
  for (const r of rules) {
    const found = courses.filter(r);
    if (found.length) return found;
  }
  return [];
}

function homeDir() {
  try { return fs.realpathSync.native(os.homedir()); } catch { return os.homedir(); }
}
/** Dossiers, du donné vers le haut, sans atteindre le dossier personnel. */
function ancestors(dir) {
  const home = homeDir();
  const out = [];
  for (let d = dir; d !== path.dirname(d) && d !== home; d = path.dirname(d)) out.push(d);
  return out;
}
const isCourseFolder = (name) => COURSE_FOLDERS.includes(plain(name));
/** « cours » est aussi le nom d'un simple rangement de cours : seuls ces deux-là disent à coup sûr « dans un cours ». */
const isSureFolder = (name) => isCourseFolder(name) && plain(name) !== "cours";
const hasFolder = (dir, test) => {
  try { return fs.readdirSync(dir, { withFileTypes: true }).some((e) => e.isDirectory() && test(e.name)); } catch { return false; }
};

/** Argument à coller tel quel dans un shell ; un chemin qui commence par « - » n'est pas pris pour une option. */
const quote = (raw) => {
  const s = raw.startsWith("-") ? `./${raw}` : raw;
  return /^[\p{L}\p{N}_@%+=:,./-]+$/u.test(s) ? s : `'${s.replace(/'/g, "'\\''")}'`;
};

/**
 * Racine du cours : les chemins envoyés partent d'elle, et restent donc les mêmes que l'étudiant donne le dossier, un
 * sous-dossier ou un fichier. `chain` : du dossier donné vers le haut. `named` : ceux qui portent le nom du cours.
 */
function rootOf(chain, start, named, remembered, course) {
  const kept = chain.find((d) => remembered[d] === course.id);
  if (kept) return kept;
  if (named.length) {
    // « INF-210/series/INF-210 Série 3 » : le nom répété sous series/ n'est pas le dossier du cours.
    const between = (low, high) => chain.slice(chain.indexOf(low), chain.indexOf(high)).some((d) => isCourseFolder(path.basename(d)));
    return named.reduce((low, high) => (between(low, high) ? high : low));
  }
  if (!isCourseFolder(path.basename(start)) && hasFolder(start, isCourseFolder)) return start;
  const parents = chain.slice(1);
  const sure = parents.filter((_, i) => isSureFolder(path.basename(chain[i]))).at(-1);
  const lectures = parents.find((p, i) => isCourseFolder(path.basename(chain[i])) && (i === 0 || hasFolder(p, isSureFolder)));
  return sure || lectures || start;
}

/** Cours et racine d'un chemin donné. */
function locate(given, isDir, courses, wanted, remembered, retry) {
  const choose = (list, code) => {
    if (!courses.length) return new Stop(EXIT.course, "no_course", T.no_course(retry.origin));
    const lines = (list.length ? list : courses).map((c) => ({ id: c.id, code: c.code, name: c.name, command: `cortex push ${quote(retry.path)} --course ${quote(c.id)}${retry.all ? " --all" : ""}` }));
    return new Stop(EXIT.course, code, code === "course_unknown" ? T.course_unknown : T.course_choose, { courses: lines });
  };
  const start = isDir ? given : path.dirname(given);
  const chain = ancestors(start);
  const named = chain.map((dir) => ({ dir, found: isCourseFolder(path.basename(dir)) ? [] : coursesNamed(path.basename(dir), courses) }));
  // Un cours archivé n'est pas listé mais reste joignable par son identifiant : le serveur tranche.
  const byId = (id) => courses.find((c) => c.id === id) || { id, code: "", name: id };

  let course;
  if (wanted !== null) {
    const w = words(wanted).join("");
    const exact = courses.filter((c) => c.id === wanted);
    const hits = exact.length ? exact : courses.filter((c) => [c.id, c.code, c.name].some((v) => words(v).join("") === w));
    if (hits.length > 1) throw choose(hits, "course_ambiguous");
    if (!hits.length && !/^[a-z0-9][a-z0-9_-]{0,79}$/.test(wanted)) throw choose([], "course_unknown");
    course = hits[0] || byId(wanted);
  } else {
    // Le choix retenu le plus proche et les noms des dossiers placés dessous doivent s'accorder sur un seul cours ; sinon on demande.
    const at = chain.findIndex((d) => typeof remembered[d] === "string");
    const known = at < 0 ? null : byId(remembered[chain[at]]);
    const said = (at < 0 ? named : named.slice(0, at)).map((n) => n.found).filter((found) => !known || !found.some((c) => c.id === known.id));
    const all = [...new Set([...(known ? [known] : []), ...said.flat()])];
    if (all.length !== 1) throw choose(all, "course_ambiguous");
    course = all[0];
  }

  const dirs = named.filter((n) => n.found.length === 1 && n.found[0].id === course.id).map((n) => n.dir);
  return { course, root: rootOf(chain, start, dirs, remembered, course), unknown: () => choose([], "course_unknown") };
}

// ───────────────────────────── quels fichiers ─────────────────────────────

const never = (rel) => rel.split("/").some((s) => s.startsWith(".") || s === "node_modules");
const relTo = (root, abs) => path.relative(root, abs).split(path.sep).join("/").normalize("NFC");

/** Fichiers d'un dossier. Un lien n'est suivi que vers un fichier de la même racine ; un dossier lié, jamais. */
function walk(dir, root) {
  const files = [];
  const unreadable = [];
  let seen = 0;
  const visit = (d) => {
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch (e) {
      if (d === dir) throw new Stop(EXIT.usage, "path_unreadable", T.path_unreadable(d));
      if (e.code !== "ENOENT") unreadable.push(relTo(root, d));
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const e of entries) {
      if (++seen > MAX_ENTRIES) throw new Stop(EXIT.usage, "too_many_entries", T.too_many_entries(MAX_ENTRIES));
      const abs = path.join(d, e.name);
      if (never(e.name)) continue;
      if (e.isDirectory()) visit(abs);
      else if (e.isFile()) files.push(abs);
      else if (e.isSymbolicLink()) {
        try {
          const target = fs.realpathSync(abs);
          const rel = relTo(root, target);
          if (!rel.startsWith("../") && !path.isAbsolute(rel) && !never(rel) && fs.statSync(target).isFile()) files.push(abs);
        } catch { /* lien cassé */ }
      }
    }
  };
  visit(dir);
  return { files, unreadable };
}

/** Ce qui est proposé au plan, et ce qui est laissé de côté d'office. */
function select(given, isDir, root, all) {
  if (!isDir) return { wanted: [{ abs: given, rel: relTo(root, given), only: false }], out: [] };
  const { files, unreadable } = walk(given, root);
  const wanted = [];
  const out = unreadable.map((rel) => ({ path: `${rel}/`, status: "refused", error: "file_unreadable", message: T.file_unreadable }));
  for (const abs of files) {
    const rel = relTo(root, abs);
    const ext = path.extname(rel).toLowerCase();
    if (!FORMATS.includes(ext) || (ext !== ".pdf" && !all)) { out.push({ path: rel, status: "ignored", reason: "format" }); continue; }
    const usual = all || given !== root || rel.split("/").slice(0, -1).some(isCourseFolder);
    wanted.push({ abs, rel, only: !usual });
  }
  // Les fichiers à trier passent après : un doublon rangé ailleurs ne prend pas la place du fichier du cours.
  wanted.sort((a, b) => Number(a.only) - Number(b.only));
  return { wanted, out };
}

/** Taille et empreinte lues en flux : la mémoire ne dépend pas de la taille du fichier. */
async function fingerprint(abs) {
  const hash = crypto.createHash("sha256");
  let bytes = 0;
  try {
    for await (const chunk of fs.createReadStream(abs, { highWaterMark: 1024 * 1024 })) { hash.update(chunk); bytes += chunk.length; }
  } catch { throw new FileProblem("file_unreadable", T.file_unreadable); }
  return { size: bytes, sha256: hash.digest("hex") };
}

// ───────────────────────────── envoi d'un fichier ─────────────────────────────

/** Premier morceau d'une liste de plages (« 2-3,7 » → 2), ou null. */
const firstMissing = (ranges) => { const m = /^\d+/.exec(typeof ranges === "string" ? ranges : ""); return m ? Number(m[0]) : null; };

async function sendFile(api, courseRoute, file, onBytes) {
  for (let changes = 0, reopened = 0; ;) {
    let u;
    const line = { path: file.rel, size: file.size, sha256: file.sha256, category: file.category };
    let fd = null;
    try {
      u = await api("POST", `${courseRoute}/uploads`, { json: line });
      if (u.status === "stored") return u.stored;
      if (!/^[0-9a-f]+$/i.test(String(u.id)) || !Number.isSafeInteger(u.part_bytes) || u.part_bytes < 1 || u.part_bytes > 64 * 1024 * 1024) throw new Stop(EXIT.error, "bad_response", T.bad_response);
      const id = u.id;
      const partBytes = u.part_bytes;
      try { fd = fs.openSync(file.abs, "r"); } catch { throw new FileProblem("file_unreadable", T.file_unreadable); }
      const buffer = Buffer.allocUnsafe(Math.min(partBytes, file.size));
      // Chaque réponse redit ce qui manque : un morceau rejoué ou déjà là n'est pas renvoyé. Borne : deux fois le fichier.
      for (let left = 2 * Math.ceil(file.size / partBytes) + 4, polls = 0; u.status !== "stored";) {
        const n = u.status === "receiving" ? firstMissing(u.missing) : null;
        if (n === null) {
          if (++polls > 60) throw new FileProblem("push_upload_storing", T.upload_stuck, true);
          await sleep(2 * RETRY_MS);
          u = await api("GET", `uploads/${id}`);
          continue;
        }
        if (left-- <= 0) throw new FileProblem("push_upload_storing", T.upload_stuck, true);
        const want = Math.min(partBytes, file.size - n * partBytes);
        if (want <= 0) throw new Stop(EXIT.error, "bad_response", T.bad_response);
        let got = 0;
        while (got < want) {
          const r = fs.readSync(fd, buffer, got, want - got, n * partBytes + got);
          if (!r) throw new ApiError(409, "push_sha256_mismatch", "");
          got += r;
        }
        try {
          u = await api("PUT", `uploads/${id}/parts/${n}`, { bytes: buffer.subarray(0, want), timeout: 300_000 });
          onBytes(want);
        } catch (e) {
          if (!(e instanceof ApiError && e.code === "push_upload_storing")) throw e;
          u = { ...u, status: "storing" };
        }
      }
      return u.stored;
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      if (e.code === "push_upload_unknown" && ++reopened <= 2) continue;
      if (e.code === "push_sha256_mismatch") {
        if (++changes > 2) throw new FileProblem("file_changing", T.file_changing, true);
        Object.assign(file, await fingerprint(file.abs));
        continue;
      }
      if (e.code === "course_unknown") throw e;
      throw new FileProblem(e.code, e.message, /^push_too_many_|^push_upload_/.test(e.code));
    } finally { if (fd !== null) fs.closeSync(fd); }
  }
}

// ───────────────────────────── commandes ─────────────────────────────

const listCourses = async (api) => {
  const { courses } = await api("GET", "courses");
  if (!Array.isArray(courses)) throw new Stop(EXIT.error, "bad_response", T.bad_response);
  return courses.map((c) => ({ id: String(c.id), code: String(c.code || ""), name: String(c.name || c.id) }));
};

async function login(origin) {
  const token = (await readSecret(T.token_prompt(origin))).trim();
  if (!TOKEN.test(token)) throw new Stop(EXIT.token, "token_not_a_token", T.token_not_a_token(origin));
  const courses = await listCourses(client(origin, token));
  const where = storeToken(origin, token);
  say(T.logged_in(courses.length));
  say(where);
}

function logout(origin) {
  fileDelete(origin);
  keychainDelete(origin);
  if (keychainRead(origin)) throw new Stop(EXIT.error, "token_delete_failed", T.token_delete_failed);
  say(T.logged_out);
  if (process.env.CORTEX_PUSH_TOKEN) say(T.logout_env);
  say(T.revoke_hint(origin));
}

const shown = (title, list, line, note) => {
  if (!list.length) return;
  say(title);
  for (const f of list.slice(0, 15)) say(`  ${line(f)}`);
  if (list.length > 15) say(T.more(list.length - 15));
  if (note) say(note);
};

async function push(origin, o) {
  let given;
  try { given = fs.realpathSync.native(path.resolve(o.path)); } catch (e) {
    throw e.code === "ENOENT" || e.code === "ENOTDIR" ? new Stop(EXIT.usage, "path_missing", T.path_missing(o.path)) : new Stop(EXIT.usage, "path_unreadable", T.path_unreadable(o.path));
  }
  const stat = fs.statSync(given);
  if (!stat.isDirectory() && !stat.isFile()) throw new Stop(EXIT.usage, "path_missing", T.path_missing(o.path));
  const isDir = stat.isDirectory();
  const fromHome = relTo(homeDir(), given);
  if (never(fromHome.startsWith("../") ? given.split(path.sep).join("/") : fromHome)) throw new Stop(EXIT.usage, "path_never_sent", T.path_never_sent(o.path));

  const api = client(origin, loadToken(origin));
  const courses = await listCourses(api);
  const memory = readMap(foldersFile());
  const remembered = memory[origin] && typeof memory[origin] === "object" ? memory[origin] : {};
  const { course, root, unknown } = locate(given, isDir, courses, o.course, remembered, { path: o.path, all: o.all, origin });
  report.course = course;
  const route = `courses/${encodeURIComponent(course.id)}`;
  const inCourse = (e) => {
    if (!(e instanceof ApiError && e.code === "course_unknown")) return e;
    report.course = null;
    return unknown();
  };

  try {
    const { wanted, out } = select(given, isDir, root, o.all);
    report.files.push(...out);
    for (const [i, f] of wanted.entries()) {
      progress(T.sending(i + 1, wanted.length, f.rel));
      try { Object.assign(f, await fingerprint(f.abs)); } catch (e) {
        if (!(e instanceof FileProblem)) throw e;
        // Annoncé quand même, sans empreinte ni taille : le plan dit s'il comptait. Il ne part jamais.
        Object.assign(f, { problem: e, size: 1, sha256: "0".repeat(64) });
      }
    }

    const queue = [];
    let pending = false;
    for (let i = 0; i < wanted.length; i += PLAN_FILES) {
      const slice = wanted.slice(i, i + PLAN_FILES);
      const plan = await api("POST", `${route}/plan`, { json: { files: slice.map((f) => ({ path: f.rel, size: f.size, sha256: f.sha256, ...(f.only ? { only_if: "past_exam" } : {}) })) } });
      if (!Array.isArray(plan.files) || plan.files.length !== slice.length) throw new Stop(EXIT.error, "bad_response", T.bad_response);
      pending = pending || plan.indexing_pending === true;
      plan.files.forEach((l, k) => {
        const f = slice[k];
        const line = { path: f.rel, status: "to_send", ...(f.problem ? {} : { size: f.size }), ...(l.category ? { category: String(l.category) } : {}) };
        report.files.push(line);
        if (l.action === "skipped") Object.assign(line, { status: "ignored", reason: "folder" });
        else if (f.problem) Object.assign(line, { status: "refused", error: f.problem.code, message: f.problem.message });
        else if (l.action === "send") { f.category = l.category; queue.push({ file: f, line }); }
        else if (l.action === "unchanged") Object.assign(line, { status: "unchanged" }, l.stored_as ? { stored_as: l.stored_as } : {}, l.same_as ? { same_as: l.same_as } : {});
        else Object.assign(line, { status: "refused", error: String(l.error), message: String(l.message || l.error) });
      });
    }
    // Le choix du cours est retenu hors du dossier, une fois que le serveur l'a accepté.
    if (o.course !== null && isDir && given === root && !o.dryRun && remembered[root] !== course.id) {
      if (!wanted.length) await api("GET", `${route}/indexing`);
      try { writeMap(foldersFile(), { ...memory, [origin]: { ...remembered, [root]: course.id } }); } catch { /* il suffira de redonner --course */ }
    }

    const by = (s) => report.files.filter((f) => f.status === s);
    say(T.course_line([course.code, course.name].filter(Boolean).join(" · ")));
    shown(T.to_send(queue.length, size(queue.reduce((n, q) => n + q.file.size, 0))), by("to_send"), (f) => `${f.path}${f.category ? ` (${T.category[f.category] || f.category})` : ""}`);
    if (by("unchanged").length) say(T.unchanged(by("unchanged").length));
    shown(T.ignored(by("ignored").length), by("ignored"), (f) => f.path, o.all ? undefined : T.ignored_hint);
    shown(T.refused(by("refused").length), by("refused"), (f) => `${f.path} : ${f.message}`);
    if (!queue.length && !by("unchanged").length && !by("refused").length) say(T.nothing);
    if (o.dryRun) { say(T.dry); return by("refused").length ? EXIT.refused : EXIT.ok; }

    let arrived = 0;
    let failing = 0;
    for (const [i, { file, line }] of queue.entries()) {
      let done = 0;
      const show = () => progress(`${T.sending(i + 1, queue.length, file.rel)} ${size(done)} / ${size(file.size)}`);
      show();
      try {
        const stored = await sendFile(api, route, file, (n) => { done += n; report.sent_bytes += n; show(); });
        Object.assign(line, { status: "sent" }, stored && stored.path ? { stored_as: stored.path } : {});
        arrived++;
        failing = 0;
        if (!process.stderr.isTTY) say(T.sending(i + 1, queue.length, file.rel));
      } catch (caught) {
        // Un fichier sur lequel le serveur échoue toujours ne retient pas les autres ; deux de suite, c'est une panne.
        const alone = caught instanceof Stop && caught.answered && ++failing < 2;
        const e = alone ? new FileProblem(caught.code, T.server_error, true) : caught;
        if (!(e instanceof FileProblem)) throw e;
        Object.assign(line, { status: e.later ? "failed" : "refused", error: e.code, message: e.message });
        say(`${T.sending(i + 1, queue.length, file.rel)} : ${e.message}`);
      }
    }
    const end = arrived || pending ? await api("POST", `${route}/finish`) : await api("GET", `${route}/indexing`);
    report.indexing = end.indexing ?? null;
    // Absent d'un serveur plus ancien : on ne sait pas, donc on ne dit rien.
    report.prepared = typeof end.prepared === "boolean" ? end.prepared : null;
    if (arrived) say(T.sent(arrived, size(report.sent_bytes)));
    else if (!queue.length && by("unchanged").length && !by("refused").length) say(T.all_there);
    if (by("failed").length) say(T.failed(by("failed").length));
    if (T.indexing[report.indexing]) say(T.indexing[report.indexing]);
    // Rien dans le cours : rien à préparer.
    if (report.prepared === false && (arrived || by("unchanged").length)) say(T.not_prepared(`${origin}/sources?course=${encodeURIComponent(course.id)}`));
    return by("failed").length ? EXIT.retry : by("refused").length ? EXIT.refused : EXIT.ok;
  } catch (e) { throw inCourse(e); }
}

function parse(argv, origin) {
  if (argv.some((a) => a.includes("cx_push_"))) throw new Stop(EXIT.usage, "token_in_arguments", T.token_in_arguments(origin));
  const [command, ...rest] = argv;
  const o = { command, path: null, course: null, all: false, dryRun: false };
  if (command === undefined || ["help", "--help", "-h"].includes(command) || rest.includes("--help") || rest.includes("-h")) return { ...o, command: "help" };
  if (command === "--version" || command === "version") return { ...o, command: "version" };
  if (!["login", "logout", "push"].includes(command)) throw new Stop(EXIT.usage, "unknown_command", T.unknown_command(command));
  for (let i = 0, options = true; i < rest.length; i++) {
    const a = rest[i];
    if (options && a.startsWith("-")) {
      if (command !== "push") throw new Stop(EXIT.usage, "unknown_option", T.unknown_option(a));
      if (a === "--") options = false;
      else if (a === "--all") o.all = true;
      else if (a === "--dry-run") o.dryRun = true;
      else if (a === "--course" || a.startsWith("--course=")) {
        o.course = a === "--course" ? rest[++i] ?? "" : a.slice("--course=".length);
        if (!o.course.trim()) throw new Stop(EXIT.usage, "usage", T.usage);
      } else if (a !== "--json") throw new Stop(EXIT.usage, "unknown_option", T.unknown_option(a));
    } else if (command === "push" && o.path === null && a) o.path = a;
    else throw new Stop(EXIT.usage, "usage", T.usage);
  }
  if (command === "push" && o.path === null) throw new Stop(EXIT.usage, "usage", T.usage);
  return o;
}

function help(origin) {
  say(T.help(origin));
  const dir = path.dirname(path.resolve(process.argv[1]));
  if (path.basename(process.argv[1]) !== "cortex" || (process.env.PATH || "").split(path.delimiter).includes(dir)) return;
  const rc = /fish$/.test(process.env.SHELL || "") ? null : /bash$/.test(process.env.SHELL || "") ? (process.platform === "darwin" ? "~/.bash_profile" : "~/.bashrc") : "~/.zshrc";
  say(`\n${T.add_path(rc ? `echo 'export PATH="${dir}:$PATH"' >> ${rc}` : `fish_add_path ${quote(dir)}`)}`);
}

const report = { course: null, files: [], sent_bytes: 0, indexing: null, prepared: null };
let interrupted = false;
/** L'objet de --json ; `then` est appelé une fois qu'il est écrit en entier. */
function writeJson(exit, stop, then) {
  const n = (s) => report.files.filter((f) => f.status === s).length;
  const out = {
    exit_code: exit, ...(stop ? { error: stop.code, message: stop.message, ...stop.extra } : {}), course: report.course,
    to_send: n("to_send"), sent: n("sent"), unchanged: n("unchanged"), ignored: n("ignored"), refused: n("refused"), failed: n("failed"),
    sent_bytes: report.sent_bytes, indexing: report.indexing, prepared: report.prepared, files: report.files,
  };
  process.stdout.write(`${mask(JSON.stringify(out, null, 2))}\n`, then);
}

async function main(argv) {
  jsonMode = argv[0] === "push" && argv.includes("--json");
  let exit = EXIT.ok;
  let stop = null;
  try {
    const origin = originOf(process.env.CORTEX_URL || DEFAULT_ORIGIN);
    const o = parse(argv, origin);
    if (o.command === "help") help(origin);
    else if (o.command === "version") say(VERSION);
    else if (o.command === "login") await login(origin);
    else if (o.command === "logout") logout(origin);
    else exit = await push(origin, o);
  } catch (e) {
    stop = e instanceof Stop ? e : new Stop(EXIT.error, "unexpected", T.unexpected(e && e.message ? e.message : e));
    exit = stop.exit;
  }
  if (interrupted) return;
  if (jsonMode) writeJson(exit, stop);
  else if (stop) {
    complain(stop.message);
    for (const c of stop.extra.courses || []) complain(`  ${c.command}    # ${[c.code, c.name].filter(Boolean).join(" · ")}`);
  }
  process.exitCode = exit;
}

process.on("SIGINT", () => {
  const quit = () => process.exit(EXIT.interrupted);
  if (!jsonMode) complain(T.interrupted);
  if (!jsonMode || interrupted) quit();
  interrupted = true;
  writeJson(EXIT.interrupted, new Stop(EXIT.interrupted, "interrupted", T.interrupted), quit);
});
for (const s of [process.stdout, process.stderr]) s.on("error", () => process.exit(EXIT.error));
main(process.argv.slice(2));
