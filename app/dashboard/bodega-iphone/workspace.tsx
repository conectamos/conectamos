"use client";

import { DetalleCompra } from "@/app/inventario/_components/detalle-compra";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import DashboardIcon, { type DashboardIconName } from "@/app/dashboard/_components/dashboard-icon";
import { CONDICIONES_IPHONE, LIMITE_LOTE_IPHONE, type IphoneItem, type IphoneProveedor } from "@/lib/bodega-iphone-domain";
import { formatoFechaHora, formatoNumero, formatoPesos } from "@/lib/monthly-reports-view";
import WarehouseDialog, { type SedeOption, type WarehouseAction } from "./warehouse-dialog";
import {
  available, conditionLabels, dateLabel, dueLabels, dueStatus, exportInventory, financialLabels, iphoneRequest,
  physicalLabels, purchaseSupplierLabel, sedeDestinoActual,
} from "./warehouse-view";
import styles from "./warehouse.module.css";

type WarehouseData = { items: IphoneItem[]; sedes: SedeOption[]; proveedores: IphoneProveedor[]; hoy: string };
type IphoneCash = {
  ingresos: number;
  egresos: number;
  saldo: number;
  cantidad: number;
  movimientos: { id: number; fecha: string; tipo: "INGRESO" | "EGRESO"; valor: number; descripcion: string | null }[];
};
type IphoneCashResult = { data: IphoneCash; error?: never } | { data?: never; error: string } | null;
type Filters = {
  query: string; condition: string; color: string; site: string; financial: string; due: string; from: string; to: string;
};
const emptyFilters: Filters = { query: "", condition: "", color: "", site: "", financial: "", due: "", from: "", to: "" };
const perPage = 25;
const sum = (items: IphoneItem[], key: "costo" | "saldo" | "pagado" | "porRecuperar") => items.reduce((value, item) => value + item[key], 0);

function SectionHeading({ icon, title, description, id }: {
  icon: DashboardIconName; title: string; description: string; id?: string;
}) {
  return <div className={styles.sectionHeading}>
    <span className={styles.sectionIcon}><DashboardIcon name={icon} /></span>
    <div><h2 id={id}>{title}</h2><p>{description}</p></div>
  </div>;
}

function WarehouseSummary({ items, today }: { items: IphoneItem[]; today: string }) {
  const stock = items.filter(available);
  const inBranches = items.filter((item) => sedeDestinoActual(item) !== null &&
    (item.estadoFisico === "EN_SEDE" || (item.estadoFisico === "VENDIDO" && item.porRecuperar > 0)));
  const pending = items.filter((item) => item.saldo > 0);
  const overdue = pending.filter((item) => dueStatus(item, today) === "vencida");
  const dueSoon = pending.filter((item) => dueStatus(item, today) === "proxima");
  const suppliers = [
    { label: "Pendiente", value: sum(items, "saldo"), count: pending.length, tone: "pending" },
    { label: "Pagado", value: sum(items, "pagado"), tone: "neutral" },
    { label: "Vencidas", value: sum(overdue, "saldo"), count: overdue.length, tone: "overdue" },
    { label: "Vencen en 5 días", value: sum(dueSoon, "saldo"), count: dueSoon.length, tone: "upcoming" },
  ];
  return (
    <section className={styles.metrics} aria-label="Indicadores de Bodega iPhone">
      <article>
        <SectionHeading icon="inventory" title="Inventario disponible" description="Equipos listos para enviar" />
        <dl className={styles.stockValues}>
          <div><dt>Equipos</dt><dd>{formatoNumero(stock.length)}</dd></div>
          <div><dt>Valor del inventario</dt><dd>{formatoPesos(sum(stock, "costo"))}</dd></div>
        </dl>
        <dl className={styles.stockBreakdown}>
          {CONDICIONES_IPHONE.map((condition) => <div key={condition}>
            <dt>{conditionLabels[condition]}</dt>
            <dd>{formatoNumero(stock.filter((item) => item.condicion === condition).length)}</dd>
          </div>)}
        </dl>
      </article>
      <article>
        <SectionHeading icon="wallet" title="Deuda con proveedores" description="Pagos de las compras de equipos" />
        <dl className={styles.supplierTotals}>
          {suppliers.map(({ label, value, count, tone }) => <div key={label} data-tone={tone}>
            <dt>{label}</dt>
            <dd>{formatoPesos(value)}</dd>
            {count !== undefined && <dd className={styles.summaryCount}>{formatoNumero(count)} <span className={styles.srOnly}>equipos</span></dd>}
          </div>)}
        </dl>
      </article>
      <article>
        <SectionHeading icon="store" title="Envíos a sedes" description="Equipos actualmente en sede y saldos por cobrar" />
        <dl className={styles.shipmentTotals}>
          <div><dt><DashboardIcon name="send" /> Equipos enviados</dt><dd>{formatoNumero(inBranches.length)}</dd></div>
          <div><dt><DashboardIcon name="receivable" /> Por recuperar de las sedes</dt><dd>{formatoPesos(sum(items, "porRecuperar"))}</dd></div>
        </dl>
        <p className={styles.shipmentNote}>iPhone Angie · El cobro a la sede se activa al confirmar el envío.</p>
      </article>
    </section>
  );
}

