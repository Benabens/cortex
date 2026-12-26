/**
 * LE PLAYBOOK (B2) — ce que l'assistant de l'étudiant lit au début de chaque séance.
 *
 * Verrouillé : chaque rôle a le contenu minimal de la spec (mission, ce qu'il lit en premier, ce qu'il
 * écrit en dernier, ce qu'il ne fait jamais, à qui il passe la main) ; les 8 principes et les 8 formats
 * y sont ; tout nom d'outil cité existe dans le registre (une consigne qui appelle un outil absent fait
 * échouer l'assistant chez l'étudiant) ; aucun établissement nommé hors préréglages et exemples de plateformes.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { ERROR_LOG_LINE, journalEntry, rankedRules, unreadableErrorLog } from "../lib/method/error-log";
import { ROLES, nightTaskText, playbookFor, presetFor } from "../lib/method/playbook";
import { TOOLS } from "../lib/mcp/registry";

const DIR = path.join(process.cwd(), "lib", "method", "playbook");
const files = fs.readdirSync(DIR).filter((f) => f.endsWith(".md"));

/** Identifiants snake_case du playbook qui ne sont pas des outils (champs de sortie, noms de fichiers). */
const NOT_TOOLS = new Set(["night_task", "to_pull", "base_hash", "next_offset", "upload_url", "confirmation_token", "cortex_course", "genere_par", "journal_entry", "error_log", "what_comes_up", "onboarding_steps_done", "error_log_unreadable", "not_supported", "app_reads_folder", "sync_only", "local_only", "key_files", "key_note_guessed", "journal_path", "to_review", "local_folder", "to_send", "parts_plan"]);

test("chaque rôle a le contenu minimal de la spec, et le compte rendu standard est commun", () => {
  for (const role of ROLES) {
    const text = playbookFor(role);
    for (const part of ["**Mission**", "**Never**"]) assert.ok(text.includes(part), `${role} : ${part}`);
    if (role !== "onboarding") assert.match(text, /\*\*Read first\*\*/, `${role} : lit en premier`);
    assert.match(text, /\*\*Write last\*\*/, `${role} : écrit en dernier`);
    assert.match(text, /\*\*Hand over\*\*/, `${role} : passe la main`);
    assert.match(text, /\*\*Done\*\*: …\n\*\*Next\*\*: …\n\*\*Blockers\*\*/, `${role} : compte rendu fait · suite · bloquants`);
  }
});

test("les 8 principes et les 8 formats de révision, avec leur « quand »", () => {
  const common = fs.readFileSync(path.join(DIR, "common.md"), "utf8");
  assert.equal([...common.matchAll(/^\d\. \*\*/gm)].length, 8);
  const formats = fs.readFileSync(path.join(DIR, "formats.md"), "utf8");
  assert.equal([...formats.matchAll(/^\d\. \*\*/gm)].length, 8);
  assert.equal([...formats.matchAll(/\*When\*/g)].length, 8);
  assert.match(playbookFor("lecture"), /revision formats/);
});

test("tout outil cité par le playbook existe dans le registre", () => {
  const tools = new Set(TOOLS.map((t) => t.name));
  for (const f of files) {
    const text = fs.readFileSync(path.join(DIR, f), "utf8");
    for (const [id] of text.matchAll(/\b[a-z]+(?:_[a-z]+)+\b/g)) {
      assert.ok(tools.has(id) || NOT_TOOLS.has(id), `${f} cite « ${id} », absent du registre`);
    }
  }
});

test("aucun établissement nommé dans les consignes générales ; préréglage par alias, sans sa ligne d'alias", () => {
  const presetsDir = path.join(DIR, "presets");
  const presets = fs.readdirSync(presetsDir).filter((f) => f.endsWith(".md"));
  assert.ok(presets.length > 0);
  for (const p of presets) {
    const aliases = /^aliases:\s*(.+)$/m.exec(fs.readFileSync(path.join(presetsDir, p), "utf8"))![1].split(",").map((a) => a.trim()).filter(Boolean);
    // Le nom d'un établissement ne vit que dans son préréglage.
    for (const f of files) {
      const text = fs.readFileSync(path.join(DIR, f), "utf8").toLowerCase();
      for (const a of aliases) assert.ok(!text.includes(a), `${f} nomme « ${a} » (préréglage ${p})`);
    }
    const got = presetFor(`  ${aliases[0].toUpperCase()}  `);
    assert.equal(got?.id, p.replace(/\.md$/, ""));
    assert.doesNotMatch(got!.text, /^aliases:/m);
  }
  assert.equal(presetFor(undefined), null);
  assert.equal(presetFor("Université de Nulle-Part"), null);
  assert.ok(nightTaskText().length > 100);
});

