// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
/**
 * CONSOLE ADMIN — fichiers CSV des exports (comptes, requêtes de la page « Données ») : BOM UTF-8
 * pour Excel, fins de ligne CRLF, et pas d'injection de formule dans un tableur.
 */

/** Cellule texte entre guillemets ; en tête `=`, `+`, `-`, `@`, tabulation ou retour : une apostrophe la neutralise. */
export const csvText = (v: string | null): string => {
  const s = v ?? "";
  return `"${(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
};

export const csvFile = (head: readonly string[], lines: readonly string[][]): string =>
  `﻿${[head.join(","), ...lines.map((l) => l.join(","))].join("\r\n")}\r\n`;

/** Le résultat d'une requête : nombres tels quels (jamais une formule), vide pour NULL, le reste en texte. */
export function resultCsv(columns: readonly string[], rows: ReadonlyArray<ReadonlyArray<string | number | null>>): string {
  return csvFile(columns.map(csvText), rows.map((r) => r.map((v) => (v === null ? "" : typeof v === "number" ? String(v) : csvText(v)))));
}