function WarehouseCash({ result, onRefresh }: { result: IphoneCashResult; onRefresh: () => void }) {
  const cash = result?.data;
  return <section id="caja-iphone" className={`${styles.inventory} ${styles.cashSection}`} aria-labelledby="iphone-cash-title" aria-busy={!result}>
    <div className={styles.cashHeader}>
      <SectionHeading icon="cash" id="iphone-cash-title" title="Caja de Bodega iPhone" description="Ingresos de las sedes y egresos por compras y pagos a proveedores." />
      <div className={styles.headerActions}>
        <Link href="/caja?cuenta=BODEGA_IPHONE" className={styles.button}>Ver movimientos</Link>
        <button type="button" className={styles.button} onClick={onRefresh} disabled={!result}><DashboardIcon name="refresh" /> Actualizar caja</button>
      </div>
    </div>
    {!result && <p role="status" className={styles.cashEmpty}>Consultando caja de Bodega iPhone…</p>}
    {result?.error && <p role="alert" className={styles.error}>{result.error}</p>}
    {cash && <>
      <dl className={styles.cashMetrics}>
        <div><dt>Saldo disponible</dt><dd className={styles.cashTotal} data-tone={cash.saldo < 0 ? "negative" : undefined}>{formatoPesos(cash.saldo)}</dd></div>
        <div><dt>Ingresos acumulados</dt><dd className={styles.cashIncome}>{formatoPesos(cash.ingresos)}</dd></div>
        <div><dt>Egresos acumulados</dt><dd className={styles.cashExpense}>{formatoPesos(cash.egresos)}</dd></div>
        <div><dt>Movimientos registrados</dt><dd>{formatoNumero(cash.cantidad)}</dd></div>
      </dl>
      {cash.movimientos.length === 0 ? <p className={styles.cashEmpty}>Todavía no hay movimientos registrados en esta caja.</p> : <details className={styles.cashLedger}>
        <summary>Últimos movimientos <span>{formatoNumero(cash.movimientos.length)} de {formatoNumero(cash.cantidad)}</span></summary>
        <ul aria-label="Movimientos recientes de Bodega iPhone">{cash.movimientos.map((item) => {
          const egreso = item.tipo === "EGRESO";
          return <li key={item.id}>
            <time dateTime={item.fecha}>{formatoFechaHora(item.fecha)}</time>
            <span className={`${styles.cashMovementType} ${egreso ? styles.cashExpense : styles.cashIncome}`}>{egreso ? "Egreso" : "Ingreso"}</span>
            <span className={styles.cashDescription}>{item.descripcion || (egreso ? "Pago a proveedor" : "Pago de iPhone Angie")}</span>
            <strong className={egreso ? styles.cashExpense : styles.cashIncome}>{formatoPesos(egreso ? -item.valor : item.valor)}</strong>
          </li>;
        })}</ul>
      </details>}
    </>}
  </section>;
}

