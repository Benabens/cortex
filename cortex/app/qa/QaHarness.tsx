"use client";

/**
 * /qa — Visual QA harness. Renders every UI/viz primitive in every state.
 * Not linked from the nav; used to audit rendering at all breakpoints.
 */

import { useState } from "react";
import {
  Play,
  Sparkles,
  Check,
  Search,
  Folder,
  Repeat2,
  CircleDot,
  CheckCircle2,
  AlertTriangle,
  ShieldAlert,
  Info,
  CircleDashed,
  X,
} from "lucide-react";
import { Button, IconButton } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { Alert, StatusLine } from "@/components/ui/Notice";
import { PageHeader } from "@/components/ui/PageHeader";
import { TwoPane, useTwoPaneWide } from "@/components/ui/TwoPane";
import { EmptyState, Field, Input, Panel, ProgressBar, Row, SectionHeader, Select, Skeleton, Textarea } from "@/components/ui/primitives";
import { Toggle } from "@/components/ui/Toggle";
import { Segmented } from "@/components/ui/Segmented";
import { RadialGauge } from "@/components/viz/RadialGauge";
import { WaffleGrid } from "@/components/viz/WaffleGrid";
import { WeightBar } from "@/components/viz/WeightBar";
import { OpportunityBar } from "@/components/viz/OpportunityBar";
import { SeverityMeter } from "@/components/viz/SeverityMeter";
import { Sparkline } from "@/components/viz/Sparkline";
import { ForgettingCurve } from "@/components/viz/ForgettingCurve";
import { cn } from "@/lib/ux/cn";
import { useTranslations } from "use-intl/react";

function QA({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="d2-card p-4 sm:p-5">
      <h2 className="mb-4 text-[0.875rem] font-semibold text-ink-1">{title}</h2>
      {children}
    </section>
  );
}

function Label({ children }: { children: React.ReactNode }) {
  return <span className="text-[0.75rem] text-ink-3">{children}</span>;
}

