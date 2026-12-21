import { useEffect, useId, useRef, useState } from "react";
import DashboardIcon from "@/app/dashboard/_components/dashboard-icon";
import { esNombreIphoneAngie, type IphoneProveedor } from "@/lib/bodega-iphone-domain";
import { iphonePost, iphoneRequest } from "./warehouse-view";
import styles from "./warehouse.module.css";

type SupplierResponse = { proveedor: IphoneProveedor; proveedores: IphoneProveedor[] };
type Editor = "add" | "edit" | "remove" | null;

export function isPurchaseSupplierName(name: string) {
  return !esNombreIphoneAngie(name);
}

export default function SupplierSelector({ suppliers, value, busy, required = true, onChange, onSuppliersChange, run }: {
  suppliers: IphoneProveedor[];
  value: string;
  busy: boolean;
  required?: boolean;
  onChange: (value: string) => void;
  onSuppliersChange: (suppliers: IphoneProveedor[]) => void;
  run: (callback: () => Promise<void>) => Promise<void>;
}) {
  const fieldId = useId();
  const panelId = useId();
  const draftId = useId();
  const nameInput = useRef<HTMLInputElement>(null);
  const supplierSelect = useRef<HTMLSelectElement>(null);
  const cancelRemove = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const [open, setOpen] = useState(false);
  const [editor, setEditor] = useState<Editor>(null);
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const purchaseSuppliers = suppliers.filter((supplier) => isPurchaseSupplierName(supplier.nombre));
  const selected = purchaseSuppliers.find((supplier) => String(supplier.id) === value);

  useEffect(() => {
    if (editor === "add" || editor === "edit") nameInput.current?.focus();
    if (editor === "remove") cancelRemove.current?.focus();
  }, [editor]);

  useEffect(() => {
    if (!busy && restoreFocus.current) {
      restoreFocus.current = false;
      supplierSelect.current?.focus();
    }
  }, [busy, editor]);

  function selectEditor(next: Editor) {
    setEditor(next);
    setName(next === "edit" ? selected?.nombre ?? "" : "");
    setError("");
    setNotice("");
  }

  async function changeCatalog(callback: () => Promise<void>) {
    setError("");
    setNotice("");
    await run(async () => {
      try {
        await callback();
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "No se pudo actualizar el catálogo de proveedores.");
      }
    });
  }

  async function save() {
    const nombre = name.trim().replace(/\s+/g, " ");
    if (!nombre || (editor !== "add" && editor !== "edit")) return;
    if (!isPurchaseSupplierName(nombre)) {
      setError("iPhone Angie identifica la deuda de la sede. Escribe el nombre del proveedor de compra.");
      return;
    }
    const payload = editor === "add" ? { accion: "agregar-proveedor", nombre } :
      { accion: "editar-proveedor", id: selected?.id, nombre };
    await changeCatalog(async () => {
      const { proveedor, proveedores } = await iphonePost<SupplierResponse>(payload);
      onSuppliersChange(proveedores);
      onChange(String(proveedor.id));
      restoreFocus.current = true;
      setEditor(null);
      setNotice(editor === "add" ? "Proveedor agregado." : "Proveedor actualizado.");
    });
  }

  async function remove() {
    if (!selected) return;
    await changeCatalog(async () => {
      const { proveedores } = await iphonePost<SupplierResponse>({ accion: "quitar-proveedor", id: selected.id });
      onSuppliersChange(proveedores);
      onChange("");
      restoreFocus.current = true;
      setEditor(null);
      setNotice("Proveedor retirado del selector.");
    });
  }

  async function reload() {
    await changeCatalog(async () => {
      const { proveedores } = await iphoneRequest<{ proveedores: IphoneProveedor[] }>(undefined, "?proveedores=1");
      onSuppliersChange(proveedores);
      if (!proveedores.some((supplier) => String(supplier.id) === value && isPurchaseSupplierName(supplier.nombre))) {
        onChange("");
        setEditor(null);
      }
      setNotice("Catálogo actualizado.");
    });
  }

  return (
    <div className={styles.supplierField}>
      <label htmlFor={fieldId}>Proveedor de compra</label>
      <div className={styles.supplierControls}>
        <select id={fieldId} ref={supplierSelect} name="proveedorCompraId" value={selected ? value : ""} required={required}
          onChange={(event) => { onChange(event.target.value); selectEditor(null); }}>
          <option value="">Seleccionar proveedor</option>
          {purchaseSuppliers.map((supplier) => <option key={supplier.id} value={supplier.id}>{supplier.nombre}</option>)}
        </select>
        <button type="button" className={styles.button} aria-expanded={open} aria-controls={panelId}
          aria-label="Gestionar proveedores" onClick={() => { setOpen(!open); selectEditor(null); }}>
          <DashboardIcon name="catalog" /> Gestionar
        </button>
      </div>
      {purchaseSuppliers.length === 0 && <p className={styles.hint}>Agrega el proveedor al que se compró el equipo.</p>}
      {notice && <p className={styles.hint} role="status">{notice}</p>}
      {open && (
        <section className={styles.supplierPanel} id={panelId} aria-label="Gestionar proveedores" aria-busy={busy}>
          <div className={styles.supplierActions}>
            <button type="button" className={styles.button} onClick={() => selectEditor("add")}>Agregar proveedor</button>
            <button type="button" className={styles.button} disabled={!selected} onClick={() => selectEditor("edit")}>Editar</button>
            <button type="button" className={styles.textButton} disabled={!selected} onClick={() => selectEditor("remove")}>Quitar</button>
            <button type="button" className={styles.iconButton} aria-label="Actualizar catálogo" onClick={() => void reload()}><DashboardIcon name="refresh" /></button>
          </div>
          {(editor === "add" || editor === "edit") && (
            <>
              <label htmlFor={draftId}>{editor === "add" ? "Nombre del nuevo proveedor" : "Nombre del proveedor"}</label>
              <input id={draftId} ref={nameInput} value={name} maxLength={100} autoComplete="off"
                onChange={(event) => setName(event.target.value)}
                onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void save(); } }} />
              <div className={styles.supplierActions}>
                <button type="button" className={styles.button} onClick={() => { selectEditor(null); supplierSelect.current?.focus(); }}>Cancelar cambios</button>
                <button type="button" className={`${styles.button} ${styles.primary}`} disabled={!name.trim()}
                  onClick={() => void save()}>{editor === "add" ? "Guardar proveedor" : "Guardar nombre"}</button>
              </div>
            </>
          )}
          {editor === "remove" && selected && (
            <div className={styles.supplierConfirm} role="group" aria-label="Confirmar retiro de proveedor">
              <strong>¿Quitar a {selected.nombre} del selector?</strong>
              <p>Sus ingresos, deudas y pagos quedan registrados en el historial.</p>
              <div className={styles.supplierActions}>
                <button type="button" ref={cancelRemove} className={styles.button} onClick={() => { selectEditor(null); supplierSelect.current?.focus(); }}>Cancelar retiro</button>
                <button type="button" className={`${styles.button} ${styles.supplierRemove}`} onClick={() => void remove()}>Quitar proveedor</button>
              </div>
            </div>
          )}
          {busy && <p className={styles.hint} role="status">Actualizando proveedores…</p>}
          {error && <p className={styles.error} role="alert">{error}</p>}
        </section>
      )}
    </div>
  );
}
