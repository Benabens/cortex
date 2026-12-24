import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Check, LockKeyhole } from "lucide-react";
import { freeToolEnabled, freeToolLimits } from "@/lib/exam-topics/config";
import { getLocale, getT } from "@/lib/i18n/server";
import { DEFAULT_LANDING_URL, landingOrigin } from "@/lib/legal";
import { publicOrigin } from "@/lib/public-url";
import { INDEXABLE } from "@/lib/seo";
import { ArrivalLead, ArrivalTitle } from "@/components/arrivee/ArrivalFrame";
import { ToolFrame } from "./ToolFrame";
import { UploadForm } from "./UploadForm";

export const dynamic = "force-dynamic";

const PATH = "/whats-on-my-exam";

/** Page publique et indexable de l'outil gratuit (cf. lib/seo, app/robots.ts) ; une adresse par langue. */
export async function generateMetadata(): Promise<Metadata> {
  const t = await getT("examTopics");
  const locale = await getLocale();
  const origin = publicOrigin();
  const title = t("metaTitle");
  const description = t("metaDescription");
  return {
    ...INDEXABLE,
    title,
    description,
    metadataBase: origin ? new URL(origin) : undefined,
    alternates: {
      canonical: locale === "fr" ? `${PATH}?lang=fr` : PATH,
      languages: { en: PATH, fr: `${PATH}?lang=fr`, "x-default": PATH },
    },
    openGraph: {
      type: "website",
      // i18n-allow: nom de marque
      siteName: "Cortex",
      locale: locale === "fr" ? "fr_FR" : "en_GB",
      title,
      description,
      url: locale === "fr" ? `${PATH}?lang=fr` : PATH,
    },
    twitter: { card: "summary", title, description },
  };
}

export default async function ExamTopicsPage() {
  if (!freeToolEnabled()) notFound();
  const t = await getT("examTopics");
  const locale = await getLocale();
  const limits = freeToolLimits();
  const maxMb = Math.round(limits.maxFileBytes / 1024 / 1024);
  const home = landingOrigin() ?? DEFAULT_LANDING_URL;
  return (
    <ToolFrame locale={locale} home={home} dots>
      {/* Grand écran : ce que fait l'outil à gauche, le dépôt à droite. Téléphone : le dépôt vient
          juste après la phrase d'accroche (`order`), avant le détail de ce qu'on obtient. */}
      <div className="grid gap-x-16 gap-y-10 pb-16 pt-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,27rem)] lg:items-start lg:pb-24 lg:pt-16">
        <div className="contents lg:flex lg:flex-col lg:gap-12">
          <div className="order-1 min-w-0">
            <ArrivalTitle>{t("title")}</ArrivalTitle>
            <ArrivalLead>{t("subtitle", { maxFiles: limits.maxFiles })}</ArrivalLead>
          </div>
          <section className="order-3 min-w-0 max-w-[34rem]">
            <h2 className="text-[0.9375rem] font-medium text-ink-1">{t("getTitle")}</h2>
            <ul className="mt-4 flex flex-col gap-3.5">
              {(["get1", "get2", "get3"] as const).map((k) => (
                <li key={k} className="flex gap-3 text-[0.9375rem] leading-normal text-ink-2">
                  <Check aria-hidden className="mt-[0.2em] size-4 shrink-0 text-accent-hi" strokeWidth={2} />
                  <span>{t(k)}</span>
                </li>
              ))}
            </ul>
          </section>
        </div>

        <div className="contents lg:flex lg:flex-col lg:gap-7">
          <UploadForm
            className="order-2"
            limits={{ maxFiles: limits.maxFiles, maxFileBytes: limits.maxFileBytes, maxMb, maxPages: limits.maxPagesPerFile }}
          />
          <section className="order-4 min-w-0">
            <h2 className="flex items-center gap-2 text-[0.875rem] font-medium text-ink-1">
              <LockKeyhole aria-hidden className="size-4 text-ink-3" strokeWidth={1.75} />
              {t("privacyTitle")}
            </h2>
            <ul className="mt-2.5 flex list-disc flex-col gap-1.5 pl-6 text-[0.8125rem] leading-normal text-ink-2 marker:text-ink-3">
              <li>{t("privacy1")}</li>
              <li>{t("privacy2")}</li>
              <li>{t("privacy3")}</li>
              <li>{t("privacy4")}</li>
            </ul>
            <a href={`${home}${locale === "fr" ? "/privacy" : "/privacy-en"}`} className="lnk ml-6 inline-flex min-h-11 items-center rounded-xs text-[0.8125rem]">
              {t("privacyLink")}
            </a>
          </section>
        </div>
      </div>
    </ToolFrame>
  );
}
