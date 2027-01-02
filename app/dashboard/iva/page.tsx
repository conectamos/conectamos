import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth";
import { esAdministradorCentral, puedeAccederCierre, puedeConsultarIva } from "@/lib/access-control";
import { consultarPanelIva } from "@/lib/iva-dashboard";
import { DashboardSidebar, type NavigationItem } from "../_components/operations-dashboard";
import DashboardIcon, { type DashboardIconName } from "../_components/dashboard-icon";
import ReglasIva from "./reglas";
import styles from "./iva.module.css";

const navegacion: NavigationItem[] = [
  { href: "/dashboard", icon: "home", label: "Inicio" },
  { href: "/ventas", icon: "sales", label: "Ventas" },
  { href: "/inventario", icon: "inventory", label: "Inventario" },
  { href: "/caja", icon: "cash", label: "Caja" },
  { href: "/dashboard/financiero", icon: "wallet", label: "Panel financiero" },
  { href: "/dashboard/iva", icon: "pie", label: "IVA y utilidad" },
  { href: "/dashboard/reportes", icon: "reports", label: "Reportes" },
];

const moneda = new Intl.NumberFormat("es-CO", {
  style: "currency", currency: "COP", minimumFractionDigits: 0, maximumFractionDigits: 2,
});

function Indicador({ etiqueta, valor, icono, destacado = false }: {
  etiqueta: string; valor: string; icono: DashboardIconName; destacado?: boolean;
}) {
  return <div className={destacado ? styles.destacado : undefined}>
    <dt><DashboardIcon name={icono} />{etiqueta}</dt>
    <dd>{valor}</dd>
  </div>;
}

