import Link from "next/link";
import { ArrowRight, ChevronDown, ExternalLink, Plug } from "lucide-react";
import { buttonClass, Button } from "@/components/ui/Button";
import { CopyButton } from "@/components/ui/CopyButton";
import type { Fmt } from "@/lib/i18n/format";
import type { InstallCourse, InstallState, InstallStatus } from "@/lib/method/install-state";
import { MCP_CHATGPT_PLUGIN_URL, MCP_CLAUDE_DIRECTORY_URL } from "@/lib/mcp/identity";
import { cn } from "@/lib/ux/cn";

type Tr = (key: string, values?: Record<string, string | number>) => string;

/** L'état affiché : une installation finie dont une matière n'est pas à jour est « à mettre à jour ». */
type Shown = InstallStatus | "update";
const shownOf = (s: InstallState): Shown => (s.status === "done" && (s.toUpdate ?? 0) > 0 ? "update" : s.status);

/** L'état en un mot, à côté du titre : creux tant que rien n'est fait, ambre s'il reste à finir, plein et bleu une fois installée. */
const STATUS: Record<Shown, { text: string; mark: string }> = {
  none: { text: "text-ink-2", mark: "border border-ink-3" },
  started: { text: "text-ink-1", mark: "border-[1.5px] border-accent-hi" },
  update: { text: "text-warning", mark: "bg-warning" },
  done: { text: "text-accent-hi", mark: "bg-accent-hi" },
};

const lead = "max-w-[40rem] text-[0.9375rem] leading-[1.55] text-ink-2";
const body = "text-[0.875rem] leading-[1.5] text-ink-2";
const hint = "text-[0.8125rem] leading-[1.5] text-ink-3";
const label = "text-[0.8125rem] leading-[1.4] text-ink-3";
/** Un <summary> sans le triangle du navigateur. */
const summaryReset = "w-fit cursor-pointer list-none [&::-webkit-details-marker]:hidden";

/** Une adresse ou un chemin ne se coupe qu'après « / » ou « . » (jamais « /m » + « cp »). */
const breakable = (text: string) => text.split(/(?<=[/.])/).flatMap((part, i) => (i ? [<wbr key={i} />, part] : [part]));

/** Un texte à coller dans l'assistant (adresse, phrase, chemin), avec son bouton « Copier ». */
function Snippet({ id, text, label: copyLabel, mono, wrap }: { id: string; text: string; label: string; mono?: boolean; wrap?: boolean }) {
  return (
    <div className="flex min-w-0 items-center gap-2 rounded-xs bg-card py-1 pl-3 pr-1 shadow-[inset_0_0_0_1px_var(--color-line)]">
      <p id={id} className={cn("min-w-0 flex-1 break-words py-1 text-ink-1", mono ? "font-mono text-[0.8125rem]" : "text-[0.875rem]")}>
        {wrap ? breakable(text) : text}
      </p>
      <CopyButton text={text} label={copyLabel} selectId={id} />
    </div>
  );
}

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <li className="grid min-w-0 grid-cols-[1.5rem_minmax(0,1fr)] gap-x-2.5 py-4 md:px-5 md:first:pl-0 md:[&+&]:border-l md:[&+&]:border-line [&+&]:border-t [&+&]:border-line md:[&+&]:border-t-0">
      <span data-step="" aria-hidden="true" className="font-data text-[0.9375rem] font-semibold leading-[1.45] text-accent-hi">{n}</span>
      <div className="grid min-w-0 content-start gap-2">
        <h3 className="text-[0.9375rem] font-semibold leading-[1.4] text-ink-1">{title}</h3>
        {children}
      </div>
    </li>
  );
}

