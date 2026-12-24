import { PageHeader } from "@/components/ui/PageHeader";
import { AddCourseLink, CourseList } from "@/components/cours/CourseList";
import { getT } from "@/lib/i18n/server";
import type { Metadata } from "next";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT("courses");
  return { title: t("metaTitle") };
}

export default async function CoursPage() {
  const t = await getT("courses");
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={t("title")} description={t("description")}>
        <AddCourseLink />
      </PageHeader>
      <CourseList />
    </div>
  );
}
