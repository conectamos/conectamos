"use client";

import { useEffect, useId, useRef, useState, type ChangeEvent, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import DashboardIcon from "@/app/dashboard/_components/dashboard-icon";
import { CONDICIONES_IPHONE, LIMITE_LOTE_IPHONE, leerCentavosIphone, type IphoneCondicion, type IphoneEvento, type IphoneFicha, type IphoneItem, type IphoneProveedor } from "@/lib/bodega-iphone-domain";
import { extraerImeisMasivos, revisarEntradasImeis } from "@/lib/inventory-imeis";
import { formatoFechaHora, formatoPesos } from "@/lib/monthly-reports-view";
import { formatPaymentAmountInput, moneyValueToCents, normalizePaymentAmountInput } from "@/lib/proveedores-pagos";
import IphoneReferenceField from "./iphone-reference-field";
import SupplierSelector, { isPurchaseSupplierName } from "./supplier-selector";
import { conditionLabels, iphonePost, iphoneRequest } from "./warehouse-view";
import styles from "./warehouse.module.css";
import intakeStyles from "./warehouse-intake.module.css";

export type SedeOption = { id: number; nombre: string };
type EquipmentChange = "return" | "archive" | "restore";
type BatchEquipmentChange = "returnBatch" | "archiveBatch";
type BatchEditField = keyof IphoneFicha;
export type WarehouseAction =
  | { type: "intake" }
  | { type: "edit" | "history" | EquipmentChange; item: IphoneItem }
  | { type: "dispatch" | "payment" | "editBatch" | BatchEquipmentChange; items: IphoneItem[] };

const equipmentChanges = {
  return: { accion: "regresar", title: "Devolver a Bodega iPhone", button: "Confirmar devolución", success: "Equipo recibido en Bodega iPhone." },
  archive: { accion: "eliminar", title: "Eliminar del inventario activo", button: "Eliminar equipo", success: "Equipo retirado del inventario activo." },
  restore: { accion: "restaurar", title: "Restaurar al inventario activo", button: "Restaurar equipo", success: "Equipo restaurado al inventario activo." },
} as const;

const batchEquipmentChanges = {
  returnBatch: { accion: "regresar-lote", title: "Devolver selección a Bodega iPhone", button: "Confirmar devolución" },
  archiveBatch: { accion: "eliminar-lote", title: "Eliminar selección del inventario activo", button: "Eliminar selección" },
} as const;

function isEquipmentChange(type: WarehouseAction["type"]): type is EquipmentChange {
  return type === "return" || type === "archive" || type === "restore";
}

function isBatchEquipmentChange(type: WarehouseAction["type"]): type is BatchEquipmentChange {
  return type === "returnBatch" || type === "archiveBatch";
}

function financialFieldsLocked(item: IphoneItem) {
  return Boolean(item.compra) || item.enviado || item.deuda > 0 || Boolean(item.vencimiento);
}

function Dialog({ title, busy, wide, onClose, children }: {
  title: string;
  busy: boolean;
  wide?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = ref.current;
    const focus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const overflow = document.body.style.overflow;
    dialog?.showModal();
    document.body.style.overflow = "hidden";
    return () => {
      dialog?.close();
      document.body.style.overflow = overflow;
      if (focus?.isConnected) focus.focus();
    };
  }, []);

  return (
    <dialog ref={ref} aria-labelledby={titleId} aria-busy={busy}
      className={wide ? `${styles.dialog} ${intakeStyles.intakeDialog}` : styles.dialog}
      onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}>
      <header className={styles.dialogHeader}>
        <h2 id={titleId}>{title}</h2>
        <button type="button" onClick={onClose} disabled={busy} className={styles.iconButton} aria-label="Cerrar">
          <DashboardIcon name="close" />
        </button>
      </header>
      {children}
    </dialog>
  );
}

function validatePaymentAmount(amount: string, balance: number) {
  const cents = leerCentavosIphone(amount, "el pago");
  if (cents > leerCentavosIphone(balance, "el saldo", true)) {
    throw new Error(`El pago no puede superar el saldo de ${formatoPesos(balance)}.`);
  }
  return cents;
}

