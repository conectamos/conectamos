import type { CompraInventario } from "@/lib/iva-compras";

const moneda = new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", minimumFractionDigits: 0, maximumFractionDigits: 2 });

export function DetalleCompra({ compra }: { compra?: CompraInventario | null }) {
  if (!compra) return <small className="block text-xs font-normal text-slate-500">IVA sin información</small>;
  return (
    <details className="mt-1 max-w-56 text-left text-xs font-normal leading-5 whitespace-normal text-slate-700">
      <summary className="cursor-pointer rounded font-bold hover:underline focus-visible:outline-2">
        {compra.ivaProveedor > 0 ? "IVA" : "Sin IVA"} {moneda.format(compra.ivaProveedor)}
      </summary>
      <div className="mt-1 break-words">
        <div>{compra.fechaAdquisicion} · {compra.tratamiento.replace("_", " ")} · {compra.soporte}</div>
        <div>Antes de IVA {moneda.format(compra.base)}</div>
        <div>IVA del proveedor {moneda.format(compra.ivaProveedor)}</div>
        <div>Total {moneda.format(compra.total)}</div>
        <div>IVA descontable {moneda.format(compra.ivaDescontable)}</div>
        <strong>Costo contable {moneda.format(compra.costoContable)}</strong>
      </div>
    </details>
  );
}
