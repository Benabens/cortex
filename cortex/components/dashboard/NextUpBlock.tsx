import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Panel } from "@/components/ui/primitives";
import { chapterLine, reason, themeHref, trainHref, type NotionFacts } from "@/lib/ux/next-up";
import { useTranslations } from "use-intl/react";
import { useFmt } from "@/lib/i18n/use-fmt";

/**
 * La prochaine chose à faire : la notion, la raison en une phrase, un bouton. Seul bloc posé sur
 * une surface du tableau de bord, et seul bouton principal de la page. Le bleu ne marque que
 * l'essentiel : le fait qui justifie la priorité (« 9 fois ») et le lien vers le programme.
 */
export function NextUpBlock({ title, facts }: { title: string; facts: NotionFacts }) {
  const t = useTranslations("dashboard");
  const nextT = useTranslations("nextUp");
  const f = useFmt();
  const why = reason(facts, nextT, f);
  const chapter = chapterLine(facts.chapter, nextT);
  return (
    <section aria-labelledby="priority-title">
      <Panel className="grid gap-3 p-5 sm:p-6">
        <h2 id="priority-title" className="text-[0.875rem] font-semibold leading-[1.3] text-ink-1">{t("priority")}</h2>
        <h3 className="break-words font-display text-[1.625rem] font-medium leading-[1.15] text-ink-1 [text-wrap:balance] sm:text-[2rem]">
          {title}
        </h3>
        <p className="max-w-[40rem] text-[0.875rem] leading-[1.6] text-ink-2 [text-wrap:pretty]">
          {why.lead}
          {why.strong && <strong className="font-semibold text-accent-hi">{why.strong}</strong>}
          {why.rest}
        </p>
        {chapter && <p className="-mt-1.5 max-w-[40rem] text-[0.8125rem] leading-[1.5] text-ink-3">{chapter}</p>}
        <div className="mt-1 flex flex-wrap items-center gap-x-5 gap-y-1">
          <Button variant="primary" href={trainHref(title)}>
            {t("practice")}
            <ArrowRight className="size-4" strokeWidth={1.75} aria-hidden="true" />
          </Button>
          <Link href={themeHref(facts.chapter)} className="lnk inline-flex min-h-11 items-center rounded-xs text-[0.875rem]">
            {t("viewSyllabus")}
          </Link>
        </div>
      </Panel>
    </section>
  );
}
