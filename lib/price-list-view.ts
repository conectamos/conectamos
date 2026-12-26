type ReferenciaListaPrecios = { marca: string; referencia: string };

export function normalizarBusquedaListaPrecios(value: string) {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

export function obtenerMarcasListaPrecios(items: readonly Pick<ReferenciaListaPrecios, "marca">[]) {
  const marcas = new Map<string, string>();
  for (const { marca } of items) {
    const value = normalizarBusquedaListaPrecios(marca);
    if (value && !marcas.has(value)) {
      marcas.set(value, marca.trim().replace(/\s+/g, " ").toLocaleUpperCase("es-CO"));
    }
  }

  return Array.from(marcas, ([value, label]) => ({ value, label }))
    .sort((a, b) => a.label.localeCompare(b.label, "es-CO"));
}

export function filtrarListaPrecios<T extends ReferenciaListaPrecios>(items: T[], busqueda: string, marcaFiltro: string): T[] {
  const filtro = normalizarBusquedaListaPrecios(busqueda);
  const marca = normalizarBusquedaListaPrecios(marcaFiltro);
  if (!filtro && !marca) return items;

  return items.filter((item) =>
    (!marca || normalizarBusquedaListaPrecios(item.marca) === marca) &&
    (!filtro || normalizarBusquedaListaPrecios(`${item.marca} ${item.referencia}`).includes(filtro))
  );
}
