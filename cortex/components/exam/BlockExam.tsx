"use client";

import { useState } from "react";
import { TriangleAlert } from "lucide-react";
import { useTranslations } from "use-intl/react";
import { ExamFrame } from "./ExamFrame";
import { ChoiceOption, ExamProgress, PointsBadge, ScoreSummary } from "./ExamPieces";
import styles from "./exam.module.css";
import { OpenResponse } from "@/components/exam/OpenResponse";
import { ReportButton } from "@/components/exam/ReportButton";
import { Button } from "@/components/ui/Button";
import { Alert } from "@/components/ui/Notice";
import { MathText } from "@/components/ui/MathText";
import { Textarea } from "@/components/ui/primitives";
import type {
  BlockExamView,
  PartGrade,
  PartKind,
  PartView,
} from "@/lib/blocks";
import { useFmt } from "@/lib/i18n/use-fmt";
import { sectionLabel } from "@/lib/section-label";
import { useCourse } from "@/lib/ux/api";
import { useReducedMotion } from "@/lib/ux/hooks";

type Graded = {
  score: number;
  total: number;
  pending: number;
  detail: PartGrade[];
};

const LETTER = "ABCDEFGH".split("");
const KIND_LABEL: Record<PartKind, "kindScq" | "kindShort" | "kindCode"> = {
  scq: "kindScq",
  short: "kindShort",
  code_output: "kindCode",
};

/** Texte du scénario : paragraphes, blocs ```…``` en code. */
function Rich({ text, language }: { text: string; language?: string }) {
  const chunks: { code: boolean; body: string }[] = [];
  let last = 0;
  for (const m of text.matchAll(/```[\w+-]*\n?([\s\S]*?)```/g)) {
    if (m.index! > last)
      chunks.push({ code: false, body: text.slice(last, m.index) });
    chunks.push({ code: true, body: m[1].replace(/\s+$/, "") });
    last = m.index! + m[0].length;
  }
  if (last < text.length) chunks.push({ code: false, body: text.slice(last) });
  return (
    <>
      {chunks
        .filter((c) => c.body.trim())
        .map((c, i) =>
          c.code ? (
            <pre key={i} className={styles.code} lang={language}>
              {c.body}
            </pre>
          ) : (
            <p key={i} lang={language} className={styles.para}>
              <MathText text={c.body.trim()} />
            </p>
          ),
        )}
    </>
  );
}

/**
 * Examen à QUESTIONS COMPOSÉES (lib/blocks) : par question, le scénario puis ses
 * sous-questions. Choix unique et lecture de code se corrigent d'un coup ; une réponse
 * courte se vérifie critère par critère sur son barème (le prix d'une aide), révélé à la correction.
 */
