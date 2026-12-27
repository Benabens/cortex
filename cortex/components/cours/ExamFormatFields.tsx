"use client";

/**
 * FORMAT DE L'ÉPREUVE — déclaré par l'étudiant à la création ou à l'édition d'un
 * cours. C'est la seule source de format d'un cours sans annale : sans lui (et sans
 * questions d'exemple ni consignes dans les sources), Cortex refuse de générer un
 * examen blanc plutôt que d'en inventer la forme. Des annales, quand elles existent,
 * restent prioritaires.
 */

import type { AnnalesGenre, AnswerMode, DocumentRule } from "@/lib/exam-format";
import { Field, Input, Select } from "@/components/ui/primitives";
import { FormSection } from "@/components/cours/FormSection";
import { useTranslations } from "use-intl/react";

export type ExamFormatDraft = { kind: string; questionCount: string; openCount: string; durationMin: string; language: string; answerMode: string; documents: string; genre: string };

export type DeclaredFormatDto = { kind: string; questionCount: number | null; openCount?: number; durationMin: number | null; language: string | null; answerMode?: AnswerMode; documents?: DocumentRule; genre?: AnnalesGenre };

export const EMPTY_FORMAT: ExamFormatDraft = { kind: "", questionCount: "", openCount: "", durationMin: "", language: "", answerMode: "", documents: "", genre: "" };

/** Types d'épreuve dont les questions ont des choix : on y compte des questions, ailleurs des exercices ou sujets. */
export const hasChoices = (kind: string) => kind === "qcm" || kind === "mixed";

export type FormatKindKey = "kindUnknown" | "kindQcm" | "kindExercises" | "kindMixed" | "kindComposite" | "kindEssay" | "kindOral";
/** Libellé (clé `examFormat.*`) de chaque type d'épreuve déclarable. */
export const FORMAT_KINDS: { value: string; key: FormatKindKey }[] = [
  { value: "", key: "kindUnknown" }, { value: "qcm", key: "kindQcm" },
  { value: "exercises", key: "kindExercises" }, { value: "mixed", key: "kindMixed" },
  { value: "composite", key: "kindComposite" }, { value: "essay", key: "kindEssay" },
  { value: "oral", key: "kindOral" },
];

export function formatDraftOf(f: DeclaredFormatDto | null | undefined): ExamFormatDraft {
  if (!f) return EMPTY_FORMAT;
  return {
    kind: f.kind,
    questionCount: f.questionCount ? String(f.questionCount) : "",
    openCount: f.openCount ? String(f.openCount) : "",
    durationMin: f.durationMin ? String(f.durationMin) : "",
    language: f.language ?? "",
    answerMode: f.answerMode ?? "",
    documents: f.documents ?? "",
    genre: f.genre ?? "",
  };
}

/** Corps envoyé à l'API : null = rien de déclaré. */
export function formatPayload(d: ExamFormatDraft): DeclaredFormatDto | null {
  if (!d.kind) return null;
  const n = (s: string) => (s.trim() ? Number(s) : null);
  return {
    kind: d.kind, questionCount: n(d.questionCount), durationMin: n(d.durationMin), language: d.language || null,
    ...(d.kind === "mixed" && n(d.openCount) ? { openCount: n(d.openCount)! } : {}),
    ...(hasChoices(d.kind) && d.answerMode ? { answerMode: d.answerMode as AnswerMode } : {}),
    ...(d.documents ? { documents: d.documents as DocumentRule } : {}),
    ...(d.genre ? { genre: d.genre as AnnalesGenre } : {}),
  };
}

