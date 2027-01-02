/**
 * EXERCICES ÉCRITS EN PARALLÈLE : chacun connaît les autres, et deux énoncés qui se ressemblent sont
 * repérés sans modèle (lib/exam).
 *
 * Prod du 01/01/2027, PHYS-114 : deux lots écrits chacun sans rien savoir de l'autre posaient le même
 * anneau chargé λ0 + λ1 cos φ (charge totale, V sur l'axe, E sur l'axe). Verrouillé ici :
 *  - chaque lot reçoit les autres notions et l'objet ou le montage que leurs annales posent ;
 *  - un contrôle déterministe (formules, grandeurs, objets) repère deux énoncés proches ;
 *  - le second est refait une fois, dans la relance déjà prévue, sinon signalé dans le résultat.
 * Les énoncés imitent ce que le modèle écrit : une seule ligne, légende dans \begin{center},
 * \begin{enumerate}[label=\alph*)] dans un \subq, circle (1.1), \og … \fg, \rulelines{9}.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, test } from "node:test";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-ressemblance-"));
Object.assign(process.env, {
  CORTEX_DATA_DIR: tmp, LLM_PROVIDER: "openai-compatible", LLM_API_KEY: "test", LLM_MODEL_OPUS: "claude-sonnet-5-5", LLM_MAX_RETRIES: "0",
  MAX_COURSES_CREATED_PER_HOUR: "unlimited", MAX_COURSES_PER_USER: "unlimited",
});
for (const k of ["CORTEX_TEST_STUB_BATCH", "CORTEX_VERIFY_V2", "CORTEX_SELF_CONTAINED"]) delete process.env[k];

const RING_A = String.raw`\subq{1.1}{Charge totale portée par l'anneau}{6} Un anneau mince de rayon $R = 4{,}2\,\mathrm{cm}$, centré à l'origine dans le plan $xy$, porte une densité linéique de charge $\lambda(\varphi) = \lambda_0 + \lambda_1 \cos\varphi$ avec $\lambda_0 = 3{,}1\,\mathrm{nC/m}$ et $\lambda_1 = 1{,}7\,\mathrm{nC/m}$. \begin{center}\begin{tikzpicture}\draw[thick] (0,0) circle (1.1);\draw[->] (0,0) -- (0,2) node[above] {$z$};\end{tikzpicture}\\Figure 1 : l'anneau chargé et son axe de symétrie.\end{center} Calculez la charge totale $Q$ portée par l'anneau. \rulelines{6} \subq{1.2}{Potentiel électrique sur l'axe}{8} \begin{enumerate}[label=\alph*)] \item Exprimez le potentiel $V(z)$ en un point de l'axe $Oz$. \item Pourquoi le terme en $\lambda_1 \cos\varphi$ ne contribue-t-il pas \og au premier ordre \fg{} ? \end{enumerate} \rulelines{9} \subq{1.3}{Champ électrique sur l'axe}{6} Déduisez-en la composante $E_z(z)$ du champ électrique sur l'axe. \rulelines{9}`;
const RING_B = String.raw`\subq{2.1}{Distribution non uniforme}{5} Une boucle circulaire de rayon $a = 7{,}5\,\mathrm{cm}$ porte la densité linéique de charge $\lambda(\varphi) = \lambda_0 + \lambda_1\cos\varphi$, où $\varphi$ est l'angle polaire dans le plan de la boucle. \begin{center}\begin{tikzpicture}\draw (0,0) circle (1.1);\node at (1.5,0) {$\varphi = 0$};\end{tikzpicture}\\Figure 2 : boucle chargée vue de dessus.\end{center} Déterminez la charge totale $Q$ de la boucle. \rulelines{6} \subq{2.2}{Potentiel}{7} Calculez le potentiel électrique $V$ au point $P$ de l'axe situé à la hauteur $z$. \rulelines{9} \subq{2.3}{Champ}{8} \begin{enumerate}[label=\alph*)] \item Calculez le champ $E_z$ sur l'axe. \item Vérifiez la limite $z \gg a$. \end{enumerate} \rulelines{9}`;
const PROJECTILE = String.raw`\subq{1.1}{Distance minimale d'approche}{8} Une particule alpha de masse $m_\alpha = 6{,}64\times10^{-27}\,\mathrm{kg}$ et de charge $q = 2e$ est lancée avec la vitesse $v_0 = 1{,}2\times10^{6}\,\mathrm{m/s}$ vers un noyau d'or fixe de charge $Q_N = 79e$. \begin{center}\begin{tikzpicture}\fill (0,0) circle (0.1);\draw[->] (-3,0.4) -- (-1,0.4);\end{tikzpicture}\\Figure 1 : trajectoire de la particule.\end{center} Calculez la distance minimale d'approche $r_{\min}$ à l'aide de la conservation de l'énergie. \rulelines{9} \subq{1.2}{Paramètre d'impact}{7} \begin{enumerate}[label=\alph*)] \item Que devient $r_{\min}$ pour un paramètre d'impact $b \neq 0$ ? \item Commentez \og l'angle de déviation \fg{}. \end{enumerate} \rulelines{9}`;
const RC = String.raw`\subq{3.1}{Constante de temps}{5} Un condensateur de capacité $C = 4{,}7\,\mu\mathrm{F}$, initialement déchargé, est relié à la date $t = 0$ à une source de tension $U_0 = 12\,\mathrm{V}$ à travers une résistance $R_1 = 2{,}2\,\mathrm{k\Omega}$. \begin{center}\begin{tikzpicture}\draw (0,0) -- (2,0) node[midway,above] {$R_1$};\draw (2,0) -- (2,-2) node[midway,right] {$C$};\end{tikzpicture}\\Figure 3 : montage de charge.\end{center} Donnez la constante de temps $\tau$ du montage. \rulelines{6} \subq{3.2}{Courant}{7} Calculez le courant $i(t)$ à $t = 5\,\mathrm{ms}$ et la tension $u_C(t)$. \rulelines{9}`;
const POYNTING = String.raw`\subq{4.1}{Champ magnétique de l'onde}{6} Une onde électromagnétique plane progressive se propage dans le vide selon $+x$ ; son champ électrique a pour amplitude $E_0 = 120\,\mathrm{V/m}$ et pour pulsation $\omega = 3{,}8\times10^{15}\,\mathrm{rad/s}$. Calculez l'amplitude $B_0$ du champ magnétique associé. \rulelines{6} \subq{4.2}{Vecteur de Poynting}{8} \begin{enumerate}[label=\alph*)] \item Donnez $\vec S = \frac{1}{\mu_0}\vec E\times\vec B$. \item Calculez l'intensité moyenne $\langle S\rangle$. \end{enumerate} \rulelines{9}`;
const RAILS = String.raw`\subq{3.1}{Force sur la tige}{6} Une tige conductrice de longueur $\ell = 0{,}35\,\mathrm{m}$ glisse sans frottement sur deux rails horizontaux reliés par une résistance $R_c = 1{,}8\,\Omega$, dans un champ magnétique uniforme vertical $B = 0{,}8\,\mathrm{T}$. \begin{center}\begin{tikzpicture}\draw (0,0) -- (4,0);\draw (0,1.2) -- (4,1.2);\draw[very thick] (2.5,0) -- (2.5,1.2);\end{tikzpicture}\\Figure 3 : rails de Laplace.\end{center} Donnez la force de Laplace $F_L$ sur la tige parcourue par le courant $I$. \rulelines{6} \subq{3.2}{Induction}{8} \begin{enumerate}[label=\alph*)] \item Par la loi de Faraday, exprimez la f.é.m. $\mathcal{E}$ quand la tige avance à la vitesse $v$. \item Que signifie \og freinage par induction \fg{} ici ? \end{enumerate} \rulelines{9}`;

// Faux positifs à éviter (relecture) : même chapitre ou chapitres voisins, même vocabulaire, AUTRE objet.
const SPHERE = String.raw`\subq{1.1}{Champ à l'intérieur}{7} Une sphère pleine isolante de rayon $R = 5{,}0\,\mathrm{cm}$ porte une charge $Q = 8{,}0\,\mathrm{nC}$ répartie uniformément dans son volume, de densité $\rho_0$. \begin{center}\begin{tikzpicture}\draw (0,0) circle (1.1);\draw[dashed] (0,0) circle (0.6);\end{tikzpicture}\\Figure 1 : sphère chargée et surface de Gauss de rayon $r$.\end{center} À l'aide du théorème de Gauss, calculez le champ électrique $E(r)$ à la distance $r < R$ du centre, en fonction de $\varepsilon_0$. \rulelines{9} \subq{1.2}{Potentiel}{8} \begin{enumerate}[label=\alph*)] \item Déduisez-en le potentiel $V(r)$ pour $r > R$. \item Calculez la différence de potentiel $V(0) - V(R)$. \end{enumerate} \rulelines{9}`;
const CYLINDRE = String.raw`\subq{2.1}{Champ entre les armatures}{7} Un condensateur cylindrique est formé d'un conducteur central de rayon $R_1 = 2{,}0\,\mathrm{mm}$ et d'une armature coaxiale de rayon $R_2 = 6{,}0\,\mathrm{mm}$, de longueur $L = 30\,\mathrm{cm}$, portant les charges $+Q$ et $-Q$. \begin{center}\begin{tikzpicture}\draw (0,0) circle (0.4);\draw (0,0) circle (1.1);\end{tikzpicture}\\Figure 2 : coupe du condensateur.\end{center} Par le théorème de Gauss, exprimez le champ électrique $E(r)$ à la distance $r$ de l'axe, pour $R_1 < r < R_2$, en fonction de $\varepsilon_0$. \rulelines{9} \subq{2.2}{Capacité}{8} \begin{enumerate}[label=\alph*)] \item Calculez la différence de potentiel $V(R_1) - V(R_2)$. \item Déduisez-en la capacité $C$ par unité de longueur. \end{enumerate} \rulelines{9}`;
const RL = String.raw`\subq{3.1}{Établissement du courant}{6} Une bobine d'inductance $L = 0{,}25\,\mathrm{H}$ et de résistance négligeable est branchée en série avec une résistance $R_1 = 50\,\Omega$ sur une source de tension $U_0 = 9\,\mathrm{V}$ à la date $t = 0$. \begin{center}\begin{tikzpicture}\draw (0,0) -- (2,0) node[midway,above] {$R_1$};\draw (2,0) -- (2,-2) node[midway,right] {$L$};\end{tikzpicture}\\Figure 3 : circuit série.\end{center} Donnez la constante de temps $\tau$ et le courant $i(t)$. \rulelines{9} \subq{3.2}{Énergie magnétique}{7} Calculez l'énergie $W_B$ stockée dans la bobine en régime permanent et la tension $u_L(t)$ à ses bornes. \rulelines{9}`;

test("contrôle de ressemblance : deux anneaux chargés sont repérés, des exercices de chapitres différents ne le sont pas", async () => {
  const { similarExercises } = await import("../lib/exam");
  const exam = [PROJECTILE, RING_A, RC, RING_B, POYNTING, RAILS].map((statement_tex) => ({ statement_tex }));
  const pairs = similarExercises(exam);
  assert.deepEqual(pairs.map((p) => [p.a, p.b]), [[1, 3]], JSON.stringify(pairs));
  // Sphère de Gauss et condensateur cylindrique, circuits RC et RL : mêmes mots de la matière, même
  // \varepsilon_0, mais ni le même objet ni les mêmes grandeurs à calculer. Jamais rapprochés.
  for (const pair of [[SPHERE, CYLINDRE], [RC, RL]]) {
    const exam4 = [...pair, PROJECTILE, POYNTING].map((statement_tex) => ({ statement_tex }));
    assert.deepEqual(similarExercises(exam4), [], JSON.stringify(similarExercises(exam4)));
    assert.deepEqual(similarExercises(pair.map((statement_tex) => ({ statement_tex }))), []);
  }
  // Formules en \begin{align} lues comme les autres : l'anneau en équations reste repéré.
  const ringAlign = RING_B.replace("$\\lambda(\\varphi) = \\lambda_0 + \\lambda_1\\cos\\varphi$", "\\begin{align*} \\lambda(\\varphi) &= \\lambda_0 + \\lambda_1\\cos\\varphi \\end{align*}");
  assert.notEqual(ringAlign, RING_B);
  assert.deepEqual(similarExercises([RING_A, ringAlign, RC, POYNTING].map((statement_tex) => ({ statement_tex }))).map((p) => [p.a, p.b]), [[0, 1]]);
  // Énoncés sans formule (champs vides compris) : jamais rapprochés par ce contrôle.
  assert.deepEqual(similarExercises([{ statement_tex: "" }, { statement_tex: "" }, { statement_tex: "Énoncé." }]), []);
});

// ─────────── intégration : 4 exercices écrits en 2 lots parallèles, faux modèle ───────────

const prompts: string[] = [];
/** Ce que rend la réécriture demandée : un autre anneau (toujours proche) ou un exercice neuf. */
let rewriteGives = RAILS;
/** Thème que la génération perd (lot ET reprise seul), rendu seulement au comblement de fin. */
let loseTheme: ((lines: string[]) => string | null) | null = null;
const lostCalls = new Map<string, number>();