function CopAmountField({ label, name, initialValue, readOnly, balance, onPaymentChange }: {
  label: string;
  name: "costo" | "valorDeuda" | `pago-${number}`;
  initialValue?: number;
  readOnly?: boolean;
  balance?: number;
  onPaymentChange?: (cents: number | null) => void;
}) {
  const [amount, setAmount] = useState(initialValue === undefined ? "" : String(initialValue));

  function changeAmount(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    if (/[-−]/.test(input.value)) {
      input.setCustomValidity("Ingresa un valor sin signo negativo.");
      onPaymentChange?.(null);
      return;
    }

    const { inputType, data } = event.nativeEvent as InputEvent;
    const pasted = inputType === "insertFromPaste" || inputType === "insertFromDrop";
    let typed = input.value;
    if (!pasted) {
      // An on-screen dot is a group separator unless it was just typed as the decimal key.
      if (inputType === "insertText" && data === "." && !typed.includes(",") && input.selectionStart !== null) {
        const point = input.selectionStart - 1;
        typed = `${typed.slice(0, point)},${typed.slice(point + 1)}`;
      }
      typed = typed.replaceAll(".", "");
    }
    const nextAmount = normalizePaymentAmountInput(typed, amount, pasted);
    let paymentCents: number | null = null;
    try {
      if (nextAmount) {
        const value = nextAmount.replace(/\.$/, "");
        if (balance !== undefined) paymentCents = validatePaymentAmount(value, balance);
        else leerCentavosIphone(value, name === "costo" ? "costo" : "la deuda", name === "costo");
      }
      input.setCustomValidity("");
    } catch (error) {
      input.setCustomValidity(error instanceof Error ? error.message : "Revisa el valor ingresado.");
    }
    setAmount(nextAmount);
    onPaymentChange?.(paymentCents);
  }

  return (
    <label>
      {label}
      <span className={intakeStyles.amountControl}>
        <span aria-hidden="true">$</span>
        <input type="text" inputMode="decimal" autoComplete="off" placeholder="0"
          value={formatPaymentAmountInput(amount)} onChange={changeAmount} readOnly={readOnly} required />
      </span>
      <input type="hidden" name={name} value={amount.replace(/\.$/, "")} />
    </label>
  );
}

function EquipmentFields({ item, today, intake = false }: { item?: IphoneItem; today: string; intake?: boolean }) {
  const [condition, setCondition] = useState(item?.condicion || "NUEVO");
  const locked = Boolean(item && financialFieldsLocked(item));
  const full = intake ? intakeStyles.full : undefined;

  return (
    <>
      <div className={intake ? intakeStyles.equipmentGrid : styles.formGrid}>
        <IphoneReferenceField className={full} initialValue={item?.referencia} />
        <label className={full}>Capacidad
          <input name="capacidad" placeholder="Ej. 128 GB" defaultValue={item?.capacidad} maxLength={40} required />
        </label>
        {intake ? (
          <fieldset className={`${intakeStyles.conditions} ${full}`}>
            <legend>Condición</legend>
            <div className={intakeStyles.conditionOptions}>
              {CONDICIONES_IPHONE.map((option) => (
                <label key={option} data-condition={option} data-selected={condition === option}>
                  <input type="radio" name="condicion" value={option} checked={condition === option}
                    onChange={() => setCondition(option)} required />
                  {conditionLabels[option]}
                </label>
              ))}
            </div>
          </fieldset>
        ) : (
          <label>Condición
            <select name="condicion" value={condition} onChange={(event) => setCondition(event.target.value as typeof condition)}>
              {CONDICIONES_IPHONE.map((option) => <option key={option} value={option}>{conditionLabels[option]}</option>)}
            </select>
          </label>
        )}
        <label>Batería (%)
          <input type="number" name="bateria" min={0} max={100} step={1} defaultValue={item?.bateria ?? ""}
            required={condition !== "NUEVO"} placeholder={condition === "NUEVO" ? "En blanco si está sellado" : "0 a 100"} />
          {condition === "NUEVO" && <small>Deja el campo vacío para un equipo nuevo sellado.</small>}
        </label>
        <label>Color<input name="color" defaultValue={item?.color} maxLength={80} required /></label>
        <CopAmountField label="Costo total con IVA (COP)" name="costo" initialValue={item?.costo} readOnly={Boolean(item)} />
        <label>Fecha de ingreso<input name="fechaIngreso" type="date" defaultValue={item?.fechaIngreso ?? today} readOnly={locked} required /></label>
      </div>
      {locked && <p className={styles.hint}>El costo y la fecha de ingreso quedan fijos al registrar la compra, el despacho o la obligación.</p>}
      <label>Observaciones <span className={styles.hint}>(opcional)</span><textarea name="observaciones" rows={2} maxLength={1000} defaultValue={item?.observaciones ?? ""} /></label>
    </>
  );
}

function BatchEquipmentList({ items, type }: { items: IphoneItem[]; type: "editBatch" | BatchEquipmentChange }) {
  return (
    <ul className={styles.batchItems} aria-label="Equipos seleccionados">
      {items.map((item) => (
        <li key={item.id}>
          <div>
            <strong>{item.referencia}</strong><code>{item.imei}</code>
            <small>{item.sedeNombre ?? "Bodega iPhone"}</small>
          </div>
          {type === "returnBatch" && <div>
            <small>Por recuperar de sede</small><strong>{formatoPesos(item.porRecuperar)} COP</strong>
          </div>}
          {type === "archiveBatch" && <div>
            <small>{item.proveedor ?? "Proveedor sin registrar"}</small><strong>{formatoPesos(item.saldo)} COP</strong>
          </div>}
        </li>
      ))}
    </ul>
  );
}