/** Les champs du format déclaré, en un groupe titré (« Format de l'épreuve ») : cf. `FormSection`. */
export function ExamFormatFields({
  value,
  onChange,
}: {
  value: ExamFormatDraft;
  onChange: (next: ExamFormatDraft) => void;
}) {
  const t = useTranslations("examFormat");
  const answers: { value: "" | AnswerMode; label: string }[] = [
    { value: "", label: t("answerUnknown") }, { value: "single", label: t("answerSingle") },
    { value: "multiple", label: t("answerMultiple") }, { value: "mixed", label: t("answerMixed") },
  ];
  const genres: { value: "" | AnnalesGenre; label: string }[] = [
    { value: "", label: t("genreUnknown") }, { value: "final", label: t("genreFinal") }, { value: "midterm", label: t("genreMidterm") },
  ];
  const documents: { value: "" | DocumentRule; label: string }[] = [
    { value: "", label: t("documentsUnknown") }, { value: "none", label: t("documentsNone") },
    { value: "notes", label: t("documentsNotes") }, { value: "open", label: t("documentsOpen") },
  ];
  const languages = [
    { value: "", label: t("languageCourse") }, { value: "fr", label: t("languageFr") },
    { value: "en", label: t("languageEn") }, { value: "de", label: t("languageDe") },
    { value: "it", label: t("languageIt") }, { value: "es", label: t("languageEs") },
  ];
  const set = (k: keyof ExamFormatDraft) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    onChange({ ...value, [k]: e.target.value });
  const choices = hasChoices(value.kind);

  return (
    <FormSection title={t("legend")} note={t("hint")}>
      <Field label={t("type")}>
        {(control) => (
          <Select {...control} value={value.kind} onChange={set("kind")}>
            {FORMAT_KINDS.map((k) => (
              <option key={k.value} value={k.value}>{t(k.key)}</option>
            ))}
          </Select>
        )}
      </Field>
      <Field label={value.kind === "mixed" ? t("questionCountMixed") : choices ? t("questionCount") : t("subjectCount")}>
        {(control) => (
          <Input
            {...control}
            type="number"
            inputMode="numeric"
            min={1}
            max={200}
            value={value.questionCount}
            onChange={set("questionCount")}
            disabled={!value.kind}
            placeholder={choices ? "20" : "4"}
            className="font-data"
          />
        )}
      </Field>
      {value.kind === "mixed" && (
        <Field label={t("openCount")}>
          {(control) => (
            <Input
              {...control}
              type="number"
              inputMode="numeric"
              min={1}
              max={6}
              value={value.openCount}
              onChange={set("openCount")}
              placeholder="3"
              className="font-data"
            />
          )}
        </Field>
      )}
      <Field label={t("duration")}>
        {(control) => (
          <Input
            {...control}
            type="number"
            inputMode="numeric"
            min={5}
            max={600}
            value={value.durationMin}
            onChange={set("durationMin")}
            disabled={!value.kind}
            placeholder="45"
            className="font-data"
          />
        )}
      </Field>
      <Field label={t("language")}>
        {(control) => (
          <Select {...control} value={value.language} onChange={set("language")} disabled={!value.kind}>
            {languages.map((l) => (
              <option key={l.value} value={l.value}>{l.label}</option>
            ))}
          </Select>
        )}
      </Field>
      <Field label={t("documents")}>
        {(control) => (
          <Select {...control} value={value.documents} onChange={set("documents")} disabled={!value.kind}>
            {documents.map((d) => (
              <option key={d.value} value={d.value}>{d.label}</option>
            ))}
          </Select>
        )}
      </Field>
      <Field label={t("genre")}>
        {(control) => (
          <Select {...control} value={value.genre} onChange={set("genre")} disabled={!value.kind}>
            {genres.map((g) => (
              <option key={g.value} value={g.value}>{g.label}</option>
            ))}
          </Select>
        )}
      </Field>
      {choices && (
        <Field label={t("answers")}>
          {(control) => (
            <Select {...control} value={value.answerMode} onChange={set("answerMode")}>
              {answers.map((r) => (
                <option key={r.value} value={r.value}>{r.label}</option>
              ))}
            </Select>
          )}
        </Field>
      )}
    </FormSection>
  );
}
