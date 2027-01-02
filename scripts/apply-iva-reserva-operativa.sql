-- Reserva operativa para el balance y sus abonos. No altera el IVA fiscal del mes.
-- La transacción corresponde al instalador. Se preserva la firma de la vista anterior.
CREATE OR REPLACE VIEW "IvaSaldoAcumulado" AS
WITH corte AS (SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'America/Bogota')::date AS hoy),
movimientos AS (
  SELECT v."sedeId", v.iva AS valor FROM "VentaFiscal" v CROSS JOIN corte
  WHERE v.fecha <= corte.hoy AND NOT EXISTS (
    SELECT 1 FROM "ReversionFiscal" r WHERE r."ventaId" = v."ventaId" AND r.fecha <= corte.hoy
  )
  AND (v.fecha < DATE '2027-01-01' OR (
    -- Cada indicador explícito, incluso false, prevalece sobre la clasificación anterior.
    NOT CASE
      WHEN jsonb_typeof(v.detalle->'contado') = 'boolean' THEN v.detalle->'contado' = 'true'::jsonb
      WHEN v.detalle #>> '{ajusteUtilidad,motivo}' IN ('CONTADO','CONTADO_IPHONE') THEN true
      ELSE EXISTS (
        SELECT 1 FROM "RegistroVendedorVenta" r WHERE r.id = v."registroId"
          AND upper(btrim(r."plataformaCredito")) IN ('CONTADO','CONTADO CLARO','CONTADO LIBRES')
      )
    END
    AND NOT CASE
      WHEN jsonb_typeof(v.detalle->'esIphone') = 'boolean' THEN v.detalle->'esIphone' = 'true'::jsonb
      WHEN v.detalle #>> '{ajusteUtilidad,motivo}' IN ('IPHONE','CONTADO_IPHONE') THEN true
      ELSE EXISTS (
        -- Solo para instantáneas antiguas. No inferir la marca de textos del asesor.
        -- Patrones de lib/iva-utilidad-equipo.ts con límite de palabra de PostgreSQL.
        SELECT 1 FROM "Venta" venta JOIN "InventarioSede" i ON i.id = venta."inventarioSedeId"
        CROSS JOIN LATERAL (
          SELECT upper(btrim(regexp_replace(regexp_replace(normalize(normalize(coalesce(i.referencia, ''), NFKC), NFD), U&'[\0300-\036F]', '', 'g'), '\s+', ' ', 'g'))) AS referencia,
                 upper(btrim(regexp_replace(regexp_replace(normalize(normalize(coalesce(i."tipoProducto", ''), NFKC), NFD), U&'[\0300-\036F]', '', 'g'), '\s+', ' ', 'g'))) AS tipo,
                 upper(btrim(regexp_replace(regexp_replace(normalize(normalize(coalesce(i.origen, ''), NFKC), NFD), U&'[\0300-\036F]', '', 'g'), '\s+', ' ', 'g'))) AS origen
        ) equipo
        WHERE venta.id = v."ventaId" AND equipo.tipo = 'TELEFONIA'
          AND equipo.referencia !~ $rx$\y(?:FUNDAS?|FORROS?|CASE|COVER|CARCASAS?|CARGADOR(?:ES)?|CABLES?|VIDRIOS?|PROTECTOR(?:ES)?|PANTALLAS?|REPUESTOS?|ACCESORIOS?|AUDIFONOS?|AIRPODS?|WATCH|SMARTWATCH|PARLANTES?|TABLETS?|TABLETAS?|PORTATIL(?:ES)?|COMPUTADOR(?:ES)?)\y|\y(?:IPAD|IPOD|MACBOOK|IMAC)(?=[\s\d-]|PRO|AIR|MINI|TOUCH|M[1-9]|$)|\yMAC\s+MINI\y$rx$
          AND equipo.referencia !~ $rx$^(?:SAMSUNG|MOTOROLA|MOTO|XIAOMI|REDMI|POCO|INFINIX|TECNO|HONOR|OPPO|REALME|VIVO|ZTE|NOKIA|HUAWEI|ONE\s?PLUS|GOOGLE[\s-]+PIXEL|PIXEL)(?=[\s-]|[A-Z]*\d|$)$rx$
          AND (equipo.origen = 'BODEGA_IPHONE' OR equipo.referencia = '16 PRO MAX DE EXHIBICION'
            OR equipo.referencia ~ $rx$^(?:APPLE[\s-]+)?IPHONE[\s-]*(?:[1-9]\d?|XSMAX|XR|XS|X|SE[1-3]?)(?:[\s-]|$|(?:PRO(?:MAX)?|PLUS|MINI|MAX)(?:[\s-]|\d{2,4}GB|$)|\d{2,4}GB)$rx$)
      )
    END
  ))
  UNION ALL
  SELECT c."sedeId", -c."ivaDescontable" FROM "IvaCompra" c CROSS JOIN corte
  WHERE c."fechaAdquisicion" <= corte.hoy
  UNION ALL
  SELECT d."sedeId", -d.valor FROM "IvaPagoCartera" d
  JOIN "IvaPago" p ON p.id = d."pagoId" CROSS JOIN corte WHERE p.fecha <= corte.hoy
)
SELECT "sedeId", sum(valor) AS saldo FROM movimientos GROUP BY "sedeId";
