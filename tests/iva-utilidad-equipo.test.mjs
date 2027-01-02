import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const output = ts.transpileModule(readFileSync(new URL("../lib/iva-utilidad-equipo.ts", import.meta.url), "utf8"), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;
const helper = {};
new Function("exports", output)(helper);
const { esIphoneParaUtilidad } = helper;
const salidaPausa = ts.transpileModule(readFileSync(new URL("../lib/iva-pausa-emision.ts", import.meta.url), "utf8"), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;
const pausas = {};
new Function("exports", "require", salidaPausa)(pausas, nombre => {
  assert.equal(nombre, "@/lib/iva-utilidad-equipo");
  return helper;
});
const equipo = (referencia, origen = "PRINCIPAL", tipoProducto = "TELEFONIA") => ({ referencia, origen, tipoProducto });

test("reconoce modelos iPhone nuevos, usados y compactos desde la referencia canónica", () => {
  for (const referencia of ["IPHONE 13 128GB NUEVO", "iPhone 12 USADO", "APPLE IPHONE 14 PRO MAX", "IPHONE13",
    "IPHONE13PRO MAX 256GB", "IPHONE13PROMAX", "IPHONE13128GB", "IPHONE-13 128GB", "IPHONE XR",
    "IPHONE XSMAX 256GB", "IPHONE XS MAX", "IPHONE X", "IPHONE SE", "IPHONE SE3", "  ｉＰｈｏｎｅ  16  PRO  "]) {
    assert.equal(esIphoneParaUtilidad(equipo(referencia)), true, referencia);
  }
});

test("conserva el alias comercial conocido y el origen canónico de Bodega iPhone", () => {
  assert.equal(esIphoneParaUtilidad(equipo("16 PRO MAX DE EXHIBICIÓN")), true);
  assert.equal(esIphoneParaUtilidad(equipo("13 PRO MAX 256GB", "BODEGA_IPHONE")), true);
  assert.equal(esIphoneParaUtilidad(equipo("13 PRO MAX 256GB", "TRASLADO")), false);
  assert.equal(esIphoneParaUtilidad(equipo("IPHONE 13", "TRASLADO")), true);
});

test("no infiere iPhone por Apple, por proveedor, por un número suelto ni por condición", () => {
  for (const referencia of ["APPLE", "APPLE 13", "IPHONE ANGIE", "PROVEEDOR IPHONE ANGIE", "13", "16 PRO MAX",
    "SAMSUNG A37", "NOTE 17 256GB", "INFINIX IPHONE13", "NOTIPHONE13", "IPHONE13CASE", "IPHONE13PROTECTOR",
    "NUEVO", "CPO", "EXHIBICION", "", null]) {
    assert.equal(esIphoneParaUtilidad(equipo(referencia)), false, String(referencia));
  }
});

test("una referencia inequívoca de otro teléfono prevalece sobre un origen iPhone discordante", () => {
  for (const referencia of ["SAMSUNG A37", "SAMSUNGA37", "MOTOROLA G85", "MOTO G85", "XIAOMI REDMI 15",
    "REDMI NOTE 14", "POCO X7", "INFINIXNOTE17", "TECNO SPARK 30", "HONOR X8", "OPPO A17",
    "REALME C67", "VIVOY36", "ZTE BLADE", "NOKIA 110", "HUAWEI P60", "ONEPLUS 13", "GOOGLE PIXEL 9"]) {
    assert.equal(esIphoneParaUtilidad(equipo(referencia, "BODEGA_IPHONE")), false, referencia);
  }
});

test("excluye accesorios, iPad, MacBook y productos ajenos incluso si contienen iPhone o su origen", () => {
  for (const referencia of ["FUNDA IPHONE 13", "CASE IPHONE13", "IPHONE 13 CASE", "CARGADOR IPHONE 13",
    "CABLE APPLE IPHONE 14", "VIDRIO IPHONE 12", "PANTALLA IPHONE 11", "APPLE IPAD PRO", "IPAD 13",
    "APPLE MACBOOK AIR", "IPADPRO12", "MACBOOKM1", "IPOD", "APPLE WATCH", "AIRPODS PRO", "TABLET IPHONE 13"]) {
    for (const origen of ["PRINCIPAL", "BODEGA_IPHONE"]) {
      assert.equal(esIphoneParaUtilidad(equipo(referencia, origen)), false, `${referencia} ${origen}`);
    }
  }
  assert.equal(esIphoneParaUtilidad(equipo("IPHONE 13", "BODEGA_IPHONE", "ELECTRODOMESTICO")), false);
  assert.equal(esIphoneParaUtilidad(equipo("IPHONE 13", "BODEGA_IPHONE", "TABLET")), false);
  assert.equal(esIphoneParaUtilidad({ referencia: "IPHONE 13" }), false);
});

test("una clasificación fiscal explícita no se reconstruye desde la ficha actual", async () => {
  const ventas = [{ ventaId: 1, esIphone: false }, { ventaId: 2, esIphone: true }];
  const db = { $queryRaw: () => assert.fail("Una clasificación persistida no requiere consulta legacy") };
  assert.deepEqual(await pausas.completarIphoneVentasPendientes(db, ventas), ventas);
});

test("legacy consulta solo el inventario vinculado y conserva desconocida la marca sin ficha canónica", async () => {
  const ventas = [{ ventaId: 1, descripcion: "SAMSUNG editado" }, { ventaId: 2, descripcion: "IPHONE editado" },
    { ventaId: 3, descripcion: "IPHONE 13" }, { ventaId: 4, esIphone: false }];
  const antes = structuredClone(ventas);
  let consultas = 0;
  const db = { $queryRaw: async (sql, valor) => {
    consultas++;
    assert.match(sql.join("?"), /JOIN "InventarioSede" i ON i.id = v\."inventarioSedeId"/);
    assert.deepEqual(JSON.parse(valor), [1,2,3]);
    return [{ ventaId: 1, referencia: "IPHONE13", tipoProducto: "TELEFONIA", origen: "TRASLADO" },
      { ventaId: 2, referencia: "SAMSUNG A37", tipoProducto: "TELEFONIA", origen: "BODEGA_IPHONE" }];
  } };
  const comprobadas = await pausas.completarIphoneVentasPendientes(db, ventas);
  assert.deepEqual(comprobadas.map(venta => venta.esIphone), [true, false, undefined, false]);
  assert.equal(consultas, 1);
  assert.deepEqual(ventas, antes, "la consulta no agrega flags al snapshot original");
});
