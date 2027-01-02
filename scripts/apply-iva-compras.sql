-- Requiere las tablas de inventario y Bodega iPhone.
-- No se infiere IVA, costo ni fecha de adquisición de los registros existentes.
BEGIN;
CREATE TABLE IF NOT EXISTS "IvaCompra" (
  id SERIAL PRIMARY KEY,
  origen TEXT NOT NULL CHECK (origen IN ('PRINCIPAL','SEDE','IPHONE')),
  "origenId" INTEGER NOT NULL,
  imei TEXT NOT NULL CHECK (imei ~ '^[0-9]{15}$'),
  "sedeId" INTEGER REFERENCES "Sede"(id),
  "fechaAdquisicion" DATE NOT NULL,
  tratamiento TEXT NOT NULL CHECK (tratamiento IN ('GRAVADA','EXCLUIDA','EXENTA','NO_SUJETA')),
  proveedor TEXT NOT NULL CHECK (length(trim(proveedor)) > 0),
  soporte TEXT NOT NULL CHECK (length(trim(soporte)) BETWEEN 1 AND 120),
  base NUMERIC(14,2) NOT NULL CHECK (base > 0),
  "ivaProveedor" NUMERIC(14,2) NOT NULL CHECK ("ivaProveedor" >= 0),
  "ivaDescontable" NUMERIC(14,2) NOT NULL CHECK ("ivaDescontable" BETWEEN 0 AND "ivaProveedor"),
  total NUMERIC(14,2) GENERATED ALWAYS AS (base + "ivaProveedor") STORED,
  "costoContable" NUMERIC(14,2) GENERATED ALWAYS AS (base + "ivaProveedor" - "ivaDescontable") STORED,
  "usuarioId" INTEGER NOT NULL,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (origen, "origenId"),
  CHECK ("fechaAdquisicion" <= ("createdAt" AT TIME ZONE 'America/Bogota')::date),
  CHECK ((origen = 'SEDE') = ("sedeId" IS NOT NULL)),
  CHECK ((tratamiento = 'GRAVADA') = ("ivaProveedor" > 0))
);
CREATE INDEX IF NOT EXISTS "IvaCompra_fecha_sede" ON "IvaCompra" ("fechaAdquisicion", "sedeId");
-- Una baja de existencias no permite volver a descontar el mismo soporte.
CREATE UNIQUE INDEX IF NOT EXISTS "IvaCompra_soporte_imei"
  ON "IvaCompra" (imei, lower(trim(proveedor)), lower(trim(soporte)));

-- El enlace pertenece a la adquisición, incluso después de un traslado o una baja.
ALTER TABLE "InventarioPrincipal" ADD COLUMN IF NOT EXISTS "ivaCompraId" INTEGER REFERENCES "IvaCompra"(id);
ALTER TABLE "InventarioSede" ADD COLUMN IF NOT EXISTS "ivaCompraId" INTEGER REFERENCES "IvaCompra"(id);
ALTER TABLE "BodegaIphoneEquipo" ADD COLUMN IF NOT EXISTS "ivaCompraId" INTEGER REFERENCES "IvaCompra"(id);

CREATE OR REPLACE FUNCTION proteger_compra_iva() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'IvaCompra' THEN
    RAISE EXCEPTION 'Una adquisición registrada no se puede sobrescribir ni borrar.';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.costo IS DISTINCT FROM OLD.costo THEN
    RAISE EXCEPTION 'Los costos históricos de los equipos se conservan.';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD."ivaCompraId" IS NOT NULL AND
      NEW."ivaCompraId" IS DISTINCT FROM OLD."ivaCompraId" THEN
    RAISE EXCEPTION 'La adquisición de un equipo no se puede reemplazar.';
  END IF;
  IF NEW."ivaCompraId" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM "IvaCompra" c WHERE c.id = NEW."ivaCompraId"
      AND c.imei = NEW.imei AND c.total = NEW.costo::numeric
  ) THEN
    RAISE EXCEPTION 'El IMEI y el costo deben coincidir con la adquisición.';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE TRIGGER iva_compra_inmutable BEFORE UPDATE OR DELETE ON "IvaCompra"
  FOR EACH ROW EXECUTE FUNCTION proteger_compra_iva();
CREATE OR REPLACE TRIGGER iva_compra_principal BEFORE INSERT OR UPDATE OF "ivaCompraId", imei, costo ON "InventarioPrincipal"
  FOR EACH ROW EXECUTE FUNCTION proteger_compra_iva();
CREATE OR REPLACE TRIGGER iva_compra_sede BEFORE INSERT OR UPDATE OF "ivaCompraId", imei, costo ON "InventarioSede"
  FOR EACH ROW EXECUTE FUNCTION proteger_compra_iva();
CREATE OR REPLACE TRIGGER iva_compra_iphone BEFORE INSERT OR UPDATE OF "ivaCompraId", imei, costo ON "BodegaIphoneEquipo"
  FOR EACH ROW EXECUTE FUNCTION proteger_compra_iva();
COMMIT;
