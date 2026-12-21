BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

CREATE TABLE IF NOT EXISTS "BodegaIphoneEquipo" (
  "id" SERIAL PRIMARY KEY,
  "imei" TEXT NOT NULL UNIQUE CHECK ("imei" ~ '^[0-9]{15}$'),
  "referencia" VARCHAR(160) NOT NULL,
  "capacidad" VARCHAR(40) NOT NULL,
  "condicion" TEXT NOT NULL CONSTRAINT "BodegaIphoneEquipo_condiciones_validas"
    CHECK ("condicion" IN ('NUEVO', 'USADO', 'CPO', 'ACTIVO', 'REACONDICIONADO EN CAJA')),
  "bateria" SMALLINT CHECK ("bateria" BETWEEN 0 AND 100),
  "color" VARCHAR(80) NOT NULL,
  "costo" NUMERIC(12, 2) NOT NULL CHECK ("costo" >= 0),
  "fechaIngreso" DATE NOT NULL,
  "observaciones" VARCHAR(1000),
  "creadoPorId" INTEGER NOT NULL,
  "creadoPor" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ("bateria" IS NOT NULL OR "condicion" = 'NUEVO')
);

CREATE TABLE IF NOT EXISTS "BodegaIphoneObligacion" (
  "equipoId" INTEGER PRIMARY KEY REFERENCES "BodegaIphoneEquipo" ("id"),
  "proveedor" TEXT NOT NULL DEFAULT 'IPHONE ANGIE' CHECK ("proveedor" = 'IPHONE ANGIE'),
  "valor" NUMERIC(12, 2) NOT NULL CHECK ("valor" > 0),
  "fecha" DATE NOT NULL,
  "vencimiento" DATE NOT NULL CHECK ("vencimiento" >= "fecha")
);

