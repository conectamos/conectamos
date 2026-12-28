import { requireNonVendorPage } from "@/lib/page-access";
import { Suspense } from "react";

export default async function PrestamosLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  await requireNonVendorPage();

  return <Suspense fallback={<p role="status">Cargando préstamos…</p>}>{children}</Suspense>;
}