test("journal d'erreurs : c'est l'assistant qui écrit l'entrée, règle comprise ; il ne fait jamais formuler la règle par l'étudiant (décision du 15/12)", () => {
  const line = journalEntry({ day: "2026-12-02", sheet: { title: "Serie 1" }, n: 2, wrote: "0.6", expected: "0.4", rule: "" });
  assert.match(line, /⇒ \? \(×1\)$/);
  assert.deepEqual(rankedRules(line), [], "telle quelle, la ligne de reveal_solution ne compte pas dans le journal");
  const ex = playbookFor("exercises");
  assert.match(ex, /“⇒ \?”[^.]*rule[^.]*yourself/i, "le playbook fait remplacer ⇒ ? par la règle que l'assistant écrit lui-même");
  assert.match(ex, /you write (the whole line|it) yourself, rule included/i);
  assert.match(ex, /never ask the\s+student to (formulate|word|write) (it|the rule)/i);
  assert.doesNotMatch(ex, /rule[^.\n]*with the student|with the student[^.\n]*rule/i, "plus aucune règle écrite « avec l'étudiant »");
  assert.match(ex, /record_attempt\(sheet, exercise, verdict, mistake, rule\)/);
});

test("journal d'erreurs : la ligne modèle du playbook est exactement celle que Cortex relit", () => {
  // Constat du 14/12 : l'assistant écrivait « ✗ … · ✓ … · Règle : … (compteur : 1) », 0 règle lue.
  const exercises = playbookFor("exercises");
  assert.ok(exercises.includes(ERROR_LOG_LINE), "exercises.md porte la ligne modèle telle quelle");
  assert.ok(fs.readFileSync(path.join(DIR, "common.md"), "utf8").includes(ERROR_LOG_LINE), "common.md aussi");
  const [rule] = rankedRules(ERROR_LOG_LINE);
  assert.ok(rule, "la ligne modèle donne une règle");
  assert.equal(rule.count, 1);
  assert.ok(rule.where, "et dit d'où vient l'erreur");
});

test("journal d'erreurs : une ligne écrite à la main avec « Règle : » et « (compteur : N) » compte aussi", () => {
  const line = "- ✗ « L = ½·L, donc L = 0 » · ✓ L = ½·L + 3, donc L = 6 · Règle : recopier toute la récurrence, terme constant compris (compteur : 2)";
  assert.deepEqual(rankedRules(line).map((r) => [r.rule, r.count]), [["recopier toute la récurrence, terme constant compris", 2]]);
  assert.deepEqual(rankedRules("- 2026-12-15 · Sheet 1, ex. 3 — ✗ a · ✓ b · Rule: state the theorem first (count: 3)").map((r) => [r.rule, r.count]), [["state the theorem first", 3]]);
  // Un paragraphe ou un titre qui décrit le format n'est toujours pas une entrée.
  assert.deepEqual(rankedRules("## Format\nChaque entrée : ✗ écrit · ✓ attendu · Règle : la règle"), []);
});

test("journal d'erreurs : la ligne modèle recopiée dans un commentaire HTML n'est pas une erreur (rejeu du 15/12 : « règle pour la prochaine fois » comptée)", () => {
  const header = "---\nmatiere: CS-199\ntype: journal-erreurs\nsemaine: -\nmaj: 2026-12-15\n---\n# Journal d'erreurs · CS-199\n\n" +
    "<!-- une erreur par ligne :\n- AAAA-MM-JJ · série, ex. n — ✗ ce que j'ai écrit · ✓ ce qui était attendu · ⇒ règle pour la prochaine fois (×1)\n-->\n";
  const entry = "- 2026-12-15 · Série 1, ex. 1 — ✗ [10, 20, 30, 40][1:3] = [20, 30, 40] · ✓ [20, 30] · ⇒ Dans l[i:j], la borne j n'est jamais incluse (×1)\n";
  assert.deepEqual(rankedRules(header + entry).map((r) => r.rule), ["Dans l[i:j], la borne j n'est jamais incluse"]);
  // Encore vide : le modèle en commentaire seul n'appelle pas l'avertissement de sync_course.
  assert.equal(unreadableErrorLog(header), false);
  assert.equal(unreadableErrorLog(`<!-- ${ERROR_LOG_LINE} -->\n- 2026-12-15 · Série 1, ex. 1 — sans règle`), true);
  // Le classement par récence garde les vrais numéros de ligne.
  const two = `<!--\n${ERROR_LOG_LINE}\n-->\n- 2026-12-01 · S1, ex. 1 — ✗ a · ✓ b · ⇒ règle ancienne (×1)\n- 2026-12-02 · S1, ex. 2 — ✗ a · ✓ b · ⇒ règle récente (×1)`;
  assert.deepEqual(rankedRules(two).map((r) => [r.rule, r.line]), [["règle récente", 4], ["règle ancienne", 3]]);
});

test("séance d'exercices : l'étape 3 fait enregistrer chaque réponse jugée par record_attempt (gratuit), check_answer reste l'option payante", () => {
  const ex = playbookFor("exercises");
  const step3 = /^3\. When the student answers[\s\S]*?(?=^4\. )/m.exec(ex)?.[0] ?? "";
  assert.match(step3, /record_attempt/);
  assert.match(step3, /check_answer[^.]*paid/);
});

