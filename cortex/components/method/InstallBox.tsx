import Link from "next/link";
import { ArrowRight, CircleCheck } from "lucide-react";
import { CopyButton } from "@/components/ui/CopyButton";
import { Badge } from "@/components/ui/Badge";
import type { Fmt } from "@/lib/i18n/format";
import type { InstallCourse, InstallState, InstallStatus } from "@/lib/method/install-state";
import type { Tone } from "@/lib/ux/labels";

type Tr = (key: string, values?: Record<string, string | number>) => string;

const TONE: Record<InstallStatus, Tone> = { none: "neutral", started: "warning", done: "success" };

/** Une adresse ou un chemin ne se coupe qu'après « / » ou « . » (jamais « /m » + « cp »). */
const breakable = (text: string) => text.split(/(?<=[/.])/).flatMap((part, i) => (i ? [<wbr key={i} />, part] : [part]));

/** Un texte à coller dans l'assistant (adresse, phrase), avec son bouton « Copier ». */
function Snippet({ id, text, label, mono }: { id: string; text: string; label: string; mono?: boolean }) {
  return (
    <div className="mt-2 flex items-center gap-2 rounded-lg border border-line bg-surface-2/60 p-1.5 pl-3">
      <p id={id} className={mono ? "min-w-0 flex-1 break-words font-mono text-[0.8rem] text-ink-1" : "min-w-0 flex-1 break-words text-[0.88rem] text-ink-1"}>{mono ? breakable(text) : text}</p>
      <CopyButton text={text} label={label} selectId={id} />
    </div>
  );
}

function Steps({ state, mcpAddress, t }: { state: InstallState; mcpAddress: string | null; t: Tr }) {
  return (
    <>
      {state.status === "started" ? (
        <div className="mt-3">
          <p className="text-[0.88rem] leading-relaxed text-ink-2">{t("startedBody")}</p>
          <Snippet id="install-resume" text={t("resumePhrase")} label={t("copyResume")} />
        </div>
      ) : (
        <p className="mt-2 text-[0.88rem] text-ink-2">{t("intro")}</p>
      )}
      <ol className="mt-5 flex flex-col gap-5">
        <li className="grid grid-cols-[1.5rem_minmax(0,1fr)] gap-x-1.5">
          <span className="pt-px font-mono text-[0.8rem] text-ink-4" aria-hidden="true">1.</span>
          <div className="min-w-0">
            <h3 className="text-[0.92rem] font-medium text-ink-1">{t("connectTitle")}</h3>
            {mcpAddress && (
              <>
                <p className="mt-1 text-[0.85rem] leading-relaxed text-ink-2">{t("connectBody")}</p>
                <Snippet id="install-mcp" text={mcpAddress} label={t("copyAddress")} mono />
              </>
            )}
            <Link href="/compte/assistants" className="mt-2.5 inline-flex items-center gap-1.5 rounded-sm text-[0.85rem] font-medium text-accent-hi underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
              {t("connectGuide")}
              <ArrowRight className="size-3.5" strokeWidth={2.25} aria-hidden="true" />
            </Link>
          </div>
        </li>
        <li className="grid grid-cols-[1.5rem_minmax(0,1fr)] gap-x-1.5">
          <span className="pt-px font-mono text-[0.8rem] text-ink-4" aria-hidden="true">2.</span>
          <div className="min-w-0">
            <h3 className="text-[0.92rem] font-medium text-ink-1">{t("sayTitle")}</h3>
            <p className="mt-1 text-[0.85rem] leading-relaxed text-ink-2">{t("sayBody")}</p>
            <Snippet id="install-phrase" text={t("phrase")} label={t("copyPhrase")} />
            <p className="mt-2 text-[0.82rem] leading-relaxed text-ink-3">{t("sayAfter")}</p>
          </div>
        </li>
      </ol>
    </>
  );
}

const courseLabel = (c: InstallCourse) => (c.code && c.code !== c.name ? `${c.code} · ${c.name}` : c.name);

function Installed({ state, t, f }: { state: InstallState; t: Tr; f: Fmt }) {
  return (
    <>
      <p className="mt-2 text-[0.88rem] text-ink-2">{t("doneBody")}</p>
      <h3 className="mt-5 text-[0.8rem] font-medium text-ink-3">{t("folderLabel")}</h3>
      {state.localFolder ? (
        <>
          <Snippet id="install-folder" text={state.localFolder} label={t("copyPath")} mono />
          <p className="mt-2 text-[0.82rem] leading-relaxed text-ink-3">{t("finder")}</p>
        </>
      ) : (
        <p className="mt-1.5 text-[0.85rem] leading-relaxed text-ink-2">{t("noFolder")}</p>
      )}
      <h3 className="mt-5 text-[0.8rem] font-medium text-ink-3">{t("coursesLabel")}</h3>
      {state.courses.length ? (
        <ul className="mt-1 divide-y divide-line">
          {state.courses.map((c) => (
            <li key={c.profileId} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 py-2.5">
              <div className="min-w-0">
                <p className="break-words text-[0.9rem] font-medium text-ink-1">{courseLabel(c)}</p>
                <p className="text-[0.8rem] text-ink-3">
                  {!c.cortexId ? t("notOnCortex") : c.lastSync ? t("lastSync", { date: f.date(c.lastSync) }) : t("neverSynced")}
                </p>
              </div>
              {c.cortexId && (
                <Link
                  href={`/cours/dossier?course=${encodeURIComponent(c.cortexId)}`}
                  aria-label={t("viewCopyOf", { name: courseLabel(c) })}
                  className="rounded-sm text-[0.82rem] font-medium text-accent-hi underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                >
                  {t("viewCopy")}
                </Link>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-1.5 text-[0.85rem] text-ink-2">{t("noCourses")}</p>
      )}
    </>
  );
}

/** La box « Installation » de la page Méthode : l'état réel (lib/method/install-state), jamais supposé. */
export function InstallBox({ state, mcpAddress, t, f }: { state: InstallState; mcpAddress: string | null; t: Tr; f: Fmt }) {
  return (
    <section className="d2-card p-5 sm:p-6" aria-labelledby="install-title">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="install-title" className="text-lg font-semibold text-ink-1">{t("title")}</h2>
        <Badge size="xs" tone={TONE[state.status]} Icon={state.status === "done" ? CircleCheck : undefined}>{t(`status.${state.status}`)}</Badge>
      </div>
      {state.status === "done" ? <Installed state={state} t={t} f={f} /> : <Steps state={state} mcpAddress={mcpAddress} t={t} />}
    </section>
  );
}