function exerciseFor(line: string, i: number) {
  const theme = /THÈME : « ([^»]+) »/.exec(line)?.[1] ?? `Sujet ${i}`;
  // Les deux anneaux sortent de deux lots écrits en parallèle (Projectiles chargés au lot 1, Forces
  // magnétiques au lot 2), comme en prod où chaque lot ignorait l'autre.
  const statement = /DIFFÉRENT de l'exercice/.test(line) ? rewriteGives
    : /Projectiles/.test(theme) ? RING_A
    : /Forces/.test(theme) ? RING_B
    : /RC/.test(theme) ? RC : POYNTING;
  return { category: "General", concept: theme, statement_tex: statement, solution_tex: "", points: 25 };
}

let llm: http.Server;
before(async () => {
  delete process.env.CORTEX_USER;
  llm = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      const content = (JSON.parse(body).messages as { content: unknown }[]).map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content))).join("\n");
      let text = "{}";
      if (/EXERCICES À PRODUIRE/.test(content)) {
        prompts.push(content);
        const lines = content.split("\n").filter((l) => /^\d+\. \[/.test(l));
        const lost = loseTheme?.(lines) ?? null;
        // Lot qui porte le thème perdu : rien ne revient (lot entier, puis ce sujet repris seul), jusqu'au
        // comblement de fin. Les autres sujets du lot reviennent à leur reprise seule.
        const n = lost && lines.some((l) => l.includes(`THÈME : « ${lost} »`)) ? (lostCalls.get(lost) ?? 0) + 1 : 0;
        if (n) lostCalls.set(lost!, n);
        const keep = n && n <= 2 ? [] : lines;
        text = JSON.stringify({ questions: keep.map((l, i) => exerciseFor(l, i)) });
      }
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ choices: [{ message: { content: text }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 10 } }));
    });
  });
  await new Promise<void>((r) => llm.listen(0, "127.0.0.1", r));
  process.env.LLM_BASE_URL = `http://127.0.0.1:${(llm.address() as AddressInfo).port}/v1`;
  const { ensureCoursesLoaded } = await import("../lib/courses");
  await ensureCoursesLoaded();
});

