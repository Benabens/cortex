// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
import { InterimPage } from "../_v1/InterimPage";
import { UsageSections } from "../_v1/Sections";
import { adminTitle } from "@/lib/admin/nav";

export const dynamic = "force-dynamic";
export const metadata = { title: adminTitle("/admin/produit") };

export default function Page() {
  return <InterimPage path="/admin/produit" lot="acquisition, rétention, produit" render={(data) => <UsageSections data={data} />} />;
}
