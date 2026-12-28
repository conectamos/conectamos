import { requireNonVendorPage } from "@/lib/page-access";
import { Suspense } from "react";

export default async function CajaLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  await requireNonVendorPage();

  return <Suspense fallback={<p role="status">Cargando caja…</p>}>{children}</Suspense>;
}
