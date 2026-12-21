-- Solo para una instalación vacía. Si hubo operación, conservar
-- la trazabilidad, las carteras y los registros comerciales.
BEGIN;

LOCK TABLE "BodegaIphoneEquipo" IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "BodegaIphoneEquipo") THEN
    RAISE EXCEPTION 'Bodega iPhone tiene equipos registrados. Conservar esquema e historial y usar el plan de reversión operativa.';
  END IF;
END;
$$;

DROP TRIGGER IF EXISTS bodega_iphone_registrar_venta ON "Venta";
DROP TRIGGER IF EXISTS bodega_iphone_imei_principal ON "InventarioPrincipal";
DROP TRIGGER IF EXISTS bodega_iphone_imei_legacy ON "Inventario";
DROP TRIGGER IF EXISTS bodega_iphone_imei_sede ON "InventarioSede";
DROP TABLE "BodegaIphoneSolicitud", "BodegaIphoneEvento", "BodegaIphonePago",
  "BodegaIphoneTraslado", "BodegaIphoneObligacion", "BodegaIphoneEquipo";
DROP FUNCTION conectamos_iphone_registrar_venta(), conectamos_iphone_reservar_imei(),
  conectamos_iphone_validar_inventario(), conectamos_iphone_limitar_pago(),
  conectamos_iphone_historial_inmutable();
ALTER TABLE "InventarioSede"
  DROP COLUMN "capacidadIphone",
  DROP COLUMN "condicionIphone",
  DROP COLUMN "bateriaIphone";

COMMIT;
