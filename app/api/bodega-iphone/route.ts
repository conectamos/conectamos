import { EntidadOperativaInactivaError } from "@/lib/active-operational-entities";
import { ErrorCompra } from "@/lib/iva-compras";
import { getSessionUser } from "@/lib/auth";
import { puedeGestionarBodegaIphone } from "@/lib/bodega-iphone-access";
import { obtenerCajaIphone } from "@/lib/bodega-iphone-caja";
import { archivarIphone, archivarIphones, restaurarIphone } from "@/lib/bodega-iphone-archivo";
import {
  editarIphone, editarIphones, esquemaCompraIphoneDisponible, esquemaIphoneDisponible, historialIphone, imeisExistentesIphone,
  ingresarIphones, leerObligacionIphone, leerPagosIphone, leerProveedorCompraIphone, listarIphones, pagarObligacionesIphone,
} from "@/lib/bodega-iphone-data";
import {
  IphoneError, leerClaveIphone, leerCuerpoIphone, leerFichaIphone, leerIdIphone, leerIdsIphone,
  leerImeisIphone, leerLoteIphone,
} from "@/lib/bodega-iphone-domain";
import { enviarIphones, listarSedesIphone, regresarIphone, regresarIphones } from "@/lib/bodega-iphone-logistica";
import {
  agregarProveedorIphone, editarProveedorIphone, esquemaProveedoresIphoneDisponible,
  listarProveedoresIphone, quitarProveedorIphone,
} from "@/lib/bodega-iphone-proveedores";
import {
  agregarReferenciaIphone, editarReferenciaIphone, listarReferenciasIphone, quitarReferenciaIphone,
} from "@/lib/bodega-iphone-referencias";
import { getDateKeyInColombia } from "@/lib/credit-date-utils";
import prisma from "@/lib/prisma";

function json(datos: object, status = 200) {
  return Response.json(datos, { status, headers: { "Cache-Control": "no-store" } });
}

function errorIphone(error: unknown) {
  if (error instanceof ErrorCompra) return json({ error: error.message }, 400);
  if (error instanceof IphoneError || error instanceof EntidadOperativaInactivaError) {
    return json({ error: error.message }, error.status);
  }
  const dbError = error as { code?: string; meta?: { code?: string } } | undefined;
  if (dbError?.code === "P2002" || dbError?.meta?.code === "23505") {
    return json({ error: "El inventario cambió. Revisa los IMEI y vuelve a intentar." }, 409);
  }
  if (dbError?.code === "P2034" || ["40P01", "40001"].some((code) => dbError?.code === code || dbError?.meta?.code === code)) {
    return json({ error: "Otro usuario está actualizando el inventario. Actualiza la lista y vuelve a intentar." }, 409);
  }
  console.error("ERROR BODEGA IPHONE:", error);
  return json({ error: "No se pudo completar la operación. Conserva los datos y vuelve a intentar." }, 500);
}

async function accesoIphone({ requiereInventario = true } = {}) {
  const user = await getSessionUser();
  if (!user) throw new IphoneError("No autenticado.", 401);
  if (!puedeGestionarBodegaIphone(user)) throw new IphoneError("No tienes acceso a Bodega iPhone.", 403);
  if (requiereInventario) {
    if (!(await esquemaIphoneDisponible(prisma))) throw new IphoneError("El módulo aún no está habilitado.", 503);
    if (!(await esquemaProveedoresIphoneDisponible())) throw new IphoneError("El catálogo de proveedores de Bodega iPhone aún no está habilitado.", 503);
    if (!(await esquemaCompraIphoneDisponible(prisma))) throw new IphoneError("La actualización de Bodega iPhone aún no está habilitada.", 503);
  }
  return { user, actor: { id: user.id, nombre: user.perfilNombre || user.nombre || user.usuario } };
}

export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    if (params.get("caja") === "1") {
      await accesoIphone({ requiereInventario: false });
      return json({ caja: await obtenerCajaIphone() });
    }
    await accesoIphone();
    const historial = params.get("historial");
    if (historial !== null) {
      return json({ eventos: await historialIphone(leerIdIphone(Number(historial))) });
    }
    if (params.get("proveedores") === "1") return json({ proveedores: await listarProveedoresIphone() });
    if (params.get("referencias") === "1") return json({ referencias: await listarReferenciasIphone() });
    const [items, sedes, proveedores] = await Promise.all([
      listarIphones(params.get("archivados") === "1"), listarSedesIphone(), listarProveedoresIphone(),
    ]);
    return json({ items, sedes, proveedores, hoy: getDateKeyInColombia() });
  } catch (error) {
    return errorIphone(error);
  }
}

export async function POST(request: Request) {
  try {
    const { user, actor } = await accesoIphone();
    const body = leerCuerpoIphone(await request.json().catch(() => null));
    switch (body.accion) {
      case "previsualizar":
        return json({ existentes: await imeisExistentesIphone(leerImeisIphone(body.imeis)) });
      case "ingresar":
        return json(await ingresarIphones(
          leerImeisIphone(body.imeis), leerFichaIphone(body), leerObligacionIphone(body), actor, leerClaveIphone(body.clave),
          leerProveedorCompraIphone(body), body.compra,
        ));
      case "enviar":
        return json(await enviarIphones(leerLoteIphone(body.ids, leerIdIphone), leerIdIphone(body.sedeId), actor));
      case "editar":
        return json(await editarIphone(leerIdIphone(body.id), leerFichaIphone(body), actor, leerProveedorCompraIphone(body)));
      case "editar-lote":
        return json(await editarIphones(leerIdsIphone(body.ids), body.cambios, actor));
      case "regresar":
        return json(await regresarIphone(leerIdIphone(body.id), user));
      case "regresar-lote":
        return json(await regresarIphones(leerIdsIphone(body.ids), user));
      case "eliminar":
        return json(await archivarIphone(leerIdIphone(body.id), actor));
      case "eliminar-lote":
        return json(await archivarIphones(leerIdsIphone(body.ids), actor));
      case "restaurar":
        return json(await restaurarIphone(leerIdIphone(body.id), actor));
      case "pagar":
        return json(await pagarObligacionesIphone(leerPagosIphone(body), actor, leerClaveIphone(body.clave)));
      case "agregar-referencia":
        return json({ referencia: await agregarReferenciaIphone(body.nombre) });
      case "editar-referencia":
        return json({ referencia: await editarReferenciaIphone(leerIdIphone(body.id), body.nombre) });
      case "quitar-referencia":
        return json(await quitarReferenciaIphone(leerIdIphone(body.id)));
      case "agregar-proveedor":
        return json(await agregarProveedorIphone(body.nombre));
      case "editar-proveedor":
        return json(await editarProveedorIphone(leerIdIphone(body.id), body.nombre));
      case "quitar-proveedor":
        return json(await quitarProveedorIphone(leerIdIphone(body.id)));
      default:
        throw new IphoneError("Selecciona una operación válida.");
    }
  } catch (error) {
    return errorIphone(error);
  }
}
