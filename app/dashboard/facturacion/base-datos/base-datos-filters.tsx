"use client";

import { useState } from "react";
import styles from "./base-datos.module.css";

type TipoPeriodo = "mes" | "dia" | "rango";

type BaseDatosFiltersProps = {
  tipo: TipoPeriodo;
  period: string;
  fecha: string;
  desde: string;
  hasta: string;
  periodError?: string;
  sedes: Array<{ id: number; nombre: string }>;
  sedeFiltro: string;
  sedeInvalida: boolean;
};

export default function BaseDatosFilters({
  tipo,
  period,
  fecha,
  desde,
  hasta,
  periodError,
  sedes,
  sedeFiltro,
  sedeInvalida,
}: BaseDatosFiltersProps) {
  const [tipoConsulta, setTipoConsulta] = useState(tipo);
  const [mesConsulta, setMesConsulta] = useState(period);
  const [diaConsulta, setDiaConsulta] = useState(fecha);
  const [fechaInicial, setFechaInicial] = useState(desde);
  const [fechaFinal, setFechaFinal] = useState(hasta);
  const periodoInvalido = Boolean(periodError);
  const descripcionError = periodoInvalido ? "base-datos-periodo-error" : undefined;

  return (
    <section className={styles.filterCard} aria-label="Filtros de consulta">
      <form id="base-datos-filtros" method="get" className={styles.filterForm}>
        <label htmlFor="base-datos-tipo" className={styles.field}>
          <span>Período</span>
          <select
            id="base-datos-tipo"
            name="tipo"
            value={tipoConsulta}
            onChange={(event) => setTipoConsulta(event.target.value as TipoPeriodo)}
            className={styles.control}
          >
            <option value="mes">Mes</option>
            <option value="dia">Día</option>
            <option value="rango">Rango de fechas</option>
          </select>
        </label>

        <div className={tipoConsulta === "rango" ? styles.rangeFields : styles.dateFields}>
          {tipoConsulta === "mes" && (
            <label htmlFor="base-datos-periodo" className={styles.field}>
              <span>Mes comercial</span>
              <input
                id="base-datos-periodo"
                type="month"
                name="period"
                value={mesConsulta}
                onChange={(event) => setMesConsulta(event.target.value)}
                required
                aria-invalid={periodoInvalido || undefined}
                aria-describedby={descripcionError}
                className={styles.control}
              />
            </label>
          )}
          {tipoConsulta === "dia" && (
            <label htmlFor="base-datos-fecha" className={styles.field}>
              <span>Fecha</span>
              <input
                id="base-datos-fecha"
                type="date"
                name="fecha"
                value={diaConsulta}
                onChange={(event) => setDiaConsulta(event.target.value)}
                required
                aria-invalid={periodoInvalido || undefined}
                aria-describedby={descripcionError}
                className={styles.control}
              />
            </label>
          )}
          {tipoConsulta === "rango" && (
            <>
              <label htmlFor="base-datos-desde" className={styles.field}>
                <span>Fecha inicial</span>
                <input
                  id="base-datos-desde"
                  type="date"
                  name="desde"
                  value={fechaInicial}
                  onChange={(event) => setFechaInicial(event.target.value)}
                  required
                  aria-invalid={periodoInvalido || undefined}
                  aria-describedby={descripcionError}
                  className={styles.control}
                />
              </label>
              <label htmlFor="base-datos-hasta" className={styles.field}>
                <span>Fecha final</span>
                <input
                  id="base-datos-hasta"
                  type="date"
                  name="hasta"
                  value={fechaFinal}
                  onChange={(event) => setFechaFinal(event.target.value)}
                  min={fechaInicial || undefined}
                  required
                  aria-invalid={periodoInvalido || undefined}
                  aria-describedby={descripcionError}
                  className={styles.control}
                />
              </label>
            </>
          )}
        </div>

        <label htmlFor="base-datos-sede" className={styles.field}>
          <span>Sede</span>
          <select
            id="base-datos-sede"
            name="sedeId"
            defaultValue={sedeFiltro}
            required
            aria-invalid={sedeInvalida || undefined}
            aria-describedby={sedeInvalida ? "base-datos-sede-error" : undefined}
            className={styles.control}
          >
            {sedeInvalida && <option value="" disabled>Seleccionar sede</option>}
            <option value="TODAS">Todas las sedes</option>
            {sedes.map((sede) => (
              <option key={sede.id} value={String(sede.id)}>
                {sede.nombre}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" className={styles.primaryButton}>
          Consultar
        </button>
      </form>

      {periodError && (
        <p id="base-datos-periodo-error" role="alert" className={styles.error}>
          {periodError} Corrige el período y pulsa Consultar.
        </p>
      )}
      {sedeInvalida && (
        <p id="base-datos-sede-error" role="alert" className={styles.error}>
          La sede indicada no es válida. Selecciona una sede disponible o Todas las sedes y pulsa Consultar para continuar.
        </p>
      )}
    </section>
  );
}
