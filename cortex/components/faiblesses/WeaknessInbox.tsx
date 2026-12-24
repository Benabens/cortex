"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { FileText, Paperclip, X } from "lucide-react";
import { SEVERITY } from "@/lib/ux/labels";
import { Badge } from "@/components/ui/Badge";
import { Button, IconButton } from "@/components/ui/Button";
import { Alert, StatusLine } from "@/components/ui/Notice";
import { Segmented, type SegmentedOption } from "@/components/ui/Segmented";
import { SeverityMeter } from "@/components/viz/SeverityMeter";
import { apiPost, apiErrorFromBody, useCourse, type ApiError, engineDown } from "@/lib/ux/api";
import { UsageLine, useLaunchUsage } from "@/components/billing/UsageIndicator";
import { PaywallNotice } from "@/components/billing/PaywallNotice";
import type { Shortfall } from "@/lib/billing/shortfall";
import { sevOf, type MineResp, type MinedItem } from "@/lib/ux/weaknesses";
import { cn } from "@/lib/ux/cn";
import { useTranslations } from "use-intl/react";
import { useFmt } from "@/lib/i18n/use-fmt";

const MIN_MINE_CHARS = 40; // au-delà = « discussion » à miner (seuil back = mine/route.ts)
const MAX_FILE_BYTES = 12 * 1024 * 1024; // même plafond que le back (lib/weakness-files)
const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const ACCEPT = ".pdf,application/pdf,image/png,image/jpeg,image/gif,image/webp";

const isPdf = (f: File) => f.type === "application/pdf" || /\.pdf$/i.test(f.name);
const isAccepted = (f: File) => isPdf(f) || IMAGE_TYPES.includes(f.type);

/**
 * « Ajoute ce qui t'a piégé » : UNE seule zone qui accepte tout (décision du 28/09, série 3).
 *  — texte collé : énoncé ou discussion (≥ 40 car.) → POST /api/weaknesses/mine (le moteur extrait les lacunes) ;
 *  — PDF glissé, collé ou choisi → même route en multipart : son texte est extrait sur le serveur et
 *    analysé comme un texte collé ; un scan sans texte rejoint le suivi tel quel ;
 *  — capture (⌘V) ou image PNG/JPG → POST /api/weaknesses (ajout direct, marche hors-ligne) ;
 *  — note courte → POST /api/weaknesses.
 * Le glisser-déposer est une amélioration : le bouton « Choisir un fichier » ouvre un vrai sélecteur
 * (clavier, lecteur d'écran, mobile). Sous la zone, une seule barre : le fichier, la sévérité en
 * texte discret, puis « Ajouter », le seul bouton plein de l'écran.
 */
