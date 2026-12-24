"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { ArrowUpRight, Check, Ellipsis, FileCode2, FileText, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { StatusLine } from "@/components/ui/Notice";
import { Field, Input } from "@/components/ui/primitives";
import { Segmented } from "@/components/ui/Segmented";
import { apiPost, useCourse, useJob } from "@/lib/ux/api";
import { useShowJob } from "@/components/generation/useShowJob";
import { corpusLabel, extOf, type SourcesResp, type SourceExam } from "@/lib/ux/sources";
import { cn } from "@/lib/ux/cn";
import { examKind } from "@/lib/exam-names";
import { readableName } from "@/lib/ux/file-name";
import { apiDelete } from "@/lib/ux/write";
import { OnComputerBadge } from "@/components/sources/OriginalsNotes";
import { useTranslations } from "use-intl/react";

const ANNALE_TYPES = new Set(["final", "midterm"]);
/** Valeur de la facette par défaut (les annales regroupent plusieurs types de source). */
const ANNALES = "__annales__";
// ordre d'affichage préféré des facettes non-annales
const FACET_ORDER = ["course_pdf", "lecture", "serie", "exercise", "cheatsheet", "review", "note", "code", "lab", "doc"];
const JOB_RUNNING = new Set(["queued", "running", "verifying", "compiling"]);

type ExamKind = "final" | "midterm";
/** Fichier en cours de reclassement : son chemin, son titre, et ce que le formulaire propose. */
type Classifying = { path: string; title: string; kind: ExamKind; year: number | null; edit: boolean };

/**
 * Suivi d'un reclassement : le message annoncé et le job d'ingestion qui réindexe le corpus. Tenu
 * par la page, pas par la liste : le rechargement de la liste la démonte le temps de la requête.
 */
export type Reindex = { notice: string | null; running: boolean; start: (notice: string, jobId: number | null) => void };

export function useReindex(refetch: () => void): Reindex {
  const t = useTranslations("fileManager");
  const [notice, setNotice] = useState<string | null>(null);
  const [jobId, setJobId] = useState<number | null>(null);
  const job = useJob(jobId);
  // Le reclassement est suivi ici : la pastille ne le répète pas, sa fin n'est pas notifiée en double.
  useShowJob(jobId, !job || JOB_RUNNING.has(job.status));

  // Fin du job : la liste se recharge depuis le corpus refait.
  useEffect(() => {
    if (!job || JOB_RUNNING.has(job.status)) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- la fin du job (état externe) ferme le suivi
    setJobId(null);
    setNotice(job.status === "done" ? t("classifyDone") : null);
    refetch();
  }, [job, refetch, t]);

  const start = useCallback((msg: string, id: number | null) => {
    setNotice(msg);
    setJobId(id);
    if (id == null) refetch();
  }, [refetch]);
  return { notice, running: jobId != null, start };
}

/** Type et année d'une annale devinés du titre, à corriger par l'étudiant. */
function guessExam(title: string): { kind: ExamKind; year: number | null } {
  const year = title.match(/\b(19|20)\d{2}\b/)?.[0];
  return { kind: examKind(title) ?? "final", year: year ? Number(year) : null };
}

// Action d'une ligne : la taille « sm » des boutons du kit (32 px à la souris, 44 px au doigt),
// en discret. Bouton natif : la ligne lui rend le focus à la fermeture du formulaire.
const ROW_ACTION =
  "inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-xs px-2 text-[0.8125rem] font-medium text-ink-2 " +
  "transition-[scale,background-color,color] duration-quick ease-out hover:bg-card hover:text-ink-1 " +
  "active:scale-[0.97] motion-reduce:active:scale-100 disabled:pointer-events-none disabled:opacity-50 pointer-coarse:h-11 pointer-coarse:min-w-11 pointer-coarse:justify-center";
// Les actions passent sous le nom tant que le tableau est étroit (téléphone, colonne serrée) :
// elles s'alignent alors sur le texte du nom, pas sur son icône.
const ROW = "flex flex-col gap-x-6 gap-y-1.5 @2xl:flex-row @2xl:items-center";
const ROW_ACTION_GROUP = "flex shrink-0 flex-wrap items-center gap-1 pl-[1.125rem] @2xl:justify-end @2xl:pl-0";
// Choix actif d'un filtre ou d'un type : la teinte bleue des puces de `Segmented`.
const CHOSEN =
  "border-[color-mix(in_oklch,var(--color-accent-hi)_55%,transparent)] bg-[color-mix(in_oklch,var(--color-accent)_14%,transparent)] text-ink-1";

