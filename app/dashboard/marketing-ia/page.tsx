import { redirect } from "next/navigation";
import { getMarketingAccess, MarketingError } from "@/lib/marketing-access";
import { marketingOverview, marketingRange } from "@/lib/marketing-store";
import MarketingWorkspace from "./workspace";

export const metadata = {
  title: "MARKETING IA | CONECTAMOS",
  description: "Campañas publicitarias y seguimiento de rendimiento de CONECTAMOS.",
};
export const dynamic = "force-dynamic";

export default async function MarketingPage() {
  const actor = await getMarketingAccess().catch((error: unknown) => {
    if (error instanceof MarketingError && error.status === 401) redirect("/");
    if (error instanceof MarketingError && error.status === 403) redirect("/dashboard");
    throw error;
  });
  const overview = await marketingOverview(actor, marketingRange(null));
  return <MarketingWorkspace key={actor.key} initial={overview} />;
}
