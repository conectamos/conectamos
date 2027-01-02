import assert from "node:assert/strict";
import test from "node:test";
import { modules } from "./invoice-payments-test-helpers.mjs";

const { load } = modules({});
const { observarTarifaVenta } = load("lib/iva-vendedor.ts");
const { liquidarLinea } = load("lib/iva.ts");
const dia = new Date("2027-01-01T04:59:59.800Z");
const esperar = () => new Promise(resolve => setImmediate(resolve));

test("el formulario abierto relee el porcentaje en la medianoche de Bogotá y al volver, ignorando respuestas antiguas", async t => {
  const historial = [];
  const solicitudes = [];
  const ventana = new EventTarget();
  const pagina = new EventTarget();
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: dia });
  ventana.setTimeout = globalThis.setTimeout;
  ventana.clearTimeout = globalThis.clearTimeout;
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
    delete globalThis.window;
    delete globalThis.document;
  });
  globalThis.window = ventana;
  globalThis.document = pagina;
  globalThis.fetch = (url, opciones) => new Promise(resolve => solicitudes.push({
    url, opciones, terminar: regla => resolve(Response.json({ regla })),
  }));
  const cancelar = observarTarifaVenta("TELEFONIA", regla => historial.push(regla));
  const regla = { categoria: "TELEFONIA", desde: "2027-01-01", porcentaje: 19, tratamiento: "GRAVADO" };
  assert.equal(solicitudes.length, 1);
  assert.equal(solicitudes[0].url, "/api/iva/vigente?categoria=TELEFONIA");
  assert.equal(solicitudes[0].opciones.cache, "no-store");
  t.mock.timers.tick(199);
  assert.equal(solicitudes.length, 1);
  t.mock.timers.tick(100);
  assert.equal(solicitudes.length, 2);
  solicitudes[1].terminar(regla);
  await esperar();
  solicitudes[0].terminar(null);
  await esperar();
  assert.deepEqual(historial.at(-1), regla);
  assert.equal(liquidarLinea(historial.at(-1), "Celular", 1700000).iva, 271428.57);
  pagina.visibilityState = "hidden";
  pagina.dispatchEvent(new Event("visibilitychange"));
  assert.equal(solicitudes.length, 2);
  pagina.visibilityState = "visible";
  pagina.dispatchEvent(new Event("visibilitychange"));
  assert.equal(solicitudes.length, 3);
  assert.equal(historial.at(-1), null);
  solicitudes[2].terminar({ ...regla, categoria: "SERVICIO" });
  await esperar();
  assert.equal(historial.at(-1), null);
  ventana.dispatchEvent(new Event("pageshow"));
  assert.equal(solicitudes.length, 4);
  cancelar();
  assert.equal(solicitudes[3].opciones.signal.aborted, true);
  solicitudes[3].terminar(regla);
  await esperar();
  pagina.dispatchEvent(new Event("visibilitychange"));
  t.mock.timers.tick(86_400_000);
  assert.equal(solicitudes.length, 4);
  assert.equal(historial.at(-1), null);
});
