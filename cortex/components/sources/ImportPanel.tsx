"use client";

import { useEffect, useRef, useState } from "react";
import { FolderInput, Sparkles, UploadCloud } from "lucide-react";
import { ProgressBar } from "@/components/ui/primitives";
import { Button } from "@/components/ui/Button";
import { StatusLine } from "@/components/ui/Notice";
import { GenerationProgress } from "@/components/generation/GenerationProgress";
import { useJobError } from "@/components/generation/useJobError";
import { notifyJobStarted } from "@/lib/ux/generation-tracker";
import { Segmented } from "@/components/ui/Segmented";
import { useCourse, useJob, findActiveJob, withCourse, JOB_ACTIVE, jobEnd, asText, apiErrorFromBody, type ApiError } from "@/lib/ux/api";
import type { Shortfall } from "@/lib/billing/shortfall";
import { useReducedMotion } from "@/lib/ux/hooks";
import { cn } from "@/lib/ux/cn";
import { LocalImportNote } from "@/components/sources/OriginalsNotes";
import { PaywallNotice } from "@/components/billing/PaywallNotice";
import { UsageLine, useLaunchUsage } from "@/components/billing/UsageIndicator";
import { ARCHIVE_FILE, FOLDER_EXTENSIONS, prepareCourseImport, type FolderImportRefusal } from "@/lib/folder-import";
import { ingestProblems, type IngestProblem } from "@/lib/ingest-report";
import { apiDelete } from "@/lib/ux/write";
import type { OriginalsInfo } from "@/lib/ux/sources";
import { useLocale, useTranslations } from "use-intl/react";

const ACCEPT = ".pdf,.docx,.pptx,.html,.htm,.txt,.md,.zip,.imscc,.mbz";
/** Annales : Word et PowerPoint en plus (lus comme le reste du cours). Autres zones : formats de /api/sources/add. */
const PAST_EXAM_FILES = /\.(pdf|docx|pptx|html?|txt|md)$/i;
const OTHER_FILES = /\.(pdf|html?|txt|md)$/i;
/** Formats annoncés dans la zone de dépôt, selon ce qu'on dépose. */
const PAST_EXAM_FORMATS = ["PDF", "Word", "PowerPoint", "HTML", "TXT", "MD", "ZIP"];
const OTHER_FORMATS = ["PDF", "HTML", "TXT", "MD", "ZIP"];
/** Un dossier de cours contient plus que des annales : slides, séries, images, notes. */
const ACCEPT_FOLDER_ATTRIBUTE = [...FOLDER_EXTENSIONS.map((ext) => `.${ext}`), ".zip", ".imscc", ".mbz"].join(",");

/**
 * Ce que sont les fichiers déposés. Une annale décide du format ; sans annale, les
 * questions d'exemple publiées par l'enseignant donnent le style des QCM, et les
 * consignes d'examen (syllabus, page Moodle) le format — lus à la préparation.
 */
type DropKind = "past_exam" | "sample_questions" | "exam_info";
/** « scan » : l'ingestion lancée par un dépôt d'annale scannée, qui la lit par OCR. */
type JobKind = "format" | "ingest" | "prepare" | "scan";
/**
 * Import UNIFIÉ — tout part du NAVIGATEUR, plus jamais d'un chemin sur le serveur :
 * — glisser des fichiers (annales, PDF) → POST /api/refs/upload (multipart) → ingestion, gratuite ;
 *   relire le format sur ces annales (payant) est proposé ensuite, coût affiché, → POST /api/refs/format ;
 * — OU choisir un DOSSIER → POST /api/sources/import (multipart) → classement
 *   (finals dans refs/, slides et séries dans content/) puis job « ingest » ;
 * puis « Préparer le cours » → POST /api/prepare → pipeline complet (ingestion → format → blueprint).
 */
