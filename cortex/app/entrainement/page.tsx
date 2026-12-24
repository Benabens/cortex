"use client";

import { PageHeader } from "@/components/ui/PageHeader";
import { TrainingStudio } from "@/components/entrainement/TrainingStudio";
import { LabsSeries } from "@/components/entrainement/LabsSeries";
import { useCourse } from "@/lib/ux/api";
import { useTranslations } from "use-intl/react";

export default function EntrainementPage() {
  const t = useTranslations("trainingPage");
  const { courseId } = useCourse();
  return (
    // Deux panneaux : le studio (et la série Labs de cs-202) à gauche, l'exercice actif à droite.
    <TrainingStudio key={courseId} header={<PageHeader title={t("title")} description={t("description")} />}>
      {courseId === "cs-202" && <LabsSeries />}
    </TrainingStudio>
  );
}
