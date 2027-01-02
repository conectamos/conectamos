import Link from "next/link";
import { notFound } from "next/navigation";
import { puedeConsultarIva } from "@/lib/access-control";
import { requireNonVendorPage } from "@/lib/page-access";
import type { VentaFiscal } from "@/lib/iva";
import prisma from "@/lib/prisma";
import { leerVentaArchivada } from "@/lib/venta-eliminacion";
import styles from "../../nuevo/sale-review.module.css";

const moneda = new Intl.NumberFormat("es-CO", {
  style: "currency", currency: "COP", minimumFractionDigits: 0, maximumFractionDigits: 2,
});

export default async function VentaGuardada({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireNonVendorPage();
  const id = Number((await params).id);
  if (!Number.isSafeInteger(id) || id < 1 || id > 2147483647) notFound();
  const central = puedeConsultarIva(user);
  const activa = await prisma.venta.findFirst({
    where: { id, ...(central ? {} : { sedeId: user.sedeId }) },
    select: { idVenta: true, serial: true, descripcion: true, fecha: true, utilidad: true,
      comision: true, salida: true, ingreso: true, sede: { select: { nombre: true } } },
  });
  const archivada = activa ? null : await leerVentaArchivada(id);
  if (!activa && (!archivada || (!central && archivada.venta.sedeId !== user.sedeId))) notFound();
  const original = activa ?? archivada!.venta;
  const venta = {
    idVenta: String(original.idVenta), serial: String(original.serial),
    descripcion: original.descripcion == null ? "Venta" : String(original.descripcion),
    fecha: original.fecha instanceof Date ? original.fecha : new Date(original.fecha),
    utilidad: Number(original.utilidad), ingreso: Number(original.ingreso),
    comision: Number(original.comision), salida: Number(original.salida),
    sede: activa?.sede ?? archivada!.venta.sede,
  };
  const [doc] = await prisma.$queryRaw<{
    detalle: VentaFiscal; autor: string; motivo: string | null; numeroFactura: string | null; estadoFacturacion: string; siigoOmitidaPorPausa: boolean;
  }[]>`
    SELECT f.detalle, f.autor, r.motivo, v."numeroFactura", v."estadoFacturacion", v."siigoOmitidaPorPausa"
    FROM "VentaFiscal" f JOIN "RegistroVendedorVenta" v ON v.id = f."registroId"
    LEFT JOIN "ReversionFiscal" r ON r."ventaId" = f."ventaId" WHERE f."ventaId" = ${id}
  `;
  const fiscal = doc?.detalle;
  return <main className={styles.page}>
    <div className={styles.main}>
      <div className={styles.heading}>
        <div>
          <h1>Venta {venta.idVenta}</h1>
          <p>{venta.sede.nombre} · {venta.fecha.toLocaleString("es-CO", { timeZone: "America/Bogota" })}</p>
        </div>
        <Link className={styles.button} href="/ventas">Volver a ventas</Link>
      </div>
      {archivada && <section className={styles.card} aria-label="Constancia de eliminación">
        <header className={styles.cardHeader}><h2>Venta eliminada</h2></header>
        <div className={styles.taxFields}>
          <div><span>Fecha de eliminación</span><strong>{new Date(archivada.eliminacion.fecha).toLocaleString("es-CO", { timeZone: "America/Bogota" })}</strong></div>
          <div><span>Eliminada por</span><strong>{archivada.eliminacion.autor}</strong></div>
          <div><span>Motivo</span><strong>{archivada.eliminacion.motivo}</strong></div>
          {archivada.eliminacion.notaCreditoId && <div><span>Nota crédito</span><strong>{archivada.eliminacion.notaCreditoNombre || archivada.eliminacion.notaCreditoId}</strong></div>}
        </div>
        <p className={styles.emptyClient}>Se conserva el historial original de esta operación.</p>
      </section>}
      <section className={styles.card} aria-label="Operación guardada">
        <header className={styles.cardHeader}>
          <h2>{venta.descripcion}</h2><span>IMEI {venta.serial}</span>
        </header>
        {doc ? <>
          <p className={styles.emptyClient}>{archivada
            ? (doc.numeroFactura ? "Factura original " + doc.numeroFactura + " · " : "Facturación ") + doc.estadoFacturacion
            : doc.siigoOmitidaPorPausa && !doc.numeroFactura ? "Sin envío automático a Siigo · Omitida por pausa" : "Factura " + (doc.numeroFactura || "pendiente") + " · " + doc.estadoFacturacion} · {doc.autor}</p>
          {!archivada && fiscal.pausaFacturacion && !doc.numeroFactura && <p className={styles.taxWarning}>
            Factura en pausa · {fiscal.pausaFacturacion}. Revisa la obligación de facturar.
          </p>}
          {doc.motivo && <p className={styles.taxWarning}>Reversión registrada · {doc.motivo}</p>}
          {fiscal.lineas.map(linea => <div key={linea.regla.id} className={styles.taxRow}>
            <div><strong>{linea.descripcion}</strong><p>{linea.regla.tratamiento} · Regla #{linea.regla.id}</p></div>
            <div>Base gravable <strong>{moneda.format(linea.base)}</strong>
              {linea.descuento > 0 && <p>Descuento aplicado con IVA {moneda.format(linea.descuento)}</p>}</div>
            <div>IVA {linea.regla.porcentaje} % · {moneda.format(linea.iva)}</div>
            <strong>{moneda.format(linea.total)}</strong>
          </div>)}
          <div className={styles.taxFields}>
            <div><span>Venta neta</span><strong>{moneda.format(fiscal.neto)}</strong></div>
            <div><span>IVA generado</span><strong>{moneda.format(fiscal.iva)}</strong></div>
            <div><span>Total</span><strong>{moneda.format(fiscal.total)}</strong></div>
            {central && <div><span>Costo contable</span><strong>{moneda.format(fiscal.costoContable)}</strong></div>}
          </div>
        </> : <p className={styles.taxWarning}>Venta histórica sin desglose fiscal. Se conservan los valores registrados.</p>}
        <div className={styles.taxFields}>
          <div><span>Cobros directos netos</span><strong>{moneda.format(Number(venta.ingreso))}</strong></div>
          {fiscal && <div><span>Comisiones de canales</span><strong>{moneda.format(fiscal.comisionMedios + fiscal.comisionFinanciera)}</strong></div>}
          <div><span>Comisión y salida</span><strong>{moneda.format(Number(venta.comision) + Number(venta.salida))}</strong></div>
          <div><span>Utilidad original</span><strong>{moneda.format(Number(venta.utilidad))}</strong></div>
        </div>
      </section>
    </div>
  </main>;
}