export function WeaknessInbox({ onAdded }: { onAdded: () => void }) {
  const t = useTranslations("weaknessInbox");
  const labelsT = useTranslations("labels");
  const f = useFmt();
  /** Les trois niveaux de sévérité (1 à 3), dans l'ordre du back. */
  const severityLevels: SegmentedOption<string>[] = [1, 2, 3].map((lv) => ({
    value: String(lv), label: labelsT(SEVERITY[sevOf(lv)].labelKey),
  }));
  const { courseId, course } = useCourse();
  const language = course?.language || undefined; // "" = langue pas encore détectée : pas de lang vide
  const sizeLabel = (n: number) => n >= 1024 * 1024
    ? t("sizeMb", { size: f.number(n / 1024 / 1024, 1) })
    : t("sizeKb", { size: f.number(Math.max(1, Math.round(n / 1024))) });
  const inputId = useId();
  const statusId = useId();
  const titleId = useId();
  const fileRef = useRef<HTMLInputElement>(null);

  const [text, setText] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [sev, setSev] = useState(2);
  const [busy, setBusy] = useState(false);
  const [mined, setMined] = useState<MinedItem[] | null>(null);
  const [note, setNote] = useState<string | null>(null); // note d'info (ex. « aucune lacune détectée »)
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [error, setError] = useState<{ offline: boolean; message: string; shortfall?: Shortfall | null } | null>(null);
  // Analyse d'un texte ou d'un PDF : une aide payante (assistCall, même tarif qu'une vérification), annoncée sous le bouton.
  const assist = useLaunchUsage("check");

  // Aperçu d'image : object URL dérivé du fichier, révoqué quand il change (pas de fuite mémoire).
  const preview = useMemo(() => (file && !isPdf(file) ? URL.createObjectURL(file) : null), [file]);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  const reset = () => { setError(null); setNote(null); setSavedMsg(null); setMined(null); };

  /** Accepte une pièce jointe (image ou PDF) ; refuse le reste avec un message clair. */
  const attach = (f: File | null | undefined): boolean => {
    if (!f) return false;
    if (!isAccepted(f)) {
      setError({ offline: false, message: t("unsupportedFormat") });
      return false;
    }
    if (f.size > MAX_FILE_BYTES) {
      setError({ offline: false, message: t("tooLarge") });
      return false;
    }
    setError(null);
    setFile(f);
    return true;
  };

  const clearFile = () => {
    setFile(null);
    if (fileRef.current) fileRef.current.value = "";
  };

  const saveWeakness = async (description: string) => {
    const form = new FormData();
    if (description) form.append("description", description);
    form.append("severity", String(sev));
    if (file) form.append("file", file);
    const res = await fetch(`/api/weaknesses?course=${encodeURIComponent(courseId)}`, { method: "POST", body: form });
    if (!res.ok) {
      const body = await res.json().catch(() => null);
      throw { status: res.status, message: body?.error ?? t("httpError", { status: res.status }), code: typeof body?.code === "string" ? body.code : null, params: body?.params } as ApiError;
    }
    setText("");
    clearFile();
    setSavedMsg(t("saved"));
    onAdded();
  };

  const showMined = (d: MineResp) => {
    setMined(d.mined ?? []);
    if (d.created === 0) setNote(d.note ?? t("noneDetected"));
    if (d.created > 0 || d.stored) { setText(""); clearFile(); onAdded(); }
  };

  const mineText = async (content: string) => showMined(await apiPost<MineResp>("/api/weaknesses/mine", courseId, { text: content }, (status) => t("httpError", { status })));

  const minePdf = async (pdf: File, content: string) => {
    const form = new FormData();
    form.append("file", pdf);
    if (content) form.append("text", content);
    form.append("severity", String(sev));
    const res = await fetch(`/api/weaknesses/mine?course=${encodeURIComponent(courseId)}`, { method: "POST", body: form });
    const body = await res.json().catch(() => null);
    if (!res.ok) throw apiErrorFromBody(res.status, t("httpError", { status: res.status }), body);
    showMined(body as MineResp);
  };

  const submit = async () => {
    if (busy) return;
    reset();
    const content = text.trim();
    if (!file && !content) {
      setError({ offline: false, message: t("inputRequired") });
      return;
    }
    setBusy(true);
    try {
      if (file && isPdf(file)) await minePdf(file, content); // PDF → texte extrait puis analysé
      else if (file) await saveWeakness(content); // capture / image (+ note) → ajout direct, hors-ligne OK
      else if (content.length >= MIN_MINE_CHARS) await mineText(content); // énoncé ou discussion → extraction
      else await saveWeakness(content); // note courte → ajout manuel
    } catch (e) {
      const err = e as ApiError;
      setError({
        offline: engineDown(err),
        message:
          engineDown(err)
            ? t("llmUnavailable")
            : err.message || t("addFailed"),
        shortfall: err.shortfall ?? null,
      });
      if (err.shortfall) assist.refresh();
    } finally {
      setBusy(false);
    }
  };

  // Ce que « Ajouter » lancera : l'analyse (payante) d'un PDF ou d'un long texte, sinon un ajout direct.
  const willMine = file ? isPdf(file) : text.trim().length >= MIN_MINE_CHARS;

  const onPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    for (const it of Array.from(e.clipboardData?.items ?? [])) {
      if (it.kind !== "file") continue;
      const f = it.getAsFile();
      if (f && attach(f)) { e.preventDefault(); return; } // fichier collé → pas de texte parasite
    }
  };

  return (
    <section className="grid max-w-[52rem] gap-2.5" aria-labelledby={titleId}>
      <h2 id={titleId} className="text-[0.875rem] font-semibold text-ink-1">
        <label htmlFor={inputId}>{t("title")}</label>
      </h2>

      {/* Zone de dépôt unique : texte, capture collée, PDF ou image glissés. */}
      <div
        onDragOver={(e) => {
          if (Array.from(e.dataTransfer.types).includes("Files")) { e.preventDefault(); setDragOver(true); }
        }}
        onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragOver(false); }}
        onDrop={(e) => {
          const f = e.dataTransfer.files?.[0];
          if (f) { e.preventDefault(); attach(f); }
          setDragOver(false);
        }}
        className={cn(
          "flex flex-col rounded-sm border border-dashed transition-colors duration-quick",
          "focus-within:outline-2 focus-within:outline-offset-1 focus-within:outline-accent-hi",
          dragOver ? "border-accent-hi bg-[color-mix(in_oklch,var(--color-accent)_8%,transparent)]" : "border-line-strong bg-wash"
        )}
      >
        {file && (
          <div className="flex items-center gap-3 border-b border-line px-3 py-2">
            {preview ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={preview} alt={t("previewAlt")} className="size-11 shrink-0 rounded-xs border border-line object-cover" />
            ) : (
              <span className="grid size-11 shrink-0 place-items-center rounded-xs border border-line text-ink-2" aria-hidden="true">
                <FileText className="size-5" strokeWidth={1.75} />
              </span>
            )}
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[0.8125rem] font-medium text-ink-1">{file.name || t("pastedCapture")}</span>
              <span className="block text-xs text-ink-3">
                {isPdf(file) ? "PDF" : t("image")} · <span className="font-data tabular">{sizeLabel(file.size)}</span>
              </span>
            </span>
            <IconButton
              onClick={clearFile}
              aria-label={t("removeFile", { name: file.name || t("capture") })}
            >
              <X className="size-4" strokeWidth={1.75} aria-hidden="true" />
            </IconButton>
          </div>
        )}

        <textarea
          id={inputId}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onPaste={onPaste}
          onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === "Enter") { e.preventDefault(); submit(); } }}
          placeholder={t("placeholder")}
          aria-describedby={statusId}
          rows={4}
          data-focus-parent
          className="min-h-[5.5rem] w-full resize-y bg-transparent px-3 py-2.5 text-[0.875rem] leading-normal text-ink-1 placeholder:text-ink-3 focus:outline-none"
        />
      </div>

      {/* Annonce de la pièce jointe pour les lecteurs d'écran. */}
      <p id={statusId} className="sr-only" aria-live="polite">
        {file ? t("attached", { name: file.name || t("capture") }) : ""}
      </p>

      {/* Fichier, sévérité, action : une seule barre sous la zone. */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <input
          ref={fileRef}
          type="file"
          accept={ACCEPT}
          className="sr-only"
          tabIndex={-1}
          aria-hidden="true"
          onChange={(e) => attach(e.target.files?.[0])}
        />
        <Button variant="secondary" size="sm" onClick={() => fileRef.current?.click()}>
          <Paperclip className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
          {t("chooseFile")}
        </Button>

        <div className="flex items-center gap-2 max-sm:order-first max-sm:w-full sm:mr-auto">
          <span className="text-[0.8125rem] text-ink-3" aria-hidden="true">{t("severity")}</span>
          <Segmented
            variant="line"
            label={t("severity")}
            options={severityLevels}
            value={String(sev)}
            onChange={(v) => setSev(Number(v))}
          />
        </div>

        <Button variant="primary" onClick={submit} loading={busy} className="max-sm:ml-auto">
          {busy ? t("adding") : t("add")}
        </Button>
      </div>
      {/* Seule l'analyse est payante (une note ou une capture s'ajoutent gratuitement) : son coût, ou l'encart si le solde manque. */}
      {willMine && !busy && !error?.shortfall && assist.usage && (
        <UsageLine usage={{ ...assist.usage, remaining: null }} now={assist.now} className="text-right" />
      )}

      {savedMsg && <StatusLine>{savedMsg}</StatusLine>}
      {note && <p className="text-[0.8125rem] leading-normal text-ink-3" aria-live="polite">{note}</p>}
      {error?.shortfall && <PaywallNotice shortfall={error.shortfall} />}
      {error && !error.shortfall && <Alert offline={error.offline}>{error.message}</Alert>}

      {/* Lacunes extraites d'un texte ou d'un PDF (déjà suivies côté back) : mêmes lignes que la base. */}
      {mined && mined.length > 0 && (
        <div className="rise-in mt-2">
          <p className="border-b border-line pb-2 text-[0.8125rem] font-medium text-ink-2">
            {t("mined", { count: mined.length })}
          </p>
          <ul>
            {mined.map((m, i) => {
              const sevm = SEVERITY[sevOf(m.severity)];
              return (
                <li key={`${m.topic}-${i}`} className="grid grid-cols-[1rem_minmax(0,1fr)_auto] items-start gap-3 border-b border-line px-2 py-2.5">
                  <SeverityMeter level={sevm.level} className="mt-1" />
                  <div className="min-w-0">
                    <h3 className="text-[0.875rem] font-medium text-ink-1" lang={language}>{m.topic}</h3>
                    <p className="text-[0.8125rem] leading-normal text-ink-2" lang={language}>{m.concept}</p>
                    {m.theme && <p className="mt-0.5 text-xs text-ink-3" lang={language}>{m.theme}</p>}
                  </div>
                  <Badge tone={sevm.level === 3 ? "accent" : "neutral"} size="xs">{labelsT(sevm.labelKey)}</Badge>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </section>
  );
}
