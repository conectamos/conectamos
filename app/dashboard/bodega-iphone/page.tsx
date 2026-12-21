import Link from "next/link";
import { redirect } from "next/navigation";
import { bodegaIphoneNavigation, puedeGestionarBodegaIphone } from "@/lib/bodega-iphone-access";
import { requireSessionPage } from "@/lib/page-access";
import { SalesProfile } from "@/app/ventas/_components/sales-dashboard-parts";
import { DashboardSidebar } from "../_components/operations-dashboard";
import shell from "../_components/bodega-dashboard.module.css";
import IphoneWarehouse from "./workspace";

export default async function BodegaIphonePage() {
  const session = await requireSessionPage();
  if (!puedeGestionarBodegaIphone(session)) redirect("/dashboard");

  return (
    <div className={shell.page}>
      <DashboardSidebar
        appearance="white"
        activeHref={bodegaIphoneNavigation.href}
        coverageLabel="Todas las sedes"
        items={[
          { href: "/dashboard", icon: "home", label: "Inicio" },
          { href: "/inventario-principal", icon: "inventory", label: "Bodega principal" },
          bodegaIphoneNavigation,
        ]}
      />
      <div className={shell.workspace}>
        <header className={shell.topbar}>
          <nav className={shell.breadcrumb} aria-label="Ubicación">
            <Link href="/dashboard">Inicio</Link>
            <span aria-hidden="true">/</span>
            <strong>Bodega iPhone</strong>
          </nav>
          <SalesProfile name={session.perfilNombre || session.nombre || session.usuario} role={session.perfilTipoLabel || session.rolNombre} />
        </header>
        <main className={shell.main}><IphoneWarehouse /></main>
      </div>
    </div>
  );
}