export default async function PanelIva({ searchParams }: {
  searchParams: Promise<{ period?: string; sedeId?: string }>;
}) {
  const user = await getSessionUser();
  if (!user) redirect("/");
  if (!puedeConsultarIva(user)) redirect("/dashboard");
  const filtros = await searchParams;
  const vista = await consultarPanelIva(user, filtros).catch((error: unknown) => {
    console.error("Error consultando el panel fiscal", error);
    return null;
  });
  if (!vista || vista.error) return <main className={styles.pagina}>
    <section className={styles.panel}>
      <h1>IVA y utilidad</h1>
      <p role="alert">{vista?.error ?? "No se pudo leer el resumen fiscal. Verifica que el módulo esté instalado y vuelve a intentar."}</p>
      <Link className={styles.boton} href="/dashboard/iva">Consultar el mes actual</Link>
      <Link className={styles.boton} href="/dashboard">Ir al inicio</Link>
    </section>
  </main>;

  const { resumen: r, cobertura, periodo, bolsa } = vista;
  const hayVentas = r.ventas + r.reversiones > 0;
  const sinCobertura = r.sinDesglose > 0 && !hayVentas;
  const valorVenta = (valor: string) => sinCobertura ? "Sin desglose" : moneda.format(Number(valor));
  return <div className={styles.pagina}>
    <DashboardSidebar items={navegacion} activeHref="/dashboard/iva" coverageLabel={cobertura}
      includeCierre={puedeAccederCierre(user)} panelLabel="Panel administrativo" footerMode="logout" />
    <main className={styles.contenido}>
      <header className={styles.encabezado}>
        <div><h1>IVA y utilidad</h1><p>{periodo.label} · {cobertura}</p></div>
        <form method="get" action="/dashboard/iva" className={styles.filtros}>
          <label>Mes
            <input type="month" name="period" defaultValue={periodo.key} min="1900-01" max="9998-12" required />
          </label>
          <label>Cobertura
            <select name="sedeId" defaultValue={vista.seleccion}>
              <option value="">Todas las sedes y bodegas</option>
              <option value="central">Compras y stock centrales</option>
              {vista.sedes.map(s => <option key={s.id} value={s.id}>{s.nombre}</option>)}
            </select>
          </label>
          <button className={styles.boton} type="submit">Consultar</button>
        </form>
      </header>

      {vista.seleccion !== "central" && <section className={styles.panel} aria-labelledby="bolsa-iva">
        <h2 id="bolsa-iva">Bolsa IVA</h2>
        {!bolsa ? <p className={styles.aviso} role="status">IVA facturado no disponible. Vuelve a consultar el período.</p>
          : !bolsa.primerDocumento ? <p>Sin documentos aceptados registrados hasta este mes para la cobertura elegida.</p>
          : <>
            <p>Este mes se registraron {bolsa.facturas} {bolsa.facturas === 1 ? "factura" : "facturas"} y {bolsa.notas} {bolsa.notas === 1 ? "nota crédito" : "notas crédito"}.
              Solo se incluyen documentos aceptados por la DIAN vía Siigo, según su fecha de emisión.</p>
            <dl className={styles.indicadores}>
              <Indicador etiqueta="IVA en facturas del mes" valor={moneda.format(Number(bolsa.ivaFacturas))} icono="document" />
              <Indicador etiqueta="IVA a restar por notas crédito" valor={moneda.format(Number(bolsa.ivaNotas))} icono="document-search" />
              <Indicador etiqueta="IVA facturado neto del mes" valor={moneda.format(Number(bolsa.mes))} icono="wallet" destacado />
              <Indicador etiqueta="Acumulado neto hasta este mes" valor={moneda.format(Number(bolsa.acumulado))} icono="coins" />
            </dl>
            <p><strong>Ventas minoristas</strong> · {moneda.format(Number(bolsa.ventasMes))} en el mes · {moneda.format(Number(bolsa.ventasAcumulado))} acumulado</p>
            <p><strong>Facturas de stands</strong> · {moneda.format(Number(bolsa.standsMes))} en el mes · {moneda.format(Number(bolsa.standsAcumulado))} acumulado</p>
            <p>El acumulado comienza con el primer documento registrado el {bolsa.primerDocumento}.
              La bolsa excluye ventas en pausa y borradores. El IVA generado en ventas y el descontable en compras se muestran por separado.</p>
          </>}
      </section>}
      {r.sinDesglose > 0 && <p className={styles.aviso} role="status">
        <strong>Cobertura parcial.</strong> Este resumen omite {r.sinDesglose} {r.sinDesglose === 1 ? "venta" : "ventas"} sin desglose fiscal.
        Se conservan los importes históricos en los reportes originales.
      </p>}
      {r.lotesStand > 0 && <p className={styles.aviso} role="status">
        <strong>IVA parcial.</strong> Hay {r.lotesStand} {r.lotesStand === 1 ? "lote fiscal de stand" : "lotes fiscales de stands"} por conciliar en el resultado minorista de este período.
        El resultado minorista excluye sus facturas y notas crédito hasta validar el NIT y determinar si corresponden a operaciones independientes.
      </p>}
      {!hayVentas && !r.compras && !r.sinDesglose && !r.lotesStand &&
        <p className={styles.aviso} role="status">Sin ventas minoristas ni compras registradas para este mes y cobertura.</p>}
      <section className={styles.panel}>
        <h2>Resultado del mes</h2>
        <p>{r.ventas} ventas · {r.reversiones} reversiones · {r.compras} compras documentadas</p>
        <dl className={styles.indicadores}>
          <Indicador etiqueta="Ventas con IVA" valor={valorVenta(r.total)} icono="sales" />
          <Indicador etiqueta="Ventas netas sin IVA" valor={valorVenta(r.neto)} icono="document" />
          <Indicador etiqueta="Utilidad real con notas crédito" valor={valorVenta(r.utilidad)} icono="trend" destacado />
          <Indicador etiqueta="Margen sobre ventas netas" icono="pie"
            valor={r.margen === null ? "No aplica" : Number(r.margen).toLocaleString("es-CO") + " %"} />
          <Indicador etiqueta="IVA generado" valor={valorVenta(r.generado)} icono="coins" />
          <Indicador etiqueta="IVA descontable en compras" valor={moneda.format(Number(r.descontable))} icono="inventory" />
          <Indicador etiqueta={Number(r.saldo) < 0 && !sinCobertura ? "Saldo estimado a favor" : "IVA estimado por pagar"}
            valor={sinCobertura ? "Sin desglose" : moneda.format(Math.abs(Number(r.saldo)))} icono="wallet" destacado />
        </dl>
        <p>El saldo estima la diferencia entre IVA generado y descontable de las operaciones registradas.
          Las reversiones se restan en su fecha. El descontable se asigna al lugar de compra, incluso si el equipo se trasladó.</p>
        <p>La utilidad real incluye las notas crédito confirmadas según su fecha de emisión. Descuenta el costo contable, las comisiones y los gastos registrados en cada venta.
          Si falta el desglose de compra, se conserva el costo histórico completo.</p>
      </section>
      <section className={styles.panel}>
        <h2>Inventario disponible hoy</h2>
        <p>Equipos en bodega según ubicación actual. El filtro de mes solo aplica al resultado fiscal.</p>
        {r.ubicacionMultiple > 0 && <p className={styles.aviso} role="status">
          Se detectaron ubicaciones simultáneas para {r.ubicacionMultiple} IMEI. Cada equipo se cuenta una vez en la ubicación más reciente.
        </p>}
        <dl className={styles.indicadores}>
          <Indicador etiqueta="Adquiridos con IVA" valor={String(r.conIva)} icono="inventory" />
          <Indicador etiqueta="Adquiridos sin IVA" valor={String(r.sinIva)} icono="inventory" />
          <Indicador etiqueta="Sin información de compra" valor={String(r.sinInformacion)} icono="document-search" />
        </dl>
      </section>
      {esAdministradorCentral(user) && <ReglasIva />}
    </main>
  </div>;
}
