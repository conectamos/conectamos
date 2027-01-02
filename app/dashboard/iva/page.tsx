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
const numero = new Intl.NumberFormat("es-CO");

function Indicador({ etiqueta, valor, icono, destacado = false, principal = false }: {
  etiqueta: string; valor: string; icono: DashboardIconName; destacado?: boolean; principal?: boolean;
}) {
  return <div className={principal ? styles.metrica : destacado ? styles.destacado : undefined}>
    <dt>{principal
      ? <span className={styles.metricaIcon}><DashboardIcon name={icono} /></span>
      : <DashboardIcon name={icono} />}{etiqueta}</dt>
    <dd>{valor}</dd>
  </div>;
}

function Fila({ etiqueta, valor, pendiente = false }: { etiqueta: string; valor: string; pendiente?: boolean }) {
  return <div className={pendiente ? styles.filaPendiente : undefined}>
    <dt>{etiqueta}</dt>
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
  if (!vista || vista.error) return <div className={styles.pagina}>
    <DashboardSidebar items={navegacion} activeHref="/dashboard/iva" coverageLabel="Todas las sedes y bodegas"
      includeCierre={puedeAccederCierre(user)} panelLabel="Panel administrativo" footerMode="logout" />
    <main className={styles.contenido}>
      <section className={styles.panel}>
        <div className={styles.panelBody}>
          <h1>IVA y utilidad</h1>
          <p role="alert">{vista?.error ?? "No se pudo leer el resumen fiscal. Verifica que el módulo esté instalado y vuelve a intentar."}</p>
          <div className={styles.errorActions}>
            <Link className={styles.primario} href="/dashboard/iva">Consultar el mes actual</Link>
            <Link className={styles.boton} href="/dashboard">Ir al inicio</Link>
          </div>
        </div>
      </section>
    </main>
  </div>;

  const { resumen: r, cobertura, periodo, bolsa } = vista;
  const hayVentas = r.ventas + r.reversiones > 0;
  const sinCobertura = r.sinDesglose > 0 && !hayVentas;
  const valorVenta = (valor: string) => sinCobertura ? "Sin desglose" : moneda.format(Number(valor));
  const documentosDelMes = bolsa ? bolsa.facturas + bolsa.notas : 0;
  const estadoBolsa = !bolsa ? "IVA facturado no disponible"
    : !bolsa.primerDocumento ? "Sin documentos aceptados"
      : documentosDelMes ? numero.format(documentosDelMes) + (documentosDelMes === 1 ? " documento este mes" : " documentos este mes")
        : "Sin documentos este mes";
  const mesSinActividad = !hayVentas && !r.compras && !r.sinDesglose && !r.lotesStand;
  return <div className={styles.pagina}>
    <DashboardSidebar items={navegacion} activeHref="/dashboard/iva" coverageLabel={cobertura}
      includeCierre={puedeAccederCierre(user)} panelLabel="Panel administrativo" footerMode="logout" />
    <main className={styles.contenido}>
      <header className={styles.encabezado}>
        <div className={styles.headingCopy}>
          <h1>IVA y utilidad</h1>
          <p>Consultado · {periodo.label} · {cobertura}</p>
        </div>
        <form method="get" action="/dashboard/iva" className={styles.filtros}>
          <label>Mes
            <span className={styles.filterControl}>
              <DashboardIcon name="calendar" className={styles.filterIcon} />
              <input type="month" name="period" defaultValue={periodo.key} min="1900-01" max="9998-12" required />
            </span>
          </label>
          <label>Cobertura
            <span className={styles.filterControl}>
              <DashboardIcon name="store" className={styles.filterIcon} />
              <select name="sedeId" defaultValue={vista.seleccion}>
                <option value="">Todas las sedes y bodegas</option>
                <option value="central">Compras y stock centrales</option>
                {vista.sedes.map(s => <option key={s.id} value={s.id}>{s.nombre}</option>)}
              </select>
            </span>
          </label>
          <button className={styles.primario} type="submit">Consultar</button>
        </form>
      </header>

      <dl className={styles.resumen} aria-label="Resumen fiscal del mes consultado">
        <Indicador principal etiqueta={Number(r.saldo) < 0 && !sinCobertura ? "Saldo estimado a favor del mes" : "IVA del mes antes de pagos"}
          valor={sinCobertura ? "Sin desglose" : moneda.format(Math.abs(Number(r.saldo)))} icono="wallet" />
        <Indicador principal etiqueta="Utilidad del mes" valor={valorVenta(r.utilidad)} icono="coins" />
        <Indicador principal etiqueta="Margen sobre ventas netas" icono="pie"
          valor={r.margen === null ? "No aplica" : Number(r.margen).toLocaleString("es-CO") + " %"} />
      </dl>

      {(r.sinDesglose > 0 || r.lotesStand > 0) && <div className={styles.alertas}>
        {r.sinDesglose > 0 && <p className={styles.aviso} role="status">
          <strong>Cobertura parcial.</strong> Este resumen omite {r.sinDesglose} {r.sinDesglose === 1 ? "venta" : "ventas"} sin desglose fiscal.
          Se conservan los importes históricos en los reportes originales.
        </p>}
        {r.lotesStand > 0 && <p className={styles.aviso} role="status">
          <strong>IVA parcial.</strong> Hay {r.lotesStand} {r.lotesStand === 1 ? "lote fiscal de stand" : "lotes fiscales de stands"} por conciliar en el resultado minorista de este período.
          El resultado minorista excluye sus facturas y notas crédito hasta validar el NIT y determinar si corresponden a operaciones independientes.
        </p>}
      </div>}

      <div className={styles.paneles}>
        <section className={styles.panel} aria-labelledby="resultado-mes">
          <h2 className={styles.panelTitle} id="resultado-mes"><DashboardIcon name="document" />Resultado del mes</h2>
          <div className={styles.panelBody}>
            <dl className={styles.filas}>
              <Fila etiqueta="Ventas con IVA" valor={valorVenta(r.total)} />
              <Fila etiqueta="Ventas netas sin IVA" valor={valorVenta(r.neto)} />
              <Fila etiqueta="IVA generado" valor={valorVenta(r.generado)} />
              <Fila etiqueta="IVA descontable en compras" valor={moneda.format(Number(r.descontable))} />
            </dl>
            {mesSinActividad
              ? <p className={styles.nota} role="status">Sin ventas minoristas ni compras registradas para este mes y cobertura.</p>
              : <p className={styles.nota}>{r.ventas} ventas · {r.reversiones} reversiones · {r.compras} compras documentadas</p>}
            <details className={styles.calculo}>
              <summary>Cómo se calcula <DashboardIcon name="chevron" className={styles.seccionChevron} /></summary>
              <p>El saldo estima la diferencia entre IVA generado y descontable de las operaciones registradas.
                Las reversiones se restan en su fecha. El descontable se asigna al lugar de compra, incluso si el equipo se trasladó.
                El panel financiero aplica la reserva operativa que excluye contado e iPhone y descuenta los pagos registrados en cartera.</p>
              <p>La utilidad real incluye las notas crédito confirmadas según su fecha de emisión. Descuenta el costo contable, las comisiones y los gastos registrados en cada venta.
                Si falta el desglose de compra, se conserva el costo histórico completo.</p>
            </details>
          </div>
        </section>

        <section className={styles.panel} aria-labelledby="inventario-actual">
          <h2 className={styles.panelTitle} id="inventario-actual"><DashboardIcon name="inventory" />Inventario disponible hoy</h2>
          <div className={styles.panelBody}>
            <dl className={styles.filas}>
              <Fila etiqueta="Adquiridos con IVA" valor={numero.format(r.conIva)} />
              <Fila etiqueta="Adquiridos sin IVA" valor={numero.format(r.sinIva)} />
              <Fila etiqueta="Sin información de compra" valor={numero.format(r.sinInformacion)} pendiente={r.sinInformacion > 0} />
            </dl>
            <p className={styles.nota}>Equipos en bodega según su ubicación actual. El mes aplica al resultado fiscal.</p>
            {r.ubicacionMultiple > 0 && <p className={styles.aviso} role="status">
              Se detectaron ubicaciones simultáneas para {r.ubicacionMultiple} IMEI. Cada equipo se cuenta una vez en la ubicación más reciente.
            </p>}
          </div>
        </section>
      </div>

      {(vista.seleccion !== "central" || esAdministradorCentral(user)) && <div className={styles.desplegables}>
        {vista.seleccion !== "central" && <details className={styles.seccionDesplegable}>
          <summary className={styles.seccionSummary}>
            <span className={styles.seccionLabel}><DashboardIcon name="catalog" />Bolsa IVA</span>
            <span className={styles.estadoBolsa} data-tone={!bolsa || !bolsa.primerDocumento ? "warning" : "neutral"}>{estadoBolsa}</span>
            <DashboardIcon name="chevron" className={styles.seccionChevron} />
          </summary>
          <div className={styles.seccionBody}>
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
          </div>
        </details>}
        {esAdministradorCentral(user) && <details className={styles.seccionDesplegable}>
          <summary className={styles.seccionSummary}>
            <span className={styles.seccionLabel}><DashboardIcon name="settings" />Reglas de IVA</span>
            <DashboardIcon name="chevron" className={styles.seccionChevron} />
          </summary>
          <div className={styles.seccionBody}><ReglasIva /></div>
        </details>}
      </div>}
    </main>
  </div>;
}
