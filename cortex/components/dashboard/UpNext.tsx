import { asText } from "@/lib/ux/api";
import { rowFacts, rowFactsSpoken, trainHref } from "@/lib/ux/next-up";
import type { DashNext } from "@/lib/ux/types";
import { Row, SectionHeader } from "@/components/ui/primitives";
import { useTranslations } from "use-intl/react";
import { useFmt } from "@/lib/i18n/use-fmt";

/**
 * « Ensuite » : les notions qui suivent par priorité, en lignes à filets. Le nom à gauche, les
 * faits à droite (lecture, occurrences, part des questions). Chaque ligne ouvre l'entraînement
 * sur sa notion. Liste vide (une seule notion au programme) : rien n'est rendu.
 */
export function UpNext({ topics }: { topics: DashNext[] }) {
  const t = useTranslations("dashboard");
  const nextT = useTranslations("nextUp");
  const f = useFmt();
  const rows = topics
    .map((topic) => ({ topic, label: asText(topic.label) }))
    .filter((r): r is { topic: DashNext; label: string } => !!r.label);
  if (rows.length === 0) return null;

  return (
    <section aria-label={t("upNext")}>
      <SectionHeader title={t("upNext")} />
      <ul className="divide-y divide-line border-y border-line">
        {rows.map(({ topic, label }) => {
          const facts = {
            count: topic.count,
            examWeight: topic.examWeight,
            chapter: topic.chapter ? { lectureNo: topic.chapter.lectureNo, title: asText(topic.chapter.title) } : null,
          };
          return (
            <li key={topic.id}>
              <Row href={trainHref(label)} className="group">
                <span className="flex min-w-0 flex-1 flex-col gap-x-4 gap-y-0.5 sm:flex-row sm:items-baseline sm:justify-between">
                  <span className="min-w-0 text-ink-1">{label}</span>
                  {/* « L11 · tombé 9 fois » se lit mal à voix haute : version en toutes lettres à côté. */}
                  <span aria-hidden="true" className="shrink-0 text-[0.8125rem] tabular text-ink-3 transition-colors duration-quick group-hover:text-ink-2">
                    {rowFacts(facts, nextT, f)}
                  </span>
                  <span className="sr-only">, {rowFactsSpoken(facts, nextT, f)}</span>
                </span>
              </Row>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