CREATE TABLE IF NOT EXISTS "BodegaIphonePago" (
  "id" SERIAL PRIMARY KEY,
  "equipoId" INTEGER NOT NULL REFERENCES "BodegaIphoneObligacion" ("equipoId"),
  "valor" NUMERIC(12, 2) NOT NULL CHECK ("valor" > 0),
  "fecha" DATE NOT NULL,
  "referencia" VARCHAR(160) NOT NULL,
  "observaciones" VARCHAR(1000) NOT NULL CHECK (length(btrim("observaciones")) > 0),
  "usuarioId" INTEGER NOT NULL,
  "usuario" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "BodegaIphonePago_equipo_idx" ON "BodegaIphonePago" ("equipoId");

CREATE TABLE IF NOT EXISTS "BodegaIphoneTraslado" (
  "id" SERIAL PRIMARY KEY,
  "equipoId" INTEGER NOT NULL REFERENCES "BodegaIphoneEquipo" ("id"),
  "prestamoId" INTEGER NOT NULL UNIQUE REFERENCES "PrestamoSede" ("id"),
  "inventarioSedeId" INTEGER REFERENCES "InventarioSede" ("id"),
  "estado" TEXT NOT NULL CHECK ("estado" IN ('PENDIENTE', 'RECIBIDO', 'CANCELADO', 'DEVUELTO')),
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (("inventarioSedeId" IS NULL) = ("estado" IN ('PENDIENTE', 'CANCELADO')))
);
CREATE UNIQUE INDEX IF NOT EXISTS "BodegaIphoneTraslado_activo_idx"
  ON "BodegaIphoneTraslado" ("equipoId") WHERE "estado" IN ('PENDIENTE', 'RECIBIDO');
CREATE INDEX IF NOT EXISTS "BodegaIphoneTraslado_equipo_idx"
  ON "BodegaIphoneTraslado" ("equipoId", "id" DESC);
CREATE INDEX IF NOT EXISTS "BodegaIphoneTraslado_inventario_idx"
  ON "BodegaIphoneTraslado" ("inventarioSedeId");

ALTER TABLE "InventarioSede"
  ADD COLUMN IF NOT EXISTS "capacidadIphone" VARCHAR(40),
  ADD COLUMN IF NOT EXISTS "condicionIphone" TEXT,
  ADD COLUMN IF NOT EXISTS "bateriaIphone" SMALLINT;

CREATE TABLE IF NOT EXISTS "BodegaIphoneEvento" (
  "id" SERIAL PRIMARY KEY,
  "equipoId" INTEGER NOT NULL REFERENCES "BodegaIphoneEquipo" ("id"),
  "tipo" TEXT NOT NULL,
  "detalle" JSONB NOT NULL,
  "usuarioId" INTEGER NOT NULL,
  "usuario" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "BodegaIphoneEvento_equipo_idx" ON "BodegaIphoneEvento" ("equipoId", "id");

CREATE TABLE IF NOT EXISTS "BodegaIphoneSolicitud" (
  "usuarioId" INTEGER NOT NULL,
  "accion" TEXT NOT NULL,
  "clave" VARCHAR(160) NOT NULL,
  "solicitud" JSONB NOT NULL,
  "resultado" JSONB,
  PRIMARY KEY ("usuarioId", "accion", "clave")
);

-- Solo reserva los IMEI de esta bodega. Los historiales legados entre sedes
-- siguen usando sus propias filas. Todos los escritores serializan la reserva.
CREATE OR REPLACE FUNCTION conectamos_iphone_reservar_imei() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('inventario-imei:' || NEW."imei", 0));
  IF EXISTS (SELECT 1 FROM "InventarioPrincipal" WHERE btrim("imei") = NEW."imei")
    OR EXISTS (SELECT 1 FROM "InventarioSede" WHERE btrim("imei") = NEW."imei")
    OR EXISTS (SELECT 1 FROM "Inventario" WHERE btrim("imei") = NEW."imei") THEN
    RAISE EXCEPTION 'El IMEI % ya está registrado en CONECTAMOS.', NEW."imei" USING ERRCODE = '23505';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION conectamos_iphone_validar_inventario() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  imei_limpio TEXT := btrim(NEW."imei");
  equipo_id INTEGER;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW."imei" IS NOT DISTINCT FROM OLD."imei" THEN
      IF TG_TABLE_NAME <> 'InventarioSede' THEN RETURN NEW; END IF;
      IF NEW."sedeId" IS NOT DISTINCT FROM OLD."sedeId" THEN RETURN NEW; END IF;
    END IF;
    IF EXISTS (SELECT 1 FROM "BodegaIphoneEquipo" WHERE "imei" = btrim(OLD."imei")) THEN
      RAISE EXCEPTION 'El IMEI y la sede de un iPhone gestionado se cambian desde su flujo de traslado.' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF imei_limpio !~ '^[0-9]{15}$' THEN RETURN NEW; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('inventario-imei:' || imei_limpio, 0));
  SELECT "id" INTO equipo_id FROM "BodegaIphoneEquipo" WHERE "imei" = imei_limpio;
  IF equipo_id IS NULL THEN RETURN NEW; END IF;
  IF TG_TABLE_NAME = 'InventarioSede' AND TG_OP = 'INSERT' THEN
    IF NEW."origen" = 'BODEGA_IPHONE' AND NEW."imei" = imei_limpio
      AND NEW."deboA" = 'IPHONE ANGIE' AND NEW."estadoFinanciero" = 'DEUDA'
      AND EXISTS (
        SELECT 1 FROM "BodegaIphoneTraslado" t JOIN "PrestamoSede" p ON p."id" = t."prestamoId"
        WHERE t."equipoId" = equipo_id AND t."estado" = 'PENDIENTE'
          AND p."estado" = 'PENDIENTE' AND p."sedeDestinoId" = NEW."sedeId"
      )
      AND NOT EXISTS (
        SELECT 1 FROM "InventarioSede" WHERE "imei" = imei_limpio AND "sedeId" = NEW."sedeId"
      ) THEN RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'El IMEI % pertenece a Bodega iPhone.', imei_limpio USING ERRCODE = '23505';
END;
$$;

DROP TRIGGER IF EXISTS bodega_iphone_reservar_imei ON "BodegaIphoneEquipo";
CREATE TRIGGER bodega_iphone_reservar_imei BEFORE INSERT ON "BodegaIphoneEquipo"
  FOR EACH ROW EXECUTE FUNCTION conectamos_iphone_reservar_imei();
DROP TRIGGER IF EXISTS bodega_iphone_imei_principal ON "InventarioPrincipal";
CREATE TRIGGER bodega_iphone_imei_principal BEFORE INSERT OR UPDATE OF "imei" ON "InventarioPrincipal"
  FOR EACH ROW EXECUTE FUNCTION conectamos_iphone_validar_inventario();
DROP TRIGGER IF EXISTS bodega_iphone_imei_legacy ON "Inventario";
CREATE TRIGGER bodega_iphone_imei_legacy BEFORE INSERT OR UPDATE OF "imei" ON "Inventario"
  FOR EACH ROW EXECUTE FUNCTION conectamos_iphone_validar_inventario();
