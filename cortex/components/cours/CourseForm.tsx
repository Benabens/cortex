"use client";

import { useId, useState } from "react";
import { useRouter } from "next/navigation";
import { Field, Input, Select } from "@/components/ui/primitives";
import { Button } from "@/components/ui/Button";
import { StatusLine } from "@/components/ui/Notice";
import { useCourse } from "@/lib/ux/api";
import { EMPTY_FORMAT, ExamFormatFields, formatPayload, type ExamFormatDraft } from "@/components/cours/ExamFormatFields";
import { FormSection } from "@/components/cours/FormSection";
import { useTranslations } from "use-intl/react";

/**
 * CRÉER UN COURS — le geste qui manquait : plus aucune ligne de code ni de
 * terminal pour ajouter une matière. Seul le NOM est obligatoire. Le format de
 * l'épreuve se déduit des annales importées ensuite ; sans annale, celui déclaré
 * ici (type, nombre de questions, durée, langue) est le seul que Cortex suit.
 */
export function CourseForm() {
  const t = useTranslations("courseForm");
  // « auto » : la langue se détecte sur les annales puis les supports importés (lib/exam-format).
  const languages = [
    { value: "auto", label: t("languageAuto") },
    { value: "fr", label: t("languageFr") },
    { value: "en", label: t("languageEn") },
    { value: "de", label: t("languageDe") },
    { value: "it", label: t("languageIt") },
    { value: "es", label: t("languageEs") },
    { value: "pt", label: t("languagePt") },
    { value: "nl", label: t("languageNl") },
  ];
  const router = useRouter();
  const nameId = useId();
  const { refresh } = useCourse();
  const [form, setForm] = useState({
    name: "",
    code: "",
    university: "",
    teachers: "",
    language: "auto",
    examDate: "",
  });
  const [format, setFormat] = useState<ExamFormatDraft>(EMPTY_FORMAT);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || !form.name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/courses", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...form, examFormat: formatPayload(format) }),
      });
      const d = await res.json().catch(() => null);
      if (!res.ok) throw new Error(d?.error ?? t("errorStatus", { status: res.status }));
      setDone(true);
      // Recharge la liste ET bascule sur le cours neuf : l'utilisateur atterrit
      // sur Sources, l'écran depuis lequel il dépose ses annales.
      await refresh(d?.course?.id);
      router.push("/sources");
    } catch (err) {
      setError((err as Error).message || t("createFailed"));
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="w-full max-w-[46rem]">
      <FormSection title={t("section")} hint={t("coverHint")}>
        {/* Le nom : seul champ obligatoire, et le premier champ de la page (les parcours s'y fient). */}
        <div className="grid gap-1.5 sm:col-span-2">
          <label htmlFor={nameId} className="text-[0.8125rem] font-medium text-ink-1">
            {t("name")} <span className="text-danger-hi" aria-hidden="true">*</span>
          </label>
          <Input
            id={nameId}
            value={form.name}
            onChange={set("name")}
            required
            maxLength={80}
            autoFocus
            placeholder={t("namePlaceholder")}
          />
        </div>
        <Field label={t("code")}>
          {(control) => (
            <Input {...control} value={form.code} onChange={set("code")} maxLength={24} placeholder={t("codePlaceholder")} />
          )}
        </Field>
        <Field label={t("institution")}>
          {(control) => (
            <Input {...control} value={form.university} onChange={set("university")} maxLength={80} placeholder={t("institutionPlaceholder")} />
          )}
        </Field>
        <Field label={t("teachers")} className="sm:col-span-2">
          {(control) => (
            <Input {...control} value={form.teachers} onChange={set("teachers")} placeholder={t("teachersPlaceholder")} />
          )}
        </Field>
        <Field label={t("language")}>
          {(control) => (
            <Select {...control} value={form.language} onChange={set("language")}>
              {languages.map((l) => (
                <option key={l.value} value={l.value}>
                  {l.label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={t("examDate")}>
          {(control) => <Input {...control} type="date" value={form.examDate} onChange={set("examDate")} />}
        </Field>
      </FormSection>

      <ExamFormatFields value={format} onChange={setFormat} />

      <div className="grid gap-4 border-t border-line pt-5">
        {error && <StatusLine tone="error">{error}</StatusLine>}
        {done && !error && <StatusLine>{t("created")}</StatusLine>}
        <div className="flex flex-wrap gap-2.5">
          <Button type="submit" variant="primary" loading={busy} disabled={!form.name.trim()}>
            {t("create")}
          </Button>
          <Button type="button" variant="ghost" onClick={() => router.back()} disabled={busy}>
            {t("cancel")}
          </Button>
        </div>
      </div>
    </form>
  );
}
