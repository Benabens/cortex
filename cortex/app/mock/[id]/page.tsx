"use client";

import { use, useCallback, useEffect, useState } from "react";
import { FileQuestion } from "lucide-react";
import { useTranslations } from "use-intl/react";
import { BlockExam } from "@/components/exam/BlockExam";
import { ExamFrame } from "@/components/exam/ExamFrame";
import { ChoiceOption, ExamProgress, ExamSkeleton, PointsBadge, ScoreSummary } from "@/components/exam/ExamPieces";
import { OpenResponse } from "@/components/exam/OpenResponse";
import { ReportButton } from "@/components/exam/ReportButton";
import styles from "@/components/exam/exam.module.css";
import { Button } from "@/components/ui/Button";
import { Alert } from "@/components/ui/Notice";
import { LoadError } from "@/components/ui/LoadError";
import { MathText } from "@/components/ui/MathText";
import { EmptyState } from "@/components/ui/primitives";
import { SafeHtml } from "@/components/ui/SafeHtml";
import type { BlockExamView } from "@/lib/blocks";
import { useFmt } from "@/lib/i18n/use-fmt";
import type { QcmGradeDetail } from "@/lib/qcm";
import { useCourse } from "@/lib/ux/api";
import { cn } from "@/lib/ux/cn";
import { useReducedMotion } from "@/lib/ux/hooks";

type Item = {
  id: number;
  idx: number;
  topic: string;
  type: "scq" | "mcq";
  stem: string;
  options: string[];
  verified: number | null;
};
type Open = {
  id: number;
  concept: string;
  statement: string;
  /** L'énoncé sans KaTeX, pour la correction (absent d'une réponse d'avant ce champ). */
  checkStatement?: string;
  solution: string;
};
type Exam = {
  id: number;
  status?: string;
  verifySummary: string | null;
  pdf: string | null;
  solutions?: string | null;
  items: Item[];
  open: Open[];
};
type Graded = {
  score: number;
  total: number;
  detail: QcmGradeDetail[];
  openSolutions: Open[];
};

const LETTER = "ABCDEFGH".split("");

export default function MockPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  const t = useTranslations("mockPage");
  const { courseId, ready } = useCourse();
  if (!ready || !courseId) return <ExamSkeleton label={t("loadingCourse")} />;
  return <MockExam key={`${courseId}:${id}`} id={id} courseId={courseId} />;
}