/** Les deux étapes : brancher Cortex sur l'assistant, puis lui dire la phrase. */
function Steps({ mcpAddress, t }: { mcpAddress: string | null; t: Tr }) {
  return (
    <ol className="mt-4 grid border-t border-line md:grid-cols-2">
      <Step n={1} title={t("connectTitle")}>
        {/* Deux portes de même rang (Claude ou ChatGPT) : aucune n'est « la » principale. */}
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" size="sm" href={MCP_CLAUDE_DIRECTORY_URL} target="_blank" rel="noopener noreferrer">
            {t("addToClaude")}
            <ExternalLink className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
          </Button>
          <Button variant="secondary" size="sm" href={MCP_CHATGPT_PLUGIN_URL} target="_blank" rel="noopener noreferrer">
            {t("addToChatgpt")}
            <ExternalLink className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
          </Button>
        </div>
        {mcpAddress && (
          <>
            <p className={body}>{t("connectBody")}</p>
            <Snippet id="install-mcp" text={mcpAddress} label={t("copyAddress")} mono wrap />
          </>
        )}
        <Link href="/compte/assistants" className="lnk inline-flex w-fit items-center gap-1.5 text-[0.875rem] pointer-coarse:min-h-11">
          {t("connectGuide")}
          <ArrowRight className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
        </Link>
      </Step>
      <Step n={2} title={t("sayTitle")}>
        <p className={body}>{t("sayBody")}</p>
        <Snippet id="install-phrase" text={t("phrase")} label={t("copyPhrase")} />
        <p className={hint}>{t("sayAfter")}</p>
      </Step>
    </ol>
  );
}

/** Le code n'est montré à part que s'il dit autre chose que le nom. */
const codeOf = (c: InstallCourse) => (c.code && c.code !== c.name ? c.code : null);
const courseLabel = (c: InstallCourse) => (codeOf(c) ? `${c.code} · ${c.name}` : c.name);
/** La synchro la plus récente des matières : les dates SQL se comparent comme des chaînes. */
const latestSync = (courses: readonly InstallCourse[]) =>
  courses.reduce<string | null>((max, c) => (c.lastSync && (!max || c.lastSync > max) ? c.lastSync : max), null);

function Installed({ state, t, f }: { state: InstallState; t: Tr; f: Fmt }) {
  const latest = latestSync(state.courses);
  return (
    <>
      <dl className="grid grid-cols-2 border-t border-line md:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)_minmax(0,1fr)]">
        <div className="col-span-2 grid min-w-0 content-start gap-1.5 py-4 md:col-span-1 md:pr-5">
          <dt className={label}>{t("folderLabel")}</dt>
          <dd className="grid min-w-0 gap-1.5">
            {state.localFolder ? (
              <>
                <Snippet id="install-folder" text={state.localFolder} label={t("copyPath")} wrap />
                <p className={hint}>{t("finder")}</p>
              </>
            ) : (
              <p className={body}>{t("noFolder")}</p>
            )}
          </dd>
        </div>
        <div className="grid min-w-0 content-start gap-1.5 border-t border-line py-4 pr-4 md:border-l md:border-t-0 md:px-5">
          <dt className={label}>{t("coursesLabel")}</dt>
          <dd className="font-data text-[1.0625rem] font-medium text-ink-1">{t("coursesCount", { count: state.courses.length })}</dd>
        </div>
        <div className="grid min-w-0 content-start gap-1.5 border-l border-t border-line py-4 pl-4 md:border-t-0 md:pl-5">
          <dt className={label}>{t("lastSyncLabel")}</dt>
          <dd className="font-data text-[1.0625rem] font-medium text-ink-1">{latest ? f.date(latest) : t("lastSyncNever")}</dd>
        </div>
      </dl>

      {state.courses.length ? (
        <details className="group border-t border-line pt-3">
          <summary className={cn(summaryReset, "lnk inline-flex items-center gap-1.5 text-[0.875rem] pointer-coarse:min-h-11")}>
            {t("showCourses")}
            <ChevronDown className="size-4 transition-transform duration-quick group-open:rotate-180 motion-reduce:transition-none" strokeWidth={1.75} aria-hidden="true" />
          </summary>
          <ul className="mt-2">
            {state.courses.map((c) => (
              <li key={c.profileId} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 border-t border-line py-2.5">
                <div className="min-w-0">
                  <p className="break-words text-[0.9375rem] font-medium leading-[1.4] text-ink-1">
                    {c.name}
                    {codeOf(c) && <span className="ml-2 font-data text-[0.8125rem] font-normal text-ink-3">{c.code}</span>}
                  </p>
                  <p className={cn(hint, !c.cortexId || !c.lastSync ? "text-warning" : undefined)}>
                    {!c.cortexId ? t("notOnCortex") : c.lastSync ? t("lastSync", { date: f.date(c.lastSync) }) : t("neverSynced")}
                  </p>
                </div>
                {c.cortexId && (
                  <Link
                    href={`/cours/dossier?course=${encodeURIComponent(c.cortexId)}`}
                    aria-label={t("viewCopyOf", { name: courseLabel(c) })}
                    className="lnk inline-flex items-center whitespace-nowrap text-[0.875rem] pointer-coarse:min-h-11"
                  >
                    {t("viewCopy")}
                  </Link>
                )}
              </li>
            ))}
          </ul>
        </details>
      ) : (
        <p className={cn(body, "border-t border-line pt-3")}>{t("noCourses")}</p>
      )}
    </>
  );
}

