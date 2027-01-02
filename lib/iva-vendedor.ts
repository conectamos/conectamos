import { fechaBogota, type TarifaVenta } from "@/lib/iva";

// El asesor puede dejar la pantalla abierta durante el cambio de vigencia.
// El servidor elige la regla y la vuelve a comprobar al aprobar la venta.
export function observarTarifaVenta(categoria: string, mostrar: (tarifa: TarifaVenta | null) => void) {
  let solicitud: AbortController | undefined;
  let vencimiento: number | undefined;

  function consultar() {
    window.clearTimeout(vencimiento);
    solicitud?.abort();
    const ahora = new Date();
    const corte = Date.parse(fechaBogota(ahora) + "T00:00:00-05:00") + 86_400_000;
    vencimiento = window.setTimeout(consultar, corte - ahora.getTime() + 50);
    const actual = new AbortController();
    solicitud = actual;
    mostrar(null);
    void fetch("/api/iva/vigente?categoria=" + encodeURIComponent(categoria), {
      signal: actual.signal, cache: "no-store",
    }).then(async response => response.ok ? (await response.json()).regla : null)
      .then(regla => {
        if (!actual.signal.aborted) mostrar(regla?.categoria === categoria ? regla : null);
      })
      .catch(() => { if (!actual.signal.aborted) mostrar(null); });
  }

  function alVolver() {
    if (document.visibilityState === "visible") consultar();
  }

  consultar();
  document.addEventListener("visibilitychange", alVolver);
  window.addEventListener("pageshow", alVolver);
  return () => {
    solicitud?.abort();
    window.clearTimeout(vencimiento);
    document.removeEventListener("visibilitychange", alVolver);
    window.removeEventListener("pageshow", alVolver);
  };
}
