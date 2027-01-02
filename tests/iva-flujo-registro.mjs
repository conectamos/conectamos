import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { modules } from "./invoice-payments-test-helpers.mjs";
import { financierasPrueba } from "./iva-sedes-local.mjs";

// Extiende el adaptador del flujo para las dos consultas con relación a perfil
// que usa la bolsa del vendedor. El cálculo y la actualización son los reales.
function prismaRegistro(pg, db, financieras) {
  async function registrosConPerfil({ id, createdAt, NOT }) {
    const { rows } = await pg.query(`
      SELECT r.*, json_build_object('nombre', p.nombre, 'tipo', p.tipo) AS "perfilVendedor"
      FROM "RegistroVendedorVenta" r JOIN "PerfilVendedor" p ON p.id = r."perfilVendedorId"
      WHERE r."eliminadoEn" IS NULL AND r."estadoVentaRegistro" <> $1
        AND ($2::int IS NULL OR r.id = $2)
        AND ($3::timestamp IS NULL OR (r."createdAt" >= $3 AND r."createdAt" < $4))
      ORDER BY r."createdAt", r.id
    `, [NOT.estadoVentaRegistro, id ?? null, createdAt?.gte ?? null, createdAt?.lt ?? null]);
    return rows;
  }
  return {
    ...db,
    $executeRawUnsafe: async (sql, ...args) => (await pg.query(sql, args)).affectedRows,
    $queryRawUnsafe: async (sql, ...args) => {
      if (sql.includes('FROM "CatalogoPersonalVenta"')) return [
        ...financieras.map(f => ({...f, tipo:"FINANCIERA"})),
        { id: 3, tipo: "JALADOR", nombre: "Jalador QA" },
      ];
      return (await pg.query(sql, args)).rows;
    },
    registroVendedorVenta: {
      ...db.registroVendedorVenta,
      async findFirst(args) {
        if (args.where.NOT) return (await registrosConPerfil(args.where))[0] ?? null;
        return db.registroVendedorVenta.findFirst(args);
      },
      async findMany(args) {
        if (args.where.NOT) return registrosConPerfil(args.where);
        return db.registroVendedorVenta.findMany(args);
      },
    },
  };
}