function BatchEditFields({ items, selected, toggleField }: {
  items: IphoneItem[]; selected: BatchEditField[]; toggleField: (field: BatchEditField) => void;
}) {
  const [condition, setCondition] = useState<IphoneCondicion | "">("");
  const locked = items.some(financialFieldsLocked);
  const editingCondition = selected.includes("condicion");
  const batteryCanBeEmpty = editingCondition ? condition === "NUEVO" : items.every((item) => item.condicion === "NUEVO");

  function field(name: BatchEditField, label: string, control: ReactNode, full = false) {
    const checked = selected.includes(name);
    return (
      <div className={`${styles.batchEditField} ${full ? styles.batchEditFull : ""}`}>
        <label className={styles.batchEditToggle}>
          <input type="checkbox" checked={checked} onChange={() => toggleField(name)} /> Cambiar {label}
        </label>
        {checked && control}
      </div>
    );
  }

  return (
    <>
      <p>Se actualizarán {items.length} {items.length === 1 ? "equipo" : "equipos"}. Activa únicamente los campos que deseas cambiar.</p>
      <BatchEquipmentList items={items} type="editBatch" />
      <fieldset className={`${styles.fieldGroup} ${styles.batchEditGrid}`}>
        <legend>Campos a modificar</legend>
        {field("referencia", "referencia", <IphoneReferenceField />, true)}
        {field("capacidad", "capacidad", <label>Nueva capacidad<input name="capacidad" placeholder="Ej. 128 GB" maxLength={40} required /></label>)}
        {field("color", "color", <label>Nuevo color<input name="color" maxLength={80} required /></label>)}
        {field("condicion", "condición", <label>Nueva condición
          <select name="condicion" value={condition} required onChange={(event) => setCondition(event.target.value as IphoneCondicion | "")}>
            <option value="" disabled>Seleccionar condición</option>
            {CONDICIONES_IPHONE.map((option) => <option key={option} value={option}>{conditionLabels[option]}</option>)}
          </select>
        </label>)}
        {field("bateria", "batería", <label>Nueva batería (%)
          <input type="number" name="bateria" min={0} max={100} step={1} required={!batteryCanBeEmpty}
            placeholder={batteryCanBeEmpty ? "En blanco si está sellado" : "0 a 100"} />
          {batteryCanBeEmpty && <small>Deja el campo vacío para equipos nuevos sellados.</small>}
        </label>)}
        {!locked && <>
          {field("fechaIngreso", "fecha de ingreso", <label>Nueva fecha de ingreso<input name="fechaIngreso" type="date" required /></label>)}
        </>}
        {field("observaciones", "observaciones", <label>Nuevas observaciones
          <textarea name="observaciones" rows={2} maxLength={1000} />
          <small>Deja el campo vacío para borrar las observaciones de los equipos seleccionados.</small>
        </label>, true)}
      </fieldset>
      {editingCondition && condition && condition !== "NUEVO" && !selected.includes("bateria") && items.some((item) => item.bateria == null) &&
        <p className={styles.hint}>Hay equipos sin porcentaje registrado. Selecciona también la batería.</p>}
      {locked && <p className={styles.hint}>El costo y la fecha de ingreso se conservan si algún equipo tiene una compra, despacho u obligación registrada.</p>}
    </>
  );
}

function BatchEquipmentConfirmation({ type, items }: { type: BatchEquipmentChange; items: IphoneItem[] }) {
  const returning = type === "returnBatch";
  const total = items.reduce((amount, item) => amount + (returning ? item.porRecuperar : item.saldo), 0);
  return (
    <>
      {returning ? (
        <p>Confirma la devolución de {items.length} {items.length === 1 ? "equipo que ya se encuentra" : "equipos que ya se encuentran"} físicamente en Bodega iPhone.</p>
      ) : (
        <p>Se retirarán {items.length} {items.length === 1 ? "equipo" : "equipos"} del inventario activo. Podrás consultar el historial y restaurarlos desde Equipos eliminados.</p>
      )}
      <BatchEquipmentList items={items} type={type} />
      {returning ? (
        <p>Se cerrará el saldo de las sedes con <strong>iPhone Angie</strong> por un total de <strong>{formatoPesos(total)} COP</strong>.</p>
      ) : total > 0 && (
        <p>El saldo pendiente total de <strong>{formatoPesos(total)} COP</strong> con los proveedores se conserva y podrás pagarlo desde Equipos eliminados.</p>
      )}
    </>
  );
}

