"use client";

/* eslint-disable react-hooks/set-state-in-effect -- les facettes et la sélection se réinitialisent avec la requête courante */

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ArrowUpRight, Search, X } from "lucide-react";
import { useApi, useCourse } from "@/lib/ux/api";
import { readableName } from "@/lib/ux/file-name";
import { SUGGEST, metaFor, hitHref, snippetParts, type SearchResp, type Hit } from "@/lib/ux/search";

import { Button } from "@/components/ui/Button";
import { LoadError } from "@/components/ui/LoadError";
import { EmptyState, Input, Skeleton } from "@/components/ui/primitives";
import { Segmented } from "@/components/ui/Segmented";
import { cn } from "@/lib/ux/cn";
import { useTranslations } from "use-intl/react";

const MIN_CHARS = 2;
/** Valeur de l'option « Tous » (aucun type de source ne peut s'appeler ainsi). */
const ALL_TYPES = "__tous__";

/** Segment « … » du snippet FTS → <mark>. */
function Snippet({ text }: { text: string }) {
  const parts = useMemo(() => snippetParts(text), [text]);
  return (
    <>
      {parts.map((p, i) =>
        p.hit ? (
          <mark
            key={i}
            className="rounded-xs bg-[color-mix(in_oklch,var(--color-accent)_30%,transparent)] px-0.5 text-ink-1"
          >
            {p.text}
          </mark>
        ) : (
          <span key={i}>{p.text}</span>
        )
      )}
    </>
  );
}

