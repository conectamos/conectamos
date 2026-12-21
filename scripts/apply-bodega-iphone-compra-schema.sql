BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

ALTER TABLE "BodegaIphoneEquipo"
  ADD COLUMN IF NOT EXISTS "proveedorCompraId" INTEGER REFERENCES "BodegaIphoneProveedor" ("id"),
  ADD COLUMN IF NOT EXISTS "proveedorCompra" TEXT;

-- Solo las compras con una obligación previa tienen un proveedor comprobado.
UPDATE "BodegaIphoneEquipo" e
SET "proveedorCompraId" = o."proveedorId", "proveedorCompra" = o."proveedor"
FROM "BodegaIphoneObligacion" o
WHERE e."id" = o."equipoId" AND e."proveedorCompraId" IS NULL AND e."proveedorCompra" IS NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = '"BodegaIphoneEquipo"'::regclass AND conname = 'BodegaIphoneEquipo_proveedor_compra_completo'
  ) THEN
    ALTER TABLE "BodegaIphoneEquipo" ADD CONSTRAINT "BodegaIphoneEquipo_proveedor_compra_completo"
      CHECK (("proveedorCompraId" IS NULL AND "proveedorCompra" IS NULL)
        OR ("proveedorCompraId" IS NOT NULL AND "proveedorCompra" IS NOT NULL AND btrim("proveedorCompra") <> ''));
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION conectamos_iphone_conservar_proveedor_compra() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."proveedorCompraId" IS NOT NULL AND (
    NEW."proveedorCompraId" IS DISTINCT FROM OLD."proveedorCompraId"
    OR NEW."proveedorCompra" IS DISTINCT FROM OLD."proveedorCompra"
  ) THEN
    RAISE EXCEPTION 'El proveedor registrado al comprar el iPhone se conserva.' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS bodega_iphone_conservar_proveedor_compra ON "BodegaIphoneEquipo";
CREATE TRIGGER bodega_iphone_conservar_proveedor_compra
  BEFORE UPDATE OF "proveedorCompraId", "proveedorCompra" ON "BodegaIphoneEquipo"
  FOR EACH ROW EXECUTE FUNCTION conectamos_iphone_conservar_proveedor_compra();

COMMIT;
