import { useEffect, useRef, useState } from "react";
import DashboardIcon from "@/app/dashboard/_components/dashboard-icon";
import ReferenceSelector from "@/app/inventario/nuevo/reference-selector";
import { claveReferenciaIphone, normalizarReferenciaIphone, type IphoneReferencia } from "@/lib/bodega-iphone-domain";
import { iphonePost, iphoneRequest } from "./warehouse-view";
import styles from "./warehouse.module.css";

type Catalog = { referencias: IphoneReferencia[]; error?: string };

export default function IphoneReferenceField({ className, initialValue = "" }: {
  className?: string;
  initialValue?: string;
}) {
  const [value, setValue] = useState(initialValue);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [saveError, setSaveError] = useState("");
  const adding = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    void iphoneRequest<Catalog>({ signal: controller.signal }, "?referencias=1")
      .then(setCatalog)
      .catch(() => {
        if (!controller.signal.aborted) setCatalog({ referencias: [], error: "No se pudo cargar el catálogo." });
      });
    return () => controller.abort();
  }, [attempt]);

  const references = catalog?.referencias ?? [];
  const name = normalizarReferenciaIphone(value);
  const catalogKey = claveReferenciaIphone(name);
  const canAdd = Boolean(catalog && !catalog.error && name &&
    !references.some((reference) => claveReferenciaIphone(reference.nombre) === catalogKey));

  function changeValue(next: string) {
    setValue(next);
    setNotice("");
    setSaveError("");
  }

  async function addReference() {
    if (!canAdd || adding.current) return;
    adding.current = true;
    setSaving(true);
    setNotice("");
    setSaveError("");
    try {
      const { referencia } = await iphonePost<{ referencia: IphoneReferencia }>({ accion: "agregar-referencia", nombre: name });
      setCatalog((current) => {
        const previous = current?.referencias ?? [];
        const referencias = [...previous.filter((reference) => reference.id !== referencia.id), referencia]
          .sort((left, right) => left.nombre.localeCompare(right.nombre, "es-CO", { numeric: true }));
        return { referencias };
      });
      setValue((current) => claveReferenciaIphone(current) === catalogKey ? referencia.nombre : current);
      setNotice("Referencia guardada en el catálogo.");
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "No se pudo agregar la referencia.");
    } finally {
      adding.current = false;
      setSaving(false);
    }
  }

  return (
    <div className={className}>
      <ReferenceSelector options={references} value={value} onChange={changeValue} disabled={false}
        allowCustom name="referencia" maxLength={160}
        action={(canAdd || saving) && (
          <button type="button" className={`${styles.textButton} ${styles.referenceAdd}`} onClick={() => void addReference()} disabled={saving}>
            <DashboardIcon name="plus" /> {saving ? "Agregando…" : "Agregar al catálogo"}
          </button>
        )} />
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
        {catalog && !catalog.error && references.length === 0 && !name && <small>Escribe una referencia para agregarla al catálogo.</small>}
        {notice && <small role="status">{notice}</small>}
        {saveError && <small role="alert">{saveError}</small>}
      </div>
    </div>
  );
}