beforeEach(() => {
  prompts.length = 0;
  rewriteGives = RAILS;
  loseTheme = null;
  lostCalls.clear();
});

after(async () => {
  await new Promise((r) => llm.close(r));
  for (const k of ["CORTEX_DATA_DIR", "LLM_PROVIDER", "LLM_API_KEY", "LLM_MODEL_OPUS", "LLM_MAX_RETRIES", "LLM_BASE_URL", "MAX_COURSES_CREATED_PER_HOUR", "MAX_COURSES_PER_USER"]) delete process.env[k];
  fs.rmSync(tmp, { recursive: true, force: true });
});

let seq = 0;
async function physCourse(): Promise<string> {
  const { buildCourseRow } = await import("../lib/course-create");
  const { insertCourse } = await import("../db/courses-store");
  const { reloadCourses } = await import("../lib/courses");
  const { runWithCourse } = await import("../db/client");
  const { q } = await import("../db/q");
  const row = buildCourseRow({ name: `Électromagnétisme pour ingénieurs ${++seq}`, code: `PHYS-8${seq}4`, language: "fr", examFormat: { kind: "exercises" } }, "owner");
  await insertCourse(row);
  await reloadCourses();
  await runWithCourse(row.id, async () => {
    for (const t of ["sources", "items", "topics", "plan_chapters", "exam_exercises"]) await q.ensureTable(t);
    const plan: [string, [string, number][]][] = [
      ["Potentiel", [["Projectiles chargés", 17.3]]], ["Circuits DC", [["RC transitoires", 9.6]]],
      ["Magnétisme", [["Forces magnétiques", 5.7]]], ["Maxwell et ondes", [["Ondes et Poynting", 17.3]]],
    ];
    for (const [k, [title, notions]] of plan.entries()) {
      const cid = await q.insert(`INSERT INTO plan_chapters (seq, lecture_no, title) VALUES (?,?,?)`, k, k + 1, title);
      for (const [label, weight] of notions) {
        const tid = await q.insert(`INSERT INTO topics (label, method, exam_weight, exam_count, plan_chapter_id) VALUES (?,?,?,?,?)`, label, "", weight, 1, cid);
        if (label === "Projectiles chargés") {
          await q.insert(`INSERT INTO exam_exercises (exam_title, exam_year, topic, statement, topic_id) VALUES (?,?,?,?,?)`, "Examen final 2025", 2025, label,
            "Une particule alpha est lancée vers un noyau fixe. a) Calculez la distance minimale d'approche.", tid);
        }
      }
    }
  });
  return row.id;
}

