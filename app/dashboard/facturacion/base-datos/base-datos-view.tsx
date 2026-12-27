import Image from "next/image";
import Link from "next/link";
import DashboardIcon from "@/app/dashboard/_components/dashboard-icon";
import styles from "./base-datos.module.css";

type BaseDatosViewProps = {
  brandName: string;
  logoSrc: string;
  logoWidth: number;
  logoHeight: number;
  period: string;
  periodLabel: string;
  sedes: Array<{ id: number; nombre: string }>;
  sedeFiltro: string;
  sedeLabel: string | undefined;
  sedeInvalida: boolean;
  exportHref: string | null;
  fields: string[];
};

export default function BaseDatosView({
  brandName,
  logoSrc,
  logoWidth,
  logoHeight,
  period,
  periodLabel,
  sedes,
  sedeFiltro,
  sedeLabel,
  sedeInvalida,
  exportHref,
  fields,
}: BaseDatosViewProps) {
  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <div className={styles.headerInner}>
          <Image
            src={logoSrc}
            alt=""
            width={logoWidth}
            height={logoHeight}
            unoptimized
            className={styles.logo}
          />
          <span className={styles.brandName}>{brandName}</span>
        </div>
      </header>

      <main className={styles.main}>
        <div className={styles.navigation}>
          <nav aria-label="Ruta de navegación" className={styles.breadcrumb}>
            <ol>
              <li>Facturación</li>
              <li aria-hidden="true">/</li>
              <li aria-current="page">Base de datos</li>
            </ol>
          </nav>
          <Link href="/dashboard" className={styles.backLink}>
            <DashboardIcon name="arrow" className={styles.backIcon} />
            Volver
          </Link>
        </div>

        <div className={styles.heading}>
          <h1>Base de datos</h1>
          <p>Registros convertidos en venta.</p>
        </div>

        <section className={styles.filterCard} aria-label="Filtros de consulta">
          <form id="base-datos-filtros" method="get" className={styles.filterForm}>
            <label htmlFor="base-datos-periodo" className={styles.field}>
              <span>Mes comercial</span>
              <input
                id="base-datos-periodo"
                type="month"
                name="period"
                defaultValue={period}
                required
                className={styles.control}
              />
            </label>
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

          {sedeInvalida && (
            <p id="base-datos-sede-error" role="alert" className={styles.error}>
              La sede indicada no es válida. Selecciona una sede disponible o Todas las sedes y pulsa Consultar para continuar.
            </p>
          )}
        </section>

        <section className={styles.exportCard} aria-label="Descarga del Excel">
          <div className={styles.exportBar}>
            <dl className={styles.appliedFilters}>
              <div className={styles.appliedItem}>
                <dt>Periodo aplicado</dt>
                <dd>{periodLabel}</dd>
              </div>
              <div className={styles.appliedItem}>
                <dt>Sede aplicada</dt>
                <dd>{sedeInvalida ? "Sede no válida" : sedeLabel ?? "Todas las sedes"}</dd>
              </div>
            </dl>
            {!sedeInvalida && exportHref ? (
              <a href={exportHref} className={styles.primaryButton}>
                Descargar Excel
              </a>
            ) : (
              <button type="button" disabled className={styles.primaryButton}>
                Descargar Excel
              </button>
            )}
          </div>

          <details className={styles.fields}>
            <summary className={styles.summary}>
              <span>Campos incluidos en el Excel</span>
              <DashboardIcon name="chevron" className={styles.chevron} />
            </summary>
            <ol className={styles.fieldsList}>
              {fields.map((field, index) => (
                <li key={index}>{field}</li>
              ))}
            </ol>
          </details>
        </section>
      </main>
    </div>
  );
}
