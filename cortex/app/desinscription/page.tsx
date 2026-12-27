import type { Metadata } from "next";
import { ArrivalFrame, ArrivalLead, ArrivalPanel, ArrivalSplit, ArrivalTitle } from "@/components/arrivee/ArrivalFrame";
import { Button } from "@/components/ui/Button";
import { getLocale } from "@/lib/i18n/server";
import { translator } from "@/lib/i18n/translate";
import { readUnsubToken } from "@/lib/relances/links";

export const dynamic = "force-dynamic";
// « same-origin » et pas « no-referrer » : le jeton de l'URL ne part vers aucun site tiers, mais le
// formulaire garde son Origin réelle (avec « no-referrer », le navigateur envoie « Origin: null » et
// la route refuse le POST : origin_forbidden).
export const metadata: Metadata = { robots: { index: false, follow: false }, referrer: "same-origin" };

/**
 * Désinscription d'une catégorie de relances, sans connexion (lien signé du mail). Afficher la page
 * ne change RIEN (un scanner de lien suit les GET) : seul le bouton, un POST vers
 * /api/relances/desinscription, désinscrit, avec effet immédiat. Langue : celle du mail.
 */
export default async function UnsubscribePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const pick = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
  const token = pick(sp.t);
  const link = readUnsubToken(token);
  const t = translator(link?.locale ?? (await getLocale()));

  if (!link) {
    return (
      <ArrivalFrame>
        <ArrivalSplit intro={<><ArrivalTitle>{t("unsubscribe.invalidTitle")}</ArrivalTitle><ArrivalLead>{t("unsubscribe.invalidLead")}</ArrivalLead></>}>
          <ArrivalPanel>
            <Button href="/compte" variant="secondary" className="w-full">{t("unsubscribe.account")}</Button>
          </ArrivalPanel>
        </ArrivalSplit>
      </ArrivalFrame>
    );
  }

  const done = pick(sp.fait) === "1";
  return (
    <ArrivalFrame>
      <ArrivalSplit
        intro={
          <>
            <ArrivalTitle>{done ? t(`unsubscribe.doneTitle.${link.category}`) : t(`unsubscribe.confirmTitle.${link.category}`)}</ArrivalTitle>
            <ArrivalLead>{done ? t("unsubscribe.doneLead") : t("unsubscribe.confirmLead")}</ArrivalLead>
          </>
        }
      >
        <ArrivalPanel>
          {done ? (
            <Button href="/compte" variant="secondary" className="w-full">{t("unsubscribe.account")}</Button>
          ) : (
            <form method="post" action="/api/relances/desinscription">
              <input type="hidden" name="t" value={token} />
              <Button type="submit" className="w-full">{t("unsubscribe.confirm")}</Button>
            </form>
          )}
        </ArrivalPanel>
      </ArrivalSplit>
    </ArrivalFrame>
  );
}