async function writeExam(course: string) {
  const { runWithCourse } = await import("../db/client");
  const { generateExamViaClaudeCode } = await import("../lib/exam");
  const { q } = await import("../db/q");
  const steps: string[] = [];
  return runWithCourse(course, async () => {
    const r = await generateExamViaClaudeCode({ count: 4, verify: false, onStep: (s) => { steps.push(s); } });
    const rows = await q.all<{ concept: string; statement_html: string }>(`SELECT concept, statement_html FROM exam_questions WHERE exam_id = ? ORDER BY id`, r.id);
    return { r, rows, steps };
  });
}

test("chaque lot reçoit les autres notions et ce qui leur est réservé ; le second anneau est réécrit une fois", async () => {
  const id = await physCourse();
  const { r, rows, steps } = await writeExam(id);
  const lots = prompts.filter((p) => !/DIFFÉRENT de l'exercice/.test(p));
  assert.equal(lots.length, 2, `deux lots de deux : ${steps.join("\n")}`);
  for (const p of lots) {
    const mine = [...p.matchAll(/^\d+\. \[.*?THÈME : « ([^»]+) »/gm)].map((m) => m[1]);
    const others = [...p.matchAll(/^- Autre \d+ \[.*?THÈME « ([^»]+) »/gm)].map((m) => m[1]);
    assert.equal(mine.length + others.length, 4, `${mine} / ${others}`);
    assert.ok(!mine.some((t) => others.includes(t)), `${mine} / ${others}`);
    // L'objet que les annales posent pour « Projectiles chargés » est réservé à son exercice.
    if (others.includes("Projectiles chargés")) assert.match(p, /Une particule alpha est lancée vers un noyau fixe\./);
    else assert.doesNotMatch(p, /Une particule alpha est lancée vers un noyau fixe\./, "son propre objet n'est pas « réservé à un autre »");
  }
  const rewrites = prompts.filter((p) => /DIFFÉRENT de l'exercice « Projectiles chargés »/.test(p));
  assert.match(rewrites[0] ?? "", /^1\. \[.*THÈME : « Forces magnétiques »/m, "le second des deux, celui du lot 2, est réécrit");
  assert.equal(rewrites.length, 1, "une seule réécriture, pour le second des deux anneaux");
  assert.equal(r.produced, 4);
  assert.equal(r.similar, undefined, JSON.stringify(r.similar));
  assert.equal(rows.filter((x) => /anneau|boucle circulaire/.test(x.statement_html)).length, 1, rows.map((x) => x.concept).join(" | "));
});

test("réécriture toujours trop proche : l'exercice reste et la ressemblance est signalée dans le résultat", async () => {
  const id = await physCourse();
  rewriteGives = RING_A.replace("4{,}2", "5{,}3");
  const { r, steps } = await writeExam(id);
  assert.equal(prompts.filter((p) => /DIFFÉRENT de l'exercice/.test(p)).length, 1, "pas de seconde reprise");
  assert.equal(r.produced, 4);
  assert.deepEqual(r.similar, [{ a: "Projectiles chargés", b: "Forces magnétiques" }], steps.join("\n"));
  assert.ok(steps.some((s) => /Exercices proches/.test(s)), steps.join("\n"));
});

test("sujet perdu par la génération : la réécriture reprend le sujet de l'exercice rendu, pas celui du perdu", async () => {
  const id = await physCourse();
  // Le lot de « Forces magnétiques » ne rend rien ; repris un par un, seul l'anneau de Forces revient,
  // son AUTRE sujet est perdu jusqu'au comblement. L'anneau doit rester rattaché à SON sujet (même
  // catégorie et même barème que le perdu : l'appariement par barème le donnait au perdu).
  let lost: string | null = null;
  loseTheme = (lines) => {
    if (lines.length !== 2 || !lines.some((l) => l.includes("« Forces magnétiques »"))) return lost;
    lost ??= /THÈME : « ([^»]+) »/.exec(lines.find((l) => !l.includes("« Forces magnétiques »"))!)![1];
    return lost;
  };
  const { r, rows, steps } = await writeExam(id);
  assert.ok(lost, steps.join("\n"));
  const rewrites = prompts.filter((p) => /DIFFÉRENT de l'exercice/.test(p));
  assert.equal(rewrites.length, 1, steps.join("\n"));
  assert.match(rewrites[0], /^1\. \[.*THÈME : « Forces magnétiques »/m, "la réécriture garde le thème de l'anneau rendu");
  assert.doesNotMatch(rewrites[0], new RegExp(`^- Autre \\d+ \\[.*THÈME « Forces magnétiques »`, "m"));
  assert.equal(r.produced, 4, steps.join("\n"));
  const concepts = rows.map((x) => x.concept);
  assert.equal(new Set(concepts).size, 4, `un exercice par thème, le perdu comblé une fois : ${concepts.join(" | ")}\n${steps.join("\n")}`);
  assert.ok(concepts.includes(lost!), concepts.join(" | "));
});
