"use client";

import Image from "next/image";
import Link from "next/link";
import { useState } from "react";
import { SalesProfile } from "@/app/ventas/_components/sales-dashboard-parts";
import type { VendorEarningsSummary } from "@/lib/vendor-earnings";
import CrmInternalUnread from "../crm/internal-unread";
import DashboardIcon, { type DashboardIconName } from "./dashboard-icon";
import SellerHomeConversations from "./seller-home-conversations";
import styles from "./seller-home.module.css";

type NavigationItem = { href: string; icon: DashboardIconName; label: string };
type Earnings = Pick<VendorEarningsSummary,
  "bolsaHabilitada" | "periodoLabel" | "puestoActual" | "totalGanado" |
  "totalVentasConComision" | "valorBonoPorVenta" | "ventasMes">;

const number = new Intl.NumberFormat("es-CO");
const pesos = new Intl.NumberFormat("es-CO", { maximumFractionDigits: 0 });

export default function SellerHome({
  canAccessCrm,
  coverageLabel,
  earnings,
  navigationItems,
  perfilNombre,
  profileId,
  roleLabel,
  sellerPeriod,
  usuario,
}: {
  canAccessCrm: boolean;
  coverageLabel: string;
  earnings: Earnings;
  navigationItems: NavigationItem[];
  perfilNombre?: string | null;
  profileId: number | null;
  roleLabel: string;
  sellerPeriod: { key: string; currentKey: string };
  usuario: string;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const mes = earnings.periodoLabel.charAt(0).toLocaleUpperCase("es-CO") + earnings.periodoLabel.slice(1);
  const puesto = earnings.puestoActual ? `#${earnings.puestoActual}` : "Aún sin puesto";

  return (
    <div className={styles.page}>
      <aside className={styles.sidebar}>
        <div className={styles.sidebarHeader}>
          <Link href="/dashboard" className={styles.brand}>
            <Image src="/branding/conectamos-logo.png" width={48} height={48} alt="" preload />
            <strong>CONECTAMOS</strong>
          </Link>
          <button
            type="button"
            className={styles.menuButton}
            aria-controls="seller-home-menu"
            aria-expanded={menuOpen}
            aria-label={menuOpen ? "Cerrar menú" : "Abrir menú"}
            onClick={() => setMenuOpen(!menuOpen)}
          >
            <DashboardIcon name={menuOpen ? "close" : "menu"} />
          </button>
        </div>
        <div id="seller-home-menu" className={styles.sidebarContent} data-open={menuOpen}>
          <nav aria-label="Navegación principal" className={styles.navigation}>
            {navigationItems.map(({ href, icon, label }) => (
              <Link key={href} href={href} aria-current={href === "/dashboard" ? "page" : undefined}>
                <DashboardIcon name={icon} />
                {label}
                {href === "/dashboard/crm/mensajes" && profileId !== null && <CrmInternalUnread key={profileId} profileId={profileId} className={styles.unreadMessages} />}
              </Link>
            ))}
          </nav>
          <div className={styles.profile}>
            <SalesProfile name={usuario} role={`${roleLabel} · ${coverageLabel}`} sidebar profileName={perfilNombre} />
          </div>
        </div>
      </aside>
      <main className={styles.content}>
        <header className={styles.header}>
          <h1>Panel de ventas</h1>
          <div className={styles.actions}>
            <details className={styles.period} key={sellerPeriod.key}>
              <summary aria-label={`Seleccionar mes. ${mes}`}>
                <DashboardIcon name="calendar" />
                <span>{mes}</span>
                <DashboardIcon name="chevron" />
              </summary>
              <form className={styles.periodForm} action="/dashboard" method="get">
                <label htmlFor="seller-home-period">Mes de ventas</label>
                <input
                  id="seller-home-period"
                  type="month"
                  name="period"
                  defaultValue={sellerPeriod.key}
                  max={sellerPeriod.currentKey}
                  required
                />
                <button type="submit" className={styles.secondaryButton}>Aplicar</button>
              </form>
            </details>
            <Link href="/vendedor/registros" className={styles.saleButton}>
              <DashboardIcon name="plus" />
              Registrar venta
            </Link>
          </div>
        </header>

        <div className={styles.panels}>
          <SellerHomeConversations canAccessCrm={canAccessCrm} key={profileId} profileId={profileId} />
          <section className={styles.earnings} aria-labelledby="seller-home-earnings">
            <h2 id="seller-home-earnings">Bolsa de ganancias</h2>
            <div className={styles.earningsAmount}>
              <strong>$ {pesos.format(earnings.totalGanado)}</strong>
              <p>Ganancia acumulada</p>
            </div>
            <div className={styles.bonus}>
              <h3>{earnings.bolsaHabilitada ? "En el Top 5" : "Fuera del Top 5"}</h3>
              <p>{earnings.bolsaHabilitada ? "Bono por venta" : "Bono por venta al clasificar"} · $ {pesos.format(earnings.valorBonoPorVenta)}</p>
            </div>
          </section>
        </div>
        <section className={styles.metrics} aria-label="Indicadores del perfil">
          <dl>
            <div><dt>Ventas del mes</dt><dd>{number.format(earnings.ventasMes)}</dd></div>
            <div><dt>Puesto actual</dt><dd>{puesto}</dd></div>
            <div><dt>Ventas con recompensa</dt><dd>{number.format(earnings.totalVentasConComision)}</dd></div>
          </dl>
        </section>
      </main>
    </div>
  );
}