test("onboarding : la tâche de nuit est une tâche planifiée durable (app Claude sur l'ordinateur ou cloud), jamais liée à la session (décision du 15/12)", () => {
  const full = playbookFor("onboarding");
  const ob = full.slice(full.indexOf("# Role: onboarding"));
  const steps = [...ob.matchAll(/^(\d+)\. \*\*([^*]+)\*\*/gm)].map((m) => ({ n: Number(m[1]), at: m.index!, title: m[2] }));
  const night = steps.find((s) => /night task/i.test(s.title))!;
  const nightText = ob.slice(night.at, steps.find((s) => s.n === night.n + 1)?.at).replace(/\s+/g, " ");
  // Rejeu du 15/12 : créée en cron de session Claude Code, elle mourait à la fermeture de la session (et au bout de 30 jours).
  assert.match(nightText, /lasting scheduled task, one that survives the end of this conversation/i);
  assert.match(nightText, /Claude app on the student's computer/i);
  assert.match(nightText, /in the cloud/i);
  assert.match(nightText, /Never a task tied to this session/i);
  assert.match(nightText, /cannot schedule a lasting task/i, "un client sans tâche durable le dit, et dit où la créer");
  assert.match(nightText, /created: cloud/, "le résultat dit où vit la tâche");
  // Le texte de la tâche marche aussi dans le cloud, sans le dossier local : sur la copie de Cortex.
  const text = nightTaskText();
  assert.match(text, /outside any conversation/);
  assert.match(text, /without (it|the local folder)[^.]*get_course_file[^.]*write_course_file/i);
  assert.doesNotMatch(text, /^1\. For each course in `Cortex\/`/m, "plus de première étape qui suppose le dossier local");
});

test("onboarding : la tâche de nuit est une étape numérotée, toujours annoncée, son résultat noté ; « installé » seulement à la dernière étape, après missing", () => {
  const full = playbookFor("onboarding");
  const ob = full.slice(full.indexOf("# Role: onboarding"));
  const steps = [...ob.matchAll(/^(\d+)\. \*\*([^*]+)\*\*/gm)].map((m) => ({ n: Number(m[1]), title: m[2], at: m.index! }));
  const night = steps.find((s) => /night task/i.test(s.title));
  assert.ok(night, "étape numérotée « Night task »");
  const nightText = ob.slice(night.at, steps.find((s) => s.n === night.n + 1)?.at);
  assert.match(nightText, /always announce/i);
  assert.match(nightText, /tech\.night_task/);
  assert.match(nightText, /cannot schedule|can't schedule/i);
  assert.doesNotMatch(ob, /otherwise skip, nothing breaks/);
  const last = steps.at(-1)!;
  assert.ok(last.n > night.n, "la fin vient après la tâche de nuit");
  const lastText = ob.slice(last.at);
  assert.match(lastText, /onboarding_steps_done/);
  assert.match(lastText, /`missing`/);
  assert.match(lastText, /records it only when nothing essential is\s+missing/i);
  assert.match(lastText, /"unknown"/);
  assert.match(lastText, /only once it is\s+recorded/i);
  assert.equal(ob.slice(0, last.at).match(/\binstall(ed|ation) is (done|finished)|« installé »/gi), null, "rien ne dit « installé » avant la dernière étape");
});

test("règles communes (test d'installation du 14/12) : outil d'édition du client plutôt que des scripts ; changer d'activité sans nouvelle session ; étiquettes dans la langue de l'étudiant", () => {
  const common = fs.readFileSync(path.join(DIR, "common.md"), "utf8");
  assert.match(common, /file-editing tool/);
  assert.match(common, /not (with )?(shell|Python)[^.]*scripts/i);
  const p4 = /^4\. \*\*[^\n]*(\n {3}[^\n]*)*/m.exec(common)?.[0] ?? "";
  assert.doesNotMatch(p4, /hand over otherwise/);
  assert.match(p4, /start_session/);
  assert.match(p4, /only when (this|the) conversation is long/i);
  assert.match(common, /in the student's language[^.]*(labels|headings)/i);
});

test("en-tête YAML : common.md le dit facultatif (type déduit du chemin, README.md compris), comme sync_course", async () => {
  const common = fs.readFileSync(path.join(DIR, "common.md"), "utf8");
  const rule = common.split("\n").find((l) => /YAML header/.test(l) && /optional/i.test(l)) ?? "";
  assert.ok(rule, "common.md dit que l'en-tête est facultatif");
  assert.match(common, /README\.md/);
  const types = (common.match(/^type: (.+)$/m)?.[1] ?? "").split("|").map((t) => t.trim());
  const { NOTE_TYPES, checkNote } = await import("../lib/method/note-format");
  for (const t of NOTE_TYPES.filter((x) => x !== "conflit")) assert.ok(types.includes(t), `common.md liste le type ${t}`);
  const readme = checkNote("README.md", "# MATH-199\n\nCarte du dossier");
  assert.ok(!("problem" in readme) && readme.header.type === "readme", "le serveur accepte README.md sans en-tête");
});
