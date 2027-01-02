"use client";

import { esAdministradorCentral, puedeAccederCierre } from "@/lib/access-control";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import FinancialPasswordSettings from "./_components/financial-password-settings";
import { useLiveRefresh } from "@/lib/use-live-refresh";
import { DashboardSidebar, type NavigationItem } from "@/app/dashboard/_components/operations-dashboard";
import DashboardIcon, { type DashboardIconName } from "@/app/dashboard/_components/dashboard-icon";
import LogoutButton from "@/app/dashboard/_components/logout-button";
import {
  calcularBalanceFinanciero,
  formatoPesos,
  obtenerAlertasFinancieras,
  obtenerSaldosFinancieras,
  type FinancialSummary,
} from "@/lib/financial-dashboard-view";
import styles from "./financial.module.css";

type SessionUser = {
  id: number;
  nombre: string;
  usuario: string;
  sedeId: number;
  sedeNombre: string;
  rolId: number;
  rolNombre: string;
  perfilTipo?: string | null;
  perfilId?: number | null;
};
type Sede = { id: number; nombre: string };
type CorteFinanciero = {
  resumen: FinancialSummary;
  cobertura: string;
  actualizado: Date;
};
type AbonoIvaRequest = {
  requestId: string;
  importe: number;
  sedeId: number | null;
  motivo: string;
  soporte: string;
};
type AbonoIvaPendiente = { request: AbonoIvaRequest; cobertura: string };
type AbonoIvaDraft = { importe: string; sedeId: number | null; cobertura: string; motivo: string; soporte: string };

function leerAbonoIvaPendiente(clave: string): AbonoIvaPendiente | null {
  try {
    const valor = JSON.parse(window.sessionStorage.getItem(clave) || "null") as AbonoIvaPendiente | null;
    const request = valor?.request;
    return request && /^[0-9a-f-]{36}$/i.test(request.requestId) &&
      Number.isFinite(request.importe) && request.importe > 0 &&
      (request.sedeId === null || (Number.isInteger(request.sedeId) && request.sedeId > 0)) &&
      typeof request.motivo === "string" && typeof request.soporte === "string" &&
      typeof valor.cobertura === "string" ? valor : null;
  } catch {
    return null;
  }
}

function formatTimeLabel(date: Date) {
  return new Intl.DateTimeFormat("es-CO", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "America/Bogota",
  }).format(date);
}

function FinancialRow({ icon, label, value, commitment = false, cash = false, action }: {
  icon: DashboardIconName;
  label: string;
  value: number;
  commitment?: boolean;
  cash?: boolean;
  action?: ReactNode;
}) {
  const formatted = formatoPesos(value);
  return (
    <div className={styles.financialRow}>
      <dt className={styles.rowLabel}>
        <span className={`${styles.rowIcon} ${commitment ? styles.commitmentIcon : ""}`}><DashboardIcon name={icon} className="h-6 w-6" /></span>
        <span>{label}{action && <span className={styles.rowAction}>{action}</span>}</span>
      </dt>
      <dd className={`${styles.rowValue} ${cash ? (value < 0 ? styles.negative : styles.positive) : ""} ${formatted.length > 18 ? styles.longRowValue : ""}`}>{formatted}</dd>
    </div>
  );
}