function MockExam({ id, courseId }: { id: string; courseId: string }) {
  const t = useTranslations("mockPage");
  const f = useFmt();
  const { course } = useCourse();
  const language = course?.language || undefined; // "" = langue pas encore détectée : pas de lang vide
  const reducedMotion = useReducedMotion();
  const qs = `?course=${encodeURIComponent(courseId ?? "")}`;
  const [retry, setRetry] = useState(0);
  const [exam, setExam] = useState<Exam | null>(null);
  // Examen à questions composées (lib/blocks) : sa propre vue.
  const [blocks, setBlocks] = useState<BlockExamView | null>(null);
  const [answers, setAnswers] = useState<Record<number, number[]>>({});
  const [graded, setGraded] = useState<Graded | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // 404 : l'examen n'existe pas (ou plus) dans ce cours ; « Réessayer » ne pourrait rien y changer.
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    if (!courseId) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        const response = await fetch(`/api/qcm/${id}${qs}`);
        const d = await response.json();
        if (!response.ok && !d.error) d.error = t("loadingFailed");
        if (stop) return;
        setMissing(response.status === 404);
        if (d.error) setErr(d.error);
        else if (d.kind === "blocks") setBlocks(d);
        else setExam(d);
        // Livraison progressive : les QCM sont là, les questions ouvertes arrivent → on repasse.
        if (!d.error && d.status === "generating")
          timer = setTimeout(load, 15_000);
      } catch {
        if (!stop) setErr(t("loadingFailed"));
      }
    };
    load();
    return () => {
      stop = true;
      if (timer) clearTimeout(timer);
    };
  }, [id, courseId, qs, retry, t]);

  const toggle = useCallback(
    (it: Item, k: number) => {
      if (graded) return;
      setAnswers((a) => {
        const cur = a[it.idx] ?? [];
        if (it.type === "scq") return { ...a, [it.idx]: [k] };
        return {
          ...a,
          [it.idx]: cur.includes(k) ? cur.filter((x) => x !== k) : [...cur, k],
        };
      });
    },
    [graded],
  );

  async function submit() {
    setBusy(true);
    setErr(null);
    try {
      const d = await (
        await fetch(`/api/qcm/${id}/grade${qs}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ answers }),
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

  const detailFor = (idx: number) => graded?.detail.find((d) => d.idx === idx);

  if (blocks)
    return <BlockExam exam={blocks} courseId={courseId ?? ""} qs={qs} />;
  if (err && !exam)
    return (
      <div className={styles.exam}>
        <div className={styles.column}>
          {missing ? (
            // Examen introuvable : une seule issue, le retour à la liste (réessayer n'y changerait rien).
            <div role="alert">
              <EmptyState Icon={FileQuestion} title={err} hint={t("notFoundHint")}>
                <Button variant="primary" href={`/examens${qs}`}>
                  {t("backToExams")}
                </Button>
              </EmptyState>
            </div>
          ) : (
            <LoadError
              title={err}
              onRetry={() => {
                setErr(null);
                setRetry((value) => value + 1);
              }}
            />
          )}
        </div>
      </div>
    );
  if (!exam) return <ExamSkeleton />;

  const answeredCount = exam.items.filter((item) => (answers[item.idx]?.length ?? 0) > 0).length;
  const answeredText = t("answered", { answered: answeredCount, total: exam.items.length });
  // Le dénominateur suit le plus grand numéro affiché, même si une question manque dans la série.
  const lastNumber = exam.items.reduce((max, item) => Math.max(max, item.idx + 1), exam.items.length);

  return (
    <ExamFrame
      id={exam.id}
      description={t("description", { choices: exam.items.length, open: exam.open.length })}
      pdf={exam.pdf}
      solutions={exam.solutions}
      qs={qs}
    >
      {err && <Alert className="mb-4">{err}</Alert>}

      {graded && <ScoreSummary score={graded.score} total={graded.total} hint={t("scoreHint")} />}
      {!graded && <ExamProgress answered={answeredCount} total={exam.items.length} text={answeredText} />}

      <div className={styles.questions}>
        {exam.items.map((it) => {
          const det = detailFor(it.idx);
          const chosen = answers[it.idx] ?? [];
          return (
            <section key={it.id} id={`question-${it.id}`} className={styles.question}>
              <div className={styles.qHead}>
                <div className="min-w-0">
                  <h2 className={styles.qLabel}>
                    {t("question", { number: it.idx + 1 })}
                    <span className={styles.qTotal}> / {f.number(lastNumber)}</span>
                  </h2>
                  <p className={styles.qMeta}>
                    <span lang={language}>{it.topic}</span> ·{" "}
                    {/* Un seul accent : il signale le cas qui change la façon de répondre (plusieurs cases). */}
                    <span className={it.type === "mcq" ? styles.qAccent : undefined}>
                      {it.type === "mcq" ? t("multipleAnswers") : t("singleAnswer")}
                    </span>
                  </p>
                </div>
                {det && (
                  <PointsBadge points={det.points} max={1} state={det.ok ? "ok" : det.points > 0 ? "partial" : "ko"} />
                )}
              </div>
              <div className={styles.stem} lang={language}>
                <MathText text={it.stem} />
              </div>
              {it.type === "mcq" && !graded && <p className={styles.hint}>{t("multipleHint")}</p>}
              <div className={styles.options}>
                {it.options.map((o, k) => {
                  const picked = chosen.includes(k);
                  const isCorrect = det?.correct.includes(k);
                  const wrongPick = det && picked && !isCorrect;
                  return (
                    <ChoiceOption
                      key={k}
                      letter={LETTER[k]}
                      text={o}
                      picked={picked}
                      multi={it.type === "mcq"}
                      verdict={det ? (isCorrect ? "right" : wrongPick ? "wrong" : "idle") : undefined}
                      misconception={wrongPick ? det.misconceptions[k] || undefined : undefined}
                      language={language}
                      disabled={!!graded}
                      onSelect={() => toggle(it, k)}
                    />
                  );
                })}
              </div>
              {det && det.explanation && (
                <p className={styles.why}>
                  <strong>{t("why")}</strong>{" "}
                  <span lang={language}><MathText text={det.explanation} /></span>
                </p>
              )}
              <ReportButton
                courseId={courseId ?? ""}
                examId={Number(id)}
                kind="qcm"
                itemId={it.id}
              />
            </section>
          );
        })}
      </div>

      {exam.status === "generating" && (
        <p className={styles.pending} role="status">
          {t("openGenerating")}
        </p>
      )}
      {exam.open.length > 0 && (
        <div className={styles.openPart}>
          <h2 className={styles.partTitle}>{t("openPart", { count: exam.open.length })}</h2>
          <div className={styles.questions}>
            {exam.open.map((o, i) => {
              const sol = graded?.openSolutions.find((s) => s.id === o.id);
              return (
                <section key={o.id} className={styles.question}>
                  <div className={styles.qHead}>
                    <div className="min-w-0">
                      <h3 className={styles.qLabel}>
                        {t("openQuestion", { number: i + 1 })}
                        {exam.open.length > 1 && (
                          <span className={styles.qTotal}> / {f.number(exam.open.length)}</span>
                        )}
                      </h3>
                      <p className={styles.qMeta} lang={language}>{o.concept}</p>
                    </div>
                  </div>
                  <div lang={language}><SafeHtml
                      className={cn("prose-exam", styles.statement)}
                      html={o.statement}
                      math
                    /></div>
                  <OpenResponse
                    key={`${courseId}:${id}:${o.id}`}
                    questionId={o.id}
                    examId={Number(id)}
                    statement={o.checkStatement ?? o.statement}
                    courseId={courseId ?? ""}
                    graded={!!graded}
                    solution={sol?.solution ?? null}
                    language={language}
                  />
                  <ReportButton
                    courseId={courseId ?? ""}
                    examId={Number(id)}
                    kind="open"
                    itemId={o.id}
                  />
                </section>
              );
            })}
          </div>
        </div>
      )}

      {!graded ? (
        <div id="exam-submit" className={styles.submit}>
          <Button variant="primary" size="lg" onClick={submit} disabled={busy || answeredCount === 0} loading={busy}>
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
