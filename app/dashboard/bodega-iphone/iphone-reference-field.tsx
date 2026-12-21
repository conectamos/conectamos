import { useEffect, useId, useRef, useState } from "react";
import DashboardIcon from "@/app/dashboard/_components/dashboard-icon";
import ReferenceSelector from "@/app/inventario/nuevo/reference-selector";
import { claveReferenciaIphone, normalizarReferenciaIphone, type IphoneReferencia } from "@/lib/bodega-iphone-domain";
import { iphonePost, iphoneRequest } from "./warehouse-view";
import styles from "./warehouse.module.css";

type Catalog = { referencias: IphoneReferencia[]; error?: string };
type CatalogOperation = "add" | "edit" | "remove";
type ManagerMode = "select" | "edit" | "remove";

export default function IphoneReferenceField({ className, initialValue = "" }: {
  className?: string;
  initialValue?: string;
}) {
  const [value, setValue] = useState(initialValue);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState<CatalogOperation | null>(null);
  const [notice, setNotice] = useState("");
  const [saveError, setSaveError] = useState("");
  const [manager, setManager] = useState<ManagerMode | null>(null);
  const [managedId, setManagedId] = useState("");
  const [draft, setDraft] = useState("");
  const catalogBusy = useRef(false);
  const managerButton = useRef<HTMLButtonElement>(null);
  const referenceList = useRef<HTMLSelectElement>(null);
  const renameInput = useRef<HTMLInputElement>(null);
  const cancelRemoveButton = useRef<HTMLButtonElement>(null);
  const managerId = useId();

  useEffect(() => {
    const controller = new AbortController();
    void iphoneRequest<Catalog>({ signal: controller.signal }, "?referencias=1")
      .then(setCatalog)
      .catch(() => {
        if (!controller.signal.aborted) setCatalog({ referencias: [], error: "No se pudo cargar el catálogo." });
      });
    return () => controller.abort();
  }, [attempt]);

  useEffect(() => {
    if (manager === "select") (referenceList.current ?? managerButton.current)?.focus();
    if (manager === "edit") renameInput.current?.focus();
    if (manager === "remove") cancelRemoveButton.current?.focus();
  }, [manager]);

  const references = catalog?.referencias ?? [];
  const name = normalizarReferenciaIphone(value);
  const catalogKey = claveReferenciaIphone(name);
  const matchingReference = references.find((reference) => claveReferenciaIphone(reference.nombre) === catalogKey);
  const managedReference = references.find((reference) => String(reference.id) === managedId);
  const catalogReady = Boolean(catalog && !catalog.error);
  const canAdd = catalogReady && Boolean(name) && !matchingReference;
  const newName = normalizarReferenciaIphone(draft);

  function clearFeedback() {
    setNotice("");
    setSaveError("");
  }

  function changeValue(next: string) {
    setValue(next);
    clearFeedback();
  }

  function toggleManager() {
    clearFeedback();
    if (manager) {
      setManager(null);
      managerButton.current?.focus();
      return;
    }
    setManagedId(matchingReference ? String(matchingReference.id) : "");
    setManager("select");
  }

  function editReference() {
    if (!managedReference) return;
    clearFeedback();
    setDraft(managedReference.nombre);
    setManager("edit");
  }

  function cancelManagementAction() {
    clearFeedback();
    setManager("select");
  }

  function storeReference(reference: IphoneReferencia) {
    setCatalog((current) => {
      const previous = current?.referencias ?? [];
      const referencias = [...previous.filter((item) => item.id !== reference.id), reference]
        .sort((left, right) => left.nombre.localeCompare(right.nombre, "es-CO", { numeric: true }));
      return { referencias };
    });
  }

  async function saveCatalogChange(
    operation: CatalogOperation,
    change: () => Promise<void>,
    errorMessage: string,
  ) {
    if (catalogBusy.current) return;
    catalogBusy.current = true;
    setSaving(operation);
    clearFeedback();
    try {
      await change();
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : errorMessage);
    } finally {
      catalogBusy.current = false;
      setSaving(null);
    }
  }

  async function addReference() {
    if (!canAdd) return;
    await saveCatalogChange("add", async () => {
      const { referencia } = await iphonePost<{ referencia: IphoneReferencia }>({ accion: "agregar-referencia", nombre: name });
      storeReference(referencia);
      setValue((current) => claveReferenciaIphone(current) === catalogKey ? referencia.nombre : current);
      setNotice("Referencia guardada en el catálogo.");
    }, "No se pudo agregar la referencia.");
  }

  async function renameReference() {
    if (!managedReference || !newName || newName === managedReference.nombre) return;
    await saveCatalogChange("edit", async () => {
      const { referencia } = await iphonePost<{ referencia: IphoneReferencia }>({
        accion: "editar-referencia", id: managedReference.id, nombre: newName,
      });
      storeReference(referencia);
      setManager("select");
      setNotice("Referencia actualizada en el catálogo.");
    }, "No se pudo editar la referencia.");
  }

  async function removeReference() {
    if (!managedReference) return;
    await saveCatalogChange("remove", async () => {
      await iphonePost<{ id: number }>({ accion: "quitar-referencia", id: managedReference.id });
      setCatalog((current) => ({ referencias: (current?.referencias ?? []).filter(({ id }) => id !== managedReference.id) }));
      setManagedId("");
      setManager("select");
      setNotice("Referencia retirada del catálogo.");
    }, "No se pudo quitar la referencia.");
  }

  return (
    <div className={className}>
      <ReferenceSelector options={references} value={value} onChange={changeValue} disabled={false}
        allowCustom name="referencia" maxLength={160}
        action={catalogReady && (
          <div className={styles.referenceTools}>
            {(canAdd || saving === "add") && (
              <button type="button" className={`${styles.textButton} ${styles.referenceAdd}`} onClick={() => void addReference()} disabled={Boolean(saving)}>
                <DashboardIcon name="plus" /> {saving === "add" ? "Agregando…" : "Agregar al catálogo"}
              </button>
            )}
            <button type="button" className={styles.button} ref={managerButton}
              aria-expanded={manager !== null} aria-controls={manager ? managerId : undefined}
              onClick={toggleManager} disabled={Boolean(saving)}>
              Gestionar catálogo
            </button>
          </div>
        )} />
      {manager && (
        <section id={managerId} className={styles.referenceManager} aria-label="Gestionar catálogo de referencias" aria-busy={Boolean(saving)}>
          {references.length === 0 ? (
            <small>El catálogo está vacío. Puedes agregar referencias desde el campo Referencia.</small>
          ) : (
            <>
              <label>Referencia del catálogo
                <select ref={referenceList} value={managedId} disabled={Boolean(saving) || manager !== "select"}
                  onChange={(event) => { setManagedId(event.target.value); clearFeedback(); }}>
                  <option value="">Selecciona una referencia</option>
                  {references.map((reference) => <option key={reference.id} value={reference.id}>{reference.nombre}</option>)}
                </select>
              </label>
              {manager === "select" && (
                <div className={styles.referenceTools}>
                  <button type="button" className={styles.button} onClick={editReference} disabled={!managedReference || Boolean(saving)}>Editar nombre</button>
                  <button type="button" className={styles.textButton} disabled={!managedReference || Boolean(saving)}
                    onClick={() => { clearFeedback(); setManager("remove"); }}>
                    Quitar
                  </button>
                </div>
              )}
            </>
          )}
          {manager === "edit" && managedReference && (
            <>
              <label>Nuevo nombre
                <input ref={renameInput} value={draft} maxLength={160} disabled={Boolean(saving)}
                  onChange={(event) => setDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                      event.preventDefault();
                      void renameReference();
                    }
                  }} />
              </label>
              <div className={styles.referenceTools}>
                <button type="button" className={styles.button} onClick={cancelManagementAction} disabled={Boolean(saving)}>Cancelar edición</button>
                <button type="button" className={styles.button} onClick={() => void renameReference()}
                  disabled={Boolean(saving) || !newName || newName === managedReference.nombre}>
                  {saving === "edit" ? "Guardando…" : "Guardar nombre"}
                </button>
              </div>
            </>
          )}
          {manager === "remove" && managedReference && (
            <>
              <p>¿Quitar <strong>{managedReference.nombre}</strong> del catálogo? Los equipos registrados conservan su referencia.</p>
              <div className={styles.referenceTools}>
                <button type="button" className={styles.button} ref={cancelRemoveButton}
                  onClick={cancelManagementAction} disabled={Boolean(saving)}>Cancelar retiro</button>
                <button type="button" className={`${styles.button} ${styles.referenceRemove}`} onClick={() => void removeReference()} disabled={Boolean(saving)}>
                  {saving === "remove" ? "Quitando…" : "Quitar del catálogo"}
                </button>
              </div>
            </>
          )}
        </section>
      )}
      <div className={styles.referenceActions}>
        {catalog === null && <small role="status">Cargando catálogo…</small>}
        {catalog?.error && (
          <>
            <small role="status">{catalog.error} Puedes escribir la referencia.</small>
            <button type="button" className={styles.textButton} onClick={() => { setCatalog(null); setAttempt(attempt + 1); }}>
              Reintentar
            </button>
          </>
        )}
        {catalogReady && references.length === 0 && !name && !manager && <small>Escribe una referencia para agregarla al catálogo.</small>}
        {notice && <small role="status">{notice}</small>}
        {saveError && <small role="alert">{saveError}</small>}
      </div>
    </div>
  );
}
