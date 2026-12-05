// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
/** Libellés français de la console : types de job, méthodes d'inscription, formules. */

export const KIND_LABELS: Record<string, string> = {
  exam: "Examen écrit", qcm: "QCM", exercise: "Exercice", "lab-exercise": "Exercice de TP", series: "Série", drill: "Entraînement",
  check: "Correction", prepare: "Préparation", figure: "Figure", ingest: "Import", blueprint: "Plan", format: "Format", autre: "Autre",
};
export const kindLabel = (k: string) => (k.startsWith("aide:") ? `Aide (${KIND_LABELS[k.slice(5)] ?? k.slice(5)})` : KIND_LABELS[k] ?? k);

export const METHOD_LABELS = { google: "Google", email: "Lien e-mail", review: "Relecteur", e2e: "Persona E2E", unknown: "Autre" } as const;
export const PLAN_LABELS = { pro_monthly: "Pro mensuel", pro_yearly: "Pro annuel" } as const;
