import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft, ChevronDown, ExternalLink } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { PageHeader } from "@/components/ui/PageHeader";
import { MCP_CHATGPT_PLUGIN_URL, MCP_CLAUDE_DIRECTORY_URL, MCP_WEBSITE_URL, mcpUrl } from "@/lib/mcp/identity";
import { assistantPrompt, clientGuides, type ClientGuide } from "@/lib/mcp/install-guide";
import { TOOLS } from "@/lib/mcp/registry";
import { issuerFor } from "@/lib/oauth/config";
import { requestOrigin } from "@/lib/request-origin";
import { CopyButton } from "@/components/ui/CopyButton";
import { getLocale, getT } from "@/lib/i18n/server";
import { body, groupTitle, note, section, sectionHint, sectionTitle, standaloneLink } from "../section";
import { ConnectedState } from "./ConnectedState";

export const dynamic = "force-dynamic";
export async function generateMetadata(): Promise<Metadata> {
  const t = await getT("account");
  return { title: t("assistants.metadata") };
}
type Tr = (key: string, values?: Record<string, string | number>) => string;

// Gabarit M2 (le même que /compte) : le pas-à-pas à gauche, l'adresse et l'état de la connexion
// dans la colonne de droite. Au téléphone l'ordre du code fait foi : l'ajout en un clic, puis
// l'adresse et l'état, puis le détail.
const frame = "grid gap-y-7 border-t border-line py-5 lg:grid-cols-[minmax(0,1fr)_20.5rem] lg:gap-y-0 lg:py-0";
const mainTop = "min-w-0 lg:col-start-1 lg:row-start-1 lg:pr-6 lg:pt-5";
const mainRest = "grid min-w-0 content-start gap-7 border-t border-line pt-5 lg:col-start-1 lg:row-start-2 lg:mr-6 lg:mt-7 lg:pb-5";
const sideCol = "min-w-0 border-t border-line pt-5 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:border-l lg:border-t-0 lg:py-5 lg:pl-5";
// La colonne suit le défilement : l'adresse reste sous la main pendant qu'on déroule les étapes.
const rail = "grid content-start gap-7 lg:[@media(min-height:40rem)]:sticky lg:[@media(min-height:40rem)]:top-[calc(var(--shell-bar)+1.25rem)]";
/** Un texte à copier : un fond de carte, le texte, son bouton. */
const copyBox = "flex items-start gap-2 rounded-shell bg-card py-1 pl-2.5 pr-1";

/** Une adresse ne se coupe qu'après « / » ou « . » (jamais « /m » + « cp »). */
const breakable = (text: string) => text.split(/(?<=[/.])/).flatMap((part, i) => (i ? [<wbr key={i} />, part] : [part]));

function Snippet({ id, code, label }: { id: string; code: string; label: string }) {
  return (
    <div className={copyBox}>
      <pre id={id} className="min-w-0 flex-1 self-center whitespace-pre-wrap break-all py-1 font-mono text-[0.8rem] leading-[1.5] text-ink-1"><code>{code}</code></pre>
      <CopyButton text={code} label={label} selectId={id} />
    </div>
  );
}

