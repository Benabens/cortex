"use client";

import { useId, useState } from "react";
import { ArrowUpRight, Trash2, ImageIcon, FileText, Target, ListTree, LayoutList } from "lucide-react";
import { SEVERITY, type Severity } from "@/lib/ux/labels";
import { Badge } from "@/components/ui/Badge";
import { IconButton } from "@/components/ui/Button";
import { StatusLine } from "@/components/ui/Notice";
import { SeverityMeter } from "@/components/viz/SeverityMeter";
import { EmptyState } from "@/components/ui/primitives";
import { Segmented, type SegmentedOption } from "@/components/ui/Segmented";
import { DOC_LINK, DOC_LINK_PLAIN } from "@/components/exam/doc-link";
import { useCourse } from "@/lib/ux/api";
import { readableName } from "@/lib/ux/file-name";
import { sevOf, sourceLabelKey, relatedChips, type Weakness } from "@/lib/ux/weaknesses";
import { cn } from "@/lib/ux/cn";
import { useTranslations } from "use-intl/react";
import { useFmt } from "@/lib/i18n/use-fmt";

const FILTERS: { key: Severity | "ALL"; labelKey: "filterAll" | "filterHigh" | "filterMedium" | "filterLow" }[] = [
  { key: "ALL", labelKey: "filterAll" },
  { key: "GROS", labelKey: "filterHigh" },
  { key: "MOYEN", labelKey: "filterMedium" },
  // i18n-allow: code de sévérité stable du back, jamais affiché
  { key: "LÉGER", labelKey: "filterLow" },
];

// i18n-allow: sentinelle posée par l’API pour une capture pas encore analysée (app/api/weaknesses)
const PENDING_TOPIC = "(à analyser)";

const NO_THEME = "￿"; // clé de tri pour « sans chapitre » (en fin)

/**
 * Base RÉELLE des faiblesses suivies (GET /api/weaknesses) + suppression : un tableau à lignes
 * fines sous son titre, filtrable par sévérité, en liste ou regroupé par chapitre.
 */