function IntakeFields({ bulk, onModeChange, imei, setImei, preview, onPreview, reviewBusy, canPreview, today, supplierSelector }: {
  bulk: boolean; onModeChange: (bulk: boolean) => void;
  imei: string; setImei: (value: string) => void; preview: ReturnType<typeof revisarEntradasImeis> | null;
  onPreview: () => void; reviewBusy: boolean; canPreview: boolean; today: string; supplierSelector: ReactNode;
}) {
  const [financial, setFinancial] = useState("PENDIENTE");
  const [tratamiento, setTratamiento] = useState("");
  const modeId = useId();
  const individual = useRef<HTMLButtonElement>(null);
  const multiple = useRef<HTMLButtonElement>(null);
  const equipmentHeading = useId();
  const purchaseHeading = useId();

  function changeMode(event: KeyboardEvent<HTMLDivElement>) {
    let next: boolean;
    if (event.key === "Home") next = false;
    else if (event.key === "End") next = true;
    else if (event.key === "ArrowLeft" || event.key === "ArrowRight") next = !bulk;
    else return;
    event.preventDefault();
    onModeChange(next);
    (next ? multiple : individual).current?.focus();
  }

  const previewButton = (
    <button type="button" className={styles.button} onClick={onPreview} disabled={!canPreview}>
      <DashboardIcon name="document-search" /> {reviewBusy ? "Revisando…" : "Previsualizar IMEI"}
    </button>
  );

  return (
    <>
      <div className={intakeStyles.tabs} role="tablist" aria-label="Modo de ingreso" onKeyDown={changeMode}>
        <button type="button" role="tab" ref={individual} id={`${modeId}-individual`} aria-controls={`${modeId}-panel`}
          aria-selected={!bulk} tabIndex={!bulk ? 0 : -1} onClick={() => onModeChange(false)}>Individual</button>
        <button type="button" role="tab" ref={multiple} id={`${modeId}-masiva`} aria-controls={`${modeId}-panel`}
          aria-selected={bulk} tabIndex={bulk ? 0 : -1} onClick={() => onModeChange(true)}>Carga masiva</button>
      </div>
      <div className={intakeStyles.intakeGrid} role="tabpanel" id={`${modeId}-panel`}
        aria-labelledby={`${modeId}-${bulk ? "masiva" : "individual"}`}>
        <section className={intakeStyles.panel} aria-labelledby={equipmentHeading}>
          <h3 id={equipmentHeading}>Datos del equipo</h3>
          {bulk ? (
            <>
              <label>Lista de IMEI
                <textarea value={imei} onChange={(event) => setImei(event.target.value)} rows={4} maxLength={12000} required
                  placeholder="Pega los IMEI separados por saltos de línea, espacios o comas" />
                <small>Hasta {LIMITE_LOTE_IPHONE} IMEI por carga.</small>
              </label>
              <div>{previewButton}</div>
            </>
          ) : (
            <div className={intakeStyles.imeiLine}>
              <label>IMEI
                <input value={imei} onChange={(event) => setImei(event.target.value)} inputMode="numeric" maxLength={15}
                  pattern="[0-9]{15}" placeholder="Ingresa el IMEI de 15 dígitos" autoComplete="off" required />
              </label>
              {previewButton}
            </div>
          )}
          {preview && (
            <div className={styles.preview} aria-live="polite">
              <strong>{preview.validos} {preview.validos === 1 ? "disponible" : "disponibles"} de {preview.detectados} IMEI</strong>
              <ul>{preview.entradas.map((entry) => (
                <li key={entry.indice}><code>{entry.imei}</code><span>{entry.estado === "VALIDO" ? "Disponible" : entry.mensaje}</span></li>
              ))}</ul>
            </div>
          )}
          <EquipmentFields today={today} intake />
        </section>
        <section className={intakeStyles.panel} aria-labelledby={purchaseHeading}>
          <h3 id={purchaseHeading}>Compra al proveedor</h3>
          <label>Estado de la compra
            <select name="estadoFinanciero" value={financial} onChange={(event) => setFinancial(event.target.value)}>
              <option value="PENDIENTE">Pendiente por pagar</option><option value="CANCELADO">Pagado</option>
            </select>
          </label>
          {supplierSelector}
          <label>Soporte de compra<input name="soporte" maxLength={120} required /></label>
          <label>Fecha de adquisición<input type="date" name="fechaAdquisicion" max={today} required /></label>
          <label>Tratamiento de la compra
            <select name="tratamiento" value={tratamiento} onChange={(e) => setTratamiento(e.target.value)} required>
              <option value="">Selecciona el tratamiento</option>
              <option value="GRAVADA">Gravada</option><option value="EXCLUIDA">Excluida</option><option value="EXENTA">Exenta</option><option value="NO_SUJETA">No sujeta</option>
            </select>
          </label>
          {tratamiento === "GRAVADA" && <>
            <label>IVA del proveedor por equipo<input name="ivaProveedor" inputMode="decimal" type="number" step="0.01" min="0.01" required /></label>
            <label>IVA descontable por equipo<input name="ivaDescontable" inputMode="decimal" type="number" step="0.01" min="0" defaultValue="0" required /></label>
            <p className={styles.hint}>Si no se puede recuperar el IVA, deja el descontable en cero.</p>
          </>}
          {financial === "PENDIENTE" && (
            <>
              <CopAmountField label="Valor de la deuda por equipo (COP)" name="valorDeuda" />
              <label>Fecha de deuda<input name="fechaDeuda" type="date" defaultValue={today} required /></label>
              <label>Fecha de vencimiento<input name="vencimiento" type="date" required /></label>
            </>
          )}
          {financial === "CANCELADO" && <p className={styles.hint}>El costo registrado por cada equipo se descontará de la Caja de Bodega iPhone al guardar.</p>}
          {bulk && <p className={styles.hint}>Los datos del equipo y la compra se aplican a cada IMEI confirmado.</p>}
        </section>
      </div>
    </>
  );
}