export function ImportPanel({ onChanged, unread, originals }: { onChanged: () => void; unread?: IngestProblem[]; originals?: OriginalsInfo | null }) {
  const t = useTranslations("import");
  const locale = useLocale();
  const dropKinds: { value: DropKind; label: string }[] = [
    { value: "past_exam", label: t("pastExams") },
    { value: "sample_questions", label: t("sampleQuestions") },
    { value: "exam_info", label: t("examInstructions") },
  ];
  const { courseId } = useCourse();
  const fileRef = useRef<HTMLInputElement>(null);
  const folderRef = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);
  const [dropKind, setDropKind] = useState<DropKind>("past_exam");

  const [uploading, setUploading] = useState(false);
  const [uploadedMsg, setUploadedMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Refus 402 pour solde : ce qui manque (la limite des crédits offerts n'est pas un solde vide) ; null : pas de refus.
  const [paywall, setPaywall] = useState<{ code: string | null; shortfall: Shortfall; launch: "prepare" | "format" } | null>(null);
  const [folderProgress, setFolderProgress] = useState<{ done: number; total: number } | null>(null);
  const [folderRefusals, setFolderRefusals] = useState<FolderImportRefusal[]>([]);
  // Fichiers déposés que l'ingestion n'a pas pu lire : nommés un par un, avec quoi faire.
  const [unreadFiles, setUnreadFiles] = useState<IngestProblem[]>([]);
  // La liste du serveur (dernier rapport, fichiers encore rangés) : elle survit au rechargement.
  const [serverUnread, setServerUnread] = useState(unread);
  if (unread !== serverUnread) {
    setServerUnread(unread);
    if (unread) setUnreadFiles(unread);
  }
  const [jobId, setJobId] = useState<number | null>(null);
  const [jobKind, setJobKind] = useState<JobKind | null>(null);
  const job = useJob(jobId);
  const jobError = useJobError();
  const running = jobId != null && (!job || JOB_ACTIVE.includes(job.status));
  // Le suivi s'affiche sous le bouton, en bas du panneau : au lancement il revient à l'écran.
  const progressRef = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  useEffect(() => {
    if (running) progressRef.current?.scrollIntoView({ block: "nearest", behavior: reduced ? "auto" : "smooth" });
  }, [running, reduced]);
  // Le résultat d'un dépôt et les erreurs s'affichent au même endroit, loin de la zone de dépôt : même retour à l'écran.
  const feedbackRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (uploadedMsg || error) feedbackRef.current?.scrollIntoView({ block: "nearest", behavior: reduced ? "auto" : "smooth" });
  }, [uploadedMsg, error, reduced]);
  // Cours préparé : la suite est proposée (examen, programme).
  const [prepared, setPrepared] = useState(false);
  // Même verdict que POST /api/prepare : le bouton est coupé avant le clic, raison à l'appui.
  const launch = useLaunchUsage("prepare");
  const { refresh: refreshUsage } = launch;
  // Relire le format est payant : son coût est dit AVANT le dépôt et sur le bouton, le débit après.
  const formatLaunch = useLaunchUsage("format");
  const { refresh: refreshFormatUsage } = formatLaunch;
  const formatCost = formatLaunch.usage?.costCredits ?? 0;
  // remaining null : aucune limite du jour ne compte cette détection (propriétaire, instance sans quota).
  const creditCost = formatCost > 0 ? t("creditCost", { count: formatCost }) : null;
  const dailyQuota = formatLaunch.usage && formatLaunch.usage.remaining !== null ? t("dailyGeneration") : null;
  const formatPrice = creditCost && dailyQuota ? t("costAndQuota", { cost: creditCost, quota: dailyQuota }) : creditCost ?? dailyQuota;
  const [formatOffer, setFormatOffer] = useState(false);
  const [formatCharged, setFormatCharged] = useState(0);
  useEffect(() => { if (!running) { refreshUsage(); refreshFormatUsage(); } }, [running, refreshUsage, refreshFormatUsage]);
  const notified = useRef(false);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- changer de cours réinitialise atomiquement ce panneau local
    setJobId(null);
    setJobKind(null);
    setError(null);
    setUploadedMsg(null);
    setPrepared(false);
    setFolderProgress(null);
    setFolderRefusals([]);
    setFormatOffer(false);
    setFormatCharged(0);
    setUnreadFiles([]);
    notified.current = false;
    // Une préparation, une lecture ou une détection lancée avant (page quittée, rechargement) : son suivi reprend ici.
    let alive = true;
    if (courseId) {
      void findActiveJob(courseId, ["prepare", "ingest", "format"]).then((j) => {
        if (!alive || !j) return;
        setJobId(j.id);
        setJobKind(j.type as JobKind);
      });
    }
    return () => { alive = false; };
  }, [courseId]);

  useEffect(() => {
    if (!job || JOB_ACTIVE.includes(job.status) || notified.current) return;
    notified.current = true;
    setJobId(null);
    // Un job de format n'a pas de rapport : la liste en cours reste affichée.
    const unread = ingestProblems(job.report, locale);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- la fin du job publie son rapport dans l'état du panneau
    if (job.report) setUnreadFiles(unread);
    const end = jobEnd(job.status);
    if (end === "failed") {
      setError(jobError(job.error) ?? t("jobFailed"));
    } else if (end === "canceled") {
      setUploadedMsg(t("jobCanceled"));
      onChanged();
    } else {
      const skipped = unread.length ? t("unreadSuffix", { count: unread.length }) : "";
      setPrepared(jobKind === "prepare");
      setUploadedMsg(
        (jobKind === "prepare"
          ? t("prepared")
          : jobKind === "ingest"
            ? t("folderIngested")
            : jobKind === "scan"
              ? t("scansRead")
            : t("formatDetected", { charged: formatCharged > 0 ? ` (${t("debited", { count: formatCharged })})` : "" })) + skipped
      );
      onChanged();
    }
    setJobKind(null);
  }, [job, jobKind, onChanged, formatCharged, t, locale, jobError]);

  /** Un fichier non lu ne compte nulle part : le retirer libère la place et allège la liste. */
  const removeUnread = async (item: IngestProblem) => {
    try {
      await apiDelete(`/api/sources?path=${encodeURIComponent(item.path)}&course=${encodeURIComponent(courseId)}`);
      setUnreadFiles((list) => list.filter((f) => f.path !== item.path));
    } catch (e) {
      setError(t("removeUnreadFailed", { name: item.name, error: (e as Error).message }));
    }
  };

  const startJob = (id: number, kind: JobKind) => {
    notified.current = false;
    if (kind !== "format") setUnreadFiles([]);
    setJobId(id);
    setJobKind(kind);
    notifyJobStarted();
  };

  const upload = async (files: FileList | File[]) => {
    // Cours pas encore résolu (liste des cours en vol) : un envoi partirait avec `course=` vide, que
    // le serveur lit comme le cours par défaut (refus « Cours inconnu », ou fichier rangé ailleurs).
    if (!courseId) return;
    if ([...files].some((file) => ARCHIVE_FILE.test(file.name))) {
      await importFolder(files);
      return;
    }
    // Un glisser-déposer ignore l'attribut accept : les fichiers écartés ici sont nommés, pas perdus.
    const allowed = dropKind === "past_exam" ? PAST_EXAM_FILES : OTHER_FILES;
    const list = [...files].filter((f) => allowed.test(f.name));
    const refusedHere = [...files].filter((f) => !allowed.test(f.name)).map((f) => ({ name: f.name, reason: t("unsupportedHere") }));
    setFolderRefusals(refusedHere);
    if (!list.length) {
      setError(dropKind === "past_exam" ? t("acceptedPastExams") : t("acceptedOthers"));
      return;
    }
    setError(null);
    setUploadedMsg(null);
    setPrepared(false);
    setUnreadFiles([]);
    setUploading(true);
    try {
      const fd = new FormData();
      for (const f of list) fd.append("file", f);
      if (dropKind !== "past_exam") {
        // Questions d'exemple / consignes : rangées à part, puis ingérées avec le reste du cours.
        const res = await fetch(`/api/sources/add?course=${encodeURIComponent(courseId)}&category=${dropKind}`, { method: "POST", body: fd });
        const d = await res.json().catch(() => null);
        if (!res.ok) throw new Error(d?.error ?? t("errorStatus", { status: res.status }));
        // « nom : raison » (français) ou "name: reason" (anglais), un par fichier refusé (cf. fileErrorText).
        const refusedThere = ((d.skipped ?? []) as string[]).map((line) => {
          const at = line.indexOf(": ");
          return at > 0 ? { name: line.slice(0, at).trimEnd(), reason: line.slice(at + 2) } : { name: line, reason: t("refused") };
        });
        setFolderRefusals([...refusedHere, ...refusedThere]);
        setUploadedMsg(t("filesAdded", { count: d.files, refused: refusedThere.length ? t("refusedSuffix", { count: refusedThere.length }) : "" }));
        startJob(d.jobId, "ingest");
        return;
      }
      const res = await fetch(`/api/refs/upload?course=${encodeURIComponent(courseId)}`, { method: "POST", body: fd });
      const d = await res.json().catch(() => null);
      const refusedThere = ((d?.skipped ?? []) as { file: string; reason: string }[]).map((s) => ({ name: s.file, reason: s.reason }));
      setFolderRefusals([...refusedHere, ...refusedThere]);
      if (!res.ok) throw new Error(d?.error ?? t("errorStatus", { status: res.status }));
      const refusedSuffix = refusedThere.length ? t("skippedSuffix", { count: refusedThere.length }) : "";
      if (typeof d.jobId === "number") {
        // Annale scannée : le job d'ingestion la lit par OCR, son rapport dira ce qui reste illisible.
        startJob(d.jobId, "scan");
        setUploadedMsg(t("filesIngestedOcr", { count: d.files.length, refused: refusedSuffix }));
        onChanged();
        if (d.formatPending) setFormatOffer(true);
        return;
      }
      const unread = (d.unread ?? []) as IngestProblem[];
      setUnreadFiles(unread);
      setUploadedMsg(t("filesIngested", {
        count: d.files.length,
        refused: refusedSuffix,
        unread: unread.length ? t("unreadListSuffix", { count: unread.length }) : "",
      }));
      onChanged();
      if (d.formatPending) setFormatOffer(true);
    } catch (e) {
      setError((e as Error).message || t("uploadFailed"));
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  /**
   * Import d'un DOSSIER choisi dans le navigateur : on envoie les fichiers ET leur
   * chemin relatif — c'est lui qui permet au serveur de distinguer une annale d'un
   * support de cours. Les fichiers non exploitables sont filtrés ici pour ne pas
   * téléverser inutilement (le serveur refiltre de toute façon).
   */
  const importFolder = async (files: FileList | File[]) => {
    if (!courseId) return; // même garde que upload()
    setError(null);
    setUploadedMsg(null);
    setPrepared(false);
    setUploading(true);
    setFolderProgress(null);
    try {
      const selection = await prepareCourseImport(files);
      setFolderRefusals(selection.rejected);
      if (!selection.accepted.length) {
        throw { status: 400, message: t("noUsableFile") } as ApiError;
      }
      setFolderProgress({ done: 0, total: selection.accepted.length });
      const refused = [...selection.rejected];
      let saved = 0;
      let duplicates = 0;
      for (const [index, entry] of selection.accepted.entries()) {
        let failure = "";
        for (let attempt = 1; attempt <= 3; attempt++) {
          try {
            const fd = new FormData();
            fd.append("file", entry.file);
            fd.append("relpath", entry.relativePath);
            const res = await fetch(`/api/sources/import?course=${encodeURIComponent(courseId)}`, { method: "POST", body: fd });
            const data = await res.json().catch(() => null);
            if (!res.ok) {
              failure = data?.error ?? (res.status === 413 ? t("tooLarge") : t("lowerErrorStatus", { status: res.status }));
              if (res.status < 500) break;
              continue;
            }
            if (data?.duplicate) duplicates++;
            else saved++;
            failure = "";
            break;
          } catch {
            failure = t("connectionInterrupted");
          }
        }
        if (failure) refused.push({ name: entry.relativePath, reason: failure });
        setFolderProgress({ done: index + 1, total: selection.accepted.length });
      }
      setFolderRefusals(refused);
      if (!saved && !duplicates) throw { status: 400, message: t("noImportedFile") } as ApiError;
      const res = await fetch(`/api/sources/import?course=${encodeURIComponent(courseId)}&action=finish`, { method: "POST" });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw { status: res.status, message: data?.error ?? t("errorStatus", { status: res.status }) } as ApiError;
      const already = duplicates ? t("duplicateSuffix", { count: duplicates }) : "";
      setUploadedMsg(t("filesUploaded", { count: saved, duplicates: already, refused: refused.length ? t("refusedSuffix", { count: refused.length }) : "" }));
      startJob(data.jobId, "ingest");
    } catch (e) {
      setError((e as ApiError).message || t("folderImportFailed"));
    } finally {
      setUploading(false);
      if (folderRef.current) folderRef.current.value = "";
    }
  };

  /** Relire le format sur les annales déposées : lancé ici, jamais par le dépôt lui-même. */
  const detectFormat = async () => {
    if (running) return;
    setError(null);
    setPaywall(null);
    setUploadedMsg(null);
    setPrepared(false);
    try {
      const res = await fetch(`/api/refs/format?course=${encodeURIComponent(courseId)}`, { method: "POST" });
      const d = await res.json().catch(() => null);
      if (!res.ok) throw apiErrorFromBody(res.status, t("errorStatus", { status: res.status }), d);
      setFormatOffer(false);
      const charged = Number(d.chargedCredits) || 0;
      setFormatCharged(charged);
      setUploadedMsg(t("formatStarted", { charged: charged > 0 ? t("debitedSuffix", { debited: t("debited", { count: charged }) }) : "" }));
      if (d.jobId) startJob(d.jobId, "format");
    } catch (e) {
      const err = e as ApiError;
      setPaywall(err.shortfall ? { code: err.code, shortfall: err.shortfall, launch: "format" } : null);
      if (err.shortfall) formatLaunch.refresh();
      else setError(err.message || t("formatStartFailed"));
    }
  };

  // L'indicateur du bouton refusé est-il affiché et bloque-t-il déjà ? Alors il porte l'encart : un seul à la fois.
  const paywallShownByIndicator = !running && (paywall?.launch === "format" ? formatOffer && !formatLaunch.allowed : !launch.allowed);

  const prepare = async () => {
    if (running) return;
    setError(null);
    setPaywall(null);
    setUploadedMsg(null);
    setPrepared(false);
    try {
      const res = await fetch(`/api/prepare?course=${encodeURIComponent(courseId)}`, { method: "POST" });
      const d = await res.json().catch(() => null);
      if (!res.ok) throw apiErrorFromBody(res.status, t("errorStatus", { status: res.status }), d);
      startJob(d.jobId, "prepare");
    } catch (e) {
      const err = e as ApiError;
      setPaywall(err.shortfall ? { code: err.code, shortfall: err.shortfall, launch: "prepare" } : null);
      if (err.shortfall) launch.refresh();
      else setError(err.message || t("prepareFailed"));
    }
  };

  const formats = dropKind === "past_exam" ? PAST_EXAM_FORMATS : OTHER_FORMATS;

  return (
    <section className="flex min-w-0 flex-col gap-5">
      <h2 id="sources-import" className="text-[0.875rem] font-semibold leading-[1.3] text-ink-1">{t("title")}</h2>

      {/* En puces : trois libellés longs passent à la ligne proprement dans un panneau étroit. */}
      <Segmented
        variant="chips"
        size="sm"
        label={t("fileKind")}
        options={dropKinds}
        value={dropKind}
        onChange={setDropKind}
      />

      {/* Dépôt de fichiers : glisser un examen, un cours, un PDF. Le libellé entoure le champ (clic et clavier). */}
      <label
        onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => { e.preventDefault(); setDragOver(false); upload(e.dataTransfer.files); }}
        aria-disabled={!courseId || undefined}
        className={cn(
          "flex cursor-pointer flex-col items-center gap-3 rounded-sm border border-dashed px-4 py-7 text-center transition-colors duration-quick",
          "has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent-hi",
          !courseId && "cursor-wait opacity-60",
          dragOver
            ? "border-accent-hi bg-[color-mix(in_oklch,var(--color-accent)_12%,transparent)]"
            : "border-line-strong bg-wash hover:border-ink-3"
        )}
      >
        <input
          ref={fileRef}
          type="file"
          multiple
          accept={ACCEPT}
          className="sr-only"
          disabled={!courseId}
          onChange={(e) => e.target.files && upload(e.target.files)}
        />
        <UploadCloud className={cn("size-5", dragOver ? "text-accent-hi" : "text-ink-3")} strokeWidth={1.75} aria-hidden="true" />
        <div>
          <p className="text-[0.875rem] font-semibold leading-[1.4] text-ink-1">
            {uploading
              ? t("uploading")
              : !courseId
                ? t("loadingCourse")
                : dropKind === "past_exam"
                ? t("dropPastExam")
                : dropKind === "sample_questions"
                  ? t("dropSampleQuestions")
                  : t("dropInstructions")}
          </p>
          <p className="mt-0.5 text-[0.8125rem] text-ink-3">{t("browse")}</p>
          {dropKind === "past_exam" && (
            <p data-testid="annale-cost" className="mt-2 text-[0.8125rem] leading-normal text-ink-3">
              {formatPrice
                ? t("freeDepositWithCost", { price: formatPrice })
                : t("freeDeposit")}
            </p>
          )}
        </div>
        <ul className="flex flex-wrap justify-center gap-x-2 gap-y-1 font-data text-[0.8rem] text-ink-3">
          {formats.map((f) => <li key={f}>{f}</li>)}
        </ul>
      </label>

      {/* Compte gratuit : le fichier ne reste pas sur le serveur (lib/originals) */}
      {originals?.home === "local" && <LocalImportNote transitHours={originals.transitHours} />}

      {/* OU un dossier complet, choisi dans le navigateur */}
      <div className="flex flex-col gap-2.5">
        <div className="flex items-center gap-3 text-xs text-ink-3">
          <span className="h-px flex-1 bg-line" aria-hidden="true" />
          {t("orFolder")}
          <span className="h-px flex-1 bg-line" aria-hidden="true" />
        </div>
        <input
          ref={folderRef}
          type="file"
          multiple
          accept={ACCEPT_FOLDER_ATTRIBUTE}
          // Sélection d'un dossier entier : attribut non standard mais supporté par
          // tous les navigateurs de bureau ; React exige la casse DOM exacte.
          {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
          aria-label={t("folderLabel")}
          tabIndex={-1}
          className="sr-only"
          onChange={(e) => e.target.files && importFolder(e.target.files)}
        />
        <Button
          variant="secondary"
          className="w-full"
          onClick={() => folderRef.current?.click()}
          disabled={uploading || running || !courseId}
        >
          <FolderInput className="size-4" strokeWidth={1.75} aria-hidden="true" />
          {t("chooseFolder")}
        </Button>
        {uploading && folderProgress && (
          <div className="flex flex-col gap-1.5">
            <p className="text-[0.8125rem] font-medium text-ink-2" aria-live="polite">
              {t("sendingFiles", { done: folderProgress.done, total: folderProgress.total })}
            </p>
            <ProgressBar thin value={folderProgress.total > 0 ? folderProgress.done / folderProgress.total : 0} />
          </div>
        )}
        <p className="text-[0.8125rem] leading-relaxed text-ink-3">
          {t("folderHint")}
        </p>
      </div>

      {/* Relire le format sur les annales qu'on vient de déposer (payant, à la demande) */}
      {formatOffer && !running && (
        <div className="rounded-sm border border-line px-3.5 py-3">
          <p className="text-[0.8125rem] leading-relaxed text-ink-2">
            {t("formatOffer")}
          </p>
          <Button variant="secondary" size="md" onClick={detectFormat} disabled={!formatLaunch.allowed} className="mt-2.5 w-full">
            {formatCost > 0 ? t("detectFormatWithCost", { cost: t("creditCost", { count: formatCost }) }) : t("detectFormat")}
          </Button>
          <UsageLine usage={formatLaunch.usage} now={formatLaunch.now} className="mt-2" showCost={false} />
        </div>
      )}

      {/* Préparer le cours (pipeline complet) : la seule action pleine de l'écran */}
      <div className="border-t border-line pt-5">
        <Button variant="primary" onClick={prepare} loading={running && jobKind === "prepare"} disabled={(running && jobKind !== "prepare") || (!running && !launch.allowed)} className="w-full">
          {!(running && jobKind === "prepare") && <Sparkles className="size-4" strokeWidth={1.75} aria-hidden="true" />}
          {t("prepare")}
        </Button>
        {!running && <UsageLine usage={launch.usage} now={launch.now} className="mt-2" />}
        <p className="mt-2.5 text-[0.8125rem] leading-relaxed text-ink-3">
          {t("prepareHint")}
        </p>
      </div>

      {/* progression de job (format / ingest / prepare) */}
      {/* Refus au clic (solde changé dans un autre onglet) ; une fois relu, l'indicateur du bouton porte le même encart. */}
      {paywall && !paywallShownByIndicator && <PaywallNotice shortfall={paywall.shortfall} code={paywall.code} />}
      {running && (
        <div ref={progressRef} className="scroll-mb-6">
          <GenerationProgress
            job={job && { ...job, currentStep: asText(job.currentStep) ?? (jobKind === "prepare" ? t("preparing") : jobKind === "ingest" || jobKind === "scan" ? t("ingesting") : t("detecting")) }}
            // Seule la préparation est payante et longue : l'annuler rend les crédits selon l'avancement.
            cancelable={jobKind === "prepare"}
            meanwhile={false}
          />
        </div>
      )}

      <div ref={feedbackRef} className="flex scroll-mb-6 flex-col gap-3 empty:hidden">
        {uploadedMsg && <StatusLine>{uploadedMsg}</StatusLine>}
        {prepared && uploadedMsg && (
          <div className="flex flex-wrap gap-2">
            <Button href={withCourse("/examens", courseId)} size="sm">{t("preparedExam")}</Button>
            <Button href={withCourse("/programme", courseId)} size="sm">{t("preparedProgram")}</Button>
          </div>
        )}
        {error && <StatusLine tone="error">{error}</StatusLine>}
      </div>
      {folderRefusals.length > 0 && <RefusedFiles items={folderRefusals} />}
      {unreadFiles.length > 0 && <UnreadFiles items={unreadFiles} onRemove={removeUnread} />}
    </section>
  );
}

// Nom d'un fichier dans une liste de refus : une donnée, jamais rognée.
const FILE_NAME = "font-data text-[0.8rem] text-ink-2 [overflow-wrap:anywhere]";

/** Fichiers du dossier écartés avant l'envoi (trop gros, format non lu), chacun avec sa raison. */
export function RefusedFiles({ items }: { items: FolderImportRefusal[] }) {
  const t = useTranslations("import");
  return (
    <div className="text-[0.8125rem] leading-normal text-ink-3">
      <p className="font-semibold text-ink-1">{t("notImported")}</p>
      <ul className="mt-2 border-y border-line">
        {items.map((item, index) => (
          <li key={`${item.name}-${index}`} className="border-t border-line py-2 first:border-t-0">
            {t.rich("refusedItem", { name: (chunks) => <span className={FILE_NAME}>{chunks}</span>, reason: item.reason, fileName: item.name })}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Fichiers envoyés mais illisibles (scan sans texte, PDF protégé) : on dit pourquoi, et on peut les retirer. */
export function UnreadFiles({ items, onRemove }: { items: IngestProblem[]; onRemove: (item: IngestProblem) => void }) {
  const t = useTranslations("import");
  return (
    <div role="status" className="text-[0.8125rem] leading-normal text-ink-3">
      <p className="font-semibold text-ink-1">{t("unread")}</p>
      <p className="mt-0.5">{t("unreadHint")}</p>
      <ul className="mt-2 border-y border-line">
        {items.map((item) => (
          <li key={item.path} className="flex flex-col items-start border-t border-line pt-2 first:border-t-0">
            <p>{t.rich("refusedItem", { name: (chunks) => <span className={FILE_NAME}>{chunks}</span>, fileName: item.name, reason: item.message })}</p>
            <button
              type="button"
              onClick={() => onRemove(item)}
              className="inline-flex h-8 items-center font-medium text-ink-2 underline underline-offset-2 transition-colors duration-quick hover:text-ink-1 pointer-coarse:h-11"
            >
              {t("removeFromCourse")}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
