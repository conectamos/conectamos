-- Sustituye la clasificación directa de la reserva anterior por un criterio
-- único que comparten el panel mensual, el balance financiero y los abonos.
-- Toda venta conserva su utilidad y el IVA fiscal original, incluso si queda
-- fuera de la reserva. No se consulta el documento ni el estado de emisión.
CREATE OR REPLACE VIEW "IvaVentaReservaOperativa" AS
SELECT "ventaId", "sedeId", fecha,
       CASE WHEN computable THEN iva ELSE 0::numeric END AS "ivaOperativo",
       iva AS "ivaFiscal", NOT computable AS excluida
FROM (
  SELECT v."ventaId", v."sedeId", v.fecha, v.iva,
       (v.fecha < DATE '2027-01-01' OR (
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
    )) AS computable
  FROM "VentaFiscal" v
) ventas;

-- Los movimientos se asignan al día de cada hecho. Una reversión no
-- sobrescribe la venta en el mes original ni vuelve a descontar la compra.
CREATE OR REPLACE VIEW "IvaMovimientosReservaOperativa" AS
SELECT "sedeId", fecha, "ivaOperativo" AS valor, 'VENTA'::text AS tipo
FROM "IvaVentaReservaOperativa" WHERE NOT excluida
UNION ALL
SELECT v."sedeId", r.fecha, -v."ivaOperativo", 'REVERSION'
FROM "ReversionFiscal" r JOIN "IvaVentaReservaOperativa" v ON v."ventaId" = r."ventaId"
WHERE NOT v.excluida
UNION ALL
SELECT "sedeId", "fechaAdquisicion", -"ivaDescontable", 'COMPRA' FROM "IvaCompra"
UNION ALL
SELECT d."sedeId", p.fecha, -d.valor, 'ABONO'
FROM "IvaPagoCartera" d JOIN "IvaPago" p ON p.id = d."pagoId";

CREATE OR REPLACE VIEW "IvaSaldoAcumulado" AS
SELECT "sedeId", sum(valor) AS saldo
FROM "IvaMovimientosReservaOperativa"
WHERE fecha <= (CURRENT_TIMESTAMP AT TIME ZONE 'America/Bogota')::date
GROUP BY "sedeId"
-- Como en el corte anterior, no crear filas para sedes cuya única actividad
-- sean ventas completamente reversadas. Cada venta admite una sola reversión.
HAVING bool_or(tipo IN ('COMPRA', 'ABONO'))
    OR count(*) FILTER (WHERE tipo = 'VENTA') > count(*) FILTER (WHERE tipo = 'REVERSION');
