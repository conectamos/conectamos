-- Solo estructuras nuevas. Aplicar después de las tablas de IVA.
BEGIN;
CREATE TABLE IF NOT EXISTS "SiigoEventoFiscal" (
  "id" bigserial PRIMARY KEY,
  "clave" varchar(30) NOT NULL,
  "autor" text NOT NULL,
  "accion" text NOT NULL,
  "detalle" jsonb NOT NULL,
  "creadoEn" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "SiigoEventoFiscal_clave" ON "SiigoEventoFiscal" ("clave", "id");
CREATE UNIQUE INDEX IF NOT EXISTS "SiigoEventoFiscal_confirmado"
  ON "SiigoEventoFiscal" ("clave") WHERE "accion" = 'CONFIRMADO';
CREATE UNIQUE INDEX IF NOT EXISTS "SiigoEventoFiscal_documento"
  ON "SiigoEventoFiscal" (("detalle"->>'id')) WHERE "accion" = 'CONFIRMADO';
CREATE TABLE IF NOT EXISTS "SiigoLoteFiscal" (
  "loteId" int PRIMARY KEY REFERENCES "FacturaInventarioStand" ("id") ON DELETE RESTRICT,
  "detalle" jsonb NOT NULL,
  "autor" text NOT NULL,
  "creadoEn" timestamptz NOT NULL DEFAULT now()
);
-- Solo documentos aceptados y conciliados. La fecha es la del documento
-- (no la de la venta o la consulta). Una NC total resta su propia magnitud.
CREATE TABLE IF NOT EXISTS "IvaFacturado" (
  "documentoId" text PRIMARY KEY CHECK (btrim("documentoId") <> ''),
  "tipo" text NOT NULL CHECK ("tipo" IN ('FV','NC')),
  "fecha" date NOT NULL,
  "sedeId" integer NOT NULL REFERENCES "Sede" ("id") ON DELETE RESTRICT,
  "ventaId" integer REFERENCES "VentaFiscal" ("ventaId") ON DELETE RESTRICT,
  "loteId" integer REFERENCES "SiigoLoteFiscal" ("loteId") ON DELETE RESTRICT,
  "iva" numeric(16,2) NOT NULL CHECK ("iva" >= 0 AND "iva" <> 'NaN'::numeric),
  "autor" text NOT NULL,
  "creadoEn" timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls("ventaId","loteId") = 1),
  UNIQUE ("ventaId","tipo"),
  UNIQUE ("loteId","tipo")
);
CREATE INDEX IF NOT EXISTS "IvaFacturado_fecha_sede" ON "IvaFacturado" ("fecha","sedeId");
CREATE OR REPLACE TRIGGER "IvaFacturado_inmutable"
  BEFORE UPDATE OR DELETE ON "IvaFacturado"
  FOR EACH ROW EXECUTE FUNCTION "impedirCambioFiscal"();
CREATE OR REPLACE TRIGGER "SiigoEventoFiscal_inmutable"
  BEFORE UPDATE OR DELETE ON "SiigoEventoFiscal"
  FOR EACH ROW EXECUTE FUNCTION "impedirCambioFiscal"();
CREATE OR REPLACE TRIGGER "SiigoLoteFiscal_inmutable"
  BEFORE UPDATE OR DELETE ON "SiigoLoteFiscal"
  FOR EACH ROW EXECUTE FUNCTION "impedirCambioFiscal"();
COMMIT;
