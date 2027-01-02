-- Ejecutar dentro de la transacción del instalador, después de las tablas de IVA.
-- Un pago ya realizado se reclasifica en cartera. No se toca la caja ni el histórico.
CREATE TABLE IF NOT EXISTS "IvaPago" (
  id serial PRIMARY KEY,
  "requestId" uuid NOT NULL UNIQUE,
  "usuarioId" integer NOT NULL CHECK ("usuarioId" > 0),
  "sedeId" integer REFERENCES "Sede"(id) ON DELETE RESTRICT,
  importe numeric(14,2) NOT NULL CHECK (importe > 0 AND importe <> 'NaN'::numeric),
  soporte varchar(120) CHECK (btrim(soporte) <> ''),
  motivo varchar(250) CHECK (btrim(motivo) <> ''),
  fecha date NOT NULL DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'America/Bogota')::date,
  "creadoEn" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS "IvaPago_soporte_unico"
  ON "IvaPago" (lower(btrim(soporte))) WHERE soporte IS NOT NULL;

CREATE TABLE IF NOT EXISTS "IvaPagoCartera" (
  "pagoId" integer NOT NULL REFERENCES "IvaPago"(id) ON DELETE RESTRICT,
  "sedeId" integer NOT NULL REFERENCES "Sede"(id) ON DELETE RESTRICT,
  "gastoId" integer NOT NULL UNIQUE REFERENCES "GastoCartera"(id) ON DELETE RESTRICT,
  valor numeric(14,2) NOT NULL CHECK (valor > 0 AND valor <> 'NaN'::numeric),
  PRIMARY KEY ("pagoId", "sedeId")
);
CREATE INDEX IF NOT EXISTS "IvaPagoCartera_sede" ON "IvaPagoCartera" ("sedeId");

CREATE OR REPLACE TRIGGER "IvaPago_inmutable" BEFORE UPDATE OR DELETE ON "IvaPago"
  FOR EACH ROW EXECUTE FUNCTION "impedirCambioFiscal"();
CREATE OR REPLACE TRIGGER "IvaPagoCartera_inmutable" BEFORE UPDATE OR DELETE ON "IvaPagoCartera"
  FOR EACH ROW EXECUTE FUNCTION "impedirCambioFiscal"();

CREATE OR REPLACE FUNCTION proteger_gasto_pago_iva() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "IvaPagoCartera" WHERE "gastoId" = OLD.id) THEN
    RAISE EXCEPTION 'El gasto está vinculado a un pago de IVA y no se puede editar ni eliminar.';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER "GastoCartera_proteger_pago_iva"
  BEFORE UPDATE OR DELETE ON "GastoCartera"
  FOR EACH ROW EXECUTE FUNCTION proteger_gasto_pago_iva();

-- Verificar al confirmar la transacción, cuando todas las sedes ya están enlazadas.
CREATE OR REPLACE FUNCTION comprobar_total_pago_iva() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE pago integer;
BEGIN
  IF TG_TABLE_NAME = 'IvaPago' THEN pago := NEW.id; ELSE pago := NEW."pagoId"; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM "IvaPago" p JOIN "IvaPagoCartera" d ON d."pagoId" = p.id
    JOIN "GastoCartera" g ON g.id = d."gastoId"
    WHERE p.id = pago GROUP BY p.id
    HAVING sum(d.valor) = p.importe
      AND bool_and(g.valor::numeric = d.valor AND g."sedeId" = d."sedeId"
        AND (p."sedeId" IS NULL OR p."sedeId" = d."sedeId"))
  ) THEN
    RAISE EXCEPTION 'El importe o las sedes del pago de IVA no coinciden con cartera.';
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS "IvaPago_comprobar_total" ON "IvaPago";
CREATE CONSTRAINT TRIGGER "IvaPago_comprobar_total" AFTER INSERT ON "IvaPago"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION comprobar_total_pago_iva();
DROP TRIGGER IF EXISTS "IvaPagoCartera_comprobar_total" ON "IvaPagoCartera";
CREATE CONSTRAINT TRIGGER "IvaPagoCartera_comprobar_total" AFTER INSERT ON "IvaPagoCartera"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION comprobar_total_pago_iva();

-- Una sola fuente para consultar y registrar. El saldo central tiene sede nula
-- y entra exclusivamente en el consolidado. Los documentos de Siigo no se suman.
CREATE OR REPLACE VIEW "IvaSaldoAcumulado" AS
WITH corte AS (SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'America/Bogota')::date AS hoy),
movimientos AS (
  SELECT v."sedeId", v.iva AS valor FROM "VentaFiscal" v CROSS JOIN corte
  WHERE v.fecha <= corte.hoy AND NOT EXISTS (
    SELECT 1 FROM "ReversionFiscal" r WHERE r."ventaId" = v."ventaId" AND r.fecha <= corte.hoy
  )
  UNION ALL
  SELECT c."sedeId", -c."ivaDescontable" FROM "IvaCompra" c CROSS JOIN corte
  WHERE c."fechaAdquisicion" <= corte.hoy
  UNION ALL
  SELECT d."sedeId", -d.valor FROM "IvaPagoCartera" d
  JOIN "IvaPago" p ON p.id = d."pagoId" CROSS JOIN corte WHERE p.fecha <= corte.hoy
)
SELECT "sedeId", sum(valor) AS saldo FROM movimientos GROUP BY "sedeId";
