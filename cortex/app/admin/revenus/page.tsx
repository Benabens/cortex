// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
import { InterimPage } from "../_v1/InterimPage";
import { RevenueSections } from "../_v1/Sections";
import { adminTitle } from "@/lib/admin/nav";

export const dynamic = "force-dynamic";
export const metadata = { title: adminTitle("/admin/revenus") };

export default function Page() {
  return <InterimPage path="/admin/revenus" lot="revenus et économie unitaire" render={(data) => <RevenueSections data={data} />} />;
}
