-- Esquema aditivo. Este archivo no modifica las operaciones ni inserta reglas iniciales.
BEGIN;
CREATE TABLE IF NOT EXISTS "ReglaIva" (
  "id" serial PRIMARY KEY,
  "categoria" text NOT NULL CHECK ("categoria" IN ('TELEFONIA','ELECTRODOMESTICO','SERVICIO')),
  "desde" date NOT NULL CHECK ("desde" >= DATE '2027-01-01'),
  "tratamiento" text NOT NULL CHECK ("tratamiento" IN ('GRAVADO','EXCLUIDO','EXENTO')),
  "porcentaje" numeric(5,2) NOT NULL CHECK ("porcentaje" BETWEEN 0 AND 100),
  "impuestoSiigoId" integer CHECK ("impuestoSiigoId" > 0),
  "codigoSiigo" varchar(80) NOT NULL CHECK (btrim("codigoSiigo") <> ''),
  "motivo" varchar(500) NOT NULL CHECK (btrim("motivo") <> ''),
  "autor" text NOT NULL, "creadoEn" timestamptz NOT NULL DEFAULT now(),
  UNIQUE ("categoria","desde"),
  CHECK (("tratamiento" = 'GRAVADO') = ("porcentaje" > 0)),
  CHECK (("tratamiento" = 'EXCLUIDO') = ("impuestoSiigoId" IS NULL))
);
CREATE TABLE IF NOT EXISTS "VentaFiscal" (
  "ventaId" integer PRIMARY KEY REFERENCES "Venta"("id") ON DELETE RESTRICT,
  "registroId" integer UNIQUE NOT NULL REFERENCES "RegistroVendedorVenta"("id") ON DELETE RESTRICT,
  "sedeId" integer NOT NULL REFERENCES "Sede"("id") ON DELETE RESTRICT,
  "fecha" date NOT NULL,
  "total" numeric(16,2) NOT NULL CHECK ("total" > 0),
  "neto" numeric(16,2) NOT NULL CHECK ("neto" >= 0),
  "iva" numeric(16,2) NOT NULL CHECK ("iva" >= 0),
  "utilidad" numeric(16,2) NOT NULL,
  "detalle" jsonb NOT NULL,
  "autor" text NOT NULL,
  "creadoEn" timestamptz NOT NULL DEFAULT now(),
  CHECK ("total" = "neto" + "iva"),
  CHECK (jsonb_typeof("detalle"->'lineas') = 'array' AND jsonb_array_length("detalle"->'lineas') > 0)
);
CREATE INDEX IF NOT EXISTS "VentaFiscal_fecha_sede" ON "VentaFiscal" ("fecha","sedeId");
CREATE TABLE IF NOT EXISTS "ReversionFiscal" (
  "ventaId" integer PRIMARY KEY REFERENCES "VentaFiscal"("ventaId") ON DELETE RESTRICT,
  "fecha" date NOT NULL, "autor" text NOT NULL, "motivo" text NOT NULL,
  "creadoEn" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "ReversionFiscal_fecha" ON "ReversionFiscal" ("fecha");
CREATE OR REPLACE FUNCTION "impedirCambioFiscal"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'El registro fiscal es inmutable. Registre un ajuste separado.';
END;
$$;
DO $$
DECLARE tabla text;
BEGIN
  FOREACH tabla IN ARRAY ARRAY['ReglaIva','VentaFiscal','ReversionFiscal']
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'inmutable_' || tabla AND tgrelid = quote_ident(tabla)::regclass) THEN
      EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION "impedirCambioFiscal"()', 'inmutable_' || tabla, tabla);
    END IF;
  END LOOP;
END;
$$;
COMMIT;
