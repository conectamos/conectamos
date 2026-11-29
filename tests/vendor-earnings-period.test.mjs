import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

function load(path, imports = {}) {
  const source = readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  });
  const loaded = { exports: {} };
  new Function("require", "module", "exports", outputText)(name => {
    assert.ok(name in imports, `Importación inesperada: ${name}`);
    return imports[name];
  }, loaded, loaded.exports);
  return loaded.exports;
}

const utils = load("lib/ventas-utils.ts", {
  "@/lib/ventas-financieras": load("lib/ventas-financieras.ts"),
});
const current = utils.getBogotaMonthRangeFromInput("2026-11");

function fixture(records) {
  const reads = [];
  const writes = [];
  const prisma = {
    registroVendedorVenta: {
      findMany: async args => {
        reads.push(args);
        return structuredClone(records);
      },
      update: async args => { writes.push(args); },
    },
    $transaction: async operations => Promise.all(operations),
  };
  const { getVendorEarningsSummary } = load("lib/vendor-earnings.ts", {
    "@/lib/prisma": { __esModule: true, default: prisma },
    "@/lib/ventas-utils": { ...utils, getCurrentBogotaMonthRange: () => current },
  });
  return { getVendorEarningsSummary, reads, writes };
}

function sale(id, perfilVendedorId, { date, bonus = 0, tipo = "VENDEDOR" }) {
  return {
    id,
    perfilVendedorId,
    referenciaEquipo: "Equipo de prueba",
    clienteNombre: "Cliente de prueba",
    createdAt: new Date(date),
    bolsaGananciaHabilitada: bonus > 0,
    bolsaGananciaValor: bonus,
    bolsaGananciaEstado: bonus > 0 ? "TOP_HABILITADA" : "FUERA_TOP",
    bolsaGananciaEvaluadaEn: null,
    perfilVendedor: { nombre: `Perfil ${perfilVendedorId}`, tipo },
  };
}

test("consulta el mes anterior en hora de Bogotá y conserva las comisiones ya guardadas", async () => {
  const date = "2026-10-12T19:00:00Z";
  const { getVendorEarningsSummary, reads, writes } = fixture([
    sale(1, 10, { date, bonus: 2000 }),
    sale(2, 10, { date }),
    sale(3, 12, { date }),
    sale(4, 10, { date, bonus: 3000, tipo: "SUPERVISOR" }),
  ]);
  const result = await getVendorEarningsSummary(10, "2026-10");
  assert.deepEqual(reads.map(query => query.where), [{
    createdAt: { gte: new Date("2026-10-01T05:00:00Z"), lt: new Date("2026-11-01T05:00:00Z") },
    eliminadoEn: null,
    NOT: { estadoVentaRegistro: "CANCELADO" },
  }]);
  assert.equal(result.periodoLabel, "octubre de 2026");
  assert.equal(result.puestoActual, 1);
  assert.equal(result.ventasMes, 2);
  assert.equal(result.valorBonoPorVenta, 3000);
  assert.equal(result.totalGanado, 2000);
  assert.equal(result.totalVentasConComision, 1);
  assert.deepEqual(result.recientes.map(item => item.id), [1]);
  assert.deepEqual(writes, []);
});

test("el mes actual conserva la actualización de comisiones con o sin selector", async () => {
  for (const selected of [undefined, "2026-11", "mes-inválido"]) {
    const { getVendorEarningsSummary, reads, writes } = fixture([
      sale(1, 10, { date: "2026-11-04T19:00:00Z" }),
    ]);
    const result = await getVendorEarningsSummary(10, selected);
    assert.equal(result.periodoLabel, current.label);
    assert.equal(result.totalGanado, 3000);
    assert.equal(result.totalVentasConComision, 1);
    assert.equal(reads[0].where.createdAt.gte.getTime(), current.start.getTime());
    assert.equal(writes.length, 1);
    assert.equal(writes[0].data.bolsaGananciaValor, 3000);
  }
});