export function WeaknessBase({
  weaknesses,
  onChanged,
  language,
}: {
  weaknesses: Weakness[];
  onChanged: () => void;
  language?: string;
}) {
  const t = useTranslations("weaknessBase");
  const groupings: SegmentedOption<"list" | "chapter">[] = [
    { value: "list", label: t("list"), Icon: LayoutList },
    { value: "chapter", label: t("byChapter"), Icon: ListTree },
  ];
  const { courseId } = useCourse();
  const titleId = useId();
  const [filter, setFilter] = useState<Severity | "ALL">("ALL");
  const [grouped, setGrouped] = useState(false); // P-C : grouper par chapitre (thème du plan)
  const [deleting, setDeleting] = useState<number | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const rows =
    filter === "ALL" ? weaknesses : weaknesses.filter((w) => sevOf(w.severity) === filter);
  const count = (k: Severity | "ALL") =>
    k === "ALL" ? weaknesses.length : weaknesses.filter((w) => sevOf(w.severity) === k).length;

  const remove = async (w: Weakness) => {
    if (deleting) return;
    if (!window.confirm(t("removeConfirm", { topic: w.topic === PENDING_TOPIC ? t("pendingTopic") : w.topic }))) return;
    setDeleting(w.id);
    setDeleteError(null);
    try {
      const response = await fetch(`/api/weaknesses?id=${w.id}&course=${encodeURIComponent(courseId)}`, {
        method: "DELETE",
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(body?.error ?? t("removeFailed"));
      }
      onChanged();
    } catch (error) {
      setDeleteError(error instanceof Error ? error.message : t("removeFailed"));
    } finally {
      setDeleting(null);
    }
  };

  // tri intra-liste : plus sévère d'abord, puis récent.
  const bySeverity = (a: Weakness, b: Weakness) =>
    b.severity - a.severity || (b.loggedAt ?? "").localeCompare(a.loggedAt ?? "");

  // groupes par chapitre (thème) : blocs triés alpha, « Autres » (sans thème) en fin.
  const groups = (() => {
    const map = new Map<string, Weakness[]>();
    for (const w of rows) {
      const k = w.theme?.trim() || NO_THEME;
      if (!map.has(k)) map.set(k, []);
      map.get(k)!.push(w);
    }
    return [...map.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([k, ws]) => ({ theme: k === NO_THEME ? null : k, rows: ws.slice().sort(bySeverity) }));
  })();

  return (
    <section aria-labelledby={titleId}>
      {/* Titre, filtres et vue sur une ligne, posés sur le filet qui ouvre le tableau. */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line pb-2">
        <h2 id={titleId} className="mr-auto text-[0.875rem] font-semibold leading-[1.3] text-ink-1">{t("title")}</h2>
        {weaknesses.length > 0 && (
          <>
            <Segmented
              size="sm"
              label={t("filterLabel")}
              options={FILTERS.map((f) => ({ value: f.key, label: t(f.labelKey), count: count(f.key) }))}
              value={filter}
              onChange={setFilter}
            />
            {/* P-C : grouper par chapitre du plan (thème), en plus du filtre sévérité */}
            <Segmented
              variant="line"
              label={t("organize")}
              options={groupings}
              value={grouped ? "chapter" : "list"}
              onChange={(v) => setGrouped(v === "chapter")}
            />
          </>
        )}
      </div>
      {deleteError && <StatusLine tone="error" className="mt-3">{deleteError}</StatusLine>}

      {weaknesses.length === 0 ? (
        <EmptyState Icon={Target} title={t("emptyTitle")} hint={t("emptyHint")} className="mt-4" />
      ) : rows.length === 0 ? (
        <p className="px-2 py-8 text-center text-[0.875rem] text-ink-3">
          {t("filteredEmpty", { filter: t(FILTERS.find((f) => f.key === filter)?.labelKey ?? "filterAll").toLowerCase() })}
        </p>
      ) : grouped ? (
        groups.map((g, gi) => (
          <section key={g.theme ?? `__none-${gi}`}>
            <div className="flex items-baseline justify-between gap-3 border-b border-line px-2 pb-1.5 pt-5">
              <h3 className="min-w-0 text-[0.8125rem] font-semibold text-ink-1" lang={g.theme ? language : undefined}>{g.theme ?? t("noChapter")}</h3>
              <span className="font-data text-[0.8rem] tabular text-ink-3">{g.rows.length}</span>
            </div>
            <ul>
              {g.rows.map((w) => (
                <WeaknessRow key={w.id} w={w} level="h4" grouped deleting={deleting} onRemove={remove} language={language} />
              ))}
            </ul>
          </section>
        ))
      ) : (
        <ul>
          {rows.slice().sort(bySeverity).map((w) => (
            <WeaknessRow key={w.id} w={w} level="h3" deleting={deleting} onRemove={remove} language={language} />
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * Une ligne « faiblesse » : jauge, lacune, chapitre et documents reliés, actions. Quatre colonnes
 * dès 1024 px ; en dessous, la jauge puis tout le reste empilé dans la seconde colonne.
 * « S'entraîner » pré-remplit /entrainement avec le concept (× + éditable).
 */
function WeaknessRow({
  w,
  level: Title,
  grouped = false,
  deleting,
  onRemove,
  language,
}: {
  w: Weakness;
  /** h3 dans la liste, h4 sous un chapitre (h3) : l'ordre des titres reste continu. */
  level: "h3" | "h4";
  /** Sous un titre de chapitre : le chapitre n'est pas redit sur la ligne. */
  grouped?: boolean;
  deleting: number | null;
  onRemove: (w: Weakness) => void;
  language?: string;
}) {
  const t = useTranslations("weaknessBase");
  const labelsT = useTranslations("labels");
  const f = useFmt();
  const { course } = useCourse();
  const sev = SEVERITY[sevOf(w.severity)];
  const chips = relatedChips(w.related);
  const theme = grouped ? null : w.theme;
  const day = w.loggedAt ? f.date(w.loggedAt, "short") : null;
  const sourceKey = sourceLabelKey(w.source);
  const pending = w.topic === PENDING_TOPIC;
  const topic = pending ? t("pendingTopic") : w.topic;
  const pdf = w.screenshotUrl ? /\.pdf$/i.test(w.screenshotUrl) : false;
  const Attachment = pdf ? FileText : ImageIcon;
  return (
    <li className="grid grid-cols-[1rem_minmax(0,1fr)] items-start gap-x-3 gap-y-2 border-b border-line px-2 py-2.5 lg:grid-cols-[1rem_minmax(0,1fr)_minmax(0,15rem)_auto]">
      {/* La jauge est un dessin : le niveau est aussi écrit, pour qui ne la voit pas. */}
      <div className="pt-[0.1875rem]">
        <SeverityMeter level={sev.level} />
        <span className="sr-only">{labelsT(sev.labelKey)}</span>
      </div>

      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <Title className="text-[0.875rem] font-medium leading-[1.35] text-ink-1" lang={pending ? undefined : language}>{topic}</Title>
          {/* Pastille « Analysée » retirée (série 3) : seule l'exception reste signalée. */}
          {!w.analyzed && <Badge size="xs">{t("toAnalyze")}</Badge>}
        </div>
        {w.description && (
          <p className="mt-0.5 max-w-[65ch] text-[0.8125rem] leading-normal text-ink-2" lang={language}>{w.description}</p>
        )}
        <p className="mt-1 text-xs leading-normal text-ink-3">
          {sourceKey ? t(sourceKey) : w.source}
          {day ? ` · ${day}` : ""}
          {w.timesSeen > 1 ? ` · ${t("seen", { count: w.timesSeen })}` : ""}
          {w.screenshotUrl && (
            <>
              {" · "}
              <a
                href={w.screenshotUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-ink-2 underline decoration-line-strong underline-offset-2 transition-colors duration-quick hover:text-accent-hi hover:decoration-accent-hi"
              >
                <Attachment className="mr-1 inline size-3 align-[-0.125em]" strokeWidth={1.75} aria-hidden="true" />
                {pdf ? t("sourcePdf") : t("image")}
              </a>
            </>
          )}
        </p>
      </div>

      {/* Chapitre du plan, puis les documents du cours reliés à la lacune. */}
      {(chips.length > 0 || theme) && (
        <div className="col-start-2 min-w-0 text-xs leading-normal text-ink-3 lg:col-start-3">
          {theme && <p className="truncate text-ink-2" title={theme} lang={language}>{theme}</p>}
          {chips.map((c) => (
            <p key={c} className="truncate" title={c} lang={language}>{readableName(c, { courseCode: course?.code })}</p>
          ))}
        </div>
      )}

      <div className="col-start-2 flex items-center gap-1.5 lg:col-start-4 lg:self-center">
        <a
          href={`/entrainement?prefill=${encodeURIComponent(w.topic)}`}
          aria-label={t("trainOn", { topic })}
          className={cn(DOC_LINK, DOC_LINK_PLAIN)}
        >
          {t("train")}
          <ArrowUpRight className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
        </a>
        <IconButton
          onClick={() => onRemove(w)}
          disabled={deleting !== null}
          aria-label={t("remove", { topic })}
        >
          <Trash2 className="size-4" strokeWidth={1.75} aria-hidden="true" />
        </IconButton>
      </div>
    </li>
  );
}
