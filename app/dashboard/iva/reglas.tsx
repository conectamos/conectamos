"use client";

import { useEffect, useState, type FormEvent } from "react";
import {
  CATEGORIAS_IVA, CODIGO_BIEN_IVA19, esBienIva19, fechaBogota, INICIO_IVA_MOVILES, validarRegla, type ReglaIva,
} from "@/lib/iva";
import styles from "./iva.module.css";

type RevisionSiigo = Awaited<ReturnType<typeof import("@/lib/siigo").verificarReglaSiigo>>;
const pesos = new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 2 });

const categorias: Record<string, string> = {
  TELEFONIA: "Telefonía móvil", ELECTRODOMESTICO: "Electrodomésticos", SERVICIO: "Servicios",
};

async function solicitarReglas(opciones: RequestInit): Promise<ReglaIva[]> {
  const respuesta = await fetch("/api/iva/reglas", { cache: "no-store", ...opciones });
  const datos = await respuesta.json();
  if (!respuesta.ok || !Array.isArray(datos.reglas)) {
    throw new Error(datos.error || "No se pudo consultar el historial de reglas.");
  }
  return [...datos.reglas].sort((a, b) => b.desde.localeCompare(a.desde) || b.id - a.id);
}

export default function ReglasIva() {
  const [reglas, setReglas] = useState<ReglaIva[] | null>(null);
  const [intento, setIntento] = useState(0);
  const [categoria, setCategoria] = useState("");
  const [tratamiento, setTratamiento] = useState("");
  const [tarifa, setTarifa] = useState("");
  const [guardando, setGuardando] = useState(false);
  const [consultando, setConsultando] = useState(false);
  const [revision, setRevision] = useState<RevisionSiigo | null>(null);
  const [error, setError] = useState("");
  const [mensaje, setMensaje] = useState("");

  useEffect(() => {
    const control = new AbortController();
    solicitarReglas({ signal: control.signal }).then(lista => {
      if (!control.signal.aborted) setReglas(lista);
    }).catch(() => {
      if (!control.signal.aborted) setError("No se pudo consultar la configuración de IVA.");
    });
    return () => control.abort();
  }, [intento]);

  const hoy = fechaBogota();
  const siguiente = new Date(hoy + "T00:00:00Z");
  siguiente.setUTCDate(siguiente.getUTCDate() + 1);
  const minimo = hoy < INICIO_IVA_MOVILES ? INICIO_IVA_MOVILES : siguiente.toISOString().slice(0, 10);
  const activas = new Map(CATEGORIAS_IVA.map(categoria => [
    categoria, reglas?.find(regla => regla.categoria === categoria && regla.desde <= hoy),
  ]));
  const gravado = tratamiento === "GRAVADO";
  const requiereId = tratamiento === "GRAVADO" || tratamiento === "EXENTO";
  const porcentaje = gravado ? Number(tarifa) : 0;
  const bienIva19 = esBienIva19({ categoria, tratamiento, porcentaje });
  // Al cambiar de regla, el producto y el impuesto deben corresponder al nuevo tratamiento.
  const claveCatalogo = [categoria, tratamiento, porcentaje].join("-");

  async function procesar(formulario: HTMLFormElement, soloConsultar: boolean) {
    if (guardando || consultando || !reglas || !formulario.reportValidity()) return;
    const datos = new FormData(formulario);
    setError("");
    setMensaje("");
    setRevision(null);
    if (soloConsultar) setConsultando(true);
    else setGuardando(true);
    try {
      const regla = validarRegla({
        categoria: datos.get("categoria"), desde: datos.get("desde"), tratamiento,
        porcentaje: gravado ? Number(datos.get("porcentaje")) : 0,
        impuestoSiigoId: requiereId ? Number(datos.get("impuestoSiigoId")) : null,
        codigoSiigo: datos.get("codigoSiigo"), motivo: datos.get("motivo"),
      }, fechaBogota());
      if (soloConsultar) {
        const res = await fetch("/api/iva/verificar", {
          method: "POST", cache: "no-store", headers: { "Content-Type": "application/json" },
          body: JSON.stringify(regla),
        });
        const datos = await res.json();
        if (!res.ok) throw new Error(datos.error || "No se pudieron consultar los catálogos.");
        setRevision(datos);
        return;
      }
      const lista = await solicitarReglas({
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(regla),
      });
      setReglas(lista);
      setMensaje(`Regla registrada para ${categorias[regla.categoria]} desde ${regla.desde}.`);
      formulario.reset();
      setCategoria("");
      setTratamiento("");
      setTarifa("");
    } catch (causa) {
      setError(causa instanceof Error && !(causa instanceof TypeError || causa instanceof SyntaxError)
        ? causa.message : soloConsultar ? "Consulta incompleta. No se guardó la regla." :
          "No se pudo confirmar el registro. Verifica el historial antes de reintentar.");
    } finally {
      setGuardando(false);
      setConsultando(false);
    }
  }

  function guardar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    void procesar(evento.currentTarget, false);
  }

  return <section className={styles.panel}>
    <h2>Reglas de IVA</h2>
    <p>Configuración general para todas las sedes. La fecha de vigencia se evalúa en hora de Colombia.</p>
    {!reglas && !error && <p role="status">Consultando reglas…</p>}
    {!reglas && error && <>
      <p className={styles.aviso} role="alert">{error}</p>
      <button className={styles.boton} onClick={() => { setError(""); setIntento(i => i + 1); }}>Reintentar</button>
    </>}
    {reglas && <>
      <dl className={styles.indicadores}>
        {CATEGORIAS_IVA.map(categoria => {
          const activa = activas.get(categoria);
          return <div key={categoria}>
            <dt>{categorias[categoria]}</dt>
            <dd>{activa ? (activa.tratamiento === "GRAVADO" ? activa.porcentaje.toLocaleString("es-CO") + " %" :
              activa.tratamiento === "EXENTO" ? "Exento" : "Excluido") : "Sin regla vigente"}</dd>
          </div>;
        })}
      </dl>
      <details className={styles.desplegable}>
        <summary>Programar una nueva regla</summary>
        <p>Verifica la norma y los códigos de Siigo antes de guardar. La regla se aplicará a las nuevas operaciones desde la fecha indicada y quedará en el historial.</p>
        <p>La consulta de Siigo revisa los catálogos sin guardar reglas ni crear documentos.</p>
        <form onSubmit={guardar} aria-busy={guardando || consultando} onChange={() => {
          setRevision(null); setMensaje(""); setError("");
        }}>
          <fieldset disabled={guardando || consultando} className={styles.formulario}>
            <legend className="sr-only">Nueva regla tributaria</legend>
            <label>Categoría
              <select name="categoria" required value={categoria} onChange={e => setCategoria(e.target.value)}>
                <option value="">Seleccionar</option>
                {CATEGORIAS_IVA.map(item => <option key={item} value={item}>{categorias[item]}</option>)}
              </select>
            </label>
            <label>Vigente desde<input name="desde" type="date" required min={minimo} /></label>
            <label>Tratamiento
              <select name="tratamiento" required value={tratamiento} onChange={e => {
                setTratamiento(e.target.value);
                setTarifa("");
              }}>
                <option value="">Seleccionar</option>
                <option value="GRAVADO">Gravado</option>
                <option value="EXENTO">Exento</option>
                <option value="EXCLUIDO">Excluido</option>
              </select>
            </label>
            <label>Tarifa de IVA (%)
              <input name="porcentaje" type="number" step="0.01" min="0.01" max="100"
                required={gravado} disabled={!gravado} value={gravado || !tratamiento ? tarifa : "0"}
                onChange={e => setTarifa(e.target.value)} />
            </label>
            <label>Código de producto en Siigo
              <input key={claveCatalogo} name="codigoSiigo" required={!bienIva19} maxLength={80}
                defaultValue={bienIva19 ? CODIGO_BIEN_IVA19 : ""} readOnly={bienIva19}
                aria-describedby={bienIva19 ? "referencia-iva-bienes" : undefined} />
            </label>
            <label>ID del impuesto en Siigo
              <input key={claveCatalogo} name="impuestoSiigoId" type="number" min="1" max="2147483647"
                step="1" disabled={!requiereId} required={requiereId}
                aria-describedby={bienIva19 ? "referencia-iva-bienes" : undefined} />
            </label>
            {bienIva19 && <p id="referencia-iva-bienes" className={styles.ancho} role="status">
              Para equipos gravados al 19 % se usa el producto <strong>{CODIGO_BIEN_IVA19}</strong>.
              El catálogo revisado indicaba el impuesto <strong>2131</strong>. Confirma el ID vigente en Siigo e ingrésalo antes de verificar.
            </p>}
            <label className={styles.ancho}>Fundamento y motivo del cambio
              <textarea name="motivo" rows={2} required maxLength={500} />
            </label>
            <button type="button" className={styles.boton} onClick={event => {
              if (event.currentTarget.form) void procesar(event.currentTarget.form, true);
            }}>{consultando ? "Consultando…" : "Verificar en Siigo"}</button>
            <button type="submit" className={styles.primario}>{guardando ? "Guardando…" : "Programar regla"}</button>
          </fieldset>
          {error && <p className={styles.aviso} role="alert">{error}</p>}
          {mensaje && <p className={styles.exito} role="status">{mensaje}</p>}
          {revision && <section aria-label="Resultado de la consulta" aria-live="polite">
            <p>Simulación de {pesos.format(revision.ejemplo.total)} · Sin IVA {pesos.format(revision.ejemplo.neto)} · IVA {pesos.format(revision.ejemplo.iva)}.</p>
            {revision.alertas.map(alerta => <p key={alerta} className={styles.aviso} role="alert">{alerta}</p>)}
            <div className={styles.tabla} tabIndex={0} role="region" aria-label="Verificación por sede">
              <table><thead><tr><th>Sede</th><th>Emisor</th><th>Configuración de facturación</th></tr></thead>
                <tbody>{revision.sedes.map(s => <tr key={s.sede}><td>{s.sede}</td><td>{s.emisor ?? "Sin asignar"}</td>
                  <td>{s.avisos.join(" · ") || "Sin alertas propias de la sede"}</td></tr>)}</tbody>
              </table>
            </div>
            <p>No se guardó ninguna regla. La consulta de catálogos no certifica el envío a la DIAN.</p>
          </section>}
        </form>
      </details>
      {reglas.length > 0 && <details className={styles.desplegable}>
        <summary>Historial y próximas vigencias ({reglas.length})</summary>
        <div className={styles.tabla} tabIndex={0} role="region" aria-label="Historial de reglas">
          <table>
            <thead><tr><th>Desde</th><th>Categoría</th><th>Estado</th><th>Tratamiento</th>
              <th>IVA</th><th>Producto Siigo</th><th>ID impuesto</th><th>Responsable</th><th>Fundamento</th></tr></thead>
            <tbody>{reglas.map(regla => <tr key={regla.id}>
              <td>{regla.desde}</td><td>{categorias[regla.categoria]}</td>
              <td>{regla.desde > hoy ? "Programada" : [...activas.values()].includes(regla) ? "Vigente" : "Anterior"}</td>
              <td>{regla.tratamiento}</td><td>{regla.porcentaje.toLocaleString("es-CO")} %</td>
              <td>{regla.codigoSiigo}</td><td>{regla.impuestoSiigoId ?? "—"}</td>
              <td>{regla.autor ?? "—"}</td><td>{regla.motivo ?? "—"}</td>
            </tr>)}</tbody>
          </table>
        </div>
      </details>}
    </>}
  </section>;
}
