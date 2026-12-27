import Image from "next/image";
import Link from "next/link";
import DashboardIcon from "@/app/dashboard/_components/dashboard-icon";
import BaseDatosFilters from "./base-datos-filters";
import styles from "./base-datos.module.css";

type BaseDatosViewProps = {
  brandName: string;
  logoSrc: string;
  logoWidth: number;
  logoHeight: number;
  tipo: "mes" | "dia" | "rango";
  period: string;
  fecha: string;
  desde: string;
  hasta: string;
  periodLabel: string;
  periodError?: string;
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
  tipo,
  period,
  fecha,
  desde,
  hasta,
  periodLabel,
  periodError,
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

        <BaseDatosFilters
          tipo={tipo}
          period={period}
          fecha={fecha}
          desde={desde}
          hasta={hasta}
          periodError={periodError}
          sedes={sedes}
          sedeFiltro={sedeFiltro}
          sedeInvalida={sedeInvalida}
        />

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
