// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
/**
 * CONSOLE ADMIN — les commandes de la palette ⌘K et la séquence clavier « g » + lettre. Pur : la
 * palette (components/admin/CommandPalette) n'y ajoute que l'affichage et la recherche d'un compte.
 */
import { ADMIN_NAV, type AdminPath } from "./nav";
import { DEFAULT_PERIOD, PERIOD_FULL, PERIOD_KEYS } from "./period";
import { keptQuery } from "./url-state";

export type CommandRun =
  | { kind: "href"; href: string }
  | { kind: "external"; href: string }
  | { kind: "refresh" }
  | { kind: "help" };
export type CommandGroup = "Pages" | "Période" | "Actions" | "Requêtes" | "Comptes" | "Outils externes";
export type Command = { id: string; group: CommandGroup; label: string; keywords?: string; hint?: string; run: CommandRun };

type Input = {
  pathname: string;
  search: string;
  tools: Array<{ label: string; href: string }>;
  presets: Array<{ id: string; title: string }>;
};

/** Minuscules sans accents : « Rétention » se trouve en tapant « retention ». */
export const fold = (s: string) => s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

const pageOf = (pathname: string) =>
  ADMIN_NAV.find((n) => (n.href === "/admin" ? pathname === "/admin" : pathname === n.href));

/** Une page de la console avec la période et la comparaison de l'adresse actuelle, comme la barre latérale. */
export function pageHref(href: AdminPath, search: string): string {
  const params = new URLSearchParams(search);
  const kept = keptQuery((k) => params.get(k), ["p", "cmp"]).toString();
  return kept ? `${href}?${kept}` : href;
}

export function buildCommands({ pathname, search, tools, presets }: Input): Command[] {
  const params = new URLSearchParams(search);
  const out: Command[] = ADMIN_NAV.map((n) => ({
    id: `page:${n.href}`, group: "Pages", label: n.label, hint: `G ${n.key.toUpperCase()}`, run: { kind: "href", href: pageHref(n.href, search) },
  }));

  if (pageOf(pathname)?.period) {
    for (const k of PERIOD_KEYS) {
      const next = new URLSearchParams(params);
      if (k === DEFAULT_PERIOD) next.delete("p");
      else next.set("p", k);
      // Le défaut n'est pas écrit : l'URL reste celle qu'on partagerait.
      const qs = next.toString();
      out.push({ id: `period:${k}`, group: "Période", label: `Période : ${PERIOD_FULL[k]}`, run: { kind: "href", href: qs ? `${pathname}?${qs}` : pathname } });
    }
  }

  out.push(
    { id: "refresh", group: "Actions", label: "Actualiser les chiffres", keywords: "recalculer cache", run: { kind: "refresh" } },
    { id: "help", group: "Actions", label: "Raccourcis clavier", keywords: "aide touches", hint: "?", run: { kind: "help" } },
    { id: "app", group: "Actions", label: "Retour à l'app", keywords: "quitter", run: { kind: "href", href: "/" } },
  );
  for (const p of presets) {
    out.push({ id: `preset:${p.id}`, group: "Requêtes", label: `Requête : ${p.title}`, keywords: "sql données", run: { kind: "href", href: `/admin/donnees?exemple=${encodeURIComponent(p.id)}` } });
  }
  for (const t of tools) out.push({ id: `tool:${t.label}`, group: "Outils externes", label: t.label, run: { kind: "external", href: t.href } });
  return out;
}

/** Chaque mot tapé doit se trouver ; le libellé qui commence par la recherche vient d'abord. */
export function filterCommands(commands: Command[], query: string): Command[] {
  const q = fold(query.trim());
  if (!q) return commands;
  const words = q.split(/\s+/);
  const scored = commands
    .map((c, i) => {
      const label = fold(c.label);
      const hay = `${label} ${fold(c.keywords ?? "")}`;
      if (!words.every((w) => hay.includes(w))) return null;
      const rank = label.startsWith(q) ? 0 : label.split(/[\s:]+/).some((part) => part.startsWith(words[0])) ? 1 : 2;
      return { c, i, rank };
    })
    .filter((x): x is { c: Command; i: number; rank: number } => x !== null);
  return scored.sort((a, b) => a.rank - b.rank || a.i - b.i).map((x) => x.c);
}

/** Délai entre « g » et la lettre de la page. */
export const GO_WINDOW_MS = 1_500;

/** La page visée par « g » puis `key`, si la touche d'avant était « g » et assez récente. */
export function goTarget(prev: { key: string; at: number } | null, key: string, now: number): AdminPath | null {
  if (!prev || prev.key !== "g" || now - prev.at > GO_WINDOW_MS) return null;
  return ADMIN_NAV.find((n) => n.key === key)?.href ?? null;
}
