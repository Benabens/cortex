/**
 * SURVEILLANCE (25/11/2026) — tout échec qui touche un étudiant remonte à Sentry, UNE fois, avec
 * des étiquettes stables (failure, job_type, course_kind, error_code, user_hash) et un
 * regroupement par code d'erreur, jamais par message variable. Aucune donnée personnelle : ni
 * e-mail, ni identifiant de compte, ni contenu de cours. Exemple à ne plus revivre : la #209, un
 * catch vide qui masquait les questions ouvertes perdues.
 *
 * Transport factice : initErrorTracking({ load }) remplace le SDK ; chaque événement est gardé
 * avec son contexte (tags, level, fingerprint) puis passé par le nettoyage (beforeSend) réel.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { after, before, beforeEach, test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-sentry-echecs-"));
process.env.CORTEX_DATA_DIR = tmp;
process.env.AUTH_ENABLED = "0";
process.env.AI_BUDGET_MARGIN = "unlimited";
process.env.CREDITS_COST_JSON = JSON.stringify({ exam: 6, qcm: 4, exercise: 1, "lab-exercise": 1, blueprint: 1, format: 1, prepare: 2, assist: 0.3 });

/** Un événement tel que Sentry le recevrait : contexte de capture + événement nettoyé. */
type Captured = { e: unknown; tags: Record<string, string>; level?: string; fingerprint?: string[]; sent: unknown };
const captured: Captured[] = [];
let beforeSend: ((event: Record<string, unknown>) => unknown) | null = null;

const STUDENT = "etudiante.fictive@exemple.test";

