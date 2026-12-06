// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Download, Play } from "lucide-react";
import { useModKey } from "@/components/admin/mod-key";
import { Button } from "@/components/ui/Button";
import { resultCsv } from "@/lib/admin/csv";
import { f } from "@/lib/admin/present";
import type { SqlPreset } from "@/lib/admin/sql-presets";
import type { ExposedTable, SqlOutcome, SqlResult } from "@/lib/admin/sql-run";
import { cn } from "@/lib/ux/cn";

const STAGE: Record<Extract<SqlOutcome, { ok: false }>["stage"], string> = {
  guard: "Refusée avant d'atteindre la base",
  plan: "Refusée sur le plan de Postgres",
  database: "La base a refusé la requête",
  limit: "Résultat trop large pour la console",
};

type View = { kind: "idle" } | { kind: "done"; outcome: SqlOutcome } | { kind: "failed"; text: string };

const plural = (n: number, one: string, many: string) => `${f.number(n, 0)} ${n > 1 ? many : one}`;

/** Une colonne est numérique si toutes ses valeurs non nulles sont des nombres : alignée à droite. */
const numericColumns = (r: SqlResult) =>
  r.columns.map((_, i) => r.rows.some((row) => row[i] !== null) && r.rows.every((row) => row[i] === null || typeof row[i] === "number"));

