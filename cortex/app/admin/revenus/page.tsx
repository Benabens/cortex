// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
import { RevenueSections } from "../_v1/Sections";
import { requireAdminPage } from "@/lib/admin/page-gate";
import { readAdminDashboard } from "@/lib/admin/snapshot";
import { fmt } from "@/lib/i18n/format";

export const dynamic = "force-dynamic";
export const metadata = { title: "Revenus et coûts" };

export default async function Page() {
  await requireAdminPage();
  const data = await readAdminDashboard();
  return (
    <div className="flex max-w-6xl flex-col gap-10">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight text-ink-1">Revenus et coûts</h1>
        <p className="mt-1 text-[0.8rem] text-ink-3">
          Vue de la première console, calculée à {fmt("fr").time(data.generatedAt)} : refonte avec le lot « revenus et économie unitaire ».
        </p>
      </header>
      <RevenueSections data={data} />
    </div>
  );
}
