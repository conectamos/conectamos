BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

SELECT pg_advisory_xact_lock(hashtextextended('conectamos:bodega-iphone:condiciones-schema', 0));

DO $bodega_iphone_condiciones$
DECLARE
  tabla_equipo regclass := to_regclass('"BodegaIphoneEquipo"');
BEGIN
  IF tabla_equipo IS NULL OR EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = tabla_equipo
      AND conname = 'BodegaIphoneEquipo_condiciones_validas'
  ) THEN
    RETURN;
  END IF;

  ALTER TABLE "BodegaIphoneEquipo"
    DROP CONSTRAINT IF EXISTS "BodegaIphoneEquipo_condicion_check",
    ADD CONSTRAINT "BodegaIphoneEquipo_condiciones_validas"
      CHECK ("condicion" IN ('NUEVO', 'USADO', 'CPO', 'ACTIVO', 'REACONDICIONADO EN CAJA'));
END;
$bodega_iphone_condiciones$;

COMMIT;