/** Un assistant : son nom et où ça se passe, puis ses étapes numérotées (la première liste est ouverte). */
function ClientBlock({ guide, open, t }: { guide: ClientGuide; open: boolean; t: Tr }) {
  return (
    <details className="group border-t border-line" open={open}>
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-4 py-2 [&::-webkit-details-marker]:hidden">
        <span className="min-w-0">
          <span className="block text-[0.8125rem] font-semibold leading-[1.4] text-ink-1">{guide.name}</span>
          <span className="block text-[0.75rem] leading-[1.45] text-ink-3">{guide.where}</span>
        </span>
        <ChevronDown className="size-4 shrink-0 text-ink-3 transition-transform duration-quick group-open:rotate-180 motion-reduce:transition-none" strokeWidth={1.75} aria-hidden="true" />
      </summary>
      <div className="pb-4 pt-1">
        <ol className="grid gap-3">
          {guide.steps.map((s, i) => (
            <li key={i} className="grid grid-cols-[1.25rem_minmax(0,1fr)] gap-x-2">
              <span className="font-data text-[0.8rem] leading-[1.5] text-accent-hi" aria-hidden="true">{i + 1}</span>
              <div className="grid min-w-0 gap-1.5">
                <p className={body}>{s.text}</p>
                {s.code && <Snippet id={`${guide.id}-${i}`} code={s.code} label={t("assistants.copyStep", { name: guide.name, step: i + 1 })} />}
                {s.link && (
                  <Button size="sm" variant="secondary" href={s.link.href} className="w-fit" target={s.link.href.startsWith("https://") ? "_blank" : undefined} rel="noopener noreferrer">
                    {s.link.label}
                    {s.link.href.startsWith("https://") && <ExternalLink className="size-3.5" strokeWidth={1.75} aria-hidden="true" />}
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ol>
        {guide.note && <p className={`${note} mt-3 pl-[1.75rem]`}>{guide.note}</p>}
      </div>
    </details>
  );
}

/** Ce que fait chaque outil, lu dans le registre du serveur (jamais recopié à la main). */
function ToolList({ t, toolT }: { t: Tr; toolT: Tr }) {
  const groups = [
    { title: t("assistants.read"), hint: t("assistants.readHint"), tools: TOOLS.filter((tool) => tool.kind === "read") },
    { title: t("assistants.write"), hint: t("assistants.writeHint"), tools: TOOLS.filter((tool) => tool.kind === "write" && !tool.spends) },
    { title: t("assistants.generate"), hint: t("assistants.generateHint"), tools: TOOLS.filter((tool) => tool.kind === "generate" || tool.spends) },
  ];
  return (
    <div>
      {groups.map((g) => (
        <div key={g.title} className="grid gap-x-6 gap-y-3 border-t border-line py-4 last:pb-0 md:grid-cols-[11rem_minmax(0,1fr)]">
          <div className="grid content-start gap-0.5">
            <h3 className={groupTitle}>{g.title}</h3>
            <p className={note}>{g.hint}</p>
          </div>
          <ul className="grid content-start gap-x-6 gap-y-3 sm:grid-cols-2">
            {g.tools.map((tool) => (
              <li key={tool.name} className="grid min-w-0 content-start gap-0.5">
                <span className="text-[0.8125rem] leading-[1.45] text-ink-2">{toolT(tool.userSummary)}</span>
                <span className="flex flex-wrap items-center gap-2">
                  <code className="break-all font-mono text-[0.75rem] leading-[1.5] text-ink-3">{tool.name}</code>
                  {(tool.kind === "generate" || tool.spends) && <Badge size="xs" tone="warning">{t("assistants.credits")}</Badge>}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

export default async function AssistantsPage() {
  const locale = await getLocale();
  const accountT = await getT("account");
  const mcpT = await getT("mcpTools");
  const t = accountT as unknown as Tr;
  const toolT = mcpT as unknown as Tr;
  const issuer = issuerFor(new Request(await requestOrigin()));
  const url = issuer ? mcpUrl(issuer) : null;

  return (
    <div className="grid min-w-0 gap-5">
      <div className="grid gap-1.5">
        <Link href="/compte" className="inline-flex w-fit items-center gap-1.5 text-[0.8125rem] leading-[1.4] text-ink-3 transition-colors duration-quick hover:text-ink-1 pointer-coarse:min-h-11">
          <ArrowLeft className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
          {t("assistants.back")}
        </Link>
        <PageHeader title={t("assistants.title")} description={t("assistants.description")} />
      </div>

      {!url ? (
        <section className="grid gap-1 border-t border-line pt-5">
          <h2 className={sectionTitle}>{t("assistants.disabledTitle")}</h2>
          <p className={sectionHint}>
            {t("assistants.disabled")}
          </p>
        </section>
      ) : (
        <div className={frame}>
          <div className={mainTop}>
            <section className={section} aria-labelledby="directories-title">
              <div className="grid gap-1">
                <h2 id="directories-title" className={sectionTitle}>{t("assistants.directoriesTitle")}</h2>
                <p className={sectionHint}>
                  {t("assistants.directoriesHint")}
                </p>
              </div>
              {/* Deux portes de même rang (Claude ou ChatGPT) : aucune n'est « la » principale. */}
              <div className="grid gap-2.5 sm:flex sm:flex-wrap">
                <Button variant="secondary" href={MCP_CLAUDE_DIRECTORY_URL} target="_blank" rel="noopener noreferrer">
                  {t("assistants.addFromClaude")}
                  <ExternalLink className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                </Button>
                <Button variant="secondary" href={MCP_CHATGPT_PLUGIN_URL} target="_blank" rel="noopener noreferrer">
                  {t("assistants.openInChatGPT")}
                  <ExternalLink className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                </Button>
              </div>
              <p className={note}>{t("assistants.orManual")}</p>
            </section>
          </div>

          <aside className={sideCol}>
            <div className={rail}>
              <section className={section} aria-labelledby="address-title">
                <div className="grid gap-1">
                  <h2 id="address-title" className={sectionTitle}>{t("assistants.addressTitle")}</h2>
                  <p className={sectionHint}>
                    {t("assistants.addressHint")}
                  </p>
                </div>
                <div className={copyBox}>
                  <p id="mcp-url" className="min-w-0 flex-1 self-center break-words py-1 font-mono text-[0.8rem] leading-[1.5] text-ink-1">{breakable(url)}</p>
                  <CopyButton text={url} label={t("assistants.copyAddress")} selectId="mcp-url" />
                </div>
                <dl>
                  <div className="grid gap-0.5 border-t border-line py-2">
                    <dt className={note}>{t("assistants.transport")}</dt><dd className={body}>{t("assistants.transportValue")}</dd>
                  </div>
                  <div className="grid gap-0.5 border-t border-line pt-2">
                    <dt className={note}>{t("assistants.connection")}</dt><dd className={body}>{t("assistants.oauth")}</dd>
                  </div>
                </dl>
              </section>

              <section className={section} aria-labelledby="connected-title">
                <h2 id="connected-title" className={sectionTitle}>{t("connectedApps.title")}</h2>
                <ConnectedState />
                <p className={note}>
                  {t("assistants.revokePrefix")} <Link href="/compte#apps-title" className="lnk">{t("assistants.revokeLink")}</Link>
                </p>
              </section>

              <div className={section}>
                <a href={MCP_WEBSITE_URL} target="_blank" rel="noopener noreferrer" className={standaloneLink}>
                  {t("assistants.presentation")}
                  <ExternalLink className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                </a>
              </div>
            </div>
          </aside>

          <div className={mainRest}>
            <section className="grid min-w-0 gap-3.5" aria-labelledby="clients-title">
              <div className="grid gap-1">
                <h2 id="clients-title" className={sectionTitle}>{t("assistants.stepsTitle")}</h2>
                <p className={sectionHint}>{t("assistants.choose")}</p>
              </div>
              <div>
                {clientGuides(url, locale).map((g, i) => <ClientBlock key={g.id} guide={g} open={i === 0} t={t} />)}
              </div>
            </section>

            <section className={section} aria-labelledby="start-title">
              <div className="grid gap-1">
                <h2 id="start-title" className={sectionTitle}>{t("assistants.startTitle")}</h2>
                <p className={sectionHint}>{t("assistants.startHint")}</p>
              </div>
              <ul className="grid max-w-[46rem] gap-1.5">
                <li className={body}><span className="font-semibold text-ink-1">{t("assistants.startClaudeName")}</span>{t("assistants.startSep")}{t("assistants.startClaude")}</li>
                <li className={body}><span className="font-semibold text-ink-1">{t("assistants.startChatGPTName")}</span>{t("assistants.startSep")}{t("assistants.startChatGPT")}</li>
              </ul>
              <div className={copyBox}>
                <p id="start-phrase" className="min-w-0 flex-1 self-center break-words py-1 text-[0.8125rem] leading-[1.5] text-ink-1">{t("assistants.startPhrase")}</p>
                <CopyButton text={t("assistants.startPhrase")} label={t("assistants.copyStart")} selectId="start-phrase" />
              </div>
            </section>

            <section className={section} aria-labelledby="prompt-title">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="grid min-w-0 gap-1">
                  <h2 id="prompt-title" className={sectionTitle}>{t("assistants.promptTitle")}</h2>
                  <p className={sectionHint}>
                    {t("assistants.promptHint")}
                  </p>
                </div>
                <CopyButton text={assistantPrompt(url, locale)} label={t("assistants.copyPrompt")} selectId="assistant-prompt" />
              </div>
              <pre id="assistant-prompt" className="whitespace-pre-wrap break-words rounded-shell bg-card p-3.5 font-sans text-[0.8125rem] leading-[1.55] text-ink-2">{assistantPrompt(url, locale)}</pre>
            </section>

            <section className={section} aria-labelledby="tools-title">
              <div className="grid gap-1">
                <h2 id="tools-title" className={sectionTitle}>{t("assistants.toolsTitle")}</h2>
                <p className={sectionHint}>
                  {t("assistants.toolsHint")}
                </p>
              </div>
              <ToolList t={t} toolT={toolT} />
            </section>
          </div>
        </div>
      )}
    </div>
  );
}