function FilterPanel({ filters, items, sedes, update, clear, exportControl }: {
  filters: Filters; items: IphoneItem[]; sedes: SedeOption[];
  update: (key: keyof Filters, value: string) => void; clear: () => void;
  exportControl: ReactNode;
}) {
  const [more, setMore] = useState(false);
  const active = Object.values(filters).some(Boolean);
  const extraCount = [filters.color, filters.due, filters.from, filters.to].filter(Boolean).length;
  const colors = [...new Set(items.map((item) => item.color))].sort((a, b) => a.localeCompare(b, "es"));
  const sites = new Map(sedes.map((sede) => [sede.id, sede.nombre]));
  for (const item of items) {
    const destination = sedeDestinoActual(item);
    if (destination && item.sedeId != null && !sites.has(item.sedeId)) sites.set(item.sedeId, destination);
  }
  const selectedSiteId = Number(filters.site);
  if (selectedSiteId > 0 && !sites.has(selectedSiteId)) sites.set(selectedSiteId, `Sede #${selectedSiteId}`);

  return (
    <div className={styles.filterPanel} role="group" aria-label="Filtros de inventario">
      <div className={styles.filters}>
        <label className={styles.search}>
          <span className={styles.srOnly}>Buscar por IMEI o referencia</span>
          <span className={styles.searchInput}>
            <DashboardIcon name="search" />
            <input type="search" placeholder="Buscar por IMEI o referencia" value={filters.query}
              onChange={(event) => update("query", event.target.value)} />
          </span>
        </label>
        <label className={styles.destinationFilter}>
          <span>Sede destino</span>
          <select value={filters.site} onChange={(event) => update("site", event.target.value)}>
            <option value="">Todos los equipos</option>
            <option value="sin-envio">Sin envío activo</option>
            {[...sites].sort((a, b) => a[1].localeCompare(b[1], "es")).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
        </label>
        <label className={styles.conditionFilter}><span className={styles.srOnly}>Condición</span><select value={filters.condition} onChange={(event) => update("condition", event.target.value)}>
          <option value="">Condición</option>
          {CONDICIONES_IPHONE.map((condition) => <option key={condition} value={condition}>{conditionLabels[condition]}</option>)}
        </select></label>
        <label><span className={styles.srOnly}>Pago al proveedor</span><select value={filters.financial} onChange={(event) => update("financial", event.target.value)}>
          <option value="">Pago al proveedor</option>{Object.entries(financialLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select></label>
        <button type="button" className={styles.button} aria-expanded={more} aria-controls="iphone-extra-filters" onClick={() => setMore(!more)}>
          Más filtros{extraCount > 0 && ` (${extraCount})`} <DashboardIcon name="chevron" />
        </button>
        {exportControl}
      </div>
      <div className={styles.extraFilters} id="iphone-extra-filters" hidden={!more}>
        <label>Color<select value={filters.color} onChange={(event) => update("color", event.target.value)}>
          <option value="">Todos</option>{colors.map((color) => <option key={color}>{color}</option>)}
        </select></label>
        <label>Vencimiento<select value={filters.due} onChange={(event) => update("due", event.target.value)}>
          <option value="">Todos</option>{Object.entries(dueLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select></label>
        <label>Vence desde<input type="date" value={filters.from} max={filters.to || undefined}
          onChange={(event) => update("from", event.target.value)} /></label>
        <label>Vence hasta<input type="date" value={filters.to} min={filters.from || undefined}
          onChange={(event) => update("to", event.target.value)} /></label>
      </div>
      {active && <div className={styles.filterReset}><button type="button" className={styles.textButton} onClick={clear}>Limpiar filtros</button></div>}
    </div>
  );
}

function visibleItems(items: IphoneItem[], filters: Filters, today: string) {
  const query = filters.query.trim().toLocaleLowerCase("es-CO");
  return items.filter((item) => {
    const site = sedeDestinoActual(item) ? String(item.sedeId) : "sin-envio";
    return (
      (!query || item.imei.includes(query) || item.referencia.toLocaleLowerCase("es-CO").includes(query)) &&
      (!filters.condition || item.condicion === filters.condition) &&
      (!filters.color || item.color === filters.color) &&
      (!filters.site || site === filters.site) &&
      (!filters.financial || item.estadoFinanciero === filters.financial) &&
      (!filters.due || dueStatus(item, today) === filters.due) &&
      (!filters.from || (item.vencimiento != null && item.vencimiento >= filters.from)) &&
      (!filters.to || (item.vencimiento != null && item.vencimiento <= filters.to))
    );
  });
}

function EquipmentActionButton({ label, icon, imei, tone = "neutral", disabledReason, onClick }: {
  label: string;
  icon: DashboardIconName;
  imei: string;
  tone?: "neutral" | "dark" | "success" | "danger";
  disabledReason?: string;
  onClick: () => void;
}) {
  return <button type="button" className={styles.rowAction} data-tone={tone}
    aria-label={`${label} ${imei}${disabledReason ? `. ${disabledReason}` : ""}`} title={disabledReason || label}
    disabled={Boolean(disabledReason)} onClick={onClick}>
    <DashboardIcon name={icon} /><span>{label}</span>
  </button>;
}

export default function IphoneWarehouse() {
  const [result, setResult] = useState<{ data?: WarehouseData; error?: string } | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [reload, setReload] = useState(0);
  const [cashResult, setCashResult] = useState<IphoneCashResult>(null);
  const [cashReload, setCashReload] = useState(0);
  const [notice, setNotice] = useState("");
  const [exportError, setExportError] = useState("");
  const [exporting, setExporting] = useState(false);
  const [filters, setFilters] = useState(emptyFilters);
  const [selection, setSelection] = useState<Set<number>>(new Set());
  const [page, setPage] = useState(1);
  const [action, setAction] = useState<WarehouseAction | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void iphoneRequest<WarehouseData>({ signal: controller.signal }, "?archivados=1")
      .then((data) => {
        if (!controller.signal.aborted) setResult({ data });
      })
      .catch((error: Error) => {
        if (!controller.signal.aborted) setResult({ error: error.message });
      });
    return () => controller.abort();
  }, [reload]);

  useEffect(() => {
    const controller = new AbortController();
    void iphoneRequest<{ caja: IphoneCash }>({ signal: controller.signal }, "?caja=1")
      .then(({ caja }) => {
        if (!caja || !Number.isFinite(caja.ingresos) || !Number.isFinite(caja.egresos) || !Number.isFinite(caja.saldo) || !Number.isSafeInteger(caja.cantidad) || !Array.isArray(caja.movimientos)) {
          throw new Error("No se pudo consultar la caja de Bodega iPhone.");
        }
        if (!controller.signal.aborted) setCashResult({ data: caja });
      })
      .catch((error: Error) => {
        if (!controller.signal.aborted) setCashResult({ error: error.message });
      });
    return () => controller.abort();
  }, [cashReload]);

  function refreshCash() {
    setCashResult(null);
    setCashReload((current) => current + 1);
  }

  function refresh() {
    setResult(null);
    setSelection(new Set());
    setReload((current) => current + 1);
    refreshCash();
  }

  function changeFilters(next: Filters) {
    setFilters(next);
    setSelection(new Set());
    setPage(1);
  }

  function toggleArchived() {
    setShowArchived((current) => !current);
    setExportError("");
    changeFilters(emptyFilters);
  }

  const data = result?.data;
  const inventory = data?.items.filter((item) => item.archivado === showArchived) ?? [];
  const filtered = data ? visibleItems(inventory, filters, data.hoy) : [];
  const pages = Math.max(1, Math.ceil(filtered.length / perPage));
  const currentPage = Math.min(page, pages);
  const rows = filtered.slice((currentPage - 1) * perPage, currentPage * perPage);
  const checked = filtered.filter((item) => selection.has(item.id));
  const exceedsLimit = checked.length > LIMITE_LOTE_IPHONE;
  const editableCount = checked.filter((item) => item.puedeEditar).length;
  const returnableCount = checked.filter((item) => item.puedeRegresar).length;
  const removableCount = checked.filter((item) => item.puedeEliminar).length;
  const allHaveBalance = checked.every((item) => item.saldo > 0);
  const oneSupplier = new Set(checked.map((item) => item.proveedorId)).size <= 1;
  const allPageChecked = rows.length > 0 && rows.every((item) => selection.has(item.id));

  function togglePage() {
    setSelection((previous) => {
      const next = new Set(previous);
      for (const item of rows) {
        if (allPageChecked) next.delete(item.id);
        else next.add(item.id);
      }
      return next;
    });
  }

  function toggleItem(id: number) {
    setSelection((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function download() {
    if (!data || exporting) return;
    setExporting(true);
    setExportError("");
    try {
      await exportInventory(checked.length ? checked : filtered, data.hoy);
    } catch {
      setExportError("No se pudo exportar el archivo. Intenta de nuevo.");
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className={styles.workspace}>
      <header className={styles.heading}>
        <div className={styles.headingIntro}>
          <span className={styles.sectionIcon}><DashboardIcon name="inventory" /></span>
          <div><h1>Bodega iPhone</h1><p>Inventario, compras y envíos de equipos iPhone.</p></div>
        </div>
        <div className={styles.headerActions}>
          <button type="button" className={styles.button} aria-pressed={showArchived} onClick={toggleArchived}>
            Equipos eliminados
          </button>
          {!showArchived && <button type="button" className={`${styles.button} ${styles.primary}`} disabled={!data} onClick={() => setAction({ type: "intake" })}>
            <DashboardIcon name="plus" /> Ingresar equipos
          </button>}
        </div>
      </header>
      <p className={styles.notice} role="status">{notice}</p>
      {!result && <p className={styles.state} role="status">Cargando inventario de iPhone…</p>}
      {result?.error && <div className={styles.state}>
        <p className={styles.error} role="alert">{result.error}</p>
        <button type="button" className={styles.button} onClick={refresh}><DashboardIcon name="refresh" /> Reintentar</button>
      </div>}
      {data && <WarehouseSummary items={data.items.filter((item) => !item.archivado || item.enviado || item.deuda > 0)} today={data.hoy} />}
      <WarehouseCash result={cashResult} onRefresh={refreshCash} />
      {data && <>
        <section className={styles.inventory} aria-labelledby="iphone-inventory-title">
          <div className={styles.listHeader}>
            <SectionHeading id="iphone-inventory-title" icon="catalog" title={showArchived ? "Equipos eliminados" : "Inventario"}
              description={showArchived ? "Consulta el historial, paga saldos pendientes o restaura equipos." : "Equipos iPhone por condición, ubicación y estado de compra."} />
          </div>
          {exportError && <p className={styles.error} role="alert">{exportError}</p>}
          <FilterPanel filters={filters} items={inventory} sedes={data.sedes}
            update={(key, value) => changeFilters({ ...filters, [key]: value })} clear={() => changeFilters(emptyFilters)}
            exportControl={<button type="button" className={`${styles.button} ${styles.exportButton}`}
              disabled={filtered.length === 0 || exporting} onClick={() => void download()}>
              <DashboardIcon name="download" /> {exporting ? "Exportando…" : checked.length > 0 ? "Exportar selección" : "Exportar a Excel"}
            </button>} />
          {!showArchived && checked.length > 0 && <div className={styles.selection}>
            <strong>{formatoNumero(checked.length)} seleccionados</strong>
            <button type="button" className={styles.button} disabled={exceedsLimit || editableCount !== checked.length}
              title={editableCount !== checked.length ? "Todos los equipos seleccionados deben permitir la edición." : undefined}
             onClick={() => setAction({ type: "editBatch", items: checked })}><DashboardIcon name="settings" /> Editar selección</button>
            <button type="button" className={styles.button} disabled={exceedsLimit || !checked.every(available) || data.sedes.length === 0}
              onClick={() => setAction({ type: "dispatch", items: checked })}><DashboardIcon name="send" /> Enviar a sede</button>
            <button type="button" className={`${styles.button} ${styles.selectionReturn}`} disabled={exceedsLimit || returnableCount !== checked.length}
              title={returnableCount !== checked.length ? "Todos los equipos seleccionados deben permitir la devolución." : undefined}
              onClick={() => setAction({ type: "returnBatch", items: checked })}><DashboardIcon name="inventory" /> Devolver a bodega</button>
            <button type="button" className={`${styles.button} ${styles.supplierRemove}`} disabled={exceedsLimit || removableCount !== checked.length}
              title={removableCount !== checked.length ? "Todos los equipos seleccionados deben estar disponibles para eliminar." : undefined}
              onClick={() => setAction({ type: "archiveBatch", items: checked })}><DashboardIcon name="close" /> Eliminar selección</button>
            <button type="button" className={styles.button} disabled={exceedsLimit || !allHaveBalance || !oneSupplier}
              onClick={() => setAction({ type: "payment", items: checked })}><DashboardIcon name="wallet" /> Pagar al proveedor</button>
            <button type="button" className={styles.textButton} onClick={() => setSelection(new Set())}>Limpiar selección</button>
            <span className={styles.selectionEligibility}>{formatoNumero(editableCount)} editables · {formatoNumero(returnableCount)} para devolver · {formatoNumero(removableCount)} para eliminar.</span>
            {exceedsLimit && <span>Puedes gestionar hasta {LIMITE_LOTE_IPHONE} equipos por operación.</span>}
            {!checked.every(available) && <span>Selecciona solo equipos en bodega para enviarlos.</span>}
            {!allHaveBalance && <span>Selecciona solo equipos con saldo para pagar.</span>}
            {allHaveBalance && !oneSupplier && <span>Registra un pago separado para cada proveedor.</span>}
          </div>}
          {rows.length === 0 ? (
            <p className={styles.empty}>{inventory.length ? "No hay equipos que coincidan con los filtros." :
              showArchived ? "No hay equipos eliminados." : "Aún no se han ingresado equipos."}</p>
          ) : (
            <div className={styles.tableRegion} tabIndex={0} role="region" aria-label="Tabla de equipos">
              <table className={styles.table}>
                <thead><tr>
                  {!showArchived && <th scope="col" className={styles.selectionColumn}><label className={styles.checkboxControl}>
                    <input type="checkbox" checked={allPageChecked} onChange={togglePage} aria-label="Seleccionar equipos de esta página" />
                  </label></th>}
                  <th scope="col">Referencia</th><th scope="col">IMEI</th>
                  <th scope="col">Condición y batería</th><th scope="col">Color</th>
                  <th scope="col">Ubicación / estado</th><th scope="col" className={styles.destination}>Sede destino actual</th><th scope="col">Proveedor de compra</th>
                  <th scope="col">Pago al proveedor</th><th scope="col">Vencimiento</th>
                  <th scope="col" className={styles.receivable}>Por recuperar de sede</th><th scope="col">Acciones</th>
                </tr></thead>
                <tbody>{rows.map((item) => {
                  const due = dueStatus(item, data.hoy);
                  const destino = sedeDestinoActual(item);
                  const enBodega = item.archivado || available(item);
                  return <tr key={item.id} data-selected={selection.has(item.id) || undefined}>
                    {!showArchived && <td className={styles.selectionColumn}><label className={styles.checkboxControl}>
                      <input type="checkbox" checked={selection.has(item.id)} onChange={() => toggleItem(item.id)} aria-label={`Seleccionar ${item.imei}`} />
                    </label></td>}
                    <th scope="row">
                      <strong>{item.referencia}</strong>
                      <small>{item.capacidad} · {formatoPesos(item.costo)}</small>
                      <DetalleCompra compra={item.compra} />
                    </th>
                    <td><code className={styles.imei}>{item.imei}</code>
                      {item.fechaIngreso && <small>Ingreso <time dateTime={item.fechaIngreso}>{dateLabel(item.fechaIngreso)}</time></small>}
                    </td>
                    <td><span className={styles.badge} data-condition={item.condicion}>{conditionLabels[item.condicion]}</span>
                      <small>{item.bateria == null ? "Sin registrar" : `${item.bateria} %`}</small>
                    </td>
                    <td>{item.color}</td>
                    <td><div className={styles.location}><DashboardIcon name="pin" /><div>
                      <strong>{enBodega ? "Bodega iPhone" : physicalLabels[item.estadoFisico]}</strong>
                      {enBodega && (item.archivado || item.estadoFisico !== "DISPONIBLE") && <small>{item.archivado ? "Eliminado" : physicalLabels[item.estadoFisico]}</small>}
                    </div></div></td>
                    <td className={styles.destination}>{destino ? <strong>{destino}</strong> : <small>Sin envío activo</small>}</td>
                    <td className={styles.supplierName}>{purchaseSupplierLabel(item.proveedor)}</td>
                    <td><span className={styles.badge} data-payment={item.estadoFinanciero}>{financialLabels[item.estadoFinanciero]}</span>
                      {item.saldo > 0 && <small>Saldo {formatoPesos(item.saldo)}</small>}
                      {item.fechaDeuda && <small>Deuda del <time dateTime={item.fechaDeuda}>{dateLabel(item.fechaDeuda)}</time></small>}
                    </td>
                    <td>{item.vencimiento ? <time dateTime={item.vencimiento} className={styles.dueDate}>{dateLabel(item.vencimiento)}</time> : <small>Sin fecha</small>}
                      {(due === "proxima" || due === "vencida") && <span className={styles.badge} data-due={due}>{dueLabels[due]}</span>}
                    </td>
                    <td className={styles.receivable}>
                      {destino != null && item.prestamoId != null && item.estadoFisico !== "PENDIENTE_RECEPCION" ? <>
                        <strong>{formatoPesos(item.porRecuperar)}</strong>
                        <small>iPhone Angie · Envío #{item.prestamoId}</small>
                      </> : "—"}
                    </td>
                    <td><div className={styles.rowActions}>
                      {!item.archivado ? <>
                        <EquipmentActionButton label="Editar" icon="settings" imei={item.imei}
                          disabledReason={item.puedeEditar ? undefined : "El estado del equipo requiere conservar su ficha actual."}
                          onClick={() => setAction({ type: "edit", item })} />
                        <EquipmentActionButton label="Enviar a sede" icon="send" imei={item.imei} tone="dark"
                          disabledReason={!available(item) ? "Disponible para equipos en Bodega iPhone." : data.sedes.length === 0 ? "No hay sedes disponibles." : undefined}
                          onClick={() => setAction({ type: "dispatch", items: [item] })} />
                        <EquipmentActionButton label="Devolver a bodega" icon="inventory" imei={item.imei} tone="success"
                          disabledReason={item.puedeRegresar ? undefined : available(item) ? "El equipo ya está en Bodega iPhone." : "La devolución requiere un equipo disponible en sede con un envío y saldo por recuperar activos."}
                          onClick={() => setAction({ type: "return", item })} />
                        <EquipmentActionButton label="Eliminar" icon="close" imei={item.imei} tone="danger"
                          disabledReason={item.puedeEliminar ? undefined : "Disponible para equipos en Bodega iPhone con el traslado cerrado."}
                          onClick={() => setAction({ type: "archive", item })} />
                      </> : <EquipmentActionButton label="Restaurar" icon="refresh" imei={item.imei} tone="success"
                        onClick={() => setAction({ type: "restore", item })} />}
                      <EquipmentActionButton label="Ver detalle" icon="document-search" imei={item.imei}
                        onClick={() => setAction({ type: "history", item })} />
                      {item.saldo > 0 && <EquipmentActionButton label="Pagar al proveedor" icon="wallet" imei={item.imei}
                        onClick={() => setAction({ type: "payment", items: [item] })} />}
                    </div></td>
                  </tr>;
                })}</tbody>
              </table>
            </div>
          )}
          {rows.length > 0 && <div className={styles.pagination} aria-label="Paginación">
            <span>Mostrando {formatoNumero((currentPage - 1) * perPage + 1)}–{formatoNumero((currentPage - 1) * perPage + rows.length)} de {formatoNumero(filtered.length)} equipos</span>
            {pages > 1 && <div className={styles.pageControls}>
              <button className={styles.button} disabled={currentPage === 1} type="button" onClick={() => setPage(currentPage - 1)}>Anterior</button>
              <span>Página {currentPage} de {pages}</span>
              <button className={styles.button} disabled={currentPage === pages} type="button" onClick={() => setPage(currentPage + 1)}>Siguiente</button>
            </div>}
          </div>}
        </section>
        {action && <WarehouseDialog action={action} today={data.hoy} sedes={data.sedes} proveedores={data.proveedores}
          onProveedoresChange={(proveedores) => setResult((current) => current?.data
            ? { data: { ...current.data, proveedores } } : current)} onClose={() => setAction(null)}
          onSuccess={(message) => { setNotice(message); setAction(null); refresh(); }} />}
      </>}
    </div>
  );
}
