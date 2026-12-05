// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
import { InterimPage } from "../_v1/InterimPage";
import { GrowthSections } from "../_v1/Sections";
import { adminTitle } from "@/lib/admin/nav";

export const dynamic = "force-dynamic";
export const metadata = { title: adminTitle("/admin/retention") };

export default function Page() {
  return <InterimPage path="/admin/retention" lot="acquisition, rétention, produit" render={(data) => <GrowthSections data={data} />} />;
}
