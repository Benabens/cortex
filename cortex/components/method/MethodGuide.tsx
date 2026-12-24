import { BookOpenText, Check, ClipboardList, NotebookPen, PencilLine, RotateCcw, Route, Target, X } from "lucide-react";
import { cn } from "@/lib/ux/cn";

type Tr = (key: string, values?: Record<string, string | number>) => string;

const ICON = { strokeWidth: 1.75, "aria-hidden": true } as const;
const sectionTitle = "text-[1.1875rem] font-semibold leading-[1.25] text-ink-1";
/** La tuile d'icône : le bleu de la page active de la barre latérale, rien de plus. */
const tile = "grid size-9 shrink-0 place-items-center rounded-xs bg-(--nav-active-bg) text-accent-hi";

const SESSION = [
  { k: "resume", Icon: RotateCcw },
  { k: "work", Icon: PencilLine },
  { k: "save", Icon: NotebookPen },
] as const;

const TRACKED = [
  { k: "progress", Icon: Route },
  { k: "review", Icon: Target },
  { k: "exam", Icon: ClipboardList },
  { k: "course", Icon: BookOpenText },
] as const;

/** Une erreur et la règle qu'elle devient : l'exemple qui montre ce que « suivre » veut dire. */
function MistakeExample({ t }: { t: Tr }) {
  return (
    <figure className="grid gap-3 rounded-sm bg-wash p-4 shadow-[inset_0_0_0_1px_var(--color-line)]">
      <figcaption className="text-[0.8125rem] text-ink-3">{t("tracks.exampleLabel")}</figcaption>
      <dl className="grid gap-3">
        {/* L'icône dans le <dt> : un <dl> n'admet que des <dt>/<dd> sous ses <div>. */}
        <div className="relative pl-7">
          <dt className="text-[0.8125rem] text-ink-3">
            <X className="absolute left-0 top-0.5 size-[1.125rem] text-danger-hi" {...ICON} />
            {t("tracks.wroteLabel")}
          </dt>
          <dd className="font-data text-[1rem] text-ink-1">{t("tracks.wrote")}</dd>
        </div>
        <div className="relative pl-7">
          <dt className="text-[0.8125rem] text-ink-3">
            <Check className="absolute left-0 top-0.5 size-[1.125rem] text-accent-hi" {...ICON} />
            {t("tracks.ruleLabel")}
          </dt>
          <dd className="text-[1rem] font-medium text-ink-1">{t("tracks.rule")}</dd>
        </div>
      </dl>
    </figure>
  );
}

/**
 * Ce qu'est la méthode, dit sans nom de fichier ni d'outil : une séance en trois temps, ce que
 * l'assistant suit, où vivent les notes. Des filets, pas de cartes : seule l'installation en est une.
 */
export function MethodGuide({ t }: { t: Tr }) {
  return (
    <>
      <section aria-labelledby="session-title" className="grid min-w-0 gap-4">
        <h2 id="session-title" className={sectionTitle}>{t("session.title")}</h2>
        <ol className="grid border-y border-line md:grid-cols-3">
          {SESSION.map(({ k, Icon }, i) => (
            <li key={k} className={cn("grid content-start gap-2.5 py-5 md:px-5", i ? "border-t border-line md:border-l md:border-t-0" : "md:pl-0")}>
              <span className={tile}>
                <Icon className="size-[1.125rem]" {...ICON} />
              </span>
              <h3 className="text-[0.9375rem] font-semibold leading-[1.35] text-ink-1">{t(`session.${k}Title`)}</h3>
              <p className="text-[0.9375rem] leading-[1.5] text-ink-2">{t(`session.${k}`)}</p>
            </li>
          ))}
        </ol>
        <p className="max-w-[44rem] text-[0.9375rem] leading-[1.55] text-ink-2">{t("session.after")}</p>
      </section>

      <section aria-labelledby="tracks-title" className="grid min-w-0 gap-4">
        <h2 id="tracks-title" className={sectionTitle}>{t("tracks.title")}</h2>
        <div className="grid gap-x-10 gap-y-7 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
          <div className="grid min-w-0 content-start gap-3">
            <div className="grid gap-1">
              <h3 className="text-[0.9375rem] font-semibold leading-[1.35] text-ink-1">{t("tracks.mistakesTitle")}</h3>
              <p className="text-[0.9375rem] leading-[1.5] text-ink-2">{t("tracks.mistakes")}</p>
            </div>
            <MistakeExample t={t} />
          </div>
          <ul className="grid content-start gap-5">
            {TRACKED.map(({ k, Icon }) => (
              <li key={k} className="grid grid-cols-[2.25rem_minmax(0,1fr)] gap-x-3.5">
                <span className={tile}>
                  <Icon className="size-[1.125rem]" {...ICON} />
                </span>
                <div className="min-w-0">
                  <h3 className="text-[0.9375rem] font-semibold leading-[1.35] text-ink-1">{t(`tracks.${k}Title`)}</h3>
                  <p className="text-[0.9375rem] leading-[1.5] text-ink-2">{t(`tracks.${k}`)}</p>
                </div>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section aria-labelledby="storage-title" className="grid min-w-0 gap-2 border-t border-line pt-6">
        <h2 id="storage-title" className={sectionTitle}>{t("storage.title")}</h2>
        <p className="max-w-[44rem] text-[0.9375rem] leading-[1.55] text-ink-2">{t("storage.body")}</p>
      </section>
    </>
  );
}
