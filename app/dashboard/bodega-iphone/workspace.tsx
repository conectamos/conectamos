"use client";

import { useEffect, useState } from "react";
import DashboardIcon, { type DashboardIconName } from "@/app/dashboard/_components/dashboard-icon";
import { InventoryMetric } from "@/app/inventario/_components/inventory-dashboard-parts";
import { LIMITE_LOTE_IPHONE, type IphoneItem, type IphoneProveedor } from "@/lib/bodega-iphone-domain";
import { formatoNumero, formatoPesos } from "@/lib/monthly-reports-view";
import WarehouseDialog, { type SedeOption, type WarehouseAction } from "./warehouse-dialog";
import { available, dateLabel, dueLabels, dueStatus, exportInventory, financialLabels, iphoneRequest, physicalLabels } from "./warehouse-view";
import styles from "./warehouse.module.css";

type WarehouseData = { items: IphoneItem[]; sedes: SedeOption[]; proveedores: IphoneProveedor[]; hoy: string };
type Filters = {
  query: string; condition: string; color: string; site: string; financial: string; due: string; from: string; to: string;
};
const emptyFilters: Filters = { query: "", condition: "", color: "", site: "", financial: "", due: "", from: "", to: "" };
const perPage = 25;
const sum = (items: IphoneItem[], key: "costo" | "saldo" | "pagado" | "porRecuperar") => items.reduce((value, item) => value + item[key], 0);

function WarehouseSummary({ items, today }: { items: IphoneItem[]; today: string }) {
  const stock = items.filter(available);
  const metrics: { label: string; icon: DashboardIconName; value: number; money?: boolean; alert?: boolean; detail?: string }[] = [
    { label: "Equipos disponibles", icon: "inventory", value: stock.length },
    { label: "Valor de inventario disponible", icon: "cash", value: sum(stock, "costo"), money: true },
    { label: "Nuevos disponibles", icon: "inventory", value: stock.filter((item) => item.condicion === "NUEVO").length },
    { label: "Usados disponibles", icon: "inventory", value: stock.filter((item) => item.condicion === "USADO").length },
    { label: "CPO disponibles", icon: "inventory", value: stock.filter((item) => item.condicion === "CPO").length },
    { label: "Pendiente con proveedores", icon: "wallet", value: sum(items, "saldo"), money: true },
    { label: "Pagado a proveedores", icon: "check", value: sum(items, "pagado"), money: true },
    { label: "Deudas vencidas", icon: "warning", value: items.filter((item) => dueStatus(item, today) === "vencida").length, alert: true },
    { label: "Deudas por vencer en 5 días", icon: "clock", value: items.filter((item) => dueStatus(item, today) === "proxima").length },
    { label: "Equipos enviados a sedes", icon: "send", value: items.filter((item) => item.enviado).length },
    { label: "Por recuperar de las sedes", icon: "receivable", value: sum(items, "porRecuperar"), money: true, detail: "COP · iPhone Angie" },
  ];
  return (
    <section className={styles.metrics} aria-label="Indicadores de Bodega iPhone">
      {metrics.map((metric) => <InventoryMetric key={metric.label} icon={metric.icon} label={metric.label}
        value={metric.value} detail={metric.detail} financial={metric.money} alert={metric.alert && metric.value > 0} />)}
    </section>
  );
}

