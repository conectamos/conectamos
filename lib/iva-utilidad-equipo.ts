export type EquipoParaUtilidad = {
  referencia?: unknown;
  tipoProducto?: unknown;
  origen?: unknown;
};

function normalizar(valor: unknown) {
  return String(valor ?? "").normalize("NFKC").normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "").trim().replace(/\s+/g, " ").toUpperCase();
}

// Este alias ya identifica un iPhone en el catálogo comercial histórico.
const ALIAS_IPHONE = new Set(["16 PRO MAX DE EXHIBICION"]);
const OTRO_PRODUCTO = /\b(?:FUNDAS?|FORROS?|CASE|COVER|CARCASAS?|CARGADOR(?:ES)?|CABLES?|VIDRIOS?|PROTECTOR(?:ES)?|PANTALLAS?|REPUESTOS?|ACCESORIOS?|AUDIFONOS?|AIRPODS?|WATCH|SMARTWATCH|PARLANTES?|TABLETS?|TABLETAS?|PORTATIL(?:ES)?|COMPUTADOR(?:ES)?)\b|\b(?:IPAD|IPOD|MACBOOK|IMAC)(?=[\s\d-]|PRO|AIR|MINI|TOUCH|M[1-9]|$)|\bMAC\s+MINI\b/;
const MODELO_IPHONE = /^(?:APPLE[\s-]+)?IPHONE[\s-]*(?:[1-9]\d?|XSMAX|XR|XS|X|SE[1-3]?)(?:[\s-]|$|(?:PRO(?:MAX)?|PLUS|MINI|MAX)(?:[\s-]|\d{2,4}GB|$)|\d{2,4}GB)/;
const OTRO_TELEFONO = /^(?:SAMSUNG|MOTOROLA|MOTO|XIAOMI|REDMI|POCO|INFINIX|TECNO|HONOR|OPPO|REALME|VIVO|ZTE|NOKIA|HUAWEI|ONE\s?PLUS|GOOGLE[\s-]+PIXEL|PIXEL)(?=[\s-]|[A-Z]*\d|$)/;

// Recibir exclusivamente la ficha canónica del inventario. La descripción de
// la venta y el nombre del proveedor no determinan la marca del equipo.
export function esIphoneParaUtilidad(equipo: EquipoParaUtilidad): boolean {
  if (normalizar(equipo.tipoProducto) !== "TELEFONIA") return false;
  const referencia = normalizar(equipo.referencia);
  if (OTRO_PRODUCTO.test(referencia) || OTRO_TELEFONO.test(referencia)) return false;
  if (normalizar(equipo.origen) === "BODEGA_IPHONE") return true;
  return ALIAS_IPHONE.has(referencia) || MODELO_IPHONE.test(referencia);
}