export async function registrarCliente({ pg, db, sede, imei, referencia, creditos = [], pagos = [], financieras = financierasPrueba() }) {
  assert.ok(pg instanceof PGlite);
  assert.ok(pagos.length <= 2);
  const perfil = await db.perfilVendedor.findUnique({ where: { id: 20 }, select: { id: true, nombre: true, sedeId: true } });
  assert.equal(perfil.sedeId,sede.id);
  const session = {
    id: 10, perfilId: perfil.id, perfilNombre: perfil.nombre, perfilTipo: "VENDEDOR", rolNombre: "VENDEDOR", sedeId: sede.id,
  };
  const { load } = modules(prismaRegistro(pg, db, financieras), { session, mocks: {
    "next/server": { NextResponse: Response },
    "@/lib/vendor-profile-schema": { ensureVendorProfilesSchema: async () => {} },
    "@/lib/payjoy-retail": {
      isPayJoyRetailConfigured: () => false,
      obtenerCreditoPayJoyPorImei: async serial => {
        assert.equal(serial,imei);
        return {creditoAutorizado:1000000,valorCuota:83334,numeroCuotas:12,frecuenciaCuota:"MENSUAL"};
      },
    },
    "@/lib/finserpayconsulta": { isFinserpayConsultaConfigured: () => false },
  } });
  const { POST } = load("app/api/vendedor/registros/route.ts");
  const inicial = pagos.reduce((suma, pago) => suma + pago.valor, 0);
  const body = {
    servicio: creditos.length ? "FINANCIERA" : "CONTADO", puntoVenta: sede.nombre, ciudad: "IBAGUÉ",
    asesorNombre: perfil.nombre, jaladorNombre: "Jalador QA", observacion: "Ensayo local IVA",
    serialImei: imei, referenciaEquipo: referencia, tipoProducto: "TELEFONIA",
    tipoEquipo: "NUEVO", color: "Azul", almacenamiento: "128GB", simCardRegistro1: "QA",
    clienteNombre: "Cliente QA", tipoDocumento: "CC", documentoNumero: "000001",
    correo: "cliente.qa@gmail.com", fechaNacimiento: "1988-01-02", fechaExpedicion: "2010-01-02",
    direccion: "Calle QA 1", barrio: "Barrio QA", whatsapp: "3000000001", telefono: "3000000002",
    referenciaFamiliar1Nombre: "Familiar QA 1", referenciaFamiliar1Telefono: "3000000003",
    referenciaFamiliar2Nombre: "Familiar QA 2", referenciaFamiliar2Telefono: "3000000004",
    aceptaDeclaracionIntermediacion: true, aceptaPoliticaGarantia: true, aceptaCondicionesCredito: !!creditos.length,
    firmaClienteDataUrl: "qa-firma", fotoEntregaDataUrl: "qa-entrega", clienteSinCedulaFisica: true,
    facturaFotoDataUrl: creditos.length ? null : "qa-soporte-contado",
    medioPago1Tipo: pagos[0]?.tipo, medioPago1Valor: pagos[0]?.valor,
    medioPago2Tipo: pagos[1]?.tipo, medioPago2Valor: pagos[1]?.valor,
    financierasDetalle: creditos.map(({ nombre, valor }, indice) => ({
      plataformaCredito: nombre, creditoAutorizado: String(valor),
      valorCuota: String(Math.ceil(valor / 12)), numeroCuotas: 12, frecuenciaCuota: "MENSUAL",
      // El formulario exige el tipo incluso para inicial cero. El pago no
      // se repite en la segunda financiera cuando la inicial es mixta.
      ...(indice === 0 ? { cuotaInicial: String(inicial), tipoPagoInicial: pagos[0]?.tipo ?? "EFECTIVO" } : {}),
    })),
  };
  const enviar = () => POST(new Request("https://conectamos.invalid/api/vendedor/registros", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  }));
  const res = await enviar();
  const result = await res.json();
  assert.equal(res.status, 200, JSON.stringify(result));
  assert.equal(result.ok, true);
  const reintento = await enviar();
  assert.equal(reintento.status, 409);
  const { rows } = await pg.query('SELECT * FROM "RegistroVendedorVenta" WHERE "serialImei" = $1', [imei]);
  assert.equal(rows.length, 1);
  const [registro] = rows;
  assert.equal((await reintento.json()).duplicado.id, registro.id);
  assert.deepEqual([registro.perfilVendedorId, registro.sedeId, registro.referenciaEquipo, registro.documentoNumero],
    [perfil.id, sede.id, referencia, "000001"]);
  assert.equal(registro.puntoVenta,sede.nombre);
  assert.equal(registro.usuarioRegistroId,session.id);
  assert.deepEqual([registro.estadoVentaRegistro, registro.ventaIdRelacionada, registro.siigoInvoiceId,
    registro.siigoInvoiceAttempt], ["PENDIENTE", null, null, 0]);
  assert.equal(registro.bolsaGananciaHabilitada, true);
  assert.deepEqual(registro.financierasDetalle.map(f => ({
    nombre: f.plataformaCredito, valor: Number(f.creditoAutorizado),
  })), creditos);
  assert.equal(registro.dobleCredito, creditos.length > 1);
  assert.equal(Number(registro.cuotaInicial), creditos.length ? inicial : 0);
  assert.deepEqual([1, 2].map(n => ({
    tipo: registro[`medioPago${n}Tipo`], valor: Number(registro[`medioPago${n}Valor`]),
  })).filter(p => p.valor > 0), pagos);
  return registro;
}