function FilterPanel({ filters, items, sedes, update, clear }: {
  filters: Filters; items: IphoneItem[]; sedes: SedeOption[];
  update: (key: keyof Filters, value: string) => void; clear: () => void;
}) {
  const active = Object.values(filters).some(Boolean);
  const colors = [...new Set(items.map((item) => item.color))].sort((a, b) => a.localeCompare(b, "es"));
  const sites = new Map(sedes.map((sede) => [sede.id, sede.nombre]));
  for (const item of items) {
    if (item.sedeId != null && item.sedeNombre) sites.set(item.sedeId, item.sedeNombre);
  }

  return (
    <div className={styles.filters} role="group" aria-label="Filtros de inventario">
      <label className={styles.search}>Buscar equipo
        <span><DashboardIcon name="search" /><input type="search" placeholder="IMEI o referencia" value={filters.query}
          onChange={(event) => update("query", event.target.value)} /></span>
      </label>
      <label>Condición<select value={filters.condition} onChange={(event) => update("condition", event.target.value)}>
        <option value="">Todas</option><option value="NUEVO">Nuevo</option><option value="USADO">Usado</option><option value="CPO">CPO</option>
      </select></label>
      <label>Color<select value={filters.color} onChange={(event) => update("color", event.target.value)}>
        <option value="">Todos</option>{colors.map((color) => <option key={color}>{color}</option>)}
      </select></label>
      <label>Sede<select value={filters.site} onChange={(event) => update("site", event.target.value)}>
        <option value="">Todas</option><option value="bodega">Bodega iPhone</option>
        {[...sites].sort((a, b) => a[1].localeCompare(b[1], "es")).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select></label>
      <label>Estado financiero<select value={filters.financial} onChange={(event) => update("financial", event.target.value)}>
        <option value="">Todos</option>{Object.entries(financialLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select></label>
      <label>Vencimiento<select value={filters.due} onChange={(event) => update("due", event.target.value)}>
        <option value="">Todos</option>{Object.entries(dueLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select></label>
      <label>Vence desde<input type="date" value={filters.from} max={filters.to || undefined}
        onChange={(event) => update("from", event.target.value)} /></label>
      <label>Vence hasta<input type="date" value={filters.to} min={filters.from || undefined}
        onChange={(event) => update("to", event.target.value)} /></label>
      {active && <button type="button" className={styles.button} onClick={clear}>Limpiar filtros</button>}
    </div>
  );
}

function visibleItems(items: IphoneItem[], filters: Filters, today: string) {
  const query = filters.query.trim().toLocaleLowerCase("es-CO");
  return items.filter((item) =>
    (!query || item.imei.includes(query) || item.referencia.toLocaleLowerCase("es-CO").includes(query)) &&
    (!filters.condition || item.condicion === filters.condition) &&
    (!filters.color || item.color === filters.color) &&
    (!filters.site || (filters.site === "bodega" ? item.sedeId == null : String(item.sedeId) === filters.site)) &&
    (!filters.financial || item.estadoFinanciero === filters.financial) &&
    (!filters.due || dueStatus(item, today) === filters.due) &&
    (!filters.from || (item.vencimiento != null && item.vencimiento >= filters.from)) &&
    (!filters.to || (item.vencimiento != null && item.vencimiento <= filters.to))
  );
}

export default function IphoneWarehouse() {
  const [result, setResult] = useState<{ data?: WarehouseData; error?: string } | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [reload, setReload] = useState(0);
  const [notice, setNotice] = useState("");
  const [exportError, setExportError] = useState("");
  const [exporting, setExporting] = useState(false);
  const [filters, setFilters] = useState(emptyFilters);
  const [selection, setSelection] = useState<Set<number>>(new Set());
  const [page, setPage] = useState(1);
  const [action, setAction] = useState<WarehouseAction | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void iphoneRequest<WarehouseData>({ signal: controller.signal }, showArchived ? "?archivados=1" : "")
      .then((data) => setResult({ data }))
      .catch((error: Error) => {
        if (!controller.signal.aborted) setResult({ error: error.message });
      });
    return () => controller.abort();
  }, [reload, showArchived]);

  function refresh() {
    setResult(null);
    setSelection(new Set());
    setReload((current) => current + 1);
  }

  function changeFilters(next: Filters) {
    setFilters(next);
    setSelection(new Set());
    setPage(1);
  }

  function toggleArchived() {
    setShowArchived(!showArchived);
    setResult(null);
    setExportError("");
    changeFilters(emptyFilters);
  }

  const data = result?.data;
  const activeItems = data?.items.filter((item) => !item.archivado) ?? [];
  const inventory = showArchived ? (data?.items.filter((item) => item.archivado) ?? []) : activeItems;
  const filtered = data ? visibleItems(inventory, filters, data.hoy) : [];
  const pages = Math.max(1, Math.ceil(filtered.length / perPage));
  const currentPage = Math.min(page, pages);
  const rows = filtered.slice((currentPage - 1) * perPage, currentPage * perPage);
  const checked = filtered.filter((item) => selection.has(item.id));
  const exceedsLimit = checked.length > LIMITE_LOTE_IPHONE;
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
        <h1>Bodega iPhone</h1>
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
      {data && <>
        <WarehouseSummary items={activeItems} today={data.hoy} />
        <section className={styles.inventory} aria-labelledby="iphone-inventory-title">
          <div className={styles.listHeader}>
            <div><h2 id="iphone-inventory-title">{showArchived ? "Equipos eliminados" : "Inventario"}</h2><p>{formatoNumero(filtered.length)} equipos</p></div>
            <button type="button" className={styles.button} disabled={filtered.length === 0 || exporting} onClick={() => void download()}>
              <DashboardIcon name="download" /> {exporting ? "Exportando…" : checked.length > 0 ? "Exportar selección" : "Exportar a Excel"}
            </button>
          </div>
          {exportError && <p className={styles.error} role="alert">{exportError}</p>}
          <FilterPanel filters={filters} items={inventory} sedes={data.sedes}
            update={(key, value) => changeFilters({ ...filters, [key]: value })} clear={() => changeFilters(emptyFilters)} />
          {checked.length > 0 && <div className={styles.selection}>
            <strong>{formatoNumero(checked.length)} seleccionados</strong>
            <button type="button" className={styles.button} disabled={exceedsLimit || !checked.every(available) || data.sedes.length === 0}
              onClick={() => setAction({ type: "dispatch", items: checked })}><DashboardIcon name="send" /> Enviar a sede</button>
            <button type="button" className={styles.button} disabled={exceedsLimit || !allHaveBalance || !oneSupplier}
              onClick={() => setAction({ type: "payment", items: checked })}><DashboardIcon name="wallet" /> Registrar pago</button>
            <button type="button" className={styles.textButton} onClick={() => setSelection(new Set())}>Limpiar selección</button>
            {exceedsLimit && <span>Puedes enviar o pagar hasta {LIMITE_LOTE_IPHONE} equipos por operación.</span>}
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
                  {!showArchived && <th scope="col"><label className={styles.checkboxControl}>
                    <input type="checkbox" checked={allPageChecked} onChange={togglePage} aria-label="Seleccionar equipos de esta página" />
                  </label></th>}
                  <th scope="col">Equipo / IMEI</th><th scope="col">Condición</th><th scope="col">Color</th>
                  <th scope="col" className={styles.numeric}>Costo</th>
                  <th scope="col">Estado físico</th><th scope="col">Proveedor de compra</th>
                  <th scope="col">Por recuperar de sede (COP)</th><th scope="col">Acciones</th>
                </tr></thead>
                <tbody>{rows.map((item) => {
                  const due = dueStatus(item, data.hoy);
                  return <tr key={item.id} data-selected={selection.has(item.id) || undefined}>
                    {!showArchived && <td><label className={styles.checkboxControl}>
                      <input type="checkbox" checked={selection.has(item.id)} onChange={() => toggleItem(item.id)} aria-label={`Seleccionar ${item.imei}`} />
                    </label></td>}
                    <th scope="row">
                      <strong>{item.referencia} · {item.capacidad}</strong>
                      <code>{item.imei}</code>
                      {item.fechaIngreso && <small><time dateTime={item.fechaIngreso}>{dateLabel(item.fechaIngreso)}</time></small>}
                    </th>
                    <td>{item.condicion}<small>{item.bateria == null ? "Sin batería registrada" : `${item.bateria} % de batería`}</small></td>
                    <td>{item.color}</td>
                    <td className={styles.numeric}>{formatoPesos(item.costo)}</td>
                    <td><strong>{item.archivado ? "Eliminado" : physicalLabels[item.estadoFisico]}</strong><small>{item.sedeNombre || "Bodega iPhone"}</small></td>
                    <td>
                      <strong className={styles.supplierName}>{item.proveedor ?? "Sin registrar"}</strong>
                      <small>{financialLabels[item.estadoFinanciero]}{item.saldo > 0 && ` · Saldo ${formatoPesos(item.saldo)}`}</small>
                      {item.fechaDeuda && <small>Fecha de deuda · <time dateTime={item.fechaDeuda}>{dateLabel(item.fechaDeuda)}</time></small>}
                      {item.vencimiento && <div className={styles.dueRow}>
                        <span className={styles.badge} data-due={due}>{dueLabels[due]}</span>
                        <time dateTime={item.vencimiento}>Vence {dateLabel(item.vencimiento)}</time>
                      </div>}
                    </td>
                    <td className={styles.receivable}>
                      {item.prestamoId != null && item.estadoFisico !== "PENDIENTE_RECEPCION" ? (
                        <>
                          <strong className={styles.numeric}>{formatoPesos(item.porRecuperar)}</strong>
                          <small>iPhone Angie · Envío #{item.prestamoId}</small>
                        </>
                      ) : "—"}
                    </td>
                    <td><div className={styles.rowActions}>
                      <button type="button" className={styles.textButton} aria-label={`Historial de ${item.imei}`} onClick={() => setAction({ type: "history", item })}>Historial</button>
                      {available(item) && <button type="button" className={styles.textButton} aria-label={`Editar ${item.imei}`} onClick={() => setAction({ type: "edit", item })}>Editar</button>}
                      {!item.archivado && item.saldo > 0 && <button type="button" className={styles.textButton} aria-label={`Pagar al proveedor de ${item.imei}`} onClick={() => setAction({ type: "payment", items: [item] })}>Pagar</button>}
                      {item.puedeRegresar && <button type="button" className={styles.textButton} aria-label={`Regresar a bodega ${item.imei}`}
                        onClick={() => setAction({ type: "return", item })}>Regresar a bodega</button>}
                      {item.puedeEliminar && <button type="button" className={styles.textButton} aria-label={`Eliminar ${item.imei}`}
                        onClick={() => setAction({ type: "archive", item })}>Eliminar</button>}
                      {item.archivado && <button type="button" className={styles.textButton} aria-label={`Restaurar ${item.imei}`}
                        onClick={() => setAction({ type: "restore", item })}>Restaurar</button>}
                    </div></td>
                  </tr>;
                })}</tbody>
              </table>
            </div>
          )}
          {pages > 1 && <div className={styles.pagination} aria-label="Paginación">
            <span>Página {currentPage} de {pages}</span>
            <button className={styles.button} disabled={currentPage === 1} type="button" onClick={() => setPage(currentPage - 1)}>Anterior</button>
            <button className={styles.button} disabled={currentPage === pages} type="button" onClick={() => setPage(currentPage + 1)}>Siguiente</button>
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
