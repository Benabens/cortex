import type { Metadata } from "next";
import { DashboardView } from "@/components/dashboard/DashboardView";
import { getT } from "@/lib/i18n/server";

/** TABLEAU DE BORD — l'ancien accueil (« / » est devenu la page Méthode). */
export async function generateMetadata(): Promise<Metadata> {
  const t = await getT("nav");
  return { title: t("dashboard") };
}

export default function DashboardPage() {
  return <DashboardView />;
}