/**
 * Corpus RÉEL du cours. Les FACETTES sont cliquables (RUN v2) : « Annales » (défaut, avec cases
 * « Référence ») + un chip par type de corpus (Cours / Séries / Exercices / Cheat sheets…) qui
 * FILTRE la liste et permet d'OUVRIR chaque item via le deep-link « voir ». Le format des blancs
 * se cale sur les annales cochées. Bascule « Référence » optimiste → aucun saut de ligne.
 */
export function FileManager({ data, onChanged, reindex }: { data: SourcesResp; onChanged: () => void; reindex: Reindex }) {
  const t = useTranslations("fileManager");
  const tImport = useTranslations("import");
  // Consignes et questions d'exemple n'ont pas de libellé de corpus : celui de leur dépôt, pas l'identifiant brut.
  const facetLabel = (type: string) =>
    type === "exam_info" ? tImport("examInstructions") : type === "sample_questions" ? tImport("sampleQuestions") : corpusLabel(type, t);
  const { courseId } = useCourse();
  const [facet, setFacet] = useState<string | null>(null); // null = Annales (défaut)
  const [pending, setPending] = useState<Record<string, boolean>>({}); // path → isReference optimiste
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [removeError, setRemoveError] = useState<string | null>(null);
  // Reclassement (annale ↔ support) : formulaire ouvert et erreur ; le suivi du job est dans `reindex`.
  const [classifying, setClassifying] = useState<Classifying | null>(null);
  const [classifyError, setClassifyError] = useState<string | null>(null);
  const triggers = useRef(new Map<string, HTMLButtonElement | null>());
  const reindexing = reindex.running;
  // Téléphone : « Modifier » et « Classer comme support » se déplient sous la ligne (bouton ⋯).
  const [moreOpen, setMoreOpen] = useState<Set<string>>(new Set());
  const toggleMore = (path: string) =>
    setMoreOpen((s) => { const n = new Set(s); if (n.has(path)) n.delete(path); else n.add(path); return n; });
  const moreId = useId();

  // données fraîches (après un vrai refetch, ex. upload/suppression) → on efface les surcharges.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- une réponse fraîche invalide les surcharges optimistes
    setPending({});
  }, [data]);

  const isRef = (f: SourceExam) => pending[f.path] ?? f.isReference;
  const setBusyFor = (path: string, on: boolean) =>
    setBusy((s) => { const n = new Set(s); if (on) n.add(path); else n.delete(path); return n; });

  // Originaux restés sur l'ordinateur d'un compte gratuit (lib/originals) : Cortex n'a que leur index.
  const onComputer = useMemo(() => new Set(data.originals?.onComputer ?? []), [data.originals]);
  const hrefByPath = useMemo(() => {
    const m = new Map<string, string | null>();
    for (const s of data.sources ?? []) m.set(s.path, s.href);
    return m;
  }, [data.sources]);

  const toggleRef = async (f: SourceExam) => {
    const next = !isRef(f);
    setPending((p) => ({ ...p, [f.path]: next }));
    setBusyFor(f.path, true);
    try {
      // On NE refetch PAS : l'état optimiste fait foi côté UI, le POST persiste côté serveur.
      // → la liste ne se remonte plus, la ligne ne saute plus (fix jank).
      await apiPost("/api/sources", courseId, { path: f.path, reference: next }, (status) => String(status)); // message jamais affiché : rollback seul
    } catch {
      setPending((p) => ({ ...p, [f.path]: !next })); // rollback
    } finally {
      setBusyFor(f.path, false);
    }
  };

  const remove = async (f: SourceExam) => {
    if (!window.confirm(t("removeConfirm", { title: f.title }))) return;
    setBusyFor(f.path, true);
    setRemoveError(null);
    try {
      await apiDelete(`/api/sources?path=${encodeURIComponent(f.path)}&course=${encodeURIComponent(courseId)}`);
      onChanged();
    } catch (e) {
      setRemoveError((e as Error).message);
    } finally {
      setBusyFor(f.path, false);
    }
  };

  const closeForm = (path: string) => {
    setClassifying(null);
    // Le focus revient au bouton qui a ouvert le formulaire (WCAG 2.4.3).
    requestAnimationFrame(() => triggers.current.get(path)?.focus());
  };

  const classify = async (path: string, title: string, body: { as: "support" } | { as: "exam"; kind: ExamKind; year: number | null }) => {
    setBusyFor(path, true);
    setClassifyError(null);
    try {
      const r = await apiPost<{ jobId: number | null }>("/api/sources/classify", courseId, { path, ...body }, (status) => String(status));
      setClassifying(null);
      reindex.start(t(body.as === "exam" ? "classifiedExam" : "classifiedSupport", { title }), r.jobId);
    } catch (e) {
      setClassifyError(t("classifyFailed", { error: (e as Error).message }));
    } finally {
      setBusyFor(path, false);
    }
  };

  const openForm = (c: Classifying) => {
    setClassifyError(null);
    setClassifying(c);
  };
  const triggerRef = (path: string) => (el: HTMLButtonElement | null) => { triggers.current.set(path, el); };
  /** Le formulaire de type et d'année, sous le fichier dont il est ouvert. */
  const formFor = (path: string, title: string) => classifying?.path === path && (
    <ClassifyForm
      initial={classifying}
      busy={busy.has(path)}
      onCancel={() => closeForm(path)}
      onSubmit={(kind, year) => classify(path, title, { as: "exam", kind, year })}
    />
  );

  // Facettes : « Annales » + types de corpus non-annales présents (dans l'ordre préféré).
  const nonAnnaleTypes = (data.corpus ?? [])
    .filter((c) => !ANNALE_TYPES.has(c.type))
    .sort((a, b) => (FACET_ORDER.indexOf(a.type) + 1 || 99) - (FACET_ORDER.indexOf(b.type) + 1 || 99));
  const annaleCount = data.exams.length;
  // Compteur global en FICHIERS (« extraits » ne parlait pas aux étudiants : série 3).
  const totalFiles = data.corpus.reduce((a, c) => a + c.sources, 0);
  const refCount = data.exams.filter((e) => isRef(e)).length;

  const browseRows = facet ? (data.sources ?? []).filter((s) => s.type === facet) : [];

  return (
    <section className="@container flex min-w-0 flex-col gap-4">
      {classifyError && <StatusLine tone="error">{classifyError}</StatusLine>}
      {removeError && <StatusLine tone="error">{t("removeFailed", { error: removeError })}</StatusLine>}
      {/* résumé + FACETTES cliquables */}
      <div className="flex flex-col gap-3">
        <h2 className="text-[0.875rem] font-semibold leading-[1.3] text-ink-1">{t("fileCount", { count: totalFiles })}</h2>
        <Segmented
          variant="chips"
          size="sm"
          label={t("fileTypes")}
          options={[
            { value: ANNALES, label: t("pastExams"), count: annaleCount },
            ...nonAnnaleTypes.map((c) => ({ value: c.type, label: facetLabel(c.type), count: c.sources })),
          ]}
          value={facet ?? ANNALES}
          onChange={(v) => setFacet(v === ANNALES ? null : v)}
        />
      </div>

      {facet === null ? (
        <div>
          {/* en-tête du tableau (quand il a la place de ses colonnes) */}
          <div className="hidden items-center justify-between gap-6 pb-2 text-xs text-ink-3 @2xl:flex">
            <span>{t("pastExam")}</span>
            <span>{t("viewReference")}</span>
          </div>

          <ul className="border-y border-line">
            {data.exams.map((f, i) => {
              const isBusy = busy.has(f.path);
              const href = hrefByPath.get(f.path) ?? null;
              return (
                <li key={f.path} className="border-t border-line py-3 first:border-t-0">
                  <div className={ROW}>
                    <FileName
                      path={f.path}
                      title={f.title}
                      year={f.year}
                      onComputer={onComputer.has(f.path)}
                      textOnly={hrefByPath.has(f.path) && !href && !onComputer.has(f.path)}
                    />
                    {/* Voir + Référence, puis les reclassements ; emplacement RÉSERVÉ pour la poubelle → aucun
                        décalage. Au téléphone, les reclassements se déplient sous la ligne (⋯), dans l'ordre
                        du clavier : le bouton qui les ouvre les précède. */}
                    <div className={ROW_ACTION_GROUP}>
                      {href && <SeeLink href={href} label={f.title} />}
                      <RefCheckbox checked={isRef(f)} busy={isBusy} onToggle={() => toggleRef(f)} label={f.title} />
                      <button
                        type="button"
                        onClick={() => toggleMore(f.path)}
                        aria-label={t("moreActionsFor", { title: f.title })}
                        aria-expanded={moreOpen.has(f.path)}
                        aria-controls={`${moreId}-${i}`}
                        className={cn(ROW_ACTION, "w-11 justify-center px-0 sm:hidden", moreOpen.has(f.path) && "border-line-strong bg-card text-ink-1")}
                      >
                        <Ellipsis className="size-5" strokeWidth={1.75} aria-hidden="true" />
                      </button>
                      <div id={`${moreId}-${i}`} className={cn("flex basis-full flex-wrap gap-2 sm:contents", !moreOpen.has(f.path) && "max-sm:hidden")}>
                        <button
                          type="button"
                          ref={triggerRef(f.path)}
                          onClick={() => openForm({ path: f.path, title: f.title, kind: f.kind === "midterm" ? "midterm" : "final", year: f.year, edit: true })}
                          disabled={isBusy || reindexing}
                          aria-label={t("editExamLabelFor", { title: f.title })}
                          aria-expanded={classifying?.path === f.path}
                          className={ROW_ACTION}
                        >
                          {t("editExamLabel")}
                        </button>
                        <button
                          type="button"
                          onClick={() => classify(f.path, f.title, { as: "support" })}
                          disabled={isBusy || reindexing}
                          aria-label={t("classifyAsSupportFor", { title: f.title })}
                          className={ROW_ACTION}
                        >
                          {t("classifyAsSupport")}
                        </button>
                      </div>
                      {f.uploaded ? (
                        <button
                          type="button"
                          onClick={() => remove(f)}
                          disabled={isBusy}
                          aria-label={t("remove", { title: f.title })}
                          className={cn(ROW_ACTION, "w-8 justify-center px-0 text-ink-3 hover:text-danger-hi pointer-coarse:w-11")}
                        >
                          <Trash2 className="size-4" strokeWidth={1.75} aria-hidden="true" />
                        </button>
                      ) : (
                        <span className="size-8 shrink-0 pointer-coarse:size-11" aria-hidden="true" />
                      )}
                    </div>
                  </div>
                  {formFor(f.path, f.title)}
                </li>
              );
            })}
          </ul>

          <p className="pt-2.5 text-[0.8125rem] leading-normal text-ink-3">
            {t("referenceCount", { count: refCount })}
          </p>
        </div>
      ) : browseRows.length === 0 ? (
        <p className="border-y border-line py-8 text-center text-[0.875rem] text-ink-3">{t("empty")}</p>
      ) : (
        // Vue « browse » d'un type de corpus : chaque item ouvrable via « Voir ».
        <ul className="border-y border-line">
          {browseRows.map((s) => {
            const isBusy = busy.has(s.path);
            return (
              <li key={s.path} className="border-t border-line py-3 first:border-t-0">
                <div className={ROW}>
                  <FileName
                    path={s.path}
                    title={s.title}
                    year={s.year}
                    onComputer={onComputer.has(s.path)}
                    textOnly={!s.href && !onComputer.has(s.path)}
                  />
                  <div className={ROW_ACTION_GROUP}>
                    {s.href && <SeeLink href={s.href} label={s.title} />}
                    <button
                      type="button"
                      ref={triggerRef(s.path)}
                      onClick={() => openForm({ path: s.path, title: s.title, ...guessExam(s.title), edit: false })}
                      disabled={isBusy || reindexing}
                      aria-label={t("classifyAsExamFor", { title: s.title })}
                      aria-expanded={classifying?.path === s.path}
                      className={ROW_ACTION}
                    >
                      {t("classifyAsExam")}
                    </button>
                  </div>
                </div>
                {formFor(s.path, s.title)}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/**
 * Le nom d'un fichier du corpus, dit lisiblement (lib/ux/file-name : sans code du cours ni tirets
 * bas) ; le nom exact reste en `title`. Il n'est jamais rogné : sans ça, « Final Exam 2024-202… »
 * ne se distinguait plus de son corrigé (e2e « états sans issue »). Année et extension sont des données.
 */
function FileName({ path, title, year, onComputer, textOnly }: {
  path: string; title: string; year: number | null; onComputer: boolean; textOnly: boolean;
}) {
  const ext = extOf(path);
  const Icon = ext === "HTML" || ext === "HTM" ? FileCode2 : FileText;
  const { course } = useCourse();
  const name = readableName(title, { courseCode: course?.code, year });
  return (
    <div className="flex min-w-0 flex-1 gap-2.5">
      <Icon className="mt-[0.1875rem] size-4 shrink-0 text-ink-3" strokeWidth={1.75} aria-hidden="true" />
      <div className="min-w-0">
        <p className="text-[0.875rem] font-medium leading-[1.4] text-ink-1 [overflow-wrap:anywhere]" title={title}>
          {name}
          {year ? <span className="ml-2 font-data text-[0.8125rem] font-normal text-ink-3">{year}</span> : null}
        </p>
        <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-ink-3">
          <span className="font-data text-[0.8rem]">{ext}</span>
          {onComputer && <OnComputerBadge />}
          {textOnly && <TextOnlyBadge />}
        </p>
      </div>
    </div>
  );
}

/** Lien « voir » : ouvre la source (cours / série / exercice / annale) à sa page. */
function SeeLink({ href, label }: { href: string; label: string }) {
  const t = useTranslations("fileManager");
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" aria-label={t("viewNewTab", { title: label })} className={ROW_ACTION}>
      {t("view")}
      <ArrowUpRight className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
    </a>
  );
}

/** Source indexée sans fichier d'origine (cours migré) : pas de « Voir », on dit pourquoi. */
function TextOnlyBadge() {
  const t = useTranslations("fileManager");
  return (
    <span title={t("textOnlyTitle")} className="inline-flex">
      <Badge size="xs">{t("textOnly")}</Badge>
    </span>
  );
}

/** Case à cocher accessible « annale de référence » : cochée, elle est en bleu (elle fixe le format). */
function RefCheckbox({ checked, busy, onToggle, label }: { checked: boolean; busy: boolean; onToggle: () => void; label: string }) {
  const t = useTranslations("fileManager");
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={t("useAsReference", { title: label })}
      disabled={busy}
      onClick={onToggle}
      className={cn(ROW_ACTION, "gap-2", checked ? "text-accent-hi hover:text-accent-hi" : "text-ink-3")}
    >
      <span
        aria-hidden="true"
        className={cn(
          "grid size-4 place-items-center rounded-xs border transition-colors duration-quick",
          checked ? "border-accent bg-accent text-white" : "border-line-strong"
        )}
      >
        {checked && <Check className="size-3" strokeWidth={3} />}
      </span>
      {t("reference")}
    </button>
  );
}

/**
 * Type d'épreuve et année d'une annale, en ligne sous le fichier. Le focus entre sur le type
 * choisi à l'ouverture ; Échap ou « Annuler » ferme et rend le focus au bouton d'origine.
 */
export function ClassifyForm({ initial, busy, onCancel, onSubmit }: {
  initial: Classifying;
  busy: boolean;
  onCancel: () => void;
  onSubmit: (kind: ExamKind, year: number | null) => void;
}) {
  const t = useTranslations("fileManager");
  const id = useId();
  const [kind, setKind] = useState<ExamKind>(initial.kind);
  const [year, setYear] = useState(initial.year != null ? String(initial.year) : "");
  const first = useRef<HTMLInputElement>(null);
  const maxYear = new Date().getFullYear() + 1;

  useEffect(() => { first.current?.focus(); }, []);

  return (
    <form
      className="mt-3 flex flex-wrap items-end gap-x-5 gap-y-3 rounded-sm border border-line bg-wash px-3 py-3"
      aria-label={t(initial.edit ? "editExamLabelFor" : "classifyAsExamFor", { title: initial.title })}
      onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); onCancel(); } }}
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(kind, year.trim() ? Number(year) : null);
      }}
    >
      <fieldset className="min-w-0">
        <legend className="mb-1.5 text-[0.8125rem] font-medium text-ink-1">{t("examKind")}</legend>
        <div className="flex flex-wrap gap-1.5">
          {(["final", "midterm"] as const).map((k) => (
            <label
              key={k}
              className={cn(
                "inline-flex h-10 cursor-pointer items-center gap-2 rounded-xs border px-3 text-[0.8125rem] font-medium transition-colors duration-quick pointer-coarse:h-11",
                "has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent-hi",
                kind === k ? CHOSEN : "border-line-strong text-ink-2 hover:text-ink-1",
              )}
            >
              <input
                ref={kind === k ? first : undefined}
                type="radio"
                name={`${id}-kind`}
                value={k}
                checked={kind === k}
                onChange={() => setKind(k)}
                className="size-4 accent-[var(--color-accent)] focus-visible:outline-none"
              />
              {t(k === "final" ? "kindFinal" : "kindMidterm")}
            </label>
          ))}
        </div>
      </fieldset>
      <Field label={`${t("examYear")} (${t("examYearHint")})`}>
        {(control) => (
          <Input
            {...control}
            type="number"
            inputMode="numeric"
            min={1950}
            max={maxYear}
            step={1}
            value={year}
            onChange={(e) => setYear(e.target.value)}
            className="w-28 font-data"
          />
        )}
      </Field>
      <div className="ml-auto flex items-center gap-2">
        <Button type="button" variant="ghost" size="sm" className="h-10" onClick={onCancel}>
          {t("cancel")}
        </Button>
        <Button type="submit" variant="secondary" size="sm" className="h-10" loading={busy}>
          {t(initial.edit ? "saveLabel" : "classifyAsExam")}
        </Button>
      </div>
    </form>
  );
}
