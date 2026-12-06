// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { BadgeDollarSign, BookPlus, CircleAlert, Flag, Plug, Sparkles, UserPlus, type LucideIcon } from "lucide-react";
import type { ActivityEvent, ActivityKind } from "@/lib/admin/activity";
import { kindLabel } from "@/lib/admin/labels";
import { fmt } from "@/lib/i18n/format";
import { cn } from "@/lib/ux/cn";

const f = fmt("fr");
const POLL_MS = 20_000;
const MAX = 60;

const ICONS: Record<ActivityKind, LucideIcon> = {
  signup: UserPlus, payment: BadgeDollarSign, generation: Sparkles, failure: CircleAlert, mcp: Plug, course: BookPlus, report: Flag,
};

function describe(e: ActivityEvent): string {
  const via = e.via === "mcp" ? " · assistant" : e.via === "web" ? " · web" : "";
  switch (e.kind) {
    case "signup": return "inscription";
    case "payment": return `paiement ${e.amount ? f.money(e.amount.cents, e.amount.currency) : ""} TTC · ${e.payment === "pack" ? "pack" : "abonnement"}`;
    case "generation": return `${kindLabel(e.jobType ?? "")} lancé${via}`;
    case "failure": return `échec ${kindLabel(e.jobType ?? "")}${via}`;
    case "mcp": return `assistant connecté${e.client ? ` · ${e.client}` : ""}`;
    case "course": return "cours créé";
    case "report": return `signalement${e.reportKind ? ` · ${e.reportKind}` : ""}`;
  }
}

function when(t: number, now: number): string {
  const sameDay = f.date(t, "short") === f.date(now, "short");
  return sameDay ? f.time(t) : `${f.date(t, "short")} ${f.time(t)}`;
}

/**
 * Fil d'activité en direct : relit /api/admin/activity toutes les 20 s (le cache des faits a le
 * même âge), seulement onglet visible ; à son retour, relit tout de suite. Les nouveaux
 * événements entrent par le haut, en fondu court (aucun mouvement si l'animation est réduite).
 */
export function ActivityFeed({ initial, generatedAt }: { initial: ActivityEvent[]; generatedAt: number }) {
  const [events, setEvents] = useState(initial);
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const [status, setStatus] = useState<{ ok: boolean; at: number }>({ ok: true, at: generatedAt });
  const known = useRef(new Set(initial.map((e) => e.id)));

  const poll = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/activity", { cache: "no-store" });
      if (!res.ok) throw new Error(String(res.status));
      const body = (await res.json()) as { events: ActivityEvent[]; generatedAt: number };
      // Fusion par identifiant, puis tri par date : un événement daté en retard prend sa place.
      const added = body.events.filter((e) => !known.current.has(e.id));
      if (added.length) {
        for (const e of added) known.current.add(e.id);
        setFresh(new Set(added.map((e) => e.id)));
        setEvents((cur) => [...added, ...cur].sort((a, b) => b.at - a.at || a.id.localeCompare(b.id)).slice(0, MAX));
      }
      setStatus({ ok: true, at: body.generatedAt });
    } catch {
      setStatus((s) => ({ ok: false, at: s.at }));
    }
  }, []);

  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void poll();
    }, POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") void poll();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [poll]);

  return (
    <section aria-labelledby="fil" className="flex min-h-0 flex-col">
      <div className="flex items-baseline justify-between gap-3">
        <h2 id="fil" className="text-[0.9rem] font-semibold text-ink-1">Activité</h2>
        <p className="flex items-center gap-1.5 text-[0.75rem] text-ink-4" suppressHydrationWarning>
          <span aria-hidden="true" className={cn("size-1.5 rounded-full", status.ok ? "bg-success" : "bg-warning")} />
          {status.ok ? `en direct · ${f.time(status.at)}` : "hors ligne · nouvel essai dans 20 s"}
        </p>
      </div>
      {events.length === 0 ? (
        <p className="mt-4 text-[0.85rem] text-ink-3">Aucune activité de compte client pour l’instant. Les inscriptions, paiements et générations apparaîtront ici.</p>
      ) : (
        <ol className="mt-3 flex flex-col" aria-live="polite" aria-relevant="additions">
          {events.map((e) => {
            const Icon = ICONS[e.kind];
            return (
              <li
                key={e.id}
                className={cn(
                  "flex items-start gap-3 border-b border-line-soft py-2.5 last:border-b-0 transition-[opacity,translate] duration-200 ease-[var(--ease-out-quint)] motion-reduce:transition-opacity",
                  fresh.has(e.id) && "starting:-translate-y-1 starting:opacity-0",
                )}
              >
                <Icon className={cn("mt-0.5 size-4 shrink-0", e.kind === "failure" ? "text-danger-hi" : e.kind === "payment" ? "text-emerald-hi" : "text-ink-3")} strokeWidth={2} aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[0.8rem] text-ink-1">{e.email ?? e.userId}</p>
                  <p className="text-[0.8rem] text-ink-3">{describe(e)}</p>
                  {/* Le code sur sa ligne : collé au texte, il coupait « Examen écrit » en deux. */}
                  {e.kind === "failure" && e.code && <code className="block truncate font-mono text-[0.7rem] text-ink-4">{e.code}</code>}
                </div>
                <time dateTime={new Date(e.at).toISOString()} className="shrink-0 font-data text-[0.75rem] text-ink-4" suppressHydrationWarning>
                  {when(e.at, status.at)}
                </time>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
