import assert from "node:assert/strict";
import test from "node:test";
import { modules } from "./invoice-payments-test-helpers.mjs";

function entorno(valor = [17], fallo = false) {
  const llamadas = [];
  const db = { $queryRaw: async (partes, ...args) => {
    llamadas.push({ sql: partes.join(""), args });
    if (fallo) throw Error("Base local de prueba inaccesible");
    return valor === undefined ? [] : [{ valor }];
  } };
  const { load } = modules(db);
  return { llamadas, ...load("lib/payjoy-visibility.ts"), ...load("lib/payjoy-access.ts") };
}

test("el permiso PayJoy usa la identidad seleccionada y respeta la restricción del perfil", () => {
  const { puedeVerPayJoy } = entorno();
  assert.equal(puedeVerPayJoy(null), false);
  assert.equal(puedeVerPayJoy(undefined), false);
  assert.equal(puedeVerPayJoy({}), true);
  assert.equal(puedeVerPayJoy({ payjoyOculto: false, perfilId: 18, rolNombre: "AUDITOR" }), true);
  assert.equal(puedeVerPayJoy({ payjoyOculto: true, perfilId: 17, rolNombre: "AUDITOR" }), false);
  assert.equal(puedeVerPayJoy({ payjoyOculto: true, perfilId: 17, rolNombre: "ADMIN" }), false);
});

test("solo el ID auditor restringido queda oculto y la consulta conserva el nombre de configuración", async () => {
  const local = entorno();
  assert.equal(await local.consultarPayJoyOculto(17, "AUDITOR"), true);
  assert.equal(await local.consultarPayJoyOculto(18, "AUDITOR"), false);
  assert.equal(await local.consultarPayJoyOculto(99, "AUDITOR"), false);
  assert.equal(local.llamadas.length, 3);
  for (const llamada of local.llamadas) {
    assert.match(llamada.sql, /SELECT "valor" FROM "ConfiguracionSistema" WHERE "clave"/);
    assert.deepEqual(llamada.args, ["PAYJOY_PERFILES_OCULTOS"]);
    assert.doesNotMatch(llamada.sql, /UPDATE|INSERT|DELETE/);
  }
});

test("administrador, vendedor y ausencia de perfil no heredan la restricción de Laura", async () => {
  const local = entorno();
  for (const [id, tipo] of [[17, "ADMINISTRADOR"], [17, "VENDEDOR"], [17, "SUPERVISOR_TIENDA"],
    [null, "AUDITOR"], [null, null], [17, null]]) {
    assert.equal(await local.consultarPayJoyOculto(id, tipo), false);
  }
  assert.deepEqual(local.llamadas, []);
});

test("un permiso sin configuración conserva los accesos existentes", async () => {
  const sinClave = entorno(undefined);
  // undefined explícito para simular la fila ausente y no activar el valor de fábrica.
  const { load } = modules({ $queryRaw: async () => [] });
  assert.equal(await load("lib/payjoy-visibility.ts").consultarPayJoyOculto(17, "AUDITOR"), false);
  assert.equal(await entorno([]).consultarPayJoyOculto(17, "AUDITOR"), false);
  assert.equal(sinClave.puedeVerPayJoy({ payjoyOculto: false }), true);
});

test("una configuración inválida o una consulta fallida no concede acceso PayJoy al perfil auditor", async t => {
  const errores = [];
  t.mock.method(console, "error", texto => errores.push(texto));
  for (const valor of [{ id: 17 }, "17", false, [0], [-1], [1.5], ["17"], [null]]) {
    assert.equal(await entorno(valor).consultarPayJoyOculto(17, "AUDITOR"), true);
  }
  const fallo = entorno([17], true);
  assert.equal(await fallo.consultarPayJoyOculto(17, "AUDITOR"), true);
  assert.equal(await fallo.consultarPayJoyOculto(17, "ADMINISTRADOR"), false);
  assert.equal(errores.length, 9);
  assert.ok(errores.every(texto => texto === "No se pudo comprobar la visibilidad de PayJoy del perfil auditor."));
});