DROP TRIGGER IF EXISTS bodega_iphone_imei_sede ON "InventarioSede";
CREATE TRIGGER bodega_iphone_imei_sede BEFORE INSERT OR UPDATE OF "imei", "sedeId" ON "InventarioSede"
  FOR EACH ROW EXECUTE FUNCTION conectamos_iphone_validar_inventario();

CREATE OR REPLACE FUNCTION conectamos_iphone_limitar_pago() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  deuda NUMERIC;
  fecha_deuda DATE;
  pagado NUMERIC;
BEGIN
  SELECT "valor", "fecha" INTO deuda, fecha_deuda FROM "BodegaIphoneObligacion"
    WHERE "equipoId" = NEW."equipoId" FOR UPDATE;
  SELECT COALESCE(sum("valor"), 0) INTO pagado FROM "BodegaIphonePago" WHERE "equipoId" = NEW."equipoId";
  IF NEW."valor" + pagado > deuda OR NEW."fecha" < fecha_deuda THEN
    RAISE EXCEPTION 'El pago debe estar dentro del saldo y la fecha de la obligación.' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS bodega_iphone_limitar_pago ON "BodegaIphonePago";
CREATE TRIGGER bodega_iphone_limitar_pago BEFORE INSERT ON "BodegaIphonePago"
  FOR EACH ROW EXECUTE FUNCTION conectamos_iphone_limitar_pago();

CREATE OR REPLACE FUNCTION conectamos_iphone_historial_inmutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'BodegaIphoneEquipo' AND TG_OP = 'UPDATE' THEN
    IF NEW."imei" = OLD."imei" THEN RETURN NEW; END IF;
  END IF;
  RAISE EXCEPTION 'El historial de Bodega iPhone se conserva.' USING ERRCODE = '23514';
END;
$$;
DROP TRIGGER IF EXISTS bodega_iphone_equipo_inmutable ON "BodegaIphoneEquipo";
CREATE TRIGGER bodega_iphone_equipo_inmutable BEFORE DELETE OR UPDATE OF "imei" ON "BodegaIphoneEquipo"
  FOR EACH ROW EXECUTE FUNCTION conectamos_iphone_historial_inmutable();
DROP TRIGGER IF EXISTS bodega_iphone_obligacion_inmutable ON "BodegaIphoneObligacion";
CREATE TRIGGER bodega_iphone_obligacion_inmutable BEFORE UPDATE OR DELETE ON "BodegaIphoneObligacion"
  FOR EACH ROW EXECUTE FUNCTION conectamos_iphone_historial_inmutable();
DROP TRIGGER IF EXISTS bodega_iphone_pago_inmutable ON "BodegaIphonePago";
CREATE TRIGGER bodega_iphone_pago_inmutable BEFORE UPDATE OR DELETE ON "BodegaIphonePago"
  FOR EACH ROW EXECUTE FUNCTION conectamos_iphone_historial_inmutable();
DROP TRIGGER IF EXISTS bodega_iphone_evento_inmutable ON "BodegaIphoneEvento";
CREATE TRIGGER bodega_iphone_evento_inmutable BEFORE UPDATE OR DELETE ON "BodegaIphoneEvento"
  FOR EACH ROW EXECUTE FUNCTION conectamos_iphone_historial_inmutable();

-- La venta usa su flujo habitual y el evento conserva al responsable incluso
-- si la venta se revierte por la operación existente.
CREATE OR REPLACE FUNCTION conectamos_iphone_registrar_venta() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."inventarioSedeId" IS NULL THEN RETURN NEW; END IF;
  INSERT INTO "BodegaIphoneEvento" ("equipoId", "tipo", "usuarioId", "usuario", "detalle")
  SELECT t."equipoId", 'VENTA', NEW."usuarioId", COALESCE(u."nombre", 'Usuario ' || NEW."usuarioId"),
    jsonb_build_object('venta', NEW."idVenta", 'sedeId', NEW."sedeId", 'sede', s."nombre")
  FROM "BodegaIphoneTraslado" t
  JOIN "BodegaIphoneEquipo" e ON e."id" = t."equipoId" AND e."imei" = NEW."serial"
  LEFT JOIN "Usuario" u ON u."id" = NEW."usuarioId"
  LEFT JOIN "Sede" s ON s."id" = NEW."sedeId"
  WHERE t."inventarioSedeId" = NEW."inventarioSedeId" AND t."estado" = 'RECIBIDO';
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS bodega_iphone_registrar_venta ON "Venta";
CREATE TRIGGER bodega_iphone_registrar_venta AFTER INSERT ON "Venta"
  FOR EACH ROW EXECUTE FUNCTION conectamos_iphone_registrar_venta();

COMMIT;
