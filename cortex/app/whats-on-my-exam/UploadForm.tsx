"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { FileText, UploadCloud, X } from "lucide-react";
import { useLocale, useTranslations } from "use-intl/react";
import { ArrivalPanel } from "@/components/arrivee/ArrivalFrame";
import { Button } from "@/components/ui/Button";
import { Alert } from "@/components/ui/Notice";
import { cn } from "@/lib/ux/cn";

type Limits = { maxFiles: number; maxFileBytes: number; maxMb: number; maxPages: number };

/**
 * Dépôt de 1 à N annales PDF. Les contrôles d'ici (nombre, taille, type) évitent un aller-retour ;
 * le serveur refait tout (et compte les pages) avant d'admettre l'analyse.
 */
export function UploadForm({ limits, className }: { limits: Limits; className?: string }) {
  const t = useTranslations("examTopics");
  const locale = useLocale();
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);

  function add(list: FileList | null) {
    if (!list) return;
    setError(null);
    const next = [...files];
    for (const f of Array.from(list)) {
      const isPdf = f.type === "application/pdf" || f.name.toLowerCase().endsWith(".pdf");
      if (!isPdf) { setError(t("clientNotPdf", { name: f.name })); continue; }
      if (f.size > limits.maxFileBytes) { setError(t("clientTooBig", { name: f.name, maxMb: limits.maxMb })); continue; }
      if (next.some((g) => g.name === f.name && g.size === f.size)) continue;
      if (next.length >= limits.maxFiles) { setError(t("clientTooMany", { max: limits.maxFiles })); break; }
      next.push(f);
    }
    setFiles(next);
  }

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!files.length || busy) return;
    setBusy(true);
    setError(null);
    const form = new FormData();
    form.set("lang", locale);
    form.set("website", String(new FormData(e.currentTarget).get("website") ?? ""));
    for (const f of files) form.append("files", f, f.name);
    const res = await fetch("/api/exam-topics", { method: "POST", body: form }).catch(() => null);
    const body = (await res?.json().catch(() => null)) as { id?: string; error?: string } | null;
    if (res?.status === 202 && body?.id) {
      router.push(`/whats-on-my-exam/r/${body.id}`);
      return;
    }
    setError(body?.error ?? t("network"));
    setBusy(false);
  }

  return (
    <ArrivalPanel className={cn("min-w-0", className)}>
      <form onSubmit={submit}>
        <div
          onDragOver={(e) => { e.preventDefault(); setOver(true); }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => { e.preventDefault(); setOver(false); add(e.dataTransfer.files); }}
          className={cn(
            "flex flex-col items-center rounded-sm border border-dashed px-4 pb-6 pt-8 text-center transition-colors duration-quick",
            over ? "border-accent-hi bg-wash-hi" : "border-line-strong"
          )}
        >
          <UploadCloud aria-hidden className="size-6 text-ink-3" strokeWidth={1.75} />
          <p className="mt-3 text-[0.9375rem] font-medium text-ink-1">{t("dropTitle")}</p>
          <button type="button" onClick={() => input.current?.click()} className="lnk inline-flex min-h-11 items-center rounded-xs text-[0.875rem]">
            {t("dropBrowse")}
          </button>
          <p className="text-[0.8125rem] leading-normal text-ink-3">
            {t("dropHint", { maxFiles: limits.maxFiles, maxMb: limits.maxMb, maxPages: limits.maxPages })}
          </p>
          <input
            ref={input}
            type="file"
            accept="application/pdf,.pdf"
            multiple
            className="sr-only"
            tabIndex={-1}
            aria-hidden
            onChange={(e) => { add(e.target.files); e.target.value = ""; }}
          />
        </div>

        {files.length > 0 && (
          <ul aria-label={t("filesLabel")} className="mt-4 flex flex-col gap-1.5">
            {files.map((f) => (
              <li key={`${f.name}-${f.size}`} className="flex items-center gap-3 rounded-xs bg-wash py-0.5 pl-3 pr-0.5 text-[0.875rem]">
                <FileText aria-hidden className="size-4 shrink-0 text-ink-3" strokeWidth={1.75} />
                <span className="min-w-0 flex-1 truncate text-ink-1">{f.name}</span>
                <span className="shrink-0 text-[0.8125rem] tabular-nums text-ink-3">
                  {t("fileSize", { mb: (f.size / 1024 / 1024).toFixed(1) })}
                </span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setFiles(files.filter((g) => g !== f))}
                  aria-label={t("fileRemove", { name: f.name })}
                  className="inline-flex size-9 shrink-0 items-center justify-center rounded-xs text-ink-3 transition-colors duration-quick hover:bg-wash-hi hover:text-ink-1 disabled:pointer-events-none disabled:opacity-50 pointer-coarse:size-11"
                >
                  <X aria-hidden className="size-4" strokeWidth={2} />
                </button>
              </li>
            ))}
          </ul>
        )}

        {/* Champ piège : hors écran pour un humain, rempli par un robot qui complète tout. Le champ
            lui-même tient dans un pixel : aucun outil ne le prend pour une cible à toucher. */}
        <div aria-hidden className="absolute -left-[9999px] h-px w-px overflow-hidden">
          <label htmlFor="exam-topics-website">{t("honeypot")}</label>
          <input id="exam-topics-website" name="website" type="text" tabIndex={-1} autoComplete="off" className="absolute h-px w-px" />
        </div>

        {error && <Alert className="mt-4">{error}</Alert>}

        <Button type="submit" variant="primary" size="lg" disabled={!files.length} loading={busy} className="mt-5 w-full">
          {busy ? t("submitting") : t("submit")}
        </Button>
        <p className="mt-3 text-center text-[0.8125rem] text-ink-3">{t("free")}</p>
      </form>
    </ArrivalPanel>
  );
}
