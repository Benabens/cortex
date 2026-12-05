// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
"use client";

import { useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Search, TriangleAlert } from "lucide-react";
import type { AdminUserRow } from "@/lib/admin/snapshot";
import { cn } from "@/lib/ux/cn";

type Key = "email" | "createdAt" | "plan" | "country" | "lastActiveAt" | "generations" | "aiCostUsd" | "netRevenueUsd" | "marginUsd";
const COLUMNS: Array<{ key: Key; label: string; numeric?: boolean }> = [
  { key: "email", label: "Compte" },
  { key: "createdAt", label: "Inscrit" },
  { key: "plan", label: "Formule" },
  { key: "country", label: "Pays" },
  { key: "lastActiveAt", label: "Dernière activité" },
  { key: "generations", label: "Générations", numeric: true },
  { key: "aiCostUsd", label: "Coût IA", numeric: true },
  { key: "netRevenueUsd", label: "Encaissé", numeric: true },
  { key: "marginUsd", label: "Marge", numeric: true },
];
const PLAN = { pro_monthly: "Pro mensuel", pro_yearly: "Pro annuel" } as const;
const PAGE = 100;

const num = new Intl.NumberFormat("fr-CH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const day = (t: number | null) => (t === null ? "—" : new Date(t).toLocaleDateString("fr-CH", { day: "2-digit", month: "2-digit", year: "2-digit", timeZone: "UTC" }));

export function UsersTable({ users }: { users: AdminUserRow[] }) {
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<{ key: Key; desc: boolean }>({ key: "createdAt", desc: true });
  const [onlyLoss, setOnlyLoss] = useState(false);
  const [limit, setLimit] = useState(PAGE);
  const losses = users.filter((u) => u.loss).length;

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = users.filter((u) => (!onlyLoss || u.loss) && (!q || `${u.email ?? ""} ${u.id} ${u.country ?? ""}`.toLowerCase().includes(q)));
    const value = (u: AdminUserRow): string | number => {
      const v = u[sort.key];
      return v === null || v === undefined ? (typeof u.generations === "number" && ["email", "plan", "country"].includes(sort.key) ? "" : -Infinity) : v;
    };
    return filtered.sort((a, b) => {
      const x = value(a), y = value(b);
      const c = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), "fr");
      return sort.desc ? -c : c;
    });
  }, [users, query, sort, onlyLoss]);

  const toggle = (key: Key) => setSort((s) => (s.key === key ? { key, desc: !s.desc } : { key, desc: key !== "email" && key !== "country" && key !== "plan" }));

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <label className="relative flex min-w-0 flex-1 items-center sm:max-w-xs">
          <span className="sr-only">Chercher un compte</span>
          <Search className="pointer-events-none absolute left-2.5 size-4 text-ink-4" aria-hidden="true" />
          <input
            type="search" value={query} onChange={(e) => { setQuery(e.target.value); setLimit(PAGE); }} placeholder="E-mail, id ou pays"
            className="w-full rounded-md border border-line bg-surface-1 py-1.5 pl-8 pr-3 text-[0.85rem] text-ink-1 placeholder:text-ink-4 focus:border-accent"
          />
        </label>
        <label className="inline-flex cursor-pointer items-center gap-2 text-[0.8rem] text-ink-2">
          <input type="checkbox" checked={onlyLoss} onChange={(e) => setOnlyLoss(e.target.checked)} className="accent-[var(--color-danger)]" />
          En perte seulement ({losses})
        </label>
        <span className="ml-auto font-data text-[0.75rem] text-ink-3">{rows.length} / {users.length}</span>
      </div>
      <div className="overflow-x-auto rounded-lg border border-line">
        <table className="w-full min-w-[60rem] text-[0.8rem]">
          <thead className="bg-surface-1">
            <tr className="border-b border-line">
              {COLUMNS.map((c) => (
                <th key={c.key} scope="col" aria-sort={sort.key === c.key ? (sort.desc ? "descending" : "ascending") : "none"} className={cn("px-3 py-2 font-medium", c.numeric ? "text-right" : "text-left")}>
                  <button type="button" onClick={() => toggle(c.key)} className={cn("inline-flex items-center gap-1 text-ink-3 hover:text-ink-1", sort.key === c.key && "text-ink-1", c.numeric && "flex-row-reverse")}>
                    {c.label}
                    {sort.key === c.key && (sort.desc ? <ArrowDown className="size-3" aria-hidden="true" /> : <ArrowUp className="size-3" aria-hidden="true" />)}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.slice(0, limit).map((u) => (
              <tr key={u.id} className={cn("hover:bg-surface-1", u.loss && "bg-[color-mix(in_oklch,var(--color-danger)_9%,transparent)]")}>
                <td className="max-w-[16rem] px-3 py-2">
                  <div className="truncate text-ink-1" title={u.email ?? u.id}>{u.email ?? <span className="text-ink-4">{u.id}</span>}</div>
                  <div className="text-[0.7rem] text-ink-4">
                    {[u.owner ? "propriétaire" : null, u.method === "google" ? "Google" : u.method === "email" ? "e-mail" : u.method, u.mcp ? "MCP" : null].filter(Boolean).join(" · ")}
                  </div>
                </td>
                <td className="whitespace-nowrap px-3 py-2 font-data text-ink-2" title={u.createdEstimated ? "Date estimée (première trace)" : undefined}>
                  {day(u.createdAt)}{u.createdEstimated && <span className="text-ink-4">*</span>}
                </td>
                <td className="whitespace-nowrap px-3 py-2 text-ink-2">{u.plan ? PLAN[u.plan] : <span className="text-ink-4">Gratuit</span>}</td>
                <td className="px-3 py-2 font-data text-ink-2">{u.country ?? <span className="text-ink-4">—</span>}</td>
                <td className="whitespace-nowrap px-3 py-2 font-data text-ink-2">{day(u.lastActiveAt)}</td>
                <td className="px-3 py-2 text-right font-data text-ink-1">{u.generations}</td>
                <td className="px-3 py-2 text-right font-data text-ink-2">{num.format(u.aiCostUsd)}</td>
                <td className="px-3 py-2 text-right font-data text-ink-2">{num.format(u.netRevenueUsd)}</td>
                <td className={cn("whitespace-nowrap px-3 py-2 text-right font-data", u.loss ? "font-semibold text-danger" : "text-ink-1")}>
                  {u.loss && <TriangleAlert className="mr-1 inline size-3.5 align-[-2px]" aria-label="En perte" />}
                  {num.format(u.marginUsd)}
                </td>
              </tr>
            ))}
            {!rows.length && (
              <tr><td colSpan={COLUMNS.length} className="px-3 py-6 text-center text-ink-3">Aucun compte ne correspond.</td></tr>
            )}
          </tbody>
        </table>
      </div>
      <div className="flex items-center justify-between text-[0.75rem] text-ink-3">
        <span>Montants en dollars. * date d’inscription estimée.</span>
        {rows.length > limit && (
          <button type="button" onClick={() => setLimit((l) => l + PAGE)} className="rounded-md border border-line px-3 py-1 text-ink-2 hover:text-ink-1">
            Afficher {Math.min(PAGE, rows.length - limit)} de plus
          </button>
        )}
      </div>
    </div>
  );
}
