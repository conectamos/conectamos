import { requireNonVendorPage } from "@/lib/page-access";
import { redirect } from "next/navigation";
import { puedeVerPayJoy } from "@/lib/payjoy-access";

export default async function PayjoyLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await requireNonVendorPage();
  if (!puedeVerPayJoy(session)) redirect("/dashboard");

  return children;
}
