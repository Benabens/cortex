import { PageHeader } from "@/components/ui/PageHeader";
import { CourseForm } from "@/components/cours/CourseForm";
import { getT } from "@/lib/i18n/server";
import type { Metadata } from "next";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT("courses");
  return { title: t("newMetaTitle") };
}

export default async function NouveauCoursPage() {
  const t = await getT("courses");
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={t("newTitle")} description={t("newDescription")} />
      <CourseForm />
    </div>
  );
}