export function QaHarness() {
  const t = useTranslations("qa");
  const [t1, setT1] = useState(false);
  const [t2, setT2] = useState(true);
  const [t3, setT3] = useState(true);
  const [c1, setC1] = useState(false);
  const [c2, setC2] = useState(true);
  const [sl, setSl] = useState(50);
  const [seg, setSeg] = useState("section");
  const [segSm, setSegSm] = useState("list");
  const [pill, setPill] = useState("all");
  const [chip, setChip] = useState("annales");
  const [picked, setPicked] = useState<number | null>(null);
  // Grand écran : un élément est toujours ouvert ; téléphone : la liste d'abord.
  const wide = useTwoPaneWide();
  const shown = picked ?? (wide ? 2 : null);

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title={t("title")} description={t("description")} />

      {/* BUTTONS */}
      <QA title={t("buttonsTitle")}>
        <div className="space-y-4">
          {(["primary", "secondary", "ghost", "subtle", "danger"] as const).map((v) => (
            <div key={v} className="flex flex-wrap items-center gap-3">
              <span className="w-20 shrink-0 text-[0.75rem] text-ink-3">{v}</span>
              <Button variant={v} size="sm">{t("small")}</Button>
              <Button variant={v} size="md">{t("medium")}</Button>
              <Button variant={v} size="lg">{t("large")}</Button>
              <Button variant={v} size="md" disabled>{t("disabled")}</Button>
              <Button variant={v} size="md" loading>{t("loading")}</Button>
            </div>
          ))}
          <div className="flex flex-wrap items-center gap-3">
            <span className="w-20 shrink-0 text-[0.75rem] text-ink-3">{t("icons")}</span>
            <Button variant="primary"><Play className="size-4" fill="currentColor" aria-hidden="true" />{t("launch")}</Button>
            <Button variant="secondary"><Sparkles className="size-4" strokeWidth={1.75} aria-hidden="true" />{t("generate")}</Button>
          </div>
        </div>
      </QA>

      {/* SEGMENTED — le seul contrôle « une option parmi N » : glisse, s'étire, rebondit, se comprime à l'appui */}
      <QA title={t("segmentedTitle")}>
        <div className="flex flex-col items-start gap-4">
          <Segmented
            label={t("railDemo")}
            options={[
              { value: "section", label: t("bySection"), Icon: Folder },
              { value: "priority", label: t("byPriority"), Icon: Sparkles },
            ]}
            value={seg}
            onChange={setSeg}
          />
          <Segmented
            size="sm"
            label={t("compactRailDemo")}
            options={[
              { value: "list", label: t("list") },
              { value: "chapter", label: t("byChapter") },
              { value: "date", label: t("byDate") },
            ]}
            value={segSm}
            onChange={setSegSm}
          />
          <Segmented
            variant="pills"
            label={t("pillsDemo")}
            options={[
              { value: "all", label: t("all"), count: 12 },
              { value: "high", label: t("severe"), count: 4 },
              { value: "mid", label: t("average"), count: 6 },
              { value: "low", label: t("light"), count: 2 },
            ]}
            value={pill}
            onChange={setPill}
          />
          <Segmented
            variant="chips"
            label={t("chipsDemo")}
            options={[
              { value: "annales", label: t("pastExams"), count: 9 },
              { value: "cours", label: t("coursesPdf"), count: 14 },
              { value: "series", label: t("series"), count: 6 },
            ]}
            value={chip}
            onChange={setChip}
          />
        </div>
      </QA>

      {/* TOGGLES + CHECKBOX */}
      <QA title={t("togglesTitle")}>
        <div className="flex flex-wrap items-center gap-x-8 gap-y-4">
          <div className="flex items-center gap-2"><Toggle checked={t1} onChange={setT1} label={t("off")} /><Label>{t("off").toLowerCase()}</Label></div>
          <div className="flex items-center gap-2"><Toggle checked={t2} onChange={setT2} label={t("on")} /><Label>{t("on").toLowerCase()}</Label></div>
          <div className="flex items-center gap-2"><Toggle checked={t3} onChange={setT3} label={t("focus")} autoFocus /><Label>{t("focusAutofocus")}</Label></div>
          <div className="flex items-center gap-2"><Toggle checked={false} onChange={() => {}} label={t("disabledOff")} disabled /><Label>{t("disabledOff").toLowerCase()}</Label></div>
          <div className="flex items-center gap-2"><Toggle checked={true} onChange={() => {}} label={t("disabledOn")} disabled /><Label>{t("disabledOn").toLowerCase()}</Label></div>
        </div>
        <div className="mt-5 flex flex-wrap items-center gap-x-8 gap-y-4 border-t border-line pt-4">
          {[{ v: c1, set: setC1, l: "off" }, { v: c2, set: setC2, l: "on" }].map(({ v, set, l }) => (
            <button
              key={l}
              type="button"
              role="checkbox"
              aria-checked={v}
              onClick={() => set(!v)}
              className="flex min-h-11 items-center gap-2.5"
            >
              <span className={cn(
                "grid size-5 place-items-center rounded-xs border transition-colors",
                v ? "border-transparent bg-accent-deep text-white" : "border-line-strong bg-surface-2"
              )}>
                {v && <Check className="size-3.5" strokeWidth={3} />}
              </span>
              <Label>{t("checkbox", { state: l })}</Label>
            </button>
          ))}
          {/* Désactivée : la case s'efface, son libellé reste lisible (contraste AA). */}
          <span className="flex min-h-11 items-center gap-2.5">
            <span className="grid size-5 place-items-center rounded-xs border border-line-strong bg-surface-2 opacity-45" />
            <Label>{t("checkboxDisabled")}</Label>
          </span>
        </div>
      </QA>

      {/* BADGES */}
      <QA title={t("badgesTitle")}>
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="neutral" Icon={CircleDashed}>{t("neutral")}</Badge>
          <Badge tone="accent" Icon={Repeat2}>{t("accent")}</Badge>
          <Badge tone="info" Icon={CircleDot}>{t("info")}</Badge>
          <Badge tone="success" Icon={CheckCircle2}>{t("success")}</Badge>
          <Badge tone="warning" Icon={AlertTriangle}>{t("warning")}</Badge>
          <Badge tone="danger" Icon={ShieldAlert}>{t("danger")}</Badge>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Badge tone="accent" Icon={Info} size="xs">{t("sizeXs")}</Badge>
          <Badge tone="success" Icon={Check} size="sm">{t("sizeSm")}</Badge>
          <Badge tone="danger" Icon={ShieldAlert} emphasis>{t("emphasis")}</Badge>
        </div>
      </QA>

      {/* MESSAGES : l'erreur encadrée, l'attente de connexion, le résultat en une ligne */}
      <QA title={t("noticeTitle")}>
        <div className="grid gap-3 md:grid-cols-2">
          <Alert>{t("noticeDanger")}</Alert>
          <Alert offline>{t("noticeWarning")}</Alert>
          <StatusLine>{t("noticeOk")}</StatusLine>
          <StatusLine tone="error">{t("noticeDanger")}</StatusLine>
        </div>
        <div className="mt-3">
          <IconButton aria-label={t("close")}><X className="size-4" strokeWidth={1.75} aria-hidden="true" /></IconButton>
        </div>
      </QA>

      {/* CHAMPS : libellé au-dessus, aide et erreur dessous, reliés au champ par Field */}
      <QA title={t("inputsTitle")}>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <Field label={t("emptyPlaceholder")} hint={t("fieldHint")}>
            {(control) => <Input {...control} type="text" placeholder={t("searchTheme")} />}
          </Field>
          <Field label={t("filled")}>
            {(control) => <Input {...control} type="text" defaultValue={t("filledValue")} />}
          </Field>
          <Field label={t("error")} error={t("themeNotFound")}>
            {(control) => <Input {...control} type="text" defaultValue="???" />}
          </Field>
          <Field label={t("select")}>
            {(control) => (
              <Select {...control} defaultValue="section">
                <option value="section">{t("bySection")}</option>
                <option value="priority">{t("byPriority")}</option>
              </Select>
            )}
          </Field>
          <Field label={t("textarea")} className="md:col-span-2">
            {(control) => <Textarea {...control} rows={2} placeholder={t("pasteDiscussion")} />}
          </Field>
        </div>
      </QA>

      {/* SLIDER + STEPPER */}
      <QA title={t("sliderTitle")}>
        <div className="space-y-4">
          {[0, 50, 100].map((v) => (
            <div key={v} className="flex items-center gap-4">
              <span className="w-10 shrink-0 text-right font-data text-[0.85rem] tabular text-ink-2">{v}</span>
              <input type="range" min={0} max={100} defaultValue={v} aria-label={t("sliderAt", { value: v })}
                className="slider" style={{ ["--fill" as string]: `${v}%` }} />
            </div>
          ))}
          <div className="flex items-center gap-4">
            <span className="w-10 shrink-0 text-right font-data text-[0.85rem] tabular text-ink-2">{sl}</span>
            <input type="range" min={0} max={100} value={sl} onChange={(e) => setSl(Number(e.target.value))}
              aria-label={t("interactiveSlider")} className="slider" style={{ ["--fill" as string]: `${sl}%` }} />
          </div>
          <div className="flex items-center gap-3 border-t border-line pt-4">
            <Label>{t("stepper")}</Label>
            <div className="w-44 rounded-sm border border-line p-2">
              <div className="flex items-center justify-between">
                <button type="button" aria-label={t("decrease")} className="grid size-10 place-items-center rounded-xs border border-line bg-card text-ink-2 hover:bg-card-active hover:text-ink-1">−</button>
                <span className="font-data text-[1.25rem] font-medium tabular text-ink-1">4</span>
                <button type="button" aria-label={t("increase")} className="grid size-10 place-items-center rounded-xs border border-line bg-card text-ink-2 hover:bg-card-active hover:text-ink-1">+</button>
              </div>
            </div>
          </div>
        </div>
      </QA>

      {/* LIGNES : tableau (filets) et entrées de liste (deux panneaux) */}
      <QA title={t("rowsTitle")}>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="rounded-sm border border-line">
            <Row><Search className="size-4 shrink-0 text-ink-3" strokeWidth={1.75} aria-hidden="true" /><span className="min-w-0 flex-1 truncate">{t("defaultRow")}</span></Row>
            <Row href="/qa"><Search className="size-4 shrink-0 text-ink-3" strokeWidth={1.75} aria-hidden="true" /><span className="min-w-0 flex-1 truncate">{t("linkRow")}</span></Row>
            <Row selected><Search className="size-4 shrink-0 text-accent-hi" strokeWidth={1.75} aria-hidden="true" /><span className="min-w-0 flex-1 truncate">{t("selectedRow")}</span></Row>
          </div>
          <div className="w-56 max-w-full overflow-hidden rounded-sm border border-line p-3">
            <p className="truncate text-[0.875rem] text-ink-1">{t("truncation")}</p>
            <Label>{t("truncateToken")}</Label>
          </div>
        </div>
      </QA>

      {/* ÉTAT VIDE + SQUELETTE */}
      <QA title={t("emptyTitle")}>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <EmptyState Icon={Search} title={t("noResult")} hint={t("noResultHint")}>
            <Button variant="secondary" size="sm">{t("action")}</Button>
          </EmptyState>
          <div className="space-y-3 rounded-md border border-line p-4">
            <Skeleton className="h-5 w-2/3" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-5/6" />
            <div className="flex gap-3 pt-1">
              <Skeleton className="size-10" />
              <div className="flex-1 space-y-2"><Skeleton className="h-4 w-1/2" /><Skeleton className="h-3 w-1/3" /></div>
            </div>
          </div>
        </div>
      </QA>

      {/* PROGRESSION */}
      <QA title={t("progressTitle")}>
        <div className="space-y-3">
          {[0, 46, 100].map((v) => (
            <div key={v} className="flex items-center gap-3">
              <span className="w-12 shrink-0 text-right font-data text-[0.8rem] tabular text-ink-2">{v} %</span>
              <ProgressBar value={v / 100} label={t("valuePercent", { value: v })} />
            </div>
          ))}
          <ProgressBar value={0.46} thin />
        </div>
      </QA>

      {/* DATA-VIZ */}
      <QA title={t("gaugeTitle")}>
        <div className="grid grid-cols-1 gap-6 sm:grid-cols-3">
          {[0, 47, 100].map((v) => (
            <div key={v} className="grid place-items-center rounded-sm border border-line p-4">
              <RadialGauge value={v} label={t("mastery")} sublabel={t("valuePercent", { value: v })} size={140} />
            </div>
          ))}
        </div>
        <div className="mt-5 grid grid-cols-1 gap-6 sm:grid-cols-3">
          {[{ f: 0 }, { f: 18 }, { f: 36 }].map(({ f }) => (
            <div key={f} className="rounded-sm border border-line p-4">
              <Label>{f}/36</Label>
              <div className="mt-2"><WaffleGrid total={36} filled={f} columns={9} label={t("waffle", { filled: f })} /></div>
            </div>
          ))}
        </div>
      </QA>

      <QA title={t("vizTitle")}>
        <div className="space-y-3">
          {[0, 50, 100].map((v) => (
            <div key={v} className="flex items-center gap-3">
              <span className="w-12 shrink-0 text-right font-data text-[0.8rem] tabular text-ink-2">{v} %</span>
              <WeightBar pct={v} glow={v === 100} />
            </div>
          ))}
        </div>
        <div className="mt-5 space-y-3 border-t border-line pt-4">
          {[{ w: 16, m: 0 }, { w: 8, m: 50 }, { w: 4, m: 100 }].map(({ w, m }) => (
            <div key={`${w}-${m}`} className="flex items-center gap-3">
              <span className="w-24 shrink-0 text-right text-[0.75rem] text-ink-3">{t("weightMastery", { weight: w, mastery: m })}</span>
              <OpportunityBar weightPct={w} masteryPct={m} maxWeight={16} />
            </div>
          ))}
        </div>
        <div className="mt-5 flex flex-wrap items-center gap-8 border-t border-line pt-4">
          <div className="flex items-center gap-3"><SeverityMeter level={1} /><Label>{t("severityLight")}</Label></div>
          <div className="flex items-center gap-3"><SeverityMeter level={2} /><Label>{t("severityMedium")}</Label></div>
          <div className="flex items-center gap-3"><SeverityMeter level={3} /><Label>{t("severityHigh")}</Label></div>
        </div>
        <div className="mt-5 flex flex-wrap items-end gap-8 border-t border-line pt-4">
          <div><Label>{t("risingSparkline")}</Label><div className="mt-1"><Sparkline values={[40, 41, 43, 42, 45, 47]} /></div></div>
          <div><Label>{t("flatSparkline")}</Label><div className="mt-1"><Sparkline values={[50, 50, 50, 50, 50]} /></div></div>
          <div><Label>{t("forgettingCurve")}</Label><div className="mt-1"><ForgettingCurve width={220} height={80} /></div></div>
        </div>
      </QA>

      {/* PANEL + FOCUS CLIPPING */}
      <QA title={t("panelTitle")}>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <Panel interactive className="p-4">
            <SectionHeader title={t("interactivePanel")} hint={t("panelHint")} action={{ label: t("action"), href: "/qa" }} />
            <p className="text-[0.85rem] text-ink-2">{t("content")}</p>
          </Panel>
          <div className="overflow-hidden rounded-sm border border-line bg-surface-1 p-1.5">
            <div className="p-2">
              <span
                className="inline-flex rounded-xs"
                style={{ outline: "2px solid var(--color-accent-hi)", outlineOffset: 2 }}
              >
                <Button variant="secondary" size="sm">{t("simulatedRing")}</Button>
              </span>
            </div>
          </div>
        </div>
      </QA>

      {/* DEUX PANNEAUX : liste à gauche, détail à droite ; au téléphone la liste seule, puis le détail seul */}
      <QA title={t("twoPaneTitle")}>
        <TwoPane
          listLabel={t("twoPaneList")}
          detailLabel={shown == null ? t("twoPaneDetail") : t("item", { n: shown })}
          open={shown != null}
          onClose={() => setPicked(null)}
          backLabel={t("twoPaneBack")}
          header={<p className="font-display text-[1.5rem] font-medium leading-[1.1] text-ink-1">{t("twoPaneList")}</p>}
          list={
            <div className="grid gap-0.5">
              {[1, 2, 3, 4].map((n) => (
                <Row key={n} as="button" variant="item" selected={shown === n} onClick={() => setPicked(n)}>
                  {t("item", { n })}
                </Row>
              ))}
            </div>
          }
          detail={
            shown == null ? null : (
              <div className="grid gap-2 pb-2">
                <h3 className="text-[1rem] font-semibold">{t("item", { n: shown })}</h3>
                <p className="text-[0.875rem] leading-relaxed text-ink-2">{t("twoPaneBody")}</p>
              </div>
            )
          }
        />
      </QA>

      {/* GRAND TITRE (page Examens) : hors carte, le champ de points passe derrière le contenu */}
      <section aria-label={t("displayTitle")}>
        <PageHeader variant="display" title={t("displayTitle")} description={t("displayLead")}>
          <Button variant="primary">{t("launch")}</Button>
          <Button variant="ghost">{t("action")}</Button>
        </PageHeader>
      </section>
    </div>
  );
}