const eventLabels: Record<string, string> = {
  INGRESO: "Ingreso a bodega", EDICION: "Edición de equipo", MODIFICACION: "Edición de equipo",
  ENVIO: "Envío a sede", DESPACHO: "Envío a sede", RECEPCION: "Recepción en sede",
  VENTA: "Venta", DEVOLUCION: "Devolución", PAGO_PROVEEDOR: "Pago al proveedor",
  OBLIGACION: "Obligación con el proveedor", PRESTAMO_RECIBIDO: "Recepción en sede",
  PRESTAMO_DEVUELTO: "Regreso a Bodega iPhone", SOLICITUD_PAGO_SEDE: "Solicitud de pago de sede",
  PAGO_SEDE: "Pago de sede a iPhone Angie", ARCHIVADO: "Equipo retirado del inventario activo",
  RESTAURADO: "Equipo restaurado al inventario activo",
};

const detailLabels: Record<string, string> = {
  prestamoId: "Envío",
  movimientoId: "Movimiento de inventario",
  inventarioSedeId: "Registro de inventario en sede",
  ingresoDirecto: "Ingreso directo",
};

function showDetail(value: unknown): ReactNode {
  if (value == null || value === "") return "Sin registrar";
  if (typeof value === "boolean") return value ? "Sí" : "No";
  if (typeof value !== "object") return String(value);
  if (Array.isArray(value)) return <ul>{value.map((entry, index) => <li key={index}>{showDetail(entry)}</li>)}</ul>;
  return detailList(value as Record<string, unknown>);
}

function detailList(details: Record<string, unknown>) {
  const entries = Object.entries(details);
  return entries.length > 0 && (
    <dl className={styles.eventData}>
      {entries.map(([key, value]) => (
        <div key={key}><dt>{detailLabels[key] ?? key.replace(/([a-z])([A-Z])/g, "$1 $2").replaceAll("_", " ")}</dt>
          <dd>{(key === "costo" || key === "valor") && typeof value === "number" ? formatoPesos(value) : showDetail(value)}</dd></div>
      ))}
    </dl>
  );
}