/**
 * La carte « Installation » en tête de la page Méthode : l'état réel (lib/method/install-state), jamais
 * supposé, dit en un mot et en couleur. Pas encore installée : un bouton « Installer » qui ouvre les deux
 * étapes (un <details> : rien ne charge, rien ne part). Commencée : la phrase pour reprendre. Installée :
 * le dossier, le nombre de matières et la dernière synchro, la liste à déplier ; s'il reste une matière
 * pas encore sur Cortex ou jamais synchronisée, « à mettre à jour » et la phrase qui finit le travail.
 */
export function InstallBox({ state, mcpAddress, t, f }: { state: InstallState; mcpAddress: string | null; t: Tr; f: Fmt }) {
  const shown = shownOf(state);
  const status = STATUS[shown];
  const pending = shown === "none" || shown === "started";
  return (
    <section
      aria-labelledby="install-title"
      className={cn(
        "grid gap-4 rounded-md border bg-surface-1 p-5 sm:p-6",
        pending ? "border-[color-mix(in_oklch,var(--color-accent)_42%,var(--color-line-strong))]" : "border-line"
      )}
    >
      <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1.5">
        <h2 id="install-title" className="text-[1.1875rem] font-semibold leading-[1.25] text-ink-1">{t("title")}</h2>
        <p data-status={shown} className={cn("inline-flex items-center gap-2 text-[0.9375rem] font-medium", status.text)}>
          <span aria-hidden="true" className={cn("size-2 rounded-[2px]", status.mark)} />
          {t(`status.${shown}`)}
        </p>
      </div>

      {shown === "none" && (
        <>
          <p className={lead}>{t("noneBody")}</p>
          <details className="group">
            <summary className={buttonClass("primary", "md", cn(summaryReset, "group-open:hidden"))}>
              <Plug className="size-4" strokeWidth={1.75} aria-hidden="true" />
              {t("cta")}
            </summary>
            <Steps mcpAddress={mcpAddress} t={t} />
          </details>
        </>
      )}

      {shown === "started" && (
        <>
          <p className={lead}>{t("startedBody")}</p>
          <div className="max-w-[28rem]">
            <Snippet id="install-resume" text={t("resumePhrase")} label={t("copyResume")} />
          </div>
          <details className="group">
            <summary className={cn(summaryReset, "lnk inline-flex items-center gap-1.5 text-[0.875rem] pointer-coarse:min-h-11")}>
              {t("stepsAgain")}
              <ChevronDown className="size-4 transition-transform duration-quick group-open:rotate-180 motion-reduce:transition-none" strokeWidth={1.75} aria-hidden="true" />
            </summary>
            <Steps mcpAddress={mcpAddress} t={t} />
          </details>
        </>
      )}

      {shown === "update" && (
        <>
          <p className={lead}>{t("updateBody", { count: state.toUpdate ?? 0 })}</p>
          <div className="max-w-[28rem]">
            <Snippet id="install-update" text={t("updatePhrase")} label={t("copyUpdate")} />
          </div>
          <Installed state={state} t={t} f={f} />
        </>
      )}

      {shown === "done" && (
        <>
          <p className={lead}>{t("doneBody")}</p>
          <Installed state={state} t={t} f={f} />
        </>
      )}
    </section>
  );
}