/** Recherche full-text RÉELLE sur tout le corpus du cours (GET /api/search?q=). */
export function SearchExperience() {
  const t = useTranslations("searchExperience");
  const { courseId, course } = useCourse();
  const language = course?.language || undefined; // "" = langue pas encore détectée : pas de lang vide
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const groupId = useId();

  const [query, setQuery] = useState("");
  const [debounced, setDebounced] = useState("");
  const [activeType, setActiveType] = useState<string | null>(null);
  const [selected, setSelected] = useState(0);

  // Recherche live, débouncée (250 ms), dès 2 caractères.
  useEffect(() => {
    const t = setTimeout(() => setDebounced(query.trim()), 250);
    return () => clearTimeout(t);
  }, [query]);

  const active = debounced.length >= MIN_CHARS;
  const { data, loading, error, refetch } = useApi<SearchResp>(
    active ? `/api/search?q=${encodeURIComponent(debounced)}` : null
  );

  const groups = useMemo(() => {
    if (!data) return [];
    return activeType ? data.groups.filter((g) => g.sourceType === activeType) : data.groups;
  }, [data, activeType]);

  // Liste plate ordonnée pour la navigation clavier (l'index traverse les groupes).
  const flat: Hit[] = useMemo(() => groups.flatMap((g) => g.hits), [groups]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);
  useEffect(() => {
    setSelected(0);
  }, [debounced, activeType, courseId]);
  useEffect(() => {
    setActiveType(null);
  }, [debounced, courseId]);

  // clavier : focus (⌘K / "/", raccourcis fonctionnels mais plus affichés), naviguer (↑↓), ouvrir (↵), effacer (Échap)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = document.activeElement === inputRef.current;
      if (((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") || (e.key === "/" && !typing)) {
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
        return;
      }
      if (!typing) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSelected((s) => Math.min(Math.max(0, flat.length - 1), s + 1));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setSelected((s) => Math.max(0, s - 1));
      } else if (e.key === "Enter" && !loading && query.trim() === debounced && flat[selected]) {
        e.preventDefault();
        window.open(hitHref(courseId, flat[selected]), "_blank", "noopener");
      } else if (e.key === "Escape") {
        if (query) {
          e.preventDefault();
          setQuery("");
        } else {
          inputRef.current?.blur();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [flat, selected, query, debounced, courseId, loading]);

  useEffect(() => {
    const node = listRef.current?.querySelector<HTMLElement>(`[data-idx="${selected}"]`);
    node?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  const suggestions = SUGGEST[courseId] ?? [];
  const shownCount = flat.length;

  return (
    <div className="flex flex-col gap-4">
      {/* Le champ en tête : celui du kit, une loupe devant, la croix pour effacer. */}
      <div className="relative max-w-[40rem]">
        <Search
          className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-3"
          strokeWidth={1.75}
          aria-hidden="true"
        />
        <Input
          ref={inputRef}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          type="text"
          role="searchbox"
          aria-label={t("label")}
          placeholder={t("placeholder")}
          autoComplete="off"
          spellCheck={false}
          // Retraits de la loupe et de la croix : `pl-*` et `pr-*` précisent le `px-3` du champ du kit
          // (propriétés distinctes, comme le `pr-9` de son `Select`).
          className={cn("truncate pl-9", query && "pr-11")}
        />
        {query && (
          <button
            type="button"
            onClick={() => {
              setQuery("");
              inputRef.current?.focus();
            }}
            aria-label={t("clear")}
            className="absolute right-0 top-0 grid h-full w-11 place-items-center rounded-sm text-ink-3 transition-colors duration-quick hover:text-ink-1"
          >
            <X className="size-4" strokeWidth={1.75} aria-hidden="true" />
          </button>
        )}
      </div>

      {/* Avant toute requête : les suggestions du cours, des étiquettes qui remplissent le champ. */}
      {!active && suggestions.length > 0 && (
        <section aria-label={t("suggestions")}>
          <ul className="flex flex-wrap gap-2">
            {suggestions.map((s) => (
              <li key={s}>
                <button
                  type="button"
                  onClick={() => {
                    setQuery(s);
                    inputRef.current?.focus();
                  }}
                  className="inline-flex h-[1.875rem] items-center rounded-xs border border-line-strong px-2.5 text-[0.8125rem] text-ink-2 transition-colors duration-quick hover:bg-card hover:text-ink-1 pointer-coarse:h-10"
                >
                  <span lang={language}>{s}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Filtres par type (les groupes réels renvoyés par le back) et compteur. */}
      {active && data && data.groups.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <Segmented
            variant="chips"
            size="sm"
            label={t("filter")}
            options={[
              { value: ALL_TYPES, label: t("all"), count: data.total },
              ...data.groups.map((g) => {
                const meta = metaFor(g.sourceType);
                return { value: g.sourceType, label: t(meta.labelKey), count: g.hits.length, Icon: meta.Icon };
              }),
            ]}
            value={activeType ?? ALL_TYPES}
            onChange={(v) => setActiveType(v === ALL_TYPES ? null : v)}
          />
          <p className="text-[0.8125rem] text-ink-3" aria-live="polite">
            {t.rich("results", {
              count: shownCount,
              query: debounced,
              num: (v) => <span className="font-data tabular font-medium text-ink-1">{v}</span>,
            })}
          </p>
        </div>
      )}

      {/* Résultats : rien tant que la requête est trop courte. */}
      {!active ? null : loading ? (
        <div role="status" aria-busy="true" aria-label={t("loading")} className="border-t border-line">
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className="grid grid-cols-[1rem_minmax(0,1fr)] items-center gap-x-3 border-b border-line px-2 py-3 xl:grid-cols-[1rem_minmax(0,1fr)_minmax(0,2fr)]">
              <Skeleton className="size-4 rounded-xs" />
              <Skeleton className="h-3.5 w-2/3 max-w-[16rem]" />
              <Skeleton className="col-start-2 mt-2 h-3 w-5/6 xl:col-start-3 xl:mt-0" />
            </div>
          ))}
        </div>
      ) : error ? (
        <LoadError title={t("failed")} hint={t("failedHint")} onRetry={refetch} />
      ) : flat.length === 0 ? (
        <EmptyState
          Icon={Search}
          title={t("empty", { query: debounced })}
          hint={activeType ? t("emptyFiltered") : t("emptyHint")}
        >
          {activeType && (
            <Button variant="secondary" size="sm" onClick={() => setActiveType(null)}>
              {t("removeFilter")}
            </Button>
          )}
        </EmptyState>
      ) : (
        <div ref={listRef} className="flex flex-col gap-5">
          {(() => {
            let idx = -1;
            return groups.map((g) => {
              const headingId = `${groupId}-${g.sourceType}`;
              return (
                <section key={g.sourceType} aria-labelledby={headingId}>
                  <h2 id={headingId} className="flex items-baseline gap-2 px-2 pb-2 text-[0.8125rem] font-medium leading-[1.3] text-ink-2">
                    {t(metaFor(g.sourceType).labelKey)}
                    <span className="font-data tabular text-[0.8rem] font-normal text-ink-3">{g.hits.length}</span>
                  </h2>
                  <ul className="border-t border-line">
                    {g.hits.map((h) => {
                      idx += 1;
                      const i = idx;
                      const meta = metaFor(h.sourceType);
                      const isSel = i === selected;
                      return (
                        <li key={`${h.itemId}-${i}`} className="border-b border-line">
                          {/* Le titre, puis l'aperçu du passage : dessous au téléphone, en colonne dès 1280 px. */}
                          <a
                            href={hitHref(courseId, h)}
                            target="_blank"
                            rel="noopener noreferrer"
                            data-idx={i}
                            onMouseMove={() => setSelected(i)}
                            className={cn(
                              "grid min-h-11 grid-cols-[1rem_minmax(0,1fr)_auto] items-start gap-x-3 gap-y-1 px-2 py-2.5 transition-colors duration-quick xl:grid-cols-[1rem_minmax(0,1fr)_minmax(0,2fr)_auto] xl:items-center",
                              isSel ? "bg-card-active" : "hover:bg-card"
                            )}
                          >
                            <meta.Icon className="mt-[0.1875rem] size-4 text-ink-3 xl:mt-0" strokeWidth={1.75} aria-hidden="true" />
                            <span className="min-w-0 break-words text-[0.875rem] font-medium leading-[1.4] text-ink-1">
                              <span className="sr-only">{t("srType", { type: t(meta.labelKey) })}</span>
                              <span lang={language}>{hitTitle(h.title, course?.code)}</span>
                            </span>
                            <span
                              className="col-start-2 row-start-2 line-clamp-2 min-w-0 break-words text-[0.8125rem] leading-[1.45] text-ink-3 xl:col-start-3 xl:row-start-1"
                              lang={language}
                            >
                              <Snippet text={h.snippet} />
                            </span>
                            <span
                              className={cn(
                                "col-start-3 row-start-1 flex items-center gap-1 text-[0.75rem] leading-[1.4] xl:col-start-4",
                                isSel ? "text-ink-1" : "text-ink-3"
                              )}
                            >
                              <span className={cn("hidden md:inline", !isSel && "md:invisible")} aria-hidden="true">
                                {t("open")}
                              </span>
                              <ArrowUpRight className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                              <span className="sr-only">{t("newTab")}</span>
                            </span>
                          </a>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              );
            });
          })()}
        </div>
      )}
    </div>
  );
}

/** « DEMO-101_practice_final — p.3 » → « Practice final, p. 3 » : le nom lisible du document, puis sa page. */
function hitTitle(title: string, courseCode: string | undefined) {
  const m = title.match(/^(.*?)\s+—\s+p\.(\d+)$/);
  const name = readableName(m ? m[1] : title, { courseCode });
  return m ? `${name}, p. ${m[2]}` : name;
}