export default function PanelFinancieroPage() {
  const [corte, setCorte] = useState<CorteFinanciero | null>(null);
  const corteRef = useRef<CorteFinanciero | null>(null);
  const solicitudRef = useRef<AbortController | null>(null);
  const [error, setError] = useState("");
  const [actualizacionAdvertencia, setActualizacionAdvertencia] = useState("");
  const [contextoAdvertencia, setContextoAdvertencia] = useState("");
  const [user, setUser] = useState<SessionUser | null>(null);
  const [contextoVersion, setContextoVersion] = useState(0);
  const [sedes, setSedes] = useState<Sede[]>([]);
  const [catalogoFinancieras, setCatalogoFinancieras] = useState<string[]>([]);
  const [sedeFiltroId, setSedeFiltroId] = useState("TODAS");
  const accionesRef = useRef<HTMLDetailsElement | null>(null);
  const [abonoIva, setAbonoIva] = useState<AbonoIvaDraft | null>(null);
  const [abonoIvaError, setAbonoIvaError] = useState("");
  const [abonoIvaMensaje, setAbonoIvaMensaje] = useState("");
  const [guardandoAbonoIva, setGuardandoAbonoIva] = useState(false);
  const [abonoIvaEnviado, setAbonoIvaEnviado] = useState(false);
  const abonoIvaPendienteRef = useRef<AbonoIvaPendiente | null>(null);
  const abonoIvaEnCursoRef = useRef(false);
  const abonoIvaDialogRef = useRef<HTMLDialogElement | null>(null);
  const abonoIvaBotonRef = useRef<HTMLButtonElement | null>(null);

  const esAdmin = ["ADMIN", "AUDITOR"].includes(user?.rolNombre?.toUpperCase() || "");
  const puedeAbonarIva = esAdministradorCentral(user);
  const claveAbonoIva = user ? `conectamos:iva-cartera:${user.id}:${user.perfilId ?? "usuario"}` : "";
  const coberturaKey = esAdmin ? sedeFiltroId : String(user?.sedeId || "TODAS");
  // Nunca presentar el corte anterior con el nombre de una cobertura nueva.
  const resumen = corte?.cobertura === coberturaKey ? corte.resumen : null;
  const ultimaActualizacion = resumen ? corte?.actualizado : null;
  const ivaDisponibleParaAbono = Number(resumen?.ivaDisponibleParaAbono);

  useEffect(() => {
    const pendiente = claveAbonoIva ? leerAbonoIvaPendiente(claveAbonoIva) : null;
    abonoIvaPendienteRef.current = pendiente;
    setAbonoIva(null);
    setAbonoIvaEnviado(Boolean(pendiente));
    setAbonoIvaError("");
  }, [claveAbonoIva]);

  useEffect(() => {
    const dialogo = abonoIvaDialogRef.current;
    if (abonoIva && dialogo && !dialogo.open) dialogo.showModal();
  }, [abonoIva]);

  useEffect(() => {
    const controller = new AbortController();
    const cargarContexto = async () => {
      setError("");
      try {
        const sessionRes = await fetch("/api/session", { cache: "no-store", signal: controller.signal });
        const sessionData = await sessionRes.json();
        if (!sessionRes.ok) {
          setError(sessionData.error || "No se pudo cargar la sesión");
          return;
        }
        setUser(sessionData);
        const peticiones = [fetch("/api/ventas/catalogo-personal", { cache: "no-store", signal: controller.signal })
          .then(async (res) => {
            const data = await res.json();
            if (!res.ok || !Array.isArray(data.financieras)) throw new Error("No se pudo cargar el catálogo de financieras");
            setCatalogoFinancieras(data.financieras.map((item: { nombre: string }) => item.nombre));
          })];
        if (["ADMIN", "AUDITOR"].includes(String(sessionData.rolNombre || "").toUpperCase())) {
          peticiones.push(fetch("/api/sedes", { cache: "no-store", signal: controller.signal })
            .then(async (res) => {
              const data = await res.json();
              if (!res.ok || !Array.isArray(data)) throw new Error("No se pudieron cargar las sedes");
              setSedes(data);
            }));
        }
        const resultados = await Promise.allSettled(peticiones);
        if (!controller.signal.aborted) {
          setContextoAdvertencia(resultados.some((resultado) => resultado.status === "rejected")
            ? "No se pudo completar el catálogo de financieras o coberturas. Reintenta para mostrar todas las opciones."
            : "");
        }
      } catch {
        if (!controller.signal.aborted) setError("No se pudo cargar la sesión");
      }
    };
    void cargarContexto();
    return () => controller.abort();
  }, [contextoVersion]);

  const cargarResumen = useCallback(async () => {
    if (!user) return;
    solicitudRef.current?.abort();
    const controller = new AbortController();
    solicitudRef.current = controller;
    try {
      const params = new URLSearchParams();
      if (esAdmin && sedeFiltroId !== "TODAS") params.set("sedeId", sedeFiltroId);
      const endpoint = params.size ? `/api/financiero?${params.toString()}` : "/api/financiero";
      const res = await fetch(endpoint, { cache: "no-store", signal: controller.signal });
      const data = await res.json().catch(() => ({}));
      if (controller.signal.aborted || solicitudRef.current !== controller) return;
      if (!res.ok || !data.resumen) throw new Error(data.error || "Error cargando panel financiero");
      const nuevoCorte = { resumen: data.resumen, cobertura: coberturaKey, actualizado: new Date() };
      corteRef.current = nuevoCorte;
      setCorte(nuevoCorte);
      setError("");
      setActualizacionAdvertencia("");
    } catch (cause) {
      if (controller.signal.aborted || solicitudRef.current !== controller) return;
      if (corteRef.current?.cobertura === coberturaKey) {
        setActualizacionAdvertencia("No se pudo actualizar el panel en este momento. Se conservan los últimos datos válidos.");
      } else {
        setError(cause instanceof Error ? cause.message : "Error interno cargando panel financiero");
      }
    }
  }, [coberturaKey, esAdmin, sedeFiltroId, user]);

  useEffect(() => {
    setError("");
    setActualizacionAdvertencia("");
    void cargarResumen();
    return () => solicitudRef.current?.abort();
  }, [cargarResumen]);
  useLiveRefresh(cargarResumen, { enabled: Boolean(user), intervalMs: 30000 });

  useEffect(() => {
    const cerrarAcciones = (event: PointerEvent) => {
      if (accionesRef.current && !accionesRef.current.contains(event.target as Node)) accionesRef.current.open = false;
    };
    const cerrarConEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && accionesRef.current?.open) {
        accionesRef.current.open = false;
        accionesRef.current.querySelector("summary")?.focus();
      }
    };
    document.addEventListener("pointerdown", cerrarAcciones);
    document.addEventListener("keydown", cerrarConEscape);
    return () => {
      document.removeEventListener("pointerdown", cerrarAcciones);
      document.removeEventListener("keydown", cerrarConEscape);
    };
  }, []);

  const { totalFinancieras, activos, pasivos, resultadoNeto } = calcularBalanceFinanciero(resumen);
  const alertas = useMemo(() => resumen ? obtenerAlertasFinancieras(resumen, resultadoNeto) : [], [resumen, resultadoNeto]);
  const financierasOrdenadas = useMemo(() => obtenerSaldosFinancieras(resumen, catalogoFinancieras), [resumen, catalogoFinancieras]);
  const coberturaActual = !esAdmin || sedeFiltroId === "TODAS"
    ? esAdmin ? "Todas las sedes" : user?.sedeNombre || "Tu sede"
    : sedes.find((sede) => String(sede.id) === sedeFiltroId)?.nombre || "Sede filtrada";
  const abrirAbonoIva = () => {
    if (!puedeAbonarIva || !resumen) return;
    const pendiente = abonoIvaPendienteRef.current ?? leerAbonoIvaPendiente(claveAbonoIva);
    if (!pendiente && (!Number.isFinite(ivaDisponibleParaAbono) || ivaDisponibleParaAbono <= 0)) return;
    abonoIvaPendienteRef.current = pendiente;
    setAbonoIvaMensaje("");
    setAbonoIvaError(pendiente ? "Hay un abono pendiente de confirmación. Reintenta el mismo abono para consultar su resultado." : "");
    setAbonoIvaEnviado(Boolean(pendiente));
    setAbonoIva(pendiente ? {
      importe: String(pendiente.request.importe), sedeId: pendiente.request.sedeId,
      cobertura: pendiente.cobertura, motivo: pendiente.request.motivo, soporte: pendiente.request.soporte,
    } : {
      importe: String(ivaDisponibleParaAbono), sedeId: sedeFiltroId === "TODAS" ? null : Number(sedeFiltroId),
      cobertura: coberturaActual, motivo: "Abono de IVA a cartera", soporte: "",
    });
  };
  const cerrarAbonoIva = () => {
    if (abonoIvaEnCursoRef.current) return;
    abonoIvaDialogRef.current?.close();
    setAbonoIva(null);
    abonoIvaBotonRef.current?.focus();
  };
  const guardarAbonoIva = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!puedeAbonarIva || !abonoIva || abonoIvaEnCursoRef.current) return;
    const importe = Number(abonoIva.importe);
    if (!abonoIvaPendienteRef.current && (!Number.isFinite(importe) || importe <= 0 ||
      Math.abs(Math.round(importe * 100) / 100 - importe) > 0.000001 ||
      !Number.isFinite(ivaDisponibleParaAbono) || importe > ivaDisponibleParaAbono)) {
      setAbonoIvaError("Ingresa un importe positivo de hasta dos decimales que no supere el saldo disponible.");
      return;
    }
    const pendiente = abonoIvaPendienteRef.current ?? {
      request: { requestId: crypto.randomUUID(), importe, sedeId: abonoIva.sedeId,
        motivo: abonoIva.motivo.trim(), soporte: abonoIva.soporte.trim() },
      cobertura: abonoIva.cobertura,
    };
    abonoIvaPendienteRef.current = pendiente;
    try { window.sessionStorage.setItem(claveAbonoIva, JSON.stringify(pendiente)); } catch { /* El intento también permanece en memoria. */ }
    abonoIvaEnCursoRef.current = true;
    setGuardandoAbonoIva(true);
    setAbonoIvaEnviado(true);
    setAbonoIvaError("");
    try {
      const respuesta = await fetch("/api/financiero/iva/cartera", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(pendiente.request),
      });
      const data = await respuesta.json().catch(() => ({}));
      if (!respuesta.ok || data.ok !== true) {
        if (respuesta.status >= 400 && respuesta.status < 500 &&
          ["SALDO_INSUFICIENTE", "IMPORTE_INVALIDO", "SEDE_INVALIDA", "SOPORTE_DUPLICADO", "SOLICITUD_INVALIDA"].includes(data.codigo)) {
          abonoIvaPendienteRef.current = null;
          try { window.sessionStorage.removeItem(claveAbonoIva); } catch { /* El reintento rechazado ya se liberó en memoria. */ }
          setAbonoIvaEnviado(false);
        }
        throw new Error(data.error || "No se pudo confirmar el abono. Reintenta para consultar el mismo abono.");
      }
      abonoIvaPendienteRef.current = null;
      try { window.sessionStorage.removeItem(claveAbonoIva); } catch { /* El resultado confirmado ya se conserva en el servidor. */ }
      setAbonoIva(null);
      setAbonoIvaEnviado(false);
      setAbonoIvaMensaje(data.mensaje || "Abono de IVA a cartera registrado.");
      abonoIvaBotonRef.current?.focus();
      await cargarResumen();
    } catch (cause) {
      setAbonoIvaError(cause instanceof Error ? cause.message : "No se pudo confirmar el abono. Reintenta el mismo abono.");
    } finally {
      abonoIvaEnCursoRef.current = false;
      setGuardandoAbonoIva(false);
    }
  };
  const navigationItems: NavigationItem[] = [
    { href: "/dashboard", icon: "home", label: "Inicio" },
    { href: "/ventas", icon: "sales", label: "Ventas" },
    { href: "/inventario", icon: "inventory", label: "Inventario" },
    { href: "/prestamos", icon: "loans", label: "Préstamos" },
    { href: "/caja", icon: "wallet", label: "Caja" },
    { href: "/dashboard/aprobaciones", icon: "approvals", label: "Aprobaciones" },
    { href: esAdmin ? "/dashboard/reportes" : "/dashboard/analitico", icon: "reports", label: "Reportes" },
    ...(esAdmin ? [{ href: "/dashboard/sedes", icon: "settings", label: "Configuración" } satisfies NavigationItem] : []),
  ];
  const inicialesUsuario = String(user?.nombre || user?.usuario || "").split(/\s+/).filter(Boolean).slice(0, 2).map((parte) => parte[0]?.toUpperCase()).join("");
  const summaryValue = (valor: number) => {
    const length = formatoPesos(valor).length;
    return `${styles.summaryValue} ${length > 17 ? styles.extraLongSummaryValue : length > 13 ? styles.mediumSummaryValue : length > 12 ? styles.longSummaryValue : ""}`;
  };

  return (
    <div className={styles.page}>
      <DashboardSidebar includeCierre={puedeAccederCierre(user)} activeHref="/caja" coverageLabel={coberturaActual} items={navigationItems} appearance="financial" />
      <div className={styles.content}>
        <main className={styles.main}>
          <header className={styles.header}>
            <div className={styles.heading}><h1>Centro financiero</h1><p>Resumen de tu operación</p></div>
            <div className={styles.user}>
              <span className={styles.avatar}>{inicialesUsuario || <DashboardIcon name="user" />}</span>
              <div><p>{user?.nombre || user?.usuario || "Cargando usuario"}</p><span>{user?.rolNombre || "Sesión activa"}</span></div>
            </div>
            <div className={styles.toolbar}>
              <label className={styles.coverage}><span>Cobertura</span>
                <select aria-label="Cobertura" value={esAdmin ? sedeFiltroId : coberturaKey} onChange={(event) => setSedeFiltroId(event.target.value)} disabled={!esAdmin || Boolean(abonoIva)}>
                  {esAdmin ? <><option value="TODAS">Todas las sedes</option>{sedes.map((sede) => <option key={sede.id} value={String(sede.id)}>{sede.nombre}</option>)}</> : <option value={coberturaKey}>{coberturaActual}</option>}
                </select>
              </label>
              <FinancialPasswordSettings />
              <Link href="/dashboard/financiero/abonos" className={`${styles.action} ${styles.redAction}`}>Registrar abono</Link>
              <Link href="/dashboard/financiero/cartera" className={`${styles.action} ${styles.darkAction}`}>Registrar cartera</Link>
              <details className={styles.moreActions} ref={accionesRef}>
                <summary className={styles.action}>Más acciones<DashboardIcon name="chevron" className="h-4 w-4" /></summary>
                <div className={styles.actionsMenu}>
                  <Link href="/dashboard" className={styles.menuAction}>Volver<DashboardIcon name="arrow" className="h-4 w-4 rotate-180" /></Link>
                  <Link href="/dashboard/financiero/abonos/detalle" className={styles.menuAction}>Detalle de abonos<DashboardIcon name="arrow" className="h-4 w-4" /></Link>
                  <Link href="/dashboard/financiero/cartera/detalle" className={styles.menuAction}>Detalle de cartera<DashboardIcon name="arrow" className="h-4 w-4" /></Link>
                  <button type="button" className={styles.menuAction} disabled={!user} onClick={() => { if (accionesRef.current) accionesRef.current.open = false; setContextoVersion((version) => version + 1); }}>Actualizar<DashboardIcon name="refresh" className="h-4 w-4" /></button>
                  <LogoutButton variant="light" className={styles.logout} />
                  {resumen && <p className={styles.menuStatus}>{resultadoNeto >= 0 ? "Balance saludable" : "Balance bajo presión"}</p>}
                </div>
              </details>
            </div>
            <p className={styles.updated} role="status">{ultimaActualizacion ? <>Actualizado <time dateTime={ultimaActualizacion.toISOString()}>{formatTimeLabel(ultimaActualizacion)}</time></> : "Actualizando corte…"}</p>
          </header>

          {error && <div className={styles.error} role="alert">{error}<button type="button" onClick={() => { if (user) void cargarResumen(); else setContextoVersion((version) => version + 1); }}>Reintentar</button></div>}
          {actualizacionAdvertencia && <div className={styles.warning} role="status">{actualizacionAdvertencia}</div>}
          {contextoAdvertencia && <div className={`${styles.warning} ${styles.error}`} role="status">{contextoAdvertencia}<button type="button" onClick={() => setContextoVersion((version) => version + 1)}>Reintentar</button></div>}
          {abonoIvaMensaje && <p className={styles.menuStatus} role="status">{abonoIvaMensaje}</p>}

          <section className={styles.balance} aria-label="Balance financiero" aria-busy={!resumen}>
            <div className={styles.netResult}>
              <h2>Balance operativo</h2><p className={summaryValue(resultadoNeto)}>{resumen ? formatoPesos(resultadoNeto) : "—"}</p>
              <p className={styles.resultDescription}>Activos menos pasivos, incluida la reserva operativa de IVA</p>
              {resumen && <span className="sr-only">{resultadoNeto >= 0 ? "Balance saludable" : "Balance bajo presión"}</span>}
            </div>
            <div className={styles.balanceItem}><h2>Activos</h2><p className={summaryValue(activos)}>{resumen ? formatoPesos(activos) : "—"}</p></div>
            <div className={styles.balanceItem}><h2>Pasivos</h2><p className={summaryValue(pasivos)}>{resumen ? formatoPesos(pasivos) : "—"}</p></div>
          </section>

          {!resumen ? <div className={styles.loading} role="status">{error ? "No hay datos disponibles para esta cobertura." : "Cargando panel financiero…"}</div> : <>
            <div className={styles.alerts}>
              {alertas.length === 0 ? <p className={styles.noAlerts}><span aria-hidden="true" />Sin alertas críticas en este corte.</p> : (
                <details className={styles.alertDetails}>
                  <summary><DashboardIcon name="warning" className="h-5 w-5" /><span>{alertas.length} {alertas.length === 1 ? "alerta financiera" : "alertas financieras"} en este corte</span><span className={styles.alertPreview}>{alertas.map((alerta) => alerta.title).join(" · ")}</span><span className={styles.alertDetailLabel}>Ver detalle</span><DashboardIcon name="chevron" className="h-4 w-4" /></summary>
                  <ul>{alertas.map((alerta) => <li key={alerta.title}><div><strong>{alerta.title}</strong><p>{alerta.detail}</p></div>{alerta.href && <Link href={alerta.href} aria-label={`Ver detalle: ${alerta.title}`}>Ver detalle<DashboardIcon name="arrow" className="h-4 w-4" /></Link>}</li>)}</ul>
                </details>
              )}
            </div>

            <div className={styles.centralGrid}>
              <section className={styles.panel} aria-labelledby="availability-title">
                <h2 id="availability-title">Disponibilidad y cobros</h2>
                <dl>
                  <FinancialRow icon="wallet" label="Caja disponible" value={resumen.cajaDisponible} cash />
                  <FinancialRow icon="transfer" label="Transferencias" value={resumen.saldoTransferencias} />
                  <FinancialRow icon="document" label="Financieras por cobrar" value={totalFinancieras} />
                  <FinancialRow icon="receivable" label="Préstamos por cobrar" value={resumen.prestamosPorCobrar} />
                  <FinancialRow icon="inventory" label="Equipos en bodega" value={resumen.valorBodega} />
                </dl>
              </section>
              <section className={`${styles.panel} ${styles.commitments}`} aria-labelledby="commitments-title">
                <h2 id="commitments-title">Compromisos</h2>
                <dl>
                  <FinancialRow icon="document" label="Gasto de cartera" value={resumen.totalGastosCartera} commitment />
                  <FinancialRow icon="inventory" label="Deuda de equipos" value={resumen.deudaEquipos} commitment />
                  <FinancialRow icon="clock" label="Equipos pendientes" value={resumen.valorPendiente} commitment />
                  <FinancialRow icon="shield" label="Garantías" value={resumen.valorGarantia} commitment />
                  <FinancialRow icon="document" label="IVA POR PAGAR" value={Math.max(0, Number(resumen.ivaEstimadoPorPagar ?? 0))} commitment
                    action={puedeAbonarIva && <button ref={abonoIvaBotonRef} type="button" className={styles.ivaAction}
                      disabled={(!abonoIvaEnviado && (!Number.isFinite(ivaDisponibleParaAbono) || ivaDisponibleParaAbono <= 0)) || guardandoAbonoIva}
                      onClick={abrirAbonoIva}>Abonar a cartera</button>} />
                </dl>
                {Number(resumen.ivaSaldoAFavor ?? 0) > 0 && (
                  <p className={styles.menuStatus}>Saldo a favor de la reserva de IVA {formatoPesos(Number(resumen.ivaSaldoAFavor))} · valor informativo</p>
                )}
                <div className={styles.detailLinks}>
                  <Link href="/dashboard/financiero/abonos/detalle">Detalle de abonos<DashboardIcon name="arrow" className="h-4 w-4" /></Link>
                  <Link href="/dashboard/financiero/cartera/detalle">Detalle de cartera<DashboardIcon name="arrow" className="h-4 w-4" /></Link>
                </div>
              </section>
            </div>

            <section className={`${styles.panel} ${styles.balancesPanel}`} aria-labelledby="finance-balances-title">
              <div className={styles.balancesHeading}><h2 id="finance-balances-title">Saldos por financiera</h2><p>Total <strong>{formatoPesos(totalFinancieras)}</strong></p></div>
              {financierasOrdenadas.length === 0 ? <p className={styles.empty}>No hay financieras registradas para esta vista.</p> : (
                <table className={styles.financeTable}>
                  <thead><tr><th scope="col">Financiera</th><th scope="col">Saldo pendiente</th><th scope="col">Participación</th></tr></thead>
                  <tbody>{financierasOrdenadas.map((item) => <tr key={item.nombre}>
                    <th scope="row">{item.nombre}</th><td data-label="Saldo pendiente">{formatoPesos(item.valor)}</td>
                    <td data-label="Participación"><div className={styles.participation}><div className={styles.barTrack} aria-hidden="true"><div className={styles.barFill} style={{ width: `${item.anchoBarra}%` }} /></div><span>{new Intl.NumberFormat("es-CO", { maximumFractionDigits: 1 }).format(item.participacion)}%</span></div></td>
                  </tr>)}</tbody>
                </table>
              )}
            </section>
          </>}
          {abonoIva && <dialog ref={abonoIvaDialogRef} className={styles.ivaDialog} aria-labelledby="abono-iva-title"
            aria-describedby="abono-iva-description" onCancel={event => { event.preventDefault(); cerrarAbonoIva(); }}>
            <h2 id="abono-iva-title">Abonar a cartera</h2>
            <p id="abono-iva-description" className={styles.menuStatus}>Confirma únicamente un pago ya realizado a la DIAN. Se trasladará este importe del IVA por pagar al gasto de cartera. La caja y el balance se mantienen.</p>
            <p className={styles.menuStatus}>Cobertura {abonoIva.cobertura}{abonoIva.sedeId === null ? " · El importe se distribuye entre las sedes con saldo disponible." : ""}</p>
            <form className={styles.ivaForm} onSubmit={event => void guardarAbonoIva(event)}>
              <label className={styles.ivaLabel}>Valor del abono en pesos
                <input type="number" inputMode="decimal" min="0.01" step="0.01"
                  value={abonoIva.importe} disabled={abonoIvaEnviado || guardandoAbonoIva} required
                  onChange={event => setAbonoIva({ ...abonoIva, importe: event.target.value })} />
              </label>
              <label className={styles.ivaLabel}>Motivo (opcional)
                <input value={abonoIva.motivo} maxLength={250} disabled={abonoIvaEnviado || guardandoAbonoIva}
                  onChange={event => setAbonoIva({ ...abonoIva, motivo: event.target.value })} />
              </label>
              <label className={styles.ivaLabel}>Referencia del soporte (opcional)
                <input value={abonoIva.soporte} maxLength={120} disabled={abonoIvaEnviado || guardandoAbonoIva}
                  onChange={event => setAbonoIva({ ...abonoIva, soporte: event.target.value })} />
              </label>
              {abonoIvaError && <p className={styles.error} role="alert">{abonoIvaError}</p>}
              <div className={styles.ivaDialogActions}>
                <button type="button" className={styles.action} disabled={guardandoAbonoIva} onClick={cerrarAbonoIva}>Cancelar</button>
                <button type="submit" className={`${styles.action} ${styles.redAction}`} disabled={guardandoAbonoIva}>
                  {guardandoAbonoIva ? "Registrando…" : abonoIvaEnviado ? "Reintentar abono" : "Confirmar abono"}
                </button>
              </div>
            </form>
          </dialog>}
        </main>
      </div>
    </div>
  );
}