export function SqlConsole({ initial, presets, schema, urlMax }: {
  initial: string;
  presets: SqlPreset[];
  schema: ExposedTable[] | null;
  urlMax: number;
}) {
  const [sql, setSql] = useState(initial);
  const [view, setView] = useState<View>({ kind: "idle" });
  const [pending, setPending] = useState(false);
  const editor = useRef<HTMLTextAreaElement>(null);
  const inflight = useRef<AbortController | null>(null);
  const exemple = useSearchParams()?.get("exemple") ?? null;
  const mod = useModKey();

  const run = useCallback(async (text: string) => {
    if (!text.trim()) return;
    inflight.current?.abort();
    const ctl = new AbortController();
    inflight.current = ctl;
    setPending(true);
    // Le SQL reste dans l'adresse (retour arrière, lien à reprendre) tant qu'il est court.
    const url = text.length <= urlMax ? `${location.pathname}?sql=${encodeURIComponent(text)}` : location.pathname;
    window.history.replaceState(null, "", url);
    try {
      const res = await fetch("/api/admin/sql", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sql: text }),
        signal: ctl.signal,
      });
      const out = (await res.json().catch(() => null)) as (SqlOutcome & { error?: string }) | null;
      if ((res.ok || res.status === 422) && out && "ok" in out) setView({ kind: "done", outcome: out });
      else setView({ kind: "failed", text: out?.error ?? `Refusé (${res.status}).` });
    } catch (e) {
      if ((e as Error).name === "AbortError") return;
      setView({ kind: "failed", text: "La console n'a pas répondu : réseau coupé ou serveur en redémarrage." });
    } finally {
      if (inflight.current === ctl) setPending(false);
    }
  }, [urlMax]);

  // Un exemple demandé par l'adresse (palette ⌘K, même depuis cette page) remplit l'éditeur et part
  // tout de suite ; l'adresse passe ensuite à `?sql=`, si bien que redemander le même exemple relance.
  const asked = exemple ? presets.find((x) => x.id === exemple) : undefined;
  const [shown, setShown] = useState<string | null>(null);
  if ((asked?.id ?? null) !== shown) {
    setShown(asked?.id ?? null);
    if (asked) setSql(asked.sql);
  }
  useEffect(() => {
    if (!asked) return;
    // Hors du rendu de l'effet ; le double montage du mode strict annule le premier envoi.
    const id = setTimeout(() => void run(asked.sql), 0);
    return () => clearTimeout(id);
  }, [asked, run]);

  const pick = (text: string) => {
    setSql(text);
    void run(text);
    editor.current?.focus();
  };

  const result = view.kind === "done" && view.outcome.ok ? view.outcome.result : null;
  const download = () => {
    if (!result) return;
    const blob = new Blob([resultCsv(result.columns, result.rows)], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `cortex-requete-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_17rem]">
      <div className="flex min-w-0 flex-col gap-4">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void run(sql);
          }}
          className="flex flex-col gap-2"
        >
          <label htmlFor="sql-editor" className="sr-only">Requête SQL</label>
          <textarea
            id="sql-editor"
            ref={editor}
            value={sql}
            onChange={(e) => setSql(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                void run(sql);
              }
            }}
            rows={9}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            placeholder={"SELECT plan, count(*)\nFROM subscriptions\nGROUP BY plan"}
            data-focus-parent
            className="min-h-40 w-full resize-y rounded-md border border-line bg-surface-1 px-3.5 py-3 font-mono text-[0.8rem] leading-relaxed text-ink-1 placeholder:text-ink-3 focus:border-accent focus:outline-none"
          />
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <Button type="submit" variant="primary" size="sm" loading={pending} disabled={!sql.trim()}>
              <Play className="size-3.5" strokeWidth={2.25} aria-hidden="true" />
              Exécuter
            </Button>
            <kbd className="rounded border border-line px-1.5 py-0.5 font-data text-[0.7rem] text-ink-3">{mod} ↵</kbd>
            <p aria-live="polite" className="min-w-0 flex-1 text-[0.8rem] text-ink-3">
              {pending ? "Lecture…" : result ? `${plural(result.rows.length, "ligne", "lignes")} · ${result.ms} ms` : ""}
            </p>
            {result && result.rows.length > 0 && (
              <Button type="button" variant="ghost" size="sm" onClick={download}>
                <Download className="size-3.5" strokeWidth={2} aria-hidden="true" />
                CSV
              </Button>
            )}
          </div>
        </form>

        <Outcome view={view} mod={mod} />
      </div>

      <aside className="flex min-w-0 flex-col gap-6" aria-label="Exemples et tables">
        <section aria-labelledby="sql-presets">
          <h2 id="sql-presets" className="mb-2 text-[0.85rem] font-semibold text-ink-1">Exemples</h2>
          <ul className="flex flex-col">
            {presets.map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  onClick={() => pick(p.sql)}
                  className="w-full rounded-sm px-2 py-1.5 text-left text-[0.8rem] leading-snug text-ink-2 transition-colors duration-150 hover:bg-surface-2 hover:text-ink-1"
                >
                  {p.title}
                </button>
              </li>
            ))}
          </ul>
        </section>

        <section aria-labelledby="sql-tables">
          <h2 id="sql-tables" className="mb-2 text-[0.85rem] font-semibold text-ink-1">
            Tables {schema && <span className="font-data font-normal text-ink-3">{schema.length}</span>}
          </h2>
          {schema === null ? (
            <p className="text-[0.8rem] leading-relaxed text-ink-3">Schéma illisible : la base n&apos;a pas répondu. Les requêtes restent possibles.</p>
          ) : (
            <ul className="flex flex-col">
              {schema.map((t) => (
                <li key={t.name}>
                  <details className="group rounded-sm">
                    <summary className="flex cursor-pointer list-none items-baseline justify-between gap-2 rounded-sm px-2 py-1 font-mono text-[0.75rem] text-ink-2 transition-colors duration-150 hover:bg-surface-2 hover:text-ink-1 group-open:text-ink-1 [&::-webkit-details-marker]:hidden">
                      <span>{t.name}</span>
                      <span className="text-[0.7rem] text-ink-3" aria-label={`${t.columns.length} colonnes`}>{t.columns.length}</span>
                    </summary>
                    <div className="px-2 pt-1 pb-3">
                      <p className="text-[0.75rem] leading-relaxed text-ink-3">{t.about}</p>
                      <p className="mt-1.5 font-mono text-[0.7rem] leading-relaxed break-words text-ink-2">{t.columns.join(", ")}</p>
                      <button
                        type="button"
                        onClick={() => {
                          setSql(`SELECT *\nFROM ${t.name}\nLIMIT 50`);
                          editor.current?.focus();
                        }}
                        className="mt-1.5 text-[0.75rem] text-accent-hi underline-offset-2 hover:underline"
                      >
                        Écrire un SELECT
                      </button>
                    </div>
                  </details>
                </li>
              ))}
            </ul>
          )}
        </section>
      </aside>
    </div>
  );
}

function Outcome({ view, mod }: { view: View; mod: string }) {
  if (view.kind === "idle") {
    return (
      <p className="rounded-md border border-dashed border-line px-4 py-8 text-center text-[0.8rem] text-ink-3">
        Choisis un exemple ou écris une requête, puis {mod} ↵.
      </p>
    );
  }
  const outcome = view.kind === "done" ? view.outcome : null;
  if (!outcome?.ok) {
    const title = outcome ? STAGE[outcome.stage] : "Requête pas partie";
    const text = outcome ? outcome.reason : view.kind === "failed" ? view.text : "";
    return (
      <div role="alert" className="rounded-md border border-danger/40 bg-danger/10 px-4 py-3">
        <p className="text-[0.85rem] font-semibold text-ink-1">{title}</p>
        <p className="mt-1 font-mono text-[0.75rem] leading-relaxed break-words whitespace-pre-wrap text-ink-2">{text}</p>
      </div>
    );
  }
  const r = outcome.result;
  if (!r.rows.length) {
    return (
      <p className="rounded-md border border-line px-4 py-6 text-center text-[0.8rem] text-ink-3">
        Aucune ligne. Colonnes : <span className="font-data text-ink-2">{r.columns.join(", ") || "aucune"}</span>
      </p>
    );
  }
  const numeric = numericColumns(r);
  return (
    <div className="flex flex-col gap-2">
      {r.truncated && (
        <p className="text-[0.8rem] text-warning">
          Les {r.rows.length} premières lignes seulement : ajoute un LIMIT ou affine le WHERE pour voir la suite.
        </p>
      )}
      <div className="max-h-[70vh] overflow-auto rounded-md border border-line bg-surface-1" tabIndex={0} role="region" aria-label="Résultat de la requête">
        <table className="w-full border-separate border-spacing-0 text-[0.8rem]">
          <thead>
            <tr>
              {r.columns.map((c, i) => (
                <th
                  key={i}
                  scope="col"
                  className={cn(
                    "sticky top-0 border-b border-line bg-surface-2 px-3 py-2 font-mono text-[0.72rem] font-medium whitespace-nowrap text-ink-2",
                    numeric[i] ? "text-right" : "text-left",
                  )}
                >
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {r.rows.map((row, k) => (
              <tr key={k} className="hover:bg-surface-2/60">
                {row.map((v, i) => (
                  <td
                    key={i}
                    className={cn(
                      "border-b border-line/60 px-3 py-1.5 align-top",
                      numeric[i] ? "text-right font-data tabular-nums whitespace-nowrap" : "max-w-[48ch] break-words whitespace-pre-wrap",
                      v === null ? "text-ink-4" : "text-ink-1",
                    )}
                  >
                    {v === null ? "NULL" : String(v)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
