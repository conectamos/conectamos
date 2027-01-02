-- El retiro operativo conserva la identidad y la imagen original de la venta.
CREATE TABLE IF NOT EXISTS "IdentidadVenta" (
  "id" INTEGER PRIMARY KEY,
  "idVenta" TEXT NOT NULL UNIQUE,
  "creadoEn" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO "IdentidadVenta" ("id","idVenta")
SELECT id,"idVenta" FROM "Venta" ON CONFLICT ("id") DO NOTHING;

CREATE TABLE IF NOT EXISTS "VentaEliminada" (
  "ventaId" INTEGER PRIMARY KEY REFERENCES "IdentidadVenta"("id") ON DELETE RESTRICT,
  "idVenta" TEXT NOT NULL UNIQUE,
  "copiaVenta" JSONB NOT NULL,
  "copiaRegistros" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "contexto" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "usuarioId" INTEGER NOT NULL,
  "perfilId" INTEGER,
  "autor" TEXT NOT NULL,
  "motivo" VARCHAR(500) NOT NULL CHECK (length(btrim("motivo")) BETWEEN 3 AND 500),
  "solicitudId" TEXT,
  "facturaId" TEXT,
  "notaCreditoId" TEXT,
  "notaCreditoNombre" TEXT,
  "eliminadoEn" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK ("copiaVenta"->>'id' = "ventaId"::text),
  CHECK ("copiaVenta"->>'idVenta' = "idVenta"),
  CHECK (jsonb_typeof("copiaRegistros") = 'array')
);
CREATE INDEX IF NOT EXISTS "VentaEliminada_eliminadoEn_idx" ON "VentaEliminada" ("eliminadoEn");

CREATE OR REPLACE FUNCTION impedirCambioVentaArchivada() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'La identidad y el archivo de una venta son inmutables.';
END;
$$;
DROP TRIGGER IF EXISTS identidad_venta_inmutable ON "IdentidadVenta";
CREATE TRIGGER identidad_venta_inmutable BEFORE UPDATE OR DELETE ON "IdentidadVenta"
FOR EACH ROW EXECUTE FUNCTION impedirCambioVentaArchivada();
DROP TRIGGER IF EXISTS venta_eliminada_inmutable ON "VentaEliminada";
CREATE TRIGGER venta_eliminada_inmutable BEFORE UPDATE OR DELETE ON "VentaEliminada"
FOR EACH ROW EXECUTE FUNCTION impedirCambioVentaArchivada();

CREATE OR REPLACE FUNCTION registrarIdentidadVenta() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "IdentidadVenta" WHERE id = NEW.id OR "idVenta" = NEW."idVenta") THEN
    RAISE EXCEPTION 'La identidad de esta venta ya fue utilizada.';
  END IF;
  INSERT INTO "IdentidadVenta" (id,"idVenta") VALUES (NEW.id,NEW."idVenta");
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS identidad_nueva_venta ON "Venta";
CREATE TRIGGER identidad_nueva_venta AFTER INSERT ON "Venta"
FOR EACH ROW EXECUTE FUNCTION registrarIdentidadVenta();

CREATE OR REPLACE FUNCTION protegerRetiroVenta() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.id <> OLD.id OR NEW."idVenta" <> OLD."idVenta" THEN
      RAISE EXCEPTION 'La identidad de la venta se conserva.';
    END IF;
    RETURN NEW;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "VentaEliminada"
       WHERE "ventaId" = OLD.id AND "copiaVenta" = to_jsonb(OLD)) THEN
    RAISE EXCEPTION 'Conserve el archivo exacto antes de retirar una venta fiscal.';
  END IF;
  RETURN OLD;
END;
$$;
DROP TRIGGER IF EXISTS proteger_retiro_venta ON "Venta";
CREATE TRIGGER proteger_retiro_venta BEFORE UPDATE OR DELETE ON "Venta"
FOR EACH ROW EXECUTE FUNCTION protegerRetiroVenta();

CREATE OR REPLACE FUNCTION validarArchivoVenta() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE original JSONB;
BEGIN
  SELECT to_jsonb(v) INTO original FROM "Venta" v WHERE id = NEW."ventaId" FOR UPDATE;
  IF original IS NULL OR NEW."copiaVenta" IS DISTINCT FROM original THEN
    RAISE EXCEPTION 'El archivo debe coincidir con la venta activa original.';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS validar_archivo_venta ON "VentaEliminada";
CREATE TRIGGER validar_archivo_venta BEFORE INSERT ON "VentaEliminada"
FOR EACH ROW EXECUTE FUNCTION validarArchivoVenta();

DO $$
DECLARE fk RECORD;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE contype = 'f' AND confrelid = '"Venta"'::regclass
    AND conrelid <> '"VentaFiscal"'::regclass) THEN
    RAISE EXCEPTION 'Se encontró otra relación a Venta. Revisar la migración sin cascadas.';
  END IF;
  FOR fk IN SELECT conname FROM pg_constraint WHERE contype = 'f'
    AND conrelid = '"VentaFiscal"'::regclass AND confrelid = '"Venta"'::regclass LOOP
    EXECUTE format('ALTER TABLE "VentaFiscal" DROP CONSTRAINT %I', fk.conname);
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'VentaFiscal_identidadVenta_fkey'
    AND conrelid = '"VentaFiscal"'::regclass) THEN
    ALTER TABLE "VentaFiscal" ADD CONSTRAINT "VentaFiscal_identidadVenta_fkey"
      FOREIGN KEY ("ventaId") REFERENCES "IdentidadVenta"("id") ON DELETE RESTRICT;
  END IF;
END $$;