before(async () => {
  for (const k of ["BILLING_ENABLED", "DB_DRIVER", "CORTEX_USER"]) delete process.env[k];
  const { ensureCoursesLoaded } = await import("../lib/courses");
  await ensureCoursesLoaded();
  process.env.SENTRY_DSN = "https://exemple@o0.ingest.sentry.io/1";
  const { initErrorTracking } = await import("../lib/observability");
  await initErrorTracking({
    load: async () => ({
      init: (opts: Record<string, unknown>) => { beforeSend = opts.beforeSend as typeof beforeSend; },
      captureException: (e: unknown, hint?: Record<string, unknown>) => {
        const tags = (hint?.tags ?? {}) as Record<string, string>;
        const err = e instanceof Error ? e : new Error(String(e));
        const event = { message: undefined, tags, exception: { values: [{ type: err.name, value: err.message }] }, user: { email: STUDENT } };
        captured.push({ e, tags, level: hint?.level as string | undefined, fingerprint: hint?.fingerprint as string[] | undefined, sent: beforeSend ? beforeSend(event) : event });
      },
      flush: async () => true,
    }),
  });
});
beforeEach(async () => {
  await delivered(); // rien d'un test précédent n'arrive dans le suivant
  captured.length = 0;
  const { resetErrorTrackingThrottleForTests } = await import("../lib/observability");
  resetErrorTrackingThrottleForTests();
});
after(async () => {
  const { resetErrorTrackingForTests } = await import("../lib/observability");
  resetErrorTrackingForTests();
  for (const k of ["CORTEX_DATA_DIR", "AUTH_ENABLED", "SENTRY_DSN", "BILLING_ENABLED", "AI_BUDGET_MARGIN", "CREDITS_COST_JSON", "SIGNUP_FREE_CREDITS"]) delete process.env[k];
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** Dans un job, l'envoi attend la réclamation de sa clé (un événement par job et par code) : on attend qu'il parte. */
async function delivered(): Promise<void> {
  const { flushErrorTracking } = await import("../lib/observability");
  await flushErrorTracking();
}

/** Rien de personnel dans ce que Sentry reçoit : ni l'e-mail, ni l'identifiant, ni le texte passé. */
function assertNoPersonalData(c: Captured, ...secrets: string[]) {
  const wire = JSON.stringify({ tags: c.tags, fingerprint: c.fingerprint, sent: c.sent, message: (c.e as Error)?.message });
  for (const s of [STUDENT, ...secrets]) assert.ok(!wire.includes(s), `« ${s} » ne doit pas partir chez Sentry : ${wire}`);
}

test("reportFailure : un seul événement, étiquettes stables, regroupé par code et non par message", async () => {
  const { reportFailure } = await import("../lib/failure-report");
  const { runWithUser } = await import("../db/context");
  await runWithUser(STUDENT, async () => {
    reportFailure({ failure: "job_failed", level: "error", jobType: "qcm", code: "job_failed", courseKind: "generic" });
    reportFailure({ failure: "job_failed", level: "error", jobType: "qcm", code: "job_failed", courseKind: "generic" });
  });
  assert.equal(captured.length, 2, "pas de bridage sur les échecs de job : chaque étudiant touché compte");
  const [a, b] = captured;
  assert.equal(a.level, "error");
  assert.deepEqual(a.fingerprint, ["cortex", "job_failed", "qcm", "job_failed"]);
  assert.deepEqual(a.fingerprint, b.fingerprint);
  assert.equal(a.tags.failure, "job_failed");
  assert.equal(a.tags.job_type, "qcm");
  assert.equal(a.tags.course_kind, "generic");
  assert.equal(a.tags.error_code, "job_failed");
  assert.match(a.tags.user_hash, /^[0-9a-f]{12}$/);
  assert.equal(a.tags.user_hash, b.tags.user_hash, "même étudiant, même empreinte : Sentry compte les étudiants touchés");
  assertNoPersonalData(a);
});

test("user_hash : deux comptes, deux empreintes ; l'empreinte ne se recalcule pas sans le secret du serveur", async () => {
  const { userHash } = await import("../lib/failure-report");
  assert.notEqual(userHash("a@exemple.test"), userHash("b@exemple.test"));
  const crypto = await import("node:crypto");
  const naive = crypto.createHash("sha256").update("a@exemple.test").digest("hex").slice(0, 12);
  assert.notEqual(userHash("a@exemple.test"), naive, "une empreinte nue se retrouve en hachant une liste d'e-mails");
});

/**
 * Un job du cours « algo » (semé par défaut), débité de son prix (facturation active). Worker vivant
 * (ce process, battement frais) sauf `deadWorker` : la réconciliation ne doit toucher que celui-là.
 */
async function reservedJob(user: string, type: "exam" | "qcm", status = "running", deadWorker = false): Promise<number> {
  const jobs = await import("../lib/jobs");
  const credits = await import("../lib/billing/credits");
  const reserve = await import("../lib/billing/reserve");
  const { q, nowStr } = await import("../db/q");
  await jobs.ensureJobsSchema();
  const id = await q.insert(
    `INSERT INTO jobs (type, target, status, current_step, progress, pid, heartbeat_at, attempts, max_attempts, created_at, updated_at) VALUES (?,?,?,'Génération…',30,?,?,2,2,?,?)`,
    type, null, status, deadWorker ? 999999 : process.pid, deadWorker ? null : nowStr(), nowStr(-180_000), nowStr(-180_000),
  );
  const ref = credits.jobRef(user, "algo", id);
  await q.run(`UPDATE jobs SET credit_ref = ? WHERE id = ?`, ref, id);
  await reserve.reserveGeneration({ bucket: "gen", kind: type, ref });
  return id;
}

async function asStudent<T>(fn: () => Promise<T>): Promise<T> {
  const { runWithUser } = await import("../db/context");
  const { runWithCourse } = await import("../db/client");
  return runWithUser(STUDENT, () => runWithCourse("algo", fn));
}

function billing() {
  process.env.BILLING_ENABLED = "1";
  process.env.SIGNUP_FREE_CREDITS = "40";
}

test("job en échec définitif : UN événement job_failed (code de l'erreur, crédits rendus), sans le message du job", async () => {
  billing();
  await asStudent(async () => {
    const jobs = await import("../lib/jobs");
    const { userError } = await import("../lib/i18n/user-error");
    const id = await reservedJob(STUDENT, "qcm");
    const secret = "Énoncé du cours : la preuve du théorème de Bézout";
    const r = await jobs.recordJobFailure(id, `Échec : ${secret}`, userError("job_failed"));
    await delivered();
    assert.equal(r, "failed");
    assert.equal((await jobs.getJob(id))?.status, "error");
    assert.equal(captured.length, 1, JSON.stringify(captured.map((c) => c.tags)));
    const [c] = captured;
    assert.equal(c.level, "error");
    assert.equal(c.tags.failure, "job_failed");
    assert.equal(c.tags.job_type, "qcm");
    assert.equal(c.tags.error_code, "job_failed");
    assert.equal(c.tags.credits_back, "yes", "le remboursement automatique se lit dans l'événement");
    assert.deepEqual(c.fingerprint, ["cortex", "job_failed", "qcm", "job_failed"]);
    assertNoPersonalData(c, secret, "Bézout", "algo");
  });
});

test("job annulé par l'étudiant pendant l'échec : rien n'est signalé (ce n'est pas une panne)", async () => {
  billing();
  await asStudent(async () => {
    const jobs = await import("../lib/jobs");
    const { userError } = await import("../lib/i18n/user-error");
    const id = await reservedJob(STUDENT, "exam", "canceled");
    assert.equal(await jobs.recordJobFailure(id, "Échec", userError("job_failed")), "skipped");
    assert.equal(captured.length, 0);
  });
});

test("job abandonné par la réconciliation (worker mort, tentatives épuisées) : UN événement job_abandoned", async () => {
  billing();
  await asStudent(async () => {
    const jobs = await import("../lib/jobs");
    await reservedJob(STUDENT, "exam", "running", true);
    await jobs.reconcileStaleJobs();
    await delivered();
    const abandoned = captured.filter((c) => c.tags.failure === "job_abandoned");
    assert.equal(abandoned.length, 1, JSON.stringify(captured.map((c) => c.tags)));
    assert.equal(captured.length, 1, "le remboursement qui suit ne fait pas un second événement");
    assert.equal(abandoned[0].tags.job_type, "exam");
    assert.equal(abandoned[0].tags.error_code, "job_worker_lost");
    assert.equal(abandoned[0].tags.credits_back, "yes");
    assertNoPersonalData(abandoned[0], "algo");
  });
});

test("examen livré incomplet : UN événement exam_incomplete (avertissement), regroupé sans le nombre de questions", async () => {
  billing();
  await asStudent(async () => {
    const jobs = await import("../lib/jobs");
    const id = await reservedJob(STUDENT, "qcm");
    const s = await jobs.settleShortfallDetail({ id, type: "qcm" }, 7, 10);
    await delivered();
    assert.ok(s && s.backCenti > 0, "le manque est remboursé (comportement inchangé)");
    assert.equal(captured.length, 1, JSON.stringify(captured.map((c) => c.tags)));
    assert.equal(captured[0].level, "warning");
    assert.equal(captured[0].tags.failure, "exam_incomplete");
    assert.equal(captured[0].tags.credits_back, "yes");
    assert.deepEqual(captured[0].fingerprint, ["cortex", "exam_incomplete", "qcm", "unknown"], "sans cause connue : le groupe « unknown »");
  });
});

test("examen incomplet : la cause du manque étiquette l'événement, le regroupe, et suit le job jusqu'au bilan", async () => {
  billing();
  await asStudent(async () => {
    const jobs = await import("../lib/jobs");
    const id = await reservedJob(STUDENT, "exam");
    const s = await jobs.settleShortfallDetail({ id, type: "exam" }, 7, 10, { cause: "llm_timeout" });
    await delivered();
    assert.equal(captured.length, 1);
    const [c] = captured;
    assert.equal(c.level, "warning");
    assert.equal(c.tags.cause, "llm_timeout");
    assert.equal(c.tags.job_type, "exam");
    assert.equal(c.tags.course_kind, "curated", "« algo », semé par défaut, a un profil");
    assert.equal(c.tags.missing, "2-3", "3 manquants : un ordre de grandeur, pas le nombre exact");
    assert.deepEqual(c.fingerprint, ["cortex", "exam_incomplete", "exam", "llm_timeout"], "un groupe Sentry par cause");
    // La cause suit le job : c'est elle que le bilan ops compte (step_json).
    assert.deepEqual(jobs.doneStep(s).stepInfo, { key: "doneIncomplete", missing: 3, requested: 10, backCenti: s!.backCenti, cause: "llm_timeout" });
  });
});

test("examen incomplet : manque bucketisé (1, 2-3, 4-9, 10+), cause inconnue sans cause", async () => {
  billing();
  await asStudent(async () => {
    const jobs = await import("../lib/jobs");
    for (const [produced, requested] of [[9, 10], [6, 10], [1, 10], [0, 40]]) {
      const id = await reservedJob(STUDENT, "qcm");
      await jobs.settleShortfallDetail({ id, type: "qcm" }, produced, requested);
    }
    await delivered();
    assert.deepEqual(captured.map((c) => c.tags.missing), ["1", "4-9", "4-9", "10plus"]);
    assert.ok(captured.every((c) => c.tags.cause === "unknown"));
  });
});

test("cause d'un manque tirée d'une exception : le code seul, jamais le message (extrait de cours fictif)", async () => {
  const { shortfallCauseOf } = await import("../lib/shortfall-cause");
  const { LlmError } = await import("../lib/llm");
  const EXTRAIT = "Extrait fictif : le théorème de Zorglub sur les graphes bleus";
  const err = (code: string) => new LlmError(`${EXTRAIT} — réponse du modèle`, code);
  assert.equal(shortfallCauseOf(err("TIMEOUT")), "llm_timeout");
  assert.equal(shortfallCauseOf(err("BAD_OUTPUT")), "llm_bad_output");
  assert.equal(shortfallCauseOf(err("TRUNCATED")), "llm_bad_output");
  assert.equal(shortfallCauseOf(err("REFUSAL")), "llm_refusal");
  assert.equal(shortfallCauseOf(err("OVERLOADED")), "llm_provider_unreachable");
  assert.equal(shortfallCauseOf(err("SPEND_CAP")), "spend_cap");
  assert.equal(shortfallCauseOf(err("AUTH")), "llm_unexpected");
  assert.equal(shortfallCauseOf(new Error(EXTRAIT)), "unknown");
  assert.equal(shortfallCauseOf(undefined), "unknown");

  billing();
  await asStudent(async () => {
    const jobs = await import("../lib/jobs");
    const id = await reservedJob(STUDENT, "qcm");
    await jobs.settleShortfallDetail({ id, type: "qcm" }, 8, 10, { cause: shortfallCauseOf(err("TIMEOUT")) });
    // Un appelant qui passerait du texte au lieu d'une cause : réduit à « unknown », pas transmis.
    const id2 = await reservedJob(STUDENT, "qcm");
    await jobs.settleShortfallDetail({ id: id2, type: "qcm" }, 8, 10, { cause: EXTRAIT as never });
  });
  await delivered();
  assert.equal(captured.length, 2);
  assert.equal(captured[1].tags.cause, "unknown");
  for (const c of captured) assertNoPersonalData(c, "Zorglub", "graphes bleus", "Extrait fictif");
});

test("cause d'un examen incomplet : la plus fréquente des questions perdues, la première à égalité, « unknown » en dernier recours", async () => {
  const { dominantCause } = await import("../lib/shortfall-cause");
  assert.equal(dominantCause(["verification_failed", "llm_timeout", "llm_timeout"]), "llm_timeout");
  assert.equal(dominantCause(["llm_bad_output", "llm_timeout"]), "llm_bad_output", "à égalité : la première relevée");
  assert.equal(dominantCause(["unknown", "unknown", "llm_timeout"]), "llm_timeout", "une cause relevée l'emporte sur l'inconnu");
  assert.equal(dominantCause(["unknown"]), "unknown");
  assert.equal(dominantCause([]), "unknown");
});

test("remboursement dû qui lève (base indisponible) : UN événement refund_failed, et l'appelant reçoit 0 comme avant", async () => {
  billing();
  await asStudent(async () => {
    const credits = await import("../lib/billing/credits");
    const { authRun } = await import("../db/auth-store");
    const id = await reservedJob(STUDENT, "exam");
    const ref = credits.jobRef(STUDENT, "algo", id);
    captured.length = 0;
    await authRun(`ALTER TABLE credit_transactions RENAME TO credit_transactions_ailleurs`);
    try {
      assert.equal(await credits.refundGeneration("exam", ref, STUDENT), 0);
    } finally {
      await authRun(`ALTER TABLE credit_transactions_ailleurs RENAME TO credit_transactions`);
    }
    await delivered();
    assert.equal(captured.length, 1, JSON.stringify(captured.map((c) => c.tags)));
    assert.equal(captured[0].level, "error");
    assert.equal(captured[0].tags.failure, "refund_failed");
    assert.equal(captured[0].tags.job_type, "exam");
    assertNoPersonalData(captured[0], ref);
  });
});

test("PDF non compilé même après le repli : UN événement pdf_failed, l'erreur du job reste celle d'avant", async () => {
  await asStudent(async () => {
    const jobs = await import("../lib/jobs");
    const id = await reservedJob(STUDENT, "exam");
    captured.length = 0;
    await jobs.recordPdfFailure(id, "exam", "! Undefined control sequence \\subq{énoncé secret}");
    await delivered();
    const j = await jobs.getJob(id);
    assert.match(j?.error ?? "", /^Compilation LaTeX échouée — PDF indisponible, repli HTML lisible\. Détail : /);
    assert.equal(j?.errorInfo?.code, "job_pdf_failed");
    assert.equal(captured.length, 1);
    assert.equal(captured[0].level, "warning");
    assert.equal(captured[0].tags.failure, "pdf_failed");
    assert.equal(captured[0].tags.error_code, "job_pdf_failed");
    assertNoPersonalData(captured[0], "énoncé secret");
  });
});

test("ingestion : fichiers illisibles → UN événement ingest_files_failed ; un PDF chiffré seul (fichier de l'étudiant) n'en fait pas", async () => {
  const { reportIngestProblems } = await import("../lib/failure-report");
  await asStudent(async () => {
    reportIngestProblems({ files: [
      { path: "data/u/x/algo/content/cours-secret.pdf", status: "unreadable", items: 0 },
      { path: "data/u/x/algo/content/td.pdf", status: "unreadable", items: 0 },
      { path: "data/u/x/algo/content/ok.pdf", status: "indexed", items: 12 },
    ] }, "prepare");
    reportIngestProblems({ files: [{ path: "a.pdf", status: "encrypted", items: 0 }] }, "ingest");
    reportIngestProblems(null, "ingest");
  });
  assert.equal(captured.length, 1, JSON.stringify(captured.map((c) => c.tags)));
  assert.equal(captured[0].level, "warning");
  assert.equal(captured[0].tags.failure, "ingest_files_failed");
  assert.equal(captured[0].tags.error_code, "unreadable");
  assert.equal(captured[0].tags.job_type, "prepare");
  assert.equal(captured[0].tags.files_unreadable, "2");
  assertNoPersonalData(captured[0], "cours-secret", "algo");
});

test("corrigé non compilé (énoncé en PDF) : UN événement answer_key_pdf_failed", async () => {
  const { reportAnswerKeyPdfFailure } = await import("../lib/failure-report");
  // Le chemin réel compile avec tectonic (absent en CI) : la garde vérifie l'appel depuis les trois sites.
  const sources = ["lib/exam-latex.ts", "lib/qcm-latex.ts"].map((f) => fs.readFileSync(path.join(process.cwd(), f), "utf8"));
  assert.equal(sources.join("\n").split("reportAnswerKeyPdfFailure()").length - 1, 3);
  const { setCurrentJob, clearCurrentJob } = await import("../lib/billing/usage-context");
  setCurrentJob(3, "exam");
  // Dans un job, l'envoi attend la réclamation de sa clé (un événement par job et par code).
  try { await reportAnswerKeyPdfFailure(); } finally { clearCurrentJob(); }
  assert.equal(captured.length, 1);
  assert.equal(captured[0].tags.failure, "answer_key_pdf_failed");
  assert.equal(captured[0].tags.job_type, "exam");
});

test("refus voulu (plafond de dépense, cours sans support) : job_failed en avertissement, pas en erreur", async () => {
  const { recordJobFailure } = await import("../lib/jobs");
  const id = await reservedJob(STUDENT, "qcm");
  await asStudent(() => recordJobFailure(id, "Plafond atteint", { code: "llm_reservation_spend_cap" }));
  await delivered();
  assert.equal(captured.length, 1);
  assert.equal(captured[0].level, "warning");
  assert.equal(captured[0].tags.error_code, "llm_reservation_spend_cap");
});

test("étape de contrôle sautée en cours de job (relecture en échec) : UN avertissement generation_degraded, cause = code du modèle", async () => {
  const { reportDegraded } = await import("../lib/failure-report");
  const { LlmError } = await import("../lib/llm/types");
  const { setCurrentJob, clearCurrentJob } = await import("../lib/billing/usage-context");
  setCurrentJob(5, "qcm");
  try {
    await asStudent(() => reportDegraded("qcm_final_review", new LlmError("529 overloaded : prompt du cours algo", "OVERLOADED", true)));
  } finally { clearCurrentJob(); }
  assert.equal(captured.length, 1, JSON.stringify(captured.map((c) => c.tags)));
  const [c] = captured;
  assert.equal(c.level, "warning");
  assert.equal(c.tags.failure, "generation_degraded");
  assert.equal(c.tags.error_code, "qcm_final_review");
  assert.equal(c.tags.cause, "overloaded");
  assert.deepEqual(c.fingerprint, ["cortex", "generation_degraded", "qcm", "qcm_final_review"]);
  assertNoPersonalData(c, "prompt du cours", "algo");
  // Les sites d'appel : relectures et vérifications qui laissaient passer l'échec sans un mot.
  const src = ["lib/qcm.ts", "lib/exam.ts", "lib/check-solution.ts"].map((f) => fs.readFileSync(path.join(process.cwd(), f), "utf8")).join("\n");
  for (const step of ["qcm_final_review", "qcm_distractors", "exam_verify", "check_second_review"]) assert.match(src, new RegExp(`reportDegraded\\("${step}"`));
});

/** Table du cours « algo » mise de côté le temps de `fn` : la requête qui la lit échoue pour de vrai. */
async function withoutTable<T>(table: string, fn: () => Promise<T>): Promise<T> {
  const { q } = await import("../db/q");
  await q.run(`ALTER TABLE ${table} RENAME TO ${table}_cache_test`);
  try { return await fn(); } finally { await q.run(`ALTER TABLE ${table}_cache_test RENAME TO ${table}`); }
}

const EXTRAIT = "Extrait fictif : le lemme de Zorglub sur les arbres bleus";

test("extraits de cours : recherche plein texte en panne → UN avertissement sources_failed, jamais le texte cherché, bridé par heure", async () => {
  await asStudent(async () => {
    const { rankedHits } = await import("../lib/search");
    // La recherche joint ses résultats aux sources : sans elles, la requête échoue pour de vrai.
    await withoutTable("sources", async () => {
      assert.deepEqual(await rankedHits(EXTRAIT), [], "l'appelant reçoit toujours une liste vide");
      await rankedHits(`${EXTRAIT} encore`);
    });
  });
  assert.equal(captured.length, 1, "une panne qui se répète à chaque requête ne fait qu'un événement par heure");
  const [c] = captured;
  assert.equal(c.level, "warning");
  assert.equal(c.tags.failure, "sources_failed");
  assert.equal(c.tags.area, "sources");
  assert.equal(c.tags.error_code, "search_query");
  assert.deepEqual(c.fingerprint, ["cortex", "sources_failed", "-", "search_query"]);
  assertNoPersonalData(c, "Zorglub", "arbres bleus", "Extrait fictif");
});

test("extraits de cours : corpus illisible pour le contrôle des termes → sources_failed (corpus_terms), sans rejeter la question", async () => {
  await asStudent(async () => {
    const { absentCourseTerms } = await import("../lib/course-grounding");
    await withoutTable("items", async () => {
      assert.deepEqual(await absentCourseTerms(["Zorglub"]), [], "jamais de rejet faute de pouvoir vérifier (comportement inchangé)");
    });
  });
  assert.equal(captured.length, 1, JSON.stringify(captured.map((c) => c.tags)));
  assert.equal(captured[0].tags.failure, "sources_failed");
  assert.equal(captured[0].tags.error_code, "corpus_terms");
  assertNoPersonalData(captured[0], "Zorglub");
});

test("format d'examen : supports illisibles pour la détection → UN avertissement format_failed (format_titles)", async () => {
  await asStudent(async () => {
    const { courseMaterialTitles } = await import("../lib/exam-format");
    await withoutTable("sources", async () => {
      assert.deepEqual(await courseMaterialTitles(), []);
    });
  });
  assert.equal(captured.length, 1, JSON.stringify(captured.map((c) => c.tags)));
  const [c] = captured;
  assert.equal(c.tags.failure, "format_failed");
  assert.equal(c.tags.area, "format");
  assert.equal(c.tags.error_code, "format_titles");
  assert.equal(c.tags.cause, "SQLITE_ERROR".toLowerCase(), "le code de la base, jamais son message");
  assertNoPersonalData(c, "no such table", "sources_cache_test");
});

test("format d'examen : lecture du format par le modèle en échec → format_failed, cause = code du modèle, jamais l'extrait", async () => {
  const { reportFormatFailure } = await import("../lib/failure-report");
  const { LlmError } = await import("../lib/llm/types");
  await asStudent(async () => reportFormatFailure("format_detect", new LlmError(`délai dépassé : ${EXTRAIT}`, "TIMEOUT", true)));
  assert.equal(captured.length, 1);
  assert.equal(captured[0].tags.error_code, "format_detect");
  assert.equal(captured[0].tags.cause, "llm_timeout", "le même vocabulaire que les examens incomplets");
  assertNoPersonalData(captured[0], "Zorglub", "Extrait fictif");
  // Une annulation, un plafond de dépense : des arrêts voulus, pas des pannes.
  reportFormatFailure("format_detect", new LlmError("annulé", "ABORTED"));
  reportFormatFailure("format_detect", new LlmError("plafond atteint", "SPEND_CAP"));
  // Un code qui n'a pas la forme d'un code (librairie tierce) ne part pas : « unknown ».
  reportFormatFailure("format_profile", Object.assign(new Error(EXTRAIT), { code: "lemme de Zorglub" }));
  assert.equal(captured.length, 2, JSON.stringify(captured.map((c) => c.tags)));
  assert.equal(captured[1].tags.cause, "unknown");
  assertNoPersonalData(captured[1], "Zorglub", "lemme");
  const src = fs.readFileSync(path.join(process.cwd(), "lib/format.ts"), "utf8");
  assert.match(src, /reportFormatFailure\("format_detect"/);
});

test("format_required (format inconnu, génération refusée) : UN avertissement par étudiant et par porte, bridé par heure", async () => {
  const { reportFormatRequired } = await import("../lib/failure-report");
  await asStudent(async () => { reportFormatRequired("web"); reportFormatRequired("mcp"); reportFormatRequired("web"); });
  assert.equal(captured.length, 2, "chaque étudiant bloqué compte, une fois par porte et par heure (un client qui reboucle n'en fait pas cent)");
  assert.equal(captured[0].tags.failure, "format_failed");
  assert.equal(captured[0].tags.error_code, "format_required");
  assert.equal(captured[0].tags.origin, "web");
  assert.equal(captured[1].tags.origin, "mcp");
  assert.deepEqual(captured[0].fingerprint, captured[1].fingerprint, "un seul groupe Sentry");
  // Les deux portes du refus : la route web (lib/generation) et le connecteur.
  const src = ["lib/generation.ts", "lib/mcp/tools/generate-mock-exam.ts"].map((f) => fs.readFileSync(path.join(process.cwd(), f), "utf8")).join("\n");
  assert.match(src, /reportFormatRequired\("web"\)/);
  assert.match(src, /reportFormatRequired\("mcp"\)/);
});

test("hors contexte de cours (webhook de paiement) : course_kind « unknown », pas le cours par défaut", async () => {
  const { reportFailure } = await import("../lib/failure-report");
  const saved = process.env.CORTEX_COURSE;
  delete process.env.CORTEX_COURSE;
  try {
    reportFailure({ failure: "refund_failed", level: "error", code: "refund_exception", jobType: "assist_drill", extra: { area: "forge" } });
  } finally { if (saved !== undefined) process.env.CORTEX_COURSE = saved; }
  assert.equal(captured[0].tags.course_kind, "unknown");
  assert.equal(captured[0].tags.job_type, "drill", "même vocabulaire que le job");
  assert.equal(captured[0].tags.area, "billing", "une étiquette en plus n'écrase pas les étiquettes de base");
});

/**
 * UNE PANNE, UN ÉVÉNEMENT PAR JOB ET PAR CODE (limite de #17) : la même panne vue par plusieurs
 * endroits d'un job, ou par le worker repris après une coupure, ne remplit plus Sentry. La clé
 * (job, code) est réclamée dans la base partagée (lib/claim-once) : elle tient d'un process à l'autre.
 */

/** Le même signalement depuis un autre process (worker repris), sur la même base : nombre d'événements partis. */
function fromOtherProcess(jobId: number, code: string): number {
  const r = spawnSync(path.join(process.cwd(), "node_modules", ".bin", "tsx"), ["tests/helpers/report-failure-process.ts", STUDENT, "algo", String(jobId), code], {
    env: { ...process.env, CORTEX_DATA_DIR: tmp }, encoding: "utf8", timeout: 60_000,
  });
  assert.equal(r.status, 0, r.stderr);
  return (JSON.parse(r.stdout.trim().split("\n").pop()!) as { sent: number }).sent;
}

test("même panne vue par deux endroits d'un job : UN événement par job et par code ; un autre code, un autre job : le leur", async () => {
  const { reportDegraded } = await import("../lib/failure-report");
  const { LlmError } = await import("../lib/llm/types");
  const { setCurrentJob, clearCurrentJob } = await import("../lib/billing/usage-context");
  const overloaded = () => new LlmError("529 overloaded : prompt du cours algo", "OVERLOADED", true);
  await asStudent(async () => {
    const id = await reservedJob(STUDENT, "qcm");
    setCurrentJob(id, "qcm");
    try {
      // Réparation des distracteurs à la vérification, puis seconde réparation : la même panne.
      reportDegraded("qcm_distractors", overloaded());
      reportDegraded("qcm_distractors", overloaded());
      reportDegraded("qcm_final_review", overloaded());
    } finally { clearCurrentJob(); }
    const other = await reservedJob(STUDENT, "qcm");
    setCurrentJob(other, "qcm");
    try { reportDegraded("qcm_distractors", overloaded()); } finally { clearCurrentJob(); }
  });
  await delivered();
  // L'ordre d'arrivée suit les réclamations, pas les appels : on compare les ensembles.
  assert.deepEqual(captured.map((c) => c.tags.error_code).sort(), ["qcm_distractors", "qcm_distractors", "qcm_final_review"], JSON.stringify(captured.map((c) => c.tags)));
  for (const c of captured) assertNoPersonalData(c, "prompt du cours", "algo");
  // La clé de dédoublonnage, dans la base : ni le compte, ni le cours, ni le job en clair.
  const { authAll } = await import("../db/auth-store");
  const keys = (await authAll<{ key: string }>(`SELECT key FROM app_meta WHERE key LIKE 'failure-report:%'`)).map((r) => r.key);
  assert.ok(keys.length >= 3, JSON.stringify(keys));
  for (const k of keys) {
    assert.match(k, /^failure-report:[0-9a-f]{24}:[a-z_]+:[\w-]+$/, k);
    assert.ok(!k.includes(STUDENT) && !k.includes("algo"), k);
  }
});

test("examen incomplet signalé deux fois pour le même job (worker repris avant la fin) : UN événement", async () => {
  await asStudent(async () => {
    const jobs = await import("../lib/jobs");
    const id = await reservedJob(STUDENT, "qcm");
    await jobs.settleShortfallDetail({ id, type: "qcm" }, 7, 10, { cause: "llm_timeout" });
    await jobs.settleShortfallDetail({ id, type: "qcm" }, 7, 10, { cause: "llm_timeout" });
  });
  await delivered();
  assert.equal(captured.length, 1, JSON.stringify(captured.map((c) => c.tags)));
  assert.equal(captured[0].tags.cause, "llm_timeout");
});

test("worker repris dans un autre process : le même échec du même job ne repart pas ; un autre code, si ; passé un jour, la clé est libre", async () => {
  const { reportDegraded } = await import("../lib/failure-report");
  const { LlmError } = await import("../lib/llm/types");
  const { setCurrentJob, clearCurrentJob } = await import("../lib/billing/usage-context");
  const id = await asStudent(() => reservedJob(STUDENT, "qcm"));
  setCurrentJob(id, "qcm");
  try {
    await asStudent(async () => reportDegraded("qcm_final_review", new LlmError("délai dépassé", "TIMEOUT", true)));
  } finally { clearCurrentJob(); }
  await delivered();
  assert.equal(captured.length, 1, "le premier worker signale la panne");
  assert.equal(fromOtherProcess(id, "qcm_final_review"), 0, "le worker repris ne la signale pas une seconde fois");
  assert.equal(fromOtherProcess(id, "qcm_distractors"), 1, "une autre panne du même job part");
  // Une clé envoyée il y a plus d'un jour ne bloque plus rien (durée de vie du dédoublonnage).
  const { authRun } = await import("../db/auth-store");
  await authRun(`UPDATE app_meta SET value = ? WHERE key LIKE 'failure-report:%' AND value LIKE 'sent %'`, `sent ${new Date(Date.now() - 2 * 86_400_000).toISOString()}`);
  assert.equal(fromOtherProcess(id, "qcm_final_review"), 1);
});

test("oubli des clés d'envoi unique : seul le préfixe exact, et seulement passé la durée de vie (envoyées ou abandonnées)", async () => {
  const { forgetClaims } = await import("../lib/claim-once");
  const { authAll, authRun } = await import("../db/auth-store");
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
  const DAY = 86_400_000;
  const rows: [string, string][] = [
    ["oubli-test:envoyee-vieille", `sent ${ago(2 * DAY)}`],
    ["oubli-test:abandonnee-vieille", `${ago(2 * DAY)} chaine jeton`],
    ["oubli-test:envoyee-recente", `sent ${ago(60_000)}`],
    ["oubli-test:en-cours", `${ago(60_000)} chaine jeton`],
    // « _ » serait un joker dans un LIKE : une autre clé ne doit pas tomber avec le préfixe.
    ["oubliXtest:autre", `sent ${ago(2 * DAY)}`],
  ];
  for (const [k, v] of rows) await authRun(`INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`, k, v);
  await forgetClaims("oubli_test:", DAY); // aucun effet : ce préfixe n'existe pas
  await forgetClaims("oubli-test:", DAY);
  const left = (await authAll<{ key: string }>(`SELECT key FROM app_meta WHERE key LIKE 'oubli%'`)).map((r) => r.key).sort();
  assert.deepEqual(left, ["oubli-test:en-cours", "oubli-test:envoyee-recente", "oubliXtest:autre"]);
});