export function BlockExam({
  exam,
  courseId,
  qs,
}: {
  exam: BlockExamView;
  courseId: string;
  qs: string;
}) {
  const t = useTranslations("blockExam");
  const f = useFmt();
  const { course } = useCourse();
  const language = course?.language || undefined; // "" = langue pas encore détectée : pas de lang vide
  const reducedMotion = useReducedMotion();
  const [answers, setAnswers] = useState<Record<number, number | string>>({});
  const [graded, setGraded] = useState<Graded | null>(null);
  // Réponses courtes vérifiées critère par critère : leurs points s'ajoutent au score.
  const [checked, setChecked] = useState<
    Record<number, { earned: number; total: number }>
  >({});
  const shortScore = Object.values(checked).reduce(
    (s, c) => ({ earned: s.earned + c.earned, total: s.total + c.total }),
    { earned: 0, total: 0 },
  );
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const parts = exam.blocks.flatMap((b) => b.parts);
  const autoParts = parts.filter((p) => p.kind !== "short");
  const answered = autoParts.filter(
    (p) => answers[p.id] !== undefined && answers[p.id] !== "",
  ).length;
  const detailFor = (id: number) => graded?.detail.find((d) => d.partId === id);

  async function submit() {
    setBusy(true);
    setErr(null);
    try {
      const d = await (
        await fetch(`/api/qcm/${exam.id}/grade${qs}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ blockAnswers: answers }),
        })
      ).json();
      if (d.error) setErr(d.error);
      else {
        setGraded(d);
        window.scrollTo({ top: 0, behavior: reducedMotion ? "auto" : "smooth" });
      }
    } catch {
      setErr(t("correctionFailed"));
    } finally {
      setBusy(false);
    }
  }

  const renderPart = (p: PartView, k: number) => {
    const det = detailFor(p.id);
    const given = answers[p.id];
    return (
      <div key={p.id} className={styles.part}>
        <div className={styles.partHead}>
          <span>
            <span className={styles.partLetter}>({LETTER[k].toLowerCase()})</span>
            {t(KIND_LABEL[p.kind])} · {t("points", { points: p.points })}
          </span>
          {det && det.ok !== null && (
            <PointsBadge points={det.points} max={det.max} state={det.ok ? "ok" : "ko"} />
          )}
        </div>
        <div className={styles.prompt} lang={language}>
          <MathText text={p.prompt} />
        </div>
        {p.kind === "scq" && (
          <div className={styles.options}>
            {p.options.map((o, i) => {
              const picked = given === i;
              const isCorrect = det && det.correct === i;
              const wrongPick = det && picked && !isCorrect;
              return (
                <ChoiceOption
                  key={i}
                  letter={LETTER[i]}
                  text={o}
                  picked={picked}
                  verdict={det ? (isCorrect ? "right" : wrongPick ? "wrong" : "idle") : undefined}
                  language={language}
                  disabled={!!graded}
                  onSelect={() =>
                    !graded && setAnswers((a) => ({ ...a, [p.id]: i }))
                  }
                />
              );
            })}
          </div>
        )}
        {p.kind === "code_output" && (
          <>
            <pre className={styles.code} lang={language}>{p.code}</pre>
            <label className={styles.fieldLabel} htmlFor={`out-${p.id}`}>
              {t("outputLabel")}
            </label>
            <Textarea
              id={`out-${p.id}`}
              className="font-mono pointer-coarse:text-[1rem]"
              rows={3}
              readOnly={!!graded}
              value={typeof given === "string" ? given : ""}
              onChange={(e) =>
                setAnswers((a) => ({ ...a, [p.id]: e.target.value }))
              }
              placeholder={t("outputPlaceholder")}
            />
            {det && !det.ok && (
              <div className={styles.exact}>
                <strong>{t("exactOutput")}</strong>
                <pre className={styles.code} lang={language}>{det.answer}</pre>
              </div>
            )}
          </>
        )}
        {p.kind === "short" && (
          <OpenResponse
            key={`${courseId}:${exam.id}:${p.id}`}
            questionId={p.id}
            statement={p.prompt}
            courseId={courseId}
            graded={!!graded}
            part={{ examId: exam.id, partId: p.id }}
            language={language}
            onChecked={(score) => setChecked((c) => ({ ...c, [p.id]: score }))}
            solution={null}
            solutionContent={
              det ? (
                <>
                  <p><MathText text={det.answer} /></p>
                  <p><strong>{t("rubric")}</strong></p>
                  <ul>{det.criteria.map((c, k) => <li key={k}><MathText text={c.label} /> ({t("points", { points: c.points })})</li>)}</ul>
                </>
              ) : null
            }
          />
        )}
        {det && det.explanation && (
          <p className={styles.why}>
            <strong>{t("why")}</strong>{" "}
            <span lang={language}><MathText text={det.explanation} /></span>
          </p>
        )}
        <ReportButton
          courseId={courseId}
          examId={exam.id}
          kind="part"
          itemId={p.id}
        />
      </div>
    );
  };

  const answeredText = t("answered", { answered, total: autoParts.length });

  return (
    <ExamFrame
      id={exam.id}
      description={t("description", { count: exam.blocks.length })}
      pdf={exam.pdf}
      solutions={exam.solutions}
      qs={qs}
    >
      {exam.requested > exam.blocks.length && (
        <div role="note" className={styles.note}>
          <TriangleAlert strokeWidth={1.75} aria-hidden="true" />
          <p>
            {t("incomplete", {
              count: exam.blocks.length,
              requested: exam.requested,
              points: exam.blocks.reduce((s, b) => s + b.points, 0),
              missing: exam.missing.length,
              sections: exam.missing.join(", "),
            })}
          </p>
        </div>
      )}

      {err && <Alert className="mb-4">{err}</Alert>}

      {graded && (
        <ScoreSummary
          score={graded.score}
          total={graded.total}
          hint={t("scoreLabel", {
            short: shortScore.total ? `${f.number(shortScore.earned)} / ${f.number(shortScore.total)}` : "none",
            pending: graded.pending > shortScore.total ? f.number(graded.pending - shortScore.total) : "none",
          })}
        />
      )}
      {!graded && <ExamProgress answered={answered} total={autoParts.length} text={answeredText} />}

      <div className={styles.questions}>
        {exam.blocks.map((b, i) => {
          const section = sectionLabel(b.section);
          const title = sectionLabel(b.title);
          return (
            <section key={b.id} id={`block-${b.id}`} className={styles.question}>
              <div className={styles.qHead}>
                <div className="min-w-0">
                  <h2 className={styles.qLabel}>
                    {t("question", { number: i + 1 })}
                    {exam.blocks.length > 1 && (
                      <span className={styles.qTotal}> / {f.number(exam.blocks.length)}</span>
                    )}
                  </h2>
                  {section && <p className={styles.qMeta} lang={language}>{section}</p>}
                </div>
                <span className={styles.qPoints}>{t("points", { points: b.points })}</span>
              </div>
              {title && (
                <h3 className={styles.blockTitle} lang={language}>
                  {title}
                </h3>
              )}
              <Rich text={b.scenario} language={language} />
              {b.parts.map(renderPart)}
            </section>
          );
        })}
      </div>

      {!graded ? (
        <div id="exam-submit" className={styles.submit}>
          <Button variant="primary" size="lg" onClick={submit} disabled={busy || answered === 0} loading={busy}>
            {busy ? t("correcting") : t("correct")}
          </Button>
          <span>{answeredText}</span>
        </div>
      ) : (
        <div id="exam-submit" className={styles.submit}>
          <Button variant="ghost" href={`/examens${qs}`}>
            {t("back")}
          </Button>
        </div>
      )}
    </ExamFrame>
  );
}