function History({ item }: { item: IphoneItem }) {
  const [result, setResult] = useState<{ events: IphoneEvento[]; error: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void iphoneRequest<{ eventos: IphoneEvento[] }>({ signal: controller.signal }, `?historial=${item.id}`)
      .then(({ eventos }) => setResult({ events: eventos, error: "" }))
      .catch((error: Error) => {
        if (!controller.signal.aborted) setResult({ events: [], error: error.message });
      });
    return () => controller.abort();
  }, [attempt, item.id]);

  return (
    <div className={styles.form}>
      <p><strong>{item.referencia}</strong> · <code>{item.imei}</code></p>
      {item.observaciones && <p><strong>Observaciones del equipo</strong><br />{item.observaciones}</p>}
      {!result && <p role="status">Cargando el historial…</p>}
      {result?.error && <>
        <p className={styles.error} role="alert">{result.error}</p>
        <button type="button" className={styles.button} onClick={() => { setResult(null); setAttempt(attempt + 1); }}>Reintentar</button>
      </>}
      {result && !result.error && result.events.length === 0 && <p>Este IMEI todavía no tiene movimientos registrados.</p>}
      {result && result.events.length > 0 && (
        <ol className={styles.history}>
          {result.events.map((event, index) => (
            <li key={`${event.tipo}:${event.fecha}:${index}`}>
              <strong>{event.tipo === "PRESTAMO_RECIBIDO" && event.detalle.ingresoDirecto === true
                ? "Ingreso directo en sede" : eventLabels[event.tipo] || event.tipo.replaceAll("_", " ")}</strong>
              <span>{formatoFechaHora(event.fecha)} · {event.usuario || "Usuario no disponible"}</span>
              {detailList(event.detalle)}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

const titles = {
  intake: "Ingresar equipos", edit: "Editar equipo", dispatch: "Enviar a sede", payment: "Registrar pago a proveedor", history: "Historial del IMEI",
  return: equipmentChanges.return.title, archive: equipmentChanges.archive.title, restore: equipmentChanges.restore.title,
  editBatch: "Editar selección", returnBatch: batchEquipmentChanges.returnBatch.title, archiveBatch: batchEquipmentChanges.archiveBatch.title,
};

export default function WarehouseDialog({ action, today, sedes, proveedores, onProveedoresChange, onClose, onSuccess }: {
  action: WarehouseAction; today: string; sedes: SedeOption[]; proveedores: IphoneProveedor[];
  onProveedoresChange: (proveedores: IphoneProveedor[]) => void; onClose: () => void; onSuccess: (message: string) => void;
}) {
  const [imei, setImei] = useState("");
  const [bulk, setBulk] = useState(false);
  const [batchFields, setBatchFields] = useState<BatchEditField[]>([]);
  const [preview, setPreview] = useState<ReturnType<typeof revisarEntradasImeis> | null>(null);
  const [proveedorId, setProveedorId] = useState("");
  const [busy, setBusy] = useState<"review" | "send" | "catalog" | null>(null);
  const [error, setError] = useState("");
  const [paymentAmounts, setPaymentAmounts] = useState<Record<number, number | null>>(() => action.type === "payment"
    ? Object.fromEntries(action.items.map((item) => [item.id, moneyValueToCents(item.saldo)])) : {});
  const inFlight = useRef(false);
  const request = useRef<{ key: string; payload: string } | null>(null);
  const imeis = extraerImeisMasivos(imei);
  const previewOk = Boolean(preview && preview.detectados > 0 && preview.validos === preview.detectados);
  const intake = action.type === "intake";
  const purchaseSupplierSelected = proveedores.some((item) => String(item.id) === proveedorId && isPurchaseSupplierName(item.nombre));
  const totalPaymentCents = Object.values(paymentAmounts).some((value) => value === null)
    ? null : Object.values(paymentAmounts).reduce<number>((total, value) => total + (value ?? 0), 0);

  function changeImei(value: string) {
    setImei(value);
    setPreview(null);
    setError("");
  }

  function changeIntakeMode(next: boolean) {
    if (next === bulk) return;
    setBulk(next);
    changeImei("");
  }

  function toggleBatchField(field: BatchEditField) {
    setBatchFields((current) => current.includes(field) ? current.filter((key) => key !== field) : [...current, field]);
    setError("");
  }

  async function run(operation: NonNullable<typeof busy>, callback: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setError("");
    setBusy(operation);
    try {
      await callback();
    } catch (error) {
      setError(error instanceof Error ? error.message : "No se pudo completar la solicitud.");
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  }

  function supplierSelector(required: boolean) {
    return <SupplierSelector suppliers={proveedores} value={proveedorId} busy={busy === "catalog"} required={required}
      onChange={setProveedorId} onSuppliersChange={onProveedoresChange} run={(callback) => run("catalog", callback)} />;
  }

  function withKey(payload: object) {
    const serialized = JSON.stringify(payload);
    if (request.current?.payload !== serialized) request.current = { key: crypto.randomUUID(), payload: serialized };
    return { ...payload, clave: request.current.key };
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const value = (key: string) => String(form.get(key) ?? "").trim();
    const fields = () => ({
      referencia: value("referencia"), capacidad: value("capacidad"), condicion: value("condicion"),
      bateria: value("bateria") ? Number(value("bateria")) : null, color: value("color"),
      costo: value("costo"), fechaIngreso: value("fechaIngreso"), observaciones: value("observaciones"),
    });
    await run("send", async () => {
      switch (action.type) {
        case "intake": {
          if (!previewOk || !preview) throw new Error("Previsualiza los IMEI y corrige los errores antes de confirmar.");
          const estadoFinanciero = value("estadoFinanciero");
          const proveedorCompraId = Number(value("proveedorCompraId"));
          if (!proveedores.some((item) => item.id === proveedorCompraId && isPurchaseSupplierName(item.nombre))) {
            throw new Error("Selecciona el proveedor de compra.");
          }
          const result = await iphonePost<{ cantidad: number }>(withKey({
            accion: "ingresar", ...fields(), imeis: preview.imeisValidos, estadoFinanciero, proveedorCompraId,
            compra: {
              soporte: value("soporte"), fechaAdquisicion: value("fechaAdquisicion"), tratamiento: value("tratamiento"),
              ivaProveedor: value("ivaProveedor") || "0", ivaDescontable: value("ivaDescontable") || "0",
            },
            ...(estadoFinanciero === "PENDIENTE" ? {
              deuda: { valor: value("valorDeuda"), fecha: value("fechaDeuda"), vencimiento: value("vencimiento") },
            } : {}),
          }));
          onSuccess(result.cantidad === 1 ? "Equipo ingresado." : `${result.cantidad} equipos ingresados.`);
          break;
        }
        case "edit": {
          const supplier = value("proveedorCompraId");
          await iphonePost({ accion: "editar", id: action.item.id, ...fields(), ...(supplier ? { proveedorCompraId: Number(supplier) } : {}) });
          onSuccess("Cambios guardados.");
          break;
        }
        case "editBatch": {
          if (batchFields.length === 0) throw new Error("Selecciona al menos un campo para modificar.");
          const cambios = Object.fromEntries(batchFields.map((field) => [field,
            field === "bateria" ? (value(field) === "" ? null : Number(value(field)))
              : field === "observaciones" ? value(field) || null : value(field),
          ]));
          const result = await iphonePost<{ cantidad: number }>({ accion: "editar-lote", ids: action.items.map((item) => item.id), cambios });
          onSuccess(result.cantidad === 1 ? "Equipo actualizado." : `${result.cantidad} equipos actualizados.`);
          break;
        }
        case "returnBatch":
        case "archiveBatch": {
          const { accion } = batchEquipmentChanges[action.type];
          const result = await iphonePost<{ cantidad: number }>({ accion, ids: action.items.map((item) => item.id) });
          if (action.type === "returnBatch") {
            onSuccess(result.cantidad === 1 ? "Equipo recibido en Bodega iPhone." : `${result.cantidad} equipos recibidos en Bodega iPhone.`);
          } else {
            onSuccess(result.cantidad === 1 ? "Equipo retirado del inventario activo." : `${result.cantidad} equipos retirados del inventario activo.`);
          }
          break;
        }
        case "return":
        case "archive":
        case "restore": {
          const { accion, success } = equipmentChanges[action.type];
          await iphonePost({ accion, id: action.item.id });
          onSuccess(success);
          break;
        }
        case "dispatch":
          await iphonePost({ accion: "enviar", ids: action.items.map((item) => item.id), sedeId: Number(value("sede")) });
          onSuccess(action.items.length === 1 ? "Equipo ingresado en la sede." : `${action.items.length} equipos ingresados en la sede.`);
          break;
        case "payment": {
          const pagos = action.items.map((item) => {
            const valor = value(`pago-${item.id}`);
            validatePaymentAmount(valor, item.saldo);
            return { id: item.id, valor };
          });
          await iphonePost(withKey({
            accion: "pagar", pagos,
            fecha: value("fecha"), referencia: value("referencia"), observaciones: value("observaciones"),
          }));
          onSuccess(action.items.length === 1 ? "Pago registrado." : `${action.items.length} pagos registrados.`);
          break;
        }
      }
    });
  }

  return (
    <Dialog title={titles[action.type]} busy={Boolean(busy)} wide={intake} onClose={onClose}>
      {action.type === "history" ? <History item={action.item} /> : (
        <form onSubmit={submit} className={intake ? `${styles.form} ${intakeStyles.entryForm}` : styles.form}>
          <fieldset disabled={Boolean(busy)} className={styles.formFields}>
            {action.type === "intake" && (
              <IntakeFields bulk={bulk} onModeChange={changeIntakeMode} imei={imei} setImei={changeImei} preview={preview}
                canPreview={imeis.length > 0 && !busy} reviewBusy={busy === "review"} today={today}
                supplierSelector={supplierSelector(true)}
                onPreview={() => { void run("review", async () => {
                  if (imeis.length > LIMITE_LOTE_IPHONE) throw new Error(`Divide la carga en lotes de hasta ${LIMITE_LOTE_IPHONE} IMEI.`);
                  const preliminary = revisarEntradasImeis(imeis);
                  if (preliminary.validos === 0) {
                    setPreview(preliminary);
                    return;
                  }
                  const { existentes } = await iphonePost<{ existentes: string[] }>({ accion: "previsualizar", imeis: preliminary.imeisValidos });
                  setPreview(revisarEntradasImeis(imeis, new Set(existentes)));
                }); }} />
            )}
            {action.type === "edit" && (
              <>
                <p>IMEI <code>{action.item.imei}</code></p>
                {action.item.proveedorId === null && action.item.estadoFinanciero === "CANCELADO"
                  ? supplierSelector(false)
                  : <p>Proveedor de compra · <strong>{action.item.proveedor ?? "Sin registrar"}</strong></p>}
                <EquipmentFields item={action.item} today={today} />
              </>
            )}
            {isEquipmentChange(action.type) && "item" in action && <EquipmentConfirmation type={action.type} item={action.item} />}
            {action.type === "editBatch" && <BatchEditFields items={action.items} selected={batchFields} toggleField={toggleBatchField} />}
            {isBatchEquipmentChange(action.type) && "items" in action && <BatchEquipmentConfirmation type={action.type} items={action.items} />}
            {action.type === "dispatch" && (
              <>
                <ul className={styles.compactList}>{action.items.map((item) => <li key={item.id}>{item.referencia} <code>{item.imei}</code></li>)}</ul>
                <label>Sede de destino<select name="sede" defaultValue="" required>
                  <option value="" disabled>Seleccionar sede</option>
                  {sedes.map((sede) => <option key={sede.id} value={sede.id}>{sede.nombre}</option>)}
                </select></label>
                <p className={styles.hint}>Al confirmar el envío, cada equipo ingresará directamente al inventario de la sede y se registrará su costo como deuda con <strong>iPhone Angie</strong>.</p>
              </>
            )}
            {action.type === "payment" && (
              <>
                <ul className={styles.paymentList}>{action.items.map((item) => (
                  <li key={item.id}>
                    <div>
                      <strong>{item.referencia}</strong><code>{item.imei}</code>
                      {item.proveedor && <span>{item.proveedor}</span>}
                      <span>Saldo {formatoPesos(item.saldo)}</span>
                    </div>
                    <CopAmountField label="Valor del pago (COP)" name={`pago-${item.id}`} initialValue={item.saldo} balance={item.saldo}
                      onPaymentChange={(cents) => setPaymentAmounts((current) => ({ ...current, [item.id]: cents }))} />
                  </li>
                ))}</ul>
                <div className={styles.paymentTotal} aria-live="polite"><span>Total a descontar de Caja de Bodega iPhone</span><strong>{totalPaymentCents === null ? "Revisa los importes" : formatoPesos(totalPaymentCents / 100)}</strong></div>
                <div className={styles.formGrid}>
                  <label>Fecha de pago<input name="fecha" type="date" defaultValue={today} required /></label>
                  <label>Referencia del pago<input name="referencia" maxLength={160} required /></label>
                </div>
                <label>Observaciones<textarea name="observaciones" rows={2} maxLength={1000} required /></label>
              </>
            )}
          </fieldset>
          {error && <p className={styles.error} role="alert">{error}</p>}
          <footer className={intake ? `${styles.dialogFooter} ${intakeStyles.entryFooter}` : styles.dialogFooter}>
            <button type="button" className={styles.button} disabled={Boolean(busy)} onClick={onClose}>Cancelar</button>
            <button type="submit" className={`${styles.button} ${action.type === "archive" || action.type === "archiveBatch" ? styles.supplierRemove : styles.primary}`}
              disabled={Boolean(busy) || (intake && (!previewOk || !purchaseSupplierSelected)) || (action.type === "editBatch" && batchFields.length === 0)}>
              {busy === "send" ? "Guardando…" : isEquipmentChange(action.type) ? equipmentChanges[action.type].button
                : isBatchEquipmentChange(action.type) ? batchEquipmentChanges[action.type].button : action.type === "editBatch" ? "Guardar cambios"
                  : action.type === "dispatch" ? "Confirmar envío" : intake ? (bulk ? "Guardar equipos" : "Guardar equipo") : "Confirmar"}
            </button>
          </footer>
        </form>
      )}
    </Dialog>
  );
}

function EquipmentConfirmation({ type, item }: { type: EquipmentChange; item: IphoneItem }) {
  return (
    <>
      <p><strong>{item.referencia}</strong> · <code>{item.imei}</code></p>
      {type === "return" && (
        <>
          <p>Confirma el regreso cuando el equipo ya esté físicamente en Bodega iPhone.</p>
          <p>Se cerrará el saldo de <strong>{item.sedeNombre ?? "la sede"}</strong> con <strong>IPHONE ANGIE</strong>
            {item.porRecuperar > 0 ? ` por ${formatoPesos(item.porRecuperar)} COP` : ""}.</p>
        </>
      )}
      {type === "archive" && <>
        <p>El equipo se retirará del inventario activo. Podrás consultar su historial y restaurarlo desde Equipos eliminados.</p>
        {item.saldo > 0 && <p>El saldo pendiente de <strong>{formatoPesos(item.saldo)} COP</strong> con <strong>{item.proveedor || "el proveedor"}</strong> se conserva y podrás pagarlo desde Equipos eliminados.</p>}
      </>}
      {type === "restore" && <p>El equipo volverá al inventario activo de Bodega iPhone.</p>}
    </>
  );
}
